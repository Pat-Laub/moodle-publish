// A stand-in for the parts of Moodle that publishing uses. It keeps each file
// area as a folder on disk and unpacks uploads with the system's own unzip.

import * as path from "node:path";

const copy = async (from: string, to: string) => {
  await Deno.mkdir(to, { recursive: true });
  for await (const entry of Deno.readDir(from)) {
    const [a, b] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory) await copy(a, b);
    else await Deno.copyFile(a, b);
  }
};

export const listing = async (folder: string, prefix = ""): Promise<string[]> => {
  const found: string[] = [];
  for await (const entry of Deno.readDir(path.join(folder, prefix))) {
    const name = prefix + entry.name;
    if (entry.isDirectory) found.push(...await listing(folder, name + "/"));
    else found.push(name);
  }
  return found.sort();
};

type Item = { type: string; section: string; name: string; visible: string; display: string; main?: string; files: string; revision: number };

export class FakeMoodle {
  items = new Map<string, Item>();
  saves: { files: number; changed: string[] }[] = [];
  // The session cookie that Moodle asks for, if it asks at all.
  session = "";
  // Moodle's sign-in page asks whether to sign out, if you are already signed in.
  askedToSignOut = false;
  // Moodle gives up when one save adds too many files.
  mostFilesPerSave = 300;
  // What the next saves do: lose the reply after saving, or fail before it.
  trouble: ("reply lost" | "not saved" | "signed out" | null)[] = [];
  // Breaks the connection on every so many of the page's requests.
  dropEvery = 0;
  // Moodle gives each file's SHA-1 as its ETag, unless something in between removes it.
  etags = true;
  downloads = 0;
  // A file that Moodle never manages to keep.
  loses = "";
  // Someone clicks on a link in the window while the page is asking for these.
  clicksDuring: string[] = [];
  #requests = 0;
  #drafts = new Map<string, { folder: string; main?: string }>();
  #next = 100;
  #folder = Deno.makeTempDirSync({ prefix: "fake-moodle-" });
  #server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, (r) =>
    this.#answer(r).catch((e) => new Response(String(e?.stack ?? e), { status: 500 })));
  root = `http://127.0.0.1:${(this.#server.addr as Deno.NetAddr).port}/moodle`;

  add(item: Partial<Item>) {
    const id = String(this.#next++);
    const files = path.join(this.#folder, "item-" + id);
    Deno.mkdirSync(files);
    this.items.set(id, { type: "resource", section: "0", name: "", visible: "1", display: "5", files, revision: 1, ...item });
    return id;
  }

  async stop() {
    await this.#server.shutdown();
    await Deno.remove(this.#folder, { recursive: true });
  }

  #page(body: string) {
    return new Response(`<!DOCTYPE html><title>Moodle</title>${body}`, { headers: { "content-type": "text/html" } });
  }

  #course() {
    const clicks = `<script>const get = fetch;
      window.fetch = (address, ...rest) => {
        const during = ${JSON.stringify(this.clicksDuring)}.find((part) => address.includes(part) && !sessionStorage[part]);
        if (!during) return get(address, ...rest);
        sessionStorage[during] = "clicked";
        location.reload();
        return new Promise(() => {});
      }</script>`;
    return this.#page(clicks + [...this.items].map(([id, item]) =>
      `<li class="activity modtype_${item.type}" data-id="${id}"><span class="instancename">${item.name}<span class="accesshide"> File</span></span></li>`
    ).join(""));
  }

  async #form(query: URLSearchParams) {
    const id = query.get("update");
    const item = id ? this.items.get(id) : { type: "resource", name: "", visible: "1", display: "0", files: "", main: undefined };
    if (!item) return new Response("No such item", { status: 404 });
    const draft = String(this.#next++);
    const folder = path.join(this.#folder, "draft-" + draft);
    await Deno.mkdir(folder);
    if (item.files) await copy(item.files, folder);
    this.#drafts.set(draft, { folder, main: item.main });
    const options = (name: string, values: string[], now: string) =>
      `<select name="${name}">${values.map((v) => `<option value="${v}" ${v === now ? "selected" : ""}>${v}</option>`).join("")}</select>`;
    return this.#page(`<form class="mform"><input type="hidden" name="sesskey" value="key">
      <input type="hidden" name="modulename" value="${item.type}">
      <input type="hidden" name="section" value="${query.get("section") ?? "0"}">
      <input type="hidden" name="${id ? "update" : "add"}" value="${id ?? "resource"}">
      <input type="text" name="name" value="${item.name}">
      ${item.type === "resource" ? `<input type="hidden" name="files" value="${draft}">` : ""}
      ${options("visible", ["0", "1"], item.visible)}${options("display", ["0", "3", "5"], item.display)}
      <input type="submit" name="submitbutton2" value="Save and return to course">
      <input type="submit" name="submitbutton" value="Save and display"></form>
      <script>init({"contextid":77,"repositories":{"8":{"id":"8","name":"Recent files","type":"recent"},"3":{"id":"3","name":"Upload a file","type":"upload"}}})</script>`);
  }

  async #save(form: FormData) {
    const trouble = this.trouble.shift();
    if (trouble === "signed out") {
      this.session = "ended";
      return new Response("Signed out", { status: 403 });
    }
    const draft = this.#drafts.get(String(form.get("files")))!;
    const id = form.get("update") as string | null;
    const before = id ? await listing(this.items.get(id)!.files) : [];
    const after = await listing(draft.folder);
    if (trouble === "not saved" || after.length - before.length > this.mostFilesPerSave) {
      return new Response("Gateway timeout", { status: 504 });
    }
    const item = this.items.get(id ?? this.add({ section: String(form.get("section")) }))!;
    const same = async (f: string) =>
      before.includes(f) && await Deno.readTextFile(path.join(item.files, f)) === await Deno.readTextFile(path.join(draft.folder, f));
    const changed = [];
    for (const f of after) if (!await same(f)) changed.push(f);
    this.saves.push({ files: after.length, changed: [...changed, ...before.filter((f) => !after.includes(f)).map((f) => "-" + f)] });
    await Deno.remove(item.files, { recursive: true });
    await copy(draft.folder, item.files);
    if (this.loses) await Deno.remove(path.join(item.files, this.loses));
    for (const field of ["name", "visible", "display"] as const) item[field] = String(form.get(field));
    item.main = draft.main;
    item.revision++;
    return trouble === "reply lost" ? new Response("Gateway timeout", { status: 504 })
      : Response.redirect(this.root + "/course/view.php?id=7", 303);
  }

  async #draft(action: string, form: FormData) {
    const draft = this.#drafts.get(String(form.get("itemid")))!;
    const at = (p: unknown, name: unknown) => path.join(draft.folder, String(p), String(name));
    const [filepath, filename] = [form.get("filepath"), form.get("filename")];
    if (!form.has("areamaxbytes") || !form.has("maxbytes")) return { error: "A required parameter was missing" };
    if (action === "unzip") {
      const done = await new Deno.Command("unzip", { args: ["-q", "-o", at(filepath, filename), "-d", draft.folder] }).output();
      return done.success ? { filepath: "/" } : false;
    }
    if (action === "delete") await Deno.remove(at(filepath, filename));
    else if (action === "deleteselected") {
      for (const f of JSON.parse(String(form.get("selected")))) await Deno.remove(at(f.filepath, f.filename));
    } else if (action === "setmainfile") draft.main = String(filename);
    else return { error: "Unknown action " + action };
    return { filepath: "/" };
  }

  async #answer(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const where = url.pathname.replace("/moodle", "");
    if (this.dropEvery && request.method === "GET" && request.headers.get("sec-fetch-dest") === "empty" && ++this.#requests % this.dropEvery === 0) {
      return new Response(new ReadableStream({ start: (c) => c.error("") }));
    }
    const signedIn = !this.session || request.headers.get("cookie")?.includes("MoodleSession=" + this.session);
    if (where === "/login/index.php" && !signedIn) {
      // Someone signing in, a moment after the page opens.
      return this.#page(`<script>setTimeout(() => location = "${this.root}/login/done.php", 4000)</script>`);
    }
    if (where === "/login/done.php") {
      return new Response(null, { status: 303, headers: { location: this.root + "/my/", "set-cookie": `MoodleSession=${this.session}; path=/` } });
    }
    if (!signedIn) return this.#page("Sorry, this activity is currently hidden");
    if (where === "/login/index.php") this.askedToSignOut = true;
    if (where === "/my/" || where === "/login/index.php") return this.#page("Welcome");
    const form = request.method === "POST" ? await request.formData() : new FormData();
    if (request.method === "POST" && form.get("sesskey") !== "key") return Response.json({ error: "Invalid sesskey" });
    if (where === "/course/view.php") return this.#course();
    if (where === "/course/modedit.php") return request.method === "POST" ? this.#save(form) : this.#form(url.searchParams);
    if (where === "/repository/repository_ajax.php") {
      if (form.get("repo_id") !== "3" || form.get("ctx_id") !== "77") return Response.json({ error: "Wrong uploader" });
      const file = form.get("repo_upload_file") as File;
      await Deno.writeFile(path.join(this.#drafts.get(String(form.get("itemid")))!.folder, file.name), file.stream());
      return Response.json({ file: file.name, url: "" });
    }
    if (where === "/repository/draftfiles_ajax.php") return Response.json(await this.#draft(url.searchParams.get("action")!, form));
    if (where === "/mod/resource/view.php") {
      const id = url.searchParams.get("id")!;
      const item = this.items.get(id)!;
      const first = item.main ?? (await listing(item.files))[0];
      return Response.redirect(`${this.root}/pluginfile.php/${id}/mod_resource/content/${item.revision}/${first}`, 303);
    }
    const file = where.match(/^\/pluginfile\.php\/(\d+)\/mod_resource\/content\/\d+\/(.+)$/);
    if (file) {
      try {
        const bytes = await Deno.readFile(path.join(this.items.get(file[1])!.files, decodeURIComponent(file[2])));
        if (request.method === "GET") this.downloads++;
        const sha1 = [...new Uint8Array(await crypto.subtle.digest("SHA-1", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
        return new Response(bytes, { headers: this.etags ? { etag: `"${sha1}"` } : {} });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    }
    return new Response("Not found", { status: 404 });
  }
}

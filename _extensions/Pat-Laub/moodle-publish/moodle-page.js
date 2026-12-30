// These run inside the Moodle page, as the person who is signed in to it. They
// fill in the same forms that you would when adding a File by hand.

const parse = (html) => new DOMParser().parseFromString(html, "text/html");

const readText = (response) => response.text();

// Reads from Moodle, trying again if the connection drops.
async function get(address, read, method = "GET") {
  for (let tries = 1; ; tries++) {
    try {
      return await read(await fetch(address, { method, cache: "no-store" }));
    } catch (error) {
      if (tries === 5) throw error;
      await new Promise((done) => setTimeout(done, tries * 500));
    }
  }
}

async function openForm(root, where) {
  const html = await (await fetch(`${root}/course/modedit.php?${where}`)).text();
  const form = parse(html).querySelector("form.mform");
  if (!form) return null;
  const first = (pattern) => html.match(pattern)?.[1];
  return {
    form,
    data: new FormData(form),
    context: first(/"contextid":"?(\d+)/),
    uploader: first(/"id":"?(\d+)"?,"name":"[^"]*","type":"upload"/),
  };
}

// Null if you are signed out, or cannot edit the course.
async function lookUp(root, where) {
  if (!location.href.startsWith(root)) return;
  const opened = await openForm(root, where);
  return opened && {
    isFile: opened.data.get("modulename") === "resource" && opened.data.has("files"),
    name: opened.data.get("name"),
    hidden: opened.data.get("visible") === "0",
  };
}

// Some pages say only that you cannot see them, with no way to sign in.
function signIn(root) {
  if (location.href.startsWith(root) && !location.href.startsWith(`${root}/login/`)) location.assign(`${root}/login/index.php`);
}

async function listActivities(root, course) {
  const page = parse(await get(`${root}/course/view.php?id=${course}`, readText));
  return [...page.querySelectorAll("li.activity")].map((activity) => ({ id: activity.dataset.id, text: activity.textContent }));
}

async function save(root, where, { name, remove, main }) {
  const opened = await openForm(root, where);
  if (!opened) throw new Error("Moodle did not show the item's settings, so you may have been signed out");
  const { form, data, context, uploader } = opened;
  const common = { sesskey: data.get("sesskey"), itemid: data.get("files") };
  const post = async (address, fields) => {
    const body = new FormData();
    for (const [field, value] of Object.entries({ ...common, ...fields })) body.append(field, value);
    const response = await fetch(`${root}/repository/${address}`, { method: "POST", body });
    const text = await response.text();
    let reply;
    try {
      reply = JSON.parse(text);
    } catch {
      throw new Error(`Moodle answered ${response.status} to ${address}`);
    }
    if (!reply || reply.error) throw new Error(reply?.error ?? `Moodle could not finish ${address}`);
  };
  const draft = (action, fields) => post(`draftfiles_ajax.php?action=${action}`, { areamaxbytes: -1, maxbytes: -1, ...fields });

  const file = window.moodlePublish.files[0];
  await post("repository_ajax.php?action=upload", {
    repo_upload_file: file, repo_id: uploader, ctx_id: context, title: file.name,
    savepath: "/", license: "allrightsreserved", env: "filemanager",
  });
  await draft("unzip", { filepath: "/", filename: file.name });
  await draft("delete", { filepath: "/", filename: file.name });
  if (remove.length) {
    const selected = remove.map((path) => {
      const slash = path.lastIndexOf("/") + 1;
      return { filepath: "/" + path.slice(0, slash), filename: path.slice(slash) };
    });
    await draft("deleteselected", { selected: JSON.stringify(selected) });
  }
  if (main) await draft("setmainfile", { filepath: "/", filename: "index.html" });

  if (name) {
    data.set("name", name);
    data.set("visible", "0");
    // In a new window, or on its own where Moodle does not offer that.
    data.set("display", form.querySelector('[name="display"] option[value="3"]') ? "3" : "5");
  }
  // Moodle's text filters would alter the pages.
  data.set("filterfiles", "0");
  data.delete("submitbutton");
  data.set("submitbutton2", "Save and return to course");
  const response = await fetch(`${root}/course/modedit.php`, { method: "POST", body: data });
  if (!response.ok) throw new Error(`Moodle answered ${response.status} when saving`);
  if (response.url.includes("modedit.php")) {
    const problem = parse(await response.text()).querySelector(".invalid-feedback:not(:empty), .alert-danger, .errorbox");
    throw new Error(`Moodle would not save: ${problem?.textContent.trim().slice(0, 200) ?? "no reason given"}`);
  }
}

// Where Moodle serves an item's files from. The number changes with every save.
async function filesAddress(root, item) {
  const address = await get(`${root}/mod/resource/view.php?id=${item}&redirect=1`, (response) => response.url);
  return address.match(/^.*\/mod_resource\/content\/\d+\//)?.[0];
}

async function readList(root, item, name) {
  return await get(await filesAddress(root, item) + name, (response) => response.ok ? response.json() : null);
}

const sha1 = async (response) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-1", await response.arrayBuffer()))].map((b) => b.toString(16).padStart(2, "0")).join("");

// The files that are missing from Moodle, or differ there. Moodle gives the
// SHA-1 of a file as its ETag, which saves downloading it.
async function check(base, files) {
  const wrong = [];
  const queue = Object.entries(files);
  await Promise.all(Array.from({ length: 12 }, async () => {
    for (let next = queue.pop(); next; next = queue.pop()) {
      const [path, hash] = next;
      const address = base + path.split("/").map(encodeURIComponent).join("/");
      const same = await get(address, (response) => response.ok && response.headers.get("etag")?.includes(hash), "HEAD") ||
        await get(address, async (response) => response.ok && await sha1(response) === hash);
      if (!same) wrong.push(path);
    }
  }));
  return wrong;
}

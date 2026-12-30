import assert from "node:assert/strict";
import { batches, changes, listFiles, renamedByMoodle, zip } from "../_extensions/Pat-Laub/moodle-publish/site.ts";

const temporary = await Deno.makeTempDir({ prefix: "site-" });
Deno.test.afterAll(() => Deno.remove(temporary, { recursive: true }));

const site = async (files: Record<string, string>) => {
  const folder = await Deno.makeTempDir({ dir: temporary });
  for (const [name, text] of Object.entries(files)) {
    await Deno.mkdir(`${folder}/${name}`.replace(/\/[^/]*$/, ""), { recursive: true });
    await Deno.writeTextFile(`${folder}/${name}`, text);
  }
  return folder;
};

Deno.test("lists a site's files, without hidden ones and slide thumbnails", async () => {
  const folder = await site({ "index.html": "a", "Lectures/one.html": "b", ".nojekyll": "", "Lectures/.DS_Store": "", "Lectures/one.slides.thumbs/001.jpg": "" });
  const files = await listFiles(folder);
  assert.deepEqual(Object.keys(files).sort(), ["Lectures/one.html", "index.html"]);
  assert.equal(files["index.html"].size, 1);
  assert.equal(files["index.html"].hash, "86f7e437faa5a7fce15d1ddcb9eaeaea377667b8");
});

Deno.test("finds the names that Moodle would change", () => {
  assert.deepEqual(renamedByMoodle(["ok-1.html", "DALL·E.png", "a & b.png", "Lectures/it's.png"]), ["a & b.png", "Lectures/it's.png"]);
});

Deno.test("works out what to send and what to remove", () => {
  assert.deepEqual(changes({ a: "1", b: "2", c: "3" }, { a: "1", b: "9", d: "4" }), { send: ["b", "c"], remove: ["d"] });
});

Deno.test("splits by number of files and by size, with the home page last", () => {
  const files = Object.fromEntries(["a", "b", "big", "c", "d", "index.html", "z"].map((n) => [n, { size: n === "big" ? 90 : 10, hash: "" }]));
  const split = batches(Object.keys(files), files, 3, 50);
  assert.deepEqual(split.flat().sort(), Object.keys(files).sort());
  assert.equal(split.at(-1)!.at(-1), "index.html");
  assert.ok(split.every((b) => b.length <= 3));
  assert.deepEqual(split.find((b) => b.includes("big")), ["big"]);
});

Deno.test("writes a zip that other programs can read", async () => {
  const long = "words ".repeat(5000);
  const folder = await site({ "index.html": long, "Lectures/Été.txt": "accents", "empty.txt": "" });
  const file = `${folder}.zip`;
  await Deno.writeFile(file, await zip(folder, ["index.html", "Lectures/Été.txt", "empty.txt"], { "list.json": "{}" }));
  assert.ok((await Deno.stat(file)).size < 2000);
  const python = `import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
for n in z.namelist(): print(n, len(z.read(n)))`;
  const read = await new Deno.Command("python3", { args: ["-I", "-c", python, file], env: { PYTHONIOENCODING: "utf-8" } }).output();
  assert.equal(new TextDecoder().decode(read.stdout), "index.html 30000\nLectures/Été.txt 7\nempty.txt 0\nlist.json 2\n");
});

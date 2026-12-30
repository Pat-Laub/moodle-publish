import assert from "node:assert/strict";
import { publish } from "../_extensions/Pat-Laub/moodle-publish/publish.ts";
import { FakeMoodle, listing } from "./fake-moodle.ts";

const setUp = async (count = 5) => {
  const moodle = new FakeMoodle();
  const folder = await Deno.makeTempDir({ prefix: "site-" });
  await Deno.mkdir(folder + "/Lectures");
  await Deno.writeTextFile(folder + "/index.html", "home");
  for (let i = 1; i < count; i++) await Deno.writeTextFile(`${folder}/Lectures/${i}.html`, "page " + i);
  const profile = await Deno.makeTempDir({ prefix: "chrome-" });
  const messages: string[] = [];
  const run = (address: string) => publish({ address, folder, name: "Course Website", profile, headless: true, pause: 10, log: (m) => messages.push(m) });
  const course = moodle.root + "/course/view.php?id=7";
  return { moodle, folder, run, course, messages };
};

const holds = async (moodle: FakeMoodle, address: string, folder: string) => {
  const item = moodle.items.get(new URL(address).searchParams.get("id")!)!;
  const files = await listing(folder);
  assert.deepEqual((await listing(item.files)).filter((f) => f !== "moodle-publish.json"), files);
  for (const f of files) assert.equal(await Deno.readTextFile(`${item.files}/${f}`), await Deno.readTextFile(`${folder}/${f}`));
  return item;
};

Deno.test("the first publish makes a hidden item, a batch at a time", async () => {
  const { moodle, folder, run, course } = await setUp(700);
  const item = await holds(moodle, await run(course), folder);
  assert.equal(item.name, "Course Website");
  assert.equal(item.visible, "0");
  assert.equal(item.display, "3");
  assert.equal(item.main, "index.html");
  assert.equal(moodle.items.size, 1);
  assert.equal(moodle.saves.length, 3);
  await moodle.stop();
});

Deno.test("the next publish sends only what changed, and leaves the item's settings alone", async () => {
  const { moodle, folder, run, course, messages } = await setUp();
  const address = await run(course);
  Object.assign([...moodle.items.values()][0], { name: "Notes", visible: "1", display: "5" });
  await Deno.writeTextFile(folder + "/Lectures/1.html", "edited");
  await Deno.remove(folder + "/Lectures/2.html");
  moodle.saves = [];
  assert.equal(await run(address), address);
  const item = await holds(moodle, address, folder);
  assert.deepEqual([item.name, item.visible, item.display, item.main], ["Notes", "1", "5", "index.html"]);
  assert.deepEqual(moodle.saves.map((s) => s.changed), [["Lectures/1.html", "moodle-publish.json", "-Lectures/2.html"]]);
  await run(address);
  assert.equal(moodle.saves.length, 1);
  assert.match(messages.at(-1)!, /nothing to send/);
  await moodle.stop();
});

for (const trouble of ["reply lost", "not saved"] as const) {
  Deno.test(`carries on when a save fails: ${trouble}`, async () => {
    const { moodle, folder, run, course } = await setUp(600);
    moodle.trouble = [trouble, trouble];
    await holds(moodle, await run(course), folder);
    assert.equal(moodle.items.size, 1);
    await moodle.stop();
  });
}

Deno.test("carries on when the connection keeps dropping", async () => {
  const { moodle, folder, run, course } = await setUp(20);
  moodle.dropEvery = 4;
  await holds(moodle, await run(course), folder);
  assert.equal(moodle.items.size, 1);
  await moodle.stop();
});

Deno.test("carries on when someone clicks in the window", async () => {
  const { moodle, folder, run, course } = await setUp();
  moodle.clicksDuring = ["action=unzip", "moodle-publish.json", "Lectures/3.html"];
  await holds(moodle, await run(course), folder);
  assert.equal(moodle.items.size, 1);
  await moodle.stop();
});

for (const etags of [true, false]) {
  Deno.test(`mends a file that is not the same in Moodle, ${etags ? "without downloading them all" : "even if it has to download them"}`, async () => {
    const { moodle, folder, run, course } = await setUp(20);
    moodle.etags = etags;
    const address = await run(course);
    await Deno.writeTextFile([...moodle.items.values()][0].files + "/Lectures/3.html", "damaged");
    moodle.downloads = 0;
    await holds(moodle, await run(address), folder);
    assert.equal(moodle.downloads < 10, etags);
    await moodle.stop();
  });
}

Deno.test("names the files that Moodle will not keep", async () => {
  const { moodle, run, course } = await setUp();
  moodle.loses = "Lectures/3.html";
  await assert.rejects(run(course), /not the same in Moodle[^]*Lectures\/3\.html$/);
  await moodle.stop();
});

Deno.test("gives up after several failed saves, and the next run finishes", async () => {
  const { moodle, folder, run, course } = await setUp(600);
  const address = await run(course);
  for (let i = 1; i < 600; i++) await Deno.writeTextFile(`${folder}/Lectures/${i}.html`, "new " + i);
  moodle.trouble = [null, ...Array(20).fill("not saved")];
  await assert.rejects(run(address), /run it again/i);
  moodle.trouble = [];
  moodle.saves = [];
  await holds(moodle, await run(address), folder);
  assert.equal(moodle.saves.length, 2);
  await moodle.stop();
});

Deno.test("says so when Moodle signs you out part of the way", async () => {
  const { moodle, run, course, messages } = await setUp();
  moodle.trouble = ["signed out"];
  await assert.rejects(run(course), /run it again/i);
  assert.ok(messages.some((m) => /signed out/.test(m)));
  await moodle.stop();
});

Deno.test("makes the item in the section whose address you give", async () => {
  const { moodle, run, course } = await setUp();
  await run(course + "&section=15");
  assert.equal([...moodle.items.values()][0].section, "15");
  await moodle.stop();
});

Deno.test("waits for you to sign in, and does not ask again while that lasts", async () => {
  const { moodle, folder, run, course, messages } = await setUp();
  const asked = () => messages.filter((m) => /sign in/i.test(m)).length;
  moodle.session = "first";
  const address = await run(course);
  assert.equal(asked(), 1);
  await run(address);
  assert.equal(asked(), 1);
  moodle.session = "second";
  await holds(moodle, await run(address), folder);
  assert.equal(asked(), 2);
  assert.equal(moodle.askedToSignOut, false);
  await moodle.stop();
});

Deno.test("refuses addresses and folders it cannot use", async () => {
  const { moodle, folder, run } = await setUp();
  await assert.rejects(run(moodle.root + "/my/"), /address of the course page/);
  await assert.rejects(run(`${moodle.root}/mod/resource/view.php?id=${moodle.add({ type: "url" })}`), /not a File/);
  await Deno.writeTextFile(folder + "/it's.html", "");
  await assert.rejects(run(moodle.root + "/course/view.php?id=7"), /it's\.html/);
  await Deno.remove(folder + "/index.html");
  await assert.rejects(run(moodle.root + "/course/view.php?id=7"), /index\.html/);
  assert.equal(moodle.saves.length, 0);
  await moodle.stop();
});

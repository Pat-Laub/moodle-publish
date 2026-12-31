// Publishes a rendered Quarto website to a File item in Moodle:
//
//   quarto run _extensions/Pat-Laub/moodle-publish/publish.ts

import { openChrome } from "./chrome.ts";
import { batches, changes, listFiles, renamedByMoodle, zip } from "./site.ts";

const settingsFile = "_moodle.json";
// Kept beside the site in Moodle: what each published file held.
const listName = "moodle-publish.json";

type Options = {
  address: string;
  folder: string;
  name: string;
  profile: string;
  headless?: boolean;
  pause?: number;
  log?: (message: string) => void;
  onCreated?: (address: string) => Promise<void>;
};

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const count = (n: number) => `${n} file${n === 1 ? "" : "s"}`;

function readAddress(address: string) {
  const [, root, page, query] = address.trim().match(/^(https?:\/\/.+?)\/(course\/view|mod\/resource\/view)\.php\?([^#]*)/) ?? [];
  const asked = new URLSearchParams(query);
  const id = asked.get("id");
  if (!id || !/^\d+$/.test(id)) {
    throw new Error("Give the address of the course page in Moodle, which looks like https://moodle.example.edu/course/view.php?id=123");
  }
  return page === "course/view" ? { root, course: id, section: asked.get("section") ?? "0" } : { root, item: id };
}

export async function publish({ address, folder, name, profile, headless, pause = 20000, log = console.log, onCreated }: Options) {
  const { root, course, section, item: existing } = readAddress(address);
  const files = await listFiles(folder);
  delete files[listName];
  if (!files["index.html"]) throw new Error(`There is no index.html in ${folder}. Render the website first.`);
  const renamed = renamedByMoodle(Object.keys(files));
  if (renamed.length) {
    throw new Error(`Moodle would change these file names, which breaks links to them. Take out any of & < > " \` | ' : \\ and render again:\n  ${renamed.join("\n  ")}`);
  }
  const here = Object.fromEntries(Object.entries(files).map(([path, { hash }]) => [path, hash]));

  const chrome = await openChrome(address, profile, headless);
  const upload = await Deno.makeTempFile({ prefix: "moodle-publish-", suffix: ".zip" });
  try {
    const newItem = `add=resource&course=${course}&section=${section}&return=0`;
    let found, asked = false;
    for (let tries = 0; !found; tries++) {
      if (chrome.closed) throw new Error("The Chrome window was closed.");
      if (tries === 900) throw new Error("Gave up waiting. Check that you can edit this course in Moodle, then try again.");
      // The page is often between addresses while you sign in.
      found = await chrome.call("lookUp", root, existing ? `update=${existing}` : newItem).catch(() => undefined);
      if (!found && !asked && (found === null || tries === 15)) {
        asked = true;
        log("Sign in to Moodle in the Chrome window, as someone who can edit the course. Publishing starts by itself after that.");
        await chrome.call("signIn", root).catch(() => {});
      }
      if (!found) await wait(headless ? 500 : 1000);
    }
    if (!found.isFile) throw new Error("That address is not a File item in Moodle. Use the address of the course page to make a new one.");

    // Clicking in the window interrupts the page, so ask again.
    const read = async (name: string, ...args: unknown[]) => {
      for (let tries = 1; ; tries++) {
        try {
          return await chrome.call(name, ...args);
        } catch (error) {
          if (chrome.closed || tries === 5) throw error;
          await wait(1000);
        }
      }
    };

    let item = existing;
    const there: Record<string, string> = (item && await read("readList", root, item, listName)) || {};
    log(item ? `Updating "${found.name}"${found.hidden ? ", which is hidden from students" : ""}.` : `Making a hidden item called "${name}".`);

    const send = async (paths: string[], remove: string[], last: boolean) => {
      for (const path of paths) there[path] = here[path];
      for (const path of remove) delete there[path];
      const list = JSON.stringify(there);
      await Deno.writeFile(upload, await zip(folder, paths, { [listName]: list }));

      const isNew = !item;
      const activities = () => read("listActivities", root, course);
      const before = isNew ? (await activities()).map(({ id }: any) => id) : [];
      // A save can fail after Moodle has stored the files, so look before sending them again.
      const saved = async () => {
        item ??= (await activities()).find(({ id, text }: any) => !before.includes(id) && text.includes(name))?.id;
        return item && JSON.stringify(await read("readList", root, item, listName)) === list;
      };
      for (let tries = 1; ; tries++) {
        try {
          await chrome.offer(upload);
          await chrome.call("save", root, item ? `update=${item}&return=0` : newItem, { name: item ? null : name, remove, main: last });
          if (await saved()) break;
          throw new Error("Moodle did not keep the files");
        } catch (error) {
          if (chrome.closed) throw new Error("The Chrome window was closed. Run it again to carry on from here.");
          log(`  ${(error as Error).message}. Checking what Moodle has.`);
          await wait(pause);
          if (await saved().catch(() => false)) break;
          if (tries === 4) throw new Error("This upload keeps failing. Run it again later to carry on from here.");
        }
      }
      if (isNew) await onCreated?.(`${root}/mod/resource/view.php?id=${item}`);
    };

    const paths = Object.keys(here);
    let wrong: string[] = [];
    for (let round = 1; round <= 2; round++) {
      const { send: changed, remove } = changes(here, there);
      if (changed.length || remove.length) {
        log(`${count(changed.length)} to send, ${remove.length} to remove.`);
        const uploads = batches(changed, files);
        for (const [i, batch] of uploads.entries()) {
          const last = i === uploads.length - 1;
          const started = Date.now();
          await send(batch, last ? remove : [], last);
          log(`  Sent ${i + 1} of ${uploads.length} (${count(batch.length)}, ${Math.round((Date.now() - started) / 1000)} seconds)`);
        }
      }
      log(`The website is in Moodle. Comparing ${count(paths.length)} there with your copy, which can take a few minutes.`);
      const base = await read("filesAddress", root, item);
      wrong = [];
      for (let i = 0; i < paths.length; i += 200) {
        wrong.push(...await read("check", base, Object.fromEntries(paths.slice(i, i + 200).map((path) => [path, here[path]]))));
      }
      if (!wrong.length) {
        log(changed.length || remove.length ? "They all match." : "They all match, so there was nothing to send.");
        return `${root}/mod/resource/view.php?id=${item}`;
      }
      for (const path of wrong) delete there[path];
    }
    throw new Error(`These files are not the same in Moodle as here:\n  ${wrong.sort().join("\n  ")}`);
  } finally {
    await chrome.close();
    await Deno.remove(upload).catch(() => {});
  }
}

export async function siteFolder(render: boolean) {
  const quarto = (command: string, stdout: "inherit" | "piped") => new Deno.Command("quarto", { args: [command], stdout }).output();
  if (render && !(await quarto("render", "inherit")).success) throw new Error("The website did not render, so nothing was published.");
  const inspected = await quarto("inspect", "piped");
  if (!inspected.success) throw new Error("Run this in the folder of a Quarto website, the one that holds _quarto.yml.");
  return JSON.parse(new TextDecoder().decode(inspected.stdout)).config.project["output-dir"] ?? "_site";
}

export function readArguments(given: string[], saved: { address?: string; folder?: string }) {
  const args = [...given];
  const take = (flag: string, length: number) => {
    const at = args.indexOf(flag);
    return at < 0 ? [] : args.splice(at, length);
  };
  const render = !take("--no-render", 1).length;
  const name = take("--name", 2)[1] ?? "Course Website";
  const folder = take("--folder", 2)[1] ?? saved.folder;
  const unknown = args.find((arg) => arg.startsWith("-")) ?? args[1];
  if (unknown) throw new Error(`Did not expect "${unknown}". Put quotes around an address or a name with spaces in it.`);
  if (saved.address && args[0] && args[0] !== saved.address) {
    throw new Error(`This site is already published to ${saved.address}\nLeave out the address to update it, or delete ${settingsFile} to start again somewhere else.`);
  }
  return { address: args[0] ?? saved.address, name, folder, render };
}

async function main() {
  const saved = JSON.parse(await Deno.readTextFile(settingsFile).catch(() => "{}"));
  const { name, folder, render, address = prompt("Address of the course page in Moodle:") } = readArguments(Deno.args, saved);
  if (!address) return;
  readAddress(address);

  const home = Deno.env.get("LOCALAPPDATA") ?? `${Deno.env.get("HOME")}/${Deno.build.os === "darwin" ? "Library/Application Support" : ".config"}`;
  const remember = (address: string) => Deno.writeTextFile(settingsFile, JSON.stringify({ address, folder }, null, 2) + "\n");
  const published = await publish({
    address, name, folder: folder ?? await siteFolder(render),
    profile: `${home}/moodle-publish/chrome`, onCreated: remember,
  });
  await remember(published);
  console.log(`Published to ${published}`);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error((error as Error).message);
    Deno.exit(1);
  }
}

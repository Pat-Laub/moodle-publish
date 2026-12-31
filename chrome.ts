// A Chrome window that you can sign in to and the publisher can work in. It has
// its own profile, so it shares nothing with the Chrome that you normally use.

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function findChrome() {
  const env = (name: string) => Deno.env.get(name) ?? "";
  const places = {
    darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
    windows: [env("ProgramFiles"), env("ProgramFiles(x86)"), env("LOCALAPPDATA")].flatMap((folder) => [
      `${folder}\\Google\\Chrome\\Application\\chrome.exe`,
      `${folder}\\Microsoft\\Edge\\Application\\msedge.exe`,
    ]),
  }[Deno.build.os as string] ?? ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];
  for (const place of places) {
    if (await Deno.stat(place).then((s) => s.isFile, () => false)) return place;
  }
  throw new Error("Could not find Google Chrome or Microsoft Edge. Install one of them, then try again.");
}

export async function openChrome(address: string, profile: string, headless = false) {
  await Deno.mkdir(profile, { recursive: true });
  const portFile = `${profile}/DevToolsActivePort`;
  await Deno.remove(portFile).catch(() => {});
  const chrome = new Deno.Command(await findChrome(), {
    args: [
      `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check",
      // Keeps you signed in to Moodle from one run to the next.
      "--restore-last-session",
      ...(headless ? ["--headless=new"] : []),
    ],
    stdin: "null", stdout: "null", stderr: "null",
  }).spawn();
  let ended = false;
  chrome.status.then(() => ended = true);

  let endpoint = "";
  for (let tries = 0; !endpoint; tries++) {
    if (ended || tries > 150) throw new Error("Chrome did not start. If a window from an earlier run is still open, close it and try again.");
    await wait(200);
    const [port, path] = (await Deno.readTextFile(portFile).catch(() => "")).split("\n");
    if (path) endpoint = `ws://127.0.0.1:${port}${path}`;
  }

  const socket = new WebSocket(endpoint);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = () => fail(new Error("Could not connect to Chrome."));
  });
  let next = 1;
  const waiting = new Map<number, { done: (value: any) => void; fail: (error: Error) => void }>();
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    const caller = waiting.get(id);
    waiting.delete(id);
    if (error) caller?.fail(new Error(error.message));
    else caller?.done(result);
  };
  socket.onclose = () => {
    ended = true;
    for (const { fail } of waiting.values()) fail(new Error("The Chrome window was closed."));
  };
  const send = (method: string, params = {}, sessionId?: string): Promise<any> => {
    if (ended) return Promise.reject(new Error("The Chrome window was closed."));
    return new Promise((done, fail) => {
      waiting.set(next, { done, fail });
      socket.send(JSON.stringify({ id: next++, method, params, sessionId }));
    });
  };

  const { targetId } = await send("Target.createTarget", { url: address });
  for (const old of (await send("Target.getTargets")).targetInfos) {
    if (old.type === "page" && old.targetId !== targetId) await send("Target.closeTarget", { targetId: old.targetId });
  }
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const script = await Deno.readTextFile(new URL("moodle-page.js", import.meta.url));

  const evaluate = async (expression: string, returnByValue = true) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue, awaitPromise: true }, sessionId);
    if (exceptionDetails) throw new Error((exceptionDetails.exception?.description ?? exceptionDetails.text).split("\n")[0].replace(/^Error: /, ""));
    return result;
  };

  return {
    get closed() {
      return ended;
    },
    // Runs one of the functions in moodle-page.js, in the page.
    async call(name: string, ...args: unknown[]) {
      return (await evaluate(`(async () => { ${script}\nreturn await ${name}(...${JSON.stringify(args)}); })()`)).value;
    },
    // Puts a file where the page can upload it from.
    async offer(path: string) {
      const input = await evaluate(`window.moodlePublish = Object.assign(document.createElement("input"), { type: "file" })`, false);
      await send("DOM.setFileInputFiles", { files: [path], objectId: input.objectId }, sessionId);
    },
    async close() {
      await send("Browser.close").catch(() => {});
      await chrome.status;
    },
  };
}

// The website on this computer: what is in it, what has changed, and how to
// split it into uploads. Nothing here knows about Moodle except the names it
// would change.

export type Files = Record<string, { size: number; hash: string }>;

export async function listFiles(folder: string, prefix = ""): Promise<Files> {
  const files: Files = {};
  for await (const entry of Deno.readDir(`${folder}/${prefix}`)) {
    // The slide overview works without its thumbnails, and they can be half of a site's files.
    if (entry.name.startsWith(".") || entry.name.endsWith(".thumbs")) continue;
    const name = prefix + entry.name;
    if (entry.isDirectory) Object.assign(files, await listFiles(folder, name + "/"));
    else {
      const bytes = await Deno.readFile(`${folder}/${name}`);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      files[name] = { size: bytes.length, hash: [...digest].map((b) => b.toString(16).padStart(2, "0")).join("") };
    }
  }
  return files;
}

// Moodle drops these characters from file names, which breaks links to them.
export const renamedByMoodle = (names: string[]) => names.filter((name) => /[\x00-\x1f\x7f&<>"`|':\\]/.test(name));

export function changes(here: Record<string, string>, there: Record<string, string>) {
  return {
    send: Object.keys(here).filter((name) => here[name] !== there[name]),
    remove: Object.keys(there).filter((name) => !(name in here)),
  };
}

// The home page goes last, so that a new site has no front door until the rest is there.
export function batches(names: string[], files: Files, mostFiles = 250, mostBytes = 50e6) {
  const home = "index.html";
  const ordered = names.filter((name) => name !== home).sort();
  if (names.includes(home)) ordered.push(home);
  const split: string[][] = [[]];
  let size = 0;
  for (const name of ordered) {
    const last = split.at(-1)!;
    if (last.length && (last.length >= mostFiles || size + files[name].size > mostBytes)) {
      split.push([]);
      size = 0;
    }
    split.at(-1)!.push(name);
    size += files[name].size;
  }
  return split;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

function crc32(bytes: Uint8Array) {
  let crc = ~0;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}

export async function zip(folder: string, names: string[], extra: Record<string, string> = {}) {
  const text = new TextEncoder();
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let at = 0;
  // The fields are 2 or 4 bytes long, as [value, length].
  const record = (fields: [number, number][], name: Uint8Array) => {
    const bytes = new Uint8Array(fields.reduce((sum, [, length]) => sum + length, 0) + name.length);
    const view = new DataView(bytes.buffer);
    let offset = 0;
    for (const [value, length] of fields) {
      if (length === 2) view.setUint16(offset, value, true);
      else view.setUint32(offset, value, true);
      offset += length;
    }
    bytes.set(name, offset);
    return bytes;
  };
  const add = async (path: string, bytes: Uint8Array) => {
    const packed = new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
    const name = text.encode(path);
    // Version 2.0, names in UTF-8, deflated, 1 January 2026.
    const common: [number, number][] = [[20, 2], [0x800, 2], [8, 2], [0, 2], [0x5c21, 2], [crc32(bytes), 4], [packed.length, 4], [bytes.length, 4], [name.length, 2], [0, 2]];
    const header = record([[0x04034b50, 4], ...common], name);
    directory.push(record([[0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]], name));
    parts.push(header, packed);
    at += header.length + packed.length;
  };
  for (const name of names) await add(name, await Deno.readFile(`${folder}/${name}`));
  for (const [name, contents] of Object.entries(extra)) await add(name, text.encode(contents));
  const length = directory.reduce((sum, bytes) => sum + bytes.length, 0);
  const end = record([[0x06054b50, 4], [0, 2], [0, 2], [directory.length, 2], [directory.length, 2], [length, 4], [at, 4], [0, 2]], new Uint8Array());
  return new Uint8Array(await new Blob([...parts, ...directory, end] as BlobPart[]).arrayBuffer());
}

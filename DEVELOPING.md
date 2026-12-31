# Developing moodle-publish

Notes for working on the extension itself. To use it, start with the [README](README.md).

## How it works

Moodle has no way for a teacher to upload files from a script, so this fills in the forms for adding a
File, inside a browser where you have signed in.

- `publish.ts` is the command: it decides what to send, and tries again when something fails.
- `site.ts` reads the website, compares it with the last one, and splits it into zip files. It knows
  nothing about Moodle except which characters it takes out of file names.
- `chrome.ts` starts Chrome and runs code in its page.
- `moodle-page.js` is that code: the only part that knows Moodle's forms.

For another system, such as Brightspace, only `moodle-page.js` and the addresses in `publish.ts` should
need replacing.

What Moodle holds is recorded in `moodle-publish.json`, a list of files and their SHA-1 hashes that
travels with each upload. So the list and the files always change together, and a run that stopped part
of the way can tell what arrived.

Each save adds at most 250 files, as Moodle takes too long over a save with more than about a thousand
new ones, gives up and keeps none of them.

At the end, every file is compared with the SHA-1 that Moodle gives as its ETag. If there is none, the
file is downloaded and compared instead. One Moodle slowed to about 12 answers a second after the first
few hundred, so asking for more at once does not help.

## Testing

Quarto comes with the version of Deno that it uses, so nothing else needs installing. On a Mac:

```sh
/Applications/quarto/bin/tools/aarch64/deno test -A --parallel
```

The tests open Chrome without a window, against a small stand-in for Moodle (`test/fake-moodle.ts`).
They need `unzip` and `python3`. After a change to `moodle-page.js`, try it on a hidden item in a real
course as well.

## Releasing

Raise the version in `_extension.yml` and commit it, then run `release-extension`,
which tags the extension's folder on its own as `vX.Y.Z`. Projects pick the release up
with `update-extensions`.

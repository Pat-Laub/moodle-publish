import assert from "node:assert/strict";
import { readArguments } from "../_extensions/Pat-Laub/moodle-publish/publish.ts";

const course = "https://moodle.example.edu/course/view.php?id=7";
const item = "https://moodle.example.edu/mod/resource/view.php?id=9";

Deno.test("reads the address and options in any order", () => {
  assert.deepEqual(readArguments(["--name", "Notes", course, "--no-render"], {}), { address: course, name: "Notes", folder: undefined, render: false });
  assert.deepEqual(readArguments(["--folder", "docs"], { address: item }), { address: item, name: "Course Website", folder: "docs", render: true });
  assert.equal(readArguments([], { address: item, folder: "docs" }).folder, "docs");
  assert.throws(() => readArguments([course, "--nmae"], {}), /--nmae/);
});

Deno.test("does not make a second item for the same site", () => {
  assert.throws(() => readArguments([course], { address: item }), /already published/);
  assert.equal(readArguments([item], { address: item }).address, item);
});

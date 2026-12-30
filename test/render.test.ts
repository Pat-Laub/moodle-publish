import assert from "node:assert/strict";
import { siteFolder } from "../_extensions/Pat-Laub/moodle-publish/publish.ts";

Deno.test("renders the project and finds its output folder", async () => {
  const project = await Deno.makeTempDir({ prefix: "project-" });
  await Deno.writeTextFile(project + "/_quarto.yml", "project:\n  type: website\n  output-dir: docs\n");
  await Deno.writeTextFile(project + "/index.qmd", "Hello");
  const start = Deno.cwd();
  Deno.chdir(project);
  try {
    assert.equal(await siteFolder(true), "docs");
    assert.ok((await Deno.stat("docs/index.html")).isFile);
    await Deno.remove("docs", { recursive: true });
    assert.equal(await siteFolder(false), "docs");
    await assert.rejects(Deno.stat("docs"));
  } finally {
    Deno.chdir(start);
    await Deno.remove(project, { recursive: true });
  }
});

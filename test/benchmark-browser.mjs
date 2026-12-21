// Run after npm run build with the optional dependencies and CHROME set.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const cwd = await mkdtemp(fileURLToPath(new URL("./.benchmark-", import.meta.url)));
try {
  // Establish the actual top k without a filter before testing the filtered query.
  // Keep each title the same length and vary term frequency to avoid ranking ties.
  const rows = ["a1", "a2", "a3", "b1", "b2", "b3"].map((id, i) =>
    [id, ("river ".repeat(6 - i) + "stone ".repeat(i)).trim(), id[0]].join(","),
  );
  await writeFile(join(cwd, "data.csv"), ["id,title,kind", ...rows].join("\n"));
  for (const name of ["json", "pagefind", "grouped"]) {
    const engine = name === "grouped" ? "pagefind" : name;
    await writeFile(
      join(cwd, name + ".ts"),
      `
      import { table, text } from "static-db-builder"
      import { ${engine} } from "static-db-builder/${engine}"
      const t = table({id:text(), title:text(), kind:text()})
      export default ${engine}(t,{${name === "grouped" ? "projection:'grouped'," : ""}fields:[t.title],filterBy:[t.kind],select:[t.id,t.kind],language:"en"})
    `,
    );
  }
  for (const correct of [true, false]) {
    const inputs = [1, 2, 3].flatMap((limit) => [
      { q: "river", limit, expected: ["a1", "a2", "a3"].slice(0, limit) },
      {
        q: "river",
        limit,
        where: { kind: "b" },
        expected: correct ? ["b1", "b2", "b3"].slice(0, limit) : [],
      },
    ]);
    inputs.push({ q: "ive", limit: 2 });
    await writeFile(
      join(cwd, "sdb.config.ts"),
      `
      import { csv } from "static-db-builder/build"
      export default { source:csv("./data.csv"), destination:{ host:"workers-assets", pin:{bundled:true}, path:"search",manifest:"index.json" } }
      export const benchmark = {
        candidates:{json:"json.ts",pagefind:"pagefind.ts",grouped:"grouped.ts"},index:"articles",id:"id",
        inputs:${JSON.stringify(inputs)}
      }
    `,
    );
    const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
    const result = spawnSync(process.execPath, [cli, "benchmark"], { cwd, encoding: "utf8" });
    assert.equal(result.status, correct ? 0 : 1, result.stderr || result.stdout.slice(-3500));
    const report = JSON.parse(result.stdout.trim().split("\n").at(-1));
    assert.equal(report.queries, 7);
    assert.deepEqual(
      report.candidates.map((c) => c.layout?.mode),
      [undefined, "single", "grouped"],
    );
    assert.deepEqual(report.candidates[2].layout.starts, [0, 3]);
    for (const diff of report.differences) assert.deepEqual(diff.ids.pagefind, diff.ids.grouped);
    assert.deepEqual(
      report.differences.map((d) => d.input.q),
      ["ive"],
    );
    for (const candidate of report.candidates) {
      assert.deepEqual(
        candidate.failures,
        correct
          ? []
          : inputs.filter((i) => i.where).map((input) => ({ input, errors: ["expected set"] })),
        candidate.name,
      );
      assert.equal(candidate.passed, correct);
      assert.ok(candidate.bytes.total > 0 && candidate.reads.total > 0 && candidate.readerGzip > 0);
    }
    assert.ok(report.candidates[1].loadedCodeGzip > report.candidates[1].readerGzip);
  }
} finally {
  await rm(cwd, { recursive: true, force: true });
}

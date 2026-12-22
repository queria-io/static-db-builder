import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openAssets } from "../dist/engine.js";
import { schemaKey } from "../dist/logical.js";

/** The smallest engine with its own files. Tests of the engine boundary run it without a browser. */
export function scan(table, { fields, filterBy, select }) {
  const names = (columns) => columns.map((column) => column.name);
  const spec = { fields: names(fields), filterBy: names(filterBy), select: names(select) };
  return {
    openAssets,
    engine: "test-scan",
    logical: table[schemaKey],
    contract: spec,
    async write({ db, rows, out }) {
      const result = await db.runAndReadAll(`select * from ${rows}`);
      await writeFile(join(out, "rows.json"), JSON.stringify(result.getRowObjects()));
    },
    bindAssets({ files }) {
      return {
        async search(q, { limit = Infinity, where = {} } = {}) {
          const rows = JSON.parse(new TextDecoder().decode(await files("rows.json")));
          return rows
            .filter(
              (row) =>
                Object.entries(where).every(([k, v]) => row[k] === v) &&
                spec.fields.some((k) => row[k].toLowerCase().includes(q.toLowerCase())),
            )
            .slice(0, limit)
            .map((row) => ({ row: Object.fromEntries(spec.select.map((k) => [k, row[k]])) }));
        },
      };
    },
  };
}

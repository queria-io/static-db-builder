import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { createClient } from "static-db-builder/client";

// Resolve the demo's imports from this checkout even without a site install.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "static-db-builder" || name.startsWith("static-db-builder/"))
      return next(name, { ...context, parentURL: import.meta.url });
    return next(name, context);
  },
});
const { search } = await import("../../site/demo/src/sdb.generated.ts");
hooks.deregister();

const base = "https://sdb.staticdatabase.org/demo/";
for (const [table, term] of [["artworks", "chair"], ["works", "日本"]]) {
  let bytes = 0, previous = 0, cursor, manifest;
  const statuses = [];
  const start = performance.now();
  const db = await createClient(search, {
    async files(path) {
      const url = new URL(path, base);
      assert.ok(url.href.startsWith(base + "sdb/"));
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000) });
      assert.equal(response.status, 200, path + " returned " + response.status);
      statuses.push(response.status);
      const body = await response.arrayBuffer();
      bytes += body.byteLength;
      if (path.endsWith("/manifest.json"))
        manifest = createHash("sha256").update(new Uint8Array(body)).digest("hex");
      return body;
    },
  });
  for (let page = 1; page <= 2; page++) {
    const result = await db[table].search.page(term, { limit: 20, cursor });
    const ms = performance.now() - start;
    assert.equal(result.rows.length, 20);
    for (const { id, title } of result.rows) {
      assert.ok(id > previous);
      assert.ok(title.normalize("NFKC").toLowerCase().includes(term));
      previous = id;
    }
    cursor = result.nextCursor;
    if (page === 1) assert.ok(result.hasMore && cursor);
    console.log({ table, term, page, manifest, statuses, bytes, ms });
  }
}

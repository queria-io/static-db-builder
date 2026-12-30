import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { contains } from "static-db-builder/engine/parquet";
import { local } from "static-db-builder/host/local";
import { csv } from "static-db-builder/source/csv";

test("contains pages resume in order after filtering and checking the entire title", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdb-contains-pages-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "node_modules"));
  await symlink(
    fileURLToPath(new URL("..", import.meta.url)),
    join(root, "node_modules/static-db-builder"),
  );
  // Both bigrams of ABC occur in every row. Only the last 40 rows match the full query.
  const items = Array.from({ length: 192 }, (_, i) => ({
    id: i + 1,
    title: i < 152 ? "AB BC" : "ＡＢＣ",
    category: i % 2 ? "east" : "west",
  }));
  const file = join(root, "items.csv");
  const csvRows = items.map(({ id, title, category }) => [id, title, category].join(","));
  await writeFile(file, "id,title,category\n" + csvRows.reverse().join("\n") + "\n");
  const output = join(root, "sdb.generated.ts");
  const config = {
    source: csv({ items: file }, { snapshotDir: join(root, "cache") }),
    host: local(join(root, "public/sdb")),
    output,
  };
  const options = { order: ["id"], filterBy: "category" };
  await buildProject({
    ...config,
    indexes: {
      items: {
        plain: contains("title", options),
        small: contains("title", { ...options, postingRows: 512 }),
        unfiltered: contains("title", { postingRows: 32, order: ["id desc"] }),
        paged: contains("title", {
          ...options,
          postingRows: 32,
          layout: { postings: { buckets: 32 } },
        }),
      },
    },
  });
  const { search } = await import(pathToFileURL(output).href);
  const open = async () => {
    let bytes = 0;
    const db = await createClient(search, {
      async files(path) {
        const buffer = await readFile(join(root, "public", path));
        bytes += buffer.byteLength;
        return new Uint8Array(buffer).buffer;
      },
    });
    return { ...db.items, bytes: () => bytes };
  };

  const full = await open();
  assert.deepEqual(await full.paged("ab"), items);
  const client = await open();
  const { paged, plain } = client;
  const first = await paged.page("ab", { limit: 20 });
  assert.deepEqual(first.rows, items.slice(0, 20));
  assert.equal(first.hasMore, true);
  assert.ok(first.nextCursor);
  assert.ok(client.bytes() < full.bytes(), "the first page should leave some files unread");

  async function collect(search, text, where, limit, expected) {
    const result = [];
    let cursor;
    do {
      const page = await search.page(text, { limit, where, cursor });
      assert.deepEqual(page.rows, expected.slice(result.length, result.length + limit));
      result.push(...page.rows);
      assert.equal(page.hasMore, result.length < expected.length);
      assert.equal(page.nextCursor !== undefined, page.hasMore);
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(result, expected);
  }

  await collect(paged, "ab", undefined, 20, items);
  await collect(paged, "ab", { category: ["west", "east", "east"] }, 32, items);
  await collect(paged, "ab", { category: "missing" }, 10, []);
  await collect(client.small, "ab", undefined, 64, items);
  await collect(client.unfiltered, "ab", undefined, 20, [...items].reverse());
  await collect(
    paged,
    "abc",
    { category: "east" },
    20,
    items.slice(152).filter((x) => x.category === "east"),
  );
  await collect(paged, "abc", undefined, 20, items.slice(152));
  await collect(
    paged,
    "ab",
    { category: "east" },
    7,
    items.filter((item) => item.category === "east"),
  );
  await collect(paged, "abc", { category: [] }, 1, []);
  await collect(paged, "bcab", undefined, 10, []);
  await collect(plain, "abc", undefined, 11, items.slice(152));
  assert.deepEqual(await paged("abc", { limit: 5 }), items.slice(152, 157));

  const invalid = { code: "SDB_INVALID_ARGUMENT" };
  for (const limit of [undefined, 0, -1, 1.5, Infinity])
    await assert.rejects(paged.page("ab", { limit }), invalid);
  const next = { limit: 20, cursor: first.nextCursor };
  await assert.rejects(paged.page("ab", { ...next, cursor: {} }), invalid);
  await assert.rejects(paged.page("abc", next), invalid);
  await assert.rejects(paged.page("ab", { ...next, where: { category: "east" } }), invalid);
  await assert.rejects(full.paged.page("ab", next), invalid);
  const second = await paged.page("ab", next);
  second.rows[0].id = -1;
  assert.deepEqual((await paged.page("ab", next)).rows, items.slice(20, 40));
  await assert.rejects(
    paged.page("ab", { ...next, cursor: JSON.parse(JSON.stringify(first.nextCursor)) }),
    invalid,
  );

  for (const extra of [
    { postingRows: 0 },
    { postingRows: 1.5 },
    { document: "id" },
    { select: ["id"] },
  ]) {
    await assert.rejects(async () => {
      const bad = contains("title", { postingRows: 32, ...extra });
      await buildProject({ ...config, indexes: { items: { bad } } });
    }, /postingRows/);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setImmediate as nextTurn } from "node:timers/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { parquetMetadata, parquetReadObjects } from "hyparquet";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { contains } from "static-db-builder/engine/parquet";
import { local } from "static-db-builder/host/local";
import { csv } from "static-db-builder/source/csv";

async function projectRoot(t) {
  const root = await mkdtemp(join(tmpdir(), "sdb-contains-pages-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "node_modules"));
  await symlink(
    fileURLToPath(new URL("..", import.meta.url)),
    join(root, "node_modules/static-db-builder"),
  );
  return root;
}

test("contains pages isolate each batch of a frequent term and group single-batch terms", async (t) => {
  const root = await projectRoot(t);
  const file = join(root, "items.csv");
  // The colon is part of the term as well as the separator in the posting key.
  await writeFile(file, "id,title\n1,a:cd\n2,a:cd\n3,a:\n4,a:\n5,a:\n");
  const output = join(root, "sdb.generated.ts");
  await buildProject({
    source: csv({ items: file }, { snapshotDir: join(root, "cache") }),
    host: local(join(root, "public/sdb")),
    output,
    indexes: { items: { paged: contains("title", { postingRows: 2, order: ["id"] }) } },
  });
  const { search } = await import(pathToFileURL(output).href);
  const batches = [];
  const manifest = JSON.parse(await readFile(join(root, "public/sdb/manifest.json"), "utf8"));
  assert.ok(!("postingStarts" in manifest.engines.parquet.metadata));
  let firstFile;
  const compressors = { ZSTD: (data) => zstdDecompressSync(data) };
  const db = await createClient(search, {
    async files(path) {
      const file = new Uint8Array(await readFile(join(root, "public", path))).buffer;
      if (path.includes("/terms/")) {
        const entries = await parquetReadObjects({ file, compressors });
        const term = entries.find((entry) => entry.g === "a:");
        assert.deepEqual(Object.keys(term).sort(), ["df", "first_file", "g"]);
        firstFile = term.first_file;
        assert.ok(Number.isInteger(firstFile));
        assert.equal(entries.find((entry) => entry.g === ":c").first_file, null);
      }
      if (path.includes("/rare/")) {
        if (batches.length < 3)
          assert.ok(path.endsWith("/" + (firstFile + batches.length) + ".parquet"));
        if (!batches.length) {
          const columns = parquetMetadata(file).row_groups[0].columns;
          const rank = columns.find((c) => c.meta_data.path_in_schema[0] === "sdb_rank");
          assert.ok(rank.meta_data.encodings.includes("DELTA_BINARY_PACKED"));
        }
        const rows = await parquetReadObjects({ file, compressors });
        batches.push(rows.map((row) => row.g).sort());
      }
      return file;
    },
  });
  const first = await db.items.paged.page("a:", { limit: 1 });
  assert.deepEqual(batches, [["0:a:", "0:a:"]]);
  const rest = await db.items.paged.page("a:", { limit: 4, cursor: first.nextCursor });
  assert.deepEqual([...first.rows, ...rest.rows].map((row) => row.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(batches.slice(1), [["1:a:", "1:a:"], ["2:a:"]]);
  await db.items.paged.page(":c", { limit: 1 });
  assert.deepEqual(batches.slice(3), [["0::c", "0::c", "0:cd", "0:cd"]]);
});

test("contains pages share files when the remaining budget cannot fit the whole term", async (t) => {
  const root = await projectRoot(t);
  const file = join(root, "items.csv");
  await writeFile(file, "id,title\n1,ab\n2,ab\n3,ab\n4,ab\n5,ab\n");
  const output = join(root, "sdb.generated.ts");
  await buildProject({
    source: csv({ items: file }, { snapshotDir: join(root, "cache") }),
    host: { ...local(join(root, "public/sdb")), maxFiles: 4 },
    output,
    indexes: { items: { paged: contains("title", { postingRows: 2, order: ["id"] }) } },
  });
  const { search } = await import(pathToFileURL(output).href);
  const files = new Set();
  const db = await createClient(search, {
    async files(path) {
      if (path.includes("/rare/")) files.add(path);
      return new Uint8Array(await readFile(join(root, "public", path))).buffer;
    },
  });
  assert.deepEqual((await db.items.paged("ab")).map((row) => row.id), [1, 2, 3, 4, 5]);
  assert.equal(files.size, 1);
});

async function singleRowBatches(t, count) {
  const root = await projectRoot(t);
  const file = join(root, "items.csv");
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  await writeFile(file, "id,title\n" + ids.map((id) => id + ",ab\n").join(""));
  const output = join(root, "sdb.generated.ts");
  await buildProject({
    source: csv({ items: file }, { snapshotDir: join(root, "cache") }),
    host: local(join(root, "public/sdb")),
    output,
    indexes: { items: { paged: contains("title", { postingRows: 1, order: ["id"] }) } },
  });
  const { search } = await import(pathToFileURL(output).href);
  return { root, search, ids };
}

test("contains reads up to 32 batches in parallel and ramps up for limits and pages", async (t) => {
  const { root, search, ids } = await singleRowBatches(t, 98);
  const pending = [];
  const waves = [];
  const db = await createClient(search, {
    async files(path) {
      const data = new Uint8Array(readFileSync(join(root, "public", path))).buffer;
      if (!path.includes("/rare/")) return data;
      // Count requests issued before any finishes. Complete each group in reverse order.
      return new Promise((resolve) => {
        pending.push(() => resolve(data));
        if (pending.length === 1)
          setImmediate(() => {
            waves.push(pending.length);
            while (pending.length) pending.pop()();
          });
      });
    },
  });
  const { paged } = db.items;
  const id = (row) => row.id;
  assert.deepEqual((await paged("ab")).map(id), ids);
  assert.deepEqual(waves.splice(0), [32, 32, 32, 2]);
  assert.deepEqual((await paged("ab", { limit: 64 })).map(id), ids.slice(0, 64));
  assert.deepEqual(waves.splice(0), [1, 2, 4, 8, 16, 32, 32]);

  const first = await paged.page("ab", { limit: 64 });
  assert.deepEqual(first.rows.map(id), ids.slice(0, 64));
  assert.deepEqual(waves.splice(0), [1, 2, 4, 8, 16, 32, 32]);
  const second = await paged.page("ab", { limit: 20, cursor: first.nextCursor });
  assert.deepEqual(second.rows.map(id), ids.slice(64, 84));
  assert.deepEqual(waves, []);
  const last = await paged.page("ab", { limit: 20, cursor: second.nextCursor });
  assert.deepEqual(last.rows.map(id), ids.slice(84));
  assert.equal(last.hasMore, false);
  assert.deepEqual(waves, [1, 2]);
});

test("contains cancels HTTP reads without affecting retries or other searches", async (t) => {
  const { root, search } = await singleRowBatches(t, 40);
  const open = async (intercept) => {
    const db = await createClient(search, {
      from: "https://example.test/",
      async fetch(url, init) {
        const path = new URL(url).pathname;
        if (path.endsWith(".parquet")) await intercept(path, init?.signal);
        return new Response(readFileSync(join(root, "public", path)));
      },
    });
    return db.items.paged;
  };

  await t.test("an already aborted signal starts no requests", async () => {
    const reads = [];
    const paged = await open((path) => reads.push(path));
    const signal = AbortSignal.abort();
    await assert.rejects(paged("ab", { signal }), { name: "AbortError" });
    await assert.rejects(paged.page("ab", { limit: 1, signal }), { name: "AbortError" });
    assert.deepEqual(reads, []);
  });

  await t.test("a cancelled dictionary read does not poison the cache", async () => {
    const controller = new AbortController();
    let dictionaries = 0;
    const paged = await open(async (path, signal) => {
      if (path.includes("/terms/") && ++dictionaries === 1) {
        await nextTurn();
        controller.abort(new Error("superseded"));
        signal.throwIfAborted();
      }
    });
    await assert.rejects(paged("ab", { signal: controller.signal }), (e) => e === controller.signal.reason);
    assert.deepEqual((await paged("ab", { limit: 1 })).map((r) => r.id), [1]);
    assert.equal(dictionaries, 2);
  });

  await t.test("abort stops every pending request and prevents the next batch", async () => {
    const controller = new AbortController();
    const reads = [];
    const paged = await open(async (path, signal) => {
      if (!path.includes("/rare/")) return;
      reads.push(signal);
      await nextTurn();
      controller.abort();
      signal.throwIfAborted();
    });
    await assert.rejects(paged("ab", { signal: controller.signal }), { name: "AbortError" });
    assert.equal(reads.length, 32);
    assert.ok(reads.every((signal) => signal.aborted));
  });

  await t.test("cancelling a page does not consume its cursor", async () => {
    const controller = new AbortController();
    let interrupt = false;
    const paged = await open(async (path, signal) => {
      if (!interrupt || !path.includes("/rare/")) return;
      await nextTurn();
      controller.abort();
      signal.throwIfAborted();
    });
    const { nextCursor: cursor } = await paged.page("ab", { limit: 1 });
    interrupt = true;
    await assert.rejects(paged.page("ab", { limit: 3, cursor, signal: controller.signal }), {
      name: "AbortError",
    });
    interrupt = false;
    const retry = await paged.page("ab", { limit: 3, cursor });
    assert.deepEqual(retry.rows.map((r) => r.id), [2, 3, 4]);
  });

  await t.test("another consumer can finish a shared request", async () => {
    const first = new AbortController();
    const second = new AbortController();
    let requests = 0;
    const paged = await open(async (path, signal) => {
      if (!path.includes("/rare/")) return;
      requests++;
      await nextTurn();
      first.abort();
      assert.ok(!signal.aborted);
    });
    await paged.preload("ab");
    const [, result] = await Promise.all([
      assert.rejects(paged("ab", { limit: 1, signal: first.signal }), { name: "AbortError" }),
      paged("ab", { limit: 1, signal: second.signal }),
    ]);
    assert.deepEqual(result.map((r) => r.id), [1]);
    assert.equal(requests, 1);
  });
});

test("contains pages resume in order after filtering and checking the entire title", async (t) => {
  const root = await projectRoot(t);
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
  await collect(paged, "bc", undefined, 20, items);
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
    { postingRows: "invalid" },
    { postingRows: "auto", select: ["id"] },
    { postingRows: "auto", document: "id" },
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

test("automatic batches respond to read and file budgets without changing the client", async (t) => {
  const root = await projectRoot(t);
  const file = join(root, "items.csv");
  const ids = Array.from({ length: 4096 }, (_, i) => i + 1);
  await writeFile(file, "id,title\n" + ids.map((id) => id + ",ab").join("\n") + "\n");
  const output = join(root, "sdb.generated.ts");
  const folder = join(root, "public/sdb");
  async function build(maxReadBytes, maxFiles, options = { postingRows: "auto" }) {
    await buildProject({
      source: csv({ items: file }, { snapshotDir: join(root, "cache") }),
      host: { ...local(folder), maxFiles },
      limits: { maxReadBytes },
      output,
      indexes: { items: { search: contains("title", { ...options, order: ["id"] }) } },
    });
    const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
    const [size] = Object.values(manifest.engines.parquet.metadata.postingRows ?? {});
    const { search } = await import(pathToFileURL(output).href + "?mode=" + (options.postingRows ?? "omitted"));
    const db = await createClient(search, {
      async files(path) {
        return new Uint8Array(await readFile(join(root, "public", path))).buffer;
      },
    });
    assert.deepEqual((await db.items.search("ab")).map((row) => row.id), ids);
    return size;
  }
  assert.equal(await build(2048, 1000, {}), undefined);
  const small = await build(2048, 1000);
  assert.ok(small > 0);
  assert.ok((await build(65536, 1000)) > small);
  assert.ok((await build(2048, 8)) > small);
});

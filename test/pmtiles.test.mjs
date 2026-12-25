import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PMTiles } from "pmtiles";
import { buildProject } from "static-db-builder/build";
import { createClient } from "static-db-builder/client";
import { pmtiles } from "static-db-builder/engine/pmtiles";
import { objectStorage } from "static-db-builder/host/object-storage";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { csv } from "static-db-builder/source/csv";

const root = fileURLToPath(new URL("..", import.meta.url));
const varint = (n) => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);

/** One uncompressed tile, 0/0/0. metadata fills the space before the tile. */
function archive(tile, metadata = "{}") {
  const directory = Buffer.from([1, 0, 1, tile.length, 1].flatMap(varint));
  const json = Buffer.from(metadata);
  const at = [127, 127 + directory.length, 127 + directory.length + json.length];
  const header = Buffer.alloc(127);
  header.write("PMTiles");
  header[7] = 3;
  const numbers = [at[0], directory.length, at[1], json.length, at[2], 0, at[2], tile.length];
  numbers.forEach((n, i) => header.writeBigUInt64LE(BigInt(n), 8 + 8 * i));
  header[97] = header[98] = 1;
  return Buffer.concat([header, directory, json, Buffer.from(tile)]);
}
const digest = (data) => createHash("sha256").update(data).digest("hex");

async function setup(t, archives) {
  const dir = await mkdtemp(join(tmpdir(), "sdb-pmtiles-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "node_modules"));
  await symlink(root, join(dir, "node_modules/static-db-builder"));
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  await mkdir(join(dir, "files"));
  const lines = await Promise.all(
    Object.entries(archives).map(async ([name, data], i) => {
      await writeFile(join(dir, "files", `${i}.pmtiles`), data);
      return `${name},${i}.pmtiles,${digest(data)}`;
    }),
  );
  const table = join(dir, "maps.csv");
  await writeFile(table, ["name,file,sha256", ...lines].join("\n"));
  const output = join(dir, "sdb.generated.ts");
  const outDir = join(dir, "public");
  const build = (host = objectStorage(), options = {}) =>
    buildProject({
      source: csv({ maps: table }),
      host: { ...host, directory: join(outDir, "data") },
      output,
      indexes: {
        maps: { tiles: pmtiles("name", { file: "file", sha256: "sha256", from: join(dir, "files"), ...options }) },
      },
      check: false,
    });
  async function connect(reads) {
    const { search } = await import(pathToFileURL(output).href);
    const manifest = JSON.parse(await readFile(join(outDir, "data/manifest.json"), "utf8"));
    const range = async (path, offset, length) => {
      reads.push([offset, length]);
      const handle = await open(join(outDir, path.replace(/^builds\/[^/]+\//, "")));
      try {
        const { buffer, bytesRead } = await handle.read(new Uint8Array(length), 0, length, offset);
        return buffer.slice(0, bytesRead).buffer;
      } finally {
        await handle.close();
      }
    };
    return createClient(search, { files: async () => null, range, manifest });
  }
  return { build, connect, table, files: async () => (await readdir(outDir, { recursive: true })).filter((f) => f.endsWith(".pmtiles")) };
}
const tileOf = async (source) =>
  Buffer.from((await new PMTiles(source).getZxy(0, 0, 0)).data).toString();

test("opens each archive by name with the pmtiles library", async (t) => {
  const large = "x".repeat(40_000);
  const { build, connect, files } = await setup(t, {
    small: archive(Buffer.from("small")),
    same: archive(Buffer.from("small")),
    large: archive(Buffer.from(large)),
    described: archive(Buffer.from("described"), JSON.stringify({ text: large })),
  });
  await build();
  assert.equal((await files()).length, 3, "equal archives are kept once");
  const reads = [];
  const db = await connect(reads);

  assert.equal(await tileOf(db.maps.tiles("small")), "small");
  assert.equal(await tileOf(db.maps.tiles("large")), large);
  assert.equal(await tileOf(db.maps.tiles("described")), "described");
  assert.deepEqual(reads.map(([, length]) => length), [5, 40_000, 9], "the first read is the tile");
  assert.equal(db.maps.tiles("small").getKey(), db.maps.tiles("same").getKey());
  assert.throws(() => db.maps.tiles("toString"), /Unknown archive toString. Found: /);
});

test("stops for files that do not match and hosts without ranges", async (t) => {
  const { build, table } = await setup(t, { a: archive(Buffer.from("a")) });
  await assert.rejects(build(workersAssets()), /needs a host that serves byte ranges/);
  await assert.rejects(build(undefined, { file: "path" }), /unknown column path/);
  const rows = await readFile(table, "utf8");
  await writeFile(table, rows.replace(/.$/, (c) => (c === "0" ? "1" : "0")));
  await assert.rejects(build(), /has the SHA-256/);
});

test("checks the metadata of the archives", async (t) => {
  const { build, connect } = await setup(t, { a: archive(Buffer.from("a"), '{"spec":"graph/1"}') });
  await assert.rejects(build(undefined, { metadata: { spec: "graph/2" } }), /has spec "graph\/1" in its metadata, expected "graph\/2"/);
  await build(undefined, { metadata: { spec: "graph/1" } });
  assert.equal(await tileOf((await connect([])).maps.tiles("a")), "a");
});

test("stops for files of another format", async (t) => {
  const other = await setup(t, { a: Buffer.alloc(200) });
  await assert.rejects(other.build(), /not a PMTiles archive/);
});

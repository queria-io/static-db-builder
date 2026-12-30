import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { serve } from "./http.mjs";

test("loopback GETs count each payload and serve only listed files", async t => {
  const root = await mkdtemp(join(tmpdir(), "sdb-http-"));
  const dir = join(root, "public");
  const name = "sdb/a #1.parquet";
  const data = Buffer.from([0, 1, 255, 128]);
  await mkdir(join(dir, "sdb"), { recursive: true });
  await writeFile(join(dir, name), data);
  await writeFile(join(dir, "hidden"), "unlisted");
  await writeFile(join(root, "outside"), "private");
  await symlink(join(root, "outside"), join(dir, "link"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(serve(dir, ["link"]), /outside public/);
  const host = await serve(dir, [name]);
  try {
    assert.deepEqual(host.stats(), { requests: 0, bytes: 0, connections: 0 });
    const results = await Promise.all([host.read(name), host.read(name)]);
    assert.deepEqual(results, [data, data]);
    assert.deepEqual(await host.read(name), data);
    await assert.rejects(host.read("hidden"), /HTTP 404/);
    const { requests, bytes, connections } = host.stats();
    assert.equal(requests, 4);
    assert.equal(bytes, 3 * data.length);
    assert.ok(connections >= 1 && connections <= requests);
  } finally {
    await host.close();
  }
});

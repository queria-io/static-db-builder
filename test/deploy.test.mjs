import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient, loadManifest } from "static-db-builder/client";
import { readFrom } from "../dist/core/client.js";
import { r2 } from "static-db-builder/host/r2";
import { gcs } from "static-db-builder/host/gcs";
import { local } from "static-db-builder/host/local";
import { s3 } from "static-db-builder/host/s3";
import { s3Server } from "./s3-server.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const cli = join(root, "dist/cli/main.js");
const bucket = "sdb-test";
// Set SDB_S3_ENDPOINT to run the first test against a real server that has the bucket.
const real = process.env.SDB_S3_ENDPOINT;
const credentials = {
  AWS_ACCESS_KEY_ID: "sdbtest",
  AWS_SECRET_ACCESS_KEY: "sdbtest-secret",
  GOOGLE_OAUTH_ACCESS_TOKEN: "sdbtest",
};
const hosts = {
  s3: (rest) => `s3({ region: "us-east-1", bucket: "${bucket}", ${rest} })`,
  gcs: (rest) => `gcs({ bucket: "${bucket}", ${rest} })`,
};

const config = (endpoint, { prefix = "", title = "", check = "", service = "s3" } = {}) => `
import { csv } from "static-db-builder/source/csv";
import { exact, query } from "static-db-builder/engine/parquet";
import { s3 } from "static-db-builder/host/s3";
import { gcs } from "static-db-builder/host/gcs";
export default {
  source: csv("./items.csv"),
  indexes: { items: { byId: exact("id"), ${title} } },
  host: ${hosts[service](`endpoint: "${endpoint}", prefix: "${prefix}"`)},
  ${check}
};`;
const items = (...titles) =>
  "id,title\n" + titles.map((title, i) => `${i + 1},${title}\n`).join("");

async function project(t, endpoint) {
  const cwd = await mkdtemp(join(tmpdir(), "sdb deploy-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "node_modules"));
  await symlink(root, join(cwd, "node_modules/static-db-builder"));
  await writeFile(join(cwd, "package.json"), '{"type":"module"}');
  const env = { ...process.env, ...credentials, NO_COLOR: "1" };
  delete env.FORCE_COLOR;
  const run = (args, extra = {}) =>
    new Promise((resolve) =>
      execFile(process.execPath, [cli, ...args], { cwd, env: { ...env, ...extra } }, (error, out, err) =>
        resolve({ ok: !error, out, err }),
      ),
    );
  const sdb = async (...args) => {
    const { ok, out, err } = await run(args);
    assert.ok(ok, err);
    return out;
  };
  let n = 0;
  /** Opens the index like an app deployed with a copy of the current generated file. */
  async function app(prefix = "") {
    const path = join(cwd, `app${n++}.ts`);
    await cp(join(cwd, "src/sdb.generated.ts"), path);
    const { search } = await import(pathToFileURL(path).href);
    const previous = { ...process.env };
    Object.assign(process.env, credentials);
    const storage = s3({ endpoint, region: "us-east-1", bucket, prefix }).storage();
    process.env = previous;
    const read = async (path, range) => (await storage.read(path, range))?.data ?? null;
    return () =>
      createClient(search, {
        files: read,
        range: (path, offset, length) => read(path, { offset, length }),
      });
  }
  /** Opens the index over plain HTTP, like a browser. */
  async function browser(prefix = "") {
    const path = join(cwd, `app${n++}.ts`);
    await cp(join(cwd, "src/sdb.generated.ts"), path);
    const { search } = await import(pathToFileURL(path).href);
    const base = `${endpoint}/${bucket}/${prefix}`;
    return () => createClient(search, { from: base });
  }
  return { cwd, run, sdb, app, browser, write: (name, body) => writeFile(join(cwd, name), body) };
}
const idIn = (out) => /(?:uploaded|switched to) ([0-9a-f]{8}-[0-9a-f]{4})/.exec(out)[1];

test("deploy uploads, checks and switches, and apps keep a version that they can read", async (t) => {
  const server = real ? { endpoint: real, close() {} } : await s3Server(bucket);
  t.after(server.close);
  const prefix = `run-${randomUUID()}/`;
  const p = await project(t, server.endpoint);
  await p.write("sdb.config.ts", config(server.endpoint, { prefix }));
  await p.write("items.csv", items("apple"));
  const first = await p.sdb("deploy");
  assert.match(first, /switched to [0-9a-f]{8}-[0-9a-f]{4}\nDeploy the app with .*sdb\.generated\.ts/);
  const generated = await readFile(join(p.cwd, "src/sdb.generated.ts"), "utf8");
  assert.doesNotMatch(generated, /sdb-test|sdbtest|127\.0\.0\.1/);
  const app = await p.app(prefix);
  const titleOf = async (open) => (await (await open()).items.byId(1))[0].title;
  assert.equal(await titleOf(app), "apple");

  // New data reaches the deployed app only after the switch. The generated file is the same.
  await p.write("items.csv", items("banana", "cherry"));
  const second = await p.sdb("versions", "upload");
  assert.match(second, /To switch, run sdb versions deploy/);
  assert.doesNotMatch(second, /Deploy the app/);
  assert.equal(await readFile(join(p.cwd, "src/sdb.generated.ts"), "utf8"), generated);
  assert.equal(await titleOf(app), "apple");
  const opened = await app();
  await p.sdb("versions", "deploy", idIn(second));
  assert.equal(await titleOf(app), "banana");
  assert.equal((await opened.items.byId(1))[0].title, "apple");

  // Going back is the same command.
  await p.sdb("versions", "deploy", idIn(first));
  assert.equal(await titleOf(app), "apple");
  await p.sdb("versions", "deploy", idIn(second));

  // Another search needs a new app. The deployed one stays on what it can read.
  await p.write("sdb.config.ts", config(server.endpoint, { prefix, title: "find: query()" }));
  await p.write("items.csv", items("durian"));
  // A scheduled deploy would otherwise leave the app on old data without anyone noticing.
  const stopped = await p.run(["deploy"]);
  assert.equal(stopped.ok, false);
  assert.match(stopped.err, /cannot read the new index.*Run sdb build.*Nothing was uploaded/);
  assert.equal((await p.sdb("versions", "list")).trim().split("\n").length, 2);
  await p.sdb("build");
  const third = await p.sdb("deploy");
  assert.match(third, /Deploy the app with/);
  assert.equal(await titleOf(app), "banana");
  const newer = await p.app(prefix);
  assert.equal(await titleOf(newer), "durian");
  assert.equal((await (await newer()).items.find({ where: { title: "durian" } })).length, 1);

  const lines = (await p.sdb("versions", "list")).trim().split("\n");
  assert.deepEqual(
    lines.map((line) => [line.slice(0, 13), line.includes("in use"), line.includes("other searches")]),
    [
      [idIn(third), true, false],
      [idIn(second), true, true],
      [idIn(first), false, true],
    ],
  );
  const back = await p.sdb("versions", "deploy", idIn(first));
  assert.match(back, /Only apps built with/);
  assert.equal(await titleOf(app), "apple");
  assert.equal(await titleOf(newer), "durian");

  // Going back to the first searches also needs an app, although it had a version before.
  await p.write("sdb.config.ts", config(server.endpoint, { prefix }));
  await p.write("items.csv", items("elderberry"));
  assert.match(await p.sdb("deploy", "--update"), /Deploy the app with/);
  assert.doesNotMatch(await p.sdb("deploy"), /Deploy the app/);
});

test("apps with other searches can be switched one by one when they share the same files", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  await p.write("items.csv", items("apple"));
  const settings = config(server.endpoint, { title: "find: query()" });
  await p.write("sdb.config.ts", settings);
  const first = idIn(await p.sdb("deploy"));
  const app = await p.app();
  await p.write("items.csv", items("banana"));
  await p.sdb("deploy");
  await p.write("items.csv", items("apple"));
  await p.write("sdb.config.ts", settings
      .replace("exact, query", "exact, query, sql")
      .replace("host:", "queries: { ask: sql() },\n  host:"),
  );
  const same = idIn(await p.sdb("deploy", "--update"));
  assert.equal(same.slice(0, 8), first.slice(0, 8));
  assert.notEqual(same, first);
  assert.equal((await (await app()).items.byId(1))[0].title, "banana");
  await p.sdb("versions", "deploy", first);
  assert.equal((await (await app()).items.byId(1))[0].title, "apple");
  // Whether the app can read part of a file decides which files it can read.
  await p.write("sdb.config.ts", settings.replace(/host: (s3\(.*\)),/, "host: { ...$1, range: false },"));
  assert.notEqual(idIn(await p.sdb("deploy", "--update")).slice(-4), first.slice(-4));
});

test("a failed upload or check leaves the version in use, and the next run resumes", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  await p.write("sdb.config.ts", config(server.endpoint));
  await p.write("items.csv", items("apple"));
  await p.sdb("deploy");
  const pointer = [...server.objects.keys()].find((key) => key.startsWith("current/"));
  const before = server.objects.get(pointer).body.toString();
  assert.equal(server.objects.get(pointer).cache, "no-cache");

  await p.write("items.csv", items("banana"));
  server.before = async (method, key) =>
    method === "PUT" && key.endsWith("manifest.json") ? 400 : undefined;
  const failed = await p.run(["deploy"]);
  assert.match(failed.err, /Cannot write builds.*400 Injected/);
  assert.equal(server.objects.get(pointer).body.toString(), before);
  assert.equal((await p.sdb("versions", "list")).trim().split("\n").length, 1);

  // Files that arrived are not sent again.
  server.before = async () => {};
  server.requests.length = 0;
  await p.sdb("versions", "upload");
  const sent = server.requests.filter((r) => r.startsWith("PUT builds/"));
  assert.equal(sent.length, 1);
  assert.match(sent[0], /manifest\.json$/);

  // The search runs against the uploaded files.
  await p.write(
    "sdb.config.ts",
    config(server.endpoint, {
      check: `check: { async expect(db) { if ((await db.items.byId(1))[0].title !== "cherry") throw Error("wrong title"); } }`,
    }),
  );
  await p.write("items.csv", items("cherry"));
  server.requests.length = 0;
  await p.sdb("versions", "upload");
  assert.ok(server.requests.some((r) => /^GET builds\/.*\.parquet$/.test(r)));
  server.before = async (method, key) =>
    method === "GET" && key.endsWith(".parquet") ? 404 : undefined;
  await p.write("items.csv", items("cherry", "durian"));
  assert.equal((await p.run(["deploy"])).ok, false);
  await p.write("queries.jsonl", "1\n");
  await p.write(
    "sdb.config.ts",
    config(server.endpoint, {
      check: `check: { compare: { reference: false, inputs: ["queries.jsonl"], answer: (db, id) => db.items.byId(id) } }`,
    }),
  );
  await p.write("items.csv", items("cherry", "elderberry"));
  server.before = async (method, key) =>
    method === "GET" && key.endsWith(".parquet") ? 400 : undefined;
  assert.match((await p.run(["deploy"])).err, /Cannot read builds.*400 Injected/);

  // A file that arrived with another size stops the switch.
  server.before = async () => {};
  await p.write("items.csv", items("cherry", "fig"));
  await p.sdb("versions", "upload");
  const file = [...server.objects].findLast(([key]) => key.endsWith(".parquet"))[1];
  file.body = file.body.subarray(1);
  assert.match((await p.run(["deploy"])).err, /The destination has/);
  assert.equal(server.objects.get(pointer).body.toString(), before);
});

test("the same steps work with gcs", async (t) => {
  const service = "gcs";
  const server = await s3Server(bucket, service);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  const prefix = "a/b/";
  await p.write("sdb.config.ts", config(server.endpoint, { service, prefix }));
  await p.write("items.csv", items("apple"));
  server.public = true;
  // A busy service is asked again.
  let busy = 2;
  server.before = async (method) => (method === "PUT" && busy-- > 0 ? 503 : undefined);
  const first = idIn(await p.sdb("deploy"));
  assert.ok(busy <= 0);
  const app = await p.browser(prefix);
  await p.write("items.csv", items("banana"));
  await p.sdb("deploy");
  const titleOf = async () => (await (await app()).items.byId(1))[0].title;
  assert.equal(await titleOf(), "banana");
  server.requests.length = 0;
  await p.sdb("deploy");
  assert.deepEqual(server.requests.filter((r) => r.startsWith("PUT a/b/builds/")), []);
  await p.sdb("versions", "deploy", first);
  assert.equal(await titleOf(), "apple");
  assert.equal((await p.sdb("versions", "list")).trim().split("\n").length, 2);

  const wrong = { GOOGLE_OAUTH_ACCESS_TOKEN: "wrong" };
  const { err } = await p.run(["deploy"], wrong);
  assert.match(err, /403 AccessDenied.*credentials/);
  assert.doesNotMatch(err, /wrong/);
  await p.write("sdb.config.ts", config(server.endpoint, { service }).replace(`"${bucket}"`, '"missing"'));
  assert.match((await p.run(["deploy"])).err, /There is no bucket missing/);
  const gone = await p.run(["deploy"], {
    GOOGLE_OAUTH_ACCESS_TOKEN: "",
    GCE_METADATA_HOST: "127.0.0.1:9",
  });
  assert.match(gone.err, /[Ss]et the environment variable GOOGLE/);
  for (const bad of ["storage.test", "ftp://storage.test", "https://u:sdbtest-secret@storage.test"]) {
    await p.write("sdb.config.ts", config(bad, { service }));
    const { ok, err } = await p.run(["deploy"]);
    assert.equal(ok, false);
    assert.match(err, /Invalid endpoint/);
    assert.doesNotMatch(err, /sdbtest-secret/);
  }
});

/** Answers like the services that give credentials to code in Cloud Run and ECS. */
async function runtime(t) {
  const state = { asked: 0, seconds: 3600, status: 200 };
  const answers = {
    "/computeMetadata/v1/instance/service-accounts/default/token": (req) =>
      req.headers["metadata-flavor"] === "Google" && {
        access_token: "sdbtest",
        expires_in: state.seconds,
      },
    "/v2/credentials": (req) =>
      req.headers.authorization === "sdbtest-container" && {
        AccessKeyId: "sdbtest",
        SecretAccessKey: "sdbtest-secret",
        Token: "sdbtest-session",
        Expiration: new Date(Date.now() + state.seconds * 1000).toISOString(),
      },
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    state.asked++;
    const answer = answers[url.pathname]?.(req, url.searchParams);
    const status = state.status === 200 && !answer ? 400 : state.status;
    res.writeHead(status).end(status === 200 ? JSON.stringify(answer) : "sdbtest-secret");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = `127.0.0.1:${server.address().port}`;
  const file = join(await mkdtemp(join(tmpdir(), "sdb runtime-")), "authorization");
  t.after(() => rm(join(file, ".."), { recursive: true, force: true }));
  await writeFile(file, "sdbtest-container\n");
  const none = Object.fromEntries(Object.keys(credentials).map((name) => [name, ""]));
  return Object.assign(state, {
    env: {
      ...none,
      GCE_METADATA_HOST: address,
      AWS_CONTAINER_CREDENTIALS_FULL_URI: `http://${address}/v2/credentials`,
      AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE: file,
    },
  });
}

for (const service of Object.keys(hosts))
test(`deploy and apps use the permissions of the place where they run: ${service}`, async (t) => {
  const server = await s3Server(bucket, service);
  t.after(server.close);
  if (service === "s3") server.session = "sdbtest-session";
  const issuer = await runtime(t);
  const p = await project(t, server.endpoint);
  const prefix = "a/";
  await p.write("sdb.config.ts", config(server.endpoint, { service, prefix }));
  await p.write("items.csv", items("apple"));
  const deployed = await p.run(["deploy"], issuer.env);
  assert.ok(deployed.ok, deployed.err);
  assert.equal(issuer.asked, 1);

  const { search } = await import(pathToFileURL(join(p.cwd, "src/sdb.generated.ts")).href);
  const { endpoint } = server;
  const open = () => {
    const previous = { ...process.env };
    Object.assign(process.env, issuer.env);
    try {
      return readFrom(
        {
          s3: () => s3({ region: "us-east-1", bucket, endpoint, prefix }),
          gcs: () => gcs({ bucket, endpoint, prefix }),
        }[service](),
      );
    } finally {
      process.env = previous;
    }
  };
  issuer.asked = 0;
  const reader = open();
  const db = await createClient(search, reader);
  assert.deepEqual(await Promise.all([1, 2].map(async (id) => (await db.items.byId(id)).length)), [1, 0]);
  assert.equal(issuer.asked, 1, "one credential serves every read until it expires");
  assert.equal(await reader.files("missing"), null);
  await assert.rejects(reader.range("missing", 0, 1), { code: "SDB_MISSING_FILE" });

  for (const path of ["../other/file", "a//b", "a?b", ""])
    await assert.rejects(reader.files(path), { code: "SDB_INVALID_ARGUMENT" });

  // A credential that expires soon is replaced before the next read, once for reads together.
  issuer.seconds = 200;
  issuer.asked = 0;
  const short = open();
  await Promise.all([1, 2, 3].map(() => short.files("missing")));
  assert.equal(issuer.asked, 1);
  await short.files("missing");
  assert.equal(issuer.asked, 2);
  // Without a new one, the old one serves until it expires.
  issuer.status = 404;
  assert.equal(await short.files("missing"), null);
  assert.equal(issuer.asked, 3);
  issuer.status = 200;
  issuer.seconds = -1;
  const expired = open();
  await expired.files("missing");
  issuer.status = 404;
  await assert.rejects(expired.files("missing"), /Cannot get credentials/);

  // A search gives up sooner than a deploy. Errors never hold what the service answered.
  server.before = async () => 503;
  server.requests.length = 0;
  await assert.rejects(reader.files("x"), { code: "SDB_READ_FAILED", message: /503/ });
  assert.equal(server.requests.length, 3);
  issuer.status = 404;
  issuer.asked = 0;
  await assert.rejects(open().files("x"), (error) => {
    assert.match(error.message, /Cannot get credentials from .*: 404/);
    assert.doesNotMatch(error.message, /sdbtest/);
    return error.code === "SDB_READ_FAILED";
  });
  assert.equal(issuer.asked, 1);
  issuer.status = 503;
  await assert.rejects(open().files("x"), /503/);
  assert.equal(issuer.asked, 4);
});

test("a task in Amazon ECS asks the address of its credentials", async (t) => {
  const previous = { ...process.env };
  t.after(() => void (process.env = previous));
  Object.assign(process.env, {
    AWS_ACCESS_KEY_ID: "",
    AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "/v2/credentials/id",
  });
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(url);
    return new Response("", { status: 404 });
  });
  const { files } = readFrom(s3({ region: "us-east-1", bucket }));
  await assert.rejects(files("a"), /container credentials of AWS: 404/);
  assert.deepEqual(asked, ["http://169.254.170.2/v2/credentials/id"]);
});

test("from reads a folder on the server, and rejects a host without storage", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "sdb files-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "a"), "abc");
  const { files, range } = readFrom(local(directory, { versioned: true }));
  assert.equal(Buffer.from(await files("a")).toString(), "abc");
  assert.equal(Buffer.from(await range("a", 1, 2)).toString(), "bc");
  assert.equal(await files("b"), null);
  assert.throws(() => readFrom(local(directory)), /from needs a host that sdb deploy uploads to/);
});

for (const service of Object.keys(hosts))
test(`deploy does not replace a version that another deploy switched to: ${service}`, async (t) => {
  const server = await s3Server(bucket, service);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  await p.write("sdb.config.ts", config(server.endpoint, { service }));
  await p.write("items.csv", items("apple"));
  await p.sdb("deploy");
  const pointer = [...server.objects.keys()].find((key) => key.startsWith("current/"));
  const other = JSON.parse(server.objects.get(pointer).body);
  other.versions[0].revision = "f".repeat(64);
  await p.write("items.csv", items("banana"));
  // The other deploy finishes while this one builds.
  await p.write(
    "sdb.config.ts",
    config(server.endpoint, {
      service,
      check: `check: { async expect() { await fetch("${server.endpoint}/event"); } }`,
    }),
  );
  server.event = () => {
    Object.assign(server.objects.get(pointer), {
      body: Buffer.from(JSON.stringify(other)),
      generation: 0.5,
    });
  };
  const { ok, err } = await p.run(["deploy"]);
  assert.equal(ok, false);
  assert.match(err, /Another deploy changed the version in use to ffffffff-/);
  assert.equal(JSON.parse(server.objects.get(pointer).body).versions[0].revision, "f".repeat(64));

  // The first write arrived but its response did not, so the repeated one finds it.
  let once = true;
  server.after = (method, key) => method === "PUT" && key === pointer && once && !(once = false);
  server.event = undefined;
  assert.match(await p.sdb("deploy"), /switched to/);
  assert.equal(once, false);
});

test("a manifest of the version in use opens clients without more reads", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  server.public = true;
  const p = await project(t, server.endpoint);
  await p.write("sdb.config.ts", config(server.endpoint));
  await p.write("items.csv", items("apple"));
  await p.sdb("deploy");
  const { search } = await import(pathToFileURL(join(p.cwd, "src/sdb.generated.ts")).href);
  const base = `${server.endpoint}/${bucket}/`;
  const files = { from: base };
  const manifest = await loadManifest(search, files);
  const open = (manifest) => createClient(search, { ...files, manifest });
  const titleOf = async (manifest) => (await (await open(manifest)).items.byId(1))[0].title;
  server.requests.length = 0;
  await open(manifest);
  assert.deepEqual(server.requests, []);
  assert.equal(await titleOf(manifest), "apple");

  // It stays on its version after a switch, and a new manifest follows the switch.
  await p.write("items.csv", items("banana"));
  await p.sdb("deploy");
  assert.equal(await titleOf(manifest), "apple");
  assert.equal(await titleOf(await loadManifest(search, files)), "banana");
  await assert.rejects(open({ ...manifest, revision: undefined }), /revision/);
  await assert.rejects(loadManifest(search, { files: async () => null }), /missing current/);
});

test("clients that share memory follow the version in use, and keep it when the host does not answer", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  server.public = true;
  const p = await project(t, server.endpoint);
  await p.write("sdb.config.ts", config(server.endpoint));
  await p.write("items.csv", items("apple"));
  await p.sdb("deploy");
  const { search } = await import(pathToFileURL(join(p.cwd, "src/sdb.generated.ts")).href);
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const memory = new Map();
  const io = { from: `${server.endpoint}/${bucket}/`, memory, maxAge: 1000 };
  const title = async () => (await (await createClient(search, io)).items.byId(1))[0].title;
  const lookups = () => server.requests.filter((r) => r.startsWith("GET current/")).length;
  assert.equal(await title(), "apple");
  const manifest = await loadManifest(search, io);
  assert.match(manifest.revision, /^[0-9a-f]{64}$/);
  server.requests.length = 0;
  await p.write("items.csv", items("banana"));
  await p.sdb("deploy");
  server.requests.length = 0;
  now += 999;
  assert.equal(await title(), "apple");
  assert.equal(lookups(), 0);

  // The host is down when the version is old. The next lookup waits for maxAge again.
  now += 1;
  server.before = async (method, key) => (key.startsWith("current/") ? 503 : undefined);
  assert.equal(await title(), "apple");
  assert.equal(await title(), "apple");
  assert.equal(lookups(), 1);

  // One request looks the version up. Those that arrive meanwhile do not wait for it.
  server.before = async () => undefined;
  server.requests.length = 0;
  now += 1000;
  assert.deepEqual(await Promise.all([title(), title()]), ["banana", "apple"]);
  assert.equal(lookups(), 1);
  assert.equal(await title(), "banana");
  assert.notEqual((await loadManifest(search, io)).revision, manifest.revision);
  assert.equal(lookups(), 1);
});

test("a folder on a server keeps versions like a bucket", async (t) => {
  const p = await project(t, "http://127.0.0.1:1");
  const folder = join(p.cwd, "srv/sdb");
  const settings = config("http://127.0.0.1:1")
    .replace("export default", 'import { local } from "static-db-builder/host/local";\nexport default')
    .replace(/host: .*/, 'host: local("./srv/sdb", { versioned: true }),');
  await p.write("sdb.config.ts", settings);
  await p.write("items.csv", items("apple"));
  const first = idIn(await p.sdb("deploy"));
  const path = join(p.cwd, "app.ts");
  await cp(join(p.cwd, "src/sdb.generated.ts"), path);
  const { search } = await import(pathToFileURL(path).href);
  const read = async (name) => new Uint8Array(await readFile(join(folder, name))).buffer;
  const titleOf = async () => {
    const range = async (name, at, length) => (await read(name)).slice(at, at + length);
    return (await (await createClient(search, { files: read, range })).items.byId(1))[0].title;
  };
  assert.equal(await titleOf(), "apple");
  await p.write("items.csv", items("banana"));
  await p.sdb("versions", "upload");
  assert.equal(await titleOf(), "apple");
  await p.sdb("deploy");
  assert.equal(await titleOf(), "banana");
  await p.sdb("versions", "deploy", first);
  assert.equal(await titleOf(), "apple");
  assert.equal((await p.sdb("versions", "list")).trim().split("\n").length, 2);
  const names = await readdir(folder, { recursive: true });
  assert.deepEqual(names.filter((name) => /(^|\/)\./.test(name)), []);
  await p.sdb("versions", "prune", "--keep", "1");
  assert.equal((await readdir(join(folder, "builds"))).length, 2);
  await p.write("items.csv", items("cherry"));
  await p.sdb("deploy");
  assert.match(await p.sdb("versions", "prune", "--keep", "1"), /^deleted .*\ndeleted .*\n$/);
  assert.equal(await titleOf(), "cherry");
  assert.equal((await readdir(join(folder, "builds"))).length, 1);
});

test("a folder writes only over the expected file", async (t) => {
  const p = await project(t, "http://127.0.0.1:1");
  const { storage } = local(join(p.cwd, "sdb"), { versioned: true });
  const files = storage();
  const bytes = (text) => new TextEncoder().encode(text);
  const put = (text, expected) => files.write("current/a.json", bytes(text), { type: "", cache: "", expected });
  assert.equal(await files.read("current/a.json"), null);
  assert.deepEqual(await files.list("current/"), []);
  assert.equal(await put("one", null), true);
  assert.equal(await put("two", null), false);
  const { etag } = await files.read("current/a.json");
  assert.equal(await put("two", etag), true);
  assert.equal(await put("three", etag), false);
  // Only one of several deploys at the same time wins.
  const now = (await files.read("current/a.json")).etag;
  const tries = await Promise.allSettled(["x", "y", "z"].map((text) => put(text, now)));
  assert.equal(tries.filter(({ value }) => value === true).length, 1);
  assert.deepEqual(new Uint8Array((await files.read("current/a.json", { offset: 0, length: 1 })).data).length, 1);
  await assert.rejects(files.read("current/a.json", { offset: 0, length: 9 }), /short range/);
  assert.deepEqual(await files.list(""), [{ path: "current/a.json", bytes: 1 }]);
  await writeFile(join(p.cwd, "sdb/current/.a.json.lock"), "");
  await assert.rejects(put("four", null), /Another deploy is writing .*delete .*\.lock/);
});

test("deploy stops when a busy service can no longer be reached", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  await p.write("sdb.config.ts", config(server.endpoint));
  await p.write("items.csv", items("apple"));
  let busy = 4;
  server.before = async () => (busy-- > 0 ? 503 : "drop");
  assert.match((await p.run(["deploy"])).err, /Cannot reach/);
});

test("deploy explains missing keys, buckets and hosts before it builds", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  const settings = config(server.endpoint);
  await p.write("items.csv", items("apple"));
  await p.write("sdb.config.ts", settings);
  const fails = async (pattern, args = ["deploy"], env) => {
    const { ok, err } = await p.run(args, env);
    assert.equal(ok, false);
    assert.match(err, pattern);
    assert.doesNotMatch(err, /sdbtest-secret/);
  };
  await fails(/Set the environment variable AWS_ACCESS_KEY_ID/, ["deploy"], { AWS_ACCESS_KEY_ID: "" });
  await fails(/403 AccessDenied.*credentials/, ["deploy"], { AWS_ACCESS_KEY_ID: "wrong" });
  await fails(/Remove spaces/, ["deploy"], { AWS_SECRET_ACCESS_KEY: "sdbtest-secret\n" });
  await fails(/No version abcdef01-2345/, ["versions", "deploy", "abcdef01-2345"]);
  await fails(/Usage/, ["versions"]);
  await fails(/Usage/, ["versions", "deploy"]);
  await p.write("sdb.config.ts", settings.replace(`"${bucket}"`, '"missing"'));
  await fails(/There is no bucket missing/);
  await p.write("sdb.config.ts", settings.replace(/host: .*/, ""));
  await fails(/part of the app/);
  await assert.rejects(readFile(join(p.cwd, "src/sdb.generated.ts")), { code: "ENOENT" });
  const google = { endpoint: "https://storage.googleapis.com", region: "auto", bucket: "b" };
  assert.throws(() => s3(google).storage(), /Use gcs\(\)/);
  assert.throws(() => r2({ accountId: "name", bucket: "b" }).storage(), /32 characters/);
});

for (const service of Object.keys(hosts))
test(`prune keeps the newest versions and those in use: ${service}`, async (t) => {
  const server = await s3Server(bucket, service);
  t.after(server.close);
  server.public = true;
  const p = await project(t, server.endpoint);
  const prefix = "a/";
  server.objects.set("other/file", { body: Buffer.from("x"), generation: 0 });
  await p.write("sdb.config.ts", config(server.endpoint, { service, prefix }));
  const ids = [];
  for (const title of ["apple", "banana", "cherry", "durian"]) {
    await p.write("items.csv", items(title));
    ids.push(idIn(await p.sdb("deploy")));
  }
  const app = await p.browser(prefix);
  const titleOf = async () => (await (await app()).items.byId(1))[0].title;
  await p.sdb("versions", "deploy", ids[0]);
  const list = async () =>
    (await p.sdb("versions", "list")).trim().split("\n").map((line) => line.slice(0, 13));
  const folders = () =>
    new Set([...server.objects.keys()].flatMap((k) => /^a\/builds\/(.{8})/.exec(k)?.[1] ?? []));

  // Stopped halfway, the version can no longer be chosen, and the next run finishes.
  server.before = async (method, key) =>
    method === "DELETE" && key.endsWith("manifest.json") ? 403 : undefined;
  const stopped = await p.run(["versions", "prune", "--keep", "1"]);
  assert.match(stopped.err, /Cannot delete .*403 Injected.*credentials/);
  assert.deepEqual(await list(), [ids[3], ids[0]]);
  for (const id of ids.slice(1, 3))
    assert.match((await p.run(["versions", "deploy", id])).err, /No version/);
  server.before = async () => {};
  assert.equal(await p.sdb("versions", "prune", "--keep", "1"), `deleted ${ids[2]}\ndeleted ${ids[1]}\n`);
  assert.deepEqual(await list(), [ids[3], ids[0]]);
  assert.deepEqual(folders(), new Set([ids[3], ids[0]].map((id) => id.slice(0, 8))));
  assert.equal(await titleOf(), "apple");
  await p.sdb("versions", "deploy", ids[3]);
  assert.equal(await titleOf(), "durian");
  assert.ok(server.objects.has("other/file"));
  assert.equal(await p.sdb("versions", "prune", "--keep", "2"), "Nothing to delete\n");
  for (const wrong of [[], ["--keep"], ["--keep", "0"], ["--keep", "1.5"], ["1"]])
    assert.match((await p.run(["versions", "prune", ...wrong])).err, /Usage/);
});

test("prune keeps files that another contract still needs, and a new upload restores a version", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  const settings = config(server.endpoint, { title: "find: query()" });
  const other = settings
    .replace("exact, query", "exact, query, sql")
    .replace("host:", "queries: { ask: sql() },\n  host:");
  await p.write("sdb.config.ts", settings);
  await p.write("items.csv", items("apple"));
  const shared = idIn(await p.sdb("deploy"));
  await p.write("items.csv", items("banana"));
  const second = idIn(await p.sdb("deploy"));
  await p.write("items.csv", items("apple"));
  await p.write("sdb.config.ts", other);
  assert.equal(idIn(await p.sdb("deploy", "--update")).slice(0, 8), shared.slice(0, 8));
  const app = await p.app();
  assert.equal(await p.sdb("versions", "prune", "--keep", "1"), `deleted ${shared}\n`);
  assert.equal((await (await app()).items.byId(1))[0].title, "apple");

  // The same content arrives again after a deletion that stopped halfway.
  await p.write("sdb.config.ts", settings);
  await p.write("items.csv", items("cherry"));
  await p.sdb("deploy", "--update");
  server.before = async (method, key) =>
    method === "DELETE" && key.endsWith("manifest.json") ? 403 : undefined;
  assert.equal((await p.run(["versions", "prune", "--keep", "1"])).ok, false);
  server.before = async () => {};
  await p.write("items.csv", items("banana"));
  assert.equal(idIn(await p.sdb("deploy")), second);
  await p.sdb("versions", "prune", "--keep", "1");
  const back = await p.app();
  assert.equal((await (await back()).items.byId(1))[0].title, "banana");
  assert.ok((await p.sdb("versions", "list")).includes(second));
});

test("prune marks versions that share files together, and keeps one that was just switched to", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  const settings = config(server.endpoint, { title: "find: query()" });
  const other = settings
    .replace("exact, query", "exact, query, sql")
    .replace("host:", "queries: { ask: sql() },\n  host:");
  const ids = [];
  for (const title of ["apple", "banana"])
    for (const text of [settings, other]) {
      await p.write("items.csv", items(title));
      await p.write("sdb.config.ts", text);
      ids.push(idIn(await p.sdb("deploy", "--update")));
    }
  assert.equal(ids[0].slice(0, 8), ids[1].slice(0, 8));
  server.before = async (method, key) =>
    method === "DELETE" && key.endsWith("manifest.json") ? 403 : undefined;
  assert.equal((await p.run(["versions", "prune", "--keep", "1"])).ok, false);
  for (const id of ids.slice(0, 2))
    assert.match((await p.run(["versions", "deploy", id])).err, /No version/);
  server.before = async () => {};
  assert.equal((await p.sdb("versions", "prune", "--keep", "1")).trim().split("\n").length, 2);

  // Another command goes back to the older version while prune marks it.
  const [, contract] = ids[3].split("-");
  await p.write("items.csv", items("cherry"));
  await p.sdb("deploy");
  const pointer = [...server.objects.keys()].find((key) => key.startsWith("current/" + contract));
  const record = [...server.objects.keys()].find((key) =>
    key.startsWith(`versions/${pointer.slice(8, 24)}/${ids[3].slice(0, 8)}`),
  );
  const { sourceVersion, revision, preload } = JSON.parse(server.objects.get(record).body);
  server.before = async (method, key) => {
    if (method === "PUT" && key === record)
      server.objects.get(pointer).body = Buffer.from(
        JSON.stringify({ format: 1, versions: [{ revision, sourceVersion, preload, percent: 100 }] }),
      );
  };
  assert.equal(await p.sdb("versions", "prune", "--keep", "1"), "Nothing to delete\n");
  assert.match(await p.sdb("versions", "list"), new RegExp(`${ids[3]}.*in use`));
  assert.equal((await (await (await p.app())()).items.byId(1))[0].title, "banana");

  // A mark that a stopped run left on the version in use is taken off.
  const stored = server.objects.get(record);
  assert.doesNotMatch(String(stored.body), /deleting/);
  server.before = async () => {};
  stored.body = Buffer.from(JSON.stringify({ ...JSON.parse(stored.body), deleting: true }));
  await p.sdb("versions", "prune", "--keep", "1");
  assert.doesNotMatch(String(server.objects.get(record).body), /deleting/);

  // The version disappears while a command switches to it.
  server.before = async (method, key) => {
    if (method === "PUT" && key === pointer) server.objects.delete(record);
  };
  assert.match((await p.run(["versions", "deploy", ids[3]])).err, /prune deleted/);

  // An earlier SDB wrote the record and the pointer of an app that is still in use.
  const [own, name] = [JSON.parse(stored.body), "0123456789abcdef"];
  const earlier = { version: "old", revision: "e".repeat(64), preload: {}, contract: name, count: 1, bytes: 1 };
  const put = (key, value) =>
    server.objects.set(key, { ...stored, body: Buffer.from(JSON.stringify(value)) });
  put(`versions/${name}/${earlier.revision}.json`, { ...earlier, uploadedAt: own.uploadedAt });
  put(`current/${name}.json`, { versions: [{ ...earlier, percent: 100 }] });
  server.before = async () => {};
  await p.sdb("deploy");
  assert.match(await p.sdb("versions", "list"), /eeeeeeee-0123.*in use/);
  await p.sdb("versions", "prune", "--keep", "1");
  assert.ok(server.objects.has(`versions/${name}/${earlier.revision}.json`));
  assert.match(
    (await p.run(["versions", "deploy", "eeeeeeee-0123"])).err,
    /uploaded by an earlier version of static-db-builder/,
  );

  // A later SDB wrote them. Nothing is deleted when it is unclear what is in use.
  const before = server.objects.size;
  put(`versions/${name}/${earlier.revision}.json`, { ...earlier, format: 2 });
  assert.match((await p.run(["versions", "prune", "--keep", "1"])).err, /written by a later version/);
  put(`versions/${name}/${earlier.revision}.json`, earlier);
  put(`current/${name}.json`, { format: 2, split: [] });
  assert.match((await p.run(["versions", "prune", "--keep", "1"])).err, /Cannot tell which versions/);
  assert.equal(server.objects.size, before);
});

test("a damaged file in current/ stops only deletions, and switching replaces it", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  await p.write("sdb.config.ts", config(server.endpoint));
  for (const title of ["apple", "banana"]) {
    await p.write("items.csv", items(title));
    await p.sdb("deploy");
  }
  const key = [...server.objects.keys()].find((path) => path.startsWith("current/"));
  const good = String(server.objects.get(key).body);
  const damage = (text) => {
    server.objects.get(key).body = Buffer.from(text);
  };
  const title = async () => (await (await (await p.app())()).items.byId(1))[0].title;
  const [banana, apple] = (await p.sdb("versions", "list")).match(/^\S+/gm);
  for (const text of ["", "<html>", "null", '{"format":1}', '{"format":1,"versions":[]}']) {
    damage(text);
    const before = server.objects.size;
    const listed = await p.run(["versions", "list"]);
    assert.match(listed.err, /Cannot tell which versions current\/.* The file is damaged/);
    assert.match(listed.out, new RegExp(`${banana}[^]*${apple}`));
    const pruned = await p.run(["versions", "prune", "--keep", "1"]);
    assert.match(pruned.err, /^Error: Cannot tell .* Nothing was deleted/);
    assert.doesNotMatch(pruned.err, /\n +at /);
    assert.equal(server.objects.size, before);
  }
  assert.match((await p.run(["versions", "deploy", apple])).err, /is damaged. Switching versions replaces it/);
  assert.equal(await title(), "apple");
  damage(good.slice(0, 20));
  await p.sdb("deploy");
  assert.equal(await title(), "banana");

  // Another app uses the files of apple, and the record of its version is gone.
  const appleRecord = [...server.objects.keys()].find((path) => path.includes("/" + apple.slice(0, 8)) && path.startsWith("versions/"));
  const { sourceVersion, revision } = JSON.parse(server.objects.get(appleRecord).body);
  const files = () => [...server.objects.keys()].filter((path) => path.startsWith(`builds/${revision}/`));
  const count = files().length;
  assert.ok(count > 0);
  server.objects.set("current/fedcba9876543210.json", {
    ...server.objects.get(key),
    body: Buffer.from(JSON.stringify({ format: 1, versions: [{ revision, sourceVersion, percent: 100 }] })),
  });
  assert.match(await p.sdb("versions", "prune", "--keep", "1"), new RegExp("deleted " + apple));
  assert.equal(files().length, count);

  // The pointer of another app does not stop this one.
  server.objects.set("current/0123456789abcdef.json", { ...server.objects.get(key), body: Buffer.from("{") });
  await p.sdb("deploy");

  const record = [...server.objects.keys()].find((path) => path.startsWith("versions/"));
  server.objects.get(record).body = Buffer.from("{");
  assert.match((await p.run(["versions", "list"])).err, /^Error: versions\/.* is damaged. Delete that file/);
});

test("the contract depends on what the files depend on, not on the text of the generated file", async (t) => {
  const p = await project(t, "http://localhost:1");
  await p.write("sdb.config.ts", config("http://localhost:1", { title: 'find: query({ order: ["title"] })' }));
  await p.write("items.csv", items("apple"));
  await p.sdb("build");
  const path = join(p.cwd, "src/sdb.generated.ts");
  const code = await readFile(path, "utf8");
  const contract = /"current":"([0-9a-f]{16})"/.exec(code)[1];
  // Another number cuts deployed apps off from new data. Change it only together with a format.
  assert.equal(contract, "86cf82f3144da42d");
  // A formatter rewrote the file.
  await writeFile(path, code.replace(/^ +/gm, "$&$&").replace(/"/g, (quote, at) => (at < code.indexOf("import {") ? quote : "'")));
  await p.sdb("build");
  assert.equal(await readFile(path, "utf8"), code);
  // A merge took the line for the next build from one branch, and the code from the other.
  await writeFile(path, code.replace(`"current":"${contract}"`, '"current":"0123456789abcdef"'));
  assert.match((await p.run(["build"])).err, /its parts come from different builds/);
});

test("deploy compares the searches with the version in use, and stops over a limit", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  const check = (rest = "", answer = "db.items.byId(id)") =>
    p.write(
      "sdb.config.ts",
      config(server.endpoint, {
        check: `check: { compare: { inputs: ["queries.jsonl"], answer: (db, id) => ${answer}, ${rest} } }`,
      }),
    );
  await p.write("queries.jsonl", "1\n2\n3\n4\n");
  await check();
  await p.write("items.csv", items("apple", "banana", "cherry", "date"));
  const deployed = await p.sdb("deploy");
  assert.match(deployed, /No version in use to compare with/);
  const first = idIn(deployed);
  assert.match(await p.sdb("deploy"), new RegExp(`The index is the same as ${first}`));

  // New data may change answers. The queries themselves stay out of the log.
  await p.write("items.csv", items("avocado", "banana", "cherry", "date"));
  server.requests.length = 0;
  const changed = await p.sdb("deploy");
  assert.match(changed, new RegExp(`compared with ${first} \\(in use\\), 4 queries\n  answers     1 changed\n  reads `));
  assert.match(changed, /switched to/);
  assert.doesNotMatch(changed, /avocado/);
  const second = idIn(changed);
  // It is compared before the upload.
  const [read, sent] = [/^GET builds\/.*\.parquet/, /^PUT builds\//].map((r) => server.requests.findIndex((q) => r.test(q)));
  assert.ok(read >= 0 && read < sent);

  const inUse = async () => /^(\S+) .*in use/m.exec(await p.sdb("versions", "list"))[1];
  await check("maxChanged: 0.25");
  await p.write("items.csv", items("avocado", "blueberry", "cranberry", "date"));
  const stopped = await p.run(["deploy"]);
  assert.equal(stopped.ok, false);
  assert.match(stopped.err, /Did not switch.*stays in use:\n  50% of the answers changed. check.compare.maxChanged allows 25%/);
  assert.equal(await inUse(), second);
  const third = /versions deploy (\S+)/.exec(stopped.err)[1];

  // The uploaded version can be examined, and switched to without another build.
  const seen = await p.sdb("versions", "compare", third);
  assert.match(seen, new RegExp(`^${second} -> ${third}, 4 queries`));
  assert.match(seen, /\n2\n  before  .*banana.*\n  after   .*blueberry/);
  assert.match(seen, /Over the limits of sdb deploy:\n  50%/);
  assert.match(await p.sdb("versions", "compare", first, second), /1 changed[^]*apple[^]*avocado/);
  assert.equal(await inUse(), second);
  await p.sdb("versions", "deploy", third);
  assert.equal(await inUse(), third);

  // Longer rows make the same searches read more.
  await check("maxChanged: 1");
  await p.write("items.csv", items(...["a", "b", "c", "d"].map((c) => Array.from({ length: 300 }, (_, i) => c + i * 7919).join(" "))));
  assert.match((await p.run(["deploy"])).err, /bytes grew from .*check\.compare\.maxGrowth allows 5%/);
  await check("maxChanged: 1, maxGrowth: 100");
  const longer = await p.sdb("deploy");
  // A long answer is cut to the part that differs.
  assert.match(await p.sdb("versions", "compare", idIn(longer), third), /after   \[\{"id":1,"title":"avocado"/);
  assert.ok((await p.sdb("versions", "compare", third, idIn(longer))).split("\n").every((l) => l.length < 320));

  await check("reference: false");
  await p.write("items.csv", items("fig", "banana", "cherry", "date"));
  assert.doesNotMatch(await p.sdb("deploy"), /compared with/);
  await p.write("sdb.config.ts", config(server.endpoint));
  assert.match((await p.run(["versions", "compare", first])).err, /needs check\.compare/);
});

test("the comparison tells a query that fails from a host that does", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  await p.write("queries.jsonl", "1\n2\n");
  const strict = (title) =>
    p.write(
      "sdb.config.ts",
      config(server.endpoint, {
        check: `check: { compare: { inputs: ["queries.jsonl"], async answer(db, id) {
          const [row] = await db.items.byId(id);
          if (row.title === "${title}") throw Error("bad title");
          return row.title;
        } } }`,
      }),
    );
  await strict("");
  await p.write("items.csv", items("apple", "banana"));
  const first = idIn(await p.sdb("deploy"));
  await p.write("items.csv", items("apple", "blueberry"));
  const second = idIn(await p.sdb("versions", "upload"));
  await strict("blueberry");
  const seen = await p.sdb("versions", "compare", second);
  assert.match(seen, /before  "banana"\n  after   Error: bad title/);
  assert.match(seen, /1 query failed/);
  // Failing before and not now is only a change.
  await strict("banana");
  await p.write("items.csv", items("apple", "cherry"));
  assert.match(await p.sdb("versions", "upload"), /1 changed/);

  // Files that cannot be read must not look like changed answers.
  server.before = async (method, key) =>
    method === "GET" && key.endsWith(".parquet") ? 400 : undefined;
  await p.write("items.csv", items("apple", "date"));
  server.requests.length = 0;
  const failed = await p.run(["deploy"]);
  assert.match(failed.err, new RegExp(`Cannot compare with ${first}[^]*Nothing was uploaded[^]*400 Injected`));
  assert.ok(!server.requests.some((r) => r.startsWith("PUT ")));
});

test("versions with other searches are not compared", async (t) => {
  const server = await s3Server(bucket);
  t.after(server.close);
  const p = await project(t, server.endpoint);
  await p.write("queries.jsonl", "1\n");
  const check = 'check: { compare: { inputs: ["queries.jsonl"], answer: (db, id) => db.items.byId(id) } }';
  await p.write("sdb.config.ts", config(server.endpoint, { check }));
  await p.write("items.csv", items("apple"));
  const first = idIn(await p.sdb("deploy"));
  await p.write("sdb.config.ts", config(server.endpoint, { check, title: "find: query()" }));
  const second = await p.sdb("deploy", "--update");
  assert.match(second, /No version in use to compare with/);
  assert.match((await p.run(["versions", "compare", first])).err, /cannot read .*other searches or columns.*sdb benchmark/);
});

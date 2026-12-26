import { extname, join } from "node:path";
import type { ProjectConfig as Config } from "./config.js";
import { compareSearch, printed } from "./compare.js";
import { readGenerated } from "./generate.js";
import { currentKey, revisionRoot, type Storage } from "./host.js";
import { SdbError } from "./errors.js";
import { buildTarget, openProject, outputOf } from "./project.js";
import { assertCheck, local, type Files, type Side } from "./queries.js";
import type { Publication } from "./release.js";
import { checkFiles, type Build } from "./run.js";
import {
  assertManifest,
  encodePointer,
  loadManifest,
  type Selected,
} from "./transport.js";

const recordFormat = 1;
/** Written after every file of a version is uploaded and checked. Others are incomplete. */
type Version = Selected & {
  /** Records written before this number existed have none. */
  format?: number;
  contract: string;
  count: number;
  bytes: number;
  uploadedAt: string;
  /** Some of the files may be gone. Set before the first one is deleted. */
  deleting?: true;
};
const directory = "versions/";
const encodeRecord = (record: Version) => new TextEncoder().encode(JSON.stringify(record));
const recordKey = ({ contract, revision }: Pick<Version, "contract" | "revision">) =>
  `${directory}${contract}/${revision}.json`;
/** Names a version in commands. Apps with the same ending read the same versions. */
const idOf = ({ contract, revision }: Pick<Version, "contract" | "revision">) =>
  revision.slice(0, 8) + "-" + contract.slice(0, 4);
const pointers = "current/";

const types: Record<string, string> = {
  ".json": "application/json",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
};
const fixed = { cache: "public, max-age=31536000, immutable" };
const changing = { type: types[".json"], cache: "no-cache" };

/** What switching versions needs of the settings. The source can be missing. */
export type Place = Pick<Config, "host" | "output">;

async function connect({ host }: Place): Promise<Storage> {
  if (!host?.storage)
    throw Error(
      host?.delivery === "bundled"
        ? "These files are part of the app. Run sdb build, then deploy the app. To switch versions in a folder of your server, set versioned: true in local()"
        : "This host has no upload. Use s3(), gcs(), r2() or local(directory, { versioned: true }) from static-db-builder/host",
    );
  const storage = host.storage();
  // Finds a wrong bucket or key before a long build.
  await storage.read(currentKey());
  return storage;
}

/** Runs a job for each item, a limited number at a time. Stops at the first error. */
async function each<T>(items: readonly T[], run: (item: T) => Promise<unknown>, limit = 32) {
  const rest = items.values();
  let failed = false;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      for (const item of rest) {
        if (failed) return;
        await run(item).catch((error) => {
          failed = true;
          throw error;
        });
      }
    }),
  );
}

async function uploadFiles(storage: Storage, publication: Publication) {
  const { paths, revision, count, bytes } = publication;
  const root = revisionRoot(revision);
  // The directory is named after its content, so a file that is there needs no second upload.
  const existing = new Set((await storage.list(root)).map(({ path }) => path));
  const missing = paths.filter((path) => !existing.has(path));
  console.log(`uploading ${missing.length} of ${count} files`);
  let done = 0;
  const step = Math.max(1000, Math.ceil(missing.length / 10));
  await each(missing, async (path) => {
    const type = types[extname(path)] ?? "application/octet-stream";
    await storage.write(path, await publication.read(path), { type, ...fixed });
    if (++done % step === 0) console.log(`  ${done} files`);
  });
  const uploaded = await storage.list(root);
  const total = uploaded.reduce((sum, file) => sum + file.bytes, 0);
  if (uploaded.length !== count || total !== bytes)
    throw Error(
      `The destination has ${uploaded.length} files, ${total} bytes in ${root}, not ${count} files, ${bytes} bytes. Delete that directory and run the command again`,
    );
}

/** Files of an uploaded version, under the paths a client asks for. */
function remote(storage: Storage, revision: string): Files {
  const root = revisionRoot(revision);
  const files: Files = async (path) => (await storage.read(root + path))?.data ?? null;
  files.range = async (path, offset, length) => {
    const found = await storage.read(root + path, { offset, length });
    if (!found) throw new SdbError("SDB_MISSING_FILE", "missing " + path);
    return found.data;
  };
  return files;
}

async function checkUploaded(build: Build<unknown>, files: Files, revision: string) {
  const { destination, check } = build;
  assertManifest(destination, await loadManifest(destination, files), revision);
  // The answers have already been compared with the earlier ones.
  if (check)
    await checkFiles(
      build,
      check.compare?.reference
        ? { ...check, compare: { ...check.compare, reference: false } }
        : check,
      files,
    );
}

async function side(
  { destination }: Build<unknown>,
  files: Files,
  { sourceVersion, revision }: Pick<Selected, "sourceVersion" | "revision">,
): Promise<Side> {
  const pinned = { ...destination, pin: { version: sourceVersion } };
  const manifest = await loadManifest(pinned, files);
  assertManifest(pinned, manifest, revision);
  return { manifest, files };
}

/** Compares the new index with the version in use, before anything is uploaded. */
async function compareInUse(
  storage: Storage,
  build: Build<unknown>,
  { sourceVersion, revision }: Publication,
  contract: string,
  { selected }: Partial<Pointer> = {},
) {
  const { check, destination, outDir } = build;
  const compare = check ? check.compare : undefined;
  if (!compare || compare.reference !== undefined) return null;
  if (!selected) {
    console.log("No version in use to compare with");
    return null;
  }
  const id = idOf({ contract, revision: selected.revision });
  if (selected.revision === revision) {
    console.log(`The index is the same as ${id}, which is in use`);
    return null;
  }
  const now = await side(build, local(join(outDir, destination.path), destination), {
    sourceVersion,
    revision,
  });
  try {
    const old = await side(build, remote(storage, selected.revision), selected);
    return { id, ...(await compareSearch(compare, old, now, build)) };
  } catch (error) {
    throw Error(
      `Cannot compare with ${id}, which is in use. Nothing was uploaded. To deploy without comparing, set check.compare.reference to false`,
      { cause: error },
    );
  }
}

/**
 * The revisions that a pointer names, with what is needed to replace only this pointer. Apps with
 * other searches can use an earlier or later format, and their versions have to stay.
 */
async function readPointer(storage: Storage, contract: string): Promise<Pointer> {
  const found = await storage.read(currentKey(contract));
  if (!found) return { revisions: [], etag: null };
  const versions = (parsed(found.data) as { versions?: unknown } | undefined)?.versions;
  if (!Array.isArray(versions) || !versions.length || !versions.every((v) => typeof v?.revision === "string"))
    return { revisions: [], etag: found.etag, unreadable: true };
  return { revisions: versions.map((v) => v.revision), selected: versions[0], etag: found.etag };
}

/** undefined when the data is not JSON. */
function parsed(data: ArrayBuffer): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(data));
  } catch {
    return undefined;
  }
}

const cannotTell = (contract: string) =>
  `Cannot tell which versions ${currentKey(contract)} uses. The file is damaged, or a later version of static-db-builder wrote it`;
/**
 * The name of a pointer includes its format, so a pointer that this SDB cannot read under a name of
 * its own is damaged. No app can read it, and switching replaces it.
 */
function warnReplaced(contract: string, { unreadable }: Partial<Pointer> = {}) {
  if (unreadable) console.warn(`${currentKey(contract)} is damaged. Switching versions replaces it`);
}

type Pointer = {
  revisions: readonly string[];
  selected?: Pick<Selected, "sourceVersion" | "revision">;
  etag: string | null;
  /** The file is there, but does not say which versions are in use. */
  unreadable?: boolean;
};

async function readPointers(storage: Storage) {
  const found = new Map<string, Pointer>();
  await each(await storage.list(pointers), async ({ path }) => {
    const contract = path.slice(pointers.length, -".json".length);
    found.set(contract, await readPointer(storage, contract));
  });
  return found;
}

async function select(storage: Storage, version: Version, before?: Pointer) {
  const key = currentKey(version.contract);
  const body = encodePointer(version);
  if (await storage.write(key, body, { ...changing, expected: before?.etag ?? null })) return;
  // A repeated request can find its own first write.
  const now = await readPointer(storage, version.contract);
  const [revision] = now.revisions;
  if (revision !== version.revision)
    throw Error(
      `Another deploy changed the version in use${revision ? " to " + idOf({ ...version, revision }) : ""}. Nothing was switched. Run sdb versions list, then sdb versions deploy ${idOf(version)}`,
    );
}

/** Builds, uploads and checks a new version. Apps keep reading the version in use. */
export async function uploadProject(config: Config, options?: { update?: boolean }) {
  const storage = await connect(config);
  // Read these before the source, so that a slow deploy cannot replace newer data.
  const [before, [latest]] = await Promise.all([readPointers(storage), versionsIn(storage)]);
  const { result, build, output } = await buildTarget(config, { ...options, deploy: true });
  const { publication } = result;
  const { pin } = build.destination;
  if (!publication || !("version" in pin) || !pin.contract) throw Error("missing publication");
  const { contract } = pin;
  warnReplaced(contract, before.get(contract));
  const compared = await compareInUse(storage, build, publication, contract, before.get(contract));
  if (compared) console.log(printed(compared, `compared with ${compared.id} (in use)`));
  await uploadFiles(storage, publication);
  const { sourceVersion, revision, preload, count, bytes } = publication;
  await checkUploaded(build, remote(storage, revision), revision);
  const uploadedAt = new Date().toISOString();
  const record: Version = {
    format: recordFormat,
    sourceVersion,
    revision,
    preload,
    contract,
    count,
    bytes,
    uploadedAt,
  };
  // Uploading the same content again keeps the first time.
  const body = encodeRecord(record);
  if (
    !(await storage.write(recordKey(record), body, { ...changing, expected: null })) &&
    (await readRecord(storage, recordKey(record)))?.deleting
  )
    await storage.write(recordKey(record), body, changing);
  return {
    id: idOf(record),
    count,
    bytes,
    output,
    /** The comparison with the version in use, and why sdb deploy should not switch. */
    compared,
    /** The app has to be deployed with the generated file before it reads this version. */
    needsApp: !before.has(contract) || latest?.contract !== contract,
    deploy: () => select(storage, record, before.get(contract)),
  };
}

async function readRecord(storage: Storage, path: string): Promise<Version | null> {
  const found = await storage.read(path);
  if (!found) return null;
  const version = parsed(found.data) as Version | null | undefined;
  if (!version || typeof version !== "object")
    throw Error(`${path} is damaged. Delete that file, and run sdb deploy to write it again`);
  if ((version.format ?? 0) > recordFormat)
    throw Error(`${path} was written by a later version of static-db-builder. Update it here too`);
  revisionRoot(version.revision);
  if (recordKey(version) !== path) throw Error("Invalid record " + path);
  return version;
}

async function versionsIn(storage: Storage, { deleting = false } = {}) {
  const versions: Version[] = [];
  await each(await storage.list(directory), async ({ path }) => {
    const version = await readRecord(storage, path);
    if (version && (deleting || !version.deleting)) versions.push(version);
  });
  return versions.sort((a, b) => (a.uploadedAt < b.uploadedAt ? 1 : -1));
}

/** Uploaded versions, newest first. */
export async function listVersions(config: Place) {
  const storage = await connect(config);
  const own = (await readGenerated(outputOf(config)).catch(() => null))?.contract;
  const [versions, used] = await Promise.all([versionsIn(storage), readPointers(storage)]);
  for (const [contract, { unreadable }] of used)
    if (unreadable) console.warn(cannotTell(contract));
  return versions.map((version) => ({
    id: idOf(version),
    uploadedAt: version.uploadedAt,
    count: version.count,
    bytes: version.bytes,
    inUse: !!used.get(version.contract)?.revisions.includes(version.revision),
    /** Whether the app with the current generated file can read it. */
    readable: version.contract === own,
  }));
}

function find(versions: readonly Version[], id: string) {
  const [version, ...others] = versions.filter((v) => idOf(v) === id);
  if (!version) throw Error(`No version ${id}. Run sdb versions list`);
  // An app reads the pointer in the format of its own SDB.
  if (version.format !== recordFormat)
    throw Error(`${id} was uploaded by an earlier version of static-db-builder. Use that version`);
  if (others.length) throw Error(`Several versions have the name ${id}`);
  return version;
}

/** Compares two uploaded versions, or the version in use with another. Switches nothing. */
export async function compareVersions(config: Config, ids: readonly string[]) {
  const build = await openProject(config);
  const { check, destination } = build;
  if (!check || !check.compare)
    throw Error("sdb versions compare needs check.compare in the config");
  assertCheck(check);
  const storage = await connect(config);
  const { pin } = destination;
  if (!("version" in pin) || !pin.contract) throw Error("missing contract");
  const { contract } = pin;
  const versions = await versionsIn(storage);
  const named = ids.map((id) => find(versions, id));
  if (named.length === 1) {
    const { selected } = await readPointer(storage, contract);
    const used = versions.find((v) => v.contract === contract && v.revision === selected?.revision);
    if (!used) throw Error("No version in use to compare with. Name two versions");
    named.unshift(used);
  }
  for (const version of named)
    if (version.contract !== contract)
      throw Error(
        `The current config cannot read ${idOf(version)}, because it has other searches or columns. To compare settings, use sdb benchmark`,
      );
  const [from, to] = named;
  const [old, now] = await Promise.all(
    named.map((version) => side(build, remote(storage, version.revision), version)),
  );
  const compared = await compareSearch(check.compare, old, now, build);
  return { text: printed(compared, `${idOf(from)} -> ${idOf(to)}`, true), problems: compared.problems };
}

/** Switches to a version that was uploaded before. Also used to go back. */
export async function deployVersion(config: Place, id: string) {
  const storage = await connect(config);
  const version = find(await versionsIn(storage), id);
  const own = (await readGenerated(outputOf(config)).catch(() => null))?.contract;
  const before = await readPointer(storage, version.contract);
  warnReplaced(version.contract, before);
  await select(storage, version, before);
  const after = await readRecord(storage, recordKey(version));
  if (!after || after.deleting)
    throw Error(
      `sdb versions prune deleted ${id} at the same time. Switch to another version, or run sdb deploy`,
    );
  return { id: idOf(version), readable: version.contract === own };
}

/** For deleting, which has to know every version in use. */
async function readablePointers(storage: Storage) {
  const found = await readPointers(storage);
  for (const [contract, { unreadable }] of found)
    if (unreadable)
      throw Error(
        `${cannotTell(contract)}. Nothing was deleted. Update static-db-builder, or run sdb deploy with the settings of the app that reads it`,
      );
  return found;
}

/**
 * Deletes all but the newest versions of each contract. A version in use is never deleted, not even
 * one that only apps with earlier searches read. Running it again finishes an interrupted deletion.
 */
export async function pruneVersions(config: Place, keep: number) {
  if (!Number.isSafeInteger(keep) || keep < 1) throw Error("Keep at least one version");
  const storage = await connect(config);
  const [versions, used] = await Promise.all([
    versionsIn(storage, { deleting: true }),
    readablePointers(storage),
  ]);
  const uses = (pointers: Map<string, Pointer>, { contract, revision }: Version) =>
    !!pointers.get(contract)?.revisions.includes(revision);
  const newest = new Map<string, number>();
  const old = versions.filter((version) => {
    const { contract, deleting } = version;
    const nth = (newest.get(contract) ?? 0) + (deleting ? 0 : 1);
    newest.set(contract, nth);
    return !uses(used, version) && (deleting || nth > keep);
  });
  const record = (version: Version) =>
    storage.write(recordKey(version), encodeRecord(version), changing);
  // Versions of different contracts can share their files, so mark all before deleting any.
  await each(old, (version) => record({ ...version, deleting: true }));
  // Someone may have switched to one of them before it was marked.
  const now = old.length ? await readablePointers(storage) : used;
  const deleted = old.filter((version) => !uses(now, version));
  // A run that stopped here before can have left a mark on the version in use.
  for (const version of versions)
    if (!deleted.includes(version) && (version.deleting || old.includes(version)))
      await record({ ...version, deleting: undefined });
  // A version in use can have lost its record, and share its files with one that is deleted.
  const kept = new Set([
    ...versions.filter((v) => !deleted.includes(v)).map((v) => v.revision),
    ...[...now.values()].flatMap(({ revisions }) => revisions),
  ]);
  for (const version of deleted) {
    if (!kept.has(version.revision))
      await each(await storage.list(revisionRoot(version.revision)), ({ path }) =>
        storage.remove(path),
      );
    await storage.remove(recordKey(version));
  }
  return deleted.map(idOf);
}

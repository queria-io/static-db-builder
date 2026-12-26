import { createHash } from "node:crypto";
import { readFile, open } from "node:fs/promises";
import { join } from "node:path";
import { checkReads, waves, type Sample } from "./check.js";
import { bindClient } from "./client.js";
import { destinationOf, type Engine } from "./engine.js";
import { SdbError } from "./errors.js";
import { assertManifest, loadManifest, type Manifest, type Transport } from "./transport.js";
import type { EngineBuild } from "./release.js";
import { checkHost, filesRoot, type Destination } from "./host.js";

export type Files = Transport["files"] & { range?: Transport["range"] };
export type Published = { manifest: Manifest; read: Files };

/** The declarations of one release, by engine. */
export type CheckTarget = {
  indexes: Record<string, object>;
  queries?: Record<string, object>;
  destination: Destination;
  engines: readonly EngineBuild[];
  /** Opens declarations that name no engine. */
  fallback?: Engine;
};

/** Files of an index on disk, under the paths a client asks for. */
export function local(root: string, destination: Destination): Files {
  const locate = (path: string) => {
    const prefix = destination.path + "/";
    if (!path.startsWith(prefix) || path.split("/").includes("..") || path.includes("\\"))
      throw Error("invalid query path");
    return join(root, path.slice(prefix.length));
  };
  const files: Files = async (path) => {
    try {
      return new Uint8Array(await readFile(locate(path))).buffer;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  files.range = async (path, start, length) => {
    const file = await open(locate(path), "r");
    try {
      const data = new Uint8Array(length);
      const { bytesRead } = await file.read(data, 0, length, start);
      if (bytesRead !== length) throw Error("short local range");
      return data.buffer;
    } finally {
      await file.close();
    }
  };
  return files;
}
export async function published(
  reference: SearchCheck<unknown>["reference"],
  destination: Destination,
): Promise<Published | null> {
  if (!reference && reference !== "") return null;
  if (typeof reference === "function") {
    const result = await reference();
    if (!result?.manifest) throw Error("missing published manifest");
    return result;
  }
  if (!reference.trim()) throw Error("missing reference directory");
  return {
    manifest: JSON.parse(await readFile(join(reference, destination.manifest), "utf8")),
    read: local(reference, destination),
  };
}

export type SearchCheck<Q, D = unknown, P = unknown> = {
  /**
   * The index to compare with. Without it, sdb deploy compares with the version in use on the host.
   * false compares nothing.
   */
  reference?: string | false | (() => Promise<Published>);
  /** JSON lines, one query per line. The first query of each file also gets an individual budget. */
  inputs: readonly (string | URL)[];
  maxGrowth?: number;
  /**
   * The largest part of the answers that may differ from the version in use, from 0 to 1. Without
   * it, sdb deploy only reports how many changed when the source data has another version.
   */
  maxChanged?: number;
  /** Runs once for each version and is not measured. Return what answer needs, such as lookup tables. */
  prepare?(db: D): Promise<P>;
  /** Measured. Each query gets a new client with an empty cache. */
  answer(db: D, query: Q, prepared: P): Promise<unknown>;
};

type Expectations<D> = {
  /** Search the new index and throw when a result is wrong, for example with node:assert. */
  expect(db: D): unknown;
};
type Comparisons<Q, D, P> = {
  /** Runs a list of queries on another index and the new one, and compares answers and reads. */
  compare: SearchCheck<Q, D, P>;
};
/** Expectations, a comparison with another index, or both. */
export type Check<Q, D = unknown, P = unknown> =
  | (Expectations<D> & Partial<Comparisons<Q, D, P>>)
  | (Comparisons<Q, D, P> & Partial<Expectations<D>>);

/** Configs run without a type check, and an ignored setting would check less than it says. */
function assertSettings(value: object, place: string, names: readonly string[]) {
  for (const [name, setting] of Object.entries(value))
    if (setting !== undefined && !names.includes(name))
      throw Error(`Unknown setting ${place}.${name}. Use one of: ${names.join(", ")}`);
}

export function assertCheck<Q, D, P>(check: Check<Q, D, P>) {
  assertSettings(check, "check", ["expect", "compare"]);
  const { expect, compare } = check;
  if (expect !== undefined && typeof expect !== "function")
    throw Error("check.expect must be a function, such as async expect(db) { ... }");
  if (!expect && !compare) throw Error("check needs expect(db), compare: { inputs, answer }, or both");
  if (!compare) return;
  assertSettings(compare, "check.compare", [
    "reference", "inputs", "maxGrowth", "maxChanged", "prepare", "answer",
  ]);
  const { inputs, answer, reference, maxChanged, maxGrowth } = compare;
  if (!inputs?.length)
    throw Error("missing search inputs. Set check.compare.inputs, or use only check.expect");
  if (typeof answer !== "function") throw Error("check.compare.inputs needs check.compare.answer");
  if (maxChanged !== undefined && !(maxChanged >= 0 && maxChanged <= 1))
    throw Error("check.compare.maxChanged must be a number from 0 to 1, such as 0.1 for 10%");
  if (maxChanged !== undefined && reference)
    throw Error(
      "check.compare.maxChanged limits the difference from the version in use. Remove check.compare.reference to compare with it",
    );
  if (maxGrowth !== undefined && !(Number.isFinite(maxGrowth) && maxGrowth >= 0))
    throw Error("check.compare.maxGrowth must be a number of at least 0, such as 0.05 for 5%");
}

/** Runs check.expect once against an index, with every read allowed. */
export async function checkExpectations<D>(
  { expect }: Expectations<D>,
  files: Files,
  config: CheckTarget,
) {
  const { destination, fallback } = config;
  const manifest = await loadManifest(destination, files);
  const db = (await bindClient(config, { files, range: files.range, manifest }, fallback)) as D;
  if ((await expect(db)) === false) throw Error("check.expect returned false");
  console.log("SDB expectations passed");
}

/** An index to search, wherever its files are. */
export type Side = { manifest: Manifest; files: Files };
/** text and error are set only when the caller asks to keep them. */
export type Replayed = Sample & { text?: string; error?: string };

const metadataOf = (manifest: Manifest, { engine }: EngineBuild) =>
  manifest.engines[engine.name]?.metadata;

export async function readInputs({ inputs }: Pick<SearchCheck<unknown>, "inputs">) {
  const lines: string[] = [];
  const sentinels: number[] = [];
  for (const file of inputs) {
    const text = (await readFile(file, "utf8")).trim();
    if (!text) throw Error("empty query group: " + file);
    sentinels.push(lines.length);
    for (const line of text.split("\n")) lines.push(line);
  }
  return { lines, sentinels };
}

/** An earlier version can hold other data than the one that the config was opened for. */
function destinationFor({ sourceVersion }: Manifest, { destination }: CheckTarget): Destination {
  const { pin } = destination;
  return "version" in pin
    ? { ...destination, pin: { ...pin, version: sourceVersion } }
    : destination;
}

/** Whether every engine can read the index as it reads the candidate. */
export function verifyEngines(
  manifest: Manifest,
  candidate: Manifest,
  config: CheckTarget,
) {
  const destination = destinationFor(manifest, config);
  for (const build of config.engines) {
    const metadata = metadataOf(manifest, build);
    if (!metadata) throw Error("The index has no files for " + build.engine.name);
    const own = destinationOf(destination, build.engine.name);
    build.builder.verify?.(metadata, own, metadataOf(candidate, build));
  }
}

/**
 * Runs every query against one index and counts its reads. With keep, it also returns the answers,
 * and a query that fails is an answer of its own. A read that fails for another reason than a
 * missing file, such as the network, still stops.
 */
export async function replay<Q, D, P>(
  check: SearchCheck<Q, D, P>,
  lines: readonly string[],
  { manifest, files }: Side,
  config: CheckTarget,
  { keep = false } = {},
): Promise<Replayed[]> {
  const { engines } = config;
  const destination = destinationFor(manifest, config);
  // Compare pinned builds. Bundled clients already have the imported manifest.
  // R2 replay begins after current.json has been resolved (matching hints).
  const startup = new Map<string, ArrayBuffer>();
  const early = engines.flatMap((build) => {
    const { startup } = build.builder;
    const own = destinationOf(destination, build.engine.name);
    const paths = startup?.(metadataOf(manifest, build), own);
    const root = filesRoot(destination, manifest.revision);
    return paths ? [paths.map((path) => root + path.slice(destination.path.length))] : [];
  });
  const hasStartup = early.length > 0;
  if (hasStartup) {
    const manifestPath = destination.path + "/" + destination.manifest;
    await Promise.all(
      [manifestPath, ...early.flat()].map(async (path) => {
        const data = await files(path);
        if (!data) throw Error("missing prefix metadata " + path);
        startup.set(path, data);
      }),
    );
    if (
      JSON.stringify(JSON.parse(new TextDecoder().decode(startup.get(manifestPath)))) !==
      JSON.stringify(manifest)
    )
      throw Error("changed prefix manifest");
  }
  // The local consistency read of a bundled manifest is not a network request.
  const initialReads =
    startup.size - Number(hasStartup && checkHost(destination.host).delivery === "bundled");
  const createClient = async (io: Transport) =>
    (await bindClient({ ...config, destination }, { ...io, manifest }, config.fallback)) as D;
  const prepared = (
    check.prepare
      ? await check.prepare(
          // Reads range-packed tables the same way answer does.
          await createClient({
            files: async (path) => startup.get(path) ?? files(path),
            range: files.range,
          }),
        )
      : undefined
  ) as P;
  let broken: { error: unknown } | undefined;
  /** Remembers a read that failed, because an answer can catch the error or replace it. */
  async function guard<T>(read: Promise<T>) {
    try {
      return await read;
    } catch (error) {
      if (!(error instanceof SdbError && error.code === "SDB_MISSING_FILE")) broken ??= { error };
      throw error;
    }
  }
  const results: Replayed[] = [];
  let returned = false;
  for (const line of lines) {
    const cold = results.length === 0 && hasStartup;
    // Of this query alone. One that failed can leave reads that finish during the next.
    const read = { bytes: cold ? [...startup.values()].reduce((n, b) => n + b.byteLength, 0) : 0 };
    const byStage = cold && initialReads ? [initialReads] : [];
    let outcome;
    try {
      outcome = await waves(
        async (_read, _once, fetchFile) => {
          const { range } = files;
          const db = await createClient({
            // Files read early are already in memory.
            files: async (path) =>
              startup.get(path) ??
              fetchFile(async () => {
                const data = await guard(files(path));
                read.bytes += data?.byteLength ?? 0;
                return data;
              }),
            range:
              range &&
              (async (path, offset, length) => {
                const known = startup.get(path);
                if (known) return known.slice(offset, offset + length);
                return fetchFile(async () => {
                  const data = await guard(range(path, offset, length));
                  read.bytes += data.byteLength;
                  return data;
                });
              }),
          });
          return check.answer(db, JSON.parse(line), prepared);
        },
        async () => [],
        undefined,
        byStage,
      );
    } catch (error) {
      if (!keep || broken) throw error;
      const message = error instanceof Error ? error.message : String(error);
      results.push({ answer: "", error: message, stages: 0, reads: 0, byStage: [], bytes: 0 });
      continue;
    }
    if (keep && broken) throw broken.error;
    const { answer, stages, reads } = outcome;
    // A search for one row returns undefined when the row is not there.
    const text = JSON.stringify(answer) ?? "undefined";
    returned ||= answer !== undefined;
    results.push({
      answer: createHash("sha256").update(text).digest("hex"),
      stages: stages + Number(cold && initialReads > 0),
      reads: reads + (cold ? initialReads : 0),
      byStage,
      bytes: read.bytes,
      ...(keep && { text }),
    });
  }
  if (!returned && !keep) throw Error("check.compare.answer returned undefined for every query. Return the answer");
  return results;
}

export async function checkSearch<Q, D, P>(
  check: SearchCheck<Q, D, P>,
  files: Files,
  config: CheckTarget,
) {
  const { destination, engines } = config;
  if (check.reference === undefined && checkHost(destination.host).delivery !== "versioned")
    throw Error("Set check.compare.reference to the previous index, or to false to compare nothing");
  const previous = await published(check.reference, destination);
  const candidate = await loadManifest(destination, files);
  assertManifest(destination, candidate);
  const verify = (manifest: Manifest) => verifyEngines(manifest, candidate, config);
  verify(candidate);
  if (previous) {
    if (typeof check.reference === "string" && candidate.sourceVersion !== previous.manifest.sourceVersion)
      throw Error("reference version mismatch");
    if (previous.manifest.format !== candidate.format)
      throw Error(
        "The published index has an older format. Set check.compare.reference to false for this build",
      );
    verify(previous.manifest);
  }
  const { lines, sentinels } = await readInputs(check);
  const baseline = previous
    ? await replay(check, lines, { manifest: previous.manifest, files: previous.read }, config)
    : null;
  const result = await replay(check, lines, { manifest: candidate, files }, config);
  const { maxGrowth } = check;
  // An engine that sizes files itself brings its own limits on growth. Reads are counted per
  // query, not per engine, so those limits apply only when no other engine is read.
  const compared =
    engines.length === 1 && engines[0].builder.compare?.(baseline, result, sentinels, maxGrowth);
  if (!compared) {
    const budget = destination.limits?.maxReadBytes;
    if (budget !== undefined && result.some((q) => q.bytes > budget))
      throw Error("query byte budget");
    if (baseline) checkReads(baseline, result, sentinels, maxGrowth);
  }
  if (check.reference === false) console.log("Initial build: no previous answers to compare");
  console.log(`SDB search checked ${lines.length}`);
  return result;
}

// A missing shard is distinct from a missing release. Only an authenticated
// 204 carrying the pinned ETag means that the partition is empty.
export function httpPublished(base: URL, token: string, destination: Destination, get = fetch) {
  return async (): Promise<Published> => {
    if (!token || base.protocol !== "https:" || !base.pathname.endsWith("/"))
      throw Error("missing HTTPS publication endpoint or token");
    const request = (path: string, tag?: string, range?: string) => {
      if (
        !path.startsWith(destination.path + "/") ||
        !/^[a-zA-Z0-9_./-]+$/.test(path) ||
        path.includes("..")
      )
        throw Error("invalid published path");
      return get(new URL(path, base), {
        headers: {
          Authorization: "Bearer " + token,
          ...(tag ? { "If-Match": tag } : {}),
          ...(range ? { Range: range } : {}),
        },
        redirect: "error",
      });
    };
    const response = await request(destination.path + "/" + destination.manifest);
    const tag = response.headers.get("etag");
    if (response.status !== 200 || !tag || tag.startsWith("W/"))
      throw Error("published manifest unavailable: " + response.status);
    const manifest = (await response.json()) as Published["manifest"];
    const read: Files = async (path) => {
      const r = await request(path, tag);
      if (r.headers.get("etag") !== tag || ![200, 204].includes(r.status))
        throw Error("published index unavailable or changed: " + r.status);
      return r.status === 204 ? null : r.arrayBuffer();
    };
    read.range = async (path, start, length) => {
      const end = start + length - 1;
      const r = await request(path, tag, `bytes=${start}-${end}`);
      if (
        r.status !== 206 ||
        r.headers.get("etag") !== tag ||
        r.headers.get("content-range")?.split("/")[0] !== `bytes ${start}-${end}`
      )
        throw Error("invalid published range");
      const data = await r.arrayBuffer();
      if (data.byteLength !== length) throw Error("short published range");
      return data;
    };
    return { manifest, read };
  };
}

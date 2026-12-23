import { createHash } from "node:crypto";
import { readFile, open } from "node:fs/promises";
import { join } from "node:path";
import { checkReads, waves, type Sample } from "./check.js";
import { bindClient } from "./client.js";
import { destinationOf, type Engine } from "./engine.js";
import { assertManifest, type Manifest, type Transport } from "./transport.js";
import type { EngineBuild } from "./release.js";
import { checkHost, type Destination } from "./host.js";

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
  if (reference === null) return null;
  if (typeof reference === "function") {
    const result = await reference();
    if (!result?.manifest) throw Error("missing published manifest");
    return result;
  }
  if (!reference?.trim()) throw Error("missing reference directory");
  return {
    manifest: JSON.parse(await readFile(join(reference, destination.manifest), "utf8")),
    read: local(reference, destination),
  };
}

export type SearchCheck<Q, D = unknown, P = unknown> = {
  reference: string | null | (() => Promise<Published>);
  /** JSON lines, one query per line. The first query of each file also gets an individual budget. */
  inputs: readonly (string | URL)[];
  maxGrowth?: number;
  /** Runs once for each version and is not measured. Return what answer needs, such as lookup tables. */
  prepare?(db: D): Promise<P>;
  /** Measured. Each query gets a new client with an empty cache. */
  answer(db: D, query: Q, prepared: P): Promise<unknown>;
};

type Expectations<D> = {
  /** Search the new index and throw when a result is wrong, for example with node:assert. */
  expect(db: D): unknown;
};
/** Expectations, a comparison with the published index, or both. */
export type Check<Q, D = unknown, P = unknown> =
  | (SearchCheck<Q, D, P> & Partial<Expectations<D>>)
  | (Expectations<D> & { [K in keyof SearchCheck<Q>]?: undefined });

export function assertCheck<Q, D, P>(check: Check<Q, D, P>) {
  const { expect, inputs, answer } = check;
  if (expect !== undefined && typeof expect !== "function")
    throw Error("check.expect must be a function, such as async expect(db) { ... }");
  const compares = Object.entries(check).some(([k, v]) => k !== "expect" && v !== undefined);
  if (!expect && !compares) throw Error("check needs expect(db), or reference, inputs and answer");
  if (compares && !inputs?.length)
    throw Error("missing search inputs. Set check.inputs, or use only check.expect");
  if (compares && typeof answer !== "function") throw Error("check.inputs needs check.answer");
}

/** Runs check.expect once against an output directory, with every read allowed. */
export async function checkExpectations<D>(
  { expect }: Expectations<D>,
  directory: string,
  config: CheckTarget,
) {
  const { destination, fallback } = config;
  const files = local(directory, destination);
  const manifest: Manifest = JSON.parse(
    await readFile(join(directory, destination.manifest), "utf8"),
  );
  const db = (await bindClient(config, { files, range: files.range, manifest }, fallback)) as D;
  if ((await expect(db)) === false) throw Error("check.expect returned false");
  console.log("SDB expectations passed");
}

export async function checkSearch<Q, D, P>(
  check: SearchCheck<Q, D, P>,
  directory: string,
  config: CheckTarget,
  measurementOnly = false,
) {
  const { destination, engines } = config;
  const metadataOf = (manifest: Manifest, { engine }: EngineBuild) =>
    manifest.engines[engine.name]?.metadata;
  const previous = await published(check.reference, destination);
  const candidate: Manifest = JSON.parse(
    await readFile(join(directory, destination.manifest), "utf8"),
  );
  assertManifest(destination, candidate);
  const verify = (manifest: Manifest) => {
    for (const build of engines) {
      const metadata = metadataOf(manifest, build);
      if (!metadata) throw Error("The index has no files for " + build.engine.name);
      const own = destinationOf(destination, build.engine.name);
      build.builder.verify?.(metadata, own, metadataOf(candidate, build));
    }
  };
  verify(candidate);
  if (previous) {
    if (typeof check.reference === "string" && candidate.version !== previous.manifest.version)
      throw Error("reference version mismatch");
    if (previous.manifest.sdb !== candidate.sdb)
      throw Error(
        "The published index has an older format. Set check.reference to null for this build",
      );
    verify(previous.manifest);
  }
  const lines: string[] = [];
  const sentinels: number[] = [];
  for (const file of check.inputs) {
    const text = (await readFile(file, "utf8")).trim();
    if (!text) throw Error("empty query group: " + file);
    sentinels.push(lines.length);
    for (const line of text.split("\n")) lines.push(line);
  }

  async function measure(files: Files, side: "reference" | "candidate") {
    const manifest = side === "candidate" ? candidate : previous!.manifest;
    // Compare pinned builds. Bundled clients already have the imported manifest.
    // R2 replay begins after current.json has been resolved (matching hints).
    const startup = new Map<string, ArrayBuffer>();
    const early = engines.flatMap((build) => {
      const { startup } = build.builder;
      const own = destinationOf(destination, build.engine.name);
      const paths = startup?.(metadataOf(manifest, build), own);
      return paths ? [paths] : [];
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
    let bytes = 0;
    const counted: Files = async (path) => {
      if (startup.has(path)) return startup.get(path)!;
      const data = await files(path);
      bytes += data?.byteLength ?? 0;
      return data;
    };
    // prepare reads range-packed tables the same way answer does.
    counted.range = files.range;
    const createClient = async (io: Transport) =>
      (await bindClient(config, { ...io, manifest }, config.fallback)) as D;
    const prepared = (
      check.prepare
        ? await check.prepare(await createClient({ files: counted, range: counted.range }))
        : undefined
    ) as P;
    const results: Sample[] = [];
    for (const line of lines) {
      const cold = results.length === 0 && hasStartup;
      bytes = cold ? [...startup.values()].reduce((n, b) => n + b.byteLength, 0) : 0;
      const byStage = cold && initialReads ? [initialReads] : [];
      const { answer, stages, reads } = await waves(
        async (_read, _once, fetchFile) => {
          const { range } = files;
          const db = await createClient({
            // Files read early are already in memory.
            files: async (path) => startup.get(path) ?? fetchFile(() => counted(path)),
            range:
              range &&
              (async (path, offset, length) => {
                const known = startup.get(path);
                if (known) return known.slice(offset, offset + length);
                return fetchFile(async () => {
                  const data = await range(path, offset, length);
                  bytes += data.byteLength;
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
      results.push({
        answer: createHash("sha256").update(JSON.stringify(answer)).digest("hex"),
        stages: stages + Number(cold && initialReads > 0),
        reads: reads + (cold ? initialReads : 0),
        byStage,
        bytes,
      });
    }
    return results;
  }
  const baseline = previous ? await measure(previous.read, "reference") : null;
  const result = await measure(local(directory, destination), "candidate");
  if (measurementOnly) return result;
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
  if (!baseline) console.log("Initial build: no previous answers to compare");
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

import { fileName } from "./planner/layout.js";
import { assertReadable } from "./target.js";

import {
  resolveClient,
  loadManifest,
  type ClientTarget,
  type Transport,
} from "./planner/transport.js";
import type { DuckDBConnection } from "@duckdb/node-api";
import type { LogicalSchema } from "./logical.js";

/** A native index owns an isolated directory. Only its relative paths enter the release. */
export interface AssetEngine<Client = unknown> {
  engine: string;
  openAssets: typeof openAssets;
  logical: LogicalSchema;
  contract?: unknown;
  write(ctx: {
    db: DuckDBConnection;
    rows: string;
    out: string;
    /** maxFiles is what earlier plugins left, including the manifest. */
    limits: { maxReadBytes: number; maxFile: number; maxFiles: number };
  }): Promise<void | Record<string, unknown>>;
  bindAssets(ctx: {
    layout?: Record<string, unknown>;
    files(relative: string): Promise<ArrayBuffer | null>;
    baseURL?: string;
  }): Client;
}

export function assetContract(index: AssetEngine) {
  return { engine: index.engine, logical: index.logical, contract: index.contract };
}

export function splitIndexes<T extends object>(indexes: Record<string, T | AssetEngine>) {
  const tables: Record<string, T> = Object.create(null);
  const assets: Record<string, AssetEngine> = Object.create(null);
  for (const [name, index] of Object.entries(indexes)) {
    if ("bindAssets" in index) assets[name] = index;
    else tables[name] = index;
  }
  return { tables, assets };
}

/** Only native declarations import this path. Mixed builds share the resolved snapshot. */
export async function openAssets(
  assets: Record<string, AssetEngine>,
  target: ClientTarget,
  io: Transport,
  existing?: Awaited<ReturnType<typeof nativeOnly>>,
) {
  const state = existing ?? (await nativeOnly(target, io));
  const { manifest, pinned, destination, result } = state;
  for (const [name, index] of Object.entries(assets)) {
    if (Object.hasOwn(result, name) || name === "then")
      throw Error("duplicate or reserved client member " + name);
    if (JSON.stringify(manifest.assets?.[name]) !== JSON.stringify(assetContract(index)))
      throw Error("incompatible engine declaration " + name);
    const root = destination.path + "/assets/" + fileName(name) + "/";
    const files = "files" in pinned ? pinned.files : pinned.assets;
    if (!files) throw Error("missing asset transport");
    result[name] = index.bindAssets({
      layout: manifest.assetLayouts?.[name],
      baseURL:
        "baseURL" in pinned && pinned.baseURL ? new URL(root, pinned.baseURL).href : undefined,
      async files(relative) {
        if (
          !relative
            .split("/")
            .every((part) => /^[a-zA-Z0-9_.-]+$/.test(part) && part !== "." && part !== "..")
        )
          throw Error("invalid asset path");
        const data = await files(root + relative);
        if (data && "files" in pinned) pinned.onRead?.(root + relative, data.byteLength);
        return data;
      },
    });
  }
  return result;
}
async function nativeOnly(target: ClientTarget, io: Transport) {
  const { destination, io: pinned, revision } = await resolveClient(target, io);
  const manifest =
    "files" in pinned
      ? (pinned.manifest ?? (await loadManifest(destination, pinned.files)))
      : pinned.manifest;
  assertReadable(destination, manifest);
  if (
    !manifest.version ||
    ("version" in destination.pin && destination.pin.version !== manifest.version) ||
    (revision && revision !== manifest.revision)
  )
    throw Error("invalid engine revision");
  return { destination, pinned, manifest, result: Object.create(null) as Record<string, unknown> };
}

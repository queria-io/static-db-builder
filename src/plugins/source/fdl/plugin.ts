import { createHash } from "node:crypto";
import * as reader from "@queria-io/fdl";
import { identifier } from "../../../core/names.js";
import { checkSettings } from "../../../core/settings.js";
import { catalogTables, type SourcePlugin } from "../../../core/source.js";

const name = "sdb_source";

async function release(url: string, version?: string) {
  const root = new URL(url.endsWith("/") ? url : url + "/").href;
  let missingList = false;
  const legacy = new Set<string>();
  const dataset = await reader.resolve(root, {
    version,
    async fetch(target, init) {
      const response = await fetch(target, init);
      if (target === root + "datapackage.json" && response.status === 404) missingList = true;
      if (target === root + "datapackage.json" && response.ok) {
        const list = JSON.parse(await response.clone().text());
        for (const entry of list.resources) {
          const commit = entry["fdl:commit"];
          if (entry.path === `commits/${commit}.json`) legacy.add(commit);
        }
      }
      return response;
    },
  }).catch(async (error) => {
    if (!missingList || !(error instanceof reader.FdlError)) throw error;
    const legacyConfig = await fetch(root + "fdl.json");
    if (!legacyConfig.ok) throw Error(`No FDL dataset at ${root}: it has no datapackage.json`);
    throw Error(`The dataset at ${root} is published with FDL 0.x, which fdl() cannot read`);
  });
  const { commit, catalogUrl } = dataset;
  if (!legacy.has(commit))
    return { commit, catalogUrl, created: (await dataset.describe()).created };

  // alpha.8 uses both a different path and a different schema. Verify the
  // original bytes before taking its creation date. Never follow arbitrary paths.
  const response = await fetch(root + "commits/" + commit + ".json", { redirect: "error" });
  if (!response.ok) throw Error("Missing legacy FDL manifest");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if ("sha256:" + createHash("sha256").update(bytes).digest("hex") !== dataset.hash)
    throw Error("FDL manifest SHA-256 mismatch");
  const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  if (
    doc["fdl:commit"] !== commit ||
    (dataset.id !== undefined && (doc.id ?? doc["fdl:id"]) !== dataset.id) ||
    ![
      "https://fdl.queria.io/profiles/2/datapackage.json",
      "https://fdl.queria.io/schemas/v2/manifest.json",
    ].includes(doc.$schema) ||
    typeof doc.created !== "string" ||
    !Array.isArray(doc.resources) ||
    "fdl:expired" in doc ||
    "fdl:withdrawn" in doc
  )
    throw Error("Invalid legacy FDL manifest");
  return { commit, catalogUrl, created: doc.created };
}

/**
 * Reads one version of an FDL dataset through its Iceberg catalog. The FDL library finds the
 * version and refuses the ones whose data was deleted. schema holds the tables. Default "main".
 */
export function fdl(
  url: string,
  options: { version?: string; schema?: string } = {},
): SourcePlugin {
  checkSettings("fdl()", options, ["version", "schema"]);
  const { version, schema = "main" } = options;
  if (version === "") throw Error("Missing FDL version");
  if (!/^https?:\/\//.test(url)) throw Error(`fdl() takes the URL of a dataset, not ${url}`);
  identifier(schema);
  // Named imports would stop with an error of Node that does not say which version to install.
  if (!("resolve" in reader))
    throw Error("fdl() needs @queria-io/fdl 0.37. Run: npm install -D @queria-io/fdl@0.37");
  return {
    async snapshot(context) {
      const found = await release(url, version);
      const endpoint = found.catalogUrl.replaceAll("'", "''");
      await context.db.run("INSTALL iceberg; LOAD iceberg; INSTALL httpfs; LOAD httpfs");
      await context.db.run(
        `ATTACH '${name}' AS ${name} (TYPE iceberg, ENDPOINT '${endpoint}', AUTHORIZATION_TYPE 'none', ACCESS_DELEGATION_MODE 'none')`,
      );
      const tables = await catalogTables(context, name, schema);
      return { version: found.commit, createdAt: found.created, ...tables };
    },
  };
}

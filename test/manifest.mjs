import { join } from "node:path";

/** What the Parquet engine wrote into a manifest. */
export const layoutIn = (manifest) => manifest.engines.parquet.metadata;
/** The revision of manifests that a test writes by hand. */
export const testRevision = "0123456789abcdef".repeat(4);
/** The folder in an index that ships with the app where the files of a build are. */
export const buildIn = ({ revision }) => revision.slice(0, 16);
/** The files of one engine, in a folder that has the manifest. */
export const engineIn = (dir, manifest, engine = "parquet") => join(dir, buildIn(manifest), engine);
/** A manifest that holds only Parquet tables. */
export const manifestOf = (layout, extra = {}) => ({
  format: 6,
  sourceVersion: layout.version,
  revision: testRevision,
  ...extra,
  engines: { parquet: { format: 3, metadata: layout } },
});
/** The destination as the Parquet engine sees it. */
export const parquetTarget = (target) => ({ ...target, path: target.path + "/parquet" });

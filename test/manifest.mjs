/** What the Parquet engine wrote into a manifest. */
export const layoutIn = (manifest) => manifest.engines.parquet.metadata;
/** A manifest that holds only Parquet tables. */
export const manifestOf = (layout, extra = {}) => ({
  sdb: 5,
  version: layout.version,
  ...extra,
  engines: { parquet: { format: 2, metadata: layout } },
});
/** The destination as the Parquet engine sees it. */
export const parquetTarget = (target) => ({ ...target, path: target.path + "/parquet" });

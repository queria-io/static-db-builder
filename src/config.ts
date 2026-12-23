// Entry of static-db-builder/config: the settings in sdb.config.ts, and sources that read files.
export * from "./core/config.js";
export { csv, parquet } from "./plugins/files/plugin.js";

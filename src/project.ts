// Builds sdb.config.ts. Adds what the core leaves to be chosen: the plugins and the default host.
import type { Config, ProjectConfig } from "./core/config.js";
import { applyPlugins } from "./core/config-plugin.js";
import { buildProject as build } from "./core/project.js";
import { local } from "./plugins/host/local/plugin.js";

/** The settings that switching versions needs. Leaves the source alone. */
export async function resolvePlace(written: Config) {
  const { host = local(), output } = await applyPlugins(written, { indexes: false });
  return { host, output };
}
/** Completes sdb.config.ts. */
export async function resolveProject(written: Config): Promise<ProjectConfig> {
  const config = await applyPlugins(written);
  if (!Object.keys(config.indexes ?? {}).length)
    throw Error(
      `sdb.config.ts needs indexes with at least one table. Found: ${Object.keys(written).join(", ")}`,
    );
  return {
    ...config,
    // Checked with the other settings when the build starts.
    source: config.source!,
    indexes: config.indexes!,
    host: config.host ?? local(),
  };
}
export const buildProject = async (config: Config, options?: { update?: boolean }) =>
  build(await resolveProject(config), options);

/**
 * Engines that sdb optimize asks for other settings, whether or not the config uses them.
 * They cover the same searches, so one can stand in for another.
 */
export const includedEngines = async () => [
  (await import("./plugins/engine/parquet/plugin.js")).enginePlugin,
  (await import("./plugins/engine/sstable/plugin.js")).enginePlugin,
];

// Builds sdb.config.ts. Adds the plugin that the core leaves to be chosen: the default host.
import type { Config } from "./core/config.js";
import { buildProject as build } from "./core/project.js";
import { workersAssets } from "./plugins/host/workers-assets/plugin.js";

export const withHost = (config: Config): Config => ({
  ...config,
  host: config.host ?? workersAssets(),
});
export const buildProject = (config: Config, options?: { update?: boolean }) =>
  build(withHost(config), options);

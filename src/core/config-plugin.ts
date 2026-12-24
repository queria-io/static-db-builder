import type { Config } from "./config.js";

/** Fills settings that sdb.config.ts leaves out. Goes in plugins. */
export type ConfigPlugin = Readonly<{
  /** Shown in errors. */
  name: string;
  /** Gets sdb.config.ts as written and returns settings to add. */
  config(written: Readonly<Config>): PluginConfig | Promise<PluginConfig>;
}>;
export type PluginConfig = Omit<Config, "plugins" | "indexes"> & {
  /** A function when it reads the source. Commands that only switch versions do not call it. */
  indexes?: Config["indexes"] | (() => Config["indexes"]);
};
type Applied = Omit<Config, "plugins">;

/** Settings with one entry per table or name. Entries are added one by one. */
const grouped = new Set(["indexes", "queries", "select", "tables"]);
const isGroup = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * Adds the settings of the plugins. What sdb.config.ts says always wins, and two plugins cannot
 * give the same setting, so the order of plugins never matters.
 */
export async function applyPlugins(
  { plugins = [], ...written }: Config,
  { indexes = true } = {},
): Promise<Applied> {
  if (!Array.isArray(plugins)) throw Error("Set plugins to a list, such as [cloudflare({ ... })]");
  const config: Record<string, unknown> = { ...written };
  const owners = new Map<string, string>();
  const add = (target: Record<string, unknown>, key: string, value: unknown, label: string, name: string) => {
    if (value === undefined) return;
    const owner = owners.get(label);
    if (owner !== undefined)
      throw Error(`Both ${owner} and ${name} set ${label}. Write ${label} in sdb.config.ts to choose one`);
    if (Object.hasOwn(target, key) && target[key] !== undefined) return;
    owners.set(label, name);
    Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
  };
  for (const [i, plugin] of plugins.entries()) {
    if (typeof plugin?.config !== "function" || typeof plugin.name !== "string" || !plugin.name)
      throw Error(`plugins[${i}] is not a plugin. Call a function such as cloudflare({ ... })`);
    const { name } = plugin;
    const added = await plugin.config({ ...written });
    if (!isGroup(added)) throw Error(`${name} must return settings`);
    if ("plugins" in added) throw Error(`${name} cannot add plugins`);
    const { indexes: searches, ...rest } = added;
    const settings: Record<string, unknown> = rest;
    if (indexes) settings.indexes = typeof searches === "function" ? searches() : searches;
    for (const [key, value] of Object.entries(settings))
      if (grouped.has(key) && isGroup(value)) {
        const merged = { ...(config[key] as object | undefined) };
        config[key] = merged;
        for (const [entry, setting] of Object.entries(value))
          add(merged, entry, setting, `${key}.${entry}`, name);
      } else add(config, key, value, key, name);
  }
  return config as Applied;
}

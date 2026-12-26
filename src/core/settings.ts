/**
 * Throws for a setting that nothing reads. sdb.config.ts runs without a type check, and an ignored
 * setting would build or upload something else than what is written.
 */
export function checkSettings(place: string, value: unknown, names: readonly string[]) {
  if (value === undefined) return;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error(`${place}: settings must be an object`);
  for (const [name, setting] of Object.entries(value))
    if (setting !== undefined && !names.includes(name))
      throw Error(
        `${place}: unknown setting ${name}. ${names.length ? "Use one of: " + names.join(", ") : "It takes no settings"}`,
      );
}

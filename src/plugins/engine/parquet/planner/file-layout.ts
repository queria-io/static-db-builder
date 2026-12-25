/** How the files of one search are written. Answers stay the same. Default: chosen by the build. */
export type FileLayout = {
  /** Zstd level from 1 to 22. */
  zstdLevel?: number;
};
/** For files split by key. */
export type KeyLayout = FileLayout & {
  /** Number of files. More files mean smaller reads. */
  buckets?: number;
};
export type PrefixLayout = KeyLayout & {
  /**
   * The list of files that a prefix search reads first. "whole" keeps it in one file, and "paged"
   * splits it when that makes the first read smaller, for one more round trip.
   */
  fileList?: "whole" | "paged";
};
/** An index of terms has two sets of files: the terms, and the rows of each term. */
export type TermLayout = { dictionary?: KeyLayout; postings?: KeyLayout };
/** Layouts by the name of the files. */
export type Layouts = Record<string, { layout: PrefixLayout }>;

/** Throws for settings that are wrong whatever the data is. */
export function checkLayout(label: string, layout: PrefixLayout, fields: readonly string[]) {
  if (!layout || typeof layout !== "object" || Array.isArray(layout))
    throw Error(`${label} must be an object`);
  for (const field of Object.keys(layout))
    if (!fields.includes(field))
      throw Error(`${label}: unknown setting ${field}. Use one of: ${fields.join(", ")}`);
  const whole = (name: "buckets" | "zstdLevel", max: number) => {
    const value = layout[name];
    if (value !== undefined && !(Number.isInteger(value) && value >= 1 && value <= max))
      throw Error(`${label}.${name} must be an integer from 1 to ${max}`);
  };
  whole("buckets", 2147483647);
  whole("zstdLevel", 22);
  if (layout.fileList !== undefined && !["whole", "paged"].includes(layout.fileList))
    throw Error(`${label}.fileList must be "whole" or "paged"`);
}

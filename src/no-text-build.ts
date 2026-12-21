// Keep DuckDB preparation SQL out of browser and Worker bundles.
export function prepareText(): never {
  throw Error("Build full-text indexes in Node.js");
}

// Keep DuckDB preparation SQL out of browser and Worker bundles.
export function prepareTerms(): never {
  throw Error("Build term indexes in Node.js");
}

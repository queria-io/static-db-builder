// Keep DuckDB preparation SQL out of browser and Worker bundles.
export function prepareAreas(): never {
  throw Error("Build covers() indexes in Node.js");
}

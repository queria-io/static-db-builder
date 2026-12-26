// Keep DuckDB preparation SQL out of browser and Worker bundles.
export function prepareTerms(): never {
  throw Error("Build term indexes in Node.js");
}
export function preparePlaces(): never {
  throw Error("Build term indexes in Node.js");
}
export function prepareKey(): never {
  throw Error("Build prefix indexes in Node.js");
}

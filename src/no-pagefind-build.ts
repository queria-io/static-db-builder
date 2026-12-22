function unavailable(): never {
  throw Error("Build indexes in Node.js");
}
export { unavailable as writePagefind, unavailable as writeSearches };

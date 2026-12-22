function unavailable(): never {
  throw Error("Build indexes in Node.js");
}
/** Browsers load Pagefind from the published files. */
export function openInNode(): never {
  throw Error("Pagefind needs baseURL, the URL that the index files are served from");
}
export { unavailable as writePagefind, unavailable as writeSearches };

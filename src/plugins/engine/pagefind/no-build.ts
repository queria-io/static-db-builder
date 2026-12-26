import { invalid } from "../../../core/errors.js";

function unavailable(): never {
  throw Error("Build indexes in Node.js");
}
/** Browsers load Pagefind from the published files. */
export function openInNode(): never {
  throw invalid("Pagefind needs baseURL, the URL that the index files are served from");
}
export { unavailable as writePagefind, unavailable as writeSearches };

import { invalid } from "../../../core/errors.js";

function unavailable(): never {
  throw Error("Build indexes in Node.js");
}
/** Browsers load Pagefind from the published files. */
export function openInNode(): never {
  throw invalid(
    "Pagefind runs code from the folder of the index. Pass its URL as baseURL when from is on another origin, or is not a URL",
  );
}
export { unavailable as writePagefind, unavailable as writeSearches };

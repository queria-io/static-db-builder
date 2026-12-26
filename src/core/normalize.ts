import { invalid } from "./errors.js";

const steps = {
  /** Unicode NFKC. Makes character widths and compatibility characters equal. */
  nfkc: (text: string) => text.normalize("NFKC"),
  lowercase: (text: string) => text.toLowerCase(),
};
/** Changes applied to both the stored text and the search text, in this order. */
export type Normalize = readonly (keyof typeof steps)[];

/** What a search of text compares when the config does not say: "ＬＡＭＰ" finds "Lamp". */
export const ignoreCase: Normalize = ["nfkc", "lowercase"];

/** The build and the client must share this function. */
export function normalizer(names: Normalize = []) {
  if (!Array.isArray(names as unknown)) throw invalid("normalize must be an array");
  const unknown = names.find((name) => !Object.hasOwn(steps, name));
  if (unknown !== undefined)
    throw invalid(`unknown normalize step ${unknown}. Found: ${Object.keys(steps).join(", ")}`);
  if (new Set(names).size !== names.length) throw invalid("normalize repeats a step");
  return (text: string) => names.reduce((value, name) => steps[name](value), text);
}

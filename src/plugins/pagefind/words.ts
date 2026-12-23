/**
 * Splits a search text into words for languages written without spaces. Pagefind does this
 * only when <html lang> names such a language, and leaves words separated by spaces as they are.
 */
export function wordsOf(language: string): (text: string) => string {
  const unspaced = ["ja", "zh", "th"].includes(language.toLowerCase().split("-")[0]);
  if (!unspaced || typeof Intl.Segmenter === "undefined") return (text) => text;
  const segmenter = new Intl.Segmenter(language, { granularity: "word" });
  return (text) => Array.from(segmenter.segment(text), ({ segment }) => segment).join(" ");
}

const punctuation = /(?!\p{Pc})\p{P}/gu;
/** Pagefind takes a text in quotes as an exact match. */
const exact = /^\s*".+"\s*$/;

/**
 * Splits a search text into words the way Pagefind splits texts of the index language.
 * Pagefind takes the language from <html lang>, which can differ from page to page and is
 * missing in Node.js. It leaves words that are already separated by spaces as they are.
 */
export function wordsOf(language: string): (text: string) => string {
  const spaced = !["ja", "zh", "th"].includes(language.toLowerCase().split("-")[0]);
  // Pagefind drops punctuation too, but on a Japanese page it would split foo-bar there first.
  if (spaced)
    return (text) => {
      const words = text.replace(punctuation, "");
      return exact.test(text) ? `"${words}"` : words;
    };
  if (typeof Intl.Segmenter === "undefined") return (text) => text;
  const segmenter = new Intl.Segmenter(language, { granularity: "word" });
  return (text) => Array.from(segmenter.segment(text), ({ segment }) => segment).join(" ");
}

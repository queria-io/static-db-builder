const sizes = { bigram: 2, trigram: 3 };
/** How text is cut into terms: every run of two or three characters. */
export type Tokenize = keyof typeof sizes;

export function termSize(tokenize: Tokenize) {
  if (!Object.hasOwn(sizes, tokenize))
    throw Error(`unknown tokenize ${tokenize}. Found: ${Object.keys(sizes).join(", ")}`);
  return sizes[tokenize];
}

/** Distinct terms in order. Text shorter than a term is one term. The build repeats this in SQL. */
export function termsOf(value: string, size: number) {
  const chars = Array.from(value);
  if (chars.length < size) return chars.length ? [value] : [];
  return [
    ...new Set(
      Array.from({ length: chars.length - size + 1 }, (_, i) => chars.slice(i, i + size).join("")),
    ),
  ];
}

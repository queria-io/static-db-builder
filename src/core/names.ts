/** Column and relation names. Callers always quote them in SQL. */
export function identifier(s: string) {
  if (!/^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(s)) throw Error("invalid identifier " + s);
  return s;
}

/** Names that become paths and URLs. */
export function fileName(s: string) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(s)) throw Error("invalid identifier " + s);
  return s;
}

/**
 * A table of an engine, such as items.search.terms. Names from the config have no dot, so tables of
 * different searches never have the same name.
 */
export function tableName(s: string) {
  for (const part of s.split(".")) fileName(part);
  return s;
}
/** A table or column name in SQL. */
export const quoted = (s: string) => '"' + s.split(".").map(identifier).join(".") + '"';

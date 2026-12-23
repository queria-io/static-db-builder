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

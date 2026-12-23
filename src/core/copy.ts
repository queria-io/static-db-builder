function copy(value: unknown): unknown {
  if (value instanceof Date) return new Date(value);
  return Array.isArray(value) ? value.map(copy) : value;
}

/** Files stay in client memory. Callers get copies, so changing a result never changes a later search. */
export function copyRow<R>(row: R): R {
  const result = { ...row } as Record<string, unknown>;
  for (const name in result)
    if (typeof result[name] === "object") result[name] = copy(result[name]);
  return result as R;
}

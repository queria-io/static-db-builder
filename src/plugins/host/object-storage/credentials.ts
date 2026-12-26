/** A credential that the environment issued, and the time when it stops working. */
export type Issued<T> = { value: T; expires: number };

/** Reuses a credential, and asks for a new one four minutes before the old one expires. */
export function renewed<T>(issue: () => Promise<Issued<T>>): () => Promise<T> {
  let current: Issued<T> | undefined;
  let next: Promise<Issued<T>> | undefined;
  return async () => {
    if (current && current.expires - Date.now() > 240_000) return current.value;
    // Reads at the same time wait for one request.
    next ??= issue().finally(() => (next = undefined));
    try {
      current = await next;
    } catch (error) {
      // The old one still works for a few minutes. The next read asks again.
      if (!current || current.expires <= Date.now()) throw error;
    }
    return current.value;
  };
}

/** Asks a service inside the environment for a credential. Errors never hold the answer. */
export async function issue(name: string, url: string, headers: Record<string, string>) {
  for (let failures = 0; ; failures++) {
    let problem: string;
    try {
      const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(3000) });
      if (response.ok) return (await response.json()) as Record<string, unknown>;
      await response.body?.cancel();
      problem = String(response.status);
      if (response.status !== 429 && response.status < 500) failures = 2;
    } catch {
      problem = "no answer";
    }
    if (failures >= 2) throw Error(`Cannot get credentials from ${name}: ${problem}`);
    await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** failures));
  }
}

/** Checks an answer of issue(). expires is in milliseconds. */
export function issued(name: string, value: unknown, expires: number): Issued<string> {
  if (typeof value !== "string" || !value || !Number.isFinite(expires))
    throw Error(`Cannot get credentials from ${name}: unknown answer`);
  return { value, expires };
}

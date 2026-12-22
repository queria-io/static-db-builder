const utf8 = new TextEncoder();

function mix(k: number) {
  k = Math.imul(k, 0xcc9e2d51);
  return Math.imul((k << 15) | (k >>> 17), 0x1b873593);
}

// Iceberg bucket transform: UTF-8 strings, and signed little-endian 64-bit
// integers. Promoting int to long must preserve its bucket.
export function hash(key: string | bigint, n: number) {
  let bytes: Uint8Array;
  if (typeof key === "string") bytes = utf8.encode(key);
  else {
    if (BigInt.asIntN(64, key) !== key) throw Error("integer key outside signed 64-bit range");
    bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setBigInt64(0, key, true);
  }
  let h = 0;
  let i = 0;
  for (; i + 4 <= bytes.length; i += 4) {
    const k = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    h ^= mix(k);
    h = (Math.imul((h << 13) | (h >>> 19), 5) + 0xe6546b64) | 0;
  }
  let tail = 0;
  for (let j = bytes.length - 1; j >= i; j--) tail = (tail << 8) | bytes[j];
  h ^= mix(tail) ^ bytes.length;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) & 0x7fffffff) % size(n);
}

export function bucketTransform(n: number) {
  return `bucket[${size(n)}]`;
}

export function size(n: number) {
  if (!Number.isSafeInteger(n) || n < 1) throw Error("invalid partition count");
  return n;
}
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

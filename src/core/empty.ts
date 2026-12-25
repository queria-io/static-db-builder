/**
 * The files that a table does not have, because no row belongs to them. One bit for each file in
 * base64, set when there is no file. The client skips these files, so any other file that is
 * missing is an error and not an empty result.
 */
export function encodeEmpty(total: number, exists: ReadonlySet<number>) {
  const bits = new Uint8Array(Math.ceil(total / 8));
  for (let i = 0; i < total; i++) if (!exists.has(i)) bits[i >> 3] |= 1 << (i & 7);
  let text = "";
  for (const byte of bits) text += String.fromCharCode(byte);
  return btoa(text);
}

export function decodeEmpty(encoded: string, total: number) {
  const bits = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  if (bits.length !== Math.ceil(total / 8)) throw Error("invalid list of empty files");
  return (i: number) => (bits[i >> 3] & (1 << (i & 7))) !== 0;
}

// Selected explicitly so a browser bundle never needs node:zlib by default.
import { zstdDecompressSync } from "node:zlib";

export function decompress(data: Uint8Array): Uint8Array {
  return zstdDecompressSync(data);
}

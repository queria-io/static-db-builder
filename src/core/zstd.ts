import { decompress as portable } from "fzstd";

type Decompress = (data: Uint8Array) => Uint8Array;
let decoder: Decompress | undefined;

/**
 * The decoder of the runtime. It is looked up while running, not imported, so that browsers and
 * bundlers never see node:zlib. Node.js has it, and so has Cloudflare Workers with nodejs_compat.
 */
function nativeDecoder(): Decompress | null {
  try {
    const { process } = globalThis as { process?: Partial<NodeJS.Process> };
    const decode = process?.getBuiltinModule?.("node:zlib")?.zstdDecompressSync;
    if (!decode) return null;
    return (data) => {
      const { buffer, byteOffset, byteLength } = decode(data);
      // Not a Buffer, whose slice() shares memory.
      return new Uint8Array(buffer, byteOffset, byteLength);
    };
  } catch {
    return null;
  }
}

/**
 * Decompresses Zstandard data, with the decoder of the runtime when it has one.
 * Truncated data can give a part of the result instead of an error, so callers check the content.
 */
export const decompress: Decompress = (data) => (decoder ??= nativeDecoder() ?? portable)(data);

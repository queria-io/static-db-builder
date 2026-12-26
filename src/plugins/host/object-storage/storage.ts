import type { Storage } from "../../../core/host.js";

/** Files are uploaded with one request each, from memory. */
export const uploadLimit = 1024 ** 3;

/** Reads a credential from the environment, so that it stays out of the config. */
export function secret(name: string): string {
  const value = process.env[name];
  if (!value) throw Error(`Set the environment variable ${name}`);
  // Also keeps the value out of the errors that fetch would throw.
  if (/\s/.test(value)) throw Error(`Remove spaces and line breaks from ${name}`);
  return value;
}

export function checkPrefix(prefix = "") {
  if (prefix && !/^([\w-][\w.-]*\/)+$/.test(prefix))
    throw Error(`Invalid prefix ${JSON.stringify(prefix)}. Write a directory, such as "items/"`);
  return prefix;
}

/** Sends a condition with either header, for services that follow HTTP. */
export const matchEtag = (expected: string | null): Record<string, string> =>
  expected === null ? { "If-None-Match": "*" } : { "If-Match": expected };

/** Stops before a request, because fetch repeats an address that it cannot read in its error. */
function checkEndpoint(endpoint: string) {
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || /[?#\s]/.test(endpoint))
    throw Error("Invalid endpoint. Write an address without credentials, such as https://example.com");
}

/** What differs between the services. The rest is HTTP that they share. */
export type Service = {
  /** Names the bucket and the endpoint in errors. Never holds a credential. */
  bucket: string;
  endpoint: string;
  /** Directory inside the bucket. */
  prefix?: string;
  /** Address of the bucket or of a file in it. */
  url(path: string, query?: URLSearchParams): string;
  /** Gets the credentials, and returns a function that sends a request with them. */
  authorize(): Promise<(url: string, init: RequestInit) => Promise<Response>>;
  /** Headers of an upload. The destination compares a digest with the bytes that arrive. */
  upload(data: Uint8Array<ArrayBuffer>): Record<string, string> | Promise<Record<string, string>>;
  /** Headers that write only over the expected object, or only where there is none. */
  condition(expected: string | null): Record<string, string>;
  /** Identifies the content of an object for condition(). */
  etag(headers: Headers): string | null;
  /** Query and element names of a list. */
  list: { query: Record<string, string>; next: string; entry: string; key: string; size: string; after: string };
  /** Error codes for a missing bucket. */
  missing: string;
};

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const texts = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, "g"))].map(([, text]) =>
    text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => entities[name]),
  );
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function openStorage(service: Service, use: "deploy" | "search" = "deploy"): Storage {
  const { bucket, endpoint, list } = service;
  checkEndpoint(endpoint);
  const prefix = checkPrefix(service.prefix);

  const patience =
    use === "search"
      ? { network: 2, busy: 2, wait: 100, limit: 10_000 }
      : { network: 3, busy: 7, wait: 500, limit: undefined };

  async function request(url: string, init: RequestInit = {}): Promise<Response> {
    const send = await service.authorize();
    for (let failures = 0; ; failures++) {
      let response: Response;
      try {
        const signal = patience.limit ? AbortSignal.timeout(patience.limit) : undefined;
        response = await send(url, { ...init, redirect: "manual", signal });
      } catch (error) {
        if (failures >= patience.network) throw Error(`Cannot reach ${endpoint}`, { cause: error });
        await wait(patience.wait * (failures + 1));
        continue;
      }
      // The service is busy or failed for a moment.
      if ((response.status !== 429 && response.status < 500) || failures >= patience.busy) return response;
      await response.body?.cancel();
      await wait(100 * 2 ** failures);
    }
  }
  async function failed(action: string, response: Response): Promise<never> {
    const [code] = texts(await response.text(), "Code");
    const hint = [401, 403].includes(response.status)
      ? ". The credentials must be valid and allow this here"
      : "";
    throw Error(
      `Cannot ${action} in ${bucket}: ${response.status} ${code ?? response.statusText}${hint}`,
    );
  }

  return {
    async read(path, range) {
      const headers: Record<string, string> = range
        ? { Range: `bytes=${range.offset}-${range.offset + range.length - 1}` }
        : {};
      const response = await request(service.url(prefix + path), { headers });
      if (response.status === 404) {
        const [code] = texts(await response.text(), "Code");
        if (code === service.missing) throw Error(`There is no ${bucket} at ${endpoint}`);
        return null;
      }
      if (response.status !== (range ? 206 : 200)) return failed("read " + path, response);
      const data = await response.arrayBuffer();
      if (range && data.byteLength !== range.length) throw Error("short range of " + path);
      const etag = service.etag(response.headers);
      if (!etag) throw Error(`${endpoint} does not identify the content of files`);
      return { data, etag };
    },
    async write(path, bytes, { type, cache, expected }) {
      const data = bytes as Uint8Array<ArrayBuffer>;
      const response = await request(service.url(prefix + path), {
        method: "PUT",
        body: data,
        headers: {
          "Content-Type": type,
          "Cache-Control": cache,
          ...(await service.upload(data)),
          ...(expected !== undefined && service.condition(expected)),
        },
      });
      // 409: another conditional write was running. 404: the object to replace is gone.
      if (expected !== undefined && [404, 409, 412].includes(response.status)) {
        await response.body?.cancel();
        return false;
      }
      if (!response.ok) return failed("write " + path, response);
      await response.body?.cancel();
      return true;
    },
    async remove(path) {
      const response = await request(service.url(prefix + path), { method: "DELETE" });
      if (!response.ok && response.status !== 404) return failed("delete " + path, response);
      await response.body?.cancel();
    },
    async list(directory) {
      const found: { path: string; bytes: number }[] = [];
      let next: string | undefined;
      do {
        const query = new URLSearchParams({
          ...list.query,
          prefix: prefix + directory,
          ...(next && { [list.after]: next }),
        });
        const response = await request(service.url("", query));
        if (!response.ok) return failed("list files", response);
        const xml = await response.text();
        for (const [, entry] of xml.matchAll(new RegExp(`<${list.entry}>(.*?)</${list.entry}>`, "gs")))
          found.push({
            path: texts(entry, list.key)[0].slice(prefix.length),
            bytes: Number(texts(entry, list.size)[0]),
          });
        next = texts(xml, list.next)[0];
      } while (next);
      return found;
    },
  };
}

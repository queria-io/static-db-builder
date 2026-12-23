import { AwsClient } from "aws4fetch";
import type { Storage } from "../../../core/host.js";

export type Bucket = {
  endpoint: string;
  region: string;
  bucket: string;
  /** Directory inside the bucket. */
  prefix?: string;
};
export type Credentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
};

/** Reads credentials from the environment, so that they stay out of the config. */
export function fromEnvironment(id: string, secret: string, session?: string): Credentials {
  const { [id]: accessKeyId, [secret]: secretAccessKey } = process.env;
  if (!accessKeyId || !secretAccessKey)
    throw Error(`Set the environment variables ${id} and ${secret} to upload`);
  // Also keeps the values out of the errors that fetch would throw.
  if (/\s/.test(accessKeyId + secretAccessKey + (session ? (process.env[session] ?? "") : "")))
    throw Error(`Remove spaces and line breaks from ${[id, secret, session].filter(Boolean).join(", ")}`);
  const sessionToken = session && process.env[session];
  return { accessKeyId, secretAccessKey, ...(sessionToken && { sessionToken }) };
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const texts = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, "g"))].map(([, text]) =>
    text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => entities[name]),
  );

/** Opens a bucket through the S3 API. */
export function openBucket(
  { endpoint, region, bucket, prefix = "" }: Bucket,
  credentials: Credentials,
): Storage {
  if (!/^[\w.-]+$/.test(bucket)) throw Error("Invalid bucket " + JSON.stringify(bucket));
  if (prefix && !/^([\w-][\w.-]*\/)+$/.test(prefix))
    throw Error(`Invalid prefix ${JSON.stringify(prefix)}. Write a directory, such as "items/"`);
  // The client also repeats requests that end with 429 or 5xx.
  const client = new AwsClient({ ...credentials, service: "s3", region });
  const root = `${endpoint.replace(/\/$/, "")}/${bucket}`;

  async function request(url: string, init: RequestInit = {}, tries = 4): Promise<Response> {
    try {
      return await client.fetch(url, { ...init, redirect: "manual" });
    } catch (error) {
      if (tries <= 1) throw Error(`Cannot reach ${endpoint}`, { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 2000 / tries));
      return request(url, init, tries - 1);
    }
  }
  async function failed(action: string, response: Response): Promise<never> {
    const [code] = texts(await response.text(), "Code");
    const hint =
      response.status === 403 ? ". The key needs permission to read and write this bucket" : "";
    throw Error(
      `Cannot ${action} in bucket ${bucket}: ${response.status} ${code ?? response.statusText}${hint}`,
    );
  }

  return {
    async read(path, range) {
      const headers: Record<string, string> = range
        ? { Range: `bytes=${range.offset}-${range.offset + range.length - 1}` }
        : {};
      const response = await request(`${root}/${prefix}${path}`, { headers });
      if (response.status === 404) {
        const [code] = texts(await response.text(), "Code");
        if (code === "NoSuchBucket") throw Error(`There is no bucket ${bucket} at ${endpoint}`);
        return null;
      }
      if (response.status !== (range ? 206 : 200)) return failed("read " + path, response);
      const data = await response.arrayBuffer();
      if (range && data.byteLength !== range.length) throw Error("short range of " + path);
      return { data, etag: response.headers.get("etag") ?? "" };
    },
    async write(path, data, { type, cache, expected }) {
      const digest = await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>);
      const response = await request(`${root}/${prefix}${path}`, {
        method: "PUT",
        body: data as Uint8Array<ArrayBuffer>,
        headers: {
          "Content-Type": type,
          "Cache-Control": cache,
          // The destination compares this with the bytes that arrive.
          "X-Amz-Content-Sha256": Buffer.from(digest).toString("hex"),
          ...(expected === null && { "If-None-Match": "*" }),
          ...(expected && { "If-Match": expected }),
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
    async list(directory) {
      const found: { path: string; bytes: number }[] = [];
      let next: string | undefined;
      do {
        const query = new URLSearchParams({
          "list-type": "2",
          prefix: prefix + directory,
          ...(next && { "continuation-token": next }),
        });
        const response = await request(`${root}?${query}`);
        if (!response.ok) return failed("list files", response);
        const xml = await response.text();
        for (const [, entry] of xml.matchAll(/<Contents>(.*?)<\/Contents>/gs))
          found.push({
            path: texts(entry, "Key")[0].slice(prefix.length),
            bytes: Number(texts(entry, "Size")[0]),
          });
        next = texts(xml, "NextContinuationToken")[0];
      } while (next);
      return found;
    },
  };
}

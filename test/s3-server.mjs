import { createHash } from "node:crypto";
import { createServer } from "node:http";

/** The part of the S3 API that sdb deploy uses, in memory. Lists return pages of two. */
export async function s3Server(bucket) {
  const objects = new Map();
  const requests = [];
  const state = { objects, requests, before: async () => {}, after: () => false };
  const etagOf = (body) => `"${createHash("md5").update(body).digest("hex")}"`;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const key = decodeURIComponent(url.pathname).slice(bucket.length + 2);
    const send = (status, data = "", headers = {}) => res.writeHead(status, headers).end(data);
    const fail = (status, code) => send(status, `<Error><Code>${code}</Code></Error>`);
    if (url.pathname === "/event") return send(200, String(state.event?.() ?? ""));
    requests.push(`${req.method} ${key || "?" + url.searchParams.get("prefix")}`);
    if (!req.headers.authorization?.includes("Credential=sdbtest/")) return fail(403, "AccessDenied");
    if (url.pathname.split("/")[1] !== bucket) return fail(404, "NoSuchBucket");
    const status = await state.before(req.method, key);
    if (status) return fail(status, "Injected");
    const found = objects.get(key);
    if (req.method === "PUT") {
      const { "if-match": match, "if-none-match": none } = req.headers;
      if (createHash("sha256").update(body).digest("hex") !== req.headers["x-amz-content-sha256"])
        return fail(400, "XAmzContentSHA256Mismatch");
      if (none && found) return fail(412, "PreconditionFailed");
      if (match && !found) return fail(404, "NoSuchKey");
      if (match && match !== etagOf(found.body)) return fail(412, "PreconditionFailed");
      objects.set(key, { body, type: req.headers["content-type"], cache: req.headers["cache-control"] });
      return state.after(req.method, key) ? fail(500, "InternalError") : send(200);
    }
    if (!key) {
      const names = [...objects.keys()].filter((k) => k.startsWith(url.searchParams.get("prefix")));
      const start = Number(url.searchParams.get("continuation-token") ?? 0);
      const page = names.sort().slice(start, start + 2);
      const next = start + 2 < names.length;
      const entries = page.map(
        (k) => `<Contents><Key>${k}</Key><Size>${objects.get(k).body.length}</Size></Contents>`,
      );
      return send(
        200,
        `<ListBucketResult>${entries.join("")}${next ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ""}</ListBucketResult>`,
      );
    }
    if (!found) return fail(404, "NoSuchKey");
    const headers = { etag: etagOf(found.body), "content-type": found.type };
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
    if (range) return send(206, found.body.subarray(Number(range[1]), Number(range[2]) + 1), headers);
    return send(200, found.body, headers);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(state, {
    endpoint: `http://127.0.0.1:${server.address().port}`,
    close: () => server.close(),
  });
}

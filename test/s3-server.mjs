import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";

/** What Google Cloud Storage and Azure Blob Storage do differently, from their documentation. */
const services = {
  s3: {
    allows: (req, query, session) =>
      req.headers.authorization?.includes("Credential=sdbtest/") &&
      req.headers["x-amz-security-token"] === session,
    arrived: ({ headers }, body) =>
      createHash("sha256").update(body).digest("hex") === headers["x-amz-content-sha256"],
    missing: "NoSuchBucket",
  },
  gcs: {
    allows: (req) => req.headers.authorization === "Bearer sdbtest",
    missing: "NoSuchBucket",
  },
  azure: {
    allows: (req, query) =>
      (query.get("sig") === "sdb+test/=" || req.headers.authorization === "Bearer sdbtest") &&
      !!req.headers["x-ms-version"],
    missing: "ContainerNotFound",
  },
};
const md5 = (body) => createHash("md5").update(body).digest("base64");

/** The part of each storage API that sdb deploy uses, in memory. Lists return pages of two. */
export async function s3Server(bucket, service = "s3") {
  const { allows, missing, arrived = ({ headers }, body) => headers["content-md5"] === md5(body) } =
    services[service];
  let generation = 0;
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
    // Apps read a public bucket without credentials.
    const open = state.public && req.method === "GET" && key;
    if (!open && !allows(req, url.searchParams, state.session)) return fail(403, "AccessDenied");
    if (url.pathname.split("/")[1] !== bucket) return fail(404, missing);
    const status = await state.before(req.method, key);
    if (status === "drop") return req.socket.destroy();
    if (status) return fail(status, "Injected");
    const found = objects.get(key);
    if (req.method === "PUT") {
      if (!arrived(req, body)) return fail(400, "DigestMismatch");
      if (service === "azure" && req.headers["x-ms-blob-type"] !== "BlockBlob")
        return fail(400, "MissingRequiredHeader");
      // Google ignores If-Match and If-None-Match on uploads.
      const { "if-match": match, "if-none-match": none } = service === "gcs" ? {} : req.headers;
      const wanted = service === "gcs" && req.headers["x-goog-if-generation-match"];
      if (wanted && wanted !== String(found?.generation ?? 0)) return fail(412, "PreconditionFailed");
      if (none && found) return service === "azure" ? fail(409, "BlobAlreadyExists") : fail(412, "PreconditionFailed");
      if (match && !found) return fail(404, "NoSuchKey");
      if (match && match !== etagOf(found.body)) return fail(412, "PreconditionFailed");
      objects.set(key, { body, generation: ++generation, type: req.headers["content-type"], cache: req.headers["cache-control"] });
      return state.after(req.method, key) ? fail(500, "InternalError") : send(200);
    }
    if (req.method === "DELETE") {
      if (!found) return fail(404, "NoSuchKey");
      objects.delete(key);
      return send(service === "azure" ? 202 : 204);
    }
    if (!key) {
      const names = [...objects.keys()].filter((k) => k.startsWith(url.searchParams.get("prefix")));
      const azure = service === "azure";
      const start = Number(url.searchParams.get(azure ? "marker" : "continuation-token") ?? 0);
      const page = names.sort().slice(start, start + 2);
      const next = start + 2 < names.length;
      const entries = page.map((k) => {
        const size = objects.get(k).body.length;
        return azure
          ? `<Blob><Name>${k}</Name><Properties><Content-Length>${size}</Content-Length></Properties></Blob>`
          : `<Contents><Key>${k}</Key><Size>${size}</Size></Contents>`;
      });
      if (url.searchParams.get(azure ? "comp" : "list-type") !== (azure ? "list" : "2"))
        return fail(400, "InvalidQuery");
      if (azure)
        return send(
          200,
          `<EnumerationResults><Blobs>${entries.join("")}</Blobs>${next ? `<NextMarker>${start + 2}</NextMarker>` : "<NextMarker />"}</EnumerationResults>`,
        );
      return send(
        200,
        `<ListBucketResult>${entries.join("")}${next ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ""}</ListBucketResult>`,
      );
    }
    if (!found) return fail(404, "NoSuchKey");
    const headers = {
      etag: etagOf(found.body),
      "content-type": found.type,
      ...(service === "gcs" && { "x-goog-generation": String(found.generation) }),
    };
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
    if (range) return send(206, found.body.subarray(Number(range[1]), Number(range[2]) + 1), headers);
    // R2 compresses JSON for clients that accept it, and then sends a weak ETag. If-Match rejects it.
    if (service === "s3" && /json/.test(found.type) && /gzip/.test(req.headers["accept-encoding"]))
      return send(200, gzipSync(found.body), {
        ...headers,
        etag: "W/" + headers.etag,
        "content-encoding": "gzip",
      });
    return send(200, found.body, headers);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(state, {
    endpoint: `http://127.0.0.1:${server.address().port}`,
    close: () => server.close(),
  });
}

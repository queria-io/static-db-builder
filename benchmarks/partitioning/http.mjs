import { once } from "node:events";
import { readFile, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { join, sep } from "node:path";

const route = path => "/" + path.split("/").map(encodeURIComponent).join("/");

// Count HTTP requests and response payload bytes independently of the client.
// The build directory stays immutable for the lifetime of this server.
export async function serve(publicDir, paths) {
  const root = await realpath(publicDir);
  const files = new Map();
  for (const path of paths) {
    const file = await realpath(join(root, path));
    if (!file.startsWith(root + sep)) throw Error("File outside public directory");
    files.set(route(path), file);
  }
  let requests = 0, bytes = 0, connections = 0;
  const server = createServer(async (req, res) => {
    requests++;
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET") return res.writeHead(405, { Allow: "GET" }).end();
    const file = files.get(req.url);
    if (!file) return res.writeHead(404).end();
    try {
      const data = await readFile(file);
      bytes += data.length;
      res.writeHead(200, { "Content-Length": data.length }).end(data);
    } catch {
      res.writeHead(500).end();
    }
  });
  server.on("connection", () => connections++);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  return {
    async read(path) {
      const response = await fetch(origin + route(path), { cache: "no-store" });
      const body = Buffer.from(await response.arrayBuffer());
      if (response.status !== 200) throw Error("HTTP " + response.status + " for " + path);
      if (String(body.length) !== response.headers.get("content-length"))
        throw Error("Unexpected HTTP body length for " + path);
      return body;
    },
    stats: () => ({ requests, bytes, connections }),
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

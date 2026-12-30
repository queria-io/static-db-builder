import http from "node:http";
import http2 from "node:http2";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

// Only outstanding reads have routes. The URL never supplies a filesystem path.
export async function transport(protocol) {
  const h2 = protocol === "h2";
  const paths = new Map();
  let next = 0, free = 0;
  const handle = async (req, res) => {
    const path = paths.get(req.url);
    if (!path) return res.writeHead(404).end();
    try {
      const body = await readFile(path);
      free = Math.max(free, performance.now() + 80) + body.length * 8 / 10000;
      await delay(Math.ceil(free - performance.now()));
      res.writeHead(200, { "content-length": body.length }).end(body);
    } catch {
      res.writeHead(500).end();
    }
  };
  const server = h2 ? http2.createServer({ settings: { maxConcurrentStreams: 32 } }, handle)
    : http.createServer(handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const session = h2 ? http2.connect(origin) : null;
  const agent = h2 ? null : new http.Agent({ keepAlive: true, maxSockets: 6 });
  async function read(file) {
    const path = "/" + ++next;
    paths.set(path, file);
    try {
      return await new Promise((resolve, reject) => {
        function receive(stream, status) {
          const chunks = [];
          stream.on("data", data => chunks.push(data));
          stream.on("error", reject);
          stream.on("end", () => status === 200 ? resolve(Buffer.concat(chunks)) : reject(Error("HTTP " + status)));
        }
        if (h2) {
          const stream = session.request({ ":path": path });
          stream.on("error", reject);
          stream.on("response", headers => receive(stream, headers[":status"]));
          stream.end();
        } else {
          http.get(origin + path, { agent }, res => receive(res, res.statusCode)).on("error", reject);
        }
      });
    } finally {
      paths.delete(path);
    }
  }
  return {
    read,
    close() {
      agent?.destroy();
      session?.close();
      server.close();
    },
  };
}

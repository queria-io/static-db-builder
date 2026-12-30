// Serve only the files named by this process. No arbitrary filesystem routes.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";

export async function loopback() {
  const paths = new Map();
  let id = 0;
  const server = createServer(async (request, response) => {
    const path = paths.get(request.url);
    if (!path) return response.writeHead(404).end();
    try {
      const data = await readFile(path);
      response.writeHead(200, { "content-length": data.length }).end(data);
    } catch {
      response.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  return {
    async read(path) {
      const key = "/" + ++id;
      paths.set(key, path);
      try {
        const response = await fetch(origin + key, { redirect: "error" });
        if (!response.ok) throw Error("HTTP " + response.status);
        return Buffer.from(await response.arrayBuffer());
      } finally {
        paths.delete(key);
      }
    },
    close: () => server.close(),
  };
}

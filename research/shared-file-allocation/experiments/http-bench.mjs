/**
 * Controlled localhost HTTP/1.1 & HTTP/2 experiment harness for Issue #134.
 *
 * Strictly separates HTTP network measurements (real payload bytes, response
 * header byte estimates, HTTP/1.1 6-connection pooling vs HTTP/2 multiplexing,
 * per-request RTT + shared downstream bandwidth shaping) from local filesystem
 * payload measurements.
 */

import { execFileSync } from "node:child_process";
import http from "node:http";
import http2 from "node:http2";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize as pathNormalize } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** Frozen network profiles from `evaluation-plan.md` Section 5. */
export const NETWORK_PROFILES = [
  { id: "N1-broadband", label: "Broadband (15ms / 50Mbps, H2)", rttMs: 15, bwMbps: 50, protocol: "h2", maxConns: 32 },
  { id: "N2-edge-cdn", label: "Edge/CDN (40ms / 20Mbps, H2)", rttMs: 40, bwMbps: 20, protocol: "h2", maxConns: 32 },
  { id: "N3-mobile4g-h1", label: "Mobile 4G (80ms / 10Mbps, H1/6)", rttMs: 80, bwMbps: 10, protocol: "h1", maxConns: 6 },
  { id: "N3-mobile4g-h2", label: "Mobile 4G (80ms / 10Mbps, H2)", rttMs: 80, bwMbps: 10, protocol: "h2", maxConns: 32 },
  { id: "N4-3g-h1", label: "Constrained 3G (200ms / 2Mbps, H1/6)", rttMs: 200, bwMbps: 2, protocol: "h1", maxConns: 6 },
];

async function generateLocalhostCert() {
  const dir = await mkdtemp(join(tmpdir(), "sdb134-h2-cert-"));
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
    ],
    { stdio: "ignore" },
  );
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  await rm(dir, { recursive: true, force: true });
  return { key, cert };
}

export async function startShapedServer(rootDir, profile) {
  const bytesPerMs = (profile.bwMbps * 1_000_000) / 8 / 1000;
  let nextLinkFreeAt = performance.now();

  async function loadAndShape(urlPath) {
    const clean = pathNormalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, "").replace(/^\/+/, "");
    const fullPath = join(rootDir, clean);
    let body;
    try {
      body = await readFile(fullPath);
    } catch {
      return { status: 404, body: Buffer.alloc(0) };
    }
    const txMs = body.length / bytesPerMs;
    const now = performance.now();
    const startTx = Math.max(now + profile.rttMs, nextLinkFreeAt);
    nextLinkFreeAt = startTx + txMs;
    const waitMs = Math.max(0, nextLinkFreeAt - now);
    if (waitMs > 0) await delay(waitMs);
    return { status: 200, body };
  }

  if (profile.protocol === "h1") {
    const server = http.createServer(async (req, res) => {
      const { status, body } = await loadAndShape(req.url || "/");
      res.writeHead(status, {
        "content-type": "application/octet-stream",
        "content-length": String(body.length),
        "cache-control": "no-store",
      });
      res.end(body);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    return {
      protocol: "h1",
      baseUrl: `http://127.0.0.1:${port}`,
      close: () => new Promise((resolve) => server.close(resolve)),
    };
  }

  const { key, cert } = await generateLocalhostCert();
  const server = http2.createSecureServer({ key, cert, settings: { maxConcurrentStreams: profile.maxConns } });
  server.on("stream", async (stream, headers) => {
    const reqPath = String(headers[":path"] || "/");
    const { status, body } = await loadAndShape(reqPath);
    if (stream.closed || stream.destroyed) return;
    stream.respond({
      ":status": status,
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
      "cache-control": "no-store",
    });
    stream.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    protocol: "h2",
    baseUrl: `https://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/**
 * Creates a client transport (`fetchFile(path) -> Promise<ArrayBuffer>`).
 * Records exact payload bytes and response header bytes (uncompressed rawHeaders
 * for HTTP/1.1; uncompressed-length estimate + 9-byte HEADERS prefix for HTTP/2,
 * NOT post-HPACK compressed wire bytes).
 */
export function createHttpTransport(serverInfo, profile) {
  const stats = { requests: 0, payloadBytes: 0, headerBytesEst: 0 };
  let agent = null;
  let h2Session = null;
  if (profile.protocol === "h1") {
    agent = new http.Agent({ keepAlive: true, maxSockets: profile.maxConns });
  } else {
    h2Session = http2.connect(serverInfo.baseUrl, { rejectUnauthorized: false });
  }

  async function fetchFile(relPath) {
    const urlPath = relPath.startsWith("/") ? relPath : "/" + relPath;
    let body;
    let headerLen = 0;
    if (profile.protocol === "h1") {
      ({ body, headerLen } = await new Promise((resolve, reject) => {
        const req = http.get(`${serverInfo.baseUrl}${urlPath}`, { agent }, (res) => {
          const rawHeaders = res.rawHeaders ?? [];
          let hBytes = 17;
          for (let i = 0; i < rawHeaders.length; i += 2) {
            hBytes += rawHeaders[i].length + rawHeaders[i + 1].length + 4;
          }
          hBytes += 2;
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${urlPath}`));
            resolve({ body: Buffer.concat(chunks), headerLen: hBytes });
          });
        });
        req.on("error", reject);
      }));
    } else {
      ({ body, headerLen } = await new Promise((resolve, reject) => {
        const req = h2Session.request({ ":path": urlPath });
        let status = 200;
        // Uncompressed response header estimate + 9-byte HEADERS prefix (not post-HPACK wire size).
        let hBytes = 9;
        const chunks = [];
        req.on("response", (headers) => {
          status = Number(headers[":status"] ?? 200);
          for (const [k, v] of Object.entries(headers)) hBytes += k.length + String(v).length + 2;
        });
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          if (status !== 200) return reject(new Error(`HTTP/2 ${status} for ${urlPath}`));
          resolve({ body: Buffer.concat(chunks), headerLen: hBytes });
        });
        req.on("error", reject);
        req.end();
      }));
    }
    stats.requests++;
    stats.payloadBytes += body.length;
    stats.headerBytesEst += headerLen;
    return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  }

  async function close() {
    if (agent) agent.destroy();
    if (h2Session && !h2Session.destroyed) {
      await new Promise((resolve) => h2Session.close(resolve));
    }
  }

  return { fetchFile, stats, close };
}

export function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 10) / 10;
}

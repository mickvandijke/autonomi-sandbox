// The sandbox on this machine, for testing: it serves the bootstrap page and
// the sites' service worker on every subdomain of localhost, as
// autonomi-sandbox.com does on its own. Then set the Autonomi extension's
// site domain to `localhost:<port>`.
//
// Usage: node serve.mjs [directory]   (env: PORT, default 8791)
// `directory` holds index.html and sw.js; without it, this repository's
// public/ is served. Name the extension's dist-site-domain/ to test a worker
// built there.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_PORT = 8791;
const DEFAULT_DIRECTORY = join(dirname(fileURLToPath(import.meta.url)), "public");
const WORKER_PATH = "/sw.js";
/** Chrome resolves `*.localhost` to either loopback address. */
const LOOPBACK_ADDRESSES = ["127.0.0.1", "::1"];
/** How much of a site's subdomain label a log line shows. */
const LABEL_PREVIEW_LENGTH = 8;

/**
 * Serve the sandbox on `port` from the two files in `directory`. `log` gets
 * one line per request, which is everything a site domain learns. Resolves to
 * a function that stops it.
 */
export async function serveSandbox(port = DEFAULT_PORT, log = console.log, directory = DEFAULT_DIRECTORY) {
  const handle = async (request, response) => {
    const isWorker = request.url === WORKER_PATH;
    const host = (request.headers.host ?? "").split(":")[0];
    const label = host.split(".")[0];
    log(`${new Date().toLocaleTimeString()}  ${label.slice(0, LABEL_PREVIEW_LENGTH)}…  ${request.url}  (${isWorker ? "worker script" : "bootstrap page"})`);
    try {
      // Read on each request, so a rebuilt worker is served without a restart.
      const body = await readFile(join(directory, isWorker ? "sw.js" : "index.html"));
      response.writeHead(200, {
        "Content-Type": isWorker ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(body);
    } catch {
      response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      response.end(`${directory} has no ${isWorker ? "sw.js" : "index.html"}.`);
    }
  };
  const servers = await Promise.all(
    LOOPBACK_ADDRESSES.map(
      (address, index) =>
        new Promise((resolve, reject) => {
          const server = createServer(handle);
          // A machine without IPv6 still serves the IPv4 address.
          server.once("error", (error) => (index === 0 ? reject(error) : resolve(undefined)));
          server.listen(port, address, () => resolve(server));
        }),
    ),
  );
  return () => Promise.all(servers.filter(Boolean).map((server) => new Promise((done) => server.close(done))));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  const directory = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_DIRECTORY;
  await serveSandbox(port, console.log, directory);
  console.log(`Sandbox on localhost:${port}, serving ${directory}.`);
  console.log(`In the Autonomi extension's settings, set the site domain to "localhost:${port}".`);
  console.log("Each request it receives is listed below.\n");
}

"use strict";
(() => {
  // src/shared/constants.ts
  var MAX_LINK_LENGTH = 64 * 1024;
  var ADDRESS_HEX_LENGTH = 64;
  var MEBIBYTE = 1024 * 1024;
  var KIBIBYTE = 1024;
  var MAX_READ_BYTES = 4 * MEBIBYTE;
  var STREAM_BLOCK_BYTES = MEBIBYTE;
  var SNIFF_BYTES = 4 * KIBIBYTE;
  var BLOCK_TIMEOUT_MS = 24e4;
  var SITE_QUESTION_TIMEOUT_MS = BLOCK_TIMEOUT_MS + 5e3;
  var CLIENT_IDLE_MS = 10 * 6e4;
  var MAX_SITE_MANIFEST_BYTES = 16 * MEBIBYTE;
  var MAX_REWRITTEN_PAGE_BYTES = 4 * MEBIBYTE;
  var LARGE_FILE_BYTES = 8 * MEBIBYTE;

  // src/shared/range.ts
  var RANGE_PATTERN = /^bytes=(\d*)-(\d*)$/u;
  function parseRange(header, size) {
    if (size <= 0) return header ? void 0 : { start: 0, end: -1, partial: false };
    if (!header) return { start: 0, end: size - 1, partial: false };
    const match = RANGE_PATTERN.exec(header.trim());
    if (!match || !match[1] && !match[2]) return void 0;
    if (!match[1]) {
      const suffixLength = Number(match[2]);
      if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return void 0;
      return { start: Math.max(0, size - suffixLength), end: size - 1, partial: true };
    }
    const start = Number(match[1]);
    const requestedEnd = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd)) return void 0;
    if (start >= size || requestedEnd < start) return void 0;
    return { start, end: Math.min(requestedEnd, size - 1), partial: true };
  }

  // src/shared/site-domain.ts
  var BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
  var BASE32_BITS = 5;
  var BYTE_BITS = 8;
  var HEX_PER_BYTE = 2;
  var ADDRESS_BYTES = ADDRESS_HEX_LENGTH / HEX_PER_BYTE;
  var SITE_LABEL_LENGTH = Math.ceil(ADDRESS_BYTES * BYTE_BITS / BASE32_BITS);
  var ADDRESS_PATTERN = new RegExp(`^[0-9a-f]{${ADDRESS_HEX_LENGTH}}$`, "iu");
  var LABEL_PATTERN = new RegExp(`^[${BASE32_ALPHABET}]{${SITE_LABEL_LENGTH}}$`, "u");
  var SITE_READ_BYTES = STREAM_BLOCK_BYTES;
  var SITE_RELAY_VERSION = 1;
  var SITE_PORT_MESSAGE = "ant-site-port";
  var SITE_PORT_NEEDED_MESSAGE = "ant-site-port-needed";
  var SITE_PORT_READY_MESSAGE = "ant-site-port-ready";
  var SITE_BOOTSTRAP_ATTRIBUTE = "data-ant-site-bootstrap";

  // src/site-worker/main.ts
  var PORT_WAIT_MS = 2e3;
  var ATTEMPTS = 3;
  var PAGE_CHECK_MS = 500;
  var SITE_POLICY = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline' blob:; worker-src 'self' blob:; frame-src 'self' blob: data:; form-action 'self'; base-uri 'self'; frame-ancestors 'self'";
  var SITE_REFERRER_POLICY = "same-origin";
  var ports = /* @__PURE__ */ new Map();
  var pending = /* @__PURE__ */ new Map();
  var waiting;
  var nextId = 0;
  var NotConnected = class extends Error {
  };
  var Disconnected = class extends Error {
  };
  self.addEventListener("install", () => void self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
  self.addEventListener("message", (event) => {
    const page = event.source;
    const port = event.ports[0];
    if (event.data?.type !== SITE_PORT_MESSAGE || !port || !(page instanceof Client)) return;
    ports.set(page.id, port);
    port.onmessage = (message) => {
      const done = pending.get(message.data.id);
      if (done) {
        pending.delete(message.data.id);
        done(message.data);
      }
    };
    waiting?.handOver({ page: page.id, port });
    page.postMessage({ type: SITE_PORT_READY_MESSAGE });
  });
  self.addEventListener("fetch", (event) => {
    if (new URL(event.request.url).origin !== self.location.origin) return;
    event.respondWith(
      respond(event.request).catch((error) => {
        if (error instanceof NotConnected) {
          return event.request.mode === "navigate" ? connectingPage() : text(503, "The Autonomi extension is not connected");
        }
        return text(502, `Could not load this page from the Autonomi Network

${error instanceof Error ? error.message : String(error)}`);
      })
    );
  });
  async function respond(request) {
    if (request.method !== "GET" && request.method !== "HEAD") return text(405, "Method not allowed");
    const path = decodePath(new URL(request.url).pathname);
    if (path === void 0) return text(400, "Not a path of this site");
    const opened = await ask({
      type: "open",
      version: SITE_RELAY_VERSION,
      path,
      playback: request.method !== "HEAD"
    }, request.mode !== "navigate");
    switch (opened.kind) {
      case "missing":
        return text(404, "This site has no such page");
      case "redirect":
        return Response.redirect(new URL(`/${opened.path.split("/").map(encodeURIComponent).join("/")}`, self.location.origin), 302);
      case "leave":
        return request.mode === "navigate" ? Response.redirect(opened.url, 302) : text(403, "This site is shown by the Autonomi extension");
      case "file":
        return fileResponse(request, opened);
    }
  }
  async function fileResponse(request, file) {
    const range = parseRange(request.headers.get("range"), file.size);
    if (!range) {
      return new Response(null, { status: 416, headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes */${file.size}`, "Cache-Control": "no-store" } });
    }
    const length = range.end - range.start + 1;
    const headers = new Headers({
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "Content-Length": String(length),
      "Content-Security-Policy": SITE_POLICY,
      "Content-Type": file.contentType,
      "Referrer-Policy": SITE_REFERRER_POLICY,
      "X-Content-Type-Options": "nosniff"
    });
    if (range.partial) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${file.size}`);
    const status = range.partial ? 206 : 200;
    if (request.method === "HEAD" || length === 0) return new Response(null, { status, headers });
    const first = await readBlock(file, range.start, range.end);
    return new Response(rangeStream(file, first, range.start + first.byteLength, range.end), { status, headers });
  }
  async function readBlock(file, offset, end) {
    const length = Math.min(SITE_READ_BYTES, end - offset + 1);
    const bytes = await ask({
      type: "read",
      entry: file.entry,
      start: offset,
      length,
      timeoutMs: SITE_QUESTION_TIMEOUT_MS,
      ...file.siteNetwork !== void 0 ? { siteNetwork: file.siteNetwork } : {}
    });
    if (bytes.byteLength !== length) throw new Error(`Read ${bytes.byteLength} bytes at ${offset}, expected ${length}`);
    return bytes;
  }
  function rangeStream(file, first, next, end) {
    let offset = next;
    let cancelled = false;
    return new ReadableStream(
      {
        start(controller) {
          controller.enqueue(first);
          if (offset > end) controller.close();
        },
        async pull(controller) {
          const bytes = await readBlock(file, offset, end);
          if (cancelled) return;
          controller.enqueue(bytes);
          offset += bytes.byteLength;
          if (offset > end) controller.close();
        },
        cancel() {
          cancelled = true;
        }
      },
      // One block at a time; the browser's own buffering decides how far ahead to read.
      { highWaterMark: 1 }
    );
  }
  async function ask(question, waitForPage = true, attempts = ATTEMPTS) {
    const found = await getPort(waitForPage);
    if (!found) throw new NotConnected();
    try {
      return await send(found.page, found.port, question);
    } catch (error) {
      if (!(error instanceof Disconnected)) throw error;
      if (ports.get(found.page) === found.port) ports.delete(found.page);
      if (attempts <= 1) throw new NotConnected();
      return ask(question, waitForPage, attempts - 1);
    }
  }
  function send(page, port, question) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        if (pending.delete(id)) fail(new Error("The Autonomi extension did not answer"));
      }, SITE_QUESTION_TIMEOUT_MS);
      const pageCheck = setInterval(() => {
        void self.clients.get(page).then((open) => {
          if (!open && pending.delete(id)) fail(new Disconnected("The page carrying the request closed"));
        });
      }, PAGE_CHECK_MS);
      const finish = () => {
        clearTimeout(timer);
        clearInterval(pageCheck);
      };
      const fail = (error) => {
        finish();
        reject(error);
      };
      pending.set(id, (answer) => {
        finish();
        if (answer.ok) resolve(answer.value);
        else reject(answer.disconnected ? new Disconnected(answer.message) : new Error(answer.message));
      });
      try {
        port.postMessage({ ...question, id });
      } catch {
        pending.delete(id);
        fail(new Disconnected("The page carrying the request disconnected"));
      }
    });
  }
  async function getPort(waitForPage) {
    const previous = new Map(ports);
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = new Set(pages.map((page) => page.id));
    for (const [page, port] of previous) {
      if (!open.has(page) && ports.get(page) === port) ports.delete(page);
    }
    for (const [page, port] of ports) return { page, port };
    if (pages.length === 0 && !waitForPage) return void 0;
    const request = waiting ??= waitForPort();
    for (const page of pages) {
      if (request.asked.has(page.id)) continue;
      request.asked.add(page.id);
      page.postMessage({ type: SITE_PORT_NEEDED_MESSAGE });
    }
    return request.result;
  }
  function waitForPort() {
    let handOver;
    const result = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(void 0), PORT_WAIT_MS);
      handOver = (connection) => {
        clearTimeout(timer);
        resolve(connection);
      };
    }).finally(() => {
      waiting = void 0;
    });
    return { result, handOver, asked: /* @__PURE__ */ new Set() };
  }
  function decodePath(pathname) {
    try {
      return decodeURIComponent(pathname.slice(1));
    } catch {
      return void 0;
    }
  }
  function connectingPage() {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Connecting</title></head><body ${SITE_BOOTSTRAP_ATTRIBUTE} style="margin:0;min-height:100vh;display:grid;place-items:center;font:16px system-ui"><p>Connecting to the Autonomi extension\u2026</p></body></html>`;
    return new Response(html, { headers: { "Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8" } });
  }
  function text(status, body) {
    return new Response(body, { status, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
  }
})();

#!/usr/bin/env node
// Static server for the built site (web/dist): the headers the page needs to
// be cross-origin isolated (SharedArrayBuffer, so the VM gets several CPUs),
// HTTP range requests (the guest image is read lazily, block by block) and the
// MIME types for .wasm and .mjs.
//   node scripts/web/serve.mjs [dir] [port]
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve(process.argv[2] ?? new URL("../../web/dist", import.meta.url).pathname);
const port = Number(process.argv[3] ?? process.env.PORT ?? 8080);
const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png",
  ".ico": "image/x-icon", ".woff2": "font/woff2", ".ttf": "font/ttf", ".txt": "text/plain",
};

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  let file = normalize(join(root, decodeURIComponent(url.pathname)));
  if (!file.startsWith(root)) return void res.writeHead(403).end();
  let st;
  try {
    st = statSync(file);
    if (st.isDirectory()) st = statSync((file = join(file, "index.html")));
  } catch {
    return void res.writeHead(404).end("not found");
  }
  const headers = {
    "Content-Type": types[extname(file)] ?? "application/octet-stream",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Accept-Ranges": "bytes",
    "Cache-Control": file.endsWith(".html") || file.endsWith("project.json") ? "no-cache" : "public, max-age=3600",
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range) {
    const start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) return void res.writeHead(416, { "Content-Range": `bytes */${st.size}` }).end();
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
    if (req.method === "HEAD") return void res.end();
    return void createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, "Content-Length": st.size });
  if (req.method === "HEAD") return void res.end();
  createReadStream(file).pipe(res);
}).listen(port, () => console.log(`rosweb: http://localhost:${port}/ (serving ${root})`));

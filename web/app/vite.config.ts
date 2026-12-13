import { defineConfig, type Plugin } from "vite";
import { createReadStream, statSync } from "node:fs";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

// Cross-origin isolation (SharedArrayBuffer) lets unkernel run several CPUs,
// each in a Web Worker. Every host of the built site must send these too.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

// The guest image (web/build/images, several hundred MB) is served from where
// build-image.sh writes it rather than from public/, so builds don't copy it.
// The VM reads it lazily with HTTP range requests.
const imagesDir = fileURLToPath(new URL("../build/images", import.meta.url));
function guestImages(): Plugin {
  const handler = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, next: () => void) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    if (!path.startsWith("/images/")) return next();
    const file = normalize(join(imagesDir, path.slice("/images/".length)));
    if (!file.startsWith(imagesDir)) return next();
    let size: number;
    try { size = statSync(file).size; } catch { return next(); }
    for (const [k, v] of Object.entries(isolation)) res.setHeader(k, v);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", "application/octet-stream");
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (m) {
      const start = m[1] ? Number(m[1]) : size - Number(m[2]);
      const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      res.statusCode = 206;
      res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
      res.setHeader("Content-Length", end - start + 1);
      if (req.method === "HEAD") return res.end();
      return void createReadStream(file, { start, end }).pipe(res);
    }
    res.setHeader("Content-Length", size);
    if (req.method === "HEAD") return res.end();
    createReadStream(file).pipe(res);
  };
  return {
    name: "rosweb-guest-images",
    configureServer: (s) => void s.middlewares.use(handler),
    configurePreviewServer: (s) => void s.middlewares.use(handler),
  };
}

export default defineConfig({
  base: "./",
  plugins: [guestImages()],
  server: { headers: isolation, host: true },
  preview: { headers: isolation, host: true },
  optimizeDeps: { exclude: ["unkernel"] },
  worker: { format: "es" },
  build: { target: "es2022", assetsInlineLimit: 0 },
});

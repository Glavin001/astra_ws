#!/usr/bin/env node
// Boot the rosweb guest image headless (Node, the same unkernel the page
// uses) and run a shell command in it: for benchmarks, CI checks and
// debugging the image without a browser.
//
//   node scripts/web/vm-run.mjs [--cpus N] [--mem MiB] [--image FILE]
//        [--timeout SEC] [--forward PORT ...] [--mount HOSTDIR:GUESTDIR ...]
//        [--user NAME] [--bg "CMD"]... "COMMAND"
//
// COMMAND runs in a login shell (the ROS environment is sourced). Each --bg
// command starts first, in its own login shell, its output prefixed with
// [bgN]. --forward exposes a guest TCP port on the host's 127.0.0.1 (the
// same path the page's GuestWebSocket uses: vm.connect). The exit status is
// COMMAND's.
import { createServer } from "node:net";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const { createKernel, nodeFs } = await import(`${root}web/app/node_modules/unkernel/dist/node.mjs`);

const args = process.argv.slice(2);
const opt = { cpus: 4, mem: 4096, image: `${root}web/build/images/rosweb.erofs`, timeout: 0, forward: [], bg: [], mounts: {} };
let command;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--cpus") opt.cpus = Number(args[++i]);
  else if (a === "--mem") opt.mem = Number(args[++i]);
  else if (a === "--image") opt.image = args[++i];
  else if (a === "--timeout") opt.timeout = Number(args[++i]);
  else if (a === "--forward") opt.forward.push(Number(args[++i]));
  else if (a === "--bg") opt.bg.push(args[++i]);
  else if (a === "--user") opt.user = args[++i];
  else if (a === "--mount") { const [h, g] = args[++i].split(":"); opt.mounts[g] = nodeFs(h); }
  else command = a;
}
if (!command) {
  console.error("usage: vm-run.mjs [--cpus N] [--mem MiB] [--image FILE] [--timeout SEC] [--forward PORT] [--bg CMD] COMMAND");
  process.exit(2);
}

const t0 = performance.now();
const elapsed = () => ((performance.now() - t0) / 1000).toFixed(1);
const vm = await createKernel({
  distro: opt.image,
  cpus: opt.cpus,
  memoryMiB: opt.mem,
  worker: opt.cpus > 1,
  mounts: Object.keys(opt.mounts).length ? opt.mounts : undefined,
  log: (m) => process.stderr.write(`[vm] ${m}\n`),
});
process.stderr.write(`[vm-run] kernel up in ${elapsed()} s, ${opt.cpus} CPU(s), ${opt.mem} MiB\n`);

for (const port of opt.forward) {
  createServer(async (sock) => {
    try {
      const g = await vm.connect(port);
      Readable.toWeb(sock).pipeTo(g.writable).catch(() => sock.destroy());
      g.readable.pipeTo(Writable.toWeb(sock)).catch(() => sock.destroy());
    } catch (e) {
      process.stderr.write(`[vm-run] connect ${port}: ${e.message}\n`);
      sock.destroy();
    }
  }).listen(port, "127.0.0.1", () => process.stderr.write(`[vm-run] guest :${port} -> 127.0.0.1:${port}\n`));
}

async function run(cmd, prefix) {
  const p = await vm.spawn("bash", ["-lc", cmd], { cols: 200, rows: 50, ...(opt.user ? { user: opt.user } : {}) });
  const dec = new TextDecoder();
  let partial = "";
  await p.output.pipeTo(new WritableStream({
    write(b) {
      if (!prefix) return void process.stdout.write(b);
      partial += dec.decode(b, { stream: true });
      const lines = partial.split(/\r?\n/);
      partial = lines.pop();
      for (const l of lines) process.stdout.write(`${prefix} ${l}\n`);
    },
  })).catch(() => {});
  return p.ended;
}

opt.bg.forEach((c, i) => void run(c, `[bg${i}]`).catch(() => {}));
let timer;
if (opt.timeout) timer = setTimeout(() => { process.stderr.write(`[vm-run] timeout after ${opt.timeout} s\n`); process.exit(124); }, opt.timeout * 1000);
const end = await run(command, "");
clearTimeout(timer);
process.stderr.write(`[vm-run] done at ${elapsed()} s: ${JSON.stringify(end)}\n`);
const code = end?.type === "exit" ? end.code : 128 + (end?.signal ?? 1);
try { await vm.stop(); } catch {}
process.exit(code);

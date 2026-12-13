// rosweb: a ROS 2 workspace running in this browser tab. The workspace's own
// binaries (built for aarch64, unchanged) run in unkernel, a Linux kernel
// compiled to WebAssembly; this page gives it a terminal, launch presets and
// a standard ROS visualizer (Lichtblick, through foxglove_bridge in the guest).
import "@xterm/xterm/css/xterm.css";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { createKernel, webCpuBlocker, checkSupport, type KernelHandle } from "unkernel/web";
import type { ByteDuplex } from "./guest-ws.ts";

interface Preset {
  id: string;
  label: string;
  description?: string;
  command: string;
  autostart?: boolean;
}

interface Project {
  name: string;
  image: string;
  memoryMiB?: number;
  cpus?: number;
  foxglovePort?: number;
  layout?: string;
  presets: Preset[];
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const statusEl = $("#status");
const params = new URLSearchParams(location.search);

function setStatus(text: string, kind: "info" | "ok" | "error" = "info"): void {
  statusEl.textContent = text;
  statusEl.dataset.kind = kind;
}

function log(line: string): void {
  const el = $("#log");
  el.textContent += line + "\n";
  el.scrollTop = el.scrollHeight;
}

async function main(): Promise<void> {
  const project: Project = await (await fetch(params.get("project") ?? "./project.json")).json();
  if (params.get("autostart") === "0") for (const p of project.presets) p.autostart = false;
  document.title = `${project.name} · rosweb`;
  $("#title").textContent = project.name;

  const support = await checkSupport();
  if (!support.ok) {
    setStatus("This browser can't run the VM: " + support.problems.join("; "), "error");
    return;
  }
  const blocker = webCpuBlocker({ worker: true });
  const cpus = Number(params.get("cpus") ?? (blocker ? 1 : Math.min(project.cpus ?? 4, navigator.hardwareConcurrency || 4)));
  if (blocker) log(`Multi-CPU unavailable (${blocker}); booting 1 CPU.`);

  setStatus("Downloading and booting Linux…");
  const t0 = performance.now();
  const vm: KernelHandle = await createKernel({
    worker: true,
    cpus,
    memoryMiB: Number(params.get("mem") ?? project.memoryMiB ?? 3072),
    distro: new URL(params.get("image") ?? project.image, location.href).href,
    gl: params.get("gl") !== "0",
    log: (m: string) => log(m),
    onProgress: (p) => setStatus(`Booting… ${p.stage}${"loaded" in p && "total" in p ? ` ${Math.round((100 * Number(p.loaded)) / Number(p.total || 1))}%` : ""}`),
  });
  log(`Kernel up in ${((performance.now() - t0) / 1000).toFixed(1)} s on ${cpus} CPU(s).`);

  // The bridge the Lichtblick iframe (and anything else in the page) uses to
  // reach servers inside the guest: TCP to the guest's 127.0.0.1:port.
  window.__rosweb = {
    connect: async (port: number): Promise<ByteDuplex> => {
      const sock = await vm.connect(port);
      return sock as unknown as ByteDuplex;
    },
    vm,
  } as never;

  // Terminal: a login shell on its own pty (sources the ROS environment).
  const term = new Terminal({ fontSize: 13, convertEol: false, cursorBlink: true, scrollback: 5000,
    theme: { background: "#111318" } });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open($("#terminal"));
  fit.fit();
  const shell = await vm.spawn("bash", ["-l"], { cols: term.cols, rows: term.rows });
  term.onData((d) => void shell.write(d));
  void shell.output.pipeTo(new WritableStream({ write: (b) => term.write(b) }));
  new ResizeObserver(() => { fit.fit(); shell.resize(term.cols, term.rows); }).observe($("#terminal"));
  setStatus(`Running · ${cpus} CPU(s)`, "ok");

  // Presets: each runs in its own login shell; output goes to the log pane.
  const running = new Map<string, { kill: () => void }>();
  const bar = $("#presets");
  for (const p of project.presets) {
    const btn = document.createElement("button");
    btn.textContent = p.label;
    btn.title = p.description ?? p.command;
    btn.onclick = () => (running.has(p.id) ? stop(p, btn) : start(p, btn));
    bar.append(btn);
    if (p.autostart) void start(p, btn);
  }

  async function start(p: Preset, btn: HTMLButtonElement): Promise<void> {
    btn.classList.add("active");
    log(`$ ${p.command}`);
    const proc = await vm.spawn("bash", ["-lc", p.command], { cols: 200, rows: 50 });
    running.set(p.id, { kill: () => proc.kill("INT") });
    const decoder = new TextDecoder();
    let partial = "";
    void proc.output.pipeTo(new WritableStream({
      write: (b) => {
        partial += decoder.decode(b, { stream: true });
        const lines = partial.split(/\r?\n/);
        partial = lines.pop() ?? "";
        for (const l of lines) log(`[${p.id}] ${l.replace(/\x1b\[[0-9;]*m/g, "")}`);
      },
    })).catch(() => {});
    void proc.ended.then((e: unknown) => {
      log(`[${p.id}] exited ${JSON.stringify(e)}`);
      running.delete(p.id);
      btn.classList.remove("active");
    });
  }

  function stop(p: Preset, btn: HTMLButtonElement): void {
    running.get(p.id)?.kill();
    btn.classList.remove("active");
  }

  // The visualizer, connected to foxglove_bridge in the guest.
  const port = project.foxglovePort ?? 8765;
  const viewer = $("#viewer") as HTMLIFrameElement;
  $("#connect-viewer").onclick = () => {
    viewer.src = `./lichtblick/index.html?ds=foxglove-websocket&ds.url=${encodeURIComponent(`ws://guest:${port}`)}`;
  };
  if (params.get("viewer") !== "0") setTimeout(() => $("#connect-viewer").click(), 1000);
}

main().catch((err) => {
  console.error(err);
  setStatus("Failed: " + (err instanceof Error ? err.message : String(err)), "error");
});

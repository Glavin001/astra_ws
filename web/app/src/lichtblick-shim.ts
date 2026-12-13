// Loaded into the embedded Lichtblick page (same origin, an iframe of the
// rosweb page) before Lichtblick's own code. WebSocket URLs on the host
// "guest" (ws://guest:8765) are servers inside the unkernel VM, which the
// browser cannot reach by itself: those get a GuestWebSocket whose bytes go
// through the parent page's vm.connect(). Every other URL gets the browser's
// WebSocket, so Lichtblick can still connect to real robots.
//
// Lichtblick (like Foxglove Studio) opens its foxglove-websocket connection
// inside a dedicated Web Worker, which has no window.parent to reach the VM
// through. So Worker is wrapped too: a worker whose first message asks it to
// open a guest URL ({type: "open", data: {wsUrl, protocols}}, the protocol of
// that socket worker) is served on this thread instead, by a GuestWebSocket,
// speaking the same messages back. Every other worker is the real one, its
// messages passed through untouched.
import { GuestWebSocket, type GuestConnect } from "./guest-ws.ts";

const NativeWebSocket = window.WebSocket;
const NativeWorker = window.Worker;
const GUEST = /^wss?:\/\/guest(:\d+)?(\/|$)/i;

function connector(): GuestConnect {
  let h: Window["__rosweb"];
  try {
    h = window.parent?.__rosweb;
  } catch {
    h = undefined;
  }
  if (!h) throw new DOMException("rosweb: the guest VM is not available in this window", "SyntaxError");
  return h.connect;
}

const PatchedWebSocket = function (url: string | URL, protocols?: string | string[]) {
  const href = String(url);
  if (GUEST.test(href)) return new GuestWebSocket(href, protocols, connector()) as unknown as WebSocket;
  return new NativeWebSocket(url, protocols);
} as unknown as typeof WebSocket;
Object.assign(PatchedWebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
PatchedWebSocket.prototype = NativeWebSocket.prototype;
window.WebSocket = PatchedWebSocket;

type Handler = ((ev: Event) => unknown) | null;

/** A Worker that is the real one unless its first message opens a guest WebSocket. */
class RosWebWorker extends EventTarget {
  onmessage: Handler = null;
  onmessageerror: Handler = null;
  onerror: Handler = null;
  #real: Worker | null;
  #ws: GuestWebSocket | null = null;
  #decided = false;

  constructor(url: string | URL, options?: WorkerOptions) {
    super();
    this.#real = new NativeWorker(url, options);
    for (const type of ["message", "messageerror", "error"] as const) {
      this.#real.addEventListener(type, (ev) => {
        const copy = type === "error"
          ? new ErrorEvent("error", { message: (ev as ErrorEvent).message, filename: (ev as ErrorEvent).filename, lineno: (ev as ErrorEvent).lineno, colno: (ev as ErrorEvent).colno, error: (ev as ErrorEvent).error, cancelable: true })
          : new MessageEvent(type, { data: (ev as MessageEvent).data, ports: [...(ev as MessageEvent).ports] });
        this.#emit(copy);
        if (copy.defaultPrevented) ev.preventDefault();
      });
    }
  }

  #emit(ev: Event): void {
    const h = (this as unknown as Record<string, Handler>)["on" + ev.type];
    if (typeof h === "function") h.call(this, ev);
    this.dispatchEvent(ev);
  }

  /** Deliver like a worker would: asynchronously, as a MessageEvent. */
  #reply(data: unknown): void {
    queueMicrotask(() => this.#emit(new MessageEvent("message", { data })));
  }

  postMessage(message: unknown, transfer?: Transferable[] | StructuredSerializeOptions): void {
    if (!this.#decided) {
      this.#decided = true;
      const m = message as { type?: string; data?: { wsUrl?: unknown; protocols?: string | string[] } } | null;
      if (m && m.type === "open" && typeof m.data?.wsUrl === "string" && GUEST.test(m.data.wsUrl)) {
        this.#real?.terminate();
        this.#real = null;
        this.#openGuest(m.data.wsUrl, m.data.protocols);
        return;
      }
    }
    if (this.#real) {
      this.#real.postMessage(message, transfer as Transferable[]);
      return;
    }
    const m = message as { type?: string; data?: unknown };
    if (m?.type === "data") this.#ws?.send(m.data as string | ArrayBuffer | ArrayBufferView);
    else if (m?.type === "close") this.#ws?.close();
  }

  #openGuest(url: string, protocols?: string | string[]): void {
    let ws: GuestWebSocket;
    try {
      ws = new GuestWebSocket(url, protocols, connector());
    } catch (error) {
      this.#reply({ type: "error", error: { message: String(error) } });
      return;
    }
    this.#ws = ws;
    ws.binaryType = "arraybuffer";
    ws.onopen = () => this.#reply({ type: "open", protocol: ws.protocol });
    ws.onmessage = (e: MessageEvent) => this.#reply({ type: "message", data: e.data });
    ws.onerror = () => this.#reply({ type: "error", error: { message: `rosweb: connection to ${url} failed` } });
    ws.onclose = (e: CloseEvent) => this.#reply({ type: "close", data: { code: e.code, reason: e.reason, wasClean: e.wasClean } });
  }

  terminate(): void {
    this.#real?.terminate();
    if (this.#ws && this.#ws.readyState < 2) this.#ws.close();
  }
}

window.Worker = RosWebWorker as unknown as typeof Worker;

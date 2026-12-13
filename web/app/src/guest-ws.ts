// A WebSocket client (RFC 6455) over a byte stream to a server inside the
// unkernel guest (vm.connect(port): TCP to the guest's 127.0.0.1). Browsers
// cannot open sockets to the guest, so anything in the page that speaks
// WebSocket to a guest server (foxglove_bridge, rosbridge, gzweb, ...) goes
// through this. It implements the subset of the browser WebSocket interface
// those clients use: binaryType, protocol, readyState, send, close,
// onopen/onmessage/onclose/onerror and addEventListener.

export interface ByteDuplex {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): void;
}

export type GuestConnect = (port: number) => Promise<ByteDuplex>;

const enc = new TextEncoder();
const dec = new TextDecoder();

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Parses ws://host:port/path; host is ignored (always the guest's loopback). */
export function parseGuestUrl(url: string): { port: number; path: string; host: string } {
  const u = new URL(url);
  const port = Number(u.port || (u.protocol === "wss:" ? 443 : 80));
  return { port, path: (u.pathname || "/") + u.search, host: u.host };
}

export class GuestWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readonly url: string;
  binaryType: "blob" | "arraybuffer" = "blob";
  protocol = "";
  extensions = "";
  readyState = 0;
  bufferedAmount = 0;

  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  #writer?: WritableStreamDefaultWriter<Uint8Array>;
  #conn?: ByteDuplex;
  #fragments: Uint8Array[] = [];
  #fragOpcode = 0;
  #closeSent = false;

  constructor(url: string, protocols: string | string[] | undefined, connect: GuestConnect) {
    super();
    this.url = url;
    const list = protocols === undefined ? [] : Array.isArray(protocols) ? protocols : [protocols];
    this.#start(list, connect).catch((err) => this.#fail(err));
  }

  #emit(type: string, ev: Event): void {
    const handler = (this as unknown as Record<string, unknown>)["on" + type];
    if (typeof handler === "function") (handler as (e: Event) => void).call(this, ev);
    this.dispatchEvent(ev);
  }

  #fail(err: unknown): void {
    if (this.readyState === 3) return;
    console.warn("[guest-ws]", this.url, err);
    this.#emit("error", new Event("error"));
    this.#finish(1006, String(err));
  }

  #finish(code: number, reason: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    try { this.#conn?.close(); } catch { /* already closed */ }
    this.#emit("close", new CloseEvent("close", { code, reason, wasClean: code !== 1006 }));
  }

  async #start(protocols: string[], connect: GuestConnect): Promise<void> {
    const { port, path, host } = parseGuestUrl(this.url);
    const conn = await connect(port);
    this.#conn = conn;
    this.#writer = conn.writable.getWriter();
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
    let req = `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n`;
    if (protocols.length) req += `Sec-WebSocket-Protocol: ${protocols.join(", ")}\r\n`;
    req += "\r\n";
    await this.#writer.write(enc.encode(req));

    const reader = conn.readable.getReader();
    let buf: Uint8Array = new Uint8Array(0);
    // Handshake response.
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("connection closed during handshake");
      buf = concat(buf, value);
      const text = dec.decode(buf.subarray(0, Math.min(buf.length, 8192)));
      const end = text.indexOf("\r\n\r\n");
      if (end < 0) continue;
      const head = text.slice(0, end);
      if (!/^HTTP\/1\.1 101/.test(head)) throw new Error("handshake refused: " + head.split("\r\n")[0]);
      const proto = /\r\nsec-websocket-protocol:\s*([^\r\n]+)/i.exec(head);
      this.protocol = proto ? proto[1].trim() : "";
      buf = buf.subarray(enc.encode(text.slice(0, end + 4)).length);
      break;
    }
    this.readyState = 1;
    this.#emit("open", new Event("open"));

    // Frames.
    for (;;) {
      for (;;) {
        const frame = this.#parse(buf);
        if (!frame) break;
        buf = buf.subarray(frame.size);
        await this.#onFrame(frame.fin, frame.opcode, frame.payload);
        if (this.readyState === 3) return;
      }
      const { value, done } = await reader.read();
      if (done) { this.#finish(this.#closeSent ? 1000 : 1006, ""); return; }
      buf = concat(buf, value);
    }
  }

  #parse(b: Uint8Array): { fin: boolean; opcode: number; payload: Uint8Array; size: number } | null {
    if (b.length < 2) return null;
    const fin = (b[0] & 0x80) !== 0;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (b.length < 4) return null;
      len = (b[2] << 8) | b[3];
      off = 4;
    } else if (len === 127) {
      if (b.length < 10) return null;
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      len = Number(dv.getBigUint64(2));
      off = 10;
    }
    let mask: Uint8Array | null = null;
    if (masked) {
      if (b.length < off + 4) return null;
      mask = b.subarray(off, off + 4);
      off += 4;
    }
    if (b.length < off + len) return null;
    let payload = b.slice(off, off + len);
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    return { fin, opcode, payload, size: off + len };
  }

  async #onFrame(fin: boolean, opcode: number, payload: Uint8Array): Promise<void> {
    if (opcode === 0x8) { // close
      const code = payload.length >= 2 ? (payload[0] << 8) | payload[1] : 1005;
      if (!this.#closeSent) await this.#sendFrame(0x8, payload.subarray(0, 2)).catch(() => {});
      this.#finish(code, dec.decode(payload.subarray(2)));
      return;
    }
    if (opcode === 0x9) { await this.#sendFrame(0xa, payload); return; } // ping
    if (opcode === 0xa) return; // pong
    if (opcode === 0x0) {
      this.#fragments.push(payload);
    } else {
      this.#fragOpcode = opcode;
      this.#fragments = [payload];
    }
    if (!fin) return;
    let total = 0;
    for (const f of this.#fragments) total += f.length;
    const data = new Uint8Array(total);
    let o = 0;
    for (const f of this.#fragments) { data.set(f, o); o += f.length; }
    this.#fragments = [];
    let msgData: string | ArrayBuffer | Blob;
    if (this.#fragOpcode === 0x1) msgData = dec.decode(data);
    else msgData = this.binaryType === "arraybuffer" ? data.buffer : new Blob([data]);
    this.#emit("message", new MessageEvent("message", { data: msgData }));
  }

  #sendQueue: Promise<void> = Promise.resolve();

  #sendFrame(opcode: number, payload: Uint8Array): Promise<void> {
    const len = payload.length;
    const headLen = len < 126 ? 2 : len < 65536 ? 4 : 10;
    const frame = new Uint8Array(headLen + 4 + len);
    frame[0] = 0x80 | opcode;
    if (len < 126) frame[1] = 0x80 | len;
    else if (len < 65536) { frame[1] = 0x80 | 126; frame[2] = len >> 8; frame[3] = len & 0xff; }
    else { frame[1] = 0x80 | 127; new DataView(frame.buffer).setBigUint64(2, BigInt(len)); }
    const mask = crypto.getRandomValues(new Uint8Array(4));
    frame.set(mask, headLen);
    for (let i = 0; i < len; i++) frame[headLen + 4 + i] = payload[i] ^ mask[i & 3];
    this.bufferedAmount += frame.length;
    this.#sendQueue = this.#sendQueue.then(async () => {
      await this.#writer!.write(frame);
      this.bufferedAmount -= frame.length;
    });
    return this.#sendQueue;
  }

  send(data: string | ArrayBuffer | ArrayBufferView | Blob): void {
    if (this.readyState !== 1) throw new DOMException("WebSocket is not open", "InvalidStateError");
    if (typeof data === "string") { void this.#sendFrame(0x1, enc.encode(data)).catch((e) => this.#fail(e)); return; }
    if (data instanceof Blob) {
      void data.arrayBuffer().then((b) => this.#sendFrame(0x2, new Uint8Array(b))).catch((e) => this.#fail(e));
      return;
    }
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    void this.#sendFrame(0x2, bytes.slice()).catch((e) => this.#fail(e));
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    const r = enc.encode(reason);
    const p = new Uint8Array(2 + r.length);
    p[0] = code >> 8; p[1] = code & 0xff; p.set(r, 2);
    this.#closeSent = true;
    void this.#sendFrame(0x8, p).catch(() => {});
    setTimeout(() => this.#finish(code, reason), 2000);
  }
}

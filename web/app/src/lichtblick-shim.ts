// Loaded into the embedded Lichtblick page (same origin, an iframe of the
// rosweb page) before Lichtblick's own code. WebSocket URLs on the host
// "guest" (ws://guest:8765) are servers inside the unkernel VM, which the
// browser cannot reach by itself: those get a GuestWebSocket whose bytes go
// through the parent page's vm.connect(). Every other URL gets the browser's
// WebSocket, so Lichtblick can still connect to real robots.
import { GuestWebSocket, type GuestConnect } from "./guest-ws.ts";

const Native = window.WebSocket;
const GUEST = /^wss?:\/\/guest(:\d+)?(\/|$)/i;

function host(): { connect: GuestConnect } | undefined {
  try {
    return window.parent?.__rosweb;
  } catch {
    return undefined;
  }
}

const Patched = function (this: unknown, url: string | URL, protocols?: string | string[]) {
  const href = String(url);
  const h = host();
  if (GUEST.test(href)) {
    if (!h) throw new DOMException("rosweb: the guest VM is not available in this window", "SyntaxError");
    return new GuestWebSocket(href, protocols, h.connect) as unknown as WebSocket;
  }
  return new Native(url, protocols);
} as unknown as typeof WebSocket;

Object.assign(Patched, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
Patched.prototype = Native.prototype;
window.WebSocket = Patched;

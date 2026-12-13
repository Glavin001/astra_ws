interface Window {
  /** Set by the rosweb page; read by the Lichtblick iframe's WebSocket shim. */
  __rosweb?: { connect: import("./guest-ws.ts").GuestConnect; vm: unknown };
}

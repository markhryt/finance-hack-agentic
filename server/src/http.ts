// HTTP routes, static files and the QR code. Owned next by #9.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode-svg";
import { ARCHIL_OFF, OP_KEY, PORT, PUBLIC_URL, ROOT } from "./config.ts";
import { engineMode, loadInfo } from "./load.ts";
import { clients, state } from "./state.ts";
import { handleDoor, isDoorPath } from "./door.ts";
import { handleCommand, isCommandPath } from "./commander.ts";

const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".glb": "model/gltf-binary", ".woff2": "font/woff2" };
const PAGES: Record<string, string> = { "/join": "phone/index.html", "/op": "phone/op.html" };

function serveFile(res: http.ServerResponse, file: string) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" }).end(buf);
  });
}

// Origin the phones should open. PUBLIC_URL wins; otherwise trust the proxy headers (Coder sets x-forwarded-*).
function publicOrigin(req: http.IncomingMessage) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = String(req.headers["x-forwarded-proto"] ?? "http").split(",")[0]!.trim();
  const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? `localhost:${PORT}`).split(",")[0]!.trim();
  return `${proto}://${host}`;
}

// The socket the big screen connects to (README: ?ws=wss://<host>/ws?role=screen).
function screenWsUrl(req: http.IncomingMessage) {
  return `${publicOrigin(req).replace(/^http/, "ws")}/ws?role=screen`;
}

function safeJoin(base: string, rel: string) {
  const full = path.normalize(path.join(base, rel));
  return full === base || full.startsWith(base + path.sep) ? full : path.join(base, "__none__");
}

// Static files always come from ROOT, even when RUN_FIXTURE_ROOT replaces the sim and engine.
export const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const p = url.pathname;
  if (p === "/health") {
    const { world } = state;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      ok: true, tick: world.tick, phase: world.phase, clients: clients.size, runId: world.runId,
      archil: { engine: engineMode, mode: world.archil.mode, off: ARCHIL_OFF }, sim: loadInfo.sim, engine: loadInfo.engine, opProtected: !!OP_KEY,
    }));
    return;
  }
  if (isDoorPath(p)) { handleDoor(req, res, url); return; } // LLM depositor agents' Bank Door (token-checked)
  if (isCommandPath(p)) { void handleCommand(req, res, url); return; } // the incident commander's tools (token-checked)
  if (p === "/qr.svg") {
    const svg = new QRCode({ content: `${publicOrigin(req)}/join`, padding: 2, width: 320, height: 320, color: "#000000", background: "#ffffff", ecl: "M" }).svg();
    res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-cache" }).end(svg);
    return;
  }
  if (p === "/config.json") {
    const origin = publicOrigin(req), wsUrl = screenWsUrl(req);
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" }).end(JSON.stringify({
      joinUrl: `${origin}/join`, wsUrl, screenUrl: `${origin}/screen?ws=${encodeURIComponent(wsUrl)}`,
    }));
    return;
  }
  if (p === "/") { res.writeHead(302, { location: "/join" }).end(); return; }
  const page = PAGES[p.length > 1 ? p.replace(/\/$/, "") : p];
  if (page) { serveFile(res, path.join(ROOT, page)); return; }
  if (p.startsWith("/phone/")) { serveFile(res, safeJoin(path.join(ROOT, "phone"), p.slice(7))); return; }
  if ((p === "/screen" || p === "/screen/") && !url.searchParams.has("ws")) {
    url.searchParams.set("ws", screenWsUrl(req));
    res.writeHead(302, { location: `/screen${url.search}` }).end();
    return;
  }
  if (p === "/screen" || p.startsWith("/screen/") || p.startsWith("/assets/")) {
    const dist = path.join(ROOT, "screen/dist");
    const rel = p === "/screen" || p === "/screen/" ? "index.html" : p.replace(/^\/screen\//, "");
    const file = safeJoin(dist, rel);
    const found = fs.existsSync(file) && fs.statSync(file).isFile();
    // A missing built asset is a 404, never the index page; only extension-less client routes fall back to it.
    if (!found && (p.startsWith("/assets/") || path.extname(rel))) { res.writeHead(404).end("not found"); return; }
    serveFile(res, found ? file : path.join(dist, "index.html"));
    return;
  }
  res.writeHead(404).end("not found");
});

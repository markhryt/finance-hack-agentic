import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { FIXTURES, SERVER_ENTRY, startServer } from "./harness.ts";

const ROOT = path.resolve(path.dirname(SERVER_ENTRY), "../..");
const get = (base: string, p: string, headers: Record<string, string> = {}) =>
  fetch(base + p, { redirect: "manual", headers });

// Sends the path exactly as written (fetch would normalise ../ away before it reaches the server).
function raw(port: number, rawPath: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: rawPath, method: "GET" }, (res) => {
      let body = "";
      res.on("data", (b) => { body += b; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject).end();
  });
}

// The server serves screen/dist from the repo root. Provide a stand-in index.html when no build exists, and remove it afterwards.
function withScreenDist(t: test.TestContext) {
  const dist = path.join(ROOT, "screen/dist");
  if (fs.existsSync(path.join(dist, "index.html"))) {
    // A real build is there: it has no assets/app.js, so add one for the test and take it away after.
    const app = path.join(dist, "assets/app.js");
    if (!fs.existsSync(app)) {
      fs.mkdirSync(path.dirname(app), { recursive: true });
      fs.writeFileSync(app, "console.log(1)");
      t.after(() => fs.rmSync(app, { force: true }));
    }
    return;
  }
  const created = !fs.existsSync(dist);
  fs.mkdirSync(path.join(dist, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html>SCREEN-INDEX");
  fs.writeFileSync(path.join(dist, "assets/app.js"), "console.log(1)");
  t.after(() => { if (created) fs.rmSync(dist, { recursive: true, force: true }); });
}

test("/config.json builds the join and socket URLs from PUBLIC_URL", async (t) => {
  const server = await startServer({ fixtureRoot: FIXTURES, env: { PUBLIC_URL: "https://demo.example.com/", OP_KEY: "k" } });
  t.after(() => server.stop());
  const res = await get(server.base, "/config.json", { "x-forwarded-host": "ignored.example.com", "x-forwarded-proto": "http" });
  assert.equal(res.status, 200);
  const cfg = await res.json() as Record<string, string>;
  assert.equal(cfg.joinUrl, "https://demo.example.com/join");
  assert.equal(cfg.wsUrl, "wss://demo.example.com/ws?role=screen");
  assert.equal(new URL(cfg.screenUrl!).searchParams.get("ws"), cfg.wsUrl);
});

test("/config.json falls back to the forwarded headers, then the Host header", async (t) => {
  const server = await startServer({ fixtureRoot: FIXTURES });
  t.after(() => server.stop());
  const fwd = await (await get(server.base, "/config.json", { "x-forwarded-host": "8080--main--ws--me.coder.example", "x-forwarded-proto": "https" })).json() as Record<string, string>;
  assert.equal(fwd.joinUrl, "https://8080--main--ws--me.coder.example/join");
  assert.equal(fwd.wsUrl, "wss://8080--main--ws--me.coder.example/ws?role=screen");
  const plain = await (await get(server.base, "/config.json")).json() as Record<string, string>;
  assert.equal(plain.joinUrl, `http://127.0.0.1:${server.port}/join`);
  assert.equal(plain.wsUrl, `ws://127.0.0.1:${server.port}/ws?role=screen`);
});

test("/screen redirects to the real socket only when ws is absent", async (t) => {
  const server = await startServer({ fixtureRoot: FIXTURES });
  t.after(() => server.stop());
  const hdr = { "x-forwarded-host": "demo.example.com", "x-forwarded-proto": "https" };
  for (const p of ["/screen", "/screen/"]) {
    const res = await get(server.base, p, hdr);
    assert.equal(res.status, 302, p);
    const loc = new URL(res.headers.get("location")!, "http://x");
    assert.equal(loc.pathname, "/screen");
    assert.equal(loc.searchParams.get("ws"), "wss://demo.example.com/ws?role=screen");
  }
  const keep = new URL((await get(server.base, "/screen?debug=1", hdr)).headers.get("location")!, "http://x");
  assert.equal(keep.searchParams.get("debug"), "1");
  const withWs = await get(server.base, "/screen?ws=wss://other/ws", hdr);
  assert.notEqual(withWs.status, 302, "a screen that already has ws must not redirect again");
  assert.equal(withWs.headers.get("location"), null);
});

test("trailing-slash page routes serve the same page as the bare route", async (t) => {
  const server = await startServer({ fixtureRoot: FIXTURES });
  t.after(() => server.stop());
  for (const p of ["/join", "/op"]) {
    const bare = await get(server.base, p);
    const slash = await get(server.base, p + "/");
    assert.equal(bare.status, 200, p);
    assert.equal(slash.status, 200, p + "/");
    assert.equal(await slash.text(), await bare.text());
  }
  assert.equal((await get(server.base, "/nope/")).status, 404);
});

test("a missing built asset is a 404 while screen routes still get the index page", async (t) => {
  withScreenDist(t);
  const server = await startServer({ fixtureRoot: FIXTURES });
  t.after(() => server.stop());
  const ws = "?ws=wss://x/ws";
  assert.equal((await get(server.base, "/assets/missing.js")).status, 404);
  assert.equal((await get(server.base, "/screen/missing.css" + ws)).status, 404);
  assert.equal((await get(server.base, "/screen/assets/missing.js" + ws)).status, 404);
  const asset = await get(server.base, "/assets/app.js");
  assert.equal(asset.status, 200);
  const index = await get(server.base, "/screen" + ws);
  assert.equal(index.status, 200);
  assert.match(await index.text(), /<!doctype html>/i);
  assert.equal((await get(server.base, "/screen/some/client/route" + ws)).status, 200);
});

test("traversal attempts return no file contents", async (t) => {
  const server = await startServer({ fixtureRoot: FIXTURES });
  t.after(() => server.stop());
  const secret = /"name":\s*"run-server"|OP_KEY|\[Unit\]|root:/;
  for (const p of [
    "/phone/../server/package.json", "/phone/..%2fserver/package.json", "/phone/%2e%2e/server/package.json",
    "/phone/..%5cserver%5cpackage.json", "/phone/../../../../etc/passwd", "/screen/../server/package.json",
    "/screen/..%2f..%2fserver/package.json", "/assets/../../server/package.json", "/phone//etc/passwd",
  ]) {
    const r = await raw(server.port, p);
    assert.doesNotMatch(r.body, secret, p);
    assert.ok(r.status === 404 || r.status === 302 || r.status === 400, `${p} -> ${r.status}`);
  }
});

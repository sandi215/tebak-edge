// Local dashboard server for Tebak Edge (demo/dev only — NOT for production).
// Serves dashboard/ statically and exposes the kill switch the dashboard
// button calls:
//   GET  /api/status  -> { killSwitchActive, mode, queueLength, generatedAt }
//   POST /api/kill    -> creates the KILL flag file in the repo root; the
//                        agent loop checks it every tick and stops at once.
//   POST /api/unkill  -> removes the KILL flag file.
// On GitHub Pages (static) the button cannot reach this server and the
// dashboard explains the manual KILL-file fallback instead.
//
// Usage: node scripts/serve-dashboard.cjs  (DASHBOARD_PORT, default 8090)
// No dependencies — node:http only. Serves 127.0.0.1 only.

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const DASHBOARD_DIR = path.join(ROOT, "dashboard");
const KILL_FILE = path.join(ROOT, "KILL");
const DECISIONS_FILE = path.join(DASHBOARD_DIR, "decisions.json");
const PORT = Number(process.env.DASHBOARD_PORT ?? 8090);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

function killSwitchActive() {
  try {
    return fs.existsSync(KILL_FILE);
  } catch {
    return false;
  }
}

function apiStatus() {
  let queueLength = 0;
  let generatedAt = null;
  let mode = null;
  try {
    const data = JSON.parse(fs.readFileSync(DECISIONS_FILE, "utf8"));
    queueLength = Array.isArray(data.queue) ? data.queue.length : 0;
    generatedAt = data.generatedAt ?? null;
    mode = data.mode ?? null;
  } catch {
    // decisions.json not generated yet — status still answers.
  }
  return { killSwitchActive: killSwitchActive(), queueLength, generatedAt, mode };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === "/api/status" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(apiStatus()));
    return;
  }
  if (pathname === "/api/kill" && req.method === "POST") {
    fs.writeFileSync(KILL_FILE, `kill switch activated ${new Date().toISOString()}\n`);
    console.log(`[serve] KILL file created at ${new Date().toISOString()}`);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, killSwitchActive: true }));
    return;
  }
  if (pathname === "/api/unkill" && req.method === "POST") {
    try {
      fs.rmSync(KILL_FILE, { force: true });
    } catch {
      // already gone
    }
    console.log(`[serve] KILL file removed at ${new Date().toISOString()}`);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, killSwitchActive: false }));
    return;
  }

  // Static files, dashboard/ only. Path traversal is rejected.
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const file = path.join(DASHBOARD_DIR, rel);
  if (!file.startsWith(DASHBOARD_DIR + path.sep)) {
    res.writeHead(403);
    res.end("forbidden");
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
    });
    res.end(data);
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[serve] Tebak Edge dashboard at http://127.0.0.1:${PORT}/ (kill switch: POST /api/kill)`);
});

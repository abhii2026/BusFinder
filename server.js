// BusFinder — compares the cheapest AbhiBus fares across a range of dates.
// No dependencies: Node 18+ (built-in fetch). Run: node server.js
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { parseSearch } = require("./parse");

const PORT = Number(process.env.PORT) || 5173;
const MCP_URL = "https://www.abhibus.com/mcp";
const CACHE_MS = 10 * 60 * 1000;
const MAX_CONCURRENT = 4;

// ---- MCP client --------------------------------------------------------------
let rpcId = 0;
async function callTool(name, args) {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`AbhiBus answered HTTP ${res.status}`);
  const body = await res.text();
  // Streamable HTTP may answer as SSE ("data: {...}") or plain JSON.
  const json = body.trimStart().startsWith("{")
    ? JSON.parse(body)
    : JSON.parse(body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join(""));
  if (json.error) throw new Error(json.error.message || "AbhiBus returned an error");
  if (json.result?.isError) throw new Error(json.result.content?.[0]?.text || "AbhiBus tool error");
  return (json.result?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
}

// Simple semaphore so a 30-day range doesn't fire 30 requests at once.
let active = 0;
const queue = [];
function limited(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      active++;
      fn().then(resolve, reject).finally(() => {
        active--;
        if (queue.length) queue.shift()();
      });
    };
    active < MAX_CONCURRENT ? run() : queue.push(run);
  });
}

const cache = new Map();
async function searchDay(args) {
  const key = JSON.stringify(args);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const promise = limited(() => callTool("search_buses", { ...args, sortBy: "price" })).then((text) =>
    parseSearch(text, args.jdate)
  );
  cache.set(key, { at: Date.now(), value: promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

// ---- City suggestions --------------------------------------------------------
// AbhiBus's own autocompleter, documented for agents at abhibus.com/agents.md.
// Proxied because the browser can't call it cross-origin.
const AUTOCOMPLETE_URL = "https://www.abhibus.com/abus-autocompleter/api/v1/results?s=";
const cityCache = new Map();
async function suggestCities(q) {
  const key = q.toLowerCase();
  const hit = cityCache.get(key);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.value;
  const res = await fetch(AUTOCOMPLETE_URL + encodeURIComponent(q), { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`AbhiBus city search answered HTTP ${res.status}`);
  const list = await res.json();
  const seen = new Set();
  const value = (Array.isArray(list) ? list : [])
    .map((c) => ({ id: c.id, name: c.display_text || c.city || c.label, state: c.state_name || c.display_subtext || "" }))
    .filter((c) => c.name && !seen.has(c.id) && seen.add(c.id))
    .slice(0, 8);
  if (cityCache.size > 2000) cityCache.clear();
  cityCache.set(key, { at: Date.now(), value });
  return value;
}

// ---- HTTP --------------------------------------------------------------------
const FILTERS = {
  ac: "bool",
  seatType: ["sleeper", "seater"],
  operatorType: ["government", "private"],
  maxPrice: "num",
  departureAfter: "time",
  departureBefore: "time",
  minRating: "num",
};

function readArgs(q) {
  const source = (q.get("from") || "").trim();
  const destination = (q.get("to") || "").trim();
  const jdate = q.get("date") || "";
  if (!source || !destination) throw new Error("Enter both a from city and a to city.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(jdate)) throw new Error("Date must be YYYY-MM-DD.");
  const args = { source, destination, jdate };
  const page = Number(q.get("page") || 1);
  if (Number.isInteger(page) && page > 1 && page <= 200) args.page = page;
  for (const [k, kind] of Object.entries(FILTERS)) {
    const v = q.get(k);
    if (v == null || v === "") continue;
    if (kind === "bool") args[k] = v === "true";
    else if (kind === "num" && Number.isFinite(Number(v))) args[k] = Number(v);
    else if (kind === "time" && /^\d{2}:\d{2}$/.test(v)) args[k] = v;
    else if (Array.isArray(kind) && kind.includes(v)) args[k] = v;
  }
  return args;
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

const STATIC = { "/": "index.html", "/index.html": "index.html", "/app.js": "app.js", "/style.css": "style.css" };
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === "/api/day") {
      try {
        send(res, 200, await searchDay(readArgs(url.searchParams)));
      } catch (e) {
        send(res, 502, { error: e.message });
      }
      return;
    }
    if (url.pathname === "/api/cities") {
      const q = (url.searchParams.get("q") || "").trim();
      if (q.length < 2) return send(res, 200, []);
      try {
        send(res, 200, await suggestCities(q.slice(0, 60)));
      } catch (e) {
        send(res, 502, { error: e.message });
      }
      return;
    }
    const file = STATIC[url.pathname];
    if (!file) return send(res, 404, "Not found", "text/plain");
    fs.readFile(path.join(__dirname, "public", file), (err, data) => {
      if (err) return send(res, 500, "Could not read " + file, "text/plain");
      send(res, 200, data.toString("utf8"), TYPES[path.extname(file)]);
    });
  })
  .listen(PORT, () => console.log(`BusFinder running at http://localhost:${PORT}`));

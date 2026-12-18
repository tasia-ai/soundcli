import http from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { realpath, open } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

const cli = fileURLToPath(
  new URL("./node_modules/sndcli/dist/index.js", import.meta.url),
);
const token = process.env.API_KEY || "";
if (!/^[!-~]{24,256}$/.test(token))
  throw Error("Set API_KEY to 24–256 printable non-space ASCII characters");
const expected = Buffer.from("Bearer " + token);
const hosts = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "soundcloud.com",
  "www.soundcloud.com",
  "m.soundcloud.com",
  "on.soundcloud.com",
  "open.spotify.com",
]);
function fail(status, message) {
  throw Object.assign(Error(message), { status });
}
async function body(req, op) {
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
    fail(415, "Expected application/json");
  let raw = "";
  req.setEncoding("utf8");
  for await (const part of req) {
    raw += part;
    if (raw.length > 32768) fail(413, "Request too large");
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    fail(400, "Invalid JSON");
  }
  const keys = op === "unwatch" ? ["links"] : ["links", "all", "into"];
  if (
    !data ||
    Object.keys(data).some((k) => !keys.includes(k)) ||
    !Array.isArray(data.links) ||
    !data.links.length ||
    data.links.length > 20
  )
    fail(400, "Expected 1–20 links and supported options");
  for (const link of data.links) {
    const u = typeof link === "string" && URL.parse(link);
    if (
      !u ||
      link.length > 1500 ||
      !link.startsWith("https://") ||
      /[\s\\\x00-\x1f]/.test(link) ||
      u.username ||
      u.password ||
      u.port ||
      !hosts.has(u.hostname) ||
      u.pathname === "/"
    )
      fail(400, "Unsupported HTTPS music link");
  }
  if ("all" in data && typeof data.all !== "boolean")
    fail(400, "all must be boolean");
  if (
    "into" in data &&
    (typeof data.into !== "string" ||
      !/^([\p{L}\p{N}][\p{L}\p{N} _-]{0,79})$/u.test(data.into))
  )
    fail(400, "Invalid collection name");
  return [
    ...data.links,
    ...(data.all ? ["--all"] : []),
    ...(data.into ? ["--into", data.into] : []),
  ];
}

const jobs = new Map(),
  queue = [];
let active,
  cache,
  stopping = false;
function enqueue(op, args) {
  if (queue.length >= 20) fail(429, "Queue full");
  if (jobs.size >= 100) jobs.delete(jobs.keys().next().value);
  const job = {
    id: randomUUID(),
    op,
    state: "queued",
    created: new Date(),
    events: [],
    output: "",
  };
  jobs.set(job.id, job);
  queue.push({ job, args });
  run();
  return job;
}
function run() {
  if (active || stopping || !queue.length) return;
  const { job, args } = queue.shift();
  job.state = "running";
  const json = ["add", "sync"].includes(job.op);
  const child = (active = spawn(
    process.execPath,
    [cli, job.op, ...args, ...(json ? ["--json"] : [])],
    {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 6 * 3600000,
      env: childEnv(),
    },
  ));
  function log(s) {
    job.output = (job.output + s).slice(-4096);
  }
  child.stderr.setEncoding("utf8").on("data", log);
  child.on("error", (e) => log(e.message));
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    if (!json) return log(line + "\n");
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      return log(line + "\n");
    }
    if (e?.event === "handoff") job.owner = e.owner;
    if (e?.event === "done") job.summary = e;
    job.events.push(e);
    if (job.events.length > 100) job.events.shift();
  });
  child.once("close", (code, signal) => {
    job.exit = code;
    job.signal = signal;
    job.state =
      code === 75
        ? "paused"
        : code !== 0
          ? "failed"
          : job.owner
            ? "handed_off"
            : json && !job.summary
              ? "failed"
              : "completed";
    job.finished = new Date();
    active = null;
    cache = null;
    run();
  });
}
function childEnv() {
  const env = { ...process.env };
  delete env.API_KEY;
  return env;
}
async function read(...args) {
  return (
    await promisify(execFile)(process.execPath, [cli, ...args], {
      timeout: 30000,
      maxBuffer: 32 * 1024 * 1024,
      env: childEnv(),
    })
  ).stdout.trim();
}
async function library() {
  if (!cache || cache.until < Date.now()) {
    const promise = read("library", "--json").then((s) =>
      s ? s.split("\n").map((line) => JSON.parse(line)) : [],
    );
    cache = { until: Date.now() + 10000, promise };
    promise.catch(() => {
      if (cache?.promise === promise) cache = null;
    });
  }
  return cache.promise;
}
const mime = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".opus": "audio/ogg",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".wav": "audio/wav",
  ".aac": "audio/aac",
  ".webm": "audio/webm",
};
async function stream(req, res, id) {
  const track = (await library()).find((t) => t.id === id);
  if (!track) fail(404, "Unknown track");
  const root = await realpath(await read("config", "get", "libraryDir"));
  const file = await realpath(path.resolve(root, track.path));
  const rel = path.relative(root, file);
  const type = mime[path.extname(file).toLowerCase()];
  if (!type || rel.startsWith("..") || path.isAbsolute(rel))
    fail(404, "Unavailable track");
  const handle = await open(file, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size) fail(404, "Unavailable track");
    const size = stat.size,
      range = req.headers.range;
    let start = 0,
      end = size - 1;
    res.setHeader("Accept-Ranges", "bytes");
    if (range !== undefined) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
        if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
      }
      if (!m || start > end) {
        res.setHeader("Content-Range", "bytes */" + size);
        fail(416, "Invalid range");
      }
      res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    res.writeHead(range ? 206 : 200, {
      "Content-Type": type,
      "Content-Length": end - start + 1,
    });
    if (req.method === "HEAD") return res.end();
    await pipeline(handle.createReadStream({ start, end }), res);
  } finally {
    await handle.close();
  }
}
const server = http.createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  function send(status, data) {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
    });
    res.end(JSON.stringify(data));
  }
  try {
    const u = URL.parse(req.url, "http://localhost");
    if (!u) fail(400, "Malformed URL");
    const p = u.pathname,
      q = u.searchParams,
      get = req.method === "GET";
    if (get && p === "/health") return send(200, { ok: true });
    const key = Buffer.from(req.headers.authorization || "");
    if (key.length !== expected.length || !timingSafeEqual(key, expected))
      fail(401, "Bearer key required");
    if (get && p === "/v1/jobs")
      return send(
        200,
        [...jobs.values()].reverse().map(({ events, output, ...j }) => j),
      );
    if (get && p.startsWith("/v1/jobs/"))
      return send(200, jobs.get(p.slice(9)) ?? fail(404, "Unknown job"));
    if (get && p === "/v1/watch")
      return send(200, { text: await read("watch") });
    if (get && p === "/v1/library") {
      const term = (q.get("q") || "").toLowerCase(),
        offset = Number(q.get("offset") ?? 0),
        limit = Number(q.get("limit") ?? 100);
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 500
      )
        fail(400, "Invalid pagination");
      const rows = (await library()).filter((t) =>
        [t.title, t.artist, t.playlist, t.tab]
          .join(" ")
          .toLowerCase()
          .includes(term),
      );
      return send(200, {
        total: rows.length,
        items: rows
          .slice(offset, offset + limit)
          .map((t) => ({
            ...t,
            stream: "/v1/audio?id=" + encodeURIComponent(t.id),
          })),
      });
    }
    if ((get || req.method === "HEAD") && p === "/v1/audio")
      return await stream(req, res, q.get("id"));
    if (req.method === "POST" && /^\/v1\/(add|watch|unwatch|sync)$/.test(p)) {
      const op = p.slice(4);
      const job = enqueue(op, op === "sync" ? [] : await body(req, op));
      res.setHeader("Location", "/v1/jobs/" + job.id);
      return send(202, job);
    }
    fail(404, "Unknown route");
  } catch (e) {
    if (res.headersSent) return res.destroy();
    if (e.status) return send(e.status, { error: e.message });
    if (e.code === "ENOENT") return send(404, { error: "File unavailable" });
    send(502, { error: "SoundCLI or filesystem operation failed" });
  }
});
server.listen(
  Number(process.env.PORT ?? 8788),
  process.env.HOST || "127.0.0.1",
  () => console.log("Listening on port " + server.address().port),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    stopping = true;
    server.close();
    active?.kill("SIGTERM");
  });

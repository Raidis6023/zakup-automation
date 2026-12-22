import { channel } from "node:diagnostics_channel";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import catalog from "./routes.json";
import watch from "./watch.json";

const routes = new Map(Object.entries(catalog));
const reviewed = new Map(Object.entries(watch));
const dynamic = [...routes.keys()].filter(p => p.includes("[")).map(path => ({
  path, parts: path.split("/"),
}));
const dayMs = 86400000;
const day = (ms: number) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
const filePattern = /^\d{4}-\d\d-\d\d-[a-f0-9-]{36}\.json$/;
const directory = (base: string) => join(base, "http-v1");

function template(url: string) {
  if (!url.startsWith("/api/")) return;
  const path = url.split("?", 1)[0].replace(/\/$/, "");
  if (routes.has(path)) return path;
  const parts = path.split("/");
  return dynamic.find(d => d.parts.length === parts.length &&
    d.parts.every((part, i) => part.startsWith("[") ? !!parts[i] : part === parts[i]))?.path;
}

function origin(req: IncomingMessage) {
  if (req.headers["x-panda-scheduler-engine"]) return "Планировщик";
  if (req.headers["sec-fetch-site"]) return "Браузер";
  return "Прочие";
}

type Entry = {
  path: string; method: string; source: string; status: number;
  calls: number; last: number; totalMs: number; maxMs: number;
};
type Snapshot = { start: number; last: number; minutes: number[]; rows: Entry[] };
type Day = { start: number; last: number; minutes: Set<number>; rows: Map<string, Entry> };

// One file per process and day. A replacement container never overwrites its predecessor.
export function observe(base: string, clock = Date.now) {
  const dir = directory(base);
  const id = randomUUID();
  const pending = new Map<string, Day>();
  let cleaned = "";
  let dirty = false;
  let writing: Promise<void> | undefined;
  function sample(now: number) {
    const date = day(now);
    const data = pending.get(date) ?? { start: now, last: now, minutes: new Set<number>(), rows: new Map<string, Entry>() };
    pending.set(date, data);
    data.minutes.add(Math.floor(now / 60000));
    data.last = now;
    dirty = true;
    return data;
  }

  function onRequest(event: unknown) {
    // A diagnostics_channel subscriber must never throw into the HTTP server.
    try {
      const { request, response } = event as { request: IncomingMessage; response: ServerResponse };
      const path = template(request.url || "");
      const method = request.method;
      if (!path || !method || !routes.get(path)?.includes(method)) return;
      const source = origin(request);
      const start = performance.now();
      let done = false;
      function end(status: number) {
        if (done) return;
        done = true;
        try {
          const now = clock();
          const ms = Math.max(0, Math.round(performance.now() - start));
          const rows = sample(now).rows;
          const key = [path, method, source, status].join("|");
          const item = rows.get(key) ?? { path: path!, method: method!, source, status, calls: 0, last: now, totalMs: 0, maxMs: 0 };
          item.calls++;
          item.last = now;
          item.totalMs += ms;
          item.maxMs = Math.max(ms, item.maxMs);
          rows.set(key, item);
        } catch { /* Monitoring must not affect the response. */ }
      }
      response.once("finish", () => end(response.statusCode));
      response.once("close", () => end(response.writableFinished ? response.statusCode : 0));
    } catch { /* Ignore unsupported request objects. */ }
  }

  async function save() {
    const now = clock();
    const today = day(now);
    const oldest = day(now - 89 * dayMs);
    if (!dirty && now - (pending.get(today)?.last ?? 0) < 30000) return;
    sample(now);
    dirty = false;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const [date, data] of pending) {
      if (date >= oldest) {
        const file = join(dir, date + "-" + id + ".json");
        const snapshot: Snapshot = { start: data.start, last: data.last, minutes: [...data.minutes], rows: [...data.rows.values()] };
        await writeFile(file + ".tmp", JSON.stringify(snapshot), { mode: 0o600 });
        await rename(file + ".tmp", file);
      }
      if (date < today) pending.delete(date);
    }
    if (cleaned !== today) {
      for (const file of await readdir(dir)) {
        if (filePattern.test(file) && file.slice(0, 10) < oldest) await unlink(join(dir, file));
      }
      cleaned = today;
    }
  }
  const flush = () => writing ??= save().catch(() => {
    dirty = true; // Retry the same counters. The last valid snapshot remains readable.
  }).finally(() => { writing = undefined; });

  const requests = channel("http.server.request.start");
  requests.subscribe(onRequest);
  void flush();
  const timer = setInterval(flush, 2000);
  timer.unref();
  return {
    flush,
    async stop() {
      requests.unsubscribe(onRequest);
      clearInterval(timer);
      await writing;
      await flush();
    },
  };
}

export function install(base: string) {
  const state = globalThis as typeof globalThis & { pandaApiMonitor?: ReturnType<typeof observe> };
  if (!state.pandaApiMonitor) {
    state.pandaApiMonitor = observe(base);
    process.once("SIGTERM", () => { void state.pandaApiMonitor?.stop(); });
  }
}

export async function readHttpReport(base: string | null, days: number, now = Date.now()) {
  const from = day(now - (days - 1) * dayMs);
  const to = day(now);
  const minutes = new Set<number>();
  let start = 0, last = 0, unreadable = 0;
  const rows = [...routes].flatMap(([path, methods]) => methods.map(method => ({
    path, method, purpose: reviewed.get(path) || "", calls: 0, errors: 0, last: 0, totalMs: 0, maxMs: 0,
    statuses: {} as Record<string, number>, sources: {} as Record<string, number>,
  })));
  const index = new Map(rows.map(row => [row.method + " " + row.path, row]));
  if (base) {
    const dir = directory(base);
    const files = await readdir(dir).catch(error => {
      if (error.code === "ENOENT") return [] as string[];
      throw error;
    });
    for (const file of files) {
      const date = file.slice(0, 10);
      if (!filePattern.test(file) || date < from || date > to) continue;
      try {
        const data: Snapshot = JSON.parse(await readFile(join(dir, file), "utf8"));
        start = start ? Math.min(start, data.start) : data.start;
        last = Math.max(last, data.last);
        for (const minute of data.minutes) minutes.add(minute);
        for (const item of data.rows) {
          const row = index.get(item.method + " " + item.path);
          if (!row) continue;
          row.calls += item.calls;
          if (!item.status || item.status >= 400) row.errors += item.calls;
          row.last = Math.max(row.last, item.last);
          row.totalMs += item.totalMs;
          row.maxMs = Math.max(row.maxMs, item.maxMs);
          const status = item.status || "Обрыв";
          row.statuses[status] = (row.statuses[status] || 0) + item.calls;
          row.sources[item.source] = (row.sources[item.source] || 0) + item.calls;
        }
      } catch { unreadable++; }
    }
  }
  const expected = Math.floor(now / 60000) - (Date.parse(from) / 60000 - 420) + 1;
  return { rows, from, to, start, last, unreadable, enabled: !!base, live: !!base && last > 0 && now - last < 90000,
    observed: minutes.size, missing: Math.max(0, expected - minutes.size) };
}

export type HttpReport = Awaited<ReturnType<typeof readHttpReport>>;

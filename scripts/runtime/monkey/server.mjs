// monkey-dev service: loopback-only HTTP API the userscript loader in the
// everyday browser talks to through GM_xmlhttpRequest. See docs/monkey-dev.md.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendEvents, countEvents, hostMatches, listTasks, port as configuredPort, readJson, readTask,
  redact, scriptPath, scriptVersion, serverDir, token as loadToken, writeJson, writeTask,
} from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SERVICE_VERSION = 1;
const MAX_BODY = 512 * 1024;
const MAX_EVENTS_PER_POST = 200;
const EXTENSION_ORIGIN_RE = /^(chrome|moz|safari-web)-extension:\/\//;

function send(res, status, body, type = 'application/json') {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function renderLoader({ port, token }) {
  const tpl = fs.readFileSync(path.join(HERE, 'loader.user.js'), 'utf8');
  return tpl.replaceAll('__MONKEY_PORT__', String(port)).replaceAll('__MONKEY_TOKEN__', token);
}

function consumePairCode(code) {
  const file = path.join(serverDir(), 'pair.json');
  const pair = readJson(file);
  if (!pair || !safeEqual(pair.code, code) || Date.parse(pair.expires) < Date.now()) return false;
  fs.rmSync(file, { force: true });
  return true;
}

function noteLoader(req, extra) {
  writeJson(path.join(serverDir(), 'loader-seen.json'), {
    at: new Date().toISOString(),
    loader_version: req.headers['x-monkey-loader'] || null,
    ...extra,
  });
}

export function createServer({ port = configuredPort(), token = loadToken(), waitPollMs = 300 } = {}) {
  const seq = new Map();
  const nextSeq = (task, n) => {
    // Re-count from disk so CLI-side appends (task.stopped) keep seq monotonic.
    const start = Math.max(seq.get(task) || 0, countEvents(task)) + 1;
    seq.set(task, start + n - 1);
    return start;
  };

  const handler = async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const host = String(req.headers.host || '');
    // DNS-rebinding guard: only answer to loopback host names.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) return send(res, 403, { error: 'bad host' });
    // A normal web page carries its own Origin; only the extension context may talk to us.
    const origin = req.headers.origin;
    if (origin && !EXTENSION_ORIGIN_RE.test(origin)) return send(res, 403, { error: 'origin not allowed' });

    if (url.pathname === '/__agent/health') return send(res, 200, { ok: true, service: 'monkey-dev', version: SERVICE_VERSION });

    const pairMatch = url.pathname.match(/^\/__agent\/pair\/([A-Za-z0-9]+)\/wezdeck-monkey\.user\.js$/);
    if (pairMatch && req.method === 'GET') {
      if (!consumePairCode(pairMatch[1])) return send(res, 403, { error: 'pair code invalid or expired; run `wezdeck monkey pair`' });
      // The socket's port, not the configured one: they differ when listening on an ephemeral port.
      return send(res, 200, renderLoader({ port: req.socket.localPort, token }), 'text/javascript');
    }

    if (!url.pathname.startsWith('/__agent/')) return send(res, 404, { error: 'not found' });
    if (!safeEqual(req.headers['x-monkey-token'], token)) return send(res, 401, { error: 'bad token' });

    try {
      if (url.pathname === '/__agent/active' && req.method === 'GET') {
        let hostname = '';
        try {
          hostname = new URL(url.searchParams.get('url') || '').hostname;
        } catch {}
        const task = listTasks().find((t) => t.status === 'active' && hostMatches(hostname, t.hosts));
        noteLoader(req, { hostname, matched: task ? task.name : null });
        if (!task) return send(res, 200, { task: null });
        return send(res, 200, {
          task: task.name, version: scriptVersion(task.name), dryRun: task.dryRun !== false, epoch: task.created,
        });
      }

      if (url.pathname === '/__agent/script' && req.method === 'GET') {
        const task = readTask(url.searchParams.get('task'));
        if (!task || task.status !== 'active') return send(res, 404, { error: 'no such active task' });
        const source = fs.readFileSync(scriptPath(task.name), 'utf8');
        return send(res, 200, { task: task.name, version: scriptVersion(task.name), source });
      }

      if (url.pathname === '/__agent/wait' && req.method === 'GET') {
        const name = url.searchParams.get('task');
        const have = url.searchParams.get('version');
        const timeout = Math.min(Number(url.searchParams.get('timeout')) || 25000, 55000);
        const deadline = Date.now() + timeout;
        const snapshot = () => {
          const t = readTask(name);
          return { status: t ? t.status : 'missing', version: t ? scriptVersion(name) : null };
        };
        let s = snapshot();
        while (s.status === 'active' && s.version === have && Date.now() < deadline && !req.destroyed) {
          await new Promise((r) => setTimeout(r, waitPollMs));
          s = snapshot();
        }
        return send(res, 200, s);
      }

      if (url.pathname === '/__agent/events' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req));
        const task = readTask(body.task);
        if (!task) return send(res, 404, { error: 'no such task' });
        const events = (Array.isArray(body.events) ? body.events : []).slice(0, MAX_EVENTS_PER_POST);
        if (!events.length) return send(res, 200, { ok: true, appended: 0 });
        const now = new Date().toISOString();
        const rows = events.map((e) => redact({
          ts: now,
          client_ts: e.ts || null,
          task: task.name,
          version: e.version || body.version || null,
          run: e.run ?? null,
          url: e.url || null,
          type: String(e.type || 'log').slice(0, 64),
          data: e.data ?? null,
        }));
        appendEvents(task.name, rows, nextSeq(task.name, rows.length));
        return send(res, 200, { ok: true, appended: rows.length });
      }

      if (url.pathname === '/__agent/stop' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req));
        const task = readTask(body.task);
        if (!task) return send(res, 404, { error: 'no such task' });
        if (task.status === 'active') {
          task.status = 'stopped';
          task.stopped = new Date().toISOString();
          task.stopped_by = 'panel';
          writeTask(task);
        }
        return send(res, 200, { ok: true, status: task.status });
      }
    } catch (err) {
      return send(res, 400, { error: String(err.message || err) });
    }
    return send(res, 404, { error: 'not found' });
  };

  return http.createServer((req, res) => {
    handler(req, res).catch((err) => send(res, 500, { error: String(err) }));
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const p = configuredPort();
  const server = createServer({ port: p });
  server.listen(p, '127.0.0.1', () => {
    writeJson(path.join(serverDir(), 'server.json'), {
      pid: process.pid, port: p, started: new Date().toISOString(), version: SERVICE_VERSION,
    });
    process.stdout.write(`monkey-dev listening on http://127.0.0.1:${p}\n`);
  });
  const shutdown = () => {
    fs.rmSync(path.join(serverDir(), 'server.json'), { force: true });
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

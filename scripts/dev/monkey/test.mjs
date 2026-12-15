// monkey-dev end-to-end test without a browser: the real service in-process,
// the real CLI as subprocesses, and the real loader inside a vm with a fake
// DOM and a GM_xmlhttpRequest that goes over HTTP to the service.
// Run: node --test scripts/dev/monkey/test.mjs
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = path.join(REPO, 'scripts/runtime/monkey/cli.mjs');
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'monkey-test-'));
process.env.WEZDECK_MONKEY_STATE_DIR = STATE;

let server;
let PORT;
let TOKEN;
let lib;
let srv;

// Async on purpose: a sync exec would block this process, and with it the
// in-process service the CLI is talking to.
async function cli(...args) {
  const { stdout } = await promisify(execFile)(process.execPath, [CLI, ...args], {
    env: { ...process.env, WEZDECK_MONKEY_PORT: String(PORT), TMUX_PANE: '%42' },
    encoding: 'utf8',
  });
  return stdout;
}

function request(method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const waitUntil = async (fn, label, ms = 8000) => {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

const events = (task) => lib.readEvents(task);
const types = (task) => events(task).map((e) => e.type);

// ---- fake browser ----
class El {
  constructor(tag, props = {}) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.style = {};
    this.children = [];
    this.listeners = {};
    this.textContent = '';
    this.clicks = 0;
    Object.assign(this, props);
  }
  setAttribute() {}
  attachShadow() { this.shadow = new El('shadow'); return this.shadow; }
  appendChild(c) { this.children.push(c); c.parent = this; return c; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  click() { this.clicks++; for (const fn of this.listeners.click || []) fn(); }
  all() { return [this, ...(this.shadow ? this.shadow.all() : []), ...this.children.flatMap((c) => c.all())]; }
}

function makeBrowser(href, loaderSource, dom) {
  const body = new El('body');
  const loc = new URL(href);
  const location = { get href() { return loc.href; }, get pathname() { return loc.pathname; }, get hostname() { return loc.hostname; } };
  const document = {
    title: 'start',
    body,
    documentElement: body,
    createElement: (t) => new El(t),
    querySelector: (sel) => dom[sel] || null,
  };
  const store = new Map();
  const GM_xmlhttpRequest = (o) => {
    const u = new URL(o.url);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: o.method, headers: o.headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => o.onload({ status: res.statusCode, responseText: data }));
    });
    req.on('error', () => o.onerror && o.onerror());
    if (o.data) req.write(o.data);
    req.end();
  };
  const timers = new Set();
  const ctx = vm.createContext({
    document, location, GM_xmlhttpRequest,
    GM_getValue: (k, d) => (store.has(k) ? store.get(k) : d),
    GM_setValue: (k, v) => store.set(k, v),
    setTimeout, clearTimeout, AbortController, URL, console,
    setInterval: (fn, ms) => { const t = setInterval(fn, ms); timers.add(t); return t; },
  });
  vm.runInContext(loaderSource, ctx);
  return {
    document, body, store,
    navigate(next, title) { loc.href = new URL(next, loc.href).href; if (title) document.title = title; },
    panelButtons: () => body.all().filter((e) => e.tagName === 'BUTTON'),
    close() { for (const t of timers) clearInterval(t); },
  };
}

before(async () => {
  lib = await import('../../runtime/monkey/lib.mjs');
  srv = await import('../../runtime/monkey/server.mjs');
  TOKEN = lib.token();
  server = srv.createServer({ port: 0, token: TOKEN, waitPollMs: 50 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  PORT = server.address().port;
});

after(() => {
  server.close();
  server.closeAllConnections();
  fs.rmSync(STATE, { recursive: true, force: true });
});

test('security: host, origin, token, pairing', async () => {
  assert.equal((await request('GET', '/__agent/health')).status, 200);
  assert.equal((await request('GET', '/__agent/health', { headers: { host: 'evil.example:1' } })).status, 403);
  assert.equal((await request('GET', '/__agent/active?url=x', { headers: { 'x-monkey-token': TOKEN, origin: 'https://www.npmjs.com' } })).status, 403);
  assert.equal((await request('GET', '/__agent/active?url=x', { headers: { 'x-monkey-token': 'nope' } })).status, 401);
  const ok = await request('GET', '/__agent/active?url=https://x.test/', { headers: { 'x-monkey-token': TOKEN, origin: 'chrome-extension://abc' } });
  assert.equal(ok.status, 200);

  const url = (await cli('pair')).trim();
  const p = new URL(url).pathname;
  assert.equal((await request('GET', p.replace(/pair\/\w+/, 'pair/deadbeef'))).status, 403);
  const first = await request('GET', p);
  assert.equal(first.status, 200);
  assert.match(first.text, /==UserScript==/);
  assert.ok(first.text.includes(TOKEN) && first.text.includes(`127.0.0.1:${PORT}`));
  assert.equal((await request('GET', p)).status, 403, 'pair code is single use');
});

test('no active task on host: loader stays invisible', async () => {
  const b = makeBrowser('https://unrelated.example/', srv.renderLoader({ port: PORT, token: TOKEN }), {});
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(b.body.children.length, 0);
  b.close();
});

test('dry-run replay: steps, redaction, SPA rerun, reload on edit, stop', async () => {
  const out = await cli('task', 'new', 'trust-demo', '--host', 'npmjs.example');
  assert.match(out, /dry-run/);
  const meta = lib.readTask('trust-demo');
  assert.equal(meta.pane.tmux, '%42');
  assert.equal(meta.dryRun, true);
  // Mirrors the real failure: after the last package the script read an
  // undefined name and navigated to package/undefined.
  fs.writeFileSync(lib.scriptPath('trust-demo'), `
    const pkg = location.pathname.split('/')[2];
    monkey.step('open settings', { pkg });
    monkey.assert(pkg && pkg !== 'undefined', 'package name present', { pkg });
    const input = await monkey.waitFor('#repo');
    input.value = 'owner/' + pkg;
    monkey.log('filled', { field: input, pw: document.querySelector('#pw'), token: 'npm_abcdefghijklmnopqrstuvwxyz' });
    await monkey.submit('#save', 'add trusted publisher');
    return 'done:' + pkg;
  `);
  const dom = { '#repo': new El('input', { id: 'repo', value: '' }), '#pw': new El('input', { type: 'password', value: 'hunter2' }), '#save': new El('button', { textContent: 'Save' }) };
  const b = makeBrowser('https://www.npmjs.example/package/alpha/access', srv.renderLoader({ port: PORT, token: TOKEN }), dom);

  await waitUntil(() => types('trust-demo').includes('run.end'), 'first run end');
  const ev = events('trust-demo');
  const v1 = lib.scriptVersion('trust-demo');
  assert.ok(ev.some((e) => e.type === 'script.loaded' && e.data.version === v1));
  assert.ok(ev.some((e) => e.type === 'dry_run.skip'));
  assert.equal(dom['#save'].clicks, 0, 'dry-run never clicks submit');
  const logged = ev.find((e) => e.type === 'log');
  assert.equal(logged.data.data.pw.value, undefined, 'password value not reported');
  assert.equal(logged.data.data.token, '[redacted]');
  assert.equal(logged.data.data.field.value, 'owner/alpha');
  assert.ok(!fs.readFileSync(path.join(STATE, 'trust-demo', 'events.jsonl'), 'utf8').includes('hunter2'));
  assert.ok(b.panelButtons().some((x) => x.textContent === '停止'), 'panel has stop');

  // SPA navigation to the bad URL: rerun happens, and the assert fails visibly in events.
  b.navigate('/package/undefined/access', 'bad');
  await waitUntil(() => events('trust-demo').some((e) => e.type === 'assert' && !e.data.ok), 'failing assert after route');
  assert.ok(types('trust-demo').includes('route'));

  // Agent edits the script: the browser reloads it without a page reload.
  fs.appendFileSync(lib.scriptPath('trust-demo'), '\n// v2\n');
  const v2 = lib.scriptVersion('trust-demo');
  assert.notEqual(v1, v2);
  await waitUntil(() => events('trust-demo').some((e) => e.type === 'run.start' && e.version === v2), 'run on v2');
  assert.match(await cli('task', 'status', 'trust-demo'), /browser up to date/);

  // CLI renders a readable line per event.
  const text = await cli('events', 'trust-demo');
  assert.match(text, /assert\s+FAIL package name present/);

  await cli('task', 'stop', 'trust-demo');
  await waitUntil(() => types('trust-demo').includes('task.detached'), 'detach after stop');
  assert.equal(b.body.children.length, 0, 'panel removed');
  b.close();
});

test('live mode: confirm gates submit, once guard blocks a second submit', async () => {
  await cli('task', 'new', 'live-demo', '--host', 'live.example', '--live');
  fs.writeFileSync(lib.scriptPath('live-demo'), `
    await monkey.submit('#save', 'save', 'save-key');
    await monkey.submit('#save', 'save', 'save-key');
  `);
  const dom = { '#save': new El('button') };
  const b = makeBrowser('https://live.example/x', srv.renderLoader({ port: PORT, token: TOKEN }), dom);
  const clickButton = async (label) => {
    const btn = await waitUntil(() => b.panelButtons().find((x) => x.textContent === label), `${label} button`);
    btn.click();
  };
  await clickButton('确认');
  await waitUntil(() => types('live-demo').includes('submit'), 'submit');
  await clickButton('确认');
  await waitUntil(() => types('live-demo').includes('guard.blocked'), 'guard');
  assert.equal(dom['#save'].clicks, 1);

  // Panel stop marks the task stopped server-side too.
  await clickButton('停止');
  await waitUntil(() => lib.readTask('live-demo').status === 'stopped', 'stopped by panel');
  assert.equal(lib.readTask('live-demo').stopped_by, 'panel');
  b.close();
});

test('server redacts even if the client does not', async () => {
  await cli('task', 'new', 'raw-demo', '--host', 'raw.example');
  const r = await request('POST', '/__agent/events', {
    headers: { 'x-monkey-token': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ task: 'raw-demo', events: [{ type: 'state', data: { cookie: 'sid=1', note: 'Bearer eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.c2lnbmF0dXJlMTIz' } }] }),
  });
  assert.equal(r.status, 200);
  const e = events('raw-demo').find((x) => x.type === 'state');
  assert.equal(e.data.cookie, '[redacted]');
  assert.equal(e.data.note, 'Bearer [redacted]');
  const seqs = events('raw-demo').map((x) => x.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  assert.equal(new Set(seqs).size, seqs.length);
});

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
// Sandbox the attention state so the badge tests never touch the live file,
// journal, snapshots or runtime log (children inherit this env).
const ATTN = fs.mkdtempSync(path.join(os.tmpdir(), 'monkey-attn-'));
Object.assign(process.env, {
  WEZDECK_ATTENTION_STATE_PATH: path.join(ATTN, 'attention.json'),
  WEZTERM_ATTENTION_LOCK_FILE: path.join(ATTN, 'attention.lock'),
  WEZTERM_ATTENTION_JOURNAL: '0',
  WEZTERM_ATTENTION_SNAPSHOT: '0',
  WEZTERM_RUNTIME_LOG_FILE: path.join(ATTN, 'runtime.log'),
});

// Never open a real browser from tests: the stub records the URL it was given.
const OPENED = path.join(ATTN, 'opened.txt');
const OPENER = path.join(ATTN, 'opener.sh');
fs.writeFileSync(OPENER, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${OPENED}'\n`, { mode: 0o755 });
process.env.WEZDECK_MONKEY_OPENER = OPENER;
const opened = () => (fs.existsSync(OPENED) ? fs.readFileSync(OPENED, 'utf8').trim().split('\n') : []);

let server;
let PORT;
let TOKEN;
let lib;
let srv;

// Async on purpose: a sync exec would block this process, and with it the
// in-process service the CLI is talking to.
async function cli(...args) {
  const env = typeof args[args.length - 1] === 'object' ? args.pop() : {};
  const { stdout } = await promisify(execFile)(process.execPath, [CLI, ...args], {
    env: { ...process.env, WEZDECK_MONKEY_PORT: String(PORT), TMUX_PANE: '%42', TMUX: '', ...env },
    encoding: 'utf8',
  });
  return stdout;
}

// Like cli() but resolves with the exit code instead of throwing.
async function cliStatus(...args) {
  try {
    return { code: 0, stdout: await cli(...args), stderr: '' };
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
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

// csp: 'none' | 'no-eval' (new Function throws, like github.com) | 'no-inject' (inline scripts blocked too).
function makeBrowser(href, loaderSource, dom, domAll = {}, csp = 'none') {
  const body = new El('body');
  const loc = new URL(href);
  const assigned = [];
  const location = {
    get href() { return loc.href; }, get pathname() { return loc.pathname; }, get hostname() { return loc.hostname; },
    assign(u) { assigned.push(u); },
  };
  const document = {
    title: 'start',
    body,
    documentElement: body,
    createElement: (t) => new El(t),
    querySelector: (sel) => dom[sel] || null,
    querySelectorAll: (sel) => domAll[sel] || [],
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
  // The page's own world, apart from the loader's: with grants, Tampermonkey
  // gives the loader a sandboxed `window`, so only unsafeWindow reaches here.
  const errorListeners = new Set();
  const injected = [];
  const page = vm.createContext({
    document, location, console, setTimeout, clearTimeout,
    addEventListener: (t, fn) => { if (t === 'error') errorListeners.add(fn); },
    removeEventListener: (t, fn) => { if (t === 'error') errorListeners.delete(fn); },
  });
  vm.runInContext('globalThis.window = globalThis', page);
  const pageWindow = vm.runInContext('globalThis', page);
  const GM_addElement = (tag, props) => {
    const el = body.appendChild(new El(tag, props));
    injected.push(props.textContent);
    if (csp === 'no-inject') return el;
    try {
      vm.runInContext(props.textContent, page);
    } catch (error) {
      for (const fn of [...errorListeners]) fn({ message: `Uncaught ${error}`, error });
    }
    return el;
  };
  const ctx = vm.createContext({
    GM_addElement, unsafeWindow: pageWindow, crypto: globalThis.crypto,
    document, location, GM_xmlhttpRequest,
    GM_getValue: (k, d) => (store.has(k) ? store.get(k) : d),
    GM_setValue: (k, v) => store.set(k, v),
    setTimeout, clearTimeout, AbortController, URL, console,
    setInterval: (fn, ms) => { const t = setInterval(fn, ms); timers.add(t); return t; },
  });
  if (csp !== 'none') vm.runInContext("Function = function () { globalThis.evalTries = (globalThis.evalTries || 0) + 1; throw new EvalError('unsafe-eval is not an allowed source of script'); }", ctx);
  vm.runInContext(loaderSource, ctx);
  return {
    injected, pageWindow, errorListeners, evalTries: () => ctx.evalTries || 0,
    document, body, store, assigned,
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
  fs.rmSync(ATTN, { recursive: true, force: true });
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

test('pair opens the install page; --no-open only prints it', async () => {
  const before = opened().length;
  const url = (await cli('pair')).trim();
  assert.deepEqual(opened().slice(before), [url]);
  await cli('pair', '--no-open');
  assert.equal(opened().length, before + 1);
});

test('open: waits for the page to report back; refuses hosts off the allowlist', async () => {
  await cli('task', 'new', 'open-t', '--host', 'open.example');
  const off = await cliStatus('open', 'open-t', 'https://evil.example/');
  assert.equal(off.code, 2);
  assert.match(off.stderr, /not in the task allowlist/);
  assert.ok(!opened().includes('https://evil.example/'), 'refused URL is never opened');

  const idle = await cliStatus('open', 'open-t', '--timeout', '1');
  assert.equal(idle.code, 1);
  assert.match(idle.stderr, /no page reported back/);
  assert.equal(opened().at(-1), 'https://open.example/', 'defaults to the first host');

  const pending = cliStatus('open', 'open-t', 'https://open.example/a', '--timeout', '10');
  const t0 = Date.now();
  while (opened().at(-1) !== 'https://open.example/a' && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
  const post = await request('POST', '/__agent/events', {
    headers: { 'x-monkey-token': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ task: 'open-t', events: [{ type: 'run.start', url: 'https://open.example/a', data: {} }] }),
  });
  assert.equal(post.status, 200, post.text);
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /attached: https:\/\/open\.example\/a/);

  // The loader's page-load probe counts before any run event arrives.
  const viaProbe = cliStatus('open', 'open-t', 'https://open.example/b', '--timeout', '10');
  const t1 = Date.now();
  while (opened().at(-1) !== 'https://open.example/b' && Date.now() - t1 < 5000) await new Promise((r) => setTimeout(r, 50));
  await request('GET', '/__agent/active?url=https://open.example/b', { headers: { 'x-monkey-token': TOKEN, 'x-monkey-loader': lib.loaderVersion() } });
  const r2 = await viaProbe;
  assert.equal(r2.code, 0, r2.stderr);
  assert.match(r2.stdout, /attached: open\.example \(loader v\d+\)/);
  await cli('task', 'stop', 'open-t');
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

test('strict CSP: falls back to injection, keeps it across SPA rerun and reload on edit', async () => {
  await cli('task', 'new', 'csp-demo', '--host', 'csp.example');
  fs.writeFileSync(lib.scriptPath('csp-demo'), "monkey.step('one', { path: location.pathname }); await monkey.sleep(1); return 'ok';");
  const b = makeBrowser('https://csp.example/a', srv.renderLoader({ port: PORT, token: TOKEN }), {}, {}, 'no-eval');
  const starts = () => events('csp-demo').filter((e) => e.type === 'run.start');
  await waitUntil(() => types('csp-demo').includes('run.end'), 'injected run end');
  assert.equal(starts()[0].data.exec, 'inject');
  assert.equal(events('csp-demo').find((e) => e.type === 'run.end').data.result, 'ok');
  assert.ok(events('csp-demo').some((e) => e.type === 'step' && e.data.data.path === '/a'));

  b.navigate('/b', 'b');
  await waitUntil(() => events('csp-demo').some((e) => e.type === 'step' && e.data.data.path === '/b'), 'SPA rerun');
  fs.writeFileSync(lib.scriptPath('csp-demo'), "monkey.step('two');");
  const v2 = lib.scriptVersion('csp-demo');
  await waitUntil(() => starts().some((e) => e.version === v2 && e.data.exec === 'inject'), 'v2 injected');
  assert.equal(b.evalTries(), 1, 'eval is not retried on this page');
  assert.equal(types('csp-demo').filter((t) => t === 'loader.eval_blocked').length, 1);

  // A parse error is the script's fault, not a blocked loader, and the next edit recovers.
  fs.writeFileSync(lib.scriptPath('csp-demo'), 'const = 1;');
  const bad = await waitUntil(() => events('csp-demo').find((e) => e.type === 'script.syntax_error'), 'syntax error');
  assert.match(bad.data.error, /SyntaxError/);
  fs.writeFileSync(lib.scriptPath('csp-demo'), "monkey.step('three');");
  await waitUntil(() => events('csp-demo').some((e) => e.type === 'step' && e.data.name === 'three'), 'recovers');
  assert.ok(!types('csp-demo').includes('loader.inject_blocked'));

  // Nothing secret in page-readable text, nothing left behind in the page.
  assert.ok(b.injected.length >= 5);
  for (const text of b.injected) assert.ok(!text.includes(TOKEN) && !/GM_|x-monkey-token/.test(text));
  assert.equal(new Set(b.injected.map((t) => t.match(/__wm_\w+/)[0])).size, b.injected.length, 'bridge name is one-shot');
  assert.deepEqual(Object.getOwnPropertyNames(b.pageWindow).filter((k) => k.startsWith('__wm_')), []);
  assert.equal(b.errorListeners.size, 0);
  assert.equal(b.body.children.filter((e) => e.tagName === 'SCRIPT').length, 0);
  await cli('task', 'stop', 'csp-demo');
  b.close();
});

test('strict CSP: injection blocked too is reported, and nothing runs', async () => {
  await cli('task', 'new', 'csp-hard', '--host', 'hard.example');
  const b = makeBrowser('https://hard.example/a', srv.renderLoader({ port: PORT, token: TOKEN }), {}, {}, 'no-inject');
  await waitUntil(() => types('csp-hard').includes('loader.inject_blocked'), 'inject_blocked');
  assert.ok(types('csp-hard').includes('loader.eval_blocked'));
  assert.ok(!types('csp-hard').includes('run.start'));
  assert.deepEqual(Object.getOwnPropertyNames(b.pageWindow).filter((k) => k.startsWith('__wm_')), []);
  await cli('task', 'stop', 'csp-hard');
  b.close();
});

test('eval path is kept where allowed; its syntax errors are reported', async () => {
  await cli('task', 'new', 'csp-free', '--host', 'free.example');
  fs.writeFileSync(lib.scriptPath('csp-free'), "monkey.step('x');");
  const b = makeBrowser('https://free.example/a', srv.renderLoader({ port: PORT, token: TOKEN }), {});
  const start = await waitUntil(() => events('csp-free').find((e) => e.type === 'run.start'), 'start');
  assert.equal(start.data.exec, 'eval');
  fs.writeFileSync(lib.scriptPath('csp-free'), 'const = 1;');
  await waitUntil(() => types('csp-free').includes('script.syntax_error'), 'syntax error');
  assert.equal(b.injected.length, 0);
  await cli('task', 'stop', 'csp-free');
  b.close();
});

test('doctor: an older installed loader asks for pairing again', async () => {
  const want = lib.loaderVersion();
  const src = srv.renderLoader({ port: PORT, token: TOKEN });
  assert.ok(src.includes(`LOADER_VERSION = '${want}'`), '@version and LOADER_VERSION agree');
  const seen = (v) => request('GET', '/__agent/active?url=https://none.example/', { headers: { 'x-monkey-token': TOKEN, 'x-monkey-loader': v } });
  await seen('1');
  const old = await cliStatus('doctor');
  assert.equal(old.code, 1);
  assert.match(old.stdout, /FAIL loader version v1 \(repo v\d+\)\n.*wezdeck monkey pair/);
  await seen(want);
  const ok = await cliStatus('doctor');
  assert.equal(ok.code, 0, ok.stdout);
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

test('command channel: snapshot is redacted, navigate stays on the allowlist, no eval', async () => {
  await cli('task', 'new', 'cmd-demo', '--host', 'cmd.example');
  fs.writeFileSync(lib.scriptPath('cmd-demo'), "monkey.step('idle');");
  const pw = new El('input', { type: 'password', name: 'pw', value: 'hunter2', placeholder: 'Password' });
  const user = new El('input', { type: 'text', name: 'user', value: 'alice@example.com' });
  const hidden = new El('input', { type: 'hidden', name: 'csrf', value: 'secret-csrf' });
  const save = new El('button', { textContent: 'Save' });
  const domAll = {
    'h1,h2,h3': [new El('h1', { textContent: 'Package settings' })],
    'input,select,textarea,button': [user, pw, hidden, save],
    'a[href]': [new El('a', { textContent: 'Docs', href: 'https://cmd.example/docs' })],
  };
  const b = makeBrowser('https://cmd.example/a', srv.renderLoader({ port: PORT, token: TOKEN }), {}, domAll);
  b.body.innerText = 'Welcome\n\n  key npm_abcdefghijklmnopqrstuvwxyz here \nbye';
  b.document.title = 'Settings';
  await waitUntil(() => types('cmd-demo').includes('run.end'), 'idle run');

  const snap = JSON.parse(await cli('cmd', 'cmd-demo', 'snapshot', '--json'));
  assert.equal(snap.ok, true);
  const r = snap.result;
  assert.equal(r.title, 'Settings');
  assert.equal(r.url, 'https://cmd.example/a');
  assert.deepEqual(r.headings, [{ level: 1, text: 'Package settings' }]);
  assert.deepEqual(r.fields.map((f) => f.name || f.label), ['user', 'pw', 'Save'], 'hidden inputs skipped');
  assert.ok(r.fields.every((f) => !('value' in f)), 'no field values');
  assert.deepEqual(r.text, ['Welcome', 'key [redacted] here', 'bye']);
  const log = fs.readFileSync(lib.eventsPath('cmd-demo'), 'utf8');
  for (const leak of ['hunter2', 'alice@example.com', 'secret-csrf', 'npm_abcdef']) assert.ok(!log.includes(leak), `event log leaks ${leak}`);
  assert.match(await cli('cmd', 'cmd-demo', 'snapshot'), /Settings\nhttps:\/\/cmd\.example\/a[\s\S]*h1 Package settings/);

  // CLI refuses an off-allowlist host before queueing.
  const off = await cliStatus('cmd', 'cmd-demo', 'navigate', 'https://evil.example/');
  assert.equal(off.code, 2);
  assert.match(off.stderr, /not in the task allowlist/);
  assert.ok(events('cmd-demo').some((e) => e.type === 'cmd.rejected' && e.data.by === 'cli'));

  // A command file written behind the CLI's back is checked again by the service.
  const bad = lib.queueCommand('cmd-demo', { name: 'navigate', url: 'javascript:alert(1)' });
  const evil = lib.queueCommand('cmd-demo', { name: 'eval', code: '1' });
  await waitUntil(() => [bad.id, evil.id].every((id) => events('cmd-demo').some((e) => e.type === 'cmd.rejected' && e.data.id === id && e.data.by === 'service')), 'service rejects');
  assert.deepEqual(lib.pendingCommands('cmd-demo'), []);

  const nav = await cli('cmd', 'cmd-demo', 'navigate', 'https://www.cmd.example/next');
  assert.match(nav, /navigating to https:\/\/www\.cmd\.example\/next/);
  await waitUntil(() => b.assigned.length === 1, 'location.assign');
  assert.equal(b.assigned[0], 'https://www.cmd.example/next');
  await cli('task', 'stop', 'cmd-demo');
  b.close();
});

test('command channel: no browser attached times out and withdraws the command', async () => {
  await cli('task', 'new', 'cmd-idle', '--host', 'idle.example');
  const r = await cliStatus('cmd', 'cmd-idle', 'snapshot', '--timeout', '1');
  assert.equal(r.code, 1);
  assert.match(r.stderr, /no browser picked it up/);
  assert.deepEqual(lib.pendingCommands('cmd-idle'), []);
  assert.ok(types('cmd-idle').includes('cmd.timeout'));
  await cli('task', 'stop', 'cmd-idle');
});

// ---- attention badge ----
const SOCK = '/tmp/tmux-test/default';
const attn = () => JSON.parse(fs.readFileSync(process.env.WEZDECK_ATTENTION_STATE_PATH, 'utf8')).entries;
function seedAttention(status = 'running') {
  fs.writeFileSync(process.env.WEZDECK_ATTENTION_STATE_PATH, `${JSON.stringify({
    version: 1, rev: 1, recent: [],
    entries: { s1: { session_id: 's1', status, reason: '', tmux_socket: SOCK, tmux_session: 'work', tmux_window: '@1', tmux_pane: '%42', wezterm_pane_id: '7', git_branch: 'main', ts: Date.now() } },
  })}\n`);
}
const libsh = path.join(REPO, 'scripts/runtime/attention-state-lib.sh');
// What the agent's own PreToolUse / PostToolUse and Stop hooks end up calling.
const agentToolHook = () => promisify(execFile)('bash', ['-c', `. '${libsh}'; attention_state_transition_to_running s1 7 '${SOCK}' work @1 %42 main; true`]);
const agentStop = () => promisify(execFile)('bash', ['-c', `. '${libsh}'; attention_state_upsert s1 7 '${SOCK}' work @1 %42 done end_turn main`]);
const helper = (...a) => promisify(execFile)(path.join(REPO, 'scripts/runtime/monkey/attention.sh'), a, { encoding: 'utf8' }).then((r) => r.stdout.trim());
const attentionOutcomes = (task) => events(task).filter((e) => e.type === 'attention').map((e) => `${e.data.action}:${e.data.outcome}`);

test('attention: wait_human raises monkey_human on the agent entry; tool hooks keep it; human_done clears it', async () => {
  seedAttention('running');
  await cli('task', 'new', 'attn-demo', '--host', 'attn.example', { TMUX: `${SOCK},123,0` });
  assert.equal(lib.readTask('attn-demo').pane.tmux_socket, SOCK);
  fs.writeFileSync(lib.scriptPath('attn-demo'), `
    await monkey.waitHuman('touch the security key');
    const ok = await monkey.confirm('save?');
    monkey.log('answered', { ok });
  `);
  const b = makeBrowser('https://attn.example/', srv.renderLoader({ port: PORT, token: TOKEN }), {});
  const click = async (label) => (await waitUntil(() => b.panelButtons().find((x) => x.textContent === label), label)).click();

  await waitUntil(() => attentionOutcomes('attn-demo').includes('set:set'), 'badge set');
  let e = attn().s1;
  assert.equal(e.status, 'waiting');
  assert.equal(e.waiting_kind, 'monkey_human');
  assert.match(e.reason, /touch the security key/);
  assert.equal(Object.keys(attn()).length, 1, 'no second entry on the pane');

  await agentToolHook();
  assert.equal(attn().s1.status, 'waiting', 'agent tool hooks do not clear it');

  await click('我已完成');
  await waitUntil(() => attentionOutcomes('attn-demo').includes('clear:cleared'), 'badge cleared');
  e = attn().s1;
  assert.equal(e.status, 'running');
  assert.equal(e.waiting_kind, undefined);

  // confirm.ask raises it again; the agent's Stop still wins, and the later clear leaves done alone.
  await waitUntil(() => attentionOutcomes('attn-demo').filter((x) => x === 'set:set').length === 2, 'second set');
  await agentStop();
  assert.equal(attn().s1.status, 'done');
  await click('确认');
  await waitUntil(() => attentionOutcomes('attn-demo').includes('clear:not_monkey'), 'clear after stop');
  assert.equal(attn().s1.status, 'done');
  await cli('task', 'stop', 'attn-demo');
  b.close();
});

test('attention: task stop clears a raised badge; helper outcomes for edge cases', async () => {
  seedAttention('running');
  await cli('task', 'new', 'attn-stop', '--host', 'stop.example', { TMUX: `${SOCK},123,0` });
  fs.writeFileSync(lib.scriptPath('attn-stop'), "await monkey.waitHuman('log in');");
  const b = makeBrowser('https://stop.example/', srv.renderLoader({ port: PORT, token: TOKEN }), {});
  await waitUntil(() => attn().s1.status === 'waiting', 'waiting');
  await cli('task', 'stop', 'attn-stop');
  await waitUntil(() => attn().s1.status === 'running', 'cleared by stop');
  b.close();

  assert.equal(await helper('set', SOCK, '%99', 'x'), 'miss');
  assert.equal(await helper('set', '/other/socket', '%42', 'x'), 'miss', 'pane ids are per tmux server');
  seedAttention('done');
  assert.equal(await helper('set', SOCK, '%42', 'x'), 'not_running');
  assert.equal(attn().s1.status, 'done');
  seedAttention('running');
  assert.equal(await helper('clear', SOCK, '%42'), 'not_monkey');
  // A task made outside tmux has no pane: the service records that instead of guessing.
  await cli('task', 'new', 'attn-nopane', '--host', 'nopane.example', { TMUX_PANE: '' });
  assert.equal(await lib.runAttention(lib.readTask('attn-nopane'), 'set', 'x'), 'no_pane');
  await cli('task', 'stop', 'attn-nopane');
});

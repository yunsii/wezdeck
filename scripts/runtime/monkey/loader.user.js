// ==UserScript==
// @name         wezdeck monkey-dev loader
// @namespace    wezdeck
// @version      3
// @description  Runs the active wezdeck monkey task on allowlisted hosts and reports events to the local service.
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addElement
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-idle
// @noframes
// ==/UserScript==

// Everything stays inside this IIFE: a top-level const would be a global
// binding a page could read if this file were ever loaded as a page script.
(function monkeyLoader() {
  'use strict';
  const BASE = 'http://127.0.0.1:__MONKEY_PORT__';
  const TOKEN = '__MONKEY_TOKEN__';
  const LOADER_VERSION = '3';

  function api(method, path, body, timeout = 10000) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method,
        url: BASE + path,
        timeout,
        headers: { 'content-type': 'application/json', 'x-monkey-token': TOKEN, 'x-monkey-loader': LOADER_VERSION },
        data: body ? JSON.stringify(body) : undefined,
        onload: (r) => {
          let json = null;
          try { json = JSON.parse(r.responseText); } catch (_) {}
          if (r.status >= 200 && r.status < 300) resolve(json);
          else reject(new Error(`monkey-dev ${path} -> ${r.status} ${json && json.error ? json.error : ''}`));
        },
        onerror: () => reject(new Error(`monkey-dev ${path} unreachable`)),
        ontimeout: () => reject(new Error(`monkey-dev ${path} timeout`)),
      });
    });
  }

  const SECRET_KEY_RE = /pass(word|wd)?|secret|token|cookie|authori[sz]ation|otp|credential|session[-_]?id|api[-_]?key/i;
  const SECRET_VALUE_RES = [/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, /\b(npm_|ghp_|gho_|ghs_|ghu_|github_pat_|sk-)[A-Za-z0-9_-]{16,}/g];
  function describeElement(el) {
    const out = { tag: String(el.tagName || '').toLowerCase() };
    for (const k of ['id', 'name', 'type']) if (el[k]) out[k] = String(el[k]);
    const text = (el.textContent || '').trim();
    if (text && out.tag !== 'input') out.text = text.slice(0, 80);
    if ('value' in el && out.type !== 'password' && !SECRET_KEY_RE.test(`${out.name || ''} ${out.id || ''}`)) out.value = el.value;
    return out;
  }
  function redact(value, depth = 0) {
    if (depth > 6) return '[depth]';
    if (typeof value === 'string') {
      let s = value;
      for (const re of SECRET_VALUE_RES) s = s.replace(re, '[redacted]');
      return s.length > 2000 ? `${s.slice(0, 2000)}…[${s.length} chars]` : s;
    }
    if (value && typeof value === 'object' && typeof value.nodeType === 'number') return describeElement(value);
    if (Array.isArray(value)) return value.slice(0, 100).map((v) => redact(v, depth + 1));
    if (value instanceof Error) return { error: String(value.message || value), stack: String(value.stack || '').slice(0, 1500) };
    if (value && typeof value === 'object') {
      const out = {};
      for (const k of Object.keys(value)) out[k] = SECRET_KEY_RE.test(k) ? '[redacted]' : redact(value[k], depth + 1);
      return out;
    }
    return value;
  }

  // ---- fixed commands from `wezdeck monkey cmd` (no eval) ----
  function hostAllowed(hostname) {
    const h = String(hostname || '').toLowerCase();
    return !!active && (active.hosts || []).some((rule) => h === rule || h.endsWith(`.${rule}`));
  }
  function fieldLabel(el) {
    const label = el.labels && el.labels[0] ? el.labels[0].textContent : '';
    return String(el.getAttribute && el.getAttribute('aria-label') || label || el.placeholder || '').trim().slice(0, 80);
  }
  // Readable page summary. Never includes field values or cookies; text is
  // innerText (form values are not part of it) and goes through redact().
  function snapshot() {
    const all = (sel, n) => Array.from(document.querySelectorAll(sel)).slice(0, n);
    const lines = String((document.body && document.body.innerText) || '').split('\n').map((l) => l.trim()).filter(Boolean);
    return {
      url: location.href,
      title: document.title,
      headings: all('h1,h2,h3', 30).map((h) => ({ level: Number(String(h.tagName).slice(1)), text: String(h.textContent || '').trim().slice(0, 120) })),
      fields: all('input,select,textarea,button', 60).filter((el) => el.type !== 'hidden').map((el) => {
        const f = { tag: String(el.tagName).toLowerCase() };
        for (const k of ['type', 'name', 'id']) if (el[k]) f[k] = String(el[k]);
        const label = f.tag === 'button' ? String(el.textContent || '').trim().slice(0, 80) : fieldLabel(el);
        if (label) f.label = label;
        if (el.disabled) f.disabled = true;
        return f;
      }),
      links: all('a[href]', 50).map((a) => ({ text: String(a.textContent || '').trim().slice(0, 80), href: String(a.href) })),
      text_lines: lines.length,
      text: lines.slice(0, 100),
    };
  }
  async function runCommand(cmd) {
    const base = { id: cmd.id, name: cmd.name };
    try {
      if (cmd.name === 'snapshot') {
        emit('cmd.result', { ...base, ok: true, result: snapshot() });
      } else if (cmd.name === 'navigate') {
        let u = null;
        try { u = new URL(cmd.url); } catch (_) {}
        if (!u || !/^https?:$/.test(u.protocol) || !hostAllowed(u.hostname)) {
          emit('cmd.rejected', { ...base, error: 'host not in task allowlist', by: 'loader' });
          return;
        }
        emit('cmd.result', { ...base, ok: true, result: { url: u.href, from: location.href } });
        await flush();
        location.assign(u.href);
      } else {
        emit('cmd.rejected', { ...base, error: 'unknown command', by: 'loader' });
      }
    } catch (err) {
      emit('cmd.rejected', { ...base, error: String(err && err.message || err), by: 'loader' });
    }
  }

  let active = null; // { task, version, dryRun, epoch, hosts, source }
  let runSeq = 0;
  let current = null; // { id, controller }
  let queue = [];
  let flushTimer = null;

  function emit(type, data, run) {
    if (!active) return;
    queue.push({ ts: new Date().toISOString(), type, data: redact(data), run: run ?? (current && current.id), url: location.href, version: active.version });
    if (!flushTimer) flushTimer = setTimeout(flush, 150);
  }
  function flush() {
    flushTimer = null;
    if (!active || !queue.length) return Promise.resolve();
    const batch = queue;
    queue = [];
    return api('POST', '/__agent/events', { task: active.task, version: active.version, events: batch }).catch(() => {
      // Keep the newest events if the service is briefly down; drop the rest.
      queue = batch.slice(-200).concat(queue);
    });
  }

  // ---- panel (shadow DOM so page CSS cannot touch it) ----
  let panel = null;
  function ensurePanel() {
    if (panel) return panel;
    const host = document.createElement('div');
    host.setAttribute('data-wezdeck-monkey', '');
    const root = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;max-width:340px;font:12px/1.4 system-ui,sans-serif;background:#111;color:#eee;padding:8px 10px;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.4)';
    const title = document.createElement('div');
    const status = document.createElement('div');
    status.style.cssText = 'opacity:.85;margin-top:2px;word-break:break-word';
    const actions = document.createElement('div');
    actions.style.cssText = 'margin-top:6px;display:flex;gap:6px;flex-wrap:wrap';
    const stop = button('停止', () => stopFromPanel());
    box.appendChild(title);
    box.appendChild(status);
    box.appendChild(actions);
    box.appendChild(stop);
    root.appendChild(box);
    (document.body || document.documentElement).appendChild(host);
    panel = { host, title, status, actions };
    return panel;
  }
  function button(label, onClick) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'margin-top:6px;margin-right:6px;font:inherit;padding:2px 8px;border-radius:4px;border:0;cursor:pointer';
    b.addEventListener('click', onClick);
    return b;
  }
  function renderTitle() {
    if (!active) return;
    ensurePanel().title.textContent = `monkey · ${active.task} · v${active.version}${active.dryRun ? ' · 演练' : ' · 实操'}`;
  }
  function setStatus(text) {
    if (active) ensurePanel().status.textContent = text;
  }
  function removePanel() {
    if (panel) panel.host.remove();
    panel = null;
  }
  // Shows buttons and resolves with the clicked value; aborting the run clears them.
  function ask(text, choices, signal) {
    const p = ensurePanel();
    setStatus(text);
    return new Promise((resolve, reject) => {
      const buttons = choices.map(([label, value]) => button(label, () => { clear(); resolve(value); }));
      const clear = () => { for (const b of buttons) b.remove(); };
      for (const b of buttons) p.actions.appendChild(b);
      signal.addEventListener('abort', () => { clear(); reject(abortError()); }, { once: true });
    });
  }
  function abortError() {
    const e = new Error('run aborted');
    e.name = 'AbortError';
    return e;
  }

  // ---- task SDK ----
  function makeSdk(run) {
    const { signal } = run.controller;
    const live = () => { if (signal.aborted) throw abortError(); };
    const onceKey = (key) => `once:${active.task}:${active.epoch}:${key}`;
    const sdk = {
      task: active.task,
      version: active.version,
      dryRun: active.dryRun,
      run: run.id,
      signal,
      step(name, data) { live(); setStatus(`步骤：${name}`); emit('step', { name, ...(data ? { data } : {}) }, run.id); },
      log(message, data) { live(); emit('log', { message, ...(data !== undefined ? { data } : {}) }, run.id); },
      state(obj) { live(); emit('state', obj, run.id); },
      assert(cond, message, data) {
        live();
        emit('assert', { ok: !!cond, message, ...(data !== undefined ? { data } : {}) }, run.id);
        if (!cond) setStatus(`断言失败：${message}`);
        return !!cond;
      },
      async waitHuman(reason) {
        live();
        emit('wait_human', { reason }, run.id);
        await flush();
        await ask(`等你操作：${reason}`, [['我已完成', true]], signal);
        emit('human_done', { reason }, run.id);
      },
      async confirm(question) {
        live();
        emit('confirm.ask', { question }, run.id);
        await flush();
        const ok = await ask(`确认：${question}`, [['确认', true], ['取消', false]], signal);
        emit('confirm.answer', { question, ok }, run.id);
        return ok;
      },
      once(key, fn) {
        live();
        if (GM_getValue(onceKey(key), false)) {
          emit('guard.blocked', { key }, run.id);
          return false;
        }
        GM_setValue(onceKey(key), new Date().toISOString());
        fn();
        return true;
      },
      // Write actions go through here: dry-run only reports, live asks first and fires once.
      async submit(target, label, key) {
        live();
        const el = typeof target === 'string' ? document.querySelector(target) : target;
        if (!el) throw new Error(`submit target not found: ${label || target}`);
        if (active.dryRun) {
          emit('dry_run.skip', { label, target: el }, run.id);
          setStatus(`演练：跳过提交「${label}」`);
          return false;
        }
        if (!(await sdk.confirm(`提交「${label}」？`))) return false;
        return sdk.once(key || `submit:${label}:${location.pathname}`, () => {
          emit('submit', { label, target: el }, run.id);
          el.click();
        });
      },
      sleep(ms) {
        return new Promise((resolve, reject) => {
          const t = setTimeout(resolve, ms);
          signal.addEventListener('abort', () => { clearTimeout(t); reject(abortError()); }, { once: true });
        });
      },
      async waitFor(selectorOrFn, { timeout = 15000, interval = 200 } = {}) {
        const deadline = Date.now() + timeout;
        for (;;) {
          live();
          const found = typeof selectorOrFn === 'function' ? selectorOrFn() : document.querySelector(selectorOrFn);
          if (found) return found;
          if (Date.now() > deadline) {
            emit('wait.timeout', { what: String(selectorOrFn).slice(0, 200), timeout }, run.id);
            throw new Error(`waitFor timeout: ${String(selectorOrFn).slice(0, 200)}`);
          }
          await sdk.sleep(interval);
        }
      },
    };
    return sdk;
  }

  // ---- turning script text into a function ----
  // Tampermonkey runs this loader in the page's world by default, so a strict
  // page CSP (github.com) blocks `new Function`. GM_addElement inserts an inline
  // script from the extension side instead; see docs/monkey-dev.md#delivery-fetch-and-run-in-the-sandbox.
  let evalBlocked = false; // per page load: the page CSP cannot change under us
  const INJECT_TIMEOUT_MS = 1000;

  function tagged(type, err) {
    const e = err instanceof Error ? err : new Error(String(err));
    e.monkeyEvent = type;
    return e;
  }
  // Both paths evaluate in global scope and share this text, so a script behaves the same on either.
  const functionBody = (source) => `"use strict";return (async () => {\n${source}\n})();`;

  function injectCompile(source) {
    return new Promise((resolve, reject) => {
      // `window` is Tampermonkey's sandbox proxy; the injected script only sees the page's own window.
      const page = unsafeWindow;
      const key = `__wm_${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
      let el = null;
      let timer = null;
      const finish = (settle, value) => {
        clearTimeout(timer);
        delete page[key];
        page.removeEventListener('error', onError, true);
        if (el && el.remove) el.remove();
        settle(value);
      };
      // A parse error never reaches the caller; it only shows up as a window error event.
      const onError = (event) => {
        const text = String((event && event.message) || '');
        if ((event && event.error && event.error.name === 'SyntaxError') || /SyntaxError/.test(text)) finish(reject, tagged('script.syntax_error', text || event.error));
      };
      page.addEventListener('error', onError, true);
      Object.defineProperty(page, key, { configurable: true, enumerable: false, value: (fn) => finish(resolve, fn) });
      timer = setTimeout(() => finish(reject, tagged('loader.inject_blocked', 'injected script did not run (blocked by page CSP?)')), INJECT_TIMEOUT_MS);
      try {
        // Page code can read this text: never put the token or any GM_* handle in it.
        el = GM_addElement('script', { textContent: `window[${JSON.stringify(key)}](function (monkey) {${functionBody(source)}});` });
        // The script runs during insertion, so finish() may already have passed without an element to remove.
        if (el && el.remove && !page[key]) el.remove();
      } catch (err) {
        finish(reject, tagged('loader.inject_blocked', err));
      }
    });
  }

  async function compile(source, runId) {
    if (!evalBlocked) {
      try {
        return { exec: 'eval', fn: new Function('monkey', functionBody(source)) };
      } catch (err) {
        if (!err || err.name !== 'EvalError') throw tagged('script.syntax_error', err);
        evalBlocked = true;
        emit('loader.eval_blocked', { error: err.message, next: 'inject' }, runId);
      }
    }
    return { exec: 'inject', fn: await injectCompile(source) };
  }

  async function startRun(reason) {
    if (current) current.controller.abort();
    const run = { id: ++runSeq, controller: new AbortController() };
    current = run;
    let fn;
    let exec;
    try {
      // Task scripts are an async function body with `monkey` in scope.
      ({ fn, exec } = await compile(active.source, run.id));
    } catch (err) {
      if (current !== run) return;
      emit(err.monkeyEvent || 'loader.error', err, run.id);
      setStatus(`脚本无法执行：${err.message}`);
      return;
    }
    if (current !== run) return; // superseded or stopped while compiling: the newer run reports
    emit('run.start', { reason, exec, title: document.title }, run.id);
    try {
      const result = await fn(makeSdk(run));
      if (current === run) {
        emit('run.end', result === undefined ? null : { result }, run.id);
        setStatus('本轮已结束');
      }
    } catch (err) {
      if (err && err.name === 'AbortError') emit('run.aborted', { reason: 'superseded' }, run.id);
      else {
        emit('run.error', err, run.id);
        setStatus(`出错：${err && err.message}`);
      }
    }
  }

  async function loadScript() {
    const s = await api('GET', `/__agent/script?task=${encodeURIComponent(active.task)}`);
    active.version = s.version;
    active.source = s.source;
    renderTitle();
    emit('script.loaded', { version: s.version, loader: LOADER_VERSION });
  }

  function teardown(reason) {
    if (current) current.controller.abort();
    current = null;
    emit('task.detached', { reason });
    flush();
    active = null;
    removePanel();
  }

  async function stopFromPanel() {
    if (!active) return;
    const task = active.task;
    emit('task.stopped', { by: 'panel' });
    await flush();
    teardown('stopped from panel');
    try { await api('POST', '/__agent/stop', { task }); } catch (_) {}
  }

  // Long-poll for script edits ("改完自动重载") and stop/remove from the CLI.
  async function watchLoop() {
    while (active) {
      let s;
      try {
        s = await api('GET', `/__agent/wait?task=${encodeURIComponent(active.task)}&version=${active.version}&timeout=25000`, null, 30000);
      } catch (_) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      if (!active) return;
      if (s.status !== 'active') return teardown(`task ${s.status}`);
      if (s.cmd) await runCommand(s.cmd);
      if (s.version && s.version !== active.version) {
        try {
          await loadScript();
          startRun('script changed');
        } catch (err) {
          emit('loader.error', err);
        }
      }
    }
  }

  // SPA navigations do not reload userscripts; re-run when URL or title changes.
  function watchRoute() {
    let last = `${location.href}\n${document.title}`;
    let pending = null;
    setInterval(() => {
      if (!active) return;
      const now = `${location.href}\n${document.title}`;
      if (now === last) return;
      last = now;
      clearTimeout(pending);
      pending = setTimeout(() => {
        emit('route', { title: document.title });
        startRun('route changed');
      }, 300);
    }, 500);
  }

  async function main() {
    let res;
    try {
      res = await api('GET', `/__agent/active?url=${encodeURIComponent(location.href)}`);
    } catch (_) {
      return; // service down: stay invisible
    }
    if (!res || !res.task) return; // no task for this host: zero DOM, zero side effects
    active = { task: res.task, version: res.version, dryRun: res.dryRun, epoch: res.epoch, hosts: res.hosts || [], source: '' };
    emit('loader.attach', { loader: LOADER_VERSION, title: document.title });
    try {
      await loadScript();
    } catch (err) {
      emit('loader.error', err);
      return;
    }
    watchRoute();
    watchLoop();
    startRun('page load');
  }

  main();
})();

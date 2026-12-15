// ==UserScript==
// @name         wezdeck monkey-dev loader
// @namespace    wezdeck
// @version      1
// @description  Runs the active wezdeck monkey task on allowlisted hosts and reports events to the local service.
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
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
  const LOADER_VERSION = '1';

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

  let active = null; // { task, version, dryRun, epoch, source }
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

  async function startRun(reason) {
    if (current) current.controller.abort();
    const run = { id: ++runSeq, controller: new AbortController() };
    current = run;
    let fn;
    try {
      // Task scripts are an async function body with `monkey` in scope.
      fn = new Function('monkey', `"use strict";return (async () => {\n${active.source}\n})();`);
    } catch (err) {
      emit(err instanceof EvalError ? 'loader.eval_blocked' : 'script.syntax_error', err, run.id);
      setStatus(`脚本无法执行：${err.message}`);
      return;
    }
    emit('run.start', { reason, title: document.title }, run.id);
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
    active = { task: res.task, version: res.version, dryRun: res.dryRun, epoch: res.epoch, source: '' };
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

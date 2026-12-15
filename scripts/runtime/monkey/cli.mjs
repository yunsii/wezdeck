// `wezdeck monkey ...` — agent-side CLI for the monkey-dev service.
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendEvents, checkCommand, countEvents, dropCommand, hostMatches, listTasks, loaderVersion, normalizeHost, port, queueCommand,
  readEvents, readJson, readTask, runAttention, scriptPath, scriptVersion, serverDir, stateDir, taskDir,
  token, validTaskName, writeJson, writeTask,
} from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const USAGE = `Usage:
  wezdeck monkey server start|stop|status
  wezdeck monkey pair [--no-open]             print the one-time loader install URL and open it
  wezdeck monkey open NAME [URL] [--timeout SEC]  open a page of the task in the browser, wait until it attaches
  wezdeck monkey task new NAME --host HOST [--host HOST ...] [--live] [--script FILE]
  wezdeck monkey task list
  wezdeck monkey task status [NAME] [--json]
  wezdeck monkey task stop NAME
  wezdeck monkey events NAME [--follow] [--since SEQ] [--json]
  wezdeck monkey cmd NAME navigate URL [--timeout SEC]
  wezdeck monkey cmd NAME snapshot [--json] [--timeout SEC]
  wezdeck monkey doctor
Docs: docs/monkey-dev.md`;

const TEMPLATE = `// Task script: an async function body; \`monkey\` is the SDK (docs/monkey-dev.md).
// Saving this file reloads it in the browser; check the version in \`events\`.
monkey.step('start', { title: document.title });
monkey.assert(location.pathname !== '/', 'not on the home page');
`;

function die(msg, code = 1) {
  process.stderr.write(`wezdeck monkey: ${msg}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const pos = [];
  const opts = { host: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--host') opts.host.push(argv[++i]);
    else if (a === '--since' || a === '--script' || a === '--timeout') opts[a.slice(2)] = argv[++i];
    else if (a.startsWith('--')) opts[a.slice(2)] = true;
    else pos.push(a);
  }
  return { pos, opts };
}

const base = () => `http://127.0.0.1:${port()}`;

async function health() {
  try {
    const r = await fetch(`${base()}/__agent/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function serverStart({ quiet = false } = {}) {
  if (await health()) {
    if (!quiet) console.log(`running on ${base()}`);
    return;
  }
  fs.mkdirSync(serverDir(), { recursive: true, mode: 0o700 });
  const log = fs.openSync(path.join(serverDir(), 'server.log'), 'a');
  const child = spawn(process.execPath, [path.join(HERE, 'server.mjs')], { detached: true, stdio: ['ignore', log, log], env: process.env });
  child.unref();
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (await health()) {
      if (!quiet) console.log(`started on ${base()} (pid ${child.pid})`);
      return;
    }
  }
  die(`server did not come up; see ${path.join(serverDir(), 'server.log')}`);
}

async function serverStop() {
  const info = readJson(path.join(serverDir(), 'server.json'));
  if (!info || !pidAlive(info.pid)) return console.log('not running');
  process.kill(info.pid, 'SIGTERM');
  console.log(`stopped pid ${info.pid}`);
}

async function serverStatus() {
  const h = await health();
  const info = readJson(path.join(serverDir(), 'server.json'));
  console.log(h ? `running on ${base()} pid ${info ? info.pid : '?'} since ${info ? info.started : '?'}` : `not running (port ${port()})`);
  return !!h;
}

async function pair(opts = {}) {
  await serverStart({ quiet: true });
  token();
  const code = crypto.randomBytes(12).toString('hex');
  const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  writeJson(path.join(serverDir(), 'pair.json'), { code, expires });
  const url = `${base()}/__agent/pair/${code}/wezdeck-monkey.user.js`;
  console.log(url);
  if (opts['no-open']) {
    console.error('Open this URL once in the everyday browser (Tampermonkey shows an install page). Valid 10 minutes, single use.');
    return;
  }
  await openInBrowser(url);
  console.error('Opened the install page in the browser: the human confirms install/update in Tampermonkey. Valid 10 minutes, single use.');
  console.error('Then: wezdeck monkey open <task> (reloads a page so the new loader runs).');
}

// The page goes to the OS handler; we treat that browser as the one with
// Tampermonkey (single-browser setup), so no extra handshake beyond the
// loader's own events. WEZDECK_MONKEY_OPENER replaces it in tests.
function openInBrowser(url) {
  const opener = process.env.WEZDECK_MONKEY_OPENER;
  const [bin, args] = opener ? [opener, [url]] : ['bash', [path.join(HERE, '..', 'link-open.sh'), '--target', 'system', url]];
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => die(`could not open the browser: ${e.message}`));
    child.on('close', (code) => (code === 0 ? resolve() : die(`could not open the browser (exit ${code}): ${err.trim()}`)));
  });
}

// Open a page of the task and wait for the loader on it to report back.
async function openPage(name, arg, opts) {
  const task = readTask(name);
  if (!task) die(`no such task: ${name}`);
  if (task.status !== 'active') die(`task ${name} is ${task.status}`);
  const url = arg || `https://${task.hosts[0]}/`;
  const error = checkCommand(task, { name: 'navigate', url });
  if (error) die(error.replace(/^navigate/, 'open'), 2);
  const since = countEvents(name);
  const started = Date.now();
  await openInBrowser(url);
  // Measured 6–38 s from hand-off to the loader's first request: a browser in
  // the background delays loading the new tab.
  const wait = Number(opts.timeout) || 90;
  console.error(`opened ${url}; waiting up to ${wait}s for the page to attach`);
  const deadline = Date.now() + wait * 1000;
  for (;;) {
    // The loader asks /__agent/active on page load, before any run, and the
    // service records it in loader-seen.json; run events can arrive tens of
    // seconds later (batched, throttled in a background tab). Page-side events
    // (they carry the page URL; cmd.* do not) count too.
    const seen = readJson(path.join(serverDir(), 'loader-seen.json'));
    if (seen && Date.parse(seen.at) >= started - 1000 && hostMatches(seen.hostname || '', task.hosts)) {
      console.log(`attached: ${seen.hostname} (loader v${seen.loader_version || '?'})`);
      return;
    }
    const hit = readEvents(name, since).find((e) => e.url);
    if (hit) {
      console.log(`attached: ${hit.url} (loader v${(seen && seen.loader_version) || '?'}, first event ${hit.type})`);
      return;
    }
    if (Date.now() > deadline) {
      die(`opened ${url} but no page reported back in time; is the loader installed and current in that browser? (wezdeck monkey doctor)`, 1);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function taskNew(name, opts) {
  if (!validTaskName(name)) die('task name must match [a-z0-9][a-z0-9-]{0,47}');
  const hosts = opts.host.filter(Boolean).map(normalizeHost).filter(Boolean);
  if (!hosts.length) die('at least one --host is required (the allowlist the loader runs on)');
  const existing = readTask(name);
  if (existing && existing.status === 'active') die(`task ${name} is already active; stop it first`);
  fs.mkdirSync(taskDir(name), { recursive: true, mode: 0o700 });
  const meta = {
    name,
    hosts,
    dryRun: !opts.live,
    status: 'active',
    created: new Date().toISOString(),
    // waitHuman raises the attention badge of the agent that created the task.
    // Pane ids are per tmux server, so the socket ($TMUX first field) is needed too.
    pane: {
      tmux: process.env.TMUX_PANE || null,
      tmux_socket: (process.env.TMUX || '').split(',')[0] || null,
      wezterm: process.env.WEZTERM_PANE || null,
    },
    cwd: process.cwd(),
  };
  writeTask(meta);
  const target = scriptPath(name);
  if (opts.script) fs.copyFileSync(opts.script, target);
  else if (!fs.existsSync(target)) fs.writeFileSync(target, TEMPLATE);
  appendEvents(name, [{ ts: meta.created, task: name, type: 'task.created', data: { hosts, dryRun: meta.dryRun, version: scriptVersion(name) } }], countEvents(name) + 1);
  await serverStart({ quiet: true });
  console.log(`task ${name} active (${meta.dryRun ? 'dry-run' : 'LIVE'}) on ${hosts.join(', ')}`);
  console.log(`script: ${target}`);
  console.log(`events: wezdeck monkey events ${name} --follow`);
}

function taskSummary(t) {
  const events = readEvents(t.name);
  const last = events[events.length - 1];
  const browserVersions = events.filter((e) => e.type === 'script.loaded').map((e) => e.data && e.data.version);
  return {
    name: t.name, status: t.status, dryRun: t.dryRun !== false, hosts: t.hosts, created: t.created,
    script: scriptPath(t.name), version: scriptVersion(t.name),
    browser_version: browserVersions[browserVersions.length - 1] || null,
    events: events.length, last_event: last ? { seq: last.seq, ts: last.ts, type: last.type } : null, pane: t.pane,
  };
}

function taskStatus(name, opts) {
  const tasks = name ? [readTask(name)].filter(Boolean) : listTasks();
  if (name && !tasks.length) die(`no such task: ${name}`);
  const rows = tasks.map(taskSummary);
  if (opts.json) return console.log(JSON.stringify(name ? rows[0] : rows, null, 2));
  for (const r of rows) {
    const sync = r.browser_version ? (r.browser_version === r.version ? 'browser up to date' : `browser runs ${r.browser_version}`) : 'browser not attached yet';
    console.log(`${r.name}  ${r.status}  ${r.dryRun ? 'dry-run' : 'LIVE'}  v${r.version}  ${sync}  events=${r.events}${r.last_event ? ` last=${r.last_event.type}@${r.last_event.ts}` : ''}  hosts=${r.hosts.join(',')}`);
  }
  if (!rows.length) console.log('no tasks');
}

async function taskStop(name) {
  const t = readTask(name);
  if (!t) die(`no such task: ${name}`);
  if (t.status !== 'active') return console.log(`${name} already ${t.status}`);
  t.status = 'stopped';
  t.stopped = new Date().toISOString();
  t.stopped_by = 'cli';
  writeTask(t);
  appendEvents(name, [{ ts: t.stopped, task: name, type: 'task.stopped', data: { by: 'cli' } }], countEvents(name) + 1);
  // The service may not have raised it (or was restarted); clear is a no-op unless the badge is ours.
  const outcome = await runAttention(t, 'clear');
  if (outcome !== 'no_pane') appendEvents(name, [{ ts: new Date().toISOString(), task: name, type: 'attention', data: { action: 'clear', outcome, trigger: 'task.stopped' } }], countEvents(name) + 1);
  console.log(`${name} stopped`);
}

function summarize(e) {
  const d = e.data;
  if (d == null) return '';
  if (e.type === 'step') return d.name + (d.data ? ` ${JSON.stringify(d.data)}` : '');
  if (e.type === 'log') return d.message + (d.data !== undefined ? ` ${JSON.stringify(d.data)}` : '');
  if (e.type === 'assert') return `${d.ok ? 'PASS' : 'FAIL'} ${d.message}`;
  if (d.error) return d.error;
  return JSON.stringify(d);
}

function formatEvent(e) {
  const time = String(e.ts || '').slice(11, 19);
  const run = e.run != null ? ` r${e.run}` : '';
  const ver = e.version ? ` v${e.version}` : '';
  return `${time} #${e.seq}${ver}${run} ${e.type.padEnd(14)} ${summarize(e)}${e.url ? `  <${e.url}>` : ''}`;
}

async function events(name, opts) {
  if (!readTask(name)) die(`no such task: ${name}`);
  let since = Number(opts.since || 0);
  const print = (list) => {
    for (const e of list) {
      console.log(opts.json ? JSON.stringify(e) : formatEvent(e));
      since = Math.max(since, e.seq);
    }
  };
  print(readEvents(name, since));
  if (!opts.follow) return;
  // Poll instead of fs.watch: appends from another process are not reliably
  // reported on WSL mounts, and 300 ms is well under human-perceived lag.
  for (;;) {
    await new Promise((r) => setTimeout(r, 300));
    print(readEvents(name, since));
    const t = readTask(name);
    if (!t || t.status !== 'active') {
      print(readEvents(name, since));
      return;
    }
  }
}

function printSnapshot(r) {
  console.log(`${r.title || '(no title)'}\n${r.url}`);
  if (r.headings && r.headings.length) console.log(`\nheadings:\n${r.headings.map((h) => `  h${h.level} ${h.text}`).join('\n')}`);
  if (r.fields && r.fields.length) {
    console.log(`\nfields:\n${r.fields.map((f) => `  ${f.tag}${f.type ? `[${f.type}]` : ''}${f.name ? ` name=${f.name}` : ''}${f.id ? ` #${f.id}` : ''}${f.label ? ` "${f.label}"` : ''}${f.disabled ? ' disabled' : ''}`).join('\n')}`);
  }
  if (r.links && r.links.length) console.log(`\nlinks:\n${r.links.map((l) => `  ${l.text} <${l.href}>`).join('\n')}`);
  if (r.text && r.text.length) console.log(`\ntext (${r.text.length}/${r.text_lines} lines):\n${r.text.map((l) => `  ${l}`).join('\n')}`);
}

// Queue one fixed command for the browser and wait for its result event.
async function command(name, verb, arg, opts) {
  const task = readTask(name);
  if (!task) die(`no such task: ${name}`);
  if (task.status !== 'active') die(`task ${name} is ${task.status}`);
  const cmd = verb === 'navigate' ? { name: verb, url: arg } : { name: verb };
  const error = checkCommand(task, cmd);
  if (error) {
    appendEvents(name, [{ ts: new Date().toISOString(), task: name, type: 'cmd.rejected', data: { name: verb, error, by: 'cli' } }], countEvents(name) + 1);
    die(error, 2);
  }
  const since = countEvents(name);
  const row = queueCommand(name, cmd);
  appendEvents(name, [{ ts: row.created, task: name, type: 'cmd.queued', data: { id: row.id, ...cmd } }], since + 1);
  const deadline = Date.now() + (Number(opts.timeout) || 20) * 1000;
  for (;;) {
    const hit = readEvents(name, since).find((e) => (e.type === 'cmd.result' || e.type === 'cmd.rejected') && e.data && e.data.id === row.id);
    if (hit) {
      if (opts.json) console.log(JSON.stringify(hit.data, null, 2));
      else if (hit.type === 'cmd.rejected') console.error(`rejected: ${hit.data.error}`);
      else if (verb === 'snapshot') printSnapshot(hit.data.result || {});
      else console.log(`navigating to ${hit.data.result && hit.data.result.url}`);
      process.exitCode = hit.type === 'cmd.result' ? 0 : 1;
      return;
    }
    if (Date.now() > deadline) {
      const taken = !dropCommand(name, row.id);
      appendEvents(name, [{ ts: new Date().toISOString(), task: name, type: 'cmd.timeout', data: { id: row.id, name: verb, taken } }], countEvents(name) + 1);
      die(taken ? 'browser took the command but sent no result' : `no browser picked it up; is a page on ${task.hosts[0]} open with the loader?`, 1);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function doctor() {
  let bad = 0;
  const check = (ok, label, hint) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${!ok && hint ? `\n     → ${hint}` : ''}`);
    if (!ok) bad++;
  };
  const major = Number(process.versions.node.split('.')[0]);
  check(major >= 18, `node ${process.versions.node}`, 'need node >= 18');
  check(true, `state dir ${stateDir()}`);
  check(!!(await health()), `service on ${base()}`, 'wezdeck monkey server start');
  const seen = readJson(path.join(serverDir(), 'loader-seen.json'));
  check(!!seen, `loader seen${seen ? ` at ${seen.at} on ${seen.hostname || '?'} (loader v${seen.loader_version || '?'})` : ''}`,
    'install the loader once: wezdeck monkey pair (human opens the URL in the everyday browser); then reload any page');
  if (seen) {
    const want = loaderVersion();
    check(Number(seen.loader_version) >= Number(want), `loader version v${seen.loader_version || '?'} (repo v${want})`,
      'installed loader is older: run wezdeck monkey pair again (human opens the URL in the everyday browser), then reload any page');
  }
  const active = listTasks().filter((t) => t.status === 'active');
  check(true, `active tasks: ${active.map((t) => `${t.name}[${t.hosts.join(',')}]`).join(' ') || 'none'}`);
  for (const t of active) {
    const s = taskSummary(t);
    if (!s.browser_version) console.log(`     ${t.name}: browser has not loaded it yet (open a page on ${t.hosts[0]})`);
    else if (s.browser_version !== s.version) console.log(`     ${t.name}: browser runs v${s.browser_version}, file is v${s.version}`);
  }
  process.exitCode = bad ? 1 : 0;
}

async function main() {
  const [cmd, sub, ...rest] = process.argv.slice(2);
  const { pos, opts } = parseArgs(rest);
  switch (cmd) {
    case 'server':
      if (sub === 'start') return serverStart();
      if (sub === 'stop') return serverStop();
      if (sub === 'status') return process.exit((await serverStatus()) ? 0 : 1);
      break;
    case 'pair': {
      const p = parseArgs([sub, ...rest].filter((x) => x !== undefined));
      return pair(p.opts);
    }
    case 'open':
      return openPage(sub, pos[0], opts);
    case 'task':
      if (sub === 'new') return taskNew(pos[0], opts);
      if (sub === 'list' || sub === 'status') return taskStatus(pos[0], opts);
      if (sub === 'stop') return taskStop(pos[0]);
      break;
    case 'cmd':
      if (pos[0] === 'navigate' || pos[0] === 'snapshot') return command(sub, pos[0], pos[1], opts);
      break;
    case 'events': {
      const p = parseArgs([sub, ...rest].filter((x) => x !== undefined));
      return events(p.pos[0], p.opts);
    }
    case 'doctor':
      return doctor();
    case undefined:
    case 'help':
    case '-h':
    case '--help':
      return console.log(USAGE);
  }
  die(`unknown command: ${[cmd, sub].filter(Boolean).join(' ')}\n${USAGE}`, 2);
}

main().catch((err) => die(err.stack || String(err)));

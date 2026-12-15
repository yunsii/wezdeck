// Shared state helpers for the monkey-dev service and CLI.
// Zero dependencies on purpose: the service must start from any checkout
// without an install step, like scripts/dev/ux-patrol.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 47917;
export const TASK_NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

export function stateDir() {
  if (process.env.WEZDECK_MONKEY_STATE_DIR) return process.env.WEZDECK_MONKEY_STATE_DIR;
  const base = process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
  return path.join(base, 'wezdeck', 'monkey');
}

export function port() {
  const p = Number(process.env.WEZDECK_MONKEY_PORT || DEFAULT_PORT);
  if (!Number.isInteger(p) || p <= 0 || p > 65535) throw new Error(`bad WEZDECK_MONKEY_PORT: ${process.env.WEZDECK_MONKEY_PORT}`);
  return p;
}

// Server-private files live under a dot dir so they can never collide with a
// task name (task names cannot start with a dot).
export const serverDir = () => path.join(stateDir(), '.server');
export const taskDir = (name) => path.join(stateDir(), name);

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function token() {
  const file = path.join(serverDir(), 'token');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    ensureDir(serverDir());
    const t = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(file, `${t}\n`, { mode: 0o600 });
    return t;
  }
}

export function validTaskName(name) {
  return typeof name === 'string' && TASK_NAME_RE.test(name);
}

export function normalizeHost(h) {
  return String(h).trim().toLowerCase().replace(/^\*\./, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}

export function hostMatches(hostname, hosts) {
  const h = String(hostname || '').toLowerCase();
  return (hosts || []).some((rule) => h === rule || h.endsWith(`.${rule}`));
}

export function readTask(name) {
  if (!validTaskName(name)) return null;
  const meta = readJson(path.join(taskDir(name), 'task.json'));
  return meta && meta.name === name ? meta : null;
}

export function writeTask(meta) {
  writeJson(path.join(taskDir(meta.name), 'task.json'), meta);
}

export function listTasks() {
  let names = [];
  try {
    names = fs.readdirSync(stateDir()).filter(validTaskName);
  } catch {
    return [];
  }
  return names.map(readTask).filter(Boolean).sort((a, b) => String(b.created).localeCompare(String(a.created)));
}

export function scriptPath(name) {
  return path.join(taskDir(name), 'script.js');
}

// Version = content hash, so "did the browser pick up my edit" is answerable
// by comparing the version in events with `task status`.
export function scriptVersion(name) {
  try {
    const src = fs.readFileSync(scriptPath(name));
    return crypto.createHash('sha256').update(src).digest('hex').slice(0, 10);
  } catch {
    return null;
  }
}

// The version a fresh `pair` would install, read from the template so there is one source.
export function loaderVersion() {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'loader.user.js'), 'utf8');
  return (src.match(/^\/\/ @version\s+(\S+)/m) || [])[1] || null;
}

export function eventsPath(name) {
  return path.join(taskDir(name), 'events.jsonl');
}

const SECRET_KEY_RE = /pass(word|wd)?|secret|token|cookie|authori[sz]ation|otp|credential|session[-_]?id|api[-_]?key/i;
const SECRET_VALUE_RES = [
  /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, // JWT
  /\b(npm_|ghp_|gho_|ghs_|ghu_|github_pat_|sk-)[A-Za-z0-9_-]{16,}/g,
];

// Mirror of the loader's redaction; the server applies it again so a buggy
// or old loader cannot write secrets into the event log.
export function redact(value, depth = 0) {
  if (depth > 6) return '[depth]';
  if (typeof value === 'string') {
    let s = value;
    for (const re of SECRET_VALUE_RES) s = s.replace(re, '[redacted]');
    return s.length > 2000 ? `${s.slice(0, 2000)}…[${s.length} chars]` : s;
  }
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function appendEvents(name, events, seqStart) {
  const lines = events.map((e, i) => JSON.stringify({ ...e, seq: seqStart + i }));
  fs.appendFileSync(eventsPath(name), `${lines.join('\n')}\n`, { mode: 0o600 });
}

export function countEvents(name) {
  try {
    const buf = fs.readFileSync(eventsPath(name), 'utf8');
    return buf ? buf.split('\n').filter(Boolean).length : 0;
  } catch {
    return 0;
  }
}

export function readEvents(name, sinceSeq = 0) {
  let buf = '';
  try {
    buf = fs.readFileSync(eventsPath(name), 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of buf.split('\n')) {
    if (!line) continue;
    try {
      const e = JSON.parse(line);
      if (e.seq > sinceSeq) out.push(e);
    } catch {
      // A torn last line during a concurrent append is retried on the next read.
    }
  }
  return out;
}

// ---- fixed command channel (P2) ----
// Only these names ever reach the browser; there is no eval command.
export const COMMANDS = ['navigate', 'snapshot'];
export const cmdDir = (name) => path.join(taskDir(name), 'cmds');

// Returns an error string, or '' when the command may be delivered.
export function checkCommand(task, cmd) {
  if (!cmd || !COMMANDS.includes(cmd.name)) return `unknown command (allowed: ${COMMANDS.join(', ')})`;
  if (cmd.name !== 'navigate') return '';
  let u;
  try {
    u = new URL(String(cmd.url || ''));
  } catch {
    return 'navigate needs an absolute URL';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'navigate allows http(s) only';
  if (!hostMatches(u.hostname, task.hosts)) return `host ${u.hostname} is not in the task allowlist (${task.hosts.join(', ')})`;
  return '';
}

export function queueCommand(name, cmd) {
  ensureDir(cmdDir(name));
  const id = `c${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  const row = { id, ...cmd, created: new Date().toISOString() };
  writeJson(path.join(cmdDir(name), `${id}.json`), row);
  return row;
}

export function pendingCommands(name) {
  try {
    return fs.readdirSync(cmdDir(name)).filter((f) => /^c[0-9a-z]+\.json$/.test(f)).sort();
  } catch {
    return [];
  }
}

// Rename first so two loaders (two tabs) cannot both take one command.
export function claimCommand(name, file) {
  const from = path.join(cmdDir(name), file);
  const to = `${from}.claimed.${process.pid}`;
  try {
    fs.renameSync(from, to);
  } catch {
    return null;
  }
  const row = readJson(to);
  fs.rmSync(to, { force: true });
  return row;
}

export function dropCommand(name, id) {
  try {
    fs.rmSync(path.join(cmdDir(name), `${id}.json`));
    return true;
  } catch {
    return false;
  }
}

// ---- wait_human → attention badge (P2) ----
// Runs attention.sh against the creating agent's pane. Resolves to the
// outcome word it prints ('no_pane' when the task was made outside tmux).
export function runAttention(task, action, reason = '') {
  const pane = task.pane || {};
  if (!pane.tmux || !pane.tmux_socket) return Promise.resolve('no_pane');
  const hook = process.env.WEZDECK_MONKEY_ATTENTION_HOOK
    || path.join(path.dirname(fileURLToPath(import.meta.url)), 'attention.sh');
  const args = [action, pane.tmux_socket, pane.tmux, ...(action === 'set' ? [String(reason).slice(0, 120)] : [])];
  return new Promise((resolve) => {
    execFile(hook, args, { timeout: 15000 }, (err, stdout) => {
      const word = String(stdout || '').trim().split('\n').pop();
      resolve(word || (err ? `error: ${String(err.message || err).slice(0, 200)}` : 'unknown'));
    });
  });
}

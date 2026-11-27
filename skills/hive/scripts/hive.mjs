#!/usr/bin/env node
// hive — zero-dependency shared board + task graph + live UI for Claude Code swarms.
// State lives in <project>/.hive/. Every write happens under a file lock, so many
// bees can call this at once safely.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(HERE, '..', 'ui', 'index.html');
const ROOT = findRoot();
const STATE = path.join(ROOT, 'state.json');
const BOARD = path.join(ROOT, 'board.jsonl');
const LOCK = path.join(ROOT, '.lock');
const NOTES = path.join(ROOT, 'notes');
const MAX_POST = 400;      // keep the board lean: details go in notes files
const MAX_SUMMARY = 280;

function findRoot() {
  if (process.env.HIVE_DIR) return path.resolve(process.env.HIVE_DIR);
  let d = process.cwd();
  for (;;) {
    if (fs.existsSync(path.join(d, '.hive', 'state.json'))) return path.join(d, '.hive');
    const p = path.dirname(d);
    if (p === d) break;
    d = p;
  }
  return path.join(process.cwd(), '.hive');
}

// ---------- tiny utils ----------
const now = () => Date.now();
const die = (msg, code = 1) => { process.stderr.write(`hive: ${msg}\n`); process.exit(code); };
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const list = v => (v == null || v === true ? [] : Array.isArray(v) ? v : String(v).split(',')).map(x => String(x).trim()).filter(Boolean);
const ago = t => { if (!t) return ''; const s = Math.round((now() - t) / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`; };
const fmtTok = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n || 0);

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split(/=(.*)/s);
      if (v !== undefined) flags[k] = v;
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

// ---------- state ----------
function load() {
  if (!fs.existsSync(STATE)) die(`no hive here (${ROOT}). Run: hive init "<title>"`);
  return JSON.parse(fs.readFileSync(STATE, 'utf8'));
}
function save(s) {
  const tmp = STATE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s));
  fs.renameSync(tmp, STATE);
}
function withLock(fn) {
  const start = now();
  let fd;
  for (;;) {
    try { fd = fs.openSync(LOCK, 'wx'); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (now() - fs.statSync(LOCK).mtimeMs > 8000) fs.unlinkSync(LOCK); } catch {}
      if (now() - start > 15000) die('lock timeout');
      sleep(10 + Math.random() * 20);
    }
  }
  try { const s = load(); const r = fn(s); save(s); return r; }
  finally { fs.closeSync(fd); try { fs.unlinkSync(LOCK); } catch {} }
}
function emit(s, ev) {
  s.seq += 1;
  const line = { seq: s.seq, ts: now(), ...ev };
  fs.appendFileSync(BOARD, JSON.stringify(line) + '\n');
  return line;
}
function member(s, name) {
  if (!name) die('missing --as <bee-name>');
  if (!/^[a-z0-9][\w-]{0,31}$/i.test(name)) die(`bad bee name "${name}"`);
  return (s.members[name] ??= { name, status: 'idle', task: null, tokens: 0, done: 0, joined: now(), last: now() });
}
function task(s, id) { const t = s.tasks[id]; if (!t) die(`no task "${id}"`); return t; }

// ---------- task graph ----------
// A dependency is satisfied when it is done AND (if it has a gating verifier) verified.
function depOk(s, depId, forTask) {
  const d = s.tasks[depId];
  if (!d || d.status !== 'done') return false;
  if (forTask.verifies === depId) return true;
  const v = d.verifiedBy && s.tasks[d.verifiedBy];
  if (v && d.gate !== false) return v.status === 'done';
  return true;
}
const overlaps = (a, b) => {
  const n = p => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  a = n(a); b = n(b);
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/') || a === '*' || b === '*';
};
function conflict(s, t) {
  for (const o of Object.values(s.tasks)) {
    if (o.id === t.id || o.status !== 'active') continue;
    for (const f of t.files) for (const g of o.files) if (overlaps(f, g)) return { task: o.id, file: f, owner: o.owner };
  }
  return null;
}
function readyList(s) {
  const out = [], held = [];
  for (const id of s.order) {
    const t = s.tasks[id];
    if (t.status !== 'todo') continue;
    if (!t.deps.every(d => depOk(s, d, t))) continue;
    const c = conflict(s, t);
    if (c) held.push({ t, c }); else out.push(t);
  }
  return { ready: out, held };
}
function depth(s, id, seen = new Set()) {
  const t = s.tasks[id];
  if (!t || !t.deps.length) return 0;
  if (seen.has(id)) die(`dependency cycle at ${id}`);
  seen.add(id);
  const d = 1 + Math.max(...t.deps.map(x => depth(s, x, seen)));
  seen.delete(id);
  return d;
}
function addTask(s, spec) {
  const id = String(spec.id ?? '').trim();
  if (!/^[\w.-]{1,40}$/.test(id)) die(`bad task id "${id}"`);
  if (s.tasks[id]) die(`task "${id}" already exists`);
  const t = {
    id, title: clip(spec.title || id, 120), files: list(spec.files), deps: list(spec.deps),
    role: spec.role || (spec.verifies ? 'verify' : 'build'), verifies: spec.verifies || null,
    verifiedBy: null, gate: spec.gate !== false, bee: spec.bee || null,
    status: 'todo', owner: null, attempts: 0, issues: '', summary: '', started: 0, ended: 0, created: now(),
  };
  s.tasks[id] = t; s.order.push(id);
  if (spec.verify) {
    const vid = id + '.v';
    addTask(s, { id: vid, title: 'Verify ' + id, deps: [id], verifies: id, bee: spec.verifier || null });
    t.verifiedBy = vid;
  }
  return t;
}
function validate(s) {
  for (const t of Object.values(s.tasks)) {
    for (const d of t.deps) if (!s.tasks[d]) die(`task ${t.id} depends on unknown "${d}"`);
    depth(s, t.id);
  }
}

// ---------- printing (compact on purpose: every byte lands in someone's context) ----------
function line(t, s) {
  const bits = [t.id.padEnd(8), clip(t.title, 60)];
  if (t.files.length) bits.push(`[${t.files.join(',')}]`);
  if (t.verifies) bits.push(`(checks ${t.verifies})`);
  if (t.attempts) bits.push(`(fix round ${t.attempts})`);
  if (t.bee) bits.push(`bee:${t.bee}`);
  return '  ' + bits.join('  ');
}
function statusText(s) {
  const T = Object.values(s.tasks), c = k => T.filter(t => t.status === k).length;
  const tok = Object.values(s.members).reduce((a, m) => a + (m.tokens || 0), 0);
  const { ready } = readyList(s);
  const out = [`HIVE "${s.title}"  ${c('done')}/${T.length} done · ${c('active')} active · ${ready.length} ready · ${c('blocked')} blocked · ${fmtTok(tok)} tok · ${ago(s.created)}${s.finished ? ' · FINISHED' : ''}`];
  const act = T.filter(t => t.status === 'active');
  if (act.length) out.push('active:  ' + act.map(t => `${t.id}@${t.owner} ${ago(t.started)}`).join(' · '));
  if (ready.length) out.push('ready:   ' + ready.map(t => t.id).join(' '));
  const bl = T.filter(t => t.status === 'blocked');
  if (bl.length) out.push('BLOCKED: ' + bl.map(t => `${t.id} — ${clip(t.issues || (t.verifies ? 'waits on ' + t.verifies : '?'), 90)}`).join(' | '));
  const left = T.filter(t => t.status === 'todo' && !ready.includes(t));
  if (left.length) out.push('waiting: ' + left.map(t => t.id).join(' '));
  return out.join('\n');
}

// ---------- commands ----------
const HELP = `hive — board + task graph for a Claude Code swarm
  init "<title>" [--force]          create .hive/ here (and the .hive/hive shim)
  plan <file.json|->                add tasks: [{id,title,files,deps,verify,gate,bee}]
  add <id> "<title>" [--files a,b] [--deps x,y] [--verify]
  ready                             unblocked tasks with no file conflicts
  assign <id>=<bee> ...             claim tasks for bees in one call (queen)
  claim <id> --as <bee>             claim one task yourself
  post --as <bee> "<text>" [--to a,b] [--task id]
  inbox --as <bee>                  unread messages for you (advances your cursor)
  done <id> --as <bee> "<summary>" [--tokens N]
  pass <vid> --as <bee> "<note>"    verifier: accept
  fail <vid> --as <bee> "<issues>"  verifier: send back to the author
  block <id> --as <bee> "<need>"    stuck: hand it to the queen
  reopen <id> ["<note>"]            queen: put a task back to todo
  show <id>                         one task in full
  status                            one-screen summary
  log [--n 20] [--since N]          recent board posts
  tokens <bee> <N>                  add reported tokens to a bee
  finish "<summary>"                mark the hive complete
  serve [--port 4477]               live hive UI at http://localhost:<port>`;

const cmds = {
  help() { console.log(HELP); },

  init({ pos, flags }) {
    const title = pos.join(' ') || path.basename(path.dirname(ROOT));
    if (fs.existsSync(STATE) && !flags.force) {
      console.log(`hive already exists at ${ROOT} (use --force to reset)`);
      console.log(statusText(load()));
      return;
    }
    fs.mkdirSync(NOTES, { recursive: true });
    fs.writeFileSync(path.join(ROOT, '.gitignore'), '*\n');
    fs.writeFileSync(BOARD, '');
    save({ v: 1, title, created: now(), seq: 0, maxAttempts: Number(flags.attempts || 2), finished: null,
      members: { queen: { name: 'queen', status: 'idle', task: null, tokens: 0, done: 0, joined: now(), last: now(), queen: true } },
      tasks: {}, order: [], cursors: {} });
    const self = fileURLToPath(import.meta.url);
    const shim = path.join(ROOT, 'hive');
    fs.writeFileSync(shim, `#!/bin/sh\nexec node "${self}" "$@"\n`);
    fs.chmodSync(shim, 0o755);
    fs.writeFileSync(path.join(ROOT, 'hive.cmd'), `@node "${self}" %*\r\n`);
    if (!fs.existsSync(path.join(ROOT, 'context.md')))
      fs.writeFileSync(path.join(ROOT, 'context.md'), `# ${title}\n\n<!-- Shared context every bee may read: goal, conventions, interfaces. Keep it under ~40 lines. -->\n`);
    withLock(s => emit(s, { from: 'queen', kind: 'init', text: `Hive started: ${title}` }));
    console.log(`hive ready at ${ROOT}\nuse: .hive/hive <cmd>   (UI: .hive/hive serve)`);
  },

  plan({ pos }) {
    const src = pos[0];
    if (!src) die('plan needs a JSON file or -');
    const raw = src === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(src, 'utf8');
    let specs = JSON.parse(raw);
    if (!Array.isArray(specs)) specs = specs.tasks;
    if (!Array.isArray(specs)) die('plan must be a JSON array of tasks (or {tasks:[...]})');
    withLock(s => {
      for (const sp of specs) addTask(s, sp);
      validate(s);
      // warn about planned overlaps between tasks that could run at the same time
      const warn = [];
      const ids = specs.map(x => x.id);
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const a = s.tasks[ids[i]], b = s.tasks[ids[j]];
        if (a.files.some(f => b.files.some(g => overlaps(f, g)))) warn.push(`${a.id}~${b.id}`);
      }
      emit(s, { from: 'queen', kind: 'plan', text: `Planned ${specs.length} tasks` });
      console.log(`planned ${Object.keys(s.tasks).length} tasks total`);
      if (warn.length) console.log(`note: shared files ${warn.join(' ')} — these will never run at the same time`);
      const { ready } = readyList(s);
      console.log('ready now:\n' + (ready.map(t => line(t, s)).join('\n') || '  (none)'));
    });
  },

  add({ pos, flags }) {
    const [id, ...rest] = pos;
    withLock(s => {
      const t = addTask(s, { id, title: rest.join(' '), files: flags.files, deps: flags.deps, verify: !!flags.verify, gate: flags.gate !== 'false', bee: flags.bee });
      validate(s);
      emit(s, { from: 'queen', kind: 'plan', task: id, text: `Added ${id}: ${t.title}` });
      console.log(`added ${id}${t.verifiedBy ? ' + ' + t.verifiedBy : ''}`);
    });
  },

  ready() {
    const s = load();
    const { ready, held } = readyList(s);
    if (ready.length) console.log('ready:\n' + ready.map(t => line(t, s)).join('\n'));
    if (held.length) console.log('held (file in use):\n' + held.map(({ t, c }) => `  ${t.id}  ${c.file} held by ${c.task}@${c.owner}`).join('\n'));
    if (!ready.length && !held.length) {
      const T = Object.values(s.tasks);
      if (T.length && T.every(t => t.status === 'done')) console.log('all tasks done — run: hive finish "<summary>"');
      else console.log('nothing ready.\n' + statusText(s));
    }
  },

  assign({ pos }) {
    if (!pos.length) die('assign <id>=<bee> ...');
    withLock(s => {
      const out = [];
      for (const p of pos) {
        const [id, bee] = p.split('=');
        out.push(claimOne(s, id, bee));
      }
      console.log(out.join('\n'));
    });
  },

  claim({ pos, flags }) {
    withLock(s => console.log(claimOne(s, pos[0], flags.as)));
  },

  post({ pos, flags }) {
    const text = pos.join(' ');
    if (!text) die('post needs text');
    withLock(s => {
      const m = member(s, flags.as); m.last = now();
      const ev = emit(s, { from: m.name, to: list(flags.to), task: flags.task || m.task || undefined, kind: 'msg', text: clip(text, MAX_POST) });
      console.log(`posted #${ev.seq}`);
    });
  },

  inbox({ flags }) {
    withLock(s => {
      const me = member(s, flags.as).name;
      const since = flags.since != null ? Number(flags.since) : (s.cursors[me] || 0);
      const mine = readBoard(since).filter(e => e.from !== me && (e.to?.includes(me) || e.to?.includes('all') || (me === 'queen' && ['block', 'escalate'].includes(e.kind))));
      s.cursors[me] = s.seq;
      if (!mine.length) return console.log('(no new messages)');
      console.log(mine.map(e => `#${e.seq} ${e.from}${e.kind !== 'msg' ? ' [' + e.kind + ']' : ''}: ${e.text}`).join('\n'));
    });
  },

  done({ pos, flags }) {
    const [id, ...rest] = pos;
    withLock(s => {
      const t = task(s, id);
      if (t.verifies) return console.log(verdict(s, t, flags.as, true, rest.join(' ')));
      const m = member(s, flags.as);
      if (t.status !== 'active') die(`${id} is ${t.status}, not active`);
      if (t.owner !== m.name && m.name !== 'queen') die(`${id} belongs to ${t.owner}`);
      t.status = 'done'; t.ended = now(); t.summary = clip(rest.join(' '), MAX_SUMMARY);
      release(s, t, flags.tokens);
      emit(s, { from: m.name, kind: 'done', task: id, text: t.summary || 'done' });
      const { ready } = readyList(s);
      console.log(`${id} done.${t.verifiedBy ? ` ${t.verifiedBy} is next.` : ''}${ready.length ? ' ready: ' + ready.map(x => x.id).join(' ') : ''}`);
    });
  },

  pass({ pos, flags }) { const [id, ...r] = pos; withLock(s => console.log(verdict(s, task(s, id), flags.as, true, r.join(' '), flags.tokens))); },
  fail({ pos, flags }) { const [id, ...r] = pos; withLock(s => console.log(verdict(s, task(s, id), flags.as, false, r.join(' '), flags.tokens))); },

  block({ pos, flags }) {
    const [id, ...rest] = pos;
    withLock(s => {
      const t = task(s, id), m = member(s, flags.as);
      t.status = 'blocked'; t.issues = clip(rest.join(' '), MAX_POST);
      release(s, t, flags.tokens);
      emit(s, { from: m.name, to: ['queen'], kind: 'block', task: id, text: t.issues });
      console.log(`${id} blocked; the queen will route it`);
    });
  },

  reopen({ pos }) {
    const [id, ...rest] = pos;
    withLock(s => {
      const t = task(s, id);
      if (t.status === 'active') release(s, t);
      if (t.status === 'blocked') t.attempts = 0;   // queen re-scoped: fresh fix budget
      t.status = 'todo'; if (rest.length) t.issues = clip(rest.join(' '), MAX_POST);
      if (t.verifiedBy && s.tasks[t.verifiedBy].status !== 'todo') s.tasks[t.verifiedBy].status = 'todo';
      emit(s, { from: 'queen', kind: 'reopen', task: id, text: t.issues || 'reopened' });
      console.log(`${id} reopened`);
    });
  },

  show({ pos }) {
    const s = load(), t = task(s, pos[0]);
    const notes = path.join(NOTES, t.id.replace(/\.v$/, '') + '.md');
    console.log([
      `${t.id} [${t.status}] ${t.title}`,
      t.files.length && `files: ${t.files.join(', ')}`,
      t.deps.length && `deps: ${t.deps.map(d => `${d}(${s.tasks[d].status})`).join(', ')}`,
      t.owner && `owner: ${t.owner}`, t.attempts && `fix rounds: ${t.attempts}/${s.maxAttempts}`,
      t.issues && `issues: ${t.issues}`, t.summary && `summary: ${t.summary}`,
      fs.existsSync(notes) && `notes: ${path.relative(process.cwd(), notes)}`,
    ].filter(Boolean).join('\n'));
  },

  status({ flags }) {
    const s = load();
    if (flags.json) return console.log(JSON.stringify(s));
    console.log(statusText(s));
  },

  log({ flags }) {
    const s = load();
    const ev = readBoard(Number(flags.since || 0)).slice(-Number(flags.n || 20));
    console.log(ev.map(e => `#${e.seq} ${e.from}${e.to?.length ? '→' + e.to.join(',') : ''} [${e.kind}${e.task ? ' ' + e.task : ''}] ${e.text}`).join('\n') || '(empty)');
    void s;
  },

  tokens({ pos }) {
    const [bee, n] = pos;
    withLock(s => { const m = member(s, bee); m.tokens += Number(n) || 0; emit(s, { from: 'queen', kind: 'tokens', text: `${bee} +${fmtTok(Number(n))}` }); console.log(`${bee}: ${fmtTok(m.tokens)}`); });
  },

  finish({ pos }) {
    withLock(s => {
      s.finished = now();
      for (const m of Object.values(s.members)) if (m.status === 'working') m.status = 'idle';
      emit(s, { from: 'queen', to: ['all'], kind: 'finish', text: clip(pos.join(' ') || 'Hive complete', MAX_POST) });
      console.log(statusText(s));
    });
  },

  serve({ flags }) { serve(Number(flags.port || process.env.HIVE_PORT || 4477)); },
};

function claimOne(s, id, bee) {
  const t = task(s, id), m = member(s, bee);
  if (t.status === 'active' && t.owner === m.name) return `${id} already yours`;
  if (t.status !== 'todo') die(`${id} is ${t.status}`);
  const missing = t.deps.filter(d => !depOk(s, d, t));
  if (missing.length) die(`${id} waits on ${missing.join(',')}`);
  const c = conflict(s, t);
  if (c) die(`${id}: ${c.file} is held by ${c.task}@${c.owner}`);
  if (m.status === 'working' && m.task && m.task !== id) die(`${m.name} is busy with ${m.task}`);
  if (t.verifies && s.tasks[t.verifies].owner === m.name) die(`${m.name} wrote ${t.verifies}; pick a different verifier bee`);
  t.status = 'active'; t.owner = m.name; t.started = now();
  m.status = 'working'; m.task = id; m.last = now();
  emit(s, { from: m.name, kind: 'claim', task: id, text: `took ${id}: ${t.title}` });
  return `${id} → ${m.name}${t.attempts ? ` (fix round ${t.attempts}; issues: ${t.issues})` : ''}`;
}
function release(s, t, tokens) {
  const m = t.owner && s.members[t.owner];
  if (m) { m.status = 'idle'; m.task = null; m.last = now(); m.tokens += Number(tokens) || 0; if (t.status === 'done') m.done += 1; }
}
function verdict(s, v, bee, ok, text, tokens) {
  if (!v.verifies) die(`${v.id} is not a verify task`);
  const m = member(s, bee);
  if (v.status !== 'active') die(`${v.id} is ${v.status}, claim it first`);
  if (v.owner !== m.name && m.name !== 'queen') die(`${v.id} belongs to ${v.owner}`);
  const orig = s.tasks[v.verifies];
  text = clip(text, MAX_POST);
  if (ok) {
    v.status = 'done'; v.ended = now(); v.summary = text;
    release(s, v, tokens);
    emit(s, { from: m.name, kind: 'pass', task: orig.id, text: text || 'looks good' });
    const { ready } = readyList(s);
    return `${orig.id} verified.${ready.length ? ' ready: ' + ready.map(x => x.id).join(' ') : ''}`;
  }
  orig.attempts += 1; orig.issues = text;
  release(s, v, tokens);
  if (orig.attempts > s.maxAttempts) {
    orig.status = 'blocked'; v.status = 'blocked';
    emit(s, { from: m.name, to: ['queen'], kind: 'escalate', task: orig.id, text: `failed ${orig.attempts}x: ${text}` });
    return `${orig.id} failed ${orig.attempts} times — escalated to the queen`;
  }
  const author = orig.owner;
  orig.status = 'todo'; v.status = 'todo'; v.owner = null; orig.bee = author || orig.bee;
  emit(s, { from: m.name, to: author ? [author, 'queen'] : ['queen'], kind: 'fail', task: orig.id, text });
  return `${orig.id} sent back to ${author || 'queen'} (round ${orig.attempts}/${s.maxAttempts})`;
}
function readBoard(since = 0) {
  if (!fs.existsSync(BOARD)) return [];
  const out = [];
  for (const l of fs.readFileSync(BOARD, 'utf8').split('\n')) {
    if (!l) continue;
    try { const e = JSON.parse(l); if (e.seq > since) out.push(e); } catch {}
  }
  return out;
}

// ---------- live server ----------
function serve(port) {
  load();
  const clients = new Set();
  const snapshot = () => {
    const s = load();
    for (const id of s.order) s.tasks[id].depth = depth(s, id);
    return JSON.stringify({ state: s, board: readBoard(0).slice(-150), serverTime: now() });
  };
  let last = '';
  const push = () => {
    let snap; try { snap = snapshot(); } catch { return; }
    if (snap === last) return;
    last = snap;
    for (const res of clients) res.write(`data: ${snap}\n\n`);
  };
  fs.watchFile(STATE, { interval: 250 }, push);
  setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 15000);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`data: ${snapshot()}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/state') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(snapshot()); }
    const fm = url.pathname.match(/^\/fonts\/([\w.-]+\.woff2)$/);
    if (fm) {
      const f = path.join(HERE, '..', 'ui', 'fonts', fm[1]);
      if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=31536000, immutable' });
      return res.end(fs.readFileSync(f));
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(UI));
    }
    res.writeHead(404); res.end('not found');
  });
  server.on('error', e => {
    if (e.code === 'EADDRINUSE') die(`port ${port} is busy — try: hive serve --port ${port + 1}`);
    throw e;
  });
  server.listen(port, '127.0.0.1', () => console.log(`hive UI → http://localhost:${port}`));
}

// ---------- main ----------
const [cmd = 'help', ...rest] = process.argv.slice(2);
const fn = cmds[cmd];
if (!fn) die(`unknown command "${cmd}"\n${HELP}`);
fn(parseArgs(rest));

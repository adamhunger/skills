#!/usr/bin/env node
// mm: the mind map without its screen.
//
// Sends verbs to a map and prints views of it, through the same server route
// the editor uses, so a change made here appears in an open editor at once
// and can be undone there. With --file it works on a .mup file directly, with
// no server at all.
//
//   mm maps                              the list of maps
//   mm verbs [verb]                      what the verbs are and what each takes
//   mm outline <map> [node=<id>] [depth=<n>]   the map as indented text, with ids; one branch of it, or only so deep
//   mm find <map> <words>                nodes whose text or note has the words
//   mm export <map>                      the whole map as a JSON file that names its schema: mm export Plans > plans.json
//   mm node <map> <id>                   one node in full
//   mm log <map> [since=<rev>]           who did what
//   mm watch <map>                       print changes as they happen
//   mm <verb> <map> key=value ...        carry out a verb, e.g.
//        mm add Plans parent=12 title="A new thought"
//        mm move Plans nodes=15,16 parent=3
//        mm style Plans nodes=12 set.background=#ffd966 set.isBold=true
//        mm undo Plans
//   mm do <map> '<json>'                 the same, with the verb as JSON; several as one change, all or none:
//        mm do Plans '{"verb":"batch","since":41,"verbs":[{"verb":"add","parent":"12","id":"g1","title":"A group"},{"verb":"move","nodes":["15"],"parent":"g1"}]}'
//   mm --share <link> stay               join a shared map and stay, taking requests on standard input
//                                        (one JSON object to a line) and answering each with one line:
//        {"id":1,"view":"outline"}   also "find" with "q", "node" with "node", "log" with "since", "who";
//                                    "outline" with "node" and "depth" for one branch, or only so deep;
//                                    "changes" for what was changed since the outline was last read (or "since")
//        {"id":2,"do":{"verb":"rename","node":"12","title":"New"}}
//        {"id":3,"do":{"verb":"batch","verbs":[...]}}    "since" is filled in: the revision of the outline last read
//        {"id":4,"touching":["12","15"]}   show the others an outline on these nodes; [] takes it away
//        {"leave":true}                   or the end of input
//   mm join                              the same, for a caller that runs one command at a time: joins in the
//                                        background and stays (the link from $MURMUR_SHARE, or --share)
//   mm ask outline [node=<id>] [depth=<n>]     then each of these asks that one connection, and prints its answer
//   mm ask find <words> | node <id> | who | changes [since=<rev>] | log [since=<rev>]
//   mm ask <verb> key=value ...          a verb, written as above
//   mm ask do '<json>'                   a verb as JSON ("-" reads it from standard input): the way to send a batch
//   mm ask touching <id,id>              show the others an outline on these nodes; with no ids, take it away
//   mm leave                             leave the shared map; it also leaves by itself after 30 minutes unasked
//   mm start title="..."                 start a shared map of your own and stay in it as "join" does; prints its link,
//   mm start --file <path>               which is the invitation to give to others. From a map file, or new with one node.
//                                        Started from a file, the shared map is kept in that file while you are in it
//   mm started                           the shared maps started from here that have not been ended
//   mm stop                              stop sharing the map you started (the one joined, or --started <n>): nobody can
//                                        change it any more, and the others can read and copy it for 14 days; then it goes
//   mm end                               end the shared map you started at once: it is deleted for everyone
//   mm --file <path> new title="..."     make a new map file with one node; name it <something>.murmur, Murmur's own kind of file
//
//   --by <name>     who is asking (default: $MURMUR_BY, or "cli")
//   --base <rev>    refuse unless the map is still at this revision
//   --url <url>     the server (default: $MURMUR_URL, or http://localhost:4747)
//   --file <path>   work on this .mup file directly (then <map> is left out)
//   --share <link>  work on a shared map, as a participant (then <map> is left out);
//                   the link is the one the Share panel gives, or $MURMUR_SHARE
//   --started <n>   for "join" and "end": the shared map with this number in "mm started", so its link need not be given
//   --page <url>    for "start": the page the link opens (default: $MURMUR_PAGE, or https://adamhunger.dev/murmur/)
//   --session <n>   which joined map "ask" and "leave" mean, when more than one is joined (default: "default")
//   --anyway        on a shared map: change a node even though someone has it selected just now
//   --json          print answers as JSON
//
// Exit code: 0 done, 1 refused, 2 could not ask.

import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MapHost } from './lib/host.js';
import * as mup from './lib/mup.js';
import { CATALOGUE, VIEWS, outline, find, node as nodeView, touches, runBatch } from './lib/verbs.js';

const argv = process.argv.slice(2);
// Settings from the environment are named MURMUR_...; the tool was first called
// mindmap, and a setting under that name (MINDMAP_...) is still read.
const env = (name) => process.env[`MURMUR_${name}`] ?? process.env[`MINDMAP_${name}`];
// How a map file is written. A file named .murmur is Murmur's own: it carries the
// address of its schema in front, as does any file that already did. A .mup file
// is written exactly as MindMup has it.
const asFile = (file, json, named) => JSON.stringify(/\.murmur$/i.test(file) || named ? { $schema: mup.SCHEMA, ...json } : json, null, 1);
const opt = { by: env('BY') || 'cli', url: env('URL') || 'http://localhost:4747' };
const words = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--json') opt.json = true;
  else if (a === '--anyway') opt.anyway = true;
  else if (['--by', '--base', '--url', '--file', '--share', '--session', '--at', '--started', '--page'].includes(a)) opt[a.slice(2)] = argv[++i];
  else words.push(a);
}
const say = (s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n');
const show = (value) => say(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
const fail = (message, code = 2) => {
  process.stderr.write(message + '\n');
  process.exit(code);
};

const LISTS = new Set(['nodes', 'ids', 'link']);
function value(key, raw) {
  try {
    const parsed = JSON.parse(raw);
    if (LISTS.has(key) && !Array.isArray(parsed)) return [parsed];
    // ids are compared as text, so a bare number is fine; text that happens to be JSON stays as written for titles and notes
    return ['title', 'text', 'html', 'node', 'parent', 'before', 'after', 'from', 'to', 'id'].includes(key) ? raw : parsed;
  } catch {
    return LISTS.has(key) ? raw.split(',').map((s) => s.trim()).filter(Boolean) : raw;
  }
}
function verbFrom(name, pairs) {
  const verb = { verb: name };
  for (const p of pairs) {
    const eq = p.indexOf('=');
    if (eq < 1) fail(`Arguments are written key=value. "${p}" is not.`);
    const keys = p.slice(0, eq).split('.');
    let at = verb;
    for (const k of keys.slice(0, -1)) at = at[k] ??= {};
    at[keys[keys.length - 1]] = value(keys[keys.length - 1], p.slice(eq + 1));
  }
  return verb;
}

// A shared map answers the same questions as the server, through its session.
let session = null;
if (!opt.share && !opt.file && env('SHARE')) opt.share = env('SHARE');
const APART = ['join', 'ask', 'leave', 'start', 'started', 'end', 'stop']; // these talk to a connection kept by another run of this program, or open their own

// The shared maps started from here: each with its link and the key that can end it, in a file only this
// user can read. Whoever starts a share is the only one who can end it, so the key has to outlast the run.
const STARTED = path.join(env('HOME') || keptIn(), 'started.json');
function keptIn() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const now = path.join(base, 'murmur');
  const was = path.join(base, 'mindmap'); // where it was kept under the tool's first name
  if (fs.existsSync(now) || !fs.existsSync(was)) return now;
  try {
    fs.renameSync(was, now); // carried over once, keys and all
    return now;
  } catch {
    return was;
  }
}
function started() {
  try {
    const list = JSON.parse(fs.readFileSync(STARTED, 'utf8'));
    return Array.isArray(list) ? list.filter((e) => e && typeof e.link === 'string' && typeof e.owner === 'string') : [];
  } catch {
    return [];
  }
}
function keepStarted(list) {
  fs.mkdirSync(path.dirname(STARTED), { recursive: true, mode: 0o700 });
  fs.writeFileSync(STARTED, JSON.stringify(list, null, 1) + '\n', { mode: 0o600 });
  fs.chmodSync(STARTED, 0o600);
}
const sum = (text) => createHash('sha256').update(text).digest('hex');
const secretOf = (link) => String(link).split('#join=')[1] || '';
const ownerOf = (link) => (started().find((e) => secretOf(e.link) && secretOf(e.link) === secretOf(link)) || {}).owner;
if (opt.started !== undefined) {
  const one = started()[Number(opt.started) - 1];
  if (!one) fail(`There is no shared map numbered ${opt.started} in "mm started".`, 1);
  opt.share = one.link;
}

// "mm start" hands what to start to the run that stays, in its environment
const starting = words[0] === 'stay' && env('START') ? JSON.parse(env('START')) : null;
if ((opt.share || starting) && !APART.includes(words[0])) {
  if (typeof globalThis.WebSocket !== 'function') fail('A shared map needs Node 22 or newer: this one has no WebSocket of its own.');
  const { openShare, cleanName, sameName, PROTOCOL, linkFor, newSecret } = await import('./lib/share.js');
  let owner = starting ? newSecret() : ownerOf(opt.share);
  if (starting) opt.share = linkFor(starting.page, newSecret());
  try {
    session = await openShare({ link: opt.share, ...(starting ? { start: { map: starting.file ? JSON.parse(fs.readFileSync(starting.file, 'utf8')) : mup.serialize(mup.newDoc(starting.title)), title: starting.title } } : {}), ...(owner ? { owner } : {}) });
  } catch (err) {
    fail(`Could not ${starting ? 'start' : 'open'} the shared map: ${err.message}`);
  }
  if (starting) keepStarted([...started(), { title: starting.title, at: new Date().toISOString(), link: opt.share, owner, ...(starting.file ? { file: starting.file, kept: sum(fs.readFileSync(starting.file, 'utf8')), ...(mup.isOurs(JSON.parse(fs.readFileSync(starting.file, 'utf8'))) ? { named: true } : {}) } : {}) }]);
  // names here are plain ASCII, and no two are alike, capitals aside. An agent may
  // run several commands at once under its own name, but never under a person's.
  const by = cleanName(opt.by);
  if (!by) fail('--by needs a name in plain letters, digits or punctuation (at most 16).');
  for (let i = 0; i < 12 && [...session.peers.values()].some((p) => !p.name); i++) await new Promise((r) => setTimeout(r, 50));
  const person = [...session.peers.values()].find((p) => p.kind !== 'agent' && sameName(p.name, by));
  if (person) {
    session.close();
    fail(`Someone called "${cleanName(person.name)}" is already there. Give the agent another name with --by.`);
  }
  opt.by = by;
  session.setMe({ name: by, kind: 'agent', v: PROTOCOL });
}
async function askShare(path, init = {}) {
  const url = new URL('http://x' + path);
  const action = url.pathname.split('/')[4] || '';
  try {
    return await session.request(init.method || 'GET', action, init.body, url.searchParams);
  } catch (err) {
    return new Response(JSON.stringify(err.code ? { refused: err.message, code: err.code, ...(err.conflict ? { conflict: err.conflict } : {}) } : { error: err.message }), { status: err.status || 500 });
  }
}

async function ask(path, init) {
  if (session) return askShare(path, init);
  let res;
  try {
    res = await fetch(opt.url + path, init);
  } catch {
    fail(`Could not reach the mind map server at ${opt.url}. Start it with "npm start", or use --file.`);
  }
  return res;
}
const mapUrl = (name, rest = '') => `/api/maps/${encodeURIComponent(name)}${rest}`;

function describe(done) {
  const v = done.verb;
  const extra = [done.made?.length ? `made ${done.made.join(', ')}` : '', v.verb === 'undo' || v.verb === 'redo' ? `of revision ${done.of}` : ''].filter(Boolean).join('; ');
  return `done: ${v.verb}${extra ? ` (${extra})` : ''}. The map is at revision ${done.rev}.`;
}

// The nodes a verb would write or delete, on the shared map as it is now
function nodesOf(verb) {
  const doc = mup.parse(session.host.json());
  const t = verb && verb.verb === 'batch' ? runBatch(doc, verb, { newId: () => `x${Math.random()}` }).touches : touches(doc, verb);
  return t ? [...new Set([...t.self, ...t.gone])].filter((id) => id !== '#map') : [];
}
// On a shared map, two things are asked before a change is sent. Neither is a lock: the first keeps
// the copies alike, the second is manners, and "anyway" sets the second aside.
function mayNot(verb, anyway) {
  if (verb && verb.verb === 'batch') {
    const old = session.behind(2);
    if (old.length) return { refused: `${old.join(', ')} ${old.length > 1 ? 'have' : 'has'} an older copy of the page open, which would not understand a batch and would be left with a different map. Ask them to reload the page, then retry.`, code: 'old', behind: old };
  }
  if (anyway) return null;
  const busy = session.busy(nodesOf(verb)).filter((p) => p.name !== opt.by);
  if (!busy.length) return null;
  return { refused: `${busy.map((p) => `${p.name} has ${p.nodes.length > 1 ? 'nodes' : 'node'} ${p.nodes.join(', ')} selected`).join('; ')}: nothing was sent, so as not to change it under their hands. Wait, ask them, or send it again with "anyway".`, code: 'busy', busy };
}

async function send(name, verb, { anyway = opt.anyway } = {}) {
  const base = opt.base === undefined ? undefined : Number(opt.base);
  let out;
  if (opt.file) {
    const read = JSON.parse(fs.readFileSync(opt.file, 'utf8'));
    const host = new MapHost(read);
    const r = host.submit(verb, opt.by);
    if (r.done) fs.writeFileSync(opt.file, asFile(opt.file, host.json(), mup.isOurs(read)));
    out = r.done ? { done: true, ...r.entry } : r;
  } else {
    const held = session ? mayNot(verb, anyway) : null;
    if (held) return held;
    const res = await ask(mapUrl(name, '/verbs'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ verb, by: opt.by, base }) });
    out = await res.json();
    if (!out.done && !out.refused) return { error: out.error || `The server answered ${res.status}.` };
  }
  return out;
}

async function carryOut(name, verb) {
  const out = await send(name, verb);
  if (out.error) fail(out.error);
  if (opt.json) show(out);
  else if (out.done) say(describe(out));
  else process.stderr.write(`refused: ${out.refused}\n`);
  process.exit(out.done ? 0 : 1);
}

// ---- a connection kept between commands (join, ask, leave)
// "mm join" starts another run of this program that stays in the shared map; "mm ask" and "mm leave"
// reach it through a socket in a folder that only this user can open.
const STAY_IDLE_MIN = 30;
function place() {
  const name = opt.session || 'default';
  if (!/^[a-z0-9-]{1,24}$/.test(name)) fail('--session takes a short name: small letters, digits and "-".');
  if (process.platform === 'win32') {
    const dir = path.join(os.tmpdir(), 'murmur-agent');
    fs.mkdirSync(dir, { recursive: true });
    return { sock: `\\\\.\\pipe\\murmur-agent-${os.userInfo().username.replace(/[^A-Za-z0-9]/g, '_')}-${name}`, log: path.join(dir, `${name}.log`), pid: path.join(dir, `${name}.pid`) };
  }
  const dir = path.join(os.tmpdir(), `murmur-agent-${os.userInfo().uid}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.uid !== os.userInfo().uid || (st.mode & 0o077) !== 0) fail(`${dir} is not a folder that only you can open, so it is not used. Remove it and try again.`);
  return { sock: path.join(dir, `${name}.sock`), log: path.join(dir, `${name}.log`), pid: path.join(dir, `${name}.pid`) };
}
function knock(at, request, ms = 30000) {
  return new Promise((resolve, reject) => {
    const conn = net.createConnection(at.sock);
    let buffer = '';
    const timer = setTimeout(() => (conn.destroy(), reject(new Error('No answer in time.'))), ms);
    conn.setEncoding('utf8');
    conn.on('connect', () => conn.write(JSON.stringify(request) + '\n'));
    conn.on('data', (d) => (buffer += d));
    conn.on('error', (err) => (clearTimeout(timer), reject(err)));
    conn.on('end', () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(buffer));
      } catch {
        reject(new Error('The answer could not be read.'));
      }
    });
  });
}
// Start the run that stays, and print what it says once it is in.
async function stayIn(env) {
  if (typeof globalThis.WebSocket !== 'function') fail('A shared map needs Node 22 or newer: this one has no WebSocket of its own.');
  const at = place();
  const there = await knock(at, { hello: true }, 1500).catch(() => null);
  if (there) fail(`Already in a shared map as ${there.here} ("${there.title}"). Use "mm leave" first${opt.session ? '' : ', or keep another under --session <name>'}.`, 1);
  if (process.platform !== 'win32') fs.rmSync(at.sock, { force: true });
  const log = fs.openSync(at.log, 'w', 0o600);
  // the link goes to the one that stays in its environment, never on its command line, where others could read it
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'stay', '--at', at.sock, '--by', opt.by, ...(opt.anyway ? ['--anyway'] : [])], { detached: true, stdio: ['ignore', 'ignore', log], env: { ...process.env, ...env } });
  let gone = false;
  child.on('exit', () => (gone = true));
  child.unref();
  let here = null;
  for (const end = Date.now() + 20000; Date.now() < end && !gone && !here; ) {
    here = await knock(at, { hello: true }, 1500).catch(() => null);
    if (!here) await new Promise((r) => setTimeout(r, 100));
  }
  if (!here) {
    if (!gone) child.kill();
    fail(fs.readFileSync(at.log, 'utf8').trim() || 'Could not get into the shared map in time.');
  }
  fs.writeFileSync(at.pid, String(here.pid), { mode: 0o600 });
  const { pid, ...told } = here;
  show(opt.json ? told : JSON.stringify(told));
  process.exit(0);
}
function noSession(at, err) {
  if (err && err.message === 'No answer in time.') return 'No answer in time. The map may be reconnecting: try again.';
  let last = '';
  try {
    last = fs.readFileSync(at.log, 'utf8').trim().split('\n').pop();
  } catch {}
  return last ? `Not in a shared map now (${last}). Join again with "mm join".` : 'Not in a shared map: join first with "mm join".';
}
// What "mm ask" was given, as the request the staying one takes.
function requestFrom(given) {
  const [what, ...more] = given;
  const stdin = () => fs.readFileSync(0, 'utf8');
  const json = (text, why) => {
    try {
      return JSON.parse(text);
    } catch {
      return fail(why);
    }
  };
  if (!what) fail('Ask what? Try: mm ask outline');
  if (what === '-') return json(stdin(), 'Standard input was not one JSON request.');
  if (what.trim().startsWith('{')) return json(given.join(' '), 'That request is not JSON.');
  const pairs = Object.fromEntries(more.filter((m) => /^[a-z]+=/.test(m)).map((m) => [m.slice(0, m.indexOf('=')), m.slice(m.indexOf('=') + 1)]));
  const bare = more.filter((m) => !/^[a-z]+=/.test(m));
  const since = pairs.since === undefined ? {} : { since: Number(pairs.since) };
  if (what === 'outline') return { view: 'outline', ...(pairs.node ?? bare[0] ? { node: pairs.node ?? bare[0] } : {}), ...(pairs.depth === undefined ? {} : { depth: Number(pairs.depth) }) };
  if (what === 'find') return { view: 'find', q: more.join(' ') };
  if (what === 'node') return { view: 'node', node: pairs.node ?? bare[0] };
  if (what === 'who') return { view: 'who' };
  if (what === 'export') return { view: 'export' };
  if (what === 'changes' || what === 'log') return { view: what, ...since };
  if (what === 'touching') return { touching: bare.join(',').split(',').map((s) => s.trim()).filter(Boolean) };
  const anyway = opt.anyway ? { anyway: true } : {};
  if (what === 'do') return { do: json(bare[0] === '-' || !more.length ? stdin() : more.join(' '), 'After "do", give the verb as JSON, or "-" to read it from standard input.'), ...anyway };
  if (CATALOGUE.some((c) => c.verb === what)) return { do: verbFrom(what, more), ...anyway };
  return fail(`"${what}" is not something to ask. Try: outline, find, node, who, changes, log, export, touching, do, or a verb.`);
}

const [command, ...rest] = words;
const fileDoc = () => new MapHost(JSON.parse(fs.readFileSync(opt.file, 'utf8'))).doc;
const mapName = () => (opt.file ? null : session ? 'shared' : rest.shift() ?? fail(`Which map? Try: mm ${command} <map>`));
const verbNames = CATALOGUE.map((c) => c.verb);

if (!command || command === 'help' || command === '--help') {
  say(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1).filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
} else if (command === 'verbs') {
  const list = rest[0] ? CATALOGUE.filter((c) => c.verb === rest[0]) : CATALOGUE;
  if (!list.length) fail(`"${rest[0]}" is not a verb. The verbs are: ${verbNames.join(', ')}.`, 1);
  if (opt.json) show({ verbs: list, views: VIEWS });
  else {
    for (const c of list) {
      say(`${c.verb}: ${c.does}`);
      for (const [k, v] of Object.entries(c.takes)) say(`    ${k}: ${v}`);
      say(`    after: ${c.after}`);
    }
    if (!rest[0]) say(`\nviews: ${VIEWS.map((v) => v.view).join(', ')}`);
  }
} else if (command === 'maps') {
  const maps = await (await ask('/api/maps')).json();
  if (opt.json) show(maps);
  else for (const m of maps) say(m.name);
} else if (command === 'outline') {
  const name = mapName();
  const part = verbFrom('outline', rest.filter((r) => r.includes('=')));
  const depth = part.depth === undefined ? undefined : Number(part.depth);
  const q = new URLSearchParams({ ...(part.node !== undefined ? { node: String(part.node) } : {}), ...(depth !== undefined ? { depth: String(depth) } : {}) });
  const text = opt.file ? outline(fileDoc(), { node: part.node, depth }) : await (await ask(mapUrl(name, `/outline${q.size ? `?${q}` : ''}`))).text();
  if (text.startsWith('refused: ')) fail(text.trim(), 1);
  say(text);
} else if (command === 'export') {
  // the map as a JSON file that names its schema, on standard output
  const file = opt.file ? mup.jsonFile(fileDoc()) : await (await ask(mapUrl(mapName(), '/export'))).json();
  say(JSON.stringify(file, null, 1));
} else if (command === 'find') {
  const name = mapName();
  const q = rest.join(' ');
  const hits = opt.file ? find(fileDoc(), q) : await (await ask(mapUrl(name, `/find?q=${encodeURIComponent(q)}`))).json();
  if (opt.json) show(hits);
  else for (const h of hits) say(`[${h.short}] ${String(h.title).replace(/\s*\n\s*/g, ' ')}${h.path.length ? `   (in ${h.path.join(' > ')})` : ''}`);
  if (!hits.length) process.exit(1);
} else if (command === 'node') {
  const name = mapName();
  const out = opt.file ? nodeView(fileDoc(), rest[0]) : await (await ask(mapUrl(name, `/node?id=${encodeURIComponent(rest[0] ?? '')}`))).json();
  if (out.refused) fail(`refused: ${out.refused}`, 1);
  show(out);
} else if (command === 'log') {
  const name = mapName();
  const since = (rest.find((r) => r.startsWith('since=')) || 'since=0').slice(6);
  const entries = await (await ask(mapUrl(name, `/log?since=${Number(since) || 0}`))).json();
  if (opt.json) show(entries);
  else for (const e of entries) say(`${String(e.rev).padStart(4)}  ${e.at}  ${e.by}: ${JSON.stringify(e.verb)}`);
} else if (command === 'watch') {
  const name = mapName();
  if (session) {
    session.watch((event, data) => {
      if (opt.json) show({ event, ...data });
      else if (event === 'verb') say(`${String(data.rev).padStart(4)}  ${data.by}: ${JSON.stringify(data.verb)}`);
    });
    await new Promise((resolve) => session.on('ended', resolve));
    process.exit(0);
  }
  const res = await ask(mapUrl(name, '/feed'));
  if (!res.ok) fail((await res.json()).error || 'Could not watch', 1);
  let buffer = '';
  for await (const chunk of res.body) {
    buffer += Buffer.from(chunk).toString('utf8');
    let cut;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const event = (block.match(/^event: (.*)$/m) || [])[1];
      const data = JSON.parse((block.match(/^data: (.*)$/m) || [, '{}'])[1]);
      if (opt.json) show({ event, ...data });
      else if (event === 'verb') say(`${String(data.rev).padStart(4)}  ${data.by}: ${JSON.stringify(data.verb)}`);
      else say(`${String(data.rev ?? '').padStart(4)}  (${event}${data.by ? ` by ${data.by}` : ''})`);
    }
  }
} else if (command === 'stay') {
  if (!session) fail('"stay" is for a shared map: give the link with --share.');
  let readAt = null; // the revision at which the caller last read the whole map (the outline): what a batch is checked against
  let shown = null;
  const touching = (ids, forMs) => {
    clearTimeout(shown);
    session.setMe({ sel: ids.length ? ids.slice(0, 30).map(String) : null });
    if (ids.length && forMs) shown = setTimeout(() => session.setMe({ sel: null }), forMs);
  };
  // A shared map started from a file is kept in that file by the one who started it, for as long as it stays:
  // written a few seconds after each change by anyone, and only while the file is still as it was last left.
  // If something else has changed the file, or it is gone, nothing is written and keeping stops.
  const mine = () => started().find((e) => secretOf(e.link) === secretOf(opt.share)) || null;
  let keepTimer = null;
  let notKept = '';
  const keep = () => {
    keepTimer = null;
    const r = mine();
    if (!r || !r.file || notKept) return;
    try {
      if (sum(fs.readFileSync(r.file, 'utf8')) !== r.kept) notKept = 'the file was changed some other way';
    } catch {
      notKept = 'the file was moved or deleted';
    }
    if (notKept) return void process.stderr.write(`no longer kept in ${r.file}: ${notKept}\n`);
    const text = asFile(r.file, session.host.json(), r.named);
    if (sum(text) === r.kept) return;
    try {
      fs.writeFileSync(r.file, text);
      keepStarted(started().map((e) => (secretOf(e.link) === secretOf(opt.share) ? { ...e, kept: sum(text) } : e)));
    } catch (err) {
      process.stderr.write(`could not keep ${r.file} just now: ${err.message}\n`);
    }
  };
  if (mine() && mine().file) {
    session.on('feed', () => {
      clearTimeout(keepTimer);
      keepTimer = setTimeout(keep, 2500);
    });
    keepTimer = setTimeout(keep, 0); // what was done while nobody of ours was here
  }
  const kept = () => {
    const r = mine();
    return r && r.file ? { file: r.file, ...(notKept ? { notKept } : {}) } : {};
  };
  const who = () => [...session.peers.values()].filter((p) => p.name).map((p) => ({ name: p.name, kind: p.kind || 'person', selected: Array.isArray(p.sel) ? p.sel : [], ...(Number.isFinite(p.v) ? {} : { old: true }) }));
  // What was done since a revision, in few words: who, which verb, and the nodes it named or wrote, each with its
  // text and what it is under as they are now (null: no longer there). Having read it, the caller knows the map as it is, as after an outline.
  const changes = (r) => {
    const since = r.since !== undefined && r.since !== null ? Number(r.since) : readAt;
    if (since === null || !Number.isFinite(since)) return { refused: 'Since which revision? Read the outline first, or say "since".', code: 'unread' };
    const doc = mup.parse(session.host.json());
    const now = new Map(); // each node as it is now: its text and what it is under
    mup.walk(doc, (n, parent) => now.set(String(n.id), { text: String(n.title ?? '').replace(/\s*\n\s*/g, ' ').slice(0, 80), under: parent ? String(parent.id) : null }));
    // every node a verb names, so that one it deleted or moved is told of even where the log does not list it
    const named = (v) => (!v || typeof v !== 'object' ? [] : [...(Array.isArray(v.nodes) ? v.nodes : []), ...(Array.isArray(v.link) ? v.link : []), ...(Array.isArray(v.places) ? v.places.map((p) => p && p.node) : []), ...['node', 'parent', 'from', 'to', 'id'].map((k) => v[k]), ...(Array.isArray(v.verbs) ? v.verbs.flatMap(named) : [])].filter((id) => id !== undefined && id !== null && typeof id !== 'object'));
    const all = session.log.filter((e) => e.rev > since && e.verb && e.verb.verb !== 'start' && !e.refused);
    const whole = (e) => e.verb.verb === 'undo' || e.verb.verb === 'redo';
    // the caller's own changes it knows already: they are counted, not listed (an undo is listed whoever made it)
    const yours = all.filter((e) => e.by === opt.by && !whole(e)).length;
    const list = all
      .filter((e) => e.by !== opt.by || whole(e))
      .map((e) => {
        const ids = [...new Set([...(e.made || []), ...(e.changed || []), ...(e.gone || []), ...named(e.verb)].map(String))];
        return { rev: e.rev, by: e.by, verb: e.verb.verb, ...(whole(e) ? { of: e.of, reread: true } : { nodes: Object.fromEntries(ids.map((id) => [id, now.get(id) ?? null])) }) };
      });
    const reread = list.some((c) => c.reread);
    // an undo or redo can change anything: only the outline says what
    if (!reread && readAt !== null && since <= readAt) readAt = session.head;
    return { changes: list, since, ...(yours ? { yours } : {}), ...(reread ? { reread: 'An undo or redo was among them, which can change anything: read the outline again.' } : {}) };
  };
  const view = async (r) => {
    const q = new URLSearchParams();
    if (r.view === 'find') q.set('q', String(r.q ?? ''));
    if (r.view === 'node') q.set('id', String(r.node ?? ''));
    if (r.view === 'log') q.set('since', String(Number(r.since) || 0));
    const part = r.view === 'outline' && ((r.node !== undefined && r.node !== null && r.node !== '') || r.depth !== undefined);
    if (part && r.node !== undefined && r.node !== null) q.set('node', String(r.node));
    if (part && r.depth !== undefined) q.set('depth', String(Number(r.depth)));
    if (r.view === 'who') return { who: who(), ...kept() };
    if (r.view === 'changes') return changes(r);
    if (!['outline', 'find', 'node', 'log', 'export'].includes(r.view)) return { refused: `"${r.view}" is not a view. The views here are: outline, find, node, changes, log, who, export.` };
    const res = await session.request('GET', r.view, undefined, q);
    if (r.view !== 'outline') return { [r.view]: await res.json() };
    const text = await res.text();
    if (text.startsWith('refused: ')) return { refused: text.slice(9).trim() };
    // only the whole outline shows the whole map: one node or one branch says nothing of the others
    if (!part) readAt = Number(res.headers.get('X-Map-Rev'));
    return { outline: text };
  };
  // One request, one answer; 'leave' when it asks to go.
  const take = async (r) => {
    const id = r && r.id !== undefined ? { id: r.id } : {};
    try {
      if (!r || typeof r !== 'object') return { error: 'A request is one JSON object on a line.' };
      if (r.leave) return 'leave';
      if (r.end) {
        if (!ownerOf(opt.share)) return { ...id, refused: 'Only the one who started a shared map can end it, and this one was not started from here.', code: 'owner' };
        if (keepTimer) (clearTimeout(keepTimer), keep());
        session.end();
        keepStarted(started().filter((e) => secretOf(e.link) !== secretOf(opt.share)));
        return { ...id, ending: true, title: session.title };
      }
      if (r.stop) {
        if (!ownerOf(opt.share)) return { ...id, refused: 'Only the one who started a shared map can stop sharing it, and this one was not started from here.', code: 'owner' };
        if (keepTimer) (clearTimeout(keepTimer), keep());
        const until = await session.unshare();
        if (!until) return { ...id, refused: 'It could not be stopped just now: the shared map is not connected.', code: 'refused' };
        keepStarted(started().map((e) => (secretOf(e.link) === secretOf(opt.share) ? { ...e, stopped: until } : e)));
        return { ...id, stopped: true, title: session.title, until: new Date(until).toISOString().slice(0, 10) };
      }
      if (Array.isArray(r.touching)) return touching(r.touching), { ...id, touching: r.touching, rev: session.head };
      if (r.view) return { ...id, ...(await view(r)), rev: session.head };
      if (r.do) {
        // a batch is checked against what the caller last read, unless it says otherwise (null: no check)
        if (r.do.verb === 'batch' && r.do.since === undefined && readAt === null) return { ...id, refused: 'Read the outline first, so the batch can be checked against what you read; or say "since" yourself (null for no check).', code: 'unread', rev: session.head };
        const verb = r.do.verb === 'batch' && r.do.since === undefined ? { ...r.do, since: readAt } : r.do.verb === 'batch' && r.do.since === null ? { verb: 'batch', verbs: r.do.verbs } : r.do;
        const out = await send('shared', verb, { anyway: r.anyway === true || opt.anyway });
        if (out.done) touching([...(out.made || []), ...(out.changed || [])], 4000); // where the work was, for a moment
        return { ...id, ...out, ...(out.done ? {} : { rev: session.head }) };
      }
      return { ...id, error: 'A request has "view", "do", "touching" or "leave".' };
    } catch (err) {
      return { ...id, ...(err.code ? { refused: err.message, code: err.code } : { error: err.message }) };
    }
  };
  const parsed = (line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  };
  const hello = () => ({ here: opt.by, rev: session.head, title: session.title, who: who(), pid: process.pid, ...(ownerOf(opt.share) ? { yours: true } : {}), ...kept(), ...(starting ? { link: opt.share } : {}) });
  if (opt.at) {
    // Kept by "mm join": requests come one to a connection on a socket only this user can reach.
    // Nothing is printed. It goes when told to, when the share ends, or when nobody has asked for a while.
    let turn = Promise.resolve();
    let idle = null;
    const go = (code = 0) => {
      if (keepTimer) (clearTimeout(keepTimer), keep()); // what was waiting to be kept is kept before going
      clearTimeout(shown);
      session.close();
      server.close();
      if (process.platform !== 'win32') fs.rmSync(opt.at, { force: true });
      setTimeout(() => process.exit(code), 50);
    };
    const rest = () => {
      clearTimeout(idle);
      idle = setTimeout(() => (process.stderr.write(`left: nothing was asked for ${STAY_IDLE_MIN} minutes\n`), go()), STAY_IDLE_MIN * 60000);
    };
    const server = net.createServer((conn) => {
      let buffer = '';
      conn.setEncoding('utf8');
      conn.on('error', () => {});
      conn.on('data', (d) => {
        buffer += d;
        const cut = buffer.indexOf('\n');
        if (cut < 0 || conn.asked) return;
        conn.asked = true;
        rest();
        const r = parsed(buffer.slice(0, cut));
        turn = turn.then(async () => {
          const out = r && r.hello ? hello() : await take(r);
          if (out === 'leave') {
            conn.end(JSON.stringify({ left: true, pid: process.pid }) + '\n');
            return go();
          }
          conn.end(JSON.stringify(out) + '\n');
        });
      });
    });
    session.on('ended', (why) => {
      process.stderr.write(`ended: ${why}\n`);
      go();
    });
    server.on('error', (err) => fail(`Could not listen for requests: ${err.message}`));
    server.listen(opt.at);
    rest();
    await new Promise(() => {});
  }
  const { createInterface } = await import('node:readline');
  const answer = (o) => say(JSON.stringify(o));
  session.on('ended', (why) => {
    answer({ ended: why });
    process.exit(0);
  });
  const { who: _, pid: __, link: ___, file: ____, ...first } = hello();
  answer(first);
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    const out = await take(parsed(line));
    if (out === 'leave') break;
    answer(out);
  }
  clearTimeout(shown);
  session.close();
  answer({ left: true });
  process.exit(0);
} else if (command === 'join') {
  if (!opt.share) fail('Which shared map? Put its link in $MURMUR_SHARE (or give it with --share, or --started <n>).');
  await stayIn({ MURMUR_SHARE: opt.share, MURMUR_START: '' });
} else if (command === 'start') {
  let map;
  try {
    map = opt.file ? JSON.parse(fs.readFileSync(opt.file, 'utf8')) : null;
  } catch (err) {
    fail(`Could not read ${opt.file}: ${err.message}`, 1);
  }
  const doc = map ? mup.parse(map) : null;
  const title = String(verbFrom('start', rest.filter((r) => r.includes('='))).title ?? (rest.join(' ') || (doc ? doc.roots[0].title : 'New map'))).replace(/\s+/g, ' ').slice(0, 200);
  const page = opt.page || env('PAGE') || 'https://adamhunger.dev/murmur/';
  // the one that stays makes the link and its key, keeps them, and says the link once, here
  await stayIn({ MURMUR_SHARE: '', MURMUR_START: JSON.stringify({ page, title, ...(opt.file ? { file: path.resolve(opt.file) } : {}) }) }); // the map itself by its path: it may be far too large for an environment
} else if (command === 'started') {
  const list = started();
  if (opt.json) show(list.map((e, i) => ({ n: i + 1, title: e.title, at: e.at, ...(e.stopped ? { stopped: new Date(e.stopped).toISOString().slice(0, 10) } : {}) })));
  else if (!list.length) say('No shared maps started from here are still kept.');
  else list.forEach((e, i) => say(`${String(i + 1).padStart(3)}  ${e.at.slice(0, 10)}  ${e.title}${e.stopped ? `  (no longer shared; it goes on ${new Date(e.stopped).toISOString().slice(0, 10)})` : ''}`)); // never the links: each is a key
} else if (command === 'stop') {
  // Stop sharing, with days of grace: what "Stop sharing" does in the editor.
  const at = place();
  const here = opt.share ? null : await knock(at, { hello: true }, 1500).catch(() => null);
  let out;
  if (here) {
    out = await knock(at, { stop: true }, 8000).catch((err) => fail(noSession(at, err)));
    if (out.refused) fail(`refused: ${out.refused}`, 1);
  } else {
    const link = opt.share;
    if (!link) fail('Stop sharing which map? Join it first, or say --started <n> (see "mm started").');
    const owner = ownerOf(link);
    if (!owner) fail('Only the one who started a shared map can stop sharing it, and this one was not started from here.', 1);
    const { openShare } = await import('./lib/share.js');
    const s = await openShare({ link, owner }).catch((err) => fail(`Could not open the shared map: ${err.message}`, 1));
    const until = await s.unshare();
    const title = s.title;
    s.close();
    if (!until) fail('It could not be stopped just now.', 1);
    keepStarted(started().map((e) => (secretOf(e.link) === secretOf(link) ? { ...e, stopped: until } : e)));
    out = { stopped: true, title, until: new Date(until).toISOString().slice(0, 10) };
  }
  say(JSON.stringify({ stopped: true, title: out.title, until: out.until }));
  process.exit(0);
} else if (command === 'end') {
  const at = place();
  const here = opt.share ? null : await knock(at, { hello: true }, 1500).catch(() => null);
  let link = opt.share;
  if (here) {
    const out = await knock(at, { end: true }, 5000).catch((err) => fail(noSession(at, err)));
    if (out.refused) fail(`refused: ${out.refused}`, 1);
  } else {
    if (!link) fail('End which shared map? Join it first, or say --started <n> (see "mm started").');
    const owner = ownerOf(link);
    if (!owner) fail('Only the one who started a shared map can end it, and this one was not started from here.', 1);
    const { openShare } = await import('./lib/share.js');
    let s;
    try {
      s = await openShare({ link, owner });
    } catch (err) {
      if (!err.gone) fail(`Could not open the shared map: ${err.message}`);
    }
    if (s) {
      const done = new Promise((r) => s.on('ended', r));
      s.end();
      await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]);
    }
  }
  const which = here ? here.title : (started().find((e) => secretOf(e.link) === secretOf(link)) || {}).title;
  if (link) keepStarted(started().filter((e) => secretOf(e.link) !== secretOf(link)));
  say(JSON.stringify({ ended: true, title: which })); // by name: the numbers in "mm started" move up when one is ended
  process.exit(0);
} else if (command === 'ask') {
  const at = place();
  const request = requestFrom(rest);
  const out = await knock(at, request).catch((err) => fail(noSession(at, err)));
  if (opt.json) say(JSON.stringify(out));
  else if (typeof out.outline === 'string') say(`${out.outline}(revision ${out.rev})`);
  else if (out.export) say(JSON.stringify(out.export, null, 1)); // the file itself, ready to be kept: mm ask export > plan.json
  else if (out.done) say(JSON.stringify({ done: true, rev: out.rev, ...(out.made?.length ? { made: out.made } : {}), changed: out.changed || [], ...(out.of !== undefined ? { of: out.of } : {}) })); // the verb itself the caller has; --json gives all
  else say(JSON.stringify(out));
  process.exit(out.error ? 2 : out.refused ? 1 : 0);
} else if (command === 'leave') {
  const at = place();
  const out = await knock(at, { leave: true }, 5000).catch(() => null);
  const pid = out ? out.pid : Number(fs.existsSync(at.pid) ? fs.readFileSync(at.pid, 'utf8') : NaN);
  const alive = () => {
    try {
      return Number.isInteger(pid) && (process.kill(pid, 0), true);
    } catch {
      return false;
    }
  };
  // told to go, it goes; this waits to see that it has, so nothing is left listed among those here
  for (const end = Date.now() + 5000; out && alive() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
  if (out && alive()) process.kill(pid); // it was started by "mm join" here, and has been asked
  fs.rmSync(at.pid, { force: true });
  if (!out) fail(noSession(at), 1);
  say(JSON.stringify({ left: true }));
  process.exit(0);
} else if (command === 'new') {
  if (!opt.file) fail('"new" makes a map file: say where with --file <path>.');
  const title = verbFrom('new', rest.filter((r) => r.includes('='))).title ?? rest.join(' ');
  try {
    fs.writeFileSync(opt.file, asFile(opt.file, mup.serialize(mup.newDoc(title || 'New map'))), { flag: 'wx' });
  } catch (err) {
    fail(err.code === 'EEXIST' ? `${opt.file} is already there: "new" never writes over a map.` : `Could not write ${opt.file}: ${err.message}`, 1);
  }
  say(outline(fileDoc()));
} else if (command === 'do') {
  const name = mapName();
  let verb;
  try {
    verb = JSON.parse(rest.join(' '));
  } catch {
    fail('After the map, give the verb as JSON: mm do Plans \'{"verb":"rename","node":"12","title":"New"}\'');
  }
  await carryOut(name, verb);
} else if (verbNames.includes(command)) {
  const name = mapName();
  await carryOut(name, verbFrom(command, rest));
} else {
  fail(`"${command}" is not a command or a verb. Try: mm help`);
}
if (session) process.exit(0); // the connection would otherwise keep the program running

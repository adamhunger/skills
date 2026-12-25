// A shared map, from one participant's side. Runs in a browser and in Node.
//
// Everyone holds the whole map. Changes travel as sealed envelopes through a
// relay that numbers them and cannot read them (relay/room.js). Each
// participant carries out the same envelopes in the same order on a MapHost
// of their own, so all arrive at the same map, the same history for Undo,
// and the same log of who did what.
//
// The link is the key:  <page>#join=<secret>
// From the secret come the room's name at the relay, a token that lets the
// holder in, and the key that seals what is sent. The relay learns the first
// two and never the third; the part after # is not sent to any server.
//
//   const s = await openShare({ link, start: { map, title } })   start a share
//   const s = await openShare({ link })                          join one
//   await s.submit(verb, by, { joins, tag })   -> { done, rev, entry... } or throws { code, message }
//   s.watch(on)            on('verb' | 'hello', data), as the local server's feed does
//   s.setMe({ name, colour, ... })   s.peers   s.on('peers' | 'state' | 'ended', fn)
//
// A change made while not connected waits its turn and is sent when the
// connection returns, on top of whatever the others did meanwhile. One that
// no longer fits then (its node was removed, say) is refused, by everyone
// alike. What is waiting does not survive closing the page.

import * as mup from './mup.js';
import { MapHost } from './host.js';
import { run, runBatch, outline, find, node as nodeView } from './verbs.js';

const te = new TextEncoder();
const td = new TextDecoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const fail = (code, message, more = {}) => Object.assign(new Error(message), { code, status: 409, ...more });

// A participant's name: printable ASCII only (no accents, no look-alikes, no
// invisible characters), single spaces, none at the ends, at most 16. Two
// names are the same if they differ only in capitals.
export const cleanName = (n) => (typeof n === 'string' ? n.replace(/[^\x20-\x7E]/g, '').replace(/ +/g, ' ').trim().slice(0, 16).trim() : '');
export const sameName = (a, b) => cleanName(a) !== '' && cleanName(a).toLowerCase() === cleanName(b).toLowerCase();

// Who leads and who follows. `all` is everyone here, each { id, epoch, g, lead }:
// g is the group they chose (null if none), lead the turn at which they took
// its lead (0 if never). A group is named after the one first followed,
// `<their id>.<their epoch>`; they belong to it without saying so. Its leader
// is whoever holds the highest turn, or the one it is named after if nobody
// has taken a turn. A group of one, or with no leader, is no group.
export function groupsOf(all) {
  const own = (p) => `${p.id}.${p.epoch}`;
  const chosen = new Set(all.map((p) => p.g).filter(Boolean));
  const of = new Map();
  const members = new Map();
  for (const p of all) {
    const g = p.g || (chosen.has(own(p)) ? own(p) : null);
    of.set(p, g);
    if (g) members.set(g, [...(members.get(g) || []), p]);
  }
  const leader = new Map();
  for (const [g, list] of members) {
    if (list.length < 2) continue;
    const top = Math.max(...list.map((p) => p.lead));
    const who = top > 0 ? list.filter((p) => p.lead === top).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0] : list.find((p) => own(p) === g && !p.g);
    if (who) leader.set(g, who);
  }
  const role = (p) => {
    const l = leader.get(of.get(p));
    return !l ? 'alone' : l === p ? 'leads' : 'follows';
  };
  return { all, of, members, leader, role };
}

// An id for a new node that nobody else will pick at the same moment.
export const randomId = () => 'n' + [...random(9)].map((b) => (b % 36).toString(36)).join('');

export const newSecret = () => b64(random(32));
export const linkFor = (page, secret) => `${String(page).split('#')[0]}#join=${secret}`;
export function readLink(link) {
  const found = /#join=([A-Za-z0-9_-]{43})$/.exec(String(link).trim());
  if (!found) return null;
  const page = String(link).trim().split('#')[0];
  return { page, secret: found[1] };
}
const NOT_SHARED = 'This map is no longer shared, so it cannot be changed here. Keep a copy to go on working on it.';

// Where a page's relay is: beside it.
export const relayFor = (page) => new URL('relay/', new URL(page.endsWith('/') || page.endsWith('.html') ? page : page + '/')).href.replace(/^http/, 'ws');

async function keysFrom(secret) {
  const base = await crypto.subtle.importKey('raw', unb64(secret), 'HKDF', false, ['deriveBits', 'deriveKey']);
  const salt = te.encode('mindmap share v1');
  const bits = (info, n) => crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode(info) }, base, n * 8);
  return {
    room: b64(await bits('room', 16)),
    token: b64(await bits('token', 32)),
    key: await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('key') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  };
}
// Sealed for a purpose: an envelope sealed as number 7 does not open as number 8.
async function seal(key, purpose, value) {
  const iv = random(12);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(purpose) }, key, te.encode(JSON.stringify(value)));
  const out = new Uint8Array(12 + sealed.byteLength);
  out.set(iv);
  out.set(new Uint8Array(sealed), 12);
  return out;
}
async function unseal(key, purpose, bytes) {
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: te.encode(purpose) }, key, bytes.subarray(12));
  return JSON.parse(td.decode(plain));
}

// What this copy understands. A change that needs more (`needs` in its envelope) stops an older page,
// which would otherwise skip it and go on with a different map from everyone else's. Each says its
// number among what it says of itself (`v`), so nothing that needs more is sent while an older one is here.
//   2  a batch of verbs as one change
export const PROTOCOL = 2;

// The parts of what one says of oneself that change many times a second
export const MOVING = ['cursor', 'view', 'sel', 'drag', 'box', 'tap'];

const MAX = 11 * 2 ** 20; // under the relay's limit for one envelope

// Cloudflare's list prices, read from its Durable Objects and Workers pricing
// pages on 2026-12-19. What an account pays is less: each month's included
// allowance comes off first.
export const RATES = { read: '2026-12-19', request: 0.15 / 1e6, workerRequest: 0.3 / 1e6, gbSecond: 12.5 / 1e6, rowWritten: 1 / 1e6, rowRead: 0.001 / 1e6, gbMonth: 0.2, memoryGb: 0.128, messagesPerRequest: 20 };
export function costOf(m) {
  const requests = m.connects + m.messages / RATES.messagesPerRequest;
  const parts = {
    requests: requests * RATES.request + m.connects * RATES.workerRequest,
    time: (m.activeMs / 1000) * RATES.memoryGb * RATES.gbSecond,
    storage: m.rowsWritten * RATES.rowWritten + m.rowsRead * RATES.rowRead,
  };
  return { ...parts, soFar: parts.requests + parts.time + parts.storage, keptPerMonth: (m.stored / 2 ** 30) * RATES.gbMonth };
}

class Session {
  constructor({ url, keys, secret, page, start, owner, Socket }) {
    Object.assign(this, { url, keys, secret, page, start, owner, Socket });
    this.head = 0; // the number of the last envelope carried out here
    this.host = null;
    this.title = start ? start.title : '';
    this.log = [];
    this.peers = new Map(); // conn -> what they last said of themselves
    this.me = null;
    this.live = false;
    this.ended = false;
    this.owns = false;
    this.closedUntil = null;
    this.queue = []; // changes waiting to be kept by the relay, in order
    this.listeners = new Map();
    this.inbox = Promise.resolve();
    this.retry = 0;
    this.meters = [];
    this.opened = new Promise((resolve, reject) => (this.settle = { resolve, reject }));
    this.opened.catch(() => {});
    this.connect();
  }
  on(kind, fn) {
    if (!this.listeners.has(kind)) this.listeners.set(kind, new Set());
    this.listeners.get(kind).add(fn);
    return () => this.listeners.get(kind).delete(fn);
  }
  emit(kind, data) {
    for (const fn of this.listeners.get(kind) || []) fn(data);
  }

  connect() {
    if (this.ended || this.closedByUs) return;
    const ws = new this.Socket(this.url + this.keys.room);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', token: this.keys.token, from: this.head, ...(this.start && !this.head ? { create: true } : {}), ...(this.owner ? { owner: this.owner } : {}) }));
    ws.onmessage = (e) => {
      const data = e.data;
      this.inbox = this.inbox.then(() => (ws === this.ws ? this.take(data) : null)).catch((err) => this.emit('fault', err));
    };
    ws.onclose = () => {
      if (ws !== this.ws) return;
      this.inbox = this.inbox.then(() => {
        const was = this.live;
        this.live = false;
        for (const item of this.queue) item.sent = false;
        this.peers.clear();
        if (was) this.emit('peers'), this.emit('state');
        if (this.ended || this.closedByUs) return;
        const wait = Math.min(8000, 500 * 2 ** this.retry++);
        this.timer = setTimeout(() => this.connect(), wait);
      });
    };
    ws.onerror = () => {};
  }
  // Try again now (the browser says the network is back).
  nudge() {
    if (this.live || this.ended || this.closedByUs) return;
    clearTimeout(this.timer);
    if (!this.ws || this.ws.readyState > 1) this.connect();
  }

  async take(data) {
    if (typeof data === 'string') {
      const msg = JSON.parse(data);
      if (msg.t === 'ready') {
        this.conn = msg.conn;
        this.owns = msg.owner;
        this.closedUntil = msg.closed || null; // sharing was stopped: when the map goes from the relay
        this.retry = 0;
        if (msg.head < this.head) return this.stop('The shared map at the relay is older than the one here. It may have been ended and started again.', 'gone');
        this.live = true;
        for (const c of msg.peers) this.peers.set(c, this.peers.get(c) || {});
        if (this.start && this.head === 0 && !this.queue.some((q) => q.start)) this.queue.unshift({ start: true, id: random(16), content: { k: 'start', map: this.start.map, title: this.start.title, at: new Date().toISOString() }, resolve() {}, reject: (err) => this.settle.reject(err) });
        if (this.host) this.settle.resolve(this);
        this.emit('peers');
        this.emit('state');
        this.emit('feed', ['hello', { rev: this.head }]);
        this.announce(true);
        return this.pump();
      }
      if (msg.t === 'no') {
        const why = { gone: 'This shared map is no longer there: it was ended, or nobody opened it for a long time.', key: 'This link does not open that shared map.', many: 'Too many are connected to this shared map already.', busy: 'Too many shared maps are being started just now. Try again in a few minutes.', owner: 'Only the one who started the share can end it.' }[msg.why] || 'The relay refused.';
        if (msg.why === 'owner') return this.emit('refused', why);
        return this.stop(why, msg.why);
      }
      if (msg.t === 'closed') {
        // the one who shared it has stopped: it can still be read and copied until then
        this.closedUntil = msg.until;
        this.emit('state');
        return this.emit('closed', msg.until);
      }
      if (msg.t === 'stale') {
        const item = this.queue[0];
        if (item && hex(item.id) === msg.id) item.sent = false;
        return this.pump();
      }
      if (msg.t === 'full') {
        const item = this.queue[0];
        if (item && hex(item.id) === msg.id) {
          this.queue.shift();
          item.reject(msg.why === 'closed' ? fail('closed', NOT_SHARED) : fail('refused', msg.why === 'size' ? 'That is too large to share (the limit for one change is about 11 MB).' : 'This shared map is full: the relay keeps at most 64 MB for one map.'));
        }
        return this.pump();
      }
      if (msg.t === 'joined') {
        this.peers.set(msg.conn, {});
        this.emit('peers');
        return this.announce(true); // whole, for the one who has just come
      }
      if (msg.t === 'left') {
        this.peers.delete(msg.conn);
        return this.emit('peers');
      }
      if (msg.t === 'meter') {
        for (const m of this.meters.splice(0)) m(msg);
        return;
      }
      if (msg.t === 'ended') return this.stop('This shared map was ended by the one who started it.', 'ended');
      return;
    }
    const bytes = new Uint8Array(data);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes[0] === 2) {
      const conn = view.getUint32(1);
      try {
        const said = await unseal(this.keys.key, 'presence', bytes.subarray(5));
        const was = this.peers.get(conn);
        if (!was) return; // gone while this was read
        if (Number.isFinite(said.n) && Number.isFinite(was.n) && said.n <= was.n) return; // overtaken by a later one
        if (said['~'] === 1) {
          // only what moved: the rest stands as it was last said whole
          const { '~': _, ...moved } = said;
          this.peers.set(conn, { ...was, ...moved, conn });
        } else this.peers.set(conn, { ...said, conn });
        this.emit('peers', conn);
      } catch {}
      return;
    }
    if (bytes[0] !== 1) return;
    const number = view.getUint32(1);
    if (number <= this.head) return;
    if (number !== this.head + 1) return this.ws.close(); // something was missed: connect again and ask from where we are
    const id = hex(bytes.subarray(5, 21));
    let content = null;
    try {
      content = await unseal(this.keys.key, `envelope ${number}`, bytes.subarray(21));
    } catch {}
    // a change made by a newer copy than this one: to skip it would be to go on with a different map from the others'
    if (content && Number.isFinite(content.needs) && content.needs > (this.understands ?? PROTOCOL)) return this.stop('This page is older than a change just made to this map. Reload the page to go on.', 'old');
    this.head = number;
    const mine = this.queue[0] && hex(this.queue[0].id) === id ? this.queue.shift() : null;
    if (content && content.k === 'start' && !this.host) {
      // Everyone carries out the same verbs and must reach the same map, so nothing here may make up an id:
      // a verb that creates nodes names their ids (pump sees to that for ours), or it is refused by all alike.
      this.host = new MapHost(content.map, {
        clock: () => this.at,
        newId: () => {
          throw new Error('it makes new nodes without naming their ids');
        },
      });
      this.title = content.title;
      this.log.push({ rev: number, by: content.by || '', at: content.at, verb: { verb: 'start' } });
      if (mine) mine.resolve();
      if (this.live) this.settle.resolve(this);
      return this.pump();
    }
    if (!content || content.k !== 'verb' || !this.host) {
      // nothing we can carry out: everyone skips it alike
      this.log.push({ rev: number, by: '', at: '', verb: null, refused: 'unreadable' });
      if (mine) mine.reject(fail('refused', 'That change could not be read back.'));
      this.emit('feed', ['hello', { rev: this.head }]);
      return this.pump();
    }
    this.at = content.at;
    let out;
    try {
      out = this.host.submit(content.verb, content.by, undefined, { joins: content.joins === true, number });
    } catch (err) {
      out = { refused: `The change could not be carried out: ${err.message}`, code: 'refused' };
    }
    const state = { rev: number, canUndo: this.host.canUndo(), canRedo: this.host.canRedo() };
    if (out.done) {
      const entry = { ...out.entry, ...state };
      this.log.push({ ...out.entry, rev: number });
      if (mine) mine.resolve({ done: true, ...entry });
      // whose it is comes from our own queue, never from inside the envelope, where anyone could write our tag
      this.emit('feed', ['verb', { ...entry, tag: mine ? mine.tag : undefined }]);
    } else {
      this.log.push({ rev: number, by: content.by, at: content.at, verb: content.verb, refused: out.refused });
      if (mine) mine.reject(fail(out.code || 'refused', out.refused, out.conflict ? { conflict: out.conflict } : {}));
      this.emit('feed', ['hello', { rev: this.head }]); // the number moved on though the map did not
    }
    this.emit('changed');
    return this.pump();
  }

  // `code` says why: 'ended' and 'gone' mean the shared map is no more; the others, that we could not get in just now
  stop(why, code = 'refused') {
    const ended = code === 'ended' || code === 'gone';
    this.stopCode = code;
    this.ended = true;
    this.live = false;
    this.why = why;
    const err = fail(ended ? 'ended' : 'refused', why, { gone: ended });
    this.settle.reject(err);
    for (const item of this.queue.splice(0)) item.reject(err);
    try {
      this.ws.close();
    } catch {}
    this.emit('state');
    this.emit('ended', why);
  }
  close() {
    this.closedByUs = true;
    this.live = false;
    clearTimeout(this.timer);
    try {
      this.ws.close();
    } catch {}
    const err = fail('refused', 'The shared map was closed here.');
    this.settle.reject(err);
    for (const item of this.queue.splice(0)) item.reject(err);
  }

  // Send the first waiting change, made on top of the newest envelope.
  async pump() {
    if (!this.live || this.pumping) return;
    const item = this.queue[0];
    if (!item || item.sent) return;
    this.pumping = true;
    let again = false; // whether there is something to try at once afterwards
    try {
      let content = item.content;
      if (!item.start) {
        if (!this.host) return;
        const name = item.verb && item.verb.verb;
        if (name !== 'undo' && name !== 'redo' && !item.complete) {
          // carry it out on a copy first: to refuse at once what cannot be done, and to settle the ids of anything new
          const trial = name === 'batch' ? runBatch(mup.parse(this.host.json()), item.verb, { newId: randomId }) : run(mup.parse(this.host.json()), item.verb, { newId: randomId });
          if (!trial.done) {
            this.queue.shift();
            item.reject(fail('refused', trial.refused));
            again = true;
            return;
          }
          item.verb = trial.verb;
          item.complete = true;
        }
        content = { k: 'verb', verb: item.verb, by: item.by, joins: item.joins, at: new Date().toISOString(), ...(name === 'batch' ? { needs: 2 } : {}) };
      }
      const base = this.head;
      const sealed = await seal(this.keys.key, `envelope ${base + 1}`, content);
      if (sealed.length > MAX) {
        this.queue.shift();
        const mb = (sealed.length / 2 ** 20).toFixed(1);
        item.reject(fail('refused', item.start ? `This map is too large to share: it is ${mb} MB and the limit is about 11 MB. Pictures are usually most of a map's size.` : `That is too large to share: ${mb} MB, and the limit for one change is about 11 MB.`));
        again = true;
        return;
      }
      if (!this.live || this.head !== base || this.queue[0] !== item) return void (again = true); // the map moved on while it was being sealed: again
      const out = new Uint8Array(21 + sealed.length);
      out[0] = 1;
      new DataView(out.buffer).setUint32(1, base);
      out.set(item.id, 5);
      out.set(sealed, 21);
      item.sent = true;
      this.ws.send(out);
    } finally {
      this.pumping = false;
      if (again && this.live && this.queue[0] && !this.queue[0].sent) queueMicrotask(() => this.pump());
    }
  }

  // Ask for a change. Answers when the relay has kept it and it has been
  // carried out here; until then it waits, through any loss of connection.
  submit(verb, by = 'someone', { joins = false, tag, complete = false } = {}) {
    if (this.ended) return Promise.reject(fail('ended', this.why));
    if (this.closedUntil) return Promise.reject(fail('closed', NOT_SHARED));
    return new Promise((resolve, reject) => {
      this.queue.push({ verb, by: String(by), joins: joins === true, tag, complete, id: random(16), resolve, reject });
      this.emit('state');
      this.pump();
    }).finally(() => this.emit('state'));
  }
  get waiting() {
    return this.queue.length;
  }

  // Say who and where we are. Passed on to the others and kept by nobody.
  setMe(me) {
    this.me = { ...this.me, ...me };
    this.announce();
  }
  // Who we are is said whole when it changes, and to whoever joins. What moves
  // (MOVING: where we point, what we see, what we have picked or are dragging)
  // changes many times a second, so between those only the parts that differ
  // are sent, numbered so that one overtaken on the way is dropped.
  async announce(whole = false) {
    if (!this.live || !this.me) return;
    const told = (this.told ??= { who: null, moving: {}, n: 0 });
    const who = JSON.stringify(Object.entries(this.me).filter(([k]) => !MOVING.includes(k)));
    let say;
    if (whole || who !== told.who) {
      told.who = who;
      for (const k of MOVING) told.moving[k] = JSON.stringify(this.me[k] ?? null);
      say = { ...this.me, n: ++told.n };
    } else {
      say = { '~': 1 };
      for (const k of MOVING) {
        const now = JSON.stringify(this.me[k] ?? null);
        if (now === told.moving[k]) continue;
        told.moving[k] = now;
        say[k] = this.me[k] ?? null;
      }
      if (Object.keys(say).length === 1) return; // nothing differs
      say.n = ++told.n;
    }
    // one after another, in the order they were said: sealing takes a moment, and a later one must not arrive first
    const before = this.saying;
    this.saying = (async () => {
      await before;
      const sealed = await seal(this.keys.key, 'presence', say);
      if (!this.live || sealed.length + 1 > 4096) return;
      const out = new Uint8Array(1 + sealed.length);
      out[0] = 2;
      out.set(sealed, 1);
      try {
        this.ws.send(out);
      } catch {}
    })().catch(() => {});
    return this.saying;
  }

  meter() {
    if (!this.live) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.meters.push(resolve);
      this.ws.send(JSON.stringify({ t: 'meter' }));
      setTimeout(() => resolve(null), 5000);
    });
  }
  end() {
    if (this.live && this.owner) this.ws.send(JSON.stringify({ t: 'end', owner: this.owner }));
  }

  // Stop sharing without taking the map from those who have it: nothing more
  // can be changed, and it stays at the relay for some days to be read and
  // copied. Only the one who started the share can. Answers with the day it goes.
  unshare() {
    if (!this.live || !this.owner) return Promise.resolve(null);
    return new Promise((resolve) => {
      const off = this.on('closed', (until) => (off && off(), resolve(until)));
      this.ws.send(JSON.stringify({ t: 'close', owner: this.owner }));
      setTimeout(() => resolve(this.closedUntil), 5000);
    });
  }

  // Who else, just now, has one of these nodes selected or is dragging it: to ask before changing it under
  // their hands. A courtesy, not a lock: what is said here is not part of the map's history.
  busy(ids) {
    const mine = new Set(ids.map(String));
    const out = [];
    for (const p of this.peers.values()) {
      if (!p.name) continue;
      const theirs = [...(Array.isArray(p.sel) ? p.sel : []), ...(Array.isArray(p.drag) && Array.isArray(p.drag[0]) ? p.drag[0] : [])].map(String);
      const nodes = [...new Set(theirs.filter((id) => mine.has(id)))];
      if (nodes.length) out.push({ name: p.name, kind: p.kind, nodes });
    }
    return out;
  }
  // Those here whose copy would not understand a change that needs `needs`
  behind(needs) {
    return [...this.peers.values()].filter((p) => p.name && !(Number.isFinite(p.v) && p.v >= needs)).map((p) => p.name);
  }

  // The same answers the local server gives for a map, so the editor and the
  // command line need not know the map is shared.
  watch(on) {
    return { close: this.on('feed', ([kind, data]) => on(kind, data)) };
  }
  async request(method, action = '', body, query = new URLSearchParams()) {
    await this.opened;
    const json = (value, headers = {}) => new Response(typeof value === 'string' ? value : JSON.stringify(value), { headers: { 'Content-Type': 'application/json', ...headers } });
    const rev = { 'X-Map-Rev': String(this.head) };
    if (method === 'POST' && action === 'verbs') {
      const { verb, by, joins, tag, complete } = JSON.parse(body);
      return json(await this.submit(verb, by, { joins, tag, complete }));
    }
    if (method !== 'GET') throw fail('refused', 'A shared map is changed with verbs only.', { status: 405 });
    if (!action) return json(this.host.text, { ...rev, 'X-Map-Version': String(this.head), 'X-Can-Undo': this.host.canUndo() ? '1' : '0', 'X-Can-Redo': this.host.canRedo() ? '1' : '0' });
    if (action === 'state') return json({ rev: this.head, canUndo: this.host.canUndo(), canRedo: this.host.canRedo() });
    if (action === 'outline') return new Response(outline(this.host.doc, { node: query.get('node'), depth: query.has('depth') ? Number(query.get('depth')) : undefined }), { headers: rev });
    if (action === 'find') return json(find(this.host.doc, query.get('q') || ''), rev);
    if (action === 'export') return json(mup.jsonFile(this.host.doc), rev);
    if (action === 'node') return json(nodeView(this.host.doc, query.get('id')), rev);
    if (action === 'log') return json(this.log.filter((e) => e.rev > Number(query.get('since') || 0)));
    throw fail('refused', 'Not found', { status: 404 });
  }
}

// Open a shared map from its link. With `start`, begin one: { map, title }.
// Answers once the map is here and the relay is connected.
export async function openShare({ link, start, owner, relay, Socket = globalThis.WebSocket }) {
  const found = readLink(link);
  if (!found) throw fail('refused', 'That is not a link to a shared map.');
  const keys = await keysFrom(found.secret);
  const session = new Session({ url: relay || relayFor(found.page), keys, secret: found.secret, page: found.page, start, owner, Socket });
  return session.opened;
}

// A map's host: the one holder of a map while it is being worked on.
//
// Whoever wants to change the map (a person's editor, a command line, an
// agent) submits a verb to its host. The host carries it out, counts the
// revision, keeps the single shared history for undo and redo, and records
// who did what. It knows nothing about screens, files or networks, so the
// same host runs inside the local server and inside a browser.
//
//   host.submit(verb, by, base)
//     -> { done: true, rev, entry }      entry = { rev, by, at, verb, changed, made }
//     -> { refused: 'why', code, rev }   nothing changed
//
// `by` says who is asking. `base`, when given, is the revision the caller last
// saw: a verb sent against an older revision is refused, not merged by
// guesswork, and the caller looks again.
//
// One action sometimes needs more than one verb (make five nodes larger, each
// from its own size). A caller marks the later ones `joins`: they belong to
// the step the same caller just made, and one undo takes the whole step back.
// It only joins if nothing else has happened since; otherwise it is a step of
// its own.

import * as mup from './mup.js';
import { run, runBatch, touches } from './verbs.js';

const HISTORY = 200;
const MARKS = 2000; // how many changes back it is remembered what each touched

export class MapHost {
  constructor(json, { rev = 0, clock = () => new Date().toISOString(), newId } = {}) {
    this.doc = mup.parse(json);
    this.rev = rev;
    this.clock = clock;
    this.newId = newId;
    this.undone = []; // { text, entry }: states to go forward to
    this.past = []; // { text, entry }: states to go back to
    this.text = JSON.stringify(mup.serialize(this.doc));
    // What each change touched (see `touches`), newest last, so a batch that says when its sender last
    // looked can be refused if someone has since changed the same nodes. `number` is the change's
    // number as callers know it: the revision here, or the envelope's number on a shared map.
    this.marks = []; // { number, by, self, attach, gone } or { number, by, all: true } for an undo or redo
    this.marksFrom = rev; // nothing at or before this number is remembered
  }
  #mark(number, by, t) {
    this.marks.push(t ? { number, by: String(by), self: new Set(t.self.map(String)), attach: new Set(t.attach.map(String)), gone: new Set(t.gone.map(String)) } : { number, by: String(by), all: true });
    while (this.marks.length > MARKS) this.marksFrom = this.marks.shift().number;
  }
  // Who has changed, since `since`, something that a change touching `t` also changes. Nothing if nobody has.
  // Changing a node collides with changing it, with deleting it, and with hanging something on it; hanging
  // something on a node collides only with its being deleted. Two who each add a child to one node do not collide.
  #clash(since, t, by, now) {
    if (since > now) return { text: `"since" is revision ${since}, and the map is only at revision ${now}.` };
    if (since < this.marksFrom) return { text: `Revision ${since} is too long ago to tell what has changed since. Look again, then retry.` };
    const mine = { self: new Set(t.self.map(String)), attach: new Set(t.attach.map(String)), gone: new Set(t.gone.map(String)) };
    const list = [];
    for (const m of this.marks) {
      if (m.number <= since || m.by === String(by)) continue;
      if (m.all) {
        list.push({ rev: m.number, by: m.by, nodes: [], undo: true });
        continue;
      }
      const nodes = [...m.self].filter((id) => mine.self.has(id) || mine.attach.has(id));
      for (const id of m.attach) if (mine.gone.has(id) && !nodes.includes(id)) nodes.push(id);
      if (nodes.length) list.push({ rev: m.number, by: m.by, nodes });
    }
    if (!list.length) return null;
    const says = list.slice(0, 5).map((c) => (c.undo ? `${c.by} used undo or redo (revision ${c.rev})` : `${c.by} changed ${c.nodes.slice(0, 6).map((id) => (id === '#map' ? 'a setting of the map' : `node ${id}`)).join(', ')} (revision ${c.rev})`));
    return { list, text: `Since revision ${since}, ${says.join('; ')}${list.length > 5 ? '; and more' : ''}. This batch changes the same, so none of it was carried out. Look again, then retry.` };
  }

  // The map in file form, as it is now.
  json() {
    return JSON.parse(this.text);
  }

  canUndo() {
    return this.past.length > 0;
  }
  canRedo() {
    return this.undone.length > 0;
  }

  submit(verb, by = 'someone', base, { joins = false, number } = {}) {
    const numbered = () => (number !== undefined ? number : this.rev); // the number this change has, once accepted
    if (base !== undefined && base !== null && base !== this.rev) {
      return { refused: `The map has changed since you last looked: it is at revision ${this.rev}, and you sent revision ${base}. Look again, then retry.`, code: 'stale', rev: this.rev };
    }
    const name = verb && verb.verb;
    if (name === 'undo' || name === 'redo') {
      const stray = Object.keys(verb).filter((k) => k !== 'verb');
      if (stray.length) return { refused: `"${name}" takes nothing.`, code: 'refused', rev: this.rev };
      const from = name === 'undo' ? this.past : this.undone;
      const to = name === 'undo' ? this.undone : this.past;
      if (!from.length) return { refused: name === 'undo' ? 'There is nothing to undo.' : 'There is nothing to redo.', code: 'refused', rev: this.rev };
      const step = from.pop();
      to.push({ text: this.text, entry: step.entry });
      this.text = step.text;
      this.doc = mup.parse(JSON.parse(step.text));
      const taken = this.#accept({ verb: { verb: name }, changed: [], made: [], of: step.entry.rev }, by);
      this.#mark(numbered(), by, null);
      return taken;
    }
    if (name === 'batch') return this.#batch(verb, by, number);
    const touched = touches(this.doc, verb);
    let out;
    try {
      out = run(this.doc, verb, { newId: this.newId });
    } catch (err) {
      this.doc = mup.parse(JSON.parse(this.text)); // a fault part-way through must not leave a half-changed map
      throw err;
    }
    if (!out.done) return { refused: out.refused, code: 'refused', rev: this.rev };
    const text = JSON.stringify(mup.serialize(this.doc));
    if (text === this.text) return { refused: 'Nothing to change: the map is already that way.', code: 'nothing', rev: this.rev };
    const before = this.text;
    this.text = text;
    const { done, ...rest } = out;
    const last = this.past[this.past.length - 1];
    const joined = joins && last && !this.undone.length && last.entry.by === String(by) && (last.tail ?? last.entry.rev) === this.rev;
    const result = this.#accept(joined ? { ...rest, joins: last.entry.rev } : rest, by);
    if (joined) last.tail = this.rev;
    else {
      this.past.push({ text: before, entry: result.entry });
      if (this.past.length > HISTORY) this.past.shift();
    }
    this.undone = [];
    this.#mark(numbered(), by, { ...touched, self: [...touched.self, ...out.made] });
    return result;
  }

  // Several verbs as one change: all, or none. One step of history.
  #batch(verb, by, number) {
    const back = () => void (this.doc = mup.parse(JSON.parse(this.text)));
    let out;
    try {
      out = runBatch(this.doc, verb, { newId: this.newId });
    } catch (err) {
      back();
      throw err;
    }
    if (!out.done) {
      back();
      return { refused: out.refused, code: 'refused', rev: this.rev };
    }
    if (out.verb.since !== undefined) {
      const clash = this.#clash(out.verb.since, out.touches, by, number !== undefined ? number - 1 : this.rev);
      if (clash) {
        back();
        return { refused: clash.text, code: clash.list ? 'conflict' : 'refused', rev: this.rev, ...(clash.list ? { conflict: clash.list } : {}) };
      }
    }
    const text = JSON.stringify(mup.serialize(this.doc));
    if (text === this.text) return { refused: 'Nothing to change: the map is already that way.', code: 'nothing', rev: this.rev };
    const before = this.text;
    this.text = text;
    const result = this.#accept({ verb: out.verb, changed: out.changed, made: out.made }, by);
    this.past.push({ text: before, entry: result.entry });
    if (this.past.length > HISTORY) this.past.shift();
    this.undone = [];
    this.#mark(number !== undefined ? number : this.rev, by, { ...out.touches, self: [...out.touches.self, ...out.made] });
    return result;
  }

  #accept(rest, by) {
    this.rev += 1;
    const entry = { rev: this.rev, by: String(by), at: this.clock(), ...rest };
    return { done: true, rev: this.rev, entry };
  }
}

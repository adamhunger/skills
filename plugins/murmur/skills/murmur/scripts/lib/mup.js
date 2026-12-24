// Reading and writing the .mup mind map file format (JSON, formatVersion 2/3).
//
// The shape handled here was established from the public MindMup web client's
// own import/export code (see docs/format.md for the evidence and the open
// questions). This module is shared by the browser app, the tests and the CLI.
//
// In-memory model:
//   doc  = { mode: 'root' | 'wrapper' | 'multi', top, roots: [node] }
//   node = { id, title, attr, rank, rankKey, extra, emptyIdeas, children: [node] }
//
// Anything this tool does not understand (themes, layout, styles, attachments,
// unknown keys) is kept as-is and written back untouched.

const THEME_KEYS = new Set(['theme', 'themeOverrides', 'measurements-config', 'storyboards', 'progress-statuses']);

// A map exported as a JSON file says what it is in its first key: "$schema"
// holds the address of the schema it follows (public/schema/). Any JSON file
// can then be asked "is this one of ours?" without going by its name. The
// rest of such a file is exactly what a .mup file holds.
export const SCHEMA_BASE = 'https://adamhunger.dev/murmur/schema/';
export const SCHEMA = SCHEMA_BASE + 'map-1.json';

export const isOurs = (json) => !!json && typeof json === 'object' && !Array.isArray(json) && typeof json.$schema === 'string' && json.$schema.startsWith(SCHEMA_BASE);

// The map as such a file: the schema's address first, then the map as saved.
export const jsonFile = (doc) => ({ $schema: SCHEMA, ...serialize(doc) });

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// Children in display order: non-negative ranks first (ascending), then
// negative ranks by absolute value. This is the order the MindMup client uses.
function sortedIdeas(obj) {
  if (!isObject(obj.ideas)) return [];
  return Object.entries(obj.ideas)
    .map(([key, idea], i) => {
      const n = parseFloat(key);
      return { key, rank: Number.isFinite(n) ? n : i + 1, idea };
    })
    .filter((e) => isObject(e.idea))
    .sort((a, b) => {
      const ap = a.rank >= 0;
      const bp = b.rank >= 0;
      if (ap !== bp) return ap ? -1 : 1;
      return Math.abs(a.rank) - Math.abs(b.rank);
    });
}

function toNode(idea, rank, rankKey) {
  const { id, title, attr, ideas, ...extra } = idea;
  return {
    id,
    title,
    attr: clone(attr),
    rank,
    rankKey,
    extra: clone(extra),
    emptyIdeas: isObject(ideas) && Object.keys(ideas).length === 0,
    droppedIdeas: ideas !== undefined && !isObject(ideas) ? clone(ideas) : undefined,
    children: sortedIdeas(idea).map((e) => toNode(e.idea, e.rank, e.key)),
  };
}

const attrIsThemeOnly = (obj) => Object.keys(isObject(obj.attr) ? obj.attr : {}).every((k) => THEME_KEYS.has(k));
export function parse(json) {
  if (!isObject(json)) throw new Error('Not a mind map: expected a JSON object');
  if (isOurs(json)) {
    // the schema's address is about the file, not the map: it is not kept in the map
    const { $schema, ...rest } = json;
    json = rest;
  }
  if (json.ideas !== undefined && !isObject(json.ideas)) throw new Error('Not a mind map: "ideas" is not an object');
  if (json.ideas === undefined && json.title === undefined && json.formatVersion === undefined) {
    throw new Error('Not a mind map: no "ideas", "title" or "formatVersion"');
  }
  const kids = sortedIdeas(json);
  const titleEmpty = String(json.title ?? '').trim().length === 0;

  // Real MindMup exports are always a container: id "root", the map's name as
  // title, nothing but theme settings in attr, and one top-level idea per
  // tree. (Verified against real exports, see docs/format.md.)
  if (String(json.id) === 'root' && attrIsThemeOnly(json)) {
    const { ideas, ...top } = json;
    const roots = kids.map((e) => toNode(e.idea, e.rank, e.key));
    let placeholder = null;
    if (!roots.length) {
      // A container with no tree yet: show one central node named after the
      // map. It is only written to the file once it has been changed.
      placeholder = { id: 1, title: String(json.title ?? ''), attr: undefined, rank: 1, rankKey: '1', extra: {}, emptyIdeas: false, children: [] };
      roots.push(placeholder);
    }
    return { mode: 'multi', top: clone(top), roots, placeholder, placeholderTitle: placeholder ? placeholder.title : null, emptyIdeas: isObject(ideas) };
  }
  if (kids.length === 1 && titleEmpty) {
    // An untitled wrapper around the one real central node.
    const { ideas, ...top } = json;
    return { mode: 'wrapper', top: clone(top), roots: kids.map((e) => toNode(e.idea, e.rank, e.key)) };
  }
  return { mode: 'root', top: null, roots: [toNode(json, undefined, undefined)] };
}

function ideasOf(children) {
  const out = {};
  const used = new Set();
  let next = 1;
  for (const c of children) {
    let key = c.rankKey;
    if (key === undefined || used.has(key)) {
      const sign = c.rank < 0 ? -1 : 1;
      let r = Number.isFinite(c.rank) && c.rank !== 0 ? c.rank : sign * next;
      while (used.has(String(r))) r += sign;
      key = String(r);
    }
    used.add(key);
    next = Math.max(next, Math.floor(Math.abs(parseFloat(key))) + 1);
    out[key] = fromNode(c);
  }
  return out;
}

function fromNode(n) {
  const o = {};
  if (n.id !== undefined) o.id = n.id;
  if (n.title !== undefined) o.title = n.title;
  Object.assign(o, clone(n.extra));
  if (n.attr !== undefined) o.attr = clone(n.attr);
  if (n.children.length) o.ideas = ideasOf(n.children);
  else if (n.emptyIdeas) o.ideas = {};
  else if (n.droppedIdeas !== undefined) o.ideas = clone(n.droppedIdeas);
  return o;
}

export function serialize(doc) {
  if (doc.mode === 'root') return fromNode(doc.roots[0]);
  const top = clone(doc.top);
  const p = doc.placeholder;
  if (p && doc.roots.length === 1 && doc.roots[0] === p && p.title === doc.placeholderTitle && !p.children.length && p.attr === undefined) {
    return doc.emptyIdeas ? { ...top, ideas: {} } : top; // untouched placeholder: file stays as it was
  }
  return { ...top, ideas: ideasOf(doc.roots) };
}

// A new map in the shape MindMup itself exports: a container named after the
// map, holding one tree.
export function newDoc(title = 'New map') {
  return parse({ id: 'root', formatVersion: 3, ideas: { 1: { id: 1, title } }, title });
}

export function walk(doc, fn) {
  const visit = (n, parent, depth) => {
    fn(n, parent, depth);
    for (const c of n.children) visit(c, n, depth + 1);
  };
  for (const r of doc.roots) visit(r, null, 0);
}

export function countNodes(doc) {
  let n = 0;
  walk(doc, () => n++);
  return n;
}

export function nextId(doc) {
  let max = 0;
  walk(doc, (n) => {
    const v = typeof n.id === 'number' ? n.id : /^-?\d+$/.test(String(n.id)) ? Number(n.id) : NaN;
    if (Number.isFinite(v) && v > max) max = v;
  });
  return max + 1;
}

// Renumber one parent's children after a structural change. Children on the
// right get 1..n, children on the left get -1..-n. Only the central node has
// two sides, so everywhere else ranks are simply 1..n.
export function rerank(children, twoSided) {
  let right = 0;
  let left = 0;
  for (const c of children) {
    const isLeft = twoSided && c.rank < 0;
    c.rank = isLeft ? -(++left) : ++right;
    c.rankKey = String(c.rank);
    // MindMup also stores the side explicitly on some nodes; keep it in step.
    if (isObject(c.attr) && typeof c.attr.side === 'string') {
      if (twoSided) c.attr.side = isLeft ? 'left' : 'right';
      else if (c.attr.side === 'left') c.attr.side = 'right';
    }
  }
  if (twoSided) children.sort((a, b) => (a.rank < 0) - (b.rank < 0));
}

// Cross links between nodes live at the top level of the file.
export function linksHolder(doc) {
  return doc.mode === 'root' ? doc.roots[0].extra : doc.top;
}

export function getLinks(doc) {
  const links = linksHolder(doc).links;
  return Array.isArray(links) ? links : [];
}

export function pruneLinks(doc) {
  const holder = linksHolder(doc);
  if (!Array.isArray(holder.links)) return;
  const ids = new Set();
  walk(doc, (n) => ids.add(String(n.id)));
  holder.links = holder.links.filter((l) => ids.has(String(l.ideaIdFrom)) && ids.has(String(l.ideaIdTo)));
}

export function getNote(node) {
  const note = isObject(node.attr) ? node.attr.note : undefined;
  if (typeof note === 'string') return note;
  if (isObject(note)) return typeof note.text === 'string' ? note.text : typeof note.content === 'string' ? note.content : '';
  return '';
}

// A note's formatted form, if it has one: a small piece of HTML. It is never
// trusted as it stands; see richtext.js.
export function getNoteHtml(node) {
  const note = isObject(node.attr) ? node.attr.note : undefined;
  return isObject(note) && typeof note.html === 'string' && note.html ? note.html : null;
}

// Set a node's note: its plain text, and its formatted form when it has
// formatting. An empty note is removed.
// A node's picture, as MindMup keeps it: attr.icon = { url, position, width, height }.
export function getPicture(node) {
  const icon = isObject(node.attr) ? node.attr.icon : null;
  return isObject(icon) && typeof icon.url === 'string' && icon.url ? icon : null;
}
export function setPicture(node, picture) {
  if (!picture) {
    if (isObject(node.attr)) {
      delete node.attr.icon;
      if (Object.keys(node.attr).length === 0) node.attr = undefined;
    }
    return;
  }
  if (!isObject(node.attr)) node.attr = {};
  node.attr.icon = picture;
}

export function setNote(node, text, html) {
  if (!text) {
    if (isObject(node.attr)) {
      delete node.attr.note;
      if (Object.keys(node.attr).length === 0) node.attr = undefined;
    }
    return;
  }
  if (!isObject(node.attr)) node.attr = {};
  const old = node.attr.note;
  const { html: oldHtml, content, ...rest } = isObject(old) ? old : { index: 1 };
  node.attr.note = html ? { ...rest, text, html } : { ...rest, text }; // without formatting, a stale formatted copy must not linger
}

export function getBackground(node) {
  const style = isObject(node.attr) && isObject(node.attr.style) ? node.attr.style : null;
  if (!style) return null;
  if (typeof style.background === 'string' && style.background) return style.background;
  if (typeof style.backgroundColor === 'string' && style.backgroundColor) return style.backgroundColor;
  return null;
}

export function setBackground(node, color) {
  if (!color) {
    if (isObject(node.attr) && isObject(node.attr.style)) {
      delete node.attr.style.background;
      delete node.attr.style.backgroundColor;
      if (Object.keys(node.attr.style).length === 0) delete node.attr.style;
      if (Object.keys(node.attr).length === 0) node.attr = undefined;
    }
    return;
  }
  if (!isObject(node.attr)) node.attr = {};
  if (!isObject(node.attr.style)) node.attr.style = {};
  delete node.attr.style.backgroundColor;
  node.attr.style.background = color;
}

export const isCollapsed = (node) => isObject(node.attr) && node.attr.collapsed === true;

export function setCollapsed(node, value) {
  if (value) {
    if (!isObject(node.attr)) node.attr = {};
    node.attr.collapsed = true;
  } else if (isObject(node.attr)) {
    delete node.attr.collapsed;
    if (Object.keys(node.attr).length === 0) node.attr = undefined;
  }
}

// Which features a file uses, for checking what a set of real maps needs.
export function featureCensus(doc) {
  const census = { nodes: 0, maxDepth: 0, attrKeys: {}, styleKeys: {}, links: getLinks(doc).length, leftSide: 0, mode: doc.mode };
  walk(doc, (n, parent, depth) => {
    census.nodes++;
    census.maxDepth = Math.max(census.maxDepth, depth);
    if (n.rank < 0) census.leftSide++;
    if (isObject(n.attr)) {
      for (const k of Object.keys(n.attr)) census.attrKeys[k] = (census.attrKeys[k] || 0) + 1;
      if (isObject(n.attr.style)) for (const k of Object.keys(n.attr.style)) census.styleKeys[k] = (census.styleKeys[k] || 0) + 1;
    }
  });
  return census;
}

export function toOutline(doc) {
  const lines = [];
  walk(doc, (n, parent, depth) => {
    const text = String(n.title ?? '').replace(/\s*\n\s*/g, ' ');
    lines.push(depth === 0 ? `# ${text}` : `${'  '.repeat(depth - 1)}- ${text}`);
  });
  return lines.join('\n') + '\n';
}

// ------------------------------------------------------------------------
// Tree operations used by the editor. They change the doc in place and know
// nothing about the screen, so they can be tested on their own.

export function parentMap(doc) {
  const parents = new Map();
  walk(doc, (n, parent) => parents.set(n, parent));
  return parents;
}

// New ids follow the map's own style: UUIDs for MindMup exports, otherwise
// the next unused whole number.
export function idFactory(doc) {
  let usesText = false;
  walk(doc, (n) => {
    if (typeof n.id === 'string' && !/^-?\d+$/.test(n.id) && n.id !== 'root') usesText = true;
  });
  if (usesText) return () => crypto.randomUUID();
  let next = nextId(doc);
  return () => next++;
}

export function makeNode(id, title = '') {
  return { id, title, attr: undefined, rank: 1e9, rankKey: undefined, extra: {}, emptyIdeas: false, children: [] };
}

// Of a set of nodes, those that are not inside another node of the set, in
// the order they appear in the map. Acting on these acts on the whole set.
export function topMost(doc, nodes) {
  const set = new Set(nodes);
  const out = [];
  const visit = (n, covered) => {
    if (set.has(n) && !covered) out.push(n);
    for (const c of n.children) visit(c, covered || set.has(n));
  };
  for (const r of doc.roots) visit(r, false);
  return out;
}

export function removeNodes(doc, nodes) {
  const parents = parentMap(doc);
  const removed = [];
  // central nodes stay, so they do not count as covering what is inside them
  for (const node of topMost(doc, nodes.filter((n) => !doc.roots.includes(n)))) {
    const parent = parents.get(node);
    if (!parent) continue;
    parent.children.splice(parent.children.indexOf(node), 1);
    rerank(parent.children, doc.roots.includes(parent));
    removed.push(node);
  }
  if (removed.length) pruneLinks(doc);
  return removed;
}

// Move nodes (with their branches) under a new parent, keeping their order.
// Returns the nodes that moved; a node cannot move into itself or its branch.
export function moveNodes(doc, nodes, target, onLeft = false) {
  const parents = parentMap(doc);
  const moving = topMost(doc, nodes.filter((n) => !doc.roots.includes(n)));
  for (let n = target; n; n = parents.get(n)) if (moving.includes(n)) return [];
  const twoSided = doc.roots.includes(target);
  for (const node of moving) {
    const parent = parents.get(node);
    parent.children.splice(parent.children.indexOf(node), 1);
    if (parent !== target) rerank(parent.children, doc.roots.includes(parent));
    node.rank = twoSided && onLeft ? -1e9 : 1e9;
    setPlaced(node, null); // under a new parent it takes an automatic place
    target.children.push(node);
  }
  if (moving.length) {
    setCollapsed(target, false);
    rerank(target.children, twoSided);
  }
  return moving;
}

// Move a group one step up (-1) or down (+1) among its siblings. All nodes
// must share a parent and a side. Returns true if anything moved.
export function shiftNodes(doc, nodes, delta) {
  const parents = parentMap(doc);
  const group = topMost(doc, nodes.filter((n) => !doc.roots.includes(n)));
  const parent = group.length ? parents.get(group[0]) : null;
  // Only a central node has two sides; anywhere else the sign of a rank is
  // just part of the order, so nodes may pass each other freely.
  const twoSided = !!parent && doc.roots.includes(parent);
  const sameSide = (a, b) => !twoSided || a.rank < 0 === b.rank < 0;
  if (!parent || group.some((n) => parents.get(n) !== parent || !sameSide(n, group[0]))) return false;
  const list = parent.children;
  const picked = new Set(group);
  let moved = false;
  for (const node of delta < 0 ? group : [...group].reverse()) {
    const i = list.indexOf(node);
    const other = list[i + delta];
    if (!other || picked.has(other) || !sameSide(other, node)) continue;
    [list[i], list[i + delta]] = [other, node];
    moved = true;
  }
  if (moved) rerank(list, twoSided);
  return moved;
}

// Put a new, empty node between a node and its parent.
export function insertParent(doc, node) {
  const parent = parentMap(doc).get(node);
  if (!parent) return null;
  const fresh = makeNode(idFactory(doc)());
  fresh.rank = node.rank;
  fresh.rankKey = node.rankKey;
  if (isObject(node.attr)) {
    // what described the node's spot under its old parent now describes the new parent's
    for (const key of ['side', 'placed']) {
      if (node.attr[key] === undefined) continue;
      fresh.attr = { ...(fresh.attr || {}), [key]: node.attr[key] };
      delete node.attr[key];
    }
    if (Object.keys(node.attr).length === 0) node.attr = undefined;
  }
  parent.children[parent.children.indexOf(node)] = fresh;
  fresh.children = [node];
  node.rank = 1;
  node.rankKey = '1';
  return fresh;
}

// Add an empty sibling directly above or below a node.
export function insertSibling(doc, node, above = false) {
  const parent = parentMap(doc).get(node);
  if (!parent) return null;
  const fresh = makeNode(idFactory(doc)());
  fresh.rank = node.rank < 0 ? -1e9 : 1e9;
  parent.children.splice(parent.children.indexOf(node) + (above ? 0 : 1), 0, fresh);
  rerank(parent.children, doc.roots.includes(parent));
  return fresh;
}

// Copy: branches as plain file-format ideas (safe to keep, send or paste
// into another map).
export function copyBranches(doc, nodes) {
  return topMost(doc, nodes).map(fromNode);
}

// Paste: ideas become new children of the target, with fresh ids.
export function pasteBranches(doc, target, ideas) {
  const newId = idFactory(doc);
  const pasted = [];
  for (const idea of ideas) {
    if (!isObject(idea)) continue;
    const node = toNode(idea, 1e9, undefined);
    const visit = (n) => {
      n.id = newId();
      n.children.forEach(visit);
    };
    visit(node);
    if (isObject(node.attr)) {
      // placement that belonged to the original spot does not carry over
      delete node.attr.position;
      delete node.attr.side;
      delete node.attr.placed;
      delete node.attr.treeOffset;
      if (node.attr.kind === 'root') delete node.attr.kind;
      if (Object.keys(node.attr).length === 0) node.attr = undefined;
    }
    target.children.push(node);
    pasted.push(node);
  }
  if (pasted.length) {
    setCollapsed(target, false);
    rerank(target.children, doc.roots.includes(target));
  }
  return pasted;
}

// Indented text (spaces, tabs, optional "-", "*" or "#" markers) to ideas, so
// an outline copied from anywhere can be pasted as a branch.
export function outlineToIdeas(text) {
  const top = [];
  const stack = []; // { indent, idea }
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const lead = raw.match(/^[ \t]*/)[0];
    let indent = lead.replace(/\t/g, '    ').length;
    let title = raw.slice(lead.length);
    const heading = title.match(/^(#{1,6})\s+/);
    if (heading) {
      indent = -10 + heading[1].length; // headings sit above any list items
      title = title.slice(heading[0].length);
    } else {
      title = title.replace(/^([-*+•]|\d+[.)])\s+/, '');
    }
    const idea = { title: title.trim() };
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    if (stack.length) {
      const parent = stack[stack.length - 1].idea;
      parent.ideas ??= {};
      parent.ideas[String(Object.keys(parent.ideas).length + 1)] = idea;
    } else top.push(idea);
    stack.push({ indent, idea });
  }
  return top;
}

export function ideasToOutline(ideas) {
  const lines = [];
  const visit = (idea, depth) => {
    lines.push(`${'  '.repeat(depth)}- ${String(idea.title ?? '').replace(/\s*\n\s*/g, ' ')}`);
    for (const e of sortedIdeas(idea)) visit(e.idea, depth + 1);
  };
  for (const idea of ideas) visit(idea, 0);
  return lines.join('\n') + '\n';
}

// Nodes whose text or note contains the query, in map order.
export function search(doc, query) {
  const q = String(query).trim().toLowerCase();
  const out = [];
  if (!q) return out;
  walk(doc, (n) => {
    if (String(n.title ?? '').toLowerCase().includes(q) || getNote(n).toLowerCase().includes(q)) out.push(n);
  });
  return out;
}

export function branchOf(node) {
  const out = [];
  const visit = (n) => {
    out.push(n);
    n.children.forEach(visit);
  };
  visit(node);
  return out;
}

// Where a tree has been dragged to, as an offset from the place the automatic
// layout gives it. Stored on the tree's central node under a key of this
// tool's own, so MindMup's own position data is left exactly as it was.
export function getTreeOffset(node) {
  const o = isObject(node.attr) ? node.attr.treeOffset : null;
  return Array.isArray(o) && Number.isFinite(o[0]) && Number.isFinite(o[1]) ? [o[0], o[1]] : [0, 0];
}

export function setTreeOffset(node, dx, dy) {
  const x = Math.round(dx);
  const y = Math.round(dy);
  if (x === 0 && y === 0) {
    if (isObject(node.attr)) {
      delete node.attr.treeOffset;
      if (Object.keys(node.attr).length === 0) node.attr = undefined;
    }
    return;
  }
  if (!isObject(node.attr)) node.attr = {};
  node.attr.treeOffset = [x, y];
}

// ------------------------------------------------------------------------
// Free placement. In the default layout mode a node stays where it is dropped:
// its place is remembered as the offset of its centre from its parent's
// centre, so it keeps its place when siblings are added or removed and
// travels with its parent. Everything under it is still arranged
// automatically. With auto layout on, placements are ignored (not deleted).

export function getPlaced(node) {
  const p = isObject(node.attr) ? node.attr.placed : null;
  return Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) ? [p[0], p[1]] : null;
}

export function setPlaced(node, offset) {
  if (!offset) {
    if (isObject(node.attr)) {
      delete node.attr.placed;
      if (Object.keys(node.attr).length === 0) node.attr = undefined;
    }
    return;
  }
  if (!isObject(node.attr)) node.attr = {};
  node.attr.placed = [Math.round(offset[0]), Math.round(offset[1])];
}

// 'free' (a dropped node stays put; the default) or 'auto'. Only 'auto' is
// written to the file, so maps that never use the switch are left untouched.
export function getLayoutMode(doc) {
  return linksHolder(doc).mindmapLayout === 'auto' ? 'auto' : 'free';
}

export function setLayoutMode(doc, mode) {
  const holder = linksHolder(doc);
  if (mode === 'auto') holder.mindmapLayout = 'auto';
  else delete holder.mindmapLayout;
}

// How the children of a node are spaced. 'compact' (the default) gives each
// child the room its own branch needs. 'even' gives every child of one
// parent the same room, that of the tallest, so their centres are evenly
// spaced and the middle one sits level with the parent.
export function getBalance(doc) {
  return linksHolder(doc).mindmapBalance === 'even' ? 'even' : 'compact';
}

export function setBalance(doc, mode) {
  const holder = linksHolder(doc);
  if (mode === 'even') holder.mindmapBalance = 'even';
  else delete holder.mindmapBalance;
}

const mupPosition = (node) => {
  const p = node && isObject(node.attr) ? node.attr.position : null;
  return Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) ? p : null;
};

// Keep MindMup's own position field in step with a move made here, where that
// can be done honestly. MindMup stores a node's place as attr.position
// [x, y, 1] in its own canvas coordinates:
//  - a node that already has one is moved by the same amount it moved here;
//  - a node without one, whose parent has one, gets the parent's position
//    plus its distance from the parent here;
//  - otherwise nothing is written: its place in MindMup's coordinates is unknown.
// Returns true if a position was written.
export function syncMupPosition(node, parent, moved, fromParent) {
  const position = mupPositionAfter(node, parent, moved, fromParent);
  if (!position) return false;
  if (!isObject(node.attr)) node.attr = {};
  node.attr.position = position;
  return true;
}

// The same rule, changing nothing: the position MindMup's field should take
// after a move, or null if it cannot be known.
export function mupPositionAfter(node, parent, moved, fromParent) {
  const own = mupPosition(node);
  if (own) return [Math.round(own[0] + moved[0]), Math.round(own[1] + moved[1]), ...own.slice(2)];
  const base = mupPosition(parent);
  if (!base || !fromParent) return null;
  return [Math.round(base[0] + fromParent[0]), Math.round(base[1] + fromParent[1]), 1];
}

// ------------------------------------------------------------------------
// Disconnecting and reconnecting. Deleting the line between a node and its
// parent leaves the node, with everything under it, as a tree of its own in
// the same map; dropping a tree onto a node makes it that node's child again.
// Both need the file to be a container of trees (as every MindMup export is).

export function detachNode(doc, node, towardLeft = false) {
  if (doc.mode !== 'multi') return false;
  const parent = parentMap(doc).get(node);
  if (!parent) return false;
  parent.children.splice(parent.children.indexOf(node), 1);
  rerank(parent.children, doc.roots.includes(parent));
  setPlaced(node, null);
  if (isObject(node.attr)) {
    delete node.attr.side;
    if (Object.keys(node.attr).length === 0) node.attr = undefined;
  }
  // As a central node it has two sides. Its branches stay on the side they
  // were already growing towards.
  for (const c of node.children) c.rank = towardLeft ? -1e9 : 1e9;
  rerank(node.children, true);
  node.rank = 1e9;
  doc.roots.push(node);
  rerank(doc.roots, false);
  return true;
}

export function attachTree(doc, root, target, onLeft = false) {
  if (doc.mode !== 'multi' || doc.roots.length < 2 || !doc.roots.includes(root)) return false;
  const parents = parentMap(doc);
  for (let n = target; n; n = parents.get(n)) if (n === root) return false; // not onto itself or its own branch
  doc.roots.splice(doc.roots.indexOf(root), 1);
  rerank(doc.roots, false);
  setTreeOffset(root, 0, 0);
  if (isObject(root.attr) && root.attr.kind === 'root') {
    delete root.attr.kind;
    if (Object.keys(root.attr).length === 0) root.attr = undefined;
  }
  const twoSided = doc.roots.includes(target);
  root.rank = twoSided && onLeft ? -1e9 : 1e9;
  target.children.push(root);
  setCollapsed(target, false);
  rerank(target.children, twoSided);
  rerank(root.children, false); // one side again, same order
  return true;
}

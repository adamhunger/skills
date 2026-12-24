// The verbs: the one way a map changes.
//
// A verb is a name and plain data: { verb: 'rename', node: '12', title: 'New' }.
// Nodes are named by their id, never by an object someone happens to hold, so
// a person's editor and a headless caller say exactly the same thing.
//
//   run(doc, verb)  ->  { done: true, verb, changed, made }   or   { refused: 'why, in words' }
//
// A verb is checked in full before anything is touched: a refused verb changes
// nothing. A done verb answers with the verb as it was carried out (`verb`,
// with any new ids filled in, so running it again elsewhere gives the same
// result), the ids of the nodes it changed and the ids of the nodes it made.
//
// CATALOGUE below is the single description of the verbs. The command line,
// the server and the documentation are written from it, and a test checks
// that every verb here can be run and that nothing runs that is not here.
//
// `undo` and `redo` are verbs too, but they act on a map's history, not on
// one document, so they are carried out by the host (host.js).

import * as mup from './mup.js';
import * as style from './style.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const PICTURE_URL = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i;
const PICTURE_LIMIT = 11e6; // characters of base64: about 8 MB of picture
export const NODE_STYLE_KEYS = ['background', 'color', 'fontSize', 'isBold', 'isItalic', 'isUnderline', 'isStrikethrough', 'textAlign'];
export const LINE_STYLE_KEYS = ['color', 'style', 'strokeWidth', 'arrowDirection', 'label'];

export const CATALOGUE = [
  // ---- the tree: which nodes exist, and what is under what
  { verb: 'add', family: 'tree', does: 'Make a new node under a parent.', takes: { parent: 'id of the node it goes under', title: 'its text (optional)', before: 'id of a sibling to sit just above (optional)', after: 'id of a sibling to sit just below (optional)', side: '"left" or "right", only under the centre of a tree (optional)', id: 'the id to give it (optional; one is chosen if absent)' }, after: 'The node exists as a child of the parent, which is unfolded. Nothing else moves.' },
  { verb: 'rename', family: 'tree', does: "Change a node's text.", takes: { node: 'id', title: 'the new text' }, after: 'Only that node’s text differs.' },
  { verb: 'remove', family: 'tree', does: 'Delete nodes, each with everything under it.', takes: { nodes: 'list of ids' }, after: 'Those branches are gone, and so is any cross link that touched them. The centre of a tree cannot be removed.' },
  { verb: 'move', family: 'tree', does: 'Put nodes, with everything under them, under a different parent.', takes: { nodes: 'list of ids', parent: 'id of the new parent', side: '"left" or "right", only when the new parent is the centre of a tree (optional)' }, after: 'Each node is the last child of the new parent, its own branch unchanged. Moving the centre of a tree joins that whole tree to the parent. A node cannot go under itself.' },
  { verb: 'shift', family: 'tree', does: 'Move nodes one step up or down among their siblings.', takes: { nodes: 'list of ids that share a parent', by: '-1 (up) or 1 (down)' }, after: 'Only the order under that one parent differs.' },
  { verb: 'wrap', family: 'tree', does: 'Put a new node between a node and its parent.', takes: { node: 'id', title: 'text of the new node (optional)', id: 'the id to give it (optional)' }, after: 'The new node stands where the node stood, and the node is its only child.' },
  { verb: 'detach', family: 'tree', does: 'Cut a node from its parent: it becomes the centre of a tree of its own.', takes: { node: 'id', side: '"left" or "right": the side its branches grow towards (optional)', at: '[x, y] where the new tree sits, as an offset from its automatic place (optional)', position: 'MindMup’s own position value for the new tree (optional)' }, after: 'The node and everything under it are a separate tree in the same map. The opposite of move.' },
  { verb: 'paste', family: 'tree', does: 'Add copies of whole branches under a parent.', takes: { parent: 'id', branches: 'list of branches in file form: { title, attr, ideas }', ids: 'ids for the new nodes, in reading order (optional)' }, after: 'The copies are the last children of the parent, with ids of their own.' },

  // ---- what a node says and how it looks
  { verb: 'note', family: 'node', does: "Set or clear a node's note.", takes: { node: 'id', text: 'the note as plain text; empty clears it', html: 'the same note with formatting (optional)' }, after: 'Only that node’s note differs.' },
  { verb: 'picture', family: 'node', does: "Set, replace or remove a node's picture.", takes: { node: 'id', url: 'the picture itself as a data: address (png, jpeg, gif or webp), kept inside the map; null removes it', position: '"top" (default), "bottom", "left", "right" or "center" (behind the text) (optional)', width: 'drawn width in map units (optional; with height)', height: 'drawn height in map units (optional; with width)' }, after: 'Only that node’s picture differs.' },
  { verb: 'style', family: 'node', does: 'Set the look of nodes themselves.', takes: { nodes: 'list of ids', set: `settings to change: ${NODE_STYLE_KEYS.join(', ')}; a value of null removes one`, clear: 'true to remove all of the nodes’ own styling (instead of set)' }, after: 'Only those nodes’ own styling differs. Lines are untouched.' },
  { verb: 'fold', family: 'node', does: 'Fold nodes shut or open them.', takes: { nodes: 'list of ids', folded: 'true to fold, false to open' }, after: 'Only whether those nodes show their branches differs.' },
  { verb: 'place', family: 'node', does: 'Say where nodes sit on the canvas.', takes: { places: 'list of { node: id, at: [x, y] measured from the centre of its parent (for the centre of a tree: from its automatic place), or null for the automatic place; side: "left" or "right" (optional); position: MindMup’s own position value to keep in step (optional) }' }, after: 'Only where those nodes sit differs. Parents stay as they are, and so does order, except that a node given the other side of its centre joins the end of that side.' },

  // ---- lines
  { verb: 'line', family: 'line', does: 'Set the look of one line: the line from a node to its parent, or a cross link.', takes: { node: 'id of the node whose line to its parent is meant, or', link: '[from id, to id] of a cross link', set: `settings to change: ${LINE_STYLE_KEYS.join(', ')}; null removes one`, look: 'a whole look to apply at once: { color, dashed, width, arrow } (instead of set)', clear: 'true to remove the line’s own styling (instead of set)' }, after: 'Only that line’s own styling differs.' },
  { verb: 'link', family: 'line', does: 'Draw a cross link between two nodes.', takes: { from: 'id', to: 'id' }, after: 'One more cross link exists. The tree is unchanged.' },
  { verb: 'unlink', family: 'line', does: 'Remove a cross link.', takes: { from: 'id', to: 'id' }, after: 'That cross link is gone. The tree is unchanged.' },

  // ---- the whole map
  { verb: 'set', family: 'map', does: 'Change a setting of the whole map.', takes: { setting: '"layout", "balance" or "lines"', value: 'for layout: "free" or "auto"; for balance: "compact" or "even" (every child of a parent gets the same room, so the middle one is level with it); for lines: { width, shape } with shape "curve", "fork" or "straight"' }, after: 'Only that setting differs.' },
  { verb: 'batch', family: 'map', does: 'Carry out several verbs as one change: all of them, or none.', takes: { verbs: 'list of verbs, carried out in order; a later one may name what an earlier one made (give "add" an id). Not undo, redo or another batch', since: 'the revision at which you read the map (optional): the batch is then refused if anyone else has since changed what it changes' }, after: 'Every verb in the list was carried out, as one step that one undo takes back; or none was, and the map is as it was.' },
  { verb: 'undo', family: 'map', does: 'Take back the last change, whoever made it.', takes: {}, after: 'The map is as it was before that change.', host: true },
  { verb: 'redo', family: 'map', does: 'Make the last undone change again.', takes: {}, after: 'The map is as it was before the undo.', host: true },
];

export const VIEWS = [
  { view: 'maps', shows: 'The list of maps.' },
  { view: 'outline', shows: 'A map as indented text, each node with its id.', takes: { node: 'id (optional): only this node and what is under it', depth: 'a number (optional): only so many levels below the start; a node cut short says how many are under it' } },
  { view: 'find', shows: 'The nodes whose text or note contains some words.', takes: { query: 'the words' } },
  { view: 'node', shows: 'One node in full: text, note, styling, parent and children.', takes: { node: 'id' } },
  { view: 'export', shows: 'The whole map as a JSON file that names its schema in "$schema", to keep or pass on. It opens here like any map.' },
  { view: 'log', shows: 'Every verb carried out on a map: who, what, and at which revision.' },
];

const VERB_NAMES = new Set(CATALOGUE.map((c) => c.verb));

// ---------------------------------------------------------------- naming nodes

class Refusal extends Error {}
const refuse = (why) => {
  throw new Refusal(why);
};

// Every node by id. An id is matched exactly; failing that, an id made of
// text (not a number) may be shortened to its first few characters as long as
// only one node starts so.
function indexOf(doc) {
  const byId = new Map();
  const twice = new Set();
  const parents = new Map();
  mup.walk(doc, (n, parent) => {
    const key = String(n.id);
    if (byId.has(key)) twice.add(key);
    byId.set(key, n);
    parents.set(n, parent || null);
  });
  const find = (id, what = 'node') => {
    if (id === undefined || id === null || id === '') refuse(`Which ${what}? No id was given.`);
    const key = String(id);
    if (twice.has(key)) refuse(`Two nodes share the id ${key}, so it does not say which is meant.`);
    if (byId.has(key)) return byId.get(key);
    if (key.length >= 4 && !/^-?\d+$/.test(key)) {
      // only text ids are shortened: part of a number is another number
      const hits = [...byId.keys()].filter((k) => k.startsWith(key));
      if (hits.length === 1) return byId.get(hits[0]);
      if (hits.length > 1) refuse(`${hits.length} nodes have an id starting with ${key}. Give more of the id.`);
    }
    return refuse(`There is no node with the id ${key}.`);
  };
  const list = (ids, what = 'nodes') => {
    if (!Array.isArray(ids) || !ids.length) refuse(`Which ${what}? Give a list of ids.`);
    const nodes = ids.map((id) => find(id));
    if (new Set(nodes).size !== nodes.length) refuse('The same node is named twice.');
    return nodes;
  };
  return { byId, parents, find, list, has: (id) => byId.has(String(id)) };
}

// A title is for a few words or a few lines. Longer text belongs in a note.
export const TITLE_MAX = 10000;
const titleFits = (t) => {
  if (typeof t === 'string' && t.length > TITLE_MAX) refuse(`A title is at most ${TITLE_MAX} characters. Longer text belongs in a note.`);
};
const branchTitlesFit = (b, depth = 0) => {
  if (!isObject(b) || depth > 200) return;
  titleFits(b.title);
  if (isObject(b.ideas)) for (const k of Object.keys(b.ideas)) branchTitlesFit(b.ideas[k], depth + 1);
};
const label = (node) => `"${String(node.title ?? '').replace(/\s+/g, ' ').slice(0, 40)}"`;
const isCentre = (doc, node) => doc.roots.includes(node);
const sideOf = (v) => {
  if (v === undefined || v === null) return null;
  if (v !== 'left' && v !== 'right') refuse('A side is "left" or "right".');
  return v;
};
const pair = (v, what) => {
  if (!Array.isArray(v) || v.length < 2 || !Number.isFinite(v[0]) || !Number.isFinite(v[1])) refuse(`${what} is two numbers: [x, y].`);
  return [v[0], v[1]];
};
function freshId(ix, ctx, given) {
  if (given === undefined || given === null) return ctx.newId();
  if (typeof given !== 'string' && typeof given !== 'number') refuse('An id is text or a number.');
  if (ix.has(given)) refuse(`The id ${given} is already in use.`);
  return given;
}
const idsOf = (nodes) => nodes.map((n) => n.id);

// ---------------------------------------------------------------- the verbs

const DO = {
  add(doc, v, ix, ctx) {
    const parent = ix.find(v.parent, 'parent');
    if (v.title !== undefined && typeof v.title !== 'string') refuse('A title is text.');
    titleFits(v.title);
    if (v.before !== undefined && v.after !== undefined) refuse('Give before or after, not both.');
    const beside = v.before !== undefined ? ix.find(v.before, 'sibling') : v.after !== undefined ? ix.find(v.after, 'sibling') : null;
    if (beside && ix.parents.get(beside) !== parent) refuse(`${label(beside)} is not under ${label(parent)}.`);
    const twoSided = isCentre(doc, parent);
    let side = sideOf(v.side);
    if (side && !twoSided) refuse('Only the centre of a tree has a left and a right side.');
    if (side && beside && beside.rank < 0 !== (side === 'left')) refuse(`${label(beside)} is on the other side.`);
    const id = freshId(ix, ctx, v.id);
    // ---- checked; now act
    const node = mup.makeNode(id, v.title ?? '');
    if (beside) {
      node.rank = beside.rank < 0 ? -1e9 : 1e9;
      parent.children.splice(parent.children.indexOf(beside) + (v.before !== undefined ? 0 : 1), 0, node);
    } else {
      if (!side && twoSided) {
        const left = parent.children.filter((c) => c.rank < 0).length;
        side = left > 0 && left < parent.children.length - left ? 'left' : 'right'; // keep a two-sided tree balanced
      }
      if (side === 'left') node.rank = -1e9;
      parent.children.push(node);
    }
    mup.setCollapsed(parent, false);
    mup.rerank(parent.children, twoSided);
    return { verb: { ...v, parent: parent.id, id, ...(beside ? { [v.before !== undefined ? 'before' : 'after']: beside.id } : twoSided ? { side: node.rank < 0 ? 'left' : 'right' } : {}) }, changed: [parent.id], made: [id] };
  },

  rename(doc, v, ix) {
    const node = ix.find(v.node);
    if (typeof v.title !== 'string') refuse('A title is text.');
    titleFits(v.title);
    node.title = v.title;
    return { verb: { ...v, node: node.id }, changed: [node.id] };
  },

  remove(doc, v, ix) {
    const nodes = ix.list(v.nodes);
    const centre = nodes.find((n) => isCentre(doc, n));
    if (centre) refuse(`${label(centre)} is the centre of a tree, and a centre cannot be removed. Move it under another node first.`);
    const top = mup.topMost(doc, nodes);
    const parents = [...new Set(top.map((n) => ix.parents.get(n)))];
    mup.removeNodes(doc, nodes);
    return { verb: { ...v, nodes: idsOf(nodes) }, changed: idsOf(parents), gone: top.flatMap((n) => idsOf(mup.branchOf(n))) };
  },

  move(doc, v, ix) {
    const nodes = ix.list(v.nodes);
    const parent = ix.find(v.parent, 'parent');
    const side = sideOf(v.side);
    const twoSided = isCentre(doc, parent);
    if (side && !twoSided) refuse('Only the centre of a tree has a left and a right side.');
    for (let n = parent; n; n = ix.parents.get(n)) if (nodes.includes(n)) refuse(`${label(n)} cannot go under itself or its own branch.`);
    const centres = nodes.filter((n) => isCentre(doc, n));
    if (centres.length && doc.mode !== 'multi') refuse('This file holds a single tree, so its centre cannot be moved.');
    // ---- checked; now act
    const top = mup.topMost(doc, nodes); // a node that travels inside another named node stays where it is in that branch
    const from = top.map((n) => ix.parents.get(n)).filter(Boolean);
    const onLeft = side === 'left';
    for (const n of top) {
      if (isCentre(doc, n)) mup.attachTree(doc, n, parent, onLeft);
      else mup.moveNodes(doc, [n], parent, onLeft);
    }
    return { verb: { ...v, nodes: idsOf(nodes), parent: parent.id }, changed: [...new Set([parent.id, ...idsOf(from), ...idsOf(top)])] };
  },

  shift(doc, v, ix) {
    const nodes = ix.list(v.nodes);
    if (v.by !== -1 && v.by !== 1) refuse('Shift by -1 (up) or 1 (down).');
    if (nodes.some((n) => isCentre(doc, n))) refuse('The centre of a tree has no siblings to move among.');
    const parent = ix.parents.get(nodes[0]);
    if (nodes.some((n) => ix.parents.get(n) !== parent)) refuse('Those nodes do not share a parent.');
    if (isCentre(doc, parent) && nodes.some((n) => n.rank < 0 !== nodes[0].rank < 0)) refuse('Those nodes are on different sides of the centre.');
    if (!mup.shiftNodes(doc, nodes, v.by)) refuse(`Already at the ${v.by < 0 ? 'top' : 'bottom'}.`);
    return { verb: { ...v, nodes: idsOf(nodes) }, changed: [parent.id] };
  },

  wrap(doc, v, ix, ctx) {
    const node = ix.find(v.node);
    if (isCentre(doc, node)) refuse(`${label(node)} is the centre of a tree; there is nothing above it to stand between.`);
    if (v.title !== undefined && typeof v.title !== 'string') refuse('A title is text.');
    titleFits(v.title);
    const id = freshId(ix, ctx, v.id);
    const parent = ix.parents.get(node);
    const fresh = mup.insertParent(doc, node);
    fresh.id = id;
    fresh.title = v.title ?? '';
    return { verb: { ...v, node: node.id, id }, changed: [parent.id, node.id], made: [id] };
  },

  detach(doc, v, ix) {
    const node = ix.find(v.node);
    if (isCentre(doc, node)) refuse(`${label(node)} is already the centre of its own tree.`);
    if (doc.mode !== 'multi') refuse('This file holds a single tree, so a node cannot be cut loose from it.');
    const side = sideOf(v.side);
    const at = v.at === undefined || v.at === null ? null : pair(v.at, 'at');
    if (v.position !== undefined && !(Array.isArray(v.position) && v.position.length >= 2 && v.position.every(Number.isFinite))) refuse('position is a list of numbers.');
    const parent = ix.parents.get(node);
    if (v.position) {
      if (!isObject(node.attr)) node.attr = {};
      node.attr.position = [...v.position];
    }
    mup.detachNode(doc, node, side === 'left');
    if (at) mup.setTreeOffset(node, at[0], at[1]);
    return { verb: { ...v, node: node.id }, changed: [parent.id, node.id] };
  },

  paste(doc, v, ix, ctx) {
    const parent = ix.find(v.parent, 'parent');
    if (!Array.isArray(v.branches) || !v.branches.length || !v.branches.every(isObject)) refuse('Give the branches to paste as a list of { title, ideas }.');
    for (const b of v.branches) branchTitlesFit(b);
    const count = (idea) => 1 + (isObject(idea.ideas) ? Object.values(idea.ideas).filter(isObject).reduce((n, i) => n + count(i), 0) : 0);
    const total = v.branches.reduce((n, b) => n + count(b), 0);
    let ids = null;
    if (v.ids !== undefined) {
      if (!Array.isArray(v.ids) || v.ids.length !== total) refuse(`These branches hold ${total} nodes, so ${total} ids are needed.`);
      if (new Set(v.ids.map(String)).size !== total) refuse('The same id is given twice.');
      v.ids.forEach((id) => freshId(ix, ctx, id));
      ids = v.ids;
    }
    // ---- checked; now act
    const pasted = mup.pasteBranches(doc, parent, JSON.parse(JSON.stringify(v.branches)));
    const all = pasted.flatMap((n) => mup.branchOf(n));
    if (!ids) ids = all.map(() => ctx.newId());
    all.forEach((n, i) => (n.id = ids[i]));
    return { verb: { ...v, parent: parent.id, ids }, changed: [parent.id], made: idsOf(pasted), top: idsOf(pasted) };
  },

  note(doc, v, ix) {
    const node = ix.find(v.node);
    if (typeof v.text !== 'string') refuse('A note is text. Empty text clears it.');
    if (v.html !== undefined && v.html !== null && typeof v.html !== 'string') refuse('A formatted note is text holding HTML.');
    mup.setNote(node, v.text, v.html || undefined);
    return { verb: { ...v, node: node.id }, changed: [node.id] };
  },

  picture(doc, v, ix) {
    const node = ix.find(v.node);
    if (v.url === null) {
      if (!mup.getPicture(node)) refuse('That node has no picture to remove.');
      mup.setPicture(node, null);
      return { verb: { verb: 'picture', node: node.id, url: null }, changed: [node.id] };
    }
    // Only a picture carried inside the map, and only of a kind a browser
    // decodes as an image. An address on the web is never fetched.
    if (typeof v.url !== 'string' || !PICTURE_URL.test(v.url)) refuse('A picture is a data: address holding a png, jpeg, gif or webp image, or null to remove it. Web addresses are not loaded.');
    if (v.url.length > PICTURE_LIMIT) refuse(`That picture is too large to keep in a map (over ${Math.round(PICTURE_LIMIT / 1.37e6)} MB).`);
    const position = v.position ?? 'top';
    if (!['top', 'bottom', 'left', 'right', 'center'].includes(position)) refuse('The position is "top", "bottom", "left", "right" or "center".');
    const sized = v.width !== undefined || v.height !== undefined;
    if (sized && !(Number.isFinite(v.width) && v.width > 0 && Number.isFinite(v.height) && v.height > 0)) refuse('Give both width and height, as numbers above zero, or neither.');
    mup.setPicture(node, { url: v.url, position, ...(sized ? { width: v.width, height: v.height } : {}) });
    return { verb: { ...v, node: node.id, position }, changed: [node.id] };
  },

  style(doc, v, ix) {
    const nodes = ix.list(v.nodes);
    if ((v.clear === true) === (v.set !== undefined)) refuse('Give either set (the settings to change) or clear: true.');
    if (v.clear !== true) {
      if (!isObject(v.set) || !Object.keys(v.set).length) refuse('set is an object of settings to change.');
      for (const [key, value] of Object.entries(v.set)) {
        if (!NODE_STYLE_KEYS.includes(key)) refuse(`"${key}" is not a node setting. The settings are: ${NODE_STYLE_KEYS.join(', ')}.`);
        if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) refuse(`The value of ${key} is text, a number, true or false, or null to remove it.`);
      }
    }
    for (const n of nodes) {
      if (v.clear === true) style.clearNodeStyle(n);
      else for (const [key, value] of Object.entries(v.set)) key === 'background' ? mup.setBackground(n, value) : style.setStyle(n, key, value);
    }
    return { verb: { ...v, nodes: idsOf(nodes) }, changed: idsOf(nodes) };
  },

  fold(doc, v, ix) {
    const nodes = ix.list(v.nodes);
    if (typeof v.folded !== 'boolean') refuse('folded is true (fold shut) or false (open).');
    const centre = v.folded && nodes.find((n) => isCentre(doc, n));
    if (centre) refuse(`${label(centre)} is the centre of a tree, and a centre is never folded.`);
    for (const n of nodes) mup.setCollapsed(n, v.folded);
    return { verb: { ...v, nodes: idsOf(nodes) }, changed: idsOf(nodes) };
  },

  place(doc, v, ix) {
    if (!Array.isArray(v.places) || !v.places.length || !v.places.every(isObject)) refuse('Give places as a list of { node, at }.');
    const todo = v.places.map((p) => {
      const node = ix.find(p.node);
      const parent = ix.parents.get(node);
      const at = p.at === null ? null : pair(p.at, 'at');
      const side = sideOf(p.side);
      if (side && !(parent && isCentre(doc, parent))) refuse('Only nodes directly under the centre of a tree have a side.');
      if (p.position !== undefined && !(Array.isArray(p.position) && p.position.length >= 2 && p.position.every(Number.isFinite))) refuse('position is a list of numbers.');
      return { node, parent, at, side, position: p.position };
    });
    if (new Set(todo.map((t) => t.node)).size !== todo.length) refuse('The same node is placed twice.');
    for (const t of todo) {
      if (!t.parent) mup.setTreeOffset(t.node, t.at ? t.at[0] : 0, t.at ? t.at[1] : 0);
      else mup.setPlaced(t.node, t.at);
      if (t.position) {
        if (!isObject(t.node.attr)) t.node.attr = {};
        t.node.attr.position = [...t.position];
      }
      if (t.side && t.node.rank < 0 !== (t.side === 'left')) {
        t.node.rank = t.side === 'left' ? -1e9 : 1e9;
        mup.rerank(t.parent.children, true);
      }
    }
    return { verb: { ...v, places: v.places.map((p, i) => ({ ...p, node: todo[i].node.id })) }, changed: idsOf(todo.map((t) => t.node)) };
  },

  line(doc, v, ix) {
    const forms = [v.set !== undefined, v.look !== undefined, v.clear === true].filter(Boolean).length;
    if (forms !== 1) refuse('Give one of: set (settings to change), look (a whole look), or clear: true.');
    if ((v.node !== undefined) === (v.link !== undefined)) refuse('Say which line: node (the line from that node to its parent) or link ([from, to] of a cross link).');
    let target;
    let isLink = false;
    let out;
    if (v.node !== undefined) {
      target = ix.find(v.node);
      if (isCentre(doc, target)) refuse(`${label(target)} is the centre of a tree and has no line to a parent.`);
      out = { node: target.id };
    } else {
      const found = findLink(doc, ix, v.link);
      target = found.link;
      isLink = true;
      out = { link: [found.from.id, found.to.id] };
    }
    if (v.set !== undefined) {
      if (!isObject(v.set) || !Object.keys(v.set).length) refuse('set is an object of settings to change.');
      for (const key of Object.keys(v.set)) if (!LINE_STYLE_KEYS.includes(key)) refuse(`"${key}" is not a line setting. The settings are: ${LINE_STYLE_KEYS.join(', ')}.`);
    }
    if (v.look !== undefined && !isObject(v.look)) refuse('look is { color, dashed, width, arrow }.');
    if (v.clear === true) isLink ? style.clearLinkStyle(target) : style.clearConnector(target);
    else if (v.look) style.pasteLineStyle(target, v.look, isLink);
    else for (const [key, value] of Object.entries(v.set)) isLink ? style.setLinkStyle(target, key, value) : style.setConnector(target, key, value);
    return { verb: { ...v, ...out }, changed: isLink ? [] : [target.id] };
  },

  link(doc, v, ix) {
    const from = ix.find(v.from, 'node to link from');
    const to = ix.find(v.to, 'node to link to');
    if (from === to) refuse('A cross link joins two different nodes.');
    const same = (l) => (String(l.ideaIdFrom) === String(from.id) && String(l.ideaIdTo) === String(to.id)) || (String(l.ideaIdFrom) === String(to.id) && String(l.ideaIdTo) === String(from.id));
    if (mup.getLinks(doc).some(same)) refuse(`${label(from)} and ${label(to)} are already linked.`);
    const holder = mup.linksHolder(doc);
    if (!Array.isArray(holder.links)) holder.links = [];
    holder.links.push({ ideaIdFrom: from.id, ideaIdTo: to.id });
    return { verb: { ...v, from: from.id, to: to.id }, changed: [] };
  },

  unlink(doc, v, ix) {
    const found = findLink(doc, ix, [v.from, v.to]);
    const holder = mup.linksHolder(doc);
    holder.links.splice(holder.links.indexOf(found.link), 1);
    return { verb: { ...v, from: found.from.id, to: found.to.id }, changed: [] };
  },

  set(doc, v) {
    if (v.setting === 'layout') {
      if (v.value !== 'free' && v.value !== 'auto') refuse('The layout is "free" (a dropped node stays put) or "auto".');
      mup.setLayoutMode(doc, v.value);
    } else if (v.setting === 'balance') {
      if (v.value !== 'compact' && v.value !== 'even') refuse('The balance is "compact" (each child takes the room it needs) or "even" (every child of a parent takes the same room).');
      mup.setBalance(doc, v.value);
    } else if (v.setting === 'lines') {
      const { width, shape, ...rest } = isObject(v.value) ? v.value : refuse('For lines, value is { width, shape }.');
      if (Object.keys(rest).length) refuse('For lines, value holds width and shape only.');
      if (width === undefined && shape === undefined) refuse('Give a width, a shape, or both.');
      if (width !== undefined && !(Number.isFinite(width) && width > 0 && width <= 20)) refuse('A line width is a number above 0, up to 20.');
      if (shape !== undefined && !style.LINE_SHAPES.includes(shape)) refuse(`A line shape is one of: ${style.LINE_SHAPES.join(', ')}.`);
      style.setLines(doc, { width, shape });
    } else refuse('The settings of a map are "layout" and "lines".');
    return { verb: { ...v }, changed: [] };
  },
};

function findLink(doc, ix, ends) {
  if (!Array.isArray(ends) || ends.length !== 2) refuse('A cross link is named by its two ends: [from id, to id].');
  const a = ix.find(ends[0], 'end of the link');
  const b = ix.find(ends[1], 'end of the link');
  const is = (l, x, y) => String(l.ideaIdFrom) === String(x.id) && String(l.ideaIdTo) === String(y.id);
  const links = mup.getLinks(doc);
  const link = links.find((l) => is(l, a, b)) || links.find((l) => is(l, b, a));
  if (!link) refuse(`There is no cross link between ${label(a)} and ${label(b)}.`);
  return is(link, a, b) ? { link, from: a, to: b } : { link, from: b, to: a };
}

// Where the id of a new node comes from when the verb names none. A map on
// one computer counts upwards. A shared map cannot: two people would count to
// the same number at the same moment, so there the editor asks for ids at
// random (idsFrom(randomId)) and sends them inside the verb.
let ownIds = null;
export const idsFrom = (make) => void (ownIds = make || null);

// Carry out one verb on a document, in place.
export function run(doc, verb, ctx = {}) {
  if (!isObject(verb) || typeof verb.verb !== 'string') return { refused: 'A verb is an object with a name: { "verb": "rename", ... }.' };
  if (!VERB_NAMES.has(verb.verb)) return { refused: `"${verb.verb}" is not a verb. The verbs are: ${[...VERB_NAMES].join(', ')}.` };
  const fn = DO[verb.verb];
  if (!fn) return { refused: `"${verb.verb}" acts on a map's history and is carried out by the map's host, not on a document.` };
  const takes = Object.keys(CATALOGUE.find((c) => c.verb === verb.verb).takes);
  const stray = Object.keys(verb).filter((k) => k !== 'verb' && !takes.includes(k));
  if (stray.length) return { refused: `"${verb.verb}" does not take ${stray.map((k) => `"${k}"`).join(' or ')}. It takes: ${takes.join(', ') || 'nothing'}.` };
  try {
    let make = null;
    const out = fn(doc, verb, indexOf(doc), { newId: () => (ctx.newId ? ctx.newId() : ownIds ? ownIds() : (make ??= mup.idFactory(doc))()) });
    return { done: true, changed: [], made: [], ...out };
  } catch (err) {
    if (err instanceof Refusal) return { refused: err.message };
    throw err;
  }
}

// What a verb would touch, on the document as it is now: so that two changes
// made without sight of each other can be told apart from two that collide.
//   self    nodes whose own text, look, place or parent it writes
//   attach  nodes it only hangs something on or takes something off: a child, a cross link
//   gone    nodes it deletes, with everything under them (these are in self too)
// A verb that cannot be carried out touches whatever of it can be found.
export function touches(doc, verb) {
  const ix = indexOf(doc);
  const self = new Set();
  const attach = new Set();
  const gone = new Set();
  const get = (id) => {
    try {
      return ix.find(id);
    } catch {
      return null;
    }
  };
  const all = (ids) => (Array.isArray(ids) ? ids.map(get).filter(Boolean) : []);
  const parent = (n) => ix.parents.get(n);
  const hang = (n) => n && attach.add(String(n.id));
  const write = (n) => n && self.add(String(n.id));
  const v = isObject(verb) ? verb : {};
  if (v.verb === 'add' || v.verb === 'paste') hang(get(v.parent));
  else if (v.verb === 'rename' || v.verb === 'note' || v.verb === 'picture') write(get(v.node));
  else if (v.verb === 'style' || v.verb === 'fold') all(v.nodes).forEach(write);
  else if (v.verb === 'place') all(Array.isArray(v.places) ? v.places.map((p) => isObject(p) && p.node) : []).forEach(write);
  else if (v.verb === 'shift') all(v.nodes).forEach(write);
  else if (v.verb === 'wrap' || v.verb === 'detach') {
    const n = get(v.node);
    write(n);
    if (n) hang(parent(n));
  } else if (v.verb === 'move') {
    for (const n of all(v.nodes)) {
      write(n);
      hang(parent(n));
    }
    hang(get(v.parent));
  } else if (v.verb === 'remove') {
    for (const n of all(v.nodes)) {
      hang(parent(n));
      for (const under of mup.branchOf(n)) {
        write(under);
        gone.add(String(under.id));
      }
    }
  } else if (v.verb === 'line') {
    if (v.node !== undefined) write(get(v.node));
    else all(v.link).forEach(hang);
  } else if (v.verb === 'link' || v.verb === 'unlink') {
    hang(get(v.from));
    hang(get(v.to));
  } else if (v.verb === 'set') self.add('#map'); // a setting of the whole map: only another setting collides with it
  return { self: [...self], attach: [...attach], gone: [...gone] };
}

// Several verbs as one: carried out in order on the document, in place. If one
// cannot be done the answer is a refusal and the document is left part-changed:
// the caller puts it back (a host does). See MapHost.submit for the rest.
export const BATCH_MAX = 200;
export function runBatch(doc, verb, ctx = {}) {
  if (!isObject(verb) || verb.verb !== 'batch') return { refused: 'A batch is { "verb": "batch", "verbs": [ ... ] }.' };
  const stray = Object.keys(verb).filter((k) => !['verb', 'verbs', 'since'].includes(k));
  if (stray.length) return { refused: `"batch" does not take ${stray.map((k) => `"${k}"`).join(' or ')}. It takes: verbs, since.` };
  if (!Array.isArray(verb.verbs) || !verb.verbs.length) return { refused: 'Give the verbs of a batch as a list.' };
  if (verb.verbs.length > BATCH_MAX) return { refused: `A batch is at most ${BATCH_MAX} verbs.` };
  const since = verb.since === undefined || verb.since === null ? null : verb.since;
  if (since !== null && !(Number.isInteger(since) && since >= 0)) return { refused: '"since" is the number of a revision.' };
  const done = [];
  const changed = new Set();
  const made = new Set();
  const t = { self: new Set(), attach: new Set(), gone: new Set() };
  for (const [i, v] of verb.verbs.entries()) {
    const name = isObject(v) ? v.verb : undefined;
    if (name === 'batch' || name === 'undo' || name === 'redo') return { refused: `Verb ${i + 1} of the batch is "${name}", which cannot be part of one.` };
    const one = touches(doc, v);
    const out = run(doc, v, ctx);
    if (!out.done) return { refused: `Verb ${i + 1} of ${verb.verbs.length}${typeof name === 'string' ? ` ("${name}")` : ''} could not be carried out, so none was: ${out.refused}` };
    for (const k of ['self', 'attach', 'gone']) for (const id of one[k]) t[k].add(id);
    for (const id of out.changed) changed.add(id);
    for (const id of out.made) made.add(id);
    done.push(out.verb);
  }
  // what the batch itself made, nobody else can have touched
  const mine = new Set([...made].map(String));
  const others = (set) => [...set].filter((id) => !mine.has(id));
  return { done: true, verb: { verb: 'batch', verbs: done, ...(since !== null ? { since } : {}) }, changed: [...changed].filter((id) => !made.has(id)), made: [...made], touches: { self: others(t.self), attach: others(t.attach), gone: others(t.gone) } };
}

// ---------------------------------------------------------------- the views

// The shortest beginning of each id that still names one node (at least 4
// characters), so long ids can be read and typed.
export function shortIds(doc) {
  const ids = [];
  mup.walk(doc, (n) => ids.push(String(n.id)));
  const short = new Map();
  for (const id of ids) {
    let len = /^-?\d+$/.test(id) ? id.length : Math.min(4, id.length); // a number is never shortened
    while (len < id.length && ids.some((o) => o !== id && o.startsWith(id.slice(0, len)))) len++;
    short.set(id, id.slice(0, len));
  }
  return short;
}

const oneLine = (s) => String(s ?? '').replace(/\s*\n\s*/g, ' ');

// A map as indented text. Each line: the node's id in brackets, then its
// text, then marks for a note (+note) and a folded branch (+folded).
// With `node`, only that node and what is under it; with `depth`, only so many
// levels below where it starts, and a node whose children are left out says
// how many nodes are under it (+12 below). Ids are the same short ones either way.
export function outline(doc, { node: from, depth } = {}) {
  let top = null;
  if (from !== undefined && from !== null && from !== '') {
    try {
      top = indexOf(doc).find(from);
    } catch (err) {
      if (err instanceof Refusal) return `refused: ${err.message}\n`;
      throw err;
    }
  }
  const deep = Number.isInteger(depth) && depth >= 0 ? depth : Infinity;
  const short = shortIds(doc);
  const parents = top ? mup.parentMap(doc) : null;
  const lines = [];
  const line = (n, parent, level) => {
    const under = level >= deep && n.children.length ? mup.branchOf(n).length - 1 : 0;
    const marks = `${mup.getNote(n) ? ' +note' : ''}${mup.isCollapsed(n) ? ' +folded' : ''}${parent && doc.roots.includes(parent) && n.rank < 0 ? ' +left' : ''}${under ? ` +${under} below` : ''}`;
    lines.push(`${'  '.repeat(level)}[${short.get(String(n.id))}] ${oneLine(n.title)}${marks}`);
    if (level < deep) for (const c of n.children) line(c, n, level + 1);
  };
  if (top) {
    const path = [];
    for (let p = parents.get(top); p; p = parents.get(p)) path.unshift(oneLine(p.title));
    if (path.length) lines.push(`in ${path.join(' > ')}:`);
    line(top, parents.get(top), 0);
  } else for (const root of doc.roots) line(root, null, 0);
  const links = top ? [] : mup.getLinks(doc);
  if (links.length) {
    lines.push('', 'cross links:');
    for (const l of links) lines.push(`  [${short.get(String(l.ideaIdFrom)) ?? l.ideaIdFrom}] -- [${short.get(String(l.ideaIdTo)) ?? l.ideaIdTo}]`);
  }
  return lines.join('\n') + '\n';
}

export function find(doc, query) {
  const short = shortIds(doc);
  const parents = mup.parentMap(doc);
  return mup.search(doc, query).map((n) => {
    const path = [];
    for (let p = parents.get(n); p; p = parents.get(p)) path.unshift(oneLine(p.title));
    return { id: n.id, short: short.get(String(n.id)), title: n.title, path, note: mup.getNote(n) || undefined };
  });
}

export function node(doc, id) {
  try {
    const ix = indexOf(doc);
    const n = ix.find(id);
    const parent = ix.parents.get(n);
    return {
      id: n.id,
      title: n.title,
      parent: parent ? parent.id : null,
      centre: !parent,
      side: parent && doc.roots.includes(parent) ? (n.rank < 0 ? 'left' : 'right') : undefined,
      children: n.children.map((c) => ({ id: c.id, title: c.title })),
      folded: mup.isCollapsed(n),
      note: mup.getNote(n) || undefined,
      noteHtml: mup.getNoteHtml(n) || undefined,
      style: isObject(n.attr) && isObject(n.attr.style) ? n.attr.style : undefined,
      line: isObject(n.attr) && isObject(n.attr.parentConnector) ? n.attr.parentConnector : undefined,
      placed: mup.getPlaced(n) || undefined,
      links: mup.getLinks(doc).filter((l) => String(l.ideaIdFrom) === String(n.id) || String(l.ideaIdTo) === String(n.id)).map((l) => [l.ideaIdFrom, l.ideaIdTo]),
    };
  } catch (err) {
    if (err instanceof Refusal) return { refused: err.message };
    throw err;
  }
}

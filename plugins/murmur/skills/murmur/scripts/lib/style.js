// Colours and text styling, read from a map file and written back to it.
//
// A MindMup export carries its look in three places (see docs/format.md):
//   - a top-level `theme`: canvas colour, a node style per level, the style of
//     the lines between nodes, and the default style of cross links;
//   - per node, `attr.style` (overrides) and `attr.parentConnector` (the line
//     to its parent);
//   - per cross link, `attr.style`.
// This module turns those into plain "look" objects the editor can draw, and
// has the setters the editor uses to change them. It knows nothing about the
// screen.

import { linksHolder } from './mup.js';

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v) => (typeof v === 'string' && v ? v : undefined);

function merge(a, b) {
  if (!isObject(a) || !isObject(b)) return b === undefined ? a : b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = merge(a[k], v);
  return out;
}

// Theme values can point at other theme values: "theme:canvas.backgroundColor".
function deref(theme, value, depth = 0) {
  if (typeof value !== 'string' || !value.startsWith('theme:') || depth > 5) return value;
  let v = theme;
  for (const key of value.slice(6).split('.')) v = isObject(v) ? v[key] : undefined;
  return deref(theme, v, depth + 1);
}

// The three shapes a map's lines can take, and the theme's word for each.
// In the order MindMup's Customize theme panel shows them:
// 'curve': lines curve smoothly out from one point on the parent (the default);
// 'fork': lines leave the parent along a shared stem and turn through rounded corners;
// 'straight': straight, angled lines.
export const LINE_SHAPES = ['curve', 'fork', 'straight'];
const SHAPE_WORDS = { curve: 'curved', fork: 'rounded', straight: 'straight' };
const shapeOf = (word) => (word === 'straight' ? 'straight' : word === 'rounded' ? 'fork' : 'curve');

// The map's theme in a form that is quick to ask questions of, or null when
// the file has none (then the editor's own plain look is used).
// A colour as CSS writes one, and nothing more: a name, a hex number, or rgb()/hsl() of plain numbers.
export const isColour = (v) => typeof v === 'string' && v.length <= 60 && (/^[a-z]{3,30}$/i.test(v) || /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) || /^(?:rgb|hsl)a?\([0-9.,%\s/]{1,40}\)$/i.test(v));

export function readTheme(doc) {
  const raw = linksHolder(doc).theme;
  if (!isObject(raw)) return null;
  const levels = new Map();
  for (const entry of Array.isArray(raw.node) ? raw.node : []) if (isObject(entry) && typeof entry.name === 'string') levels.set(entry.name, entry);
  const base = levels.get('default') || {};
  const cache = new Map();
  const nodeAt = (depth) => {
    if (!cache.has(depth)) {
      const s = merge(base, levels.get(`level_${depth}`) || {});
      const text = isObject(s.text) ? s.text : {};
      const font = isObject(text.font) ? text.font : {};
      const line = isObject(s.border) && isObject(s.border.line) ? s.border.line : {};
      const weight = font.weight === 'bold' ? 700 : font.weight === 'normal' ? 400 : Number(font.weight);
      cache.set(depth, {
        fill: str(deref(raw, s.backgroundColor)),
        border: str(deref(raw, line.color)),
        borderWidth: num(line.width),
        radius: num(s.cornerRadius),
        color: str(deref(raw, text.color)),
        // MindMup draws text at `size` map units (a 320-wide picture is 320 of the
        // same units); `sizePx` is that value in points-to-pixels form and is not used
        fontSize: num(font.size) ?? (num(font.sizePx) !== undefined ? Math.round(font.sizePx / 1.33) : undefined),
        fontWeight: Number.isFinite(weight) ? weight : undefined,
        fontFamily: str(font.family),
        align: ['left', 'center', 'right'].includes(text.alignment) ? text.alignment : undefined,
      });
    }
    return cache.get(depth);
  };
  const connector = isObject(raw.connector) ? Object.values(raw.connector).find(isObject) || {} : {};
  const cLine = isObject(connector.line) ? connector.line : {};
  const cLabel = isObject(connector.label) && isObject(connector.label.text) ? connector.label.text : {};
  const link = isObject(raw.link) && isObject(raw.link.default) ? raw.link.default : {};
  const lLine = isObject(link.line) ? link.line : {};
  const lLabel = isObject(link.label) && isObject(link.label.text) ? link.label.text : {};
  // it becomes the background of the page: only a plain colour will do, never anything that could name a picture to load
  const given = str(deref(raw, isObject(raw.canvas) ? raw.canvas.backgroundColor : undefined));
  const canvas = given && isColour(given) ? given : '';
  return {
    name: str(raw.name) || '',
    // a transparent canvas shows MindMup's own page, which is a very light grey
    canvas: !canvas || canvas === 'transparent' ? '#fafafa' : canvas,
    nodeAt,
    connector: { color: str(deref(raw, cLine.color)), width: num(cLine.width), shape: shapeOf(cLine.lineStyle), labelColor: str(deref(raw, cLabel.color)) },
    link: { color: str(deref(raw, lLine.color)), width: num(lLine.width), dashed: lLine.lineStyle !== 'solid', labelColor: str(deref(raw, lLabel.color)) },
  };
}

const RADIUS_NAMES = { None: 0, Sq: 0, S: 4, M: 8, L: 12, XL: 16 };
const styleOf = (node) => (isObject(node.attr) && isObject(node.attr.style) ? node.attr.style : {});

// How one node should look: the theme's style for its level, with the node's
// own overrides on top. Anything left undefined falls back to the editor's
// plain look. `custom*` flags say the node itself (not the theme) set a value.
export function nodeLook(theme, node, depth) {
  const base = theme ? theme.nodeAt(depth) : {};
  const st = styleOf(node);
  const ownFill = str(st.background) ?? str(st.backgroundColor);
  const ownColor = str(st.color);
  const radius = st.cornerRadius === 'Rnd' ? 'pill' : typeof st.cornerRadius === 'string' && st.cornerRadius in RADIUS_NAMES ? RADIUS_NAMES[st.cornerRadius] : num(st.cornerRadius);
  return {
    fill: ownFill ?? base.fill,
    customFill: ownFill !== undefined,
    color: ownColor ?? base.color,
    customColor: ownColor !== undefined,
    border: str(st.borderColor) ?? base.border,
    borderWidth: num(st.borderThickness) ?? base.borderWidth,
    radius: radius ?? base.radius,
    fontSize: num(st.fontSize) ?? base.fontSize,
    fontWeight: st.isBold === true ? 700 : st.isBold === false ? 400 : base.fontWeight,
    fontFamily: base.fontFamily,
    italic: st.isItalic === true,
    underline: st.isUnderline === true,
    strike: st.isStrikethrough === true,
    align: ['left', 'center', 'right'].includes(st.textAlign) ? st.textAlign : base.align,
  };
}

const arrowOf = (s) => {
  const a = s.arrowDirection ?? s.arrow;
  if (a === 'down' || a === true || a === 'true' || a === 'to') return 'to';
  if (a === 'up' || a === 'from') return 'from';
  if (a === 'updown' || a === 'both') return 'both';
  return null;
};
const dashedOf = (s) => (s.style === 'dashed' || s.lineStyle === 'dashed' ? true : s.style === 'solid' || s.lineStyle === 'solid' ? false : undefined);

// The colour a node's own line was given, if any.
export const ownLineColor = (node) => (isObject(node.attr) && isObject(node.attr.parentConnector) ? str(node.attr.parentConnector.color) : undefined);

// The line from a node to its parent. A branch colour runs down the branch:
// a node with no line colour of its own takes the nearest ancestor's
// (`inherited`), as MindMup draws it.
export function connectorLook(theme, node, inherited, lines) {
  const base = lines ? { ...(theme ? theme.connector : {}), ...lines } : theme ? theme.connector : {};
  const own = isObject(node.attr) && isObject(node.attr.parentConnector) ? node.attr.parentConnector : {};
  return {
    color: str(own.color) ?? inherited ?? base.color,
    customColor: str(own.color) !== undefined,
    width: num(own.strokeWidth) ?? num(own.width) ?? base.width,
    dashed: dashedOf(own) ?? false,
    shape: base.shape || 'curve',
    label: str(own.label),
    labelColor: (isObject(own.labelStyle) && str(own.labelStyle.color)) || base.labelColor,
    arrow: arrowOf(own),
  };
}

// A cross link between two nodes.
export function linkLook(theme, link) {
  const base = theme ? theme.link : {};
  const own = isObject(link) && isObject(link.attr) && isObject(link.attr.style) ? link.attr.style : {};
  return {
    color: str(own.color) ?? base.color,
    width: num(own.strokeWidth) ?? num(own.width) ?? base.width,
    dashed: dashedOf(own) ?? base.dashed ?? true,
    label: str(own.label),
    labelColor: (isObject(own.labelStyle) && str(own.labelStyle.color)) || base.labelColor,
    arrow: arrowOf(own),
  };
}

// ---- changing a node's style

// After removing something: drop the container this edit emptied, and attr
// itself if nothing is left. Other parts of attr are never touched, even an
// empty one that was in the file to begin with.
function tidy(node, key) {
  if (!isObject(node.attr)) return;
  if (isObject(node.attr[key]) && Object.keys(node.attr[key]).length === 0) delete node.attr[key];
  if (Object.keys(node.attr).length === 0) node.attr = undefined;
}

// Set one key of attr.style; undefined or null removes it.
export function setStyle(node, key, value) {
  if (value === undefined || value === null) {
    if (isObject(node.attr) && isObject(node.attr.style)) {
      delete node.attr.style[key];
      tidy(node, 'style');
    }
    return;
  }
  if (!isObject(node.attr)) node.attr = {};
  if (!isObject(node.attr.style)) node.attr.style = {};
  node.attr.style[key] = value;
}

// Set one key of a node's line to its parent (attr.parentConnector);
// undefined or null removes it. MindMup writes arrowDirection "none" alongside
// other line settings, so that is kept as the object's resting state and the
// object is dropped once nothing else is left in it.
export function setConnector(node, key, value) {
  const has = isObject(node.attr) && isObject(node.attr.parentConnector);
  if (value === undefined || value === null) {
    if (!has) return;
    if (key === 'arrowDirection') node.attr.parentConnector.arrowDirection = 'none';
    else delete node.attr.parentConnector[key];
  } else {
    if (!isObject(node.attr)) node.attr = {};
    if (!isObject(node.attr.parentConnector)) node.attr.parentConnector = { arrowDirection: 'none' };
    node.attr.parentConnector[key] = value;
  }
  const pc = node.attr.parentConnector;
  if (Object.keys(pc).length === 0 || (Object.keys(pc).length === 1 && pc.arrowDirection === 'none')) delete node.attr.parentConnector;
  tidy(node, 'parentConnector');
}

export const setConnectorColor = (node, color) => setConnector(node, 'color', color || undefined);

export function clearConnector(node) {
  if (isObject(node.attr)) {
    delete node.attr.parentConnector;
    tidy(node, 'parentConnector');
  }
}

// Set one key of a cross link's style (link.attr.style); undefined removes it.
export function setLinkStyle(link, key, value) {
  if (value === undefined || value === null) {
    if (isObject(link.attr) && isObject(link.attr.style)) delete link.attr.style[key];
  } else {
    if (!isObject(link.attr)) link.attr = {};
    if (!isObject(link.attr.style)) link.attr.style = {};
    link.attr.style[key] = value;
  }
  if (isObject(link.attr) && isObject(link.attr.style) && Object.keys(link.attr.style).length === 0) delete link.attr.style;
  if (isObject(link.attr) && Object.keys(link.attr).length === 0) delete link.attr;
}

// Remove the look a cross link sets for itself; how it is routed is left alone.
const LINK_LOOK_KEYS = ['color', 'style', 'lineStyle', 'strokeWidth', 'width', 'label', 'labelStyle', 'arrowDirection', 'arrow', 'arrowStyle'];
export function clearLinkStyle(link) {
  for (const key of LINK_LOOK_KEYS) setLinkStyle(link, key, undefined);
}

// The file's word for where arrowheads go, and the next choice when cycling.
export const ARROW_WORDS = { none: 'none', to: 'down', from: 'up', both: 'updown' };
export const nextArrow = (arrow) => ({ none: 'to', to: 'from', from: 'both', both: 'none' })[arrow || 'none'];

// Back to the theme's look: removes the colours and text styling a node sets
// for itself. Sizes and anything this tool does not edit are left alone.
const OWN_STYLE_KEYS = ['background', 'backgroundColor', 'color', 'borderColor', 'fontSize', 'isBold', 'isItalic', 'isUnderline', 'isStrikethrough', 'textAlign'];
// Only the node's own look; the line to its parent is left alone.
export function clearNodeStyle(node) {
  for (const key of OWN_STYLE_KEYS) setStyle(node, key, undefined);
}
export function clearStyle(node) {
  clearNodeStyle(node);
  setConnectorColor(node, null);
}

export function hasOwnStyle(node) {
  const st = styleOf(node);
  return OWN_STYLE_KEYS.some((k) => st[k] !== undefined) || !!(isObject(node.attr) && isObject(node.attr.parentConnector) && node.attr.parentConnector.color);
}

// ---- lines across the whole map
//
// Thickness and shape of every line that has no setting of its own. A themed
// map keeps them where MindMup does, in the theme's connector line; a map
// without a theme keeps them under a key of this tool's own.

const themeLine = (doc, create) => {
  const theme = linksHolder(doc).theme;
  if (!isObject(theme)) return null;
  if (!isObject(theme.connector)) {
    if (!create) return null;
    theme.connector = {};
  }
  let entry = Object.values(theme.connector).find(isObject);
  if (!entry) {
    if (!create) return null;
    entry = theme.connector.quadratic = { type: 'quadratic' };
  }
  if (!isObject(entry.line)) {
    if (!create) return null;
    entry.line = {};
  }
  return entry.line;
};

export function readLines(doc) {
  const holder = linksHolder(doc);
  if (isObject(holder.theme)) {
    const line = themeLine(doc, false) || {};
    return { width: num(line.width), shape: shapeOf(line.lineStyle) };
  }
  const own = isObject(holder.mindmapLines) ? holder.mindmapLines : {};
  return { width: num(own.width), shape: LINE_SHAPES.includes(own.shape) ? own.shape : 'curve' };
}

export function setLines(doc, { width, shape }) {
  const holder = linksHolder(doc);
  if (isObject(holder.theme)) {
    const line = themeLine(doc, true);
    if (width !== undefined) line.width = width;
    if (shape !== undefined) line.lineStyle = SHAPE_WORDS[shape];
    return;
  }
  const own = isObject(holder.mindmapLines) ? holder.mindmapLines : (holder.mindmapLines = {});
  if (width !== undefined) own.width = width;
  if (shape !== undefined) own.shape = shape;
}

// ---- copying one line's style to another

// What "Copy style" takes from a line: how it looks, not its label.
export function copyLineStyle(look) {
  return { color: look.color, dashed: !!look.dashed, width: look.width, arrow: look.arrow || 'none' };
}

// Paste onto a line to a parent (the node at its far end) or onto a cross link.
export function pasteLineStyle(target, copied, isLink) {
  const set = isLink ? setLinkStyle : setConnector;
  set(target, 'color', copied.color || undefined);
  set(target, 'style', copied.dashed ? 'dashed' : isLink ? 'solid' : undefined);
  set(target, 'strokeWidth', copied.width ?? undefined);
  set(target, 'arrowDirection', copied.arrow === 'none' && !isLink ? undefined : ARROW_WORDS[copied.arrow]);
}

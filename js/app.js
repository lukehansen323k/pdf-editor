// Paperweight: an in-browser PDF editor.
// Pages are rendered with pdf.js; the edited file is written with pdf-lib.
// Markups are stored in each page's own PDF coordinate space, so they rotate
// with the page and land in exactly the same spot in the downloaded file.

import * as pdfjsLib from '../vendor/pdfjs/pdf.min.js';

const {
  PDFDocument, StandardFonts, rgb, degrees, BlendMode, LineCapStyle, LineJoinStyle,
  pushGraphicsState, popGraphicsState, setLineJoin,
} = window.PDFLib;

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.js', import.meta.url).href;
const PDFJS_OPTS = {
  cMapUrl: new URL('../vendor/pdfjs/cmaps/', import.meta.url).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href,
};

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const LH = 1.2;                 // text line height, in ems
const HL_OPACITY = 0.6;         // highlighter strength
const PRINT_DPI = 200;
const MAX_CANVAS_PX = 14e6;
const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const FONT_SIZES = [6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 42, 48, 60, 72, 96, 120];
const FONTS = {
  sans: { label: 'Sans', css: 'Arial, Helvetica, "Liberation Sans", sans-serif', base: 0.95, pdf: ['Helvetica', 'HelveticaBold'] },
  serif: { label: 'Serif', css: '"Times New Roman", Times, "Liberation Serif", serif', base: 0.94, pdf: ['TimesRoman', 'TimesRomanBold'] },
  mono: { label: 'Mono', css: '"Courier New", Courier, "Liberation Mono", monospace', base: 0.87, pdf: ['Courier', 'CourierBold'] },
};
const INK = ['#111111', '#1f4fd8', '#d7263d', '#1f8a4c', '#e07a00', '#7b3fc4'];
const MARK = ['#ffd84d', '#8be38f', '#8fd0ff', '#ffa3d1', '#ffb26b'];
const COVER = ['#ffffff', '#f4f1e8', '#111111'];
const COLOR_NAMES = {
  '#111111': 'Black', '#1f4fd8': 'Blue', '#d7263d': 'Red', '#1f8a4c': 'Green', '#e07a00': 'Orange', '#7b3fc4': 'Purple',
  '#ffd84d': 'Yellow', '#8be38f': 'Green', '#8fd0ff': 'Blue', '#ffa3d1': 'Pink', '#ffb26b': 'Orange',
  '#ffffff': 'White', '#f4f1e8': 'Off-white',
};

const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl+';

const TOOLS = {
  select: { hint: 'Click a markup to select it. Drag to move it, or pull its corner to resize. Double-click text to edit it.' },
  text: { hint: 'Click on a page to start typing. Click outside the box when you’re done.', palette: INK, text: true },
  pen: { hint: 'Draw freehand. Good for signatures, ticks and notes.', palette: INK, width: true },
  highlight: { hint: 'Drag across the text you want to highlight.', palette: MARK },
  rect: { hint: 'Drag to draw a box.', palette: INK, width: true },
  ellipse: { hint: 'Drag to draw an ellipse.', palette: INK, width: true },
  arrow: { hint: 'Drag from where the arrow starts to where it points.', palette: INK, width: true },
  whiteout: { hint: 'Drag to cover part of a page, then type over it with the Text tool. Covered content is hidden, not erased from the file.', palette: COVER },
  image: { hint: '' },
};
const ACTIVE_HINT = {
  text: 'Drag to move. Pull the corner to resize, or double-click to change the words.',
  image: 'Drag to move. Pull the corner to resize; hold Shift to stretch.',
  ink: 'Drag to move, or press Delete to remove it.',
  arrow: 'Drag to move, or press Delete to remove it.',
  default: 'Drag to move, or pull the corner to resize.',
};
const TYPE_TOOL = { text: 'text', ink: 'pen', highlight: 'highlight', rect: 'rect', ellipse: 'ellipse', arrow: 'arrow', whiteout: 'whiteout', image: 'image' };
const RESIZABLE = new Set(['text', 'rect', 'ellipse', 'highlight', 'whiteout', 'image']);

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const $ = (s, r = document) => r.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r2 = n => Math.round(n * 100) / 100;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let uidN = 0;
const nid = p => `${p}${(++uidN).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
const SVGNS = 'http://www.w3.org/2000/svg';

const app = $('#app');
const viewer = $('#viewer');
const sheetsEl = $('#sheets');
const thumbsEl = $('#thumbs');
const matEl = $('#mat');
const stripEl = $('#strip');
const fileInput = $('#fileInput');
const imageInput = $('#imageInput');

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

const S = {
  docs: new Map(),     // id -> { id, name, bytes, pdf, geo: [{ view, rotate, uu }] }
  images: new Map(),   // id -> { bytes, kind, url, w, h }
  pages: [],           // { id, docId, index, rot, annots } or { id, blank: true, w, h, rot, annots }
  current: 0,
  sel: new Set(),
  anchor: 0,
  tool: 'select',
  active: null,        // { pageId, id } of the selected markup
  editing: null,       // open text box
  zoom: 1,
  fit: 'auto',
  arrange: false,
  gridW: 168,
  showPages: window.innerWidth > 760,
  name: '',
  dirty: false,
  version: 0,
};

const props = {
  text: { color: '#111111', size: 14, font: 'sans', bold: false },
  pen: { color: '#1f4fd8', width: 2 },
  highlight: { color: '#ffd84d' },
  rect: { color: '#d7263d', width: 2 },
  ellipse: { color: '#d7263d', width: 2 },
  arrow: { color: '#d7263d', width: 2 },
  whiteout: { color: '#ffffff' },
};

const pageById = id => S.pages.find(p => p.id === id);
const idxOf = id => S.pages.findIndex(p => p.id === id);
const srcKey = p => (p.blank ? `blank${p.w}x${p.h}` : `${p.docId}:${p.index}`);
const cssScale = () => S.zoom * 4 / 3;

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* A page's "display space" is the rotated page at 1 unit = 1 point.   */
/* m maps PDF user space -> display space (same maths as pdf.js).      */
/* ------------------------------------------------------------------ */

function baseGeo(p) {
  if (p.blank) return { view: [0, 0, p.w, p.h], rotate: 0, uu: 1 };
  return S.docs.get(p.docId).geo[p.index];
}

function invert(m) {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function geom(p) {
  const { view, rotate, uu = 1 } = baseGeo(p);
  const total = (((rotate + p.rot) % 360) + 360) % 360;
  const cx = (view[0] + view[2]) / 2;
  const cy = (view[1] + view[3]) / 2;
  let A, B, C, D;
  if (total === 90) { A = 0; B = 1; C = 1; D = 0; }
  else if (total === 180) { A = -1; B = 0; C = 0; D = 1; }
  else if (total === 270) { A = 0; B = -1; C = -1; D = 0; }
  else { A = 1; B = 0; C = 0; D = -1; }
  let ox, oy, W, H;
  if (A === 0) {
    ox = Math.abs(cy - view[1]) * uu; oy = Math.abs(cx - view[0]) * uu;
    W = Math.abs(view[3] - view[1]) * uu; H = Math.abs(view[2] - view[0]) * uu;
  } else {
    ox = Math.abs(cx - view[0]) * uu; oy = Math.abs(cy - view[1]) * uu;
    W = Math.abs(view[2] - view[0]) * uu; H = Math.abs(view[3] - view[1]) * uu;
  }
  const m = [A * uu, B * uu, C * uu, D * uu, ox - A * uu * cx - C * uu * cy, oy - B * uu * cx - D * uu * cy];
  return { W, H, m, inv: invert(m), total, view };
}

const toPdf = (g, pt) => apply(g.inv, pt[0], pt[1]).map(r2);

function sheetPoint(e, el, g) {
  const r = el.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width * g.W, (e.clientY - r.top) / r.height * g.H];
}

// Axis-aligned display rect -> { x, y, w, h } in a frame rotated by `rot` degrees.
function rectFromDisplay(r, rot, g) {
  const t = rot * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [dx, dy] of [[r[0], r[1]], [r[2], r[1]], [r[0], r[3]], [r[2], r[3]]]) {
    const [X, Y] = apply(g.inv, dx, dy);
    const u = X * c + Y * s, v = -X * s + Y * c;
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  return { x: r2(u0 * c - v0 * s), y: r2(u0 * s + v0 * c), w: r2(u1 - u0), h: r2(v1 - v0) };
}

const measureCtx = document.createElement('canvas').getContext('2d');
function textWidth(a, px = 100) {
  measureCtx.font = `${a.bold ? '700 ' : ''}${px}px ${FONTS[a.font || 'sans'].css}`;
  let w = 0;
  for (const l of a.text.split('\n')) w = Math.max(w, measureCtx.measureText(l).width);
  return w / px * a.size;
}
const textHeight = a => a.text.split('\n').length * LH * a.size;

function arrowHead(a) {
  const [p, q] = a.pts;
  const ang = Math.atan2(q[1] - p[1], q[0] - p[0]);
  const L = Math.max(7, a.width * 3.5);
  return [
    [q[0] - L * Math.cos(ang - 0.45), q[1] - L * Math.sin(ang - 0.45)],
    [q[0] - L * Math.cos(ang + 0.45), q[1] - L * Math.sin(ang + 0.45)],
  ];
}

function annotPdfCorners(a) {
  if (a.type === 'ink' || a.type === 'arrow') {
    const pts = a.type === 'arrow' ? [...a.pts, ...arrowHead(a)] : a.pts;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const pad = a.width / 2;
    x0 += a.x - pad; x1 += a.x + pad; y0 += a.y - pad; y1 += a.y + pad;
    return [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
  }
  const box = a.type === 'text'
    ? [0, -textHeight(a), Math.max(textWidth(a), a.size * 0.3), 0]
    : [0, 0, a.w, a.h];
  const t = a.rot * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
  return [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]]
    .map(([u, v]) => [a.x + u * c - v * s, a.y + u * s + v * c]);
}

function annotDisplayRect(a, g) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [X, Y] of annotPdfCorners(a)) {
    const [x, y] = apply(g.m, X, Y);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
}

function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const [ax, ay] = pts[s], [bx, by] = pts[e];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    let maxD = 0, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = len < 1e-6
        ? Math.hypot(pts[i][0] - ax, pts[i][1] - ay)
        : Math.abs(dy * (pts[i][0] - ax) - dx * (pts[i][1] - ay)) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps && idx > 0) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function pathD(a, flip = false) {
  const Y = flip ? -1 : 1;
  const P = ([x, y]) => `${r2(x)} ${r2(y * Y) || 0}`;
  if (a.type === 'arrow') {
    const [p, q] = a.pts;
    const [h1, h2] = arrowHead(a);
    return `M${P(p)} L${P(q)} M${P(h1)} L${P(q)} L${P(h2)}`;
  }
  const pts = a.pts;
  if (pts.length === 1) return `M${P(pts[0])} L${P(pts[0])}`;
  if (pts.length === 2) return `M${P(pts[0])} L${P(pts[1])}`;
  let d = `M${P(pts[0])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mid = [(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2];
    d += ` Q${P(pts[i])} ${P(mid)}`;
  }
  return `${d} L${P(pts[pts.length - 1])}`;
}

/* ------------------------------------------------------------------ */
/* Markup -> SVG                                                       */
/* ------------------------------------------------------------------ */

function annotMarkup(a) {
  const hide = S.editing && S.editing.annotId === a.id ? ' style="display:none"' : '';
  const attrs = `data-aid="${a.id}" class="an an-${a.type}"${hide}`;
  const tf = `transform="translate(${r2(a.x)} ${r2(a.y)})${a.rot ? ` rotate(${a.rot})` : ''}"`;
  switch (a.type) {
    case 'text': {
      const F = FONTS[a.font || 'sans'];
      const lines = a.text.split('\n');
      const h = lines.length * LH * a.size;
      const w = Math.max(textWidth(a), a.size * 0.3);
      const spans = lines.map((l, i) => `<tspan x="0" y="${r2((F.base + LH * i) * a.size)}">${esc(l)}</tspan>`).join('');
      return `<g ${attrs} ${tf}><rect x="0" y="${r2(-h)}" width="${r2(w)}" height="${r2(h)}" fill="transparent" pointer-events="all"/>`
        + `<text transform="scale(1 -1)" font-family='${F.css}' font-size="${a.size}"${a.bold ? ' font-weight="700"' : ''} fill="${a.color}" style="white-space:pre">${spans}</text></g>`;
    }
    case 'rect':
      return `<g ${attrs} ${tf}><rect x="0" y="0" width="${r2(a.w)}" height="${r2(a.h)}" fill="none" stroke="${a.color}" stroke-width="${a.width}" pointer-events="all"/></g>`;
    case 'ellipse':
      return `<g ${attrs} ${tf}><ellipse cx="${r2(a.w / 2)}" cy="${r2(a.h / 2)}" rx="${r2(a.w / 2)}" ry="${r2(a.h / 2)}" fill="none" stroke="${a.color}" stroke-width="${a.width}" pointer-events="all"/></g>`;
    case 'highlight':
      return `<g ${attrs} ${tf}><rect x="0" y="0" width="${r2(a.w)}" height="${r2(a.h)}" fill="${a.color}" fill-opacity="${HL_OPACITY}"/></g>`;
    case 'whiteout':
      return `<g ${attrs} ${tf}><rect x="0" y="0" width="${r2(a.w)}" height="${r2(a.h)}" fill="${a.color}"/></g>`;
    case 'image': {
      const im = S.images.get(a.img);
      return `<g ${attrs} ${tf}><image href="${im ? im.url : ''}" x="0" y="0" width="${r2(a.w)}" height="${r2(a.h)}" preserveAspectRatio="none" transform="translate(0 ${r2(a.h)}) scale(1 -1)"/></g>`;
    }
    case 'ink':
    case 'arrow': {
      const d = pathD(a);
      return `<g ${attrs} transform="translate(${r2(a.x)} ${r2(a.y)})">`
        + `<path d="${d}" fill="none" stroke="${a.color}" stroke-width="${a.width}" stroke-linecap="round" stroke-linejoin="round"/>`
        + `<path d="${d}" fill="none" stroke="transparent" stroke-width="${Math.max(a.width, 10)}" stroke-linecap="round" pointer-events="stroke"/></g>`;
    }
    default:
      return '';
  }
}

function pageSvg(p, layer) {
  const g = geom(p);
  const items = p.annots.filter(a => (a.type === 'highlight') === (layer === 'hl'));
  return `<svg class="ann ann-${layer}" viewBox="0 0 ${g.W} ${g.H}" preserveAspectRatio="none" xmlns="${SVGNS}">`
    + `<g transform="matrix(${g.m.join(' ')})">${items.map(annotMarkup).join('')}</g></svg>`;
}

/* ------------------------------------------------------------------ */
/* Rendering pages                                                     */
/* ------------------------------------------------------------------ */

async function rasterize(p, scale) {
  const g = geom(p);
  let s = scale;
  if (g.W * g.H * s * s > MAX_CANVAS_PX) s = Math.sqrt(MAX_CANVAS_PX / (g.W * g.H));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(g.W * s));
  c.height = Math.max(1, Math.round(g.H * s));
  const ctx = c.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  if (p.blank) return c;
  const d = S.docs.get(p.docId);
  const pg = await d.pdf.getPage(p.index + 1);
  const vp = pg.getViewport({ scale: s, rotation: g.total });
  await pg.render({ canvasContext: ctx, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
  return c;
}

const queue = [];
let pumping = false;
function enqueue(key, prio, run) {
  if (queue.some(q => q.key === key)) return;
  queue.push({ key, prio, run });
  queue.sort((a, b) => a.prio - b.prio);
  if (!pumping) pump();
}
async function pump() {
  pumping = true;
  while (queue.length) {
    const job = queue.shift();
    try { await job.run(); } catch (err) { console.warn('Render failed', err); }
  }
  pumping = false;
}

const dpr = () => Math.min(window.devicePixelRatio || 1, 2);

function wantSheet(el) { enqueue(`s${el.dataset.pid}`, 0, () => renderSheet(el)); }
async function renderSheet(el) {
  if (!el.isConnected || !el._vis) return;
  const p = pageById(el.dataset.pid);
  if (!p) return;
  const key = () => { const q = pageById(el.dataset.pid); return q ? `${srcKey(q)}|${geom(q).total}|${(cssScale() * dpr()).toFixed(4)}` : ''; };
  const k = key();
  if (el._rkey === k) return;
  const canvas = await rasterize(p, cssScale() * dpr());
  if (!el.isConnected) return;
  if (key() !== k) { if (el._vis) wantSheet(el); return; }
  canvas.className = 'raster';
  el.querySelector('canvas.raster').replaceWith(canvas);
  el._rkey = k;
  el._rtotal = geom(p).total;
}
function releaseSheet(el) {
  const c = el.querySelector('canvas.raster');
  if (c) { c.width = 1; c.height = 1; }
  el._rkey = null;
}

function wantThumb(el) { enqueue(`t${el.dataset.pid}`, 1, () => renderThumb(el)); }
async function renderThumb(el) {
  if (!el.isConnected || !el._vis) return;
  const p = pageById(el.dataset.pid);
  if (!p) return;
  const paper = el.querySelector('.thumb-paper');
  const key = () => {
    const q = pageById(el.dataset.pid);
    return q ? `${srcKey(q)}|${geom(q).total}|${parseFloat(paper.style.width) || 0}` : '';
  };
  const k = key();
  if (el._rkey === k) return;
  const g = geom(p);
  const canvas = await rasterize(p, (parseFloat(paper.style.width) || 100) / g.W * dpr());
  if (!el.isConnected) return;
  if (key() !== k) { if (el._vis) wantThumb(el); return; }
  paper.querySelector('canvas').replaceWith(canvas);
  el._rkey = k;
}
function releaseThumb(el) {
  const c = el.querySelector('.thumb-paper canvas');
  if (c) { c.width = 1; c.height = 1; }
  el._rkey = null;
}

const sheetIO = new IntersectionObserver(entries => {
  for (const en of entries) {
    const el = en.target;
    el._vis = en.isIntersecting;
    if (en.isIntersecting) wantSheet(el); else releaseSheet(el);
  }
}, { root: viewer, rootMargin: '700px 200px' });

const thumbIO = new IntersectionObserver(entries => {
  for (const en of entries) {
    const el = en.target;
    el._vis = en.isIntersecting;
    if (en.isIntersecting) wantThumb(el); else releaseThumb(el);
  }
}, { root: thumbsEl, rootMargin: '500px 200px' });

const sheetEls = new Map();
const thumbEls = new Map();

function createSheet(p) {
  const el = document.createElement('div');
  el.className = 'sheet';
  el.dataset.pid = p.id;
  el.innerHTML = '<canvas class="raster" width="1" height="1"></canvas><div class="annwrap"></div>';
  sheetIO.observe(el);
  return el;
}

function updateSheet(el, p) {
  const g = geom(p);
  const cs = cssScale();
  el.style.width = `${g.W * cs}px`;
  el.style.height = `${g.H * cs}px`;
  const c = el.querySelector('canvas.raster');
  c.style.visibility = el._rtotal === undefined || el._rtotal === g.total ? '' : 'hidden';
  renderSheetAnnots(p, el);
  if (el._vis) wantSheet(el);
}

function createThumb(p) {
  const el = document.createElement('div');
  el.className = 'thumb';
  el.dataset.pid = p.id;
  el.innerHTML = `<div class="thumb-cell"><div class="thumb-paper"><canvas width="1" height="1"></canvas><div class="annwrap"></div></div></div>
    <div class="thumb-foot"><span class="thumb-num"></span><span class="thumb-acts">
      <button type="button" data-action="t-rotl" title="Rotate left"><svg class="ic"><use href="#i-rotl"/></svg></button>
      <button type="button" data-action="t-rotr" title="Rotate right"><svg class="ic"><use href="#i-rotr"/></svg></button>
      <button type="button" data-action="t-del" class="danger" title="Delete page"><svg class="ic"><use href="#i-trash"/></svg></button>
    </span></div>`;
  thumbIO.observe(el);
  return el;
}

function thumbWidth() {
  if (S.arrange) return S.gridW;
  const avail = thumbsEl.clientWidth ? thumbsEl.clientWidth - 30 : 116;
  return clamp(avail, 70, 116);
}

function updateThumb(el, p, i) {
  const g = geom(p);
  const tw = thumbWidth();
  const th = Math.round(tw * 1.3);
  const s = Math.min(tw / g.W, th / g.H);
  const cell = el.querySelector('.thumb-cell');
  cell.style.width = `${tw}px`;
  // In the grid every cell is the same height so rows line up; in the list, hug the page.
  cell.style.height = `${S.arrange ? th : Math.ceil(g.H * s)}px`;
  el.querySelector('.thumb-foot').style.width = `${tw + 4}px`;
  const paper = el.querySelector('.thumb-paper');
  paper.style.width = `${r2(g.W * s)}px`;
  paper.style.height = `${r2(g.H * s)}px`;
  el.querySelector('.thumb-num').textContent = i + 1;
  el.setAttribute('aria-label', `Page ${i + 1}`);
  renderThumbAnnots(p, el);
  if (el._vis) wantThumb(el);
}

function renderSheetAnnots(p, el = sheetEls.get(p.id)) {
  if (el) el.querySelector('.annwrap').innerHTML = pageSvg(p, 'hl') + pageSvg(p, 'main');
}
function renderThumbAnnots(p, el = thumbEls.get(p.id)) {
  if (el) el.querySelector('.annwrap').innerHTML = p.annots.length ? pageSvg(p, 'hl') + pageSvg(p, 'main') : '';
}
function renderAnnots(p) {
  renderSheetAnnots(p);
  renderThumbAnnots(p);
  positionSelBox();
}

// Swap one markup's SVG in place (fast path while dragging).
function refreshAnnot(p, a) {
  const el = sheetEls.get(p.id);
  if (!el) return;
  const node = el.querySelector(`[data-aid="${a.id}"]`);
  if (!node) { renderSheetAnnots(p, el); return; }
  const tmp = document.createElementNS(SVGNS, 'g');
  tmp.innerHTML = annotMarkup(a);
  node.replaceWith(tmp.firstElementChild);
}
let refreshRaf = 0;
function scheduleRefresh(p, a) {
  if (refreshRaf) return;
  refreshRaf = requestAnimationFrame(() => { refreshRaf = 0; refreshAnnot(p, a); positionSelBox(); });
}

function reconcile(container, map, create, update) {
  const ids = new Set(S.pages.map(p => p.id));
  for (const [id, el] of map) {
    if (!ids.has(id)) {
      (map === sheetEls ? sheetIO : thumbIO).unobserve(el);
      el.remove();
      map.delete(id);
    }
  }
  S.pages.forEach((p, i) => {
    let el = map.get(p.id);
    if (!el) { el = create(p); map.set(p.id, el); }
    if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
    update(el, p, i);
  });
}

function renderStructure() {
  const empty = !S.pages.length;
  app.classList.toggle('is-empty', empty);
  if (empty && S.arrange) setArrange(false);
  S.current = clamp(S.current, 0, Math.max(0, S.pages.length - 1));
  const ids = new Set(S.pages.map(p => p.id));
  for (const id of [...S.sel]) if (!ids.has(id)) S.sel.delete(id);
  if (!S.sel.size && S.pages[S.current]) S.sel.add(S.pages[S.current].id);
  if (S.active && !activeAnnot()) S.active = null;
  reconcile(sheetsEl, sheetEls, createSheet, updateSheet);
  reconcile(thumbsEl, thumbEls, createThumb, updateThumb);
  updatePageUI();
  updateStrip();
  positionSelBox();
  updateButtons();
}

/* ------------------------------------------------------------------ */
/* Zoom & navigation                                                   */
/* ------------------------------------------------------------------ */

function computeFit(mode) {
  const narrow = window.innerWidth <= 760;
  const availW = viewer.clientWidth - (narrow ? 28 : 80);
  const availH = viewer.clientHeight - 56;
  if (!S.pages.length || availW <= 0) return S.zoom;
  if (mode === 'page') {
    const g = geom(S.pages[S.current]);
    return clamp(Math.min(availW / (g.W * 4 / 3), availH / (g.H * 4 / 3)), 0.1, 5);
  }
  let maxW = 0;
  for (const p of S.pages) maxW = Math.max(maxW, geom(p).W);
  const fitW = clamp(availW / (maxW * 4 / 3), 0.1, 5);
  return mode === 'auto' ? Math.min(fitW, 1.25) : fitW;
}

let zoomTimer = 0;
function applyZoom() {
  const cs = cssScale();
  viewer.style.setProperty('--inch', `${96 * S.zoom}px`);
  for (const p of S.pages) {
    const el = sheetEls.get(p.id);
    if (!el) continue;
    const g = geom(p);
    el.style.width = `${g.W * cs}px`;
    el.style.height = `${g.H * cs}px`;
  }
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => { for (const el of sheetEls.values()) if (el._vis) wantSheet(el); }, 160);
  positionSelBox();
}

function setZoom(z, { fit = null, anchor = null } = {}) {
  commitEditor();
  z = clamp(z, 0.1, 5);
  S.fit = fit;
  if (!S.pages.length) { S.zoom = z; updateZoomUI(); return; }
  const vr = viewer.getBoundingClientRect();
  const ax = anchor ? anchor.clientX - vr.left : viewer.clientWidth / 2;
  const ay = anchor ? anchor.clientY - vr.top : 0;
  const cy = viewer.scrollTop + ay, cx = viewer.scrollLeft + ax;
  let ref = null, fx = 0.5, fy = 0;
  for (const p of S.pages) {
    const el = sheetEls.get(p.id);
    if (el.offsetTop + el.offsetHeight + 14 >= cy) {
      ref = el;
      fy = (cy - el.offsetTop) / el.offsetHeight;
      fx = (cx - el.offsetLeft) / el.offsetWidth;
      break;
    }
  }
  S.zoom = z;
  applyZoom();
  if (ref) {
    suppressScrollSync = performance.now() + 100;
    viewer.scrollTop = ref.offsetTop + fy * ref.offsetHeight - ay;
    viewer.scrollLeft = ref.offsetLeft + fx * ref.offsetWidth - ax;
  }
  updateZoomUI();
}

function refit() { if (S.fit && S.pages.length) setZoom(computeFit(S.fit), { fit: S.fit }); }
function fitWidth() { setZoom(computeFit('width'), { fit: 'width' }); }
function fitPage() { setZoom(computeFit('page'), { fit: 'page' }); goToPage(S.current); }

function zoomStep(dir) {
  if (S.arrange) {
    S.gridW = clamp(S.gridW + dir * 32, 104, 328);
    thumbsEl.style.setProperty('--gw', `${S.gridW}px`);
    renderStructure();
    return;
  }
  const z = S.zoom;
  const next = dir > 0 ? ZOOMS.find(v => v > z + 0.001) : [...ZOOMS].reverse().find(v => v < z - 0.001);
  setZoom(next ?? z);
}

function updateZoomUI() {
  $('#zoomLabel').textContent = S.arrange ? 'Grid' : `${Math.round(S.zoom * 100)}%`;
  $('#btnFitW').setAttribute('aria-pressed', String(S.fit === 'width'));
  $('#btnFitP').setAttribute('aria-pressed', String(S.fit === 'page'));
}

let suppressScrollSync = 0;
let scrollRaf = 0;
viewer.addEventListener('scroll', () => {
  if (!scrollRaf) scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; syncCurrentFromScroll(); });
}, { passive: true });

function syncCurrentFromScroll() {
  if (!S.pages.length || S.arrange || performance.now() < suppressScrollSync) return;
  const y = viewer.scrollTop + viewer.clientHeight * 0.3;
  let lo = 0, hi = S.pages.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const el = sheetEls.get(S.pages[mid].id);
    if (el.offsetTop + el.offsetHeight + 14 < y) lo = mid + 1; else hi = mid;
  }
  if (lo !== S.current) setCurrent(lo, { fromScroll: true });
}

function setCurrent(i, { fromScroll = false, keepSel = false } = {}) {
  if (!S.pages.length) return;
  S.current = clamp(i, 0, S.pages.length - 1);
  if (!keepSel && S.sel.size <= 1) {
    S.sel = new Set([S.pages[S.current].id]);
    S.anchor = S.current;
  }
  updatePageUI();
  if (fromScroll) scrollThumbIntoView();
}

function goToPage(i) {
  if (!S.pages.length) return;
  setCurrent(i);
  const el = sheetEls.get(S.pages[S.current].id);
  if (el && !S.arrange) {
    suppressScrollSync = performance.now() + 150;
    viewer.scrollTop = el.offsetTop - 16;
  }
  scrollThumbIntoView();
}

function scrollThumbIntoView() {
  const el = thumbEls.get(S.pages[S.current]?.id);
  if (!el || dragActive) return;
  const r = el.getBoundingClientRect(), cr = thumbsEl.getBoundingClientRect();
  if (r.top < cr.top) thumbsEl.scrollTop += r.top - cr.top - 10;
  else if (r.bottom > cr.bottom) thumbsEl.scrollTop += r.bottom - cr.bottom + 10;
}

function updatePageUI() {
  const n = S.pages.length;
  const multi = S.sel.size > 1;
  $('#pageNum').value = n ? S.current + 1 : 0;
  $('#pageCount').textContent = `of ${n}`;
  $('#pageLabel').textContent = !n ? '' : multi ? `${S.sel.size} pages selected` : `Page ${S.current + 1}`;
  const del = $('[data-action="delpages"]');
  del.title = multi ? `Delete ${S.sel.size} pages` : 'Delete page';
  $('[data-action="extract"]').title = multi ? `Download only these ${S.sel.size} pages` : 'Download only this page';
  $('[data-action="prev"]').disabled = !n || S.current === 0;
  $('[data-action="next"]').disabled = !n || S.current >= n - 1;
  S.pages.forEach((p, i) => {
    const el = thumbEls.get(p.id);
    if (!el) return;
    el.classList.toggle('current', i === S.current);
    el.classList.toggle('selected', multi && S.sel.has(p.id));
  });
}

/* ------------------------------------------------------------------ */
/* History                                                             */
/* ------------------------------------------------------------------ */

const hist = { past: [], future: [] };
const snap = () => JSON.stringify(S.pages);

function markDirty() {
  S.dirty = true;
  S.version++;
  app.classList.add('dirty');
  if (printCache) clearPrint();
}
function pushHistory(before) {
  hist.past.push(before);
  if (hist.past.length > 200) hist.past.shift();
  hist.future.length = 0;
  markDirty();
  updateButtons();
}
function restore(json) {
  S.pages = JSON.parse(json);
  S.active = null;
  renderStructure();
  markDirty();
  if (S.fit) refit();
}
function undo() {
  commitEditor();
  if (!hist.past.length) return;
  hist.future.push(snap());
  restore(hist.past.pop());
}
function redo() {
  commitEditor();
  if (!hist.future.length) return;
  hist.past.push(snap());
  restore(hist.future.pop());
}

/* ------------------------------------------------------------------ */
/* Selection of markups                                                */
/* ------------------------------------------------------------------ */

const selbox = document.createElement('div');
selbox.className = 'selbox';
selbox.innerHTML = '<span class="handle" title="Drag to resize"></span>';

function activeAnnot() {
  if (!S.active) return null;
  const p = pageById(S.active.pageId);
  return p ? p.annots.find(a => a.id === S.active.id) || null : null;
}

function setActive(ref) {
  S.active = ref;
  matEl.classList.toggle('lock-touch', !!ref);
  positionSelBox();
  updateStrip();
}

function positionSelBox() {
  const a = activeAnnot();
  if (!a || S.arrange) { selbox.remove(); return; }
  const p = pageById(S.active.pageId);
  const el = sheetEls.get(p.id);
  if (!el) { selbox.remove(); return; }
  const g = geom(p);
  const cs = cssScale();
  const r = annotDisplayRect(a, g);
  const pad = 4;
  if (selbox.parentNode !== el) el.append(selbox);
  selbox.style.left = `${r[0] * cs - pad}px`;
  selbox.style.top = `${r[1] * cs - pad}px`;
  selbox.style.width = `${(r[2] - r[0]) * cs + pad * 2}px`;
  selbox.style.height = `${(r[3] - r[1]) * cs + pad * 2}px`;
  selbox.firstElementChild.style.display = RESIZABLE.has(a.type) ? '' : 'none';
}

function deleteActive() {
  const a = activeAnnot();
  if (!a) return;
  const p = pageById(S.active.pageId);
  const before = snap();
  p.annots = p.annots.filter(x => x !== a);
  pushHistory(before);
  S.active = null;
  renderAnnots(p);
  setActive(null);
}

let lastNudge = 0;
function nudge(key, step) {
  const a = activeAnnot();
  if (!a) return;
  const p = pageById(S.active.pageId);
  const g = geom(p);
  const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
  const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0;
  const now = performance.now();
  if (now - lastNudge > 700) pushHistory(snap());
  lastNudge = now;
  a.x = r2(a.x + g.inv[0] * dx + g.inv[2] * dy);
  a.y = r2(a.y + g.inv[1] * dx + g.inv[3] * dy);
  markDirty();
  renderAnnots(p);
}

/* ------------------------------------------------------------------ */
/* Pointer interaction on pages                                        */
/* ------------------------------------------------------------------ */

function drag(e, captureEl, onMove, onUp, coalesced = false) {
  const id = e.pointerId;
  try { captureEl.setPointerCapture(id); } catch { /* ignore */ }
  const move = ev => {
    if (ev.pointerId !== id) return;
    const list = coalesced && ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
    if (list.length) list.forEach(onMove); else onMove(ev);
  };
  const up = ev => {
    if (ev.pointerId !== id) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    onUp?.(ev);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

// Clicking anywhere outside an open text box finishes it.
document.addEventListener('pointerdown', e => {
  if (!S.editing) return;
  if (e.target.closest('textarea.editor') || stripEl.contains(e.target)) return;
  commitEditor();
  e.__finishedText = true;
}, true);

sheetsEl.addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (e.target.closest('textarea.editor')) return;
  const el = e.target.closest('.sheet');
  if (!el) { if (S.tool === 'select') setActive(null); return; }
  const p = pageById(el.dataset.pid);
  if (!p) return;
  const g = geom(p);
  const pt = sheetPoint(e, el, g);
  const idx = S.pages.indexOf(p);
  if (idx !== S.current) setCurrent(idx);

  if (e.target.closest('.selbox .handle')) { e.preventDefault(); startResize(e, p, el); return; }
  const aEl = e.target.closest('[data-aid]');
  const a = aEl ? p.annots.find(x => x.id === aEl.dataset.aid) : null;

  switch (S.tool) {
    case 'select':
      if (a) { e.preventDefault(); setActive({ pageId: p.id, id: a.id }); startMove(e, p, el, a); }
      else setActive(null);
      break;
    case 'text':
      e.preventDefault();
      if (a && a.type === 'text') openEditor(p, a);
      else if (!e.__finishedText) openEditor(p, null, pt);
      break;
    case 'pen': e.preventDefault(); startInk(e, p, el, pt); break;
    case 'arrow': e.preventDefault(); startArrow(e, p, el, pt); break;
    default: e.preventDefault(); startBox(e, p, el, pt, S.tool);
  }
});

sheetsEl.addEventListener('dblclick', e => {
  if (S.tool !== 'select') return;
  // Pointer capture from the first click can retarget this event to the sheet,
  // so fall back to whatever is under the pointer, then to the selected markup.
  const aEl = e.target.closest('.an-text')
    || document.elementsFromPoint(e.clientX, e.clientY).map(n => n.closest?.('.sheet .an-text')).find(Boolean);
  const el = e.target.closest('.sheet') || aEl?.closest('.sheet');
  if (!el) return;
  const p = pageById(el.dataset.pid);
  let a = aEl ? p?.annots.find(x => x.id === aEl.dataset.aid) : null;
  if (!a) { const act = activeAnnot(); if (act && act.type === 'text' && S.active.pageId === p?.id) a = act; }
  if (a && a.type === 'text') openEditor(p, a);
});

function startMove(e, p, el, a) {
  const g = geom(p);
  const p0 = sheetPoint(e, el, g);
  const before = snap();
  const x0 = a.x, y0 = a.y;
  let moved = false;
  drag(e, el, ev => {
    const q = sheetPoint(ev, el, g);
    const dx = q[0] - p0[0], dy = q[1] - p0[1];
    if (!moved && Math.hypot(dx, dy) * cssScale() < 3) return;
    moved = true;
    a.x = r2(x0 + g.inv[0] * dx + g.inv[2] * dy);
    a.y = r2(y0 + g.inv[1] * dx + g.inv[3] * dy);
    scheduleRefresh(p, a);
  }, () => {
    if (!moved) return;
    pushHistory(before);
    renderAnnots(p);
  });
}

function startResize(e, p, el) {
  const a = activeAnnot();
  if (!a || !RESIZABLE.has(a.type)) return;
  const g = geom(p);
  const r0 = annotDisplayRect(a, g);
  const w0 = Math.max(1, r0[2] - r0[0]), h0 = Math.max(1, r0[3] - r0[1]);
  const size0 = a.size;
  const before = snap();
  let changed = false;
  drag(e, el, ev => {
    const q = sheetPoint(ev, el, g);
    let w = Math.max(4, q[0] - r0[0]);
    let h = Math.max(4, q[1] - r0[1]);
    changed = true;
    if (a.type === 'text') {
      const k = Math.max(w / w0, h / h0);
      a.size = clamp(Math.round(size0 * k * 2) / 2, 4, 200);
    } else {
      if (a.type === 'image' && !ev.shiftKey) { const k = Math.max(w / w0, h / h0); w = w0 * k; h = h0 * k; }
      Object.assign(a, rectFromDisplay([r0[0], r0[1], r0[0] + w, r0[1] + h], a.rot, g));
    }
    scheduleRefresh(p, a);
  }, () => {
    if (!changed) return;
    pushHistory(before);
    renderAnnots(p);
    updateStrip();
  });
}

function startBox(e, p, el, pt, type) {
  const g = geom(p);
  const before = snap();
  const pr = props[type];
  const a = { id: nid('a'), type, x: 0, y: 0, w: 0, h: 0, rot: g.total, color: pr.color };
  if (pr.width) a.width = pr.width;
  let added = false;
  drag(e, el, ev => {
    const q = sheetPoint(ev, el, g);
    const r = [Math.min(pt[0], q[0]), Math.min(pt[1], q[1]), Math.max(pt[0], q[0]), Math.max(pt[1], q[1])];
    Object.assign(a, rectFromDisplay(r, a.rot, g));
    if (!added) {
      if ((r[2] - r[0]) * cssScale() < 3 && (r[3] - r[1]) * cssScale() < 3) return;
      p.annots.push(a);
      added = true;
      renderSheetAnnots(p, el);
    } else scheduleRefresh(p, a);
  }, () => {
    if (!added) return;
    const r = annotDisplayRect(a, g);
    if (r[2] - r[0] < 2 || r[3] - r[1] < 2) {
      p.annots = p.annots.filter(x => x !== a);
      renderSheetAnnots(p, el);
      return;
    }
    pushHistory(before);
    renderAnnots(p);
  });
}

function startInk(e, p, el, pt) {
  const g = geom(p);
  const before = snap();
  const pr = props.pen;
  const a = { id: nid('a'), type: 'ink', x: 0, y: 0, pts: [toPdf(g, pt)], color: pr.color, width: pr.width };
  p.annots.push(a);
  renderSheetAnnots(p, el);
  let last = pt;
  drag(e, el, ev => {
    const q = sheetPoint(ev, el, g);
    if (Math.hypot(q[0] - last[0], q[1] - last[1]) * cssScale() < 1.2) return;
    last = q;
    a.pts.push(toPdf(g, q));
    scheduleRefresh(p, a);
  }, () => {
    a.pts = simplify(a.pts, 0.3);
    pushHistory(before);
    renderAnnots(p);
  }, true);
}

function startArrow(e, p, el, pt) {
  const g = geom(p);
  const before = snap();
  const pr = props.arrow;
  const p0 = toPdf(g, pt);
  const a = { id: nid('a'), type: 'arrow', x: 0, y: 0, pts: [p0, p0], color: pr.color, width: pr.width };
  let added = false;
  drag(e, el, ev => {
    const q = sheetPoint(ev, el, g);
    a.pts = [p0, toPdf(g, q)];
    if (!added) {
      if (Math.hypot(q[0] - pt[0], q[1] - pt[1]) * cssScale() < 4) return;
      p.annots.push(a);
      added = true;
      renderSheetAnnots(p, el);
    } else scheduleRefresh(p, a);
  }, () => {
    if (!added) return;
    pushHistory(before);
    renderAnnots(p);
  });
}

/* ------------------------------------------------------------------ */
/* Text boxes                                                          */
/* ------------------------------------------------------------------ */

function openEditor(p, a, pt) {
  commitEditor();
  const el = sheetEls.get(p.id);
  const g = geom(p);
  const pr = props.text;
  const st = a
    ? { size: a.size, color: a.color, font: a.font || 'sans', bold: !!a.bold }
    : { size: pr.size, color: pr.color, font: pr.font, bold: pr.bold };
  let left, top;
  if (a) { const r = annotDisplayRect(a, g); left = r[0]; top = r[1]; }
  else { left = pt[0]; top = pt[1] - st.size * LH / 2; }
  const ta = document.createElement('textarea');
  ta.className = 'editor';
  ta.wrap = 'off';
  ta.spellcheck = true;
  ta.setAttribute('aria-label', 'Text');
  ta.value = a ? a.text : '';
  S.active = null;
  selbox.remove();
  S.editing = { pageId: p.id, annotId: a ? a.id : null, ta, left, top, ...st };
  el.append(ta);
  styleEditor();
  if (a) renderSheetAnnots(p, el);
  ta.addEventListener('input', styleEditor);
  ta.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { ev.preventDefault(); commitEditor(); }
  });
  ta.addEventListener('blur', ev => {
    if (ev.relatedTarget && !stripEl.contains(ev.relatedTarget) && S.editing?.ta === ta) commitEditor();
  });
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(ta.value.length, ta.value.length);
  updateStrip();
}

function styleEditor() {
  const ed = S.editing;
  if (!ed) return;
  const cs = cssScale();
  const F = FONTS[ed.font];
  const px = ed.size * cs;
  const ta = ed.ta;
  ta.style.left = `${ed.left * cs}px`;
  ta.style.top = `${ed.top * cs}px`;
  ta.style.font = `${ed.bold ? '700 ' : ''}${px}px/${LH} ${F.css}`;
  ta.style.color = ed.color;
  const lines = ta.value.split('\n');
  measureCtx.font = `${ed.bold ? '700 ' : ''}${px}px ${F.css}`;
  let w = 0;
  for (const l of lines) w = Math.max(w, measureCtx.measureText(l).width);
  ta.style.width = `${Math.max(w + px * 0.6, px * 1.5)}px`;
  ta.style.height = `${lines.length * LH * px}px`;
}

function commitEditor() {
  const ed = S.editing;
  if (!ed) return;
  S.editing = null;
  const text = ed.ta.value.replace(/\t/g, '    ').replace(/\s+$/, '');
  ed.ta.remove();
  const p = pageById(ed.pageId);
  if (p) {
    const before = snap();
    if (ed.annotId) {
      const a = p.annots.find(x => x.id === ed.annotId);
      if (a && !text.trim()) {
        p.annots = p.annots.filter(x => x !== a);
        pushHistory(before);
      } else if (a && (a.text !== text || a.size !== ed.size || a.color !== ed.color || (a.font || 'sans') !== ed.font || !!a.bold !== ed.bold)) {
        Object.assign(a, { text, size: ed.size, color: ed.color, font: ed.font, bold: ed.bold });
        pushHistory(before);
      }
    } else if (text.trim()) {
      const g = geom(p);
      const [x, y] = toPdf(g, [ed.left, ed.top]);
      p.annots.push({ id: nid('a'), type: 'text', x, y, rot: g.total, text, size: ed.size, color: ed.color, font: ed.font, bold: ed.bold });
      pushHistory(before);
    }
    renderAnnots(p);
  }
  updateStrip();
}

/* ------------------------------------------------------------------ */
/* Tool strip (hints + properties)                                     */
/* ------------------------------------------------------------------ */

function stripTarget() {
  if (S.editing) return { kind: 'text', target: S.editing };
  const a = activeAnnot();
  if (a) return { kind: TYPE_TOOL[a.type], target: a, annot: a };
  return { kind: S.tool, target: props[S.tool] };
}

function swatchesHtml(palette, current) {
  const cur = String(current || '').toLowerCase();
  const custom = cur && !palette.includes(cur)
    ? `<button type="button" class="swatch" style="--c:${cur}" data-color="${cur}" aria-pressed="true" title="Custom color"></button>` : '';
  return `<div class="swatches" role="group" aria-label="Color">${palette.map(c =>
    `<button type="button" class="swatch" style="--c:${c}" data-color="${c}" aria-pressed="${c === cur}" title="${COLOR_NAMES[c] || c}"></button>`).join('')}${custom}
    <label class="custom-color" title="Pick any color"><input type="color" name="color" value="${/^#[0-9a-f]{6}$/.test(cur) ? cur : '#000000'}"></label></div>`;
}

function updateStrip() {
  const { kind, target, annot } = stripTarget();
  let hint;
  if (!S.pages.length) hint = 'Open a PDF to get started.';
  else if (S.arrange) hint = `Drag pages to reorder them. ${MOD}click or Shift-click to pick several, then use the buttons below. Double-click a page to open it.`;
  else if (S.editing) hint = 'Type your text. Click outside the box or press Esc when you’re done.';
  else if (annot) hint = ACTIVE_HINT[annot.type] || ACTIVE_HINT.default;
  else hint = TOOLS[S.tool].hint;
  const cfg = TOOLS[kind] || {};
  let html = `<span class="hint">${esc(hint)}</span><div class="ctrls">`;
  if (S.pages.length && !S.arrange && target) {
    if (cfg.text) {
      html += `<div class="seg" role="group" aria-label="Font">${Object.entries(FONTS).map(([k, f]) =>
        `<button type="button" data-font="${k}" aria-pressed="${(target.font || 'sans') === k}" style="font-family:${esc(f.css)}">${f.label}</button>`).join('')}</div>`;
      html += `<div class="seg"><button type="button" data-bold="1" aria-pressed="${!!target.bold}" title="Bold" style="font-weight:700;width:30px">B</button></div>`;
      html += `<div class="field">Size <div class="stepper"><button type="button" data-step="-1" aria-label="Smaller">−</button><input name="size" type="text" inputmode="decimal" value="${target.size}" aria-label="Font size in points"><button type="button" data-step="1" aria-label="Larger">+</button></div></div>`;
    }
    if (cfg.width) {
      html += `<label class="field">Line <input type="range" name="width" min="0.5" max="16" step="0.5" value="${target.width}"><span class="val">${target.width} pt</span></label>`;
    }
    if (cfg.palette) html += swatchesHtml(cfg.palette, target.color);
    if (annot) html += `<button type="button" class="btn outline" data-action="del-annot"><svg class="ic"><use href="#i-trash"/></svg>Delete</button>`;
  }
  html += '</div>';
  stripEl.innerHTML = html;
}

let pendingBefore = null;
function setProp(key, val, final) {
  const ed = S.editing;
  const a = !ed && activeAnnot();
  if (ed) {
    ed[key] = val;
    props.text[key] = val;
    styleEditor();
  } else if (a) {
    if (!pendingBefore) pendingBefore = snap();
    a[key] = val;
    const tool = props[TYPE_TOOL[a.type]];
    if (tool && key in tool) tool[key] = val;
    refreshAnnot(pageById(S.active.pageId), a);
    positionSelBox();
  } else if (props[S.tool]) {
    props[S.tool][key] = val;
  }
  if (final) {
    if (pendingBefore) {
      pushHistory(pendingBefore);
      pendingBefore = null;
      renderAnnots(pageById(S.active.pageId));
    }
    updateStrip();
    updateToolBars();
    if (S.editing) S.editing.ta.focus({ preventScroll: true });
  }
}

stripEl.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
stripEl.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || b.dataset.action) return;
  const { target } = stripTarget();
  if (!target) return;
  if (b.dataset.color) setProp('color', b.dataset.color, true);
  else if (b.dataset.font) setProp('font', b.dataset.font, true);
  else if (b.dataset.bold) setProp('bold', !target.bold, true);
  else if (b.dataset.step) {
    const cur = Number(target.size) || 12;
    const next = Number(b.dataset.step) > 0
      ? FONT_SIZES.find(s => s > cur + 0.01) ?? cur + 12
      : [...FONT_SIZES].reverse().find(s => s < cur - 0.01) ?? Math.max(4, cur - 1);
    setProp('size', next, true);
  }
});
stripEl.addEventListener('input', e => {
  const t = e.target;
  if (t.name === 'width') { t.nextElementSibling.textContent = `${t.value} pt`; setProp('width', Number(t.value), false); }
  else if (t.name === 'color') setProp('color', t.value, false);
});
stripEl.addEventListener('change', e => {
  const t = e.target;
  if (t.name === 'width') setProp('width', Number(t.value), true);
  else if (t.name === 'color') setProp('color', t.value, true);
  else if (t.name === 'size') {
    const v = parseFloat(t.value);
    if (Number.isFinite(v)) setProp('size', clamp(Math.round(v * 2) / 2, 4, 200), true); else updateStrip();
  }
});
stripEl.addEventListener('keydown', e => {
  if (e.target.name === 'size' && e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
});

function updateToolBars() {
  document.querySelectorAll('.tool[data-tool]').forEach(b => {
    const pr = props[b.dataset.tool];
    if (pr?.color) b.style.setProperty('--c', pr.color);
  });
}

function setTool(t) {
  commitEditor();
  if (S.arrange && t !== 'select') setArrange(false);
  S.tool = t;
  if (t !== 'select') setActive(null);
  document.querySelectorAll('.tool[data-tool]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
  matEl.dataset.tool = t;
  updateStrip();
}

/* ------------------------------------------------------------------ */
/* Thumbnails: selecting and drag-to-reorder                           */
/* ------------------------------------------------------------------ */

let dragActive = false;
let touchArmed = false;

thumbsEl.addEventListener('contextmenu', e => { if (e.target.closest('.thumb')) e.preventDefault(); });
thumbsEl.addEventListener('touchmove', e => { if (touchArmed) e.preventDefault(); }, { passive: false });

thumbsEl.addEventListener('pointerdown', e => {
  const th = e.target.closest('.thumb');
  if (!th || e.target.closest('button')) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const pid = th.dataset.pid;
  const sx = e.clientX, sy = e.clientY;
  const mods = { shift: e.shiftKey, toggle: e.ctrlKey || e.metaKey };
  const isTouch = e.pointerType === 'touch';
  let armed = !isTouch;
  let dragging = false, ghost = null, drop = null, moving = [], last = e, raf = 0;
  const holdTimer = isTouch ? setTimeout(() => { armed = true; touchArmed = true; navigator.vibrate?.(8); }, 380) : 0;
  thumbsEl.focus({ preventScroll: true });
  if (!isTouch) e.preventDefault();

  const begin = () => {
    dragging = true;
    dragActive = true;
    if (!S.sel.has(pid)) { S.sel = new Set([pid]); S.anchor = idxOf(pid); }
    moving = S.pages.filter(p => S.sel.has(p.id)).map(p => p.id);
    const paper = th.querySelector('.thumb-paper');
    const r = paper.getBoundingClientRect();
    ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.style.width = `${r.width}px`;
    ghost.style.height = `${r.height}px`;
    const src = paper.querySelector('canvas');
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    if (src.width > 1) c.getContext('2d').drawImage(src, 0, 0);
    ghost.append(c);
    if (moving.length > 1) ghost.insertAdjacentHTML('beforeend', `<span class="count">${moving.length}</span>`);
    ghost._dx = sx - r.left;
    ghost._dy = sy - r.top;
    document.body.append(ghost);
    moving.forEach(id => thumbEls.get(id)?.classList.add('lifting'));
    updatePageUI();
    raf = requestAnimationFrame(autoScroll);
  };

  const clearDrop = () => thumbsEl.querySelectorAll('.drop-before,.drop-after').forEach(x => x.classList.remove('drop-before', 'drop-after'));
  const findDrop = (x, y) => {
    clearDrop();
    let best = null, br = null, bd = Infinity;
    for (const el of thumbsEl.children) {
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const d = S.arrange ? Math.hypot(x - cx, (y - cy) * 1.6) : Math.abs(y - cy);
      if (d < bd) { bd = d; best = el; br = r; }
    }
    if (!best) { drop = null; return; }
    const before = S.arrange ? x < br.left + br.width / 2 : y < br.top + br.height / 2;
    best.classList.add(before ? 'drop-before' : 'drop-after');
    drop = { pid: best.dataset.pid, before };
  };
  const autoScroll = () => {
    if (!dragging) return;
    const cr = thumbsEl.getBoundingClientRect();
    const edge = 48;
    let v = 0;
    if (last.clientY < cr.top + edge) v = -Math.ceil((cr.top + edge - last.clientY) / 4);
    else if (last.clientY > cr.bottom - edge) v = Math.ceil((last.clientY - (cr.bottom - edge)) / 4);
    if (v) { thumbsEl.scrollTop += v; findDrop(last.clientX, last.clientY); }
    raf = requestAnimationFrame(autoScroll);
  };

  const move = ev => {
    if (ev.pointerId !== e.pointerId) return;
    last = ev;
    if (!dragging) {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      if (!armed) { finish(); return; }
      begin();
    }
    ghost.style.left = `${ev.clientX - ghost._dx}px`;
    ghost.style.top = `${ev.clientY - ghost._dy}px`;
    findDrop(ev.clientX, ev.clientY);
  };
  const up = ev => {
    if (ev.pointerId !== e.pointerId) return;
    const wasDragging = dragging;
    finish();
    if (wasDragging) { if (ev.type === 'pointerup') dropPages(moving, drop); }
    else if (ev.type === 'pointerup') thumbClick(pid, mods);
  };
  const finish = () => {
    clearTimeout(holdTimer);
    cancelAnimationFrame(raf);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    if (ghost) ghost.remove();
    clearDrop();
    moving.forEach(id => thumbEls.get(id)?.classList.remove('lifting'));
    dragging = false;
    dragActive = false;
    touchArmed = false;
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
});

thumbsEl.addEventListener('dblclick', e => {
  const th = e.target.closest('.thumb');
  if (!th || e.target.closest('button') || !S.arrange) return;
  const i = idxOf(th.dataset.pid);
  setArrange(false);
  goToPage(i);
});

function thumbClick(pid, mods) {
  const i = idxOf(pid);
  if (i < 0) return;
  if (mods.toggle) {
    if (S.sel.has(pid) && S.sel.size > 1) S.sel.delete(pid); else S.sel.add(pid);
    S.anchor = i;
    S.current = i;
    updatePageUI();
  } else if (mods.shift) {
    const [a, b] = [Math.min(S.anchor, i), Math.max(S.anchor, i)];
    S.sel = new Set(S.pages.slice(a, b + 1).map(p => p.id));
    S.current = i;
    updatePageUI();
  } else {
    S.sel = new Set([pid]);
    S.anchor = i;
    if (S.arrange) setCurrent(i, { keepSel: true }); else goToPage(i);
  }
}

function dropPages(movingIds, drop) {
  if (!drop || !movingIds.length) return;
  const ids = new Set(movingIds);
  const target = idxOf(drop.pid) + (drop.before ? 0 : 1);
  const movingPages = S.pages.filter(p => ids.has(p.id));
  const rest = [];
  let insertAt = -1;
  S.pages.forEach((p, i) => {
    if (i === target) insertAt = rest.length;
    if (!ids.has(p.id)) rest.push(p);
  });
  if (insertAt < 0) insertAt = rest.length;
  const next = [...rest.slice(0, insertAt), ...movingPages, ...rest.slice(insertAt)];
  if (next.every((p, i) => p === S.pages[i])) return;
  const before = snap();
  S.pages = next;
  pushHistory(before);
  S.current = S.pages.indexOf(movingPages[0]);
  renderStructure();
  if (!S.arrange) goToPage(S.current);
}

/* ------------------------------------------------------------------ */
/* Page operations                                                     */
/* ------------------------------------------------------------------ */

function targetIds() {
  const ids = S.pages.filter(p => S.sel.has(p.id)).map(p => p.id);
  if (ids.length) return ids;
  return S.pages[S.current] ? [S.pages[S.current].id] : [];
}

function rotatePages(ids, d) {
  if (!ids.length) return;
  commitEditor();
  const before = snap();
  const set = new Set(ids);
  for (const p of S.pages) if (set.has(p.id)) p.rot = (((p.rot + d) % 360) + 360) % 360;
  pushHistory(before);
  renderStructure();
  if (S.fit) refit();
}

function deletePages(ids) {
  if (!ids.length) return;
  commitEditor();
  const before = snap();
  const set = new Set(ids);
  const firstIdx = S.pages.findIndex(p => set.has(p.id));
  S.pages = S.pages.filter(p => !set.has(p.id));
  pushHistory(before);
  S.sel = new Set();
  S.current = clamp(firstIdx, 0, Math.max(0, S.pages.length - 1));
  renderStructure();
  if (S.fit) refit();
  toast(`Deleted ${ids.length === 1 ? 'a page' : `${ids.length} pages`}. Press ${MOD}Z to undo.`);
}

function clonePage(p) {
  const c = JSON.parse(JSON.stringify(p));
  c.id = nid('p');
  c.annots.forEach(a => { a.id = nid('a'); });
  return c;
}

function duplicatePages(ids) {
  if (!ids.length) return;
  commitEditor();
  const before = snap();
  const set = new Set(ids);
  const out = [], clones = [];
  for (const p of S.pages) {
    out.push(p);
    if (set.has(p.id)) { const c = clonePage(p); out.push(c); clones.push(c); }
  }
  S.pages = out;
  pushHistory(before);
  S.sel = new Set(clones.map(c => c.id));
  S.current = S.pages.indexOf(clones[0]);
  renderStructure();
  toast(clones.length === 1 ? 'Page duplicated.' : `${clones.length} pages duplicated.`);
}

function insertBlank() {
  const cur = S.pages[S.current];
  if (!cur) return;
  commitEditor();
  const g = geom(cur);
  const before = snap();
  const blank = { id: nid('p'), blank: true, w: r2(g.W), h: r2(g.H), rot: 0, annots: [] };
  S.pages.splice(S.current + 1, 0, blank);
  pushHistory(before);
  S.sel = new Set([blank.id]);
  renderStructure();
  goToPage(S.current + 1);
}

function setArrange(on) {
  commitEditor();
  S.arrange = on;
  app.classList.toggle('arranging', on);
  $('#btnArrange').setAttribute('aria-pressed', String(on));
  if (on) { setActive(null); if (S.tool !== 'select') setTool('select'); }
  thumbsEl.style.setProperty('--gw', `${S.gridW}px`);
  renderStructure();
  updateZoomUI();
  if (on) { thumbsEl.focus({ preventScroll: true }); scrollThumbIntoView(); }
  else requestAnimationFrame(() => { if (S.fit) refit(); goToPage(S.current); });
}

function toggleSidebar() {
  S.showPages = !S.showPages;
  app.classList.toggle('no-pages', !S.showPages);
  $('#btnSidebar').setAttribute('aria-pressed', String(S.showPages));
  requestAnimationFrame(() => { renderStructure(); if (S.fit) refit(); });
}

/* ------------------------------------------------------------------ */
/* Opening files                                                       */
/* ------------------------------------------------------------------ */

const isPdfFile = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isImageFile = f => /^image\/(png|jpeg|webp|gif|bmp)$/.test(f.type) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name);

async function loadPdf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const task = pdfjsLib.getDocument({ data: bytes.slice(), ...PDFJS_OPTS });
  let cancelled = false;
  task.onPassword = (update, reason) => {
    hideBusy();
    const again = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD;
    const pw = window.prompt(again
      ? `That password didn't open ${file.name}. Try again:`
      : `${file.name} is password protected. Enter its password:`);
    if (pw === null) { cancelled = true; task.destroy(); } else { showBusy(`Opening ${file.name}…`); update(pw); }
  };
  let pdf;
  try { pdf = await task.promise; } catch (err) { if (cancelled) throw new Error('cancelled'); throw err; }
  const geo = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const pg = await pdf.getPage(i);
    geo.push({ view: [...pg.view], rotate: pg.rotate || 0, uu: pg.userUnit || 1 });
    if (pdf.numPages > 20 && i % 10 === 0) setBusyProgress(i / pdf.numPages);
  }
  const id = nid('d');
  S.docs.set(id, { id, name: file.name, bytes, pdf, geo });
  return geo.map((_, index) => ({ id: nid('p'), docId: id, index, rot: 0, annots: [] }));
}

async function registerImage(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { bmp = await createImageBitmap(file); }
  let w = bmp.width, h = bmp.height;
  const k = Math.min(1, 3000 / Math.max(w, h));
  let bytes, kind;
  if (file.type === 'image/png' && k === 1) {
    bytes = new Uint8Array(await file.arrayBuffer());
    kind = 'png';
  } else {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    kind = file.type === 'image/jpeg' ? 'jpg' : 'png';
    const blob = await new Promise(r => c.toBlob(r, kind === 'jpg' ? 'image/jpeg' : 'image/png', 0.92));
    bytes = new Uint8Array(await blob.arrayBuffer());
    w = c.width; h = c.height;
  }
  bmp.close?.();
  const id = nid('i');
  const url = URL.createObjectURL(new Blob([bytes], { type: kind === 'png' ? 'image/png' : 'image/jpeg' }));
  S.images.set(id, { bytes, kind, url, w, h });
  return id;
}

async function imageToPage(file) {
  const img = await registerImage(file);
  const im = S.images.get(img);
  const s = 792 / Math.max(im.w, im.h);
  const w = r2(im.w * s), h = r2(im.h * s);
  return { id: nid('p'), blank: true, w, h, rot: 0, annots: [{ id: nid('a'), type: 'image', img, x: 0, y: 0, w, h, rot: 0 }] };
}

const baseName = n => n.replace(/\.[^.]+$/, '');

async function addFiles(list, replace) {
  const files = [...list].filter(f => isPdfFile(f) || isImageFile(f));
  if (!files.length) { toast('Paperweight opens PDFs and images (PNG or JPG).'); return; }
  commitEditor();
  if (replace && S.pages.length && S.dirty
    && !window.confirm('Open a new file? Changes you haven’t downloaded will be lost.')) return;
  const fresh = replace || (!S.pages.length && !hist.past.length);
  showBusy(files.length > 1 ? `Opening ${files.length} files…` : `Opening ${files[0].name}…`);
  const added = [];
  const failed = [];
  for (const f of files) {
    try {
      if (isPdfFile(f)) added.push(...await loadPdf(f));
      else added.push(await imageToPage(f));
    } catch (err) {
      if (err.message !== 'cancelled') { console.error(err); failed.push(f.name); }
    }
  }
  hideBusy();
  if (failed.length) toast(`Couldn't open ${failed.join(', ')}. The file may be damaged or isn't a PDF.`, 6000);
  if (!added.length) return;

  if (fresh) {
    const keep = new Set(added.map(p => p.docId).filter(Boolean));
    for (const [id, d] of S.docs) if (!keep.has(id)) { d.pdf.destroy(); S.docs.delete(id); }
    S.pages = added;
    hist.past = []; hist.future = [];
    S.current = 0;
    S.sel = new Set([added[0].id]);
    S.active = null;
    S.name = baseName(files[0].name);
    $('#docName').value = S.name;
    S.dirty = false;
    S.version++;
    app.classList.remove('dirty');
    S.fit = 'auto';
    if (S.arrange) setArrange(false);
    renderStructure();
    S.zoom = computeFit('auto');
    applyZoom();
    updateZoomUI();
    viewer.scrollTop = 0;
    viewer.scrollLeft = 0;
    thumbsEl.scrollTop = 0;
    clearPrint();
  } else {
    const before = snap();
    S.pages.push(...added);
    pushHistory(before);
    if (!S.name) { S.name = baseName(files[0].name); $('#docName').value = S.name; }
    renderStructure();
    if (S.fit) refit();
    goToPage(S.pages.indexOf(added[0]));
    toast(`Added ${added.length} page${added.length === 1 ? '' : 's'} at the end.`);
  }
  updateButtons();
}

function pickFiles(replace) {
  fileInput.dataset.mode = replace ? 'replace' : 'add';
  fileInput.value = '';
  fileInput.click();
}
fileInput.addEventListener('change', () => {
  if (fileInput.files.length) addFiles(fileInput.files, fileInput.dataset.mode === 'replace');
});

function pickImage() {
  if (!S.pages.length) return;
  commitEditor();
  imageInput.value = '';
  imageInput.click();
}
imageInput.addEventListener('change', async () => {
  const f = imageInput.files[0];
  if (!f) return;
  try { await insertImage(f); } catch (err) { console.error(err); toast(`Couldn't use ${f.name}. Try a PNG or JPG.`); }
});

async function insertImage(file) {
  const p = S.pages[S.current];
  if (!p) return;
  const img = await registerImage(file);
  const im = S.images.get(img);
  const g = geom(p);
  let w = Math.min(g.W * 0.45, im.w * 0.75);
  let h = w * im.h / im.w;
  if (h > g.H * 0.6) { h = g.H * 0.6; w = h * im.w / im.h; }
  const el = sheetEls.get(p.id);
  const er = el.getBoundingClientRect(), vr = viewer.getBoundingClientRect();
  const visTop = Math.max(er.top, vr.top), visBot = Math.min(er.bottom, vr.bottom);
  let cy = visBot > visTop ? ((visTop + visBot) / 2 - er.top) / er.height * g.H : g.H / 2;
  cy = clamp(cy, h / 2, g.H - h / 2);
  const cx = g.W / 2;
  const before = snap();
  const a = { id: nid('a'), type: 'image', img, rot: g.total, ...rectFromDisplay([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], g.total, g) };
  p.annots.push(a);
  pushHistory(before);
  renderAnnots(p);
  setTool('select');
  setActive({ pageId: p.id, id: a.id });
}

let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; matEl.classList.add('dragover'); });
window.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
window.addEventListener('dragleave', e => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) matEl.classList.remove('dragover');
});
window.addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  matEl.classList.remove('dragover');
  addFiles(e.dataTransfer.files, false);
});

/* ------------------------------------------------------------------ */
/* Writing the edited PDF                                              */
/* ------------------------------------------------------------------ */

function toRgb(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16) || 0;
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function safeText(font, s) {
  let out = '';
  for (const ch of s) {
    try { font.encodeText(ch); out += ch; } catch { out += '?'; }
  }
  return out;
}

// Keep the original page's graphics state from leaking into our markups.
function isolateContent(out, page) {
  try {
    page.node.normalize();
    const start = out.context.register(page.createContentStream(pushGraphicsState()));
    const end = out.context.register(page.createContentStream(popGraphicsState()));
    page.node.wrapContentStreams(start, end);
  } catch (err) { console.warn('Could not isolate page content', err); }
}

async function renderUnrotatedJpeg(p, scale) {
  const d = S.docs.get(p.docId);
  const pg = await d.pdf.getPage(p.index + 1);
  const vp = pg.getViewport({ scale, rotation: 0 });
  const c = document.createElement('canvas');
  c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const ctx = c.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  await pg.render({ canvasContext: ctx, viewport: vp, intent: 'print', annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE }).promise;
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
  c.width = c.height = 1;
  return new Uint8Array(await blob.arrayBuffer());
}

async function drawAnnots(out, page, annots, off, getFont, imgCache) {
  for (const a of annots) {
    const x = a.x + off[0], y = a.y + off[1];
    const color = toRgb(a.color);
    const t = (a.rot || 0) * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
    switch (a.type) {
      case 'text': {
        const F = FONTS[a.font || 'sans'];
        const font = await getFont(F.pdf[a.bold ? 1 : 0]);
        a.text.split('\n').forEach((line, i) => {
          const txt = safeText(font, line);
          if (!txt.trim()) return;
          const by = (F.base + LH * i) * a.size;
          page.drawText(txt, { x: x + by * s, y: y - by * c, size: a.size, font, color, rotate: degrees(a.rot) });
        });
        break;
      }
      case 'rect':
        page.drawRectangle({ x, y, width: a.w, height: a.h, rotate: degrees(a.rot), borderColor: color, borderWidth: a.width });
        break;
      case 'ellipse':
        page.drawEllipse({
          x: x + (a.w / 2) * c - (a.h / 2) * s, y: y + (a.w / 2) * s + (a.h / 2) * c,
          xScale: a.w / 2, yScale: a.h / 2, rotate: degrees(a.rot), borderColor: color, borderWidth: a.width,
        });
        break;
      case 'highlight':
        page.drawRectangle({ x, y, width: a.w, height: a.h, rotate: degrees(a.rot), color, opacity: HL_OPACITY, blendMode: BlendMode.Multiply, borderWidth: 0 });
        break;
      case 'whiteout':
        page.drawRectangle({ x, y, width: a.w, height: a.h, rotate: degrees(a.rot), color, borderWidth: 0 });
        break;
      case 'image': {
        const im = S.images.get(a.img);
        if (!im) break;
        let emb = imgCache.get(a.img);
        if (!emb) {
          emb = im.kind === 'png' ? await out.embedPng(im.bytes) : await out.embedJpg(im.bytes);
          imgCache.set(a.img, emb);
        }
        page.drawImage(emb, { x, y, width: a.w, height: a.h, rotate: degrees(a.rot) });
        break;
      }
      case 'ink':
      case 'arrow':
        page.pushOperators(pushGraphicsState(), setLineJoin(LineJoinStyle.Round));
        page.drawSvgPath(pathD(a, true), { x, y, borderColor: color, borderWidth: a.width, borderLineCap: LineCapStyle.Round });
        page.pushOperators(popGraphicsState());
        break;
      default:
    }
  }
}

async function buildPdf(pages, onProgress = () => {}) {
  const out = await PDFDocument.create();
  out.setProducer('Paperweight PDF editor');
  out.setCreator('Paperweight');
  if (S.name) out.setTitle(S.name);
  const fonts = new Map();
  const getFont = async name => {
    if (!fonts.has(name)) fonts.set(name, await out.embedFont(StandardFonts[name]));
    return fonts.get(name);
  };
  const imgCache = new Map();

  const byDoc = new Map();
  for (const p of pages) {
    if (p.blank) continue;
    if (!byDoc.has(p.docId)) byDoc.set(p.docId, []);
    byDoc.get(p.docId).push(p.index);
  }
  const sources = new Map();
  const rasterOnly = new Set();
  for (const [docId, idxs] of byDoc) {
    const d = S.docs.get(docId);
    try {
      const lib = await PDFDocument.load(d.bytes, { updateMetadata: false });
      const uniq = [...new Set(idxs)];
      const copies = await out.copyPages(lib, uniq);
      sources.set(docId, { lib, copies: new Map(uniq.map((ix, k) => [ix, copies[k]])), used: new Set() });
    } catch (err) {
      console.warn(`Saving ${d.name} as images:`, err);
      rasterOnly.add(docId);
    }
  }

  let rastered = 0;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    onProgress(i / pages.length);
    const g = geom(p);
    let page;
    let off = [0, 0];
    let fresh = false;
    if (p.blank) {
      page = out.addPage([p.w, p.h]);
      fresh = true;
    } else if (rasterOnly.has(p.docId)) {
      const { view } = baseGeo(p);
      const w = view[2] - view[0], h = view[3] - view[1];
      const img = await out.embedJpg(await renderUnrotatedJpeg(p, 200 / 72));
      page = out.addPage([w, h]);
      page.drawImage(img, { x: 0, y: 0, width: w, height: h });
      off = [-view[0], -view[1]];
      fresh = true;
      rastered++;
    } else {
      const src = sources.get(p.docId);
      if (!src.used.has(p.index)) { page = src.copies.get(p.index); src.used.add(p.index); }
      else [page] = await out.copyPages(src.lib, [p.index]);
      out.addPage(page);
    }
    page.setRotation(degrees(g.total));
    if (p.annots.length) {
      if (!fresh) isolateContent(out, page);
      await drawAnnots(out, page, p.annots, off, getFont, imgCache);
    }
  }
  onProgress(1);
  const bytes = await out.save();
  return { bytes, rastered };
}

function fileName(suffix = '') {
  const base = (S.name || 'document').trim().replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]+/g, '-') || 'document';
  return `${base}${suffix}.pdf`;
}

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

async function downloadPdf(pages = S.pages, suffix = '') {
  if (!pages.length) return;
  commitEditor();
  showBusy('Saving your PDF…', true);
  try {
    const { bytes, rastered } = await buildPdf(pages, setBusyProgress);
    const name = fileName(suffix);
    saveBlob(new Blob([bytes], { type: 'application/pdf' }), name);
    if (pages === S.pages) { S.dirty = false; app.classList.remove('dirty'); }
    toast(rastered
      ? `Downloaded ${name}. Some pages were saved as images because the original file is locked.`
      : `Downloaded ${name}.`, rastered ? 6000 : 3200);
  } catch (err) {
    console.error(err);
    toast(`Couldn't create the PDF: ${err.message}`, 6000);
  } finally {
    hideBusy();
  }
}

function extractPages() {
  const ids = new Set(targetIds());
  const pages = S.pages.filter(p => ids.has(p.id));
  const suffix = pages.length === 1 ? `-page-${S.pages.indexOf(pages[0]) + 1}` : '-selected-pages';
  downloadPdf(pages, suffix);
}

/* ------------------------------------------------------------------ */
/* Printing                                                            */
/* Pages are rendered from the finished PDF into images, laid out one  */
/* per sheet of paper with @page sizes that match each page.           */
/* ------------------------------------------------------------------ */

let printCache = null;

function clearPrint() {
  if (printCache) printCache.urls.forEach(u => URL.revokeObjectURL(u));
  printCache = null;
  $('#print-root').textContent = '';
}

async function preparePrint() {
  clearPrint();
  const version = S.version;
  const { bytes } = await buildPdf(S.pages, f => setBusyProgress(f * 0.25));
  const doc = await pdfjsLib.getDocument({ data: bytes, ...PDFJS_OPTS }).promise;
  const sizes = new Map();
  const urls = [];
  const imgs = [];
  const frag = document.createDocumentFragment();
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const pg = await doc.getPage(i);
      const vp1 = pg.getViewport({ scale: 1 });
      const scale = Math.min(PRINT_DPI / 72, Math.sqrt(MAX_CANVAS_PX / (vp1.width * vp1.height)));
      const vp = pg.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      const ctx = c.getContext('2d', { alpha: false });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      await pg.render({ canvasContext: ctx, viewport: vp, intent: 'print', annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE }).promise;
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
      c.width = c.height = 1;
      pg.cleanup();
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const w = r2(vp1.width), h = r2(vp1.height);
      const key = `${w}x${h}`;
      if (!sizes.has(key)) sizes.set(key, { name: `pw${sizes.size}`, w, h });
      const sz = sizes.get(key);
      const div = document.createElement('div');
      div.className = 'print-page';
      div.style.page = sz.name;
      div.style.width = `${w - 0.75}pt`;
      div.style.height = `${h - 0.75}pt`;
      const img = new Image();
      img.alt = '';
      img.src = url;
      div.append(img);
      frag.append(div);
      imgs.push(img);
      setBusyProgress(0.25 + 0.75 * (i / doc.numPages));
    }
  } finally {
    doc.destroy();
  }
  const all = [...sizes.values()];
  $('#print-page-rules').textContent = `@page { size: ${all[0].w}pt ${all[0].h}pt; margin: 0; }\n`
    + all.map(s => `@page ${s.name} { size: ${s.w}pt ${s.h}pt; margin: 0; }`).join('\n');
  $('#print-root').append(frag);
  await Promise.all(imgs.map(im => im.decode().catch(() => {})));
  printCache = { version, urls };
}

let printing = false;
async function printPdf() {
  if (!S.pages.length) { toast('Open a PDF first, then print it.'); return; }
  if (printing) return;
  printing = true;
  commitEditor();
  try {
    if (!printCache || printCache.version !== S.version) {
      showBusy('Getting your pages ready to print…', true);
      try { await preparePrint(); } finally { hideBusy(); }
    }
    document.body.classList.add('printing');
    await nextFrame();
    await nextFrame();
    window.print();
  } catch (err) {
    console.error(err);
    toast(`Couldn't prepare the pages for printing: ${err.message}`, 6000);
  } finally {
    printing = false;
  }
}
window.addEventListener('beforeprint', () => {
  if (printCache && printCache.version === S.version) document.body.classList.add('printing');
});
window.addEventListener('afterprint', () => document.body.classList.remove('printing'));

/* ------------------------------------------------------------------ */
/* Busy overlay & toasts                                               */
/* ------------------------------------------------------------------ */

function showBusy(text, determinate = false) {
  $('#busyText').textContent = text;
  const bar = $('#busyBar');
  bar.parentElement.classList.toggle('indeterminate', !determinate);
  bar.style.width = determinate ? '0%' : '';
  $('#busy').hidden = false;
}
function setBusyProgress(f) {
  const bar = $('#busyBar');
  bar.parentElement.classList.remove('indeterminate');
  bar.style.width = `${Math.round(clamp(f, 0, 1) * 100)}%`;
}
function hideBusy() { $('#busy').hidden = true; }

let toastTimer = 0;
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

/* ------------------------------------------------------------------ */
/* Buttons & keyboard                                                  */
/* ------------------------------------------------------------------ */

function updateButtons() {
  const has = S.pages.length > 0;
  document.querySelectorAll('.needs-doc').forEach(b => { b.disabled = !has; });
  $('#btnUndo').disabled = !has || !hist.past.length;
  $('#btnRedo').disabled = !has || !hist.future.length;
  $('#btnSidebar').setAttribute('aria-pressed', String(S.showPages));
  $('#btnSidebar').disabled = !has;
}

document.addEventListener('click', e => {
  const t = e.target.closest('button[data-tool]');
  if (t && !t.disabled) { setTool(t.dataset.tool); return; }
  const b = e.target.closest('[data-action]');
  if (!b || b.disabled) return;
  const th = b.closest('.thumb');
  switch (b.dataset.action) {
    case 'open': pickFiles(true); break;
    case 'add': pickFiles(false); break;
    case 'image': pickImage(); break;
    case 'undo': undo(); break;
    case 'redo': redo(); break;
    case 'print': printPdf(); break;
    case 'download': downloadPdf(); break;
    case 'arrange': setArrange(!S.arrange); break;
    case 'sidebar': toggleSidebar(); break;
    case 'rotl': rotatePages(targetIds(), -90); break;
    case 'rotr': rotatePages(targetIds(), 90); break;
    case 'dup': duplicatePages(targetIds()); break;
    case 'blank': insertBlank(); break;
    case 'extract': extractPages(); break;
    case 'delpages': deletePages(targetIds()); break;
    case 'prev': goToPage(S.current - 1); break;
    case 'next': goToPage(S.current + 1); break;
    case 'zoomin': zoomStep(1); break;
    case 'zoomout': zoomStep(-1); break;
    case 'zoom100': if (!S.arrange) setZoom(1); break;
    case 'fitw': fitWidth(); break;
    case 'fitp': fitPage(); break;
    case 't-rotl': rotatePages([th.dataset.pid], -90); break;
    case 't-rotr': rotatePages([th.dataset.pid], 90); break;
    case 't-del': deletePages([th.dataset.pid]); break;
    case 'del-annot': deleteActive(); break;
    default:
  }
});

$('#docName').addEventListener('input', e => { S.name = e.target.value; });
$('#docName').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });

const pageNum = $('#pageNum');
pageNum.addEventListener('focus', () => pageNum.select());
pageNum.addEventListener('change', () => {
  const n = parseInt(pageNum.value, 10);
  if (Number.isFinite(n)) goToPage(n - 1); else updatePageUI();
});
pageNum.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); pageNum.blur(); } });

viewer.addEventListener('wheel', e => {
  if (!(e.ctrlKey || e.metaKey) || !S.pages.length) return;
  e.preventDefault();
  const f = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
  setZoom(S.zoom * f, { anchor: e });
}, { passive: false });

const isTyping = el => el && (el.tagName === 'TEXTAREA' || el.isContentEditable
  || (el.tagName === 'INPUT' && !['button', 'checkbox', 'radio'].includes(el.type)));
const pagesFocused = () => $('#pages').contains(document.activeElement);

window.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (mod && !e.altKey && k === 'p') { e.preventDefault(); printPdf(); return; }
  if (mod && k === 's') { e.preventDefault(); downloadPdf(); return; }
  if (mod && k === 'o') { e.preventDefault(); pickFiles(true); return; }
  if (isTyping(e.target)) return;
  if (!S.pages.length) return;
  if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (mod && (k === '=' || k === '+')) { e.preventDefault(); zoomStep(1); return; }
  if (mod && k === '-') { e.preventDefault(); zoomStep(-1); return; }
  if (mod && k === '0') { e.preventDefault(); fitWidth(); return; }
  if (mod && k === 'a' && pagesFocused()) {
    e.preventDefault();
    S.sel = new Set(S.pages.map(p => p.id));
    updatePageUI();
    return;
  }
  if (mod || e.altKey) return;

  if (k === 'delete' || k === 'backspace') {
    if (S.active) { e.preventDefault(); deleteActive(); }
    else if (pagesFocused()) { e.preventDefault(); deletePages(targetIds()); }
    return;
  }
  if (k === 'escape') {
    if (S.active) setActive(null);
    else if (S.tool !== 'select') setTool('select');
    else if (S.arrange) setArrange(false);
    return;
  }
  if (S.active && k.startsWith('arrow')) { e.preventDefault(); nudge(k, e.shiftKey ? 10 : 1); return; }
  if (pagesFocused() || S.arrange) {
    if (k === 'arrowup' || k === 'arrowleft') { e.preventDefault(); thumbClick(S.pages[Math.max(0, S.current - 1)].id, {}); scrollThumbIntoView(); return; }
    if (k === 'arrowdown' || k === 'arrowright') { e.preventDefault(); thumbClick(S.pages[Math.min(S.pages.length - 1, S.current + 1)].id, {}); scrollThumbIntoView(); return; }
  } else {
    if (k === 'arrowdown') { e.preventDefault(); viewer.scrollBy(0, 60); return; }
    if (k === 'arrowup') { e.preventDefault(); viewer.scrollBy(0, -60); return; }
    if (k === 'pagedown' || k === ' ') { e.preventDefault(); viewer.scrollBy(0, viewer.clientHeight * 0.9); return; }
    if (k === 'pageup') { e.preventDefault(); viewer.scrollBy(0, -viewer.clientHeight * 0.9); return; }
    if (k === 'arrowright') { e.preventDefault(); goToPage(S.current + 1); return; }
    if (k === 'arrowleft') { e.preventDefault(); goToPage(S.current - 1); return; }
  }
  if (k === 'home') { e.preventDefault(); goToPage(0); return; }
  if (k === 'end') { e.preventDefault(); goToPage(S.pages.length - 1); return; }
  const toolKeys = { v: 'select', t: 'text', p: 'pen', h: 'highlight', r: 'rect', o: 'ellipse', a: 'arrow', w: 'whiteout' };
  if (toolKeys[k]) { setTool(toolKeys[k]); return; }
  if (k === 'i') { pickImage(); return; }
  if (k === '[') { rotatePages(targetIds(), -90); return; }
  if (k === ']') { rotatePages(targetIds(), 90); }
});

window.addEventListener('beforeunload', e => {
  if (S.dirty && S.pages.length) { e.preventDefault(); e.returnValue = ''; }
});

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!S.pages.length) return;
    renderStructure();
    if (S.fit) refit();
  }, 150);
});

/* ------------------------------------------------------------------ */
/* Start-up                                                            */
/* ------------------------------------------------------------------ */

if (isMac) {
  document.querySelectorAll('[title]').forEach(el => { el.title = el.title.replace(/Ctrl\+/g, '⌘'); });
  $('#print-hint').textContent = $('#print-hint').textContent.replace('Ctrl+P', '⌘P');
}
app.classList.toggle('no-pages', !S.showPages);
updateToolBars();
updateButtons();
updateStrip();
updateZoomUI();

// Handy for debugging from the console.
window.paperweight = { S, buildPdf, geom, goToPage, setTool, hist };

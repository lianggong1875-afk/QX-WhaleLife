/** 记忆星图 3D 画布渲染与交互主控脚本，负责状态机、投影、节点/归档条绘制、交互编排与窗口接口。 */
import { buildBackground } from './background.js';
import { buildMemoryGraph, rgbChannels } from './memory-graph.js';
import { showMemoryPages } from './memory-pages.js';
import { createStarmapPanel } from './panel-ui.js';
import { createSceneFx } from './scene-fx.js';
import { drawEeg, drawLabels, drawLinks, drawNodes, drawStrips, glowPass, projectNodes } from './node-render.js';

/* ===== 基础工具 ===== */
const TAU = Math.PI * 2;
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);

function mulberry32(a) {
  return function () {
    a |= 0;
    a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261207);

/* ===== 配色与发光贴图 ===== */
const C = {
  core: '#cfe6ff', core2: '#6fc8ff', memory: '#ffb85c', memory2: '#ff8f5a', diary: '#7fdcff', wiki: '#8ff0d8',
  note: '#b9a2ff', note2: '#d4c2ff', eeg: '#cfc4ff', think: '#c4aeff', white: '#ffffff',
};
const sprites = {};

function makeSprite(hex, hot) {
  const size = 128;
  const c = document.createElement('canvas');
  const h = size / 2;
  const rgb = rgbChannels(hex);
  c.width = c.height = size;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(h, h, 0, h, h, h);
  gr.addColorStop(0, hot ? 'rgba(255,255,255,1)' : 'rgba(' + rgb + ',1)');
  gr.addColorStop(0.14, 'rgba(' + rgb + ',0.85)');
  gr.addColorStop(0.38, 'rgba(' + rgb + ',0.26)');
  gr.addColorStop(1, 'rgba(' + rgb + ',0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  return c;
}
Object.keys(C).forEach((k) => { sprites[k] = makeSprite(C[k], k === 'white'); });

/* ===== 三层球壳：内核 / 中层（日记·wiki） / 外环（笔记） ===== */
const CAM = 4.4;
const shells = {
  inner:  { key: 'inner',  r: 0.46, spin: 0.0, tilt: 0.42,  v: 0.11,  color: C.memory, rgb: rgbChannels(C.memory), visible: true },
  middle: { key: 'middle', r: 0.74, spin: 1.3, tilt: -0.24, v: -0.05, color: C.diary,  rgb: rgbChannels(C.diary),  visible: true },
  outer:  { key: 'outer',  r: 1.0,  spin: 2.1, tilt: 0.14,  v: 0.024, color: C.note,   rgb: rgbChannels(C.note),   visible: true },
  /* 星野：三层之外散落的记忆，一个缓缓自转的螺旋盘；r 只是占位，每个节点有自己的半径 */
  field:  { key: 'field',  r: 1.0,  spin: 0.0, tilt: 0.26,  v: 0.03,  color: '#8fb4ff', rgb: rgbChannels('#8fb4ff'), visible: true },
};
const middleOrbit = { spin: 0.4, tilt: -0.5, color: '#ffa24d' };

/* ===== 运行时状态 ===== */
const S = {
  mode: 'idle', think: 0, thinkTarget: 0, thought: '', auto: true, spin: true, labels: false,
  level: 0, look: 0, attn: 0, attnTarget: 0, charBg: true, emph: { inner: 1, middle: 1, outer: 1, field: 1 },
};
const homeOrientation = { yaw: 0.6, pitch: 0.3, vy: 0, vp: 0 };
const view = { ...homeOrientation, zoom: 1, zt: 0, drift: 0.035 };
const ISO_DUR = 1.0;
const iso = {
  t0: -1, dur: ISO_DUR, lv: 0, from: {}, to: {}, fromR: {}, toR: {},
  cur: { inner: 1, middle: 1, outer: 1, field: 1 },
  curR: { inner: 1, middle: 1, outer: 1, field: 1 },
};
const zoomTw = { t0: -1, dur: ISO_DUR, from: 1, to: 1 };
const LVL_OF = { inner: 3, middle: 2, outer: 1, field: 0 };
const DEPTH = { inner: 0, middle: 1, outer: 2, field: 3 };
const LV_DEPTH = [3, 2, 1, 0];

const tour = { on: false, t: 0 };
let nodes = [];
let links = [];
let byId = {};
const PT_PULSE = { start: 0.08, speed: 0.46, end: 3.6 };
const pulses = [];
let selected = null;
let hover = null;
let drag = null;
const frameState = { T: 0, W: 0, H: 0, DPR: 1, cx: 0, cy0: 0, fov: 1, baseFov: 1, cY: 1, sY: 0, cP: 1, sP: 0, padL: 0, padR: 0, fieldBottom: 0 };
let beatAcc = 0;
let eegAcc = 0;
const core = { id: 'persona', layer: 'persona', color: C.core, flash: 0, sx: 0, sy: 0, z: 0, k: 1, size: 0.13, data: null, links: [], shell: shells.inner };
byId[core.id] = core;

/* ===== 分层隔离 ===== */
function isoTargets(lv) {
  const out = {};
  for (const k in shells) out[k] = (lv === 0 || LVL_OF[k] === lv) ? 1 : 0;
  return out;
}

function startIso(lv) {
  const tg = isoTargets(lv);
  const was = LV_DEPTH[iso.lv];
  const now = LV_DEPTH[lv];
  iso.lv = lv;
  for (const k in shells) {
    iso.from[k] = iso.cur[k];
    iso.fromR[k] = iso.curR[k];
    iso.to[k] = tg[k];
    if (tg[k] > 0.5) {
      if (iso.from[k] < 0.5) iso.fromR[k] = DEPTH[k] < was ? 0.55 : 2;
      iso.toR[k] = 1;
    } else if (iso.from[k] > 0.5) {
      iso.toR[k] = now < was ? 2 : 0.55;
    } else {
      iso.toR[k] = iso.fromR[k];
    }
  }
  iso.t0 = frameState.T;
}

function stepIso() {
  if (iso.t0 < 0) return;
  const p = clamp((frameState.T - iso.t0) / iso.dur, 0, 1);
  const e = p * p * (3 - 2 * p);
  for (const k in shells) {
    iso.cur[k] = lerp(iso.from[k], iso.to[k], e);
    iso.curR[k] = lerp(iso.fromR[k], iso.toR[k], e);
  }
  if (p >= 1) iso.t0 = -1;
}

const shown = (s) => !!s && s.visible && iso.cur[s.key] > 0.01;
const isCurrent = (s) => S.level === 0 || (!!s && LVL_OF[s.key] === S.level);
const radiusOf = (s) => s.r * (iso.curR[s.key] === undefined ? 1 : iso.curR[s.key]);
const isoScale = (s) => (s && iso.curR[s.key] !== undefined ? iso.curR[s.key] : 1);

function counts() {
  const c = { memory: 0, diary: 0, wiki: 0, note: 0, tool: 0, field: 0 };
  nodes.forEach((n) => {
    c[n.layer]++;
    if (n.field) c.field++;
  });
  return c;
}

/* ===== 3D 投影 ===== */
const P = { x: 0, y: 0, z: 0, k: 1 };
const R = { x: 0, y: 0, z: 0 };

function rotShell(s, ux, uy, uz) {
  const ca = Math.cos(s.spin);
  const sa = Math.sin(s.spin);
  const x1 = ux * ca + uz * sa;
  const z1 = -ux * sa + uz * ca;
  const cb = Math.cos(s.tilt);
  const sb = Math.sin(s.tilt);
  R.x = x1;
  R.y = uy * cb - z1 * sb;
  R.z = uy * sb + z1 * cb;
  return R;
}

function proj(x, y, z) {
  const x1 = x * frameState.cY + z * frameState.sY;
  const z1 = -x * frameState.sY + z * frameState.cY;
  const y2 = y * frameState.cP - z1 * frameState.sP;
  const z2 = y * frameState.sP + z1 * frameState.cP;
  const k = frameState.fov / (CAM - z2);
  P.x = frameState.cx + x1 * k;
  P.y = frameState.cy0 - y2 * k;
  P.z = z2;
  P.k = k;
  return P;
}

const FIELD_SPREAD = 1.25;
function fitFieldPoint(p) {
  const { cx, cy0, padL, padR, H, fieldBottom } = frameState;
  const dx = (p.x - cx) * FIELD_SPREAD;
  const dy = (p.y - cy0) * FIELD_SPREAD;
  const roomX = Math.max(1, dx < 0 ? cx - padL - 20 : padR - cx - 20);
  const roomY = Math.max(1, dy < 0 ? cy0 - Math.max(40, H * 0.08) : fieldBottom - cy0);
  const reach = Math.max(Math.abs(dx) / roomX, Math.abs(dy) / roomY);
  const ease = reach > 0.6 ? (0.6 + 0.4 * (reach - 0.6) / (reach - 0.2)) / reach : 1;
  p.x = cx + dx * ease;
  p.y = cy0 + dy * ease;
  return p;
}

function silR(r) {
  const clamped = r > CAM - 0.6 ? CAM - 0.6 : r;
  return clamped * frameState.fov / Math.sqrt(CAM * CAM - clamped * clamped);
}

/* ===== 递进观看 ===== */
const LEVELS = [
  { key: 'all', name: '全景', r: 1.22, fill: 1.0, color: '#9fb0e6', emph: { inner: 1, middle: 1, outer: 1, field: 1 } },
  { key: 'outer', name: '外环 · 笔记', r: 1.0, fill: 0.95, color: C.note, emph: { inner: 0.6, middle: 0.8, outer: 1.12, field: 0.85 } },
  { key: 'middle', name: '中层 · 日记 / wiki', r: 0.8, fill: 0.9, color: C.diary, emph: { inner: 0.76, middle: 1.12, outer: 0.7, field: 0.66 } },
  { key: 'inner', name: '内核 · 人设与归档条', r: 0.46, fill: 0.88, color: C.memory, emph: { inner: 1.16, middle: 0.68, outer: 0.56, field: 0.5 } },
];
const fitR = () => frameState.baseFov / 3.466;
const ratioAt = (r, zoom) => r * frameState.baseFov * zoom / Math.sqrt(CAM * CAM - r * r) / fitR();
const zoomForLevel = (lv) => LEVELS[lv].fill / ratioAt(LEVELS[lv].r, 1);

function detectLevel() {
  const lv = S.level;
  const z = view.zoom;
  const o = ratioAt(1.0, z);
  const m = ratioAt(0.74, z);
  const n = ratioAt(0.46, z);
  if (lv < 3 && n >= 0.8) return 3;
  if (lv < 2 && m >= 0.8) return 2;
  if (lv < 1 && o >= 0.88) return 1;
  if (lv === 3 && n < 0.73) return m >= 0.8 ? 2 : (o >= 0.88 ? 1 : 0);
  if (lv === 2 && m < 0.73) return o >= 0.88 ? 1 : 0;
  if (lv === 1 && o < 0.82) return 0;
  return lv;
}

function emphOf(s) {
  let i = s && s.key ? iso.cur[s.key] : 1;
  if (i === undefined) i = 1;
  if (S.level === 0 && s && s.key && S.emph[s.key] !== undefined) i *= S.emph[s.key];
  return i;
}

/* ===== 画布、背景与视频 ===== */
const cv = $('#stage');
const ctx = cv.getContext('2d');
const eegCv = $('#eeg');
const eegCtx = eegCv.getContext('2d');
const panel = $('#panel');
const eegVal = $('#eegVal');
const lvBar = $('#lvBar');
const lvName = $('#lvName');
const watchEl = $('#watch');
$('#state').style.setProperty('--c', '#8fa3c8');

let bg = null;
let nebA = null;
const BGM = { x: 0, y: 0 };
const videoBg = $('#videoBg');
const bgVideo = $('#backgroundVideo');
let videoReady = bgVideo.readyState >= 2;
const reducedVideo = window.matchMedia('(prefers-reduced-motion: reduce)');
const videoCrop = { x: 0, y: 0, w: 1, h: 1 };
const bloomCv = document.createElement('canvas');
const bloomCtx = bloomCv.getContext('2d');
const Q = { bloom: 2, nebula: true, motes: true, auto: true };

const hasVideoBg = () => S.charBg && videoReady && !bgVideo.error;

function syncLevelBar() {
  const btns = lvBar.children;
  const L = LEVELS[S.level];
  for (let i = 0; i < btns.length; i++) btns[i].classList.toggle('on', +btns[i].dataset.lv === S.level);
  lvName.textContent = L.name;
  watchEl.style.setProperty('--c', L.color);
}

function updateTourBtn() {
  const b = $('#btnTour');
  b.classList.toggle('on', tour.on);
  b.textContent = tour.on ? '递进导览 · 开' : '递进导览';
}

function stopTour() {
  if (!tour.on) return;
  tour.on = false;
  updateTourBtn();
}

function updateGlowBtn() {
  const b = $('#btnGlow');
  b.classList.toggle('on', Q.bloom > 0);
  b.textContent = Q.bloom > 0 ? '柔光 · 开' : '柔光 · 关';
}

function setGlow(on) {
  Q.auto = false;
  Q.bloom = on ? 2 : 0;
  Q.nebula = on;
  updateGlowBtn();
}

function updateCharBtn() {
  const b = $('#btnChar');
  if (!b) return;
  b.classList.toggle('on', S.charBg);
  b.setAttribute('aria-pressed', String(S.charBg));
  b.textContent = S.charBg ? '视频背景 · 开' : '视频背景 · 关';
}

function resizeVideoCrop() {
  const scale = Math.max(frameState.W / bgVideo.videoWidth, frameState.H / bgVideo.videoHeight);
  videoCrop.w = bgVideo.videoWidth * scale;
  videoCrop.h = bgVideo.videoHeight * scale;
  videoCrop.x = (frameState.W - videoCrop.w) * (frameState.W <= frameState.H ? 0.21 : 0.50);
  videoCrop.y = (frameState.H - videoCrop.h) * 0.50;
}

function overChar(x, y) {
  if (!hasVideoBg()) return false;
  const u = ((x - videoCrop.x) / videoCrop.w - 0.29) / 0.18;
  const v = ((y - videoCrop.y) / videoCrop.h - 0.42) / 0.26;
  return u * u + v * v < 1;
}

const colL = document.querySelector('.col-l');
const colR = document.querySelector('.col-r');
const dock = $('.dock');

function resize() {
  frameState.DPR = Math.min(window.devicePixelRatio || 1, 2);
  frameState.W = window.innerWidth;
  frameState.H = window.innerHeight;
  cv.width = Math.round(frameState.W * frameState.DPR);
  cv.height = Math.round(frameState.H * frameState.DPR);
  ctx.setTransform(frameState.DPR, 0, 0, frameState.DPR, 0, 0);
  const lr = colL ? colL.getBoundingClientRect() : null;
  const rr = colR ? colR.getBoundingClientRect() : null;
  const left = lr && lr.width ? lr.right + 8 : 0;
  const right = frameState.W > 860 && rr && rr.width ? rr.left - 8 : frameState.W;
  frameState.padL = left;
  frameState.padR = right;
  BGM.x = Math.round(frameState.W * 0.022);
  BGM.y = Math.round(frameState.H * 0.024);
  frameState.cx = (left + right) / 2;
  frameState.cy0 = frameState.H / 2 - 14;
  frameState.baseFov = Math.max(1, Math.min(right - left - 16, frameState.H - 104)) * 1.733;
  if (hasVideoBg()) {
    if (frameState.W > 860) {
      frameState.baseFov *= 0.75;
      frameState.cx = left + (right - left) * 0.72;
    } else {
      frameState.baseFov *= 0.86;
      frameState.cx += (right - left) * 0.09;
      if (frameState.H > frameState.W) frameState.cy0 += frameState.H * 0.15;
    }
  }
  frameState.fieldBottom = (dock ? dock.getBoundingClientRect().top : frameState.H - 80) - 22;
  colR.style.setProperty('--dock-inset', frameState.H - frameState.fieldBottom - 12 + 'px');
  if (hasVideoBg()) resizeVideoCrop();
  else {
    const result = buildBackground(frameState.W, frameState.H, frameState.DPR, BGM, document, mulberry32);
    bg = result.bg;
    nebA = result.nebA;
  }
}

function syncVideo() {
  const visible = hasVideoBg();
  if (videoBg.hidden === visible) {
    videoBg.hidden = !visible;
    resize();
  }
  if (!S.charBg || document.hidden || reducedVideo.matches || bgVideo.error) {
    bgVideo.pause();
    if (reducedVideo.matches && bgVideo.readyState >= 1 && bgVideo.currentTime !== 0) bgVideo.currentTime = 0;
  } else {
    bgVideo.muted = true;
    bgVideo.play().catch(() => {});
  }
}

function setCharBg(on) {
  S.charBg = !!on;
  if (!S.charBg && bgVideo.readyState >= 1) bgVideo.currentTime = 0;
  updateCharBtn();
  syncVideo();
}

bgVideo.addEventListener('loadeddata', () => { videoReady = true; syncVideo(); });
function videoUnavailable() {
  videoReady = false;
  $('#btnChar').hidden = true;
  syncVideo();
}
bgVideo.addEventListener('error', videoUnavailable);
if (bgVideo.error) videoUnavailable();
reducedVideo.addEventListener('change', syncVideo);
document.addEventListener('visibilitychange', syncVideo);

/* ===== 面板与特效模块装配 ===== */
const sceneFx = createSceneFx({
  ctx, shells, middleOrbit, core, pulses, PT_PULSE, sprites, C, S, Q, view, iso,
  frameState, R, rotShell, proj, silR, shown, emphOf, radiusOf, isoScale, overChar, mulberry32, clamp, CAM,
});

const panelUi = createStarmapPanel({
  $, panel, hcard: $('#hcard'), core, shells, frameState, clamp,
  getSelected: () => selected,
  getById: () => byId,
  getCounts: counts,
  isDragging: () => !!drag,
  select,
});

function setLevel(lv, keepTour) {
  if (!keepTour) stopTour();
  lv = clamp(lv | 0, 0, 3);
  zoomTw.from = view.zoom;
  zoomTw.to = zoomForLevel(lv);
  zoomTw.t0 = frameState.T;
  view.zt = 0;
  if (S.level !== lv) {
    S.level = lv;
    syncLevelBar();
    startIso(lv);
    panelUi.hideCard();
  }
}

function startTour() {
  tour.on = true;
  tour.t = 0;
  setLevel(0, true);
  updateTourBtn();
}

function focusLevel(n) {
  if (n.field) return setLevel(0);
  if (n === core || n.strip) return setLevel(3);
  if (n.shell === shells.middle) return setLevel(2);
  if (n.shell === shells.outer) return setLevel(1);
  setLevel(0);
}

function select(n) {
  selected = n;
  if (n) {
    n.flash = Math.max(n.flash, 0.9);
    focusLevel(n);
  }
  panelUi.renderPanel();
}

function build(data, restoreRef) {
  const graph = buildMemoryGraph(data, { shells, colors: C, sprites, random: rnd });
  nodes = graph.nodes;
  links = graph.links;
  byId = { [core.id]: core };
  for (const node of nodes) byId[node.id] = node;
  pulses.length = 0;
  hover = null;
  panelUi.hideCard();
  core.data = data.persona || { name: 'Agent', role: '', summary: '', traits: [] };
  core.links = [];
  S.mode = 'idle';
  S.thinkTarget = 0;
  S.thought = '';
  selected = restoreRef ? nodes.find((node) => node.data.ref === restoreRef) || null : null;
  if (!selected && location.hash.startsWith('#focus=')) {
    const focusToken = decodeURIComponent(location.hash.slice('#focus='.length)).trim();
    if (focusToken) {
      selected = nodes.find((node) =>
        node.data.ref === focusToken
        || node.data.id === focusToken
        || (node.data.title && node.data.title.includes(focusToken))
        || (node.data.text && node.data.text.includes(focusToken)),
      ) || null;
    }
  }
  if (selected && !isCurrent(selected.shell)) focusLevel(selected);
  panelUi.renderPanel();
}

/* ===== 脉冲与命中测试 ===== */
function spawnPulse() {
  pulses.push({
    r: PT_PULSE.start,
    ph: frameState.T,
    strength: S.mode === 'idle' ? 0.6 : 0.85,
    color: S.mode === 'thinking' ? C.think : C.core,
  });
}

function pulseBoost(r) {
  let boost = 0;
  for (let i = 0; i < pulses.length; i++) {
    let d = Math.abs(pulses[i].r - r);
    if (d < 0.08) {
      d = 1 - d / 0.08;
      boost += d * d * pulses[i].strength * 0.8;
    }
  }
  return boost;
}

function hitTest(mx, my) {
  let best = null;
  let bd = 1e9;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!shown(n.shell) || !n.ready) continue;
    let d;
    if (n.strip) {
      const st = n.strip;
      d = 1e9;
      for (let j = 0; j <= st.N; j++) {
        const dd = Math.hypot(st.px[j] - mx, st.py[j] - my);
        if (dd < d) d = dd;
      }
      d -= 3;
    } else d = Math.hypot(n.sx - mx, n.sy - my);
    const th = Math.max(9, n.size * n.k * 0.9);
    if (d < th) {
      const score = d + (n.z < 0 ? 6 : 0);
      if (score < bd) { bd = score; best = n; }
    }
  }
  if (shown(core.shell)) {
    const dc = Math.hypot(mx - frameState.cx, my - frameState.cy0);
    if (dc < silR(0.19) && dc < bd) best = core;
  }
  return best;
}

function resetView() {
  Object.assign(view, homeOrientation);
  setLevel(0);
}

/* ===== 节点、连线、归档条与柔光绘制 ===== */
const renderEnv = {
  ctx, bloomCv, bloomCtx, shells, core, pulses, PT_PULSE, sprites, S, Q, view, frameState, videoCrop, R,
  rotShell, proj, fitFieldPoint, silR, shown, isCurrent, emphOf, radiusOf, isoScale, pulseBoost, hasVideoBg,
  smooth, clamp, lerp, CAM,
  getNodes: () => nodes,
  getLinks: () => links,
  getSelected: () => selected,
  getHover: () => hover,
};

function drawNebula() {
  if (!Q.nebula || !nebA) return;
  const { T, W, H } = frameState;
  const ox = W * 0.15;
  const oy = H * 0.15;
  ctx.globalAlpha = 0.7 + 0.3 * Math.sin(T * 0.21);
  ctx.drawImage(nebA, -ox + Math.sin(T * 0.05) * W * 0.06, -oy + Math.cos(T * 0.04) * H * 0.05, W * 1.3, H * 1.3);
}

function render() {
  frameState.cY = Math.cos(view.yaw);
  frameState.sY = Math.sin(view.yaw);
  frameState.cP = Math.cos(view.pitch);
  frameState.sP = Math.sin(view.pitch);
  frameState.fov = frameState.baseFov * view.zoom;
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  const withVideo = hasVideoBg();
  if (withVideo) ctx.clearRect(0, 0, frameState.W, frameState.H);
  else ctx.drawImage(bg, -BGM.x, -BGM.y, frameState.W + 2 * BGM.x, frameState.H + 2 * BGM.y);
  ctx.globalCompositeOperation = 'lighter';
  if (!withVideo) drawNebula();
  sceneFx.drawStars(withVideo);
  sceneFx.drawGalaxy();
  sceneFx.drawConstellations();
  sceneFx.drawShells();
  sceneFx.drawOuterNebula();
  projectNodes(renderEnv);
  sceneFx.drawMotes();
  drawLinks(renderEnv);
  drawStrips(renderEnv);
  drawNodes(renderEnv);
  if (shown(core.shell)) sceneFx.drawCore();
  sceneFx.drawEffects();
  glowPass(renderEnv);
  drawLabels(renderEnv);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
}

/* ===== 交互与数据刷新 ===== */
cv.addEventListener('pointerdown', (e) => {
  drag = { x: e.clientX, y: e.clientY, vx: 0, vy: 0, dist: 0, moved: false };
  view.vy = 0;
  view.vp = 0;
  view.zt = 0;
  stopTour();
  zoomTw.t0 = -1;
  if (cv.setPointerCapture) cv.setPointerCapture(e.pointerId);
  cv.classList.add('dragging');
  panelUi.hideCard();
});

cv.addEventListener('pointermove', (e) => {
  if (drag) {
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    drag.dist += Math.abs(dx) + Math.abs(dy);
    if (drag.dist > 4) drag.moved = true;
    view.yaw += dx * 0.006;
    view.pitch = clamp(view.pitch + dy * 0.006, -1.45, 1.45);
    drag.vx = lerp(drag.vx, dx, 0.5);
    drag.vy = lerp(drag.vy, dy, 0.5);
    return;
  }
  hover = hitTest(e.clientX, e.clientY);
  sceneFx.setSectorHover(sceneFx.sectorAt(e.clientX, e.clientY));
  cv.style.cursor = hover ? 'pointer' : 'grab';
  panelUi.hoverAt(hover, e.clientX, e.clientY);
});

function endDrag(e) {
  if (!drag) return;
  if (!drag.moved) {
    const n = hitTest(e.clientX, e.clientY);
    select(n === selected ? null : n);
  } else {
    view.vy = clamp(drag.vx * 0.36, -4, 4);
    view.vp = clamp(drag.vy * 0.36, -4, 4);
  }
  drag = null;
  cv.classList.remove('dragging');
}
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', () => { drag = null; cv.classList.remove('dragging'); });
cv.addEventListener('pointerleave', () => {
  if (!drag) {
    hover = null;
    sceneFx.setSectorHover(-1);
    panelUi.hideCard();
  }
});
cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  view.zt = 0;
  stopTour();
  zoomTw.t0 = -1;
  view.zoom = clamp(view.zoom * Math.exp(-e.deltaY * 0.0012), 0.6, 4.4);
}, { passive: false });
window.addEventListener('keydown', (e) => {
  if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.key >= '0' && e.key <= '3') setLevel(+e.key);
  else if (e.key === 'Escape') select(null);
});
cv.addEventListener('dblclick', resetView);

$('#tgLabels').addEventListener('change', (e) => { S.labels = e.target.checked; });
$('#tgSpin').addEventListener('change', (e) => { S.spin = e.target.checked; });
const glBtn = $('#btnLegend');
const glCard = $('#gl');
if (glBtn && glCard) {
  glBtn.addEventListener('click', () => {
    const on = glCard.classList.toggle('show');
    glBtn.classList.toggle('on', on);
  });
}

const EMPTY_WORLD = { persona: { name: '当前世界', role: '世界人设', summary: '', traits: [] } };
let fetchingMemory = false;
let mapRequest = 0;
let loadedWorld = null;

async function refreshMemory() {
  const request = ++mapRequest;
  const which = $('#worldSelect').value;
  const ref = loadedWorld === which && selected && selected.data.ref;
  const reader = $('#nodeSource');
  const panelTop = panel.scrollTop;
  const readerTop = reader && !reader.hidden ? reader.scrollTop : undefined;
  fetchingMemory = true;
  loadedWorld = null;
  build(EMPTY_WORLD);
  const button = $('#btnRefresh');
  const status = $('#stateText');
  button.disabled = true;
  status.title = '';
  status.textContent = '正在读取记忆…';
  let failure = '读取记忆失败，请刷新';
  try {
    const response = await fetch('./data.json?world=' + encodeURIComponent(which), { cache: 'no-store' });
    if (request !== mapRequest) return;
    if (!response.ok) {
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        $('#worldSelect').replaceChildren(new Option('本机私聊与笔记', 'local'));
      }
      if (response.status === 409) failure = '记忆范围或内容刚发生变化，请刷新。';
      if (response.status === 401 || response.status === 403) failure = '请选择千星的本机私聊';
      throw new Error(failure);
    }
    const data = await response.json();
    if (request !== mapRequest) return;
    if (data.world !== which) throw new Error(failure);
    const chooser = $('#worldSelect');
    chooser.replaceChildren(...data.worlds.map((world) => new Option(world.name, world.id, false, world.id === data.world)));
    loadedWorld = which;
    build(data, ref);
    if (selected) {
      panel.scrollTop = panelTop;
      if (readerTop !== undefined) void panelUi.readSource(readerTop, panelTop);
    }
    showMemoryPages(status, data, {
      isCurrent: () => request === mapRequest,
      commit: (next) => build(next, selected?.data.ref),
    });
  } catch {
    if (request !== mapRequest) return;
    build(EMPTY_WORLD);
    status.textContent = status.title = failure;
  } finally {
    if (request === mapRequest) {
      fetchingMemory = false;
      button.disabled = false;
      if (!nodes.length) {
        const link = document.createElement('a');
        link.href = '../life.html#memory';
        link.textContent = '返回记忆';
        status.append(' ', link);
      }
    }
  }
}

$('#dock').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.lv !== undefined) return setLevel(+b.dataset.lv);
  const k = b.dataset.k;
  if (k === 'char') setCharBg(!S.charBg);
  else if (k === 'glow') setGlow(!(Q.bloom > 0));
  else if (k === 'tour') { if (tour.on) stopTour(); else startTour(); }
  else if (k === 'reset') resetView();
  else if (k === 'refresh') void refreshMemory();
});

/* ===== 每帧更新与启动 ===== */
function update(dt) {
  frameState.T += dt;
  if (!drag && S.spin) view.yaw += view.drift * dt;
  view.yaw += view.vy * dt;
  view.pitch = clamp(view.pitch + view.vp * dt, -1.45, 1.45);
  const damp = Math.exp(-dt * 3.2);
  view.vy *= damp;
  view.vp *= damp;
  if (zoomTw.t0 >= 0) {
    const p = clamp((frameState.T - zoomTw.t0) / zoomTw.dur, 0, 1);
    const e = p * p * (3 - 2 * p);
    view.zoom = lerp(zoomTw.from, zoomTw.to, e);
    if (p >= 1) zoomTw.t0 = -1;
  } else {
    const lv = detectLevel();
    if (lv !== S.level) {
      S.level = lv;
      syncLevelBar();
      startIso(lv);
    }
  }
  stepIso();
  if (tour.on) {
    tour.t += dt;
    if (tour.t > 4.6) {
      tour.t = 0;
      setLevel((S.level + 1) % 4, true);
    }
  }
  for (const key in shells) S.emph[key] += (LEVELS[S.level].emph[key] - S.emph[key]) * (1 - Math.exp(-dt * 2.6));
  S.attn += (S.attnTarget - S.attn) * (1 - Math.exp(-dt * (S.attnTarget > S.attn ? 5.5 : 1.5)));
  const rv = dt / 4.6;
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].reveal > 0) {
      nodes[i].reveal = Math.max(0, nodes[i].reveal - rv);
    }
  }
  const act = 1 + S.think * 0.9 + (S.mode === 'recall' ? 0.5 : 0);
  if (S.spin) {
    for (const key in shells) shells[key].spin += shells[key].v * dt * act;
    middleOrbit.spin += 0.07 * dt * act;
  }
  S.think += (S.thinkTarget - S.think) * (1 - Math.exp(-dt * 3.5));
  const fd = Math.exp(-dt * 1.7);
  const fl = Math.exp(-dt * 1.9);
  for (let i = 0; i < nodes.length; i++) nodes[i].flash *= fd;
  for (let i = 0; i < links.length; i++) links[i].flash *= fl;
  core.flash *= fl;
  beatAcc += dt;
  if (beatAcc > (S.mode === 'idle' ? 3.4 : 1.9)) {
    beatAcc = 0;
    spawnPulse();
  }
  for (let i = pulses.length - 1; i >= 0; i--) {
    const pulse = pulses[i];
    pulse.r += PT_PULSE.speed * dt * (1 + S.think * 0.3);
    if (pulse.r > PT_PULSE.end) pulses.splice(i, 1);
  }
  eegAcc += dt;
  if (eegAcc > 0.25) {
    eegAcc = 0;
    const band = S.think > 0.5 ? 'β ' : S.think > 0.2 ? 'α ' : 'θ ';
    eegVal.textContent = band + (6 + S.think * 9 + Math.sin(frameState.T) * 0.6).toFixed(1) + ' Hz · ' + (0.1 + S.think * 0.8).toFixed(2);
  }
}

let last = performance.now();
let slowAcc = 0;
let slowN = 0;

function frame(now) {
  const raw = Math.max(0, (now - last) / 1000);
  const dt = Math.min(0.05, raw);
  last = now;
  if (Q.auto && Q.bloom > 0) {
    slowAcc += raw;
    slowN++;
    if (slowN >= 60) {
      if (slowAcc / slowN > 0.055) {
        if (Q.bloom === 2) { Q.bloom = 1; Q.nebula = false; }
        else Q.bloom = 0;
        updateGlowBtn();
      }
      slowAcc = 0;
      slowN = 0;
    }
  }
  update(dt);
  render();
  drawEeg(eegCtx, C, S, frameState);
  requestAnimationFrame(frame);
}

resize();
void refreshMemory();
$('#worldSelect').addEventListener('change', () => { void refreshMemory(); });
window.addEventListener('focus', () => { if (!fetchingMemory) void refreshMemory(); });

let clipUrl;
$('#videoPicker').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (!['video/webm', 'video/mp4'].includes(file.type) || file.size > 128 * 1024 * 1024) {
    $('#stateText').textContent = '请选择不超过 128 MiB 的 WebM 或 MP4。';
    return;
  }
  if (clipUrl) URL.revokeObjectURL(clipUrl);
  $('#btnChar').hidden = false;
  clipUrl = URL.createObjectURL(file);
  bgVideo.src = clipUrl;
  setCharBg(true);
  bgVideo.load();
});
window.addEventListener('pagehide', () => {
  bgVideo.pause();
  if (clipUrl) URL.revokeObjectURL(clipUrl);
}, { once: true });
window.addEventListener('resize', resize);
requestAnimationFrame(frame);

if (/[?&]bg=0/.test(location.search)) setCharBg(false);
else syncVideo();
if (/[?&]q=low/.test(location.search)) setGlow(false);
else if (/[?&]q=high/.test(location.search)) {
  Q.auto = false;
  Q.bloom = 2;
  Q.nebula = true;
}

window.StarMap = {
  version: '0.2-world',
  getState: () => ({ mode: S.mode, think: S.think, level: S.level, levelName: LEVELS[S.level].name, zoom: view.zoom, counts: counts(), calls: [] }),
  select: (id) => { select(id ? byId[id] || null : null); },
  resetView,
  setLevel: (lv) => { setLevel(lv); },
  tour: (on) => { if (on) startTour(); else stopTour(); },
  setGlow: (on) => { setGlow(!!on); },
  setCharBg: (on) => { setCharBg(!!on); },
  debug: () => ({ nodes, links, shells, view, S, tour, levels: LEVELS, Q, bg: { video: bgVideo, ready: videoReady, enabled: S.charBg }, sectors: sceneFx.sectors, iso }),
};

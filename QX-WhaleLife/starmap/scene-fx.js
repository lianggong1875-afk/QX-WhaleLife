/** 记忆星图星空、星座、外环星云、星尘、中子星核心与脉冲特效模块。 */
import { createShellFx } from './shell-fx.js';

const TAU = Math.PI * 2;
const NEBCOL = ['185,162,255', '255,140,214', '110,214,255'];

function buildStarfield(mulberry32) {
  const r = mulberry32(7);
  const stars = [];
  const bokeh = [];
  const motes = [];
  for (let i = 0; i < 900; i++) {
    const y = r() * 2 - 1;
    const a = r() * TAU;
    const rad = Math.sqrt(1 - y * y);
    const far = 2.8 + r() * 1.0;
    stars.push({
      x: rad * Math.cos(a) * far, y: y * far, z: rad * Math.sin(a) * far,
      s: i < 380 ? 0.5 + r() * 1.3 : 0.35 + r() * 0.7,
      a: i < 380 ? 0.25 + r() * 0.6 : 0.1 + r() * 0.32,
      p: r() * TAU, tw: 0.5 + r() * 1.5,
    });
  }
  for (let i = 0; i < 26; i++) {
    const y = r() * 2 - 1;
    const a = r() * TAU;
    const rad = Math.sqrt(1 - y * y);
    bokeh.push({
      x: rad * Math.cos(a) * 3.0, y: y * 3.0, z: rad * Math.sin(a) * 3.0,
      r: 12 + r() * 30, a: 0.03 + r() * 0.055, p: r() * TAU, tw: 0.2 + r() * 0.5,
      c: r() < 0.5 ? 'eeg' : r() < 0.8 ? 'think' : 'memory',
    });
  }
  function pickMoteColor() {
    if (r() < 0.45) return 'eeg';
    if (r() < 0.75) return 'memory';
    if (r() < 0.9) return 'note';
    return 'wiki';
  }
  for (let i = 0; i < 150; i++) {
    motes.push({
      rad: 0.22 + r() * 1.02, lat: (r() * 2 - 1) * 1.25, lon: r() * TAU,
      v: (r() < 0.5 ? 1 : -1) * (0.02 + r() * 0.07), size: 0.006 + r() * 0.011,
      tw: 0.5 + r() * 1.5, ph: r() * TAU, a: 0.22 + r() * 0.4, c: pickMoteColor(),
    });
  }
  for (let i = 0; i < 520; i++) {
    const far = 1.25 + Math.pow(r(), 0.85) * 2.4;
    motes.push({
      rad: far, lat: (r() * 2 - 1) * (r() < 0.34 ? 1.4 : 0.55), lon: r() * TAU,
      v: (r() < 0.5 ? 1 : -1) * (0.008 + r() * 0.03), size: 0.005 + r() * 0.011,
      tw: 0.4 + r() * 1.4, ph: r() * TAU, a: 0.22 + r() * 0.4,
      c: r() < 0.5 ? 'eeg' : r() < 0.8 ? 'note' : 'wiki',
    });
  }
  return { stars, bokeh, motes };
}

function buildNoise(mulberry32) {
  const table = new Float32Array(256);
  const r = mulberry32(7);
  for (let i = 0; i < 256; i++) table[i] = r() * 2 - 1;
  return function vnoise(x) {
    const i = Math.floor(x);
    let f = x - i;
    const a = table[i & 255];
    const b = table[(i + 1) & 255];
    f = f * f * (3 - 2 * f);
    return a + (b - a) * f;
  };
}

function buildThinkArcs(mulberry32) {
  const arcs = [];
  const r = mulberry32(99);
  for (let i = 0; i < 20; i++) {
    arcs.push({ r: 0.25 + r() * 0.36, a0: r() * TAU, span: 0.5 + r() * 1.3, ph: r() * 100, sp: 0.5 + r() * 1.1 });
  }
  return arcs;
}

function buildSectors(mulberry32) {
  const SECTORS = 24;
  const r = mulberry32(4242);
  const order = [0, 2, 4, 1, 3];
  const ctpl = [
    { pts: [[-0.92, 0.52], [-0.46, -0.18], [0, -0.5], [0.46, 0.1], [0.92, -0.42]], ed: [[0, 1], [1, 2], [2, 3], [3, 4]] },
    { pts: [[-0.82, 0.58], [0.82, 0.58], [0, -0.82], [0, 0.26]], ed: [[0, 1], [1, 2], [2, 0], [3, 0], [3, 1]] },
    { pts: [[-0.9, 0.22], [-0.62, -0.42], [-0.16, -0.7], [0.36, -0.64], [0.8, -0.28], [0.9, 0.26], [0, -0.08]], ed: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [1, 6], [6, 3]] },
    { pts: [[0, -0.86], [0, 0.86], [-0.86, 0], [0.86, 0], [0, 0]], ed: [[0, 4], [4, 1], [2, 4], [4, 3]] },
    { pts: [[0, -0.9], [0.74, 0], [0, 0.9], [-0.74, 0], [0, 0]], ed: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [4, 2]] },
  ];
  const sectors = [];
  for (let i = 0; i < SECTORS; i++) {
    const tpl = ctpl[order[i % 5]];
    const n = 5 + (i * 3 + Math.floor(i / 5)) % 5;
    const c = {
      i, tpl: order[i % 5], th: i * TAU / SECTORS + 0.13,
      rho: 1.72 + 0.78 * ((i * 3 + Math.floor(i / 5) * 2) % 5) / 4,
      R: 0.19 + 0.05 * ((i + Math.floor(i / 5) * 3) % 4),
      ph: r() * TAU, dir: r() < 0.5 ? -1 : 1, al: 1, ed: tpl.ed, stars: [],
    };
    const pts = tpl.pts;
    for (let j = 0; j < pts.length; j++) c.stars.push({ x: pts[j][0], y: pts[j][1], d: (r() * 2 - 1) * 0.15, sx: 0, sy: 0, z: 0, k: 1 });
    while (c.stars.length < n) {
      const k = (c.stars.length * 7 + i) % pts.length;
      c.stars.push({ x: pts[k][0] + (r() * 2 - 1) * 0.34, y: pts[k][1] + (r() * 2 - 1) * 0.34, d: (r() * 2 - 1) * 0.15, sx: 0, sy: 0, z: 0, k: 1 });
    }
    sectors.push(c);
  }
  return sectors;
}

function makePuff(rgb, seed, mulberry32) {
  const size = 192;
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  const r = mulberry32(seed);
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 20; i++) {
    const x = size / 2 + (r() - 0.5) * size * 0.46;
    const y = size / 2 + (r() - 0.5) * size * 0.46;
    const rad = size * (0.1 + r() * 0.24);
    const a = 0.04 + r() * 0.07;
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, 'rgba(' + rgb + ',' + a.toFixed(3) + ')');
    gr.addColorStop(1, 'rgba(' + rgb + ',0)');
    g.fillStyle = gr;
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  return c;
}

function buildOuterNebulaAssets(mulberry32) {
  const nebPuff = [];
  const neb = [];
  const nebFil = [];
  const r = mulberry32(4711);
  for (let i = 0; i < 3; i++) nebPuff.push(makePuff(NEBCOL[i], 31 + i * 17, mulberry32));
  for (let i = 0; i < 22; i++) {
    const y = (r() * 2 - 1) * (i % 5 === 0 ? 0.95 : 0.6);
    const a = r() * TAU;
    const rad = Math.sqrt(1 - y * y);
    neb.push({
      ux: rad * Math.cos(a), uy: y, uz: rad * Math.sin(a),
      s: 0.2 + r() * 0.26, a: 0.55 + r() * 0.45, c: (r() * 3) | 0, tw: 0.12 + r() * 0.25, ph: r() * TAU,
    });
  }
  for (let i = 0; i < 9; i++) {
    nebFil.push({ lat: (r() * 2 - 1) * 0.75, a0: r() * TAU, span: 0.7 + r() * 1.4, ph: r() * 60, sp: 0.25 + r() * 0.5, w: 7 + r() * 12, c: (r() * 3) | 0 });
  }
  return { nebPuff, neb, nebFil };
}

function drawConstellationsLayer(env, state) {
  const { ctx, shells, sprites, view, frameState, R, rotShell, proj, shown, emphOf, isoScale, clamp } = env;
  const { sectors, sectorHover } = state;
  const s = shells.field;
  if (!shown(s)) return;
  const al = emphOf(s);
  const zm = Math.sqrt(view.zoom);
  const sc = Math.min(isoScale(s), 1.3);
  const T = frameState.T;
  for (let i = 0; i < sectors.length; i++) {
    const c = sectors[i];
    c.al += ((sectorHover === i ? 1.3 : sectorHover >= 0 ? 0.7 : 1) - c.al) * 0.18;
    const th = c.th;
    const rho = c.rho * sc;
    const Rc = c.R * sc;
    const phi = c.ph + T * 0.05 * c.dir;
    let zmin = 1e9, zmax = -1e9;
    for (let j = 0; j < c.stars.length; j++) {
      const st = c.stars[j];
      const lx = st.x * Math.cos(phi) - st.y * Math.sin(phi);
      const lz = st.x * Math.sin(phi) + st.y * Math.cos(phi);
      const wx = (rho + Rc * lx) * Math.cos(th) - Rc * lz * Math.sin(th);
      const wz = (rho + Rc * lx) * Math.sin(th) + Rc * lz * Math.cos(th);
      const wy = Rc * st.d;
      const len = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
      rotShell(s, wx / len, wy / len, wz / len);
      const p = proj(R.x * len, R.y * len, R.z * len);
      st.sx = p.x; st.sy = p.y; st.z = p.z; st.k = p.k;
      if (st.z < zmin) zmin = st.z;
      if (st.z > zmax) zmax = st.z;
    }
    const dz = Math.max(1e-3, zmax - zmin);
    ctx.strokeStyle = '#cfd9ff';
    for (let j = 0; j < c.ed.length; j++) {
      const A = c.stars[c.ed[j][0]];
      const B = c.stars[c.ed[j][1]];
      const d01 = clamp(((A.z + B.z) / 2 - zmin) / dz, 0, 1);
      ctx.globalAlpha = clamp((0.22 + 0.5 * d01) * al * c.al, 0, 1);
      ctx.lineWidth = (0.5 + 1.2 * d01) * zm;
      ctx.beginPath(); ctx.moveTo(A.sx, A.sy); ctx.lineTo(B.sx, B.sy); ctx.stroke();
    }
    for (let j = 0; j < c.stars.length; j++) {
      const st = c.stars[j];
      const d01 = clamp((st.z - zmin) / dz, 0, 1);
      const sz = (1.1 + 1.9 * d01) * zm;
      ctx.globalAlpha = clamp((0.55 + 0.45 * d01) * al * c.al, 0, 1);
      ctx.drawImage(sprites.white, st.sx - sz, st.sy - sz, sz * 2, sz * 2);
    }
  }
}

function findSectorAt(env, sectors, mx, my) {
  if (!env.shown(env.shells.field)) return -1;
  let best = -1, bd = 1e9;
  for (let i = 0; i < sectors.length; i++) {
    const c = sectors[i];
    let mx0 = 0, my0 = 0;
    const n = c.stars.length;
    for (let j = 0; j < n; j++) { mx0 += c.stars[j].sx; my0 += c.stars[j].sy; }
    mx0 /= n; my0 /= n;
    let rr = 0;
    for (let j = 0; j < n; j++) rr = Math.max(rr, Math.hypot(c.stars[j].sx - mx0, c.stars[j].sy - my0));
    const d = Math.hypot(mx - mx0, my - my0);
    if (d < rr + 10 && d < bd) { bd = d; best = i; }
  }
  return best;
}

function drawOuterNebulaLayer(env, state) {
  const { ctx, shells, frameState, R, rotShell, proj, silR, shown, emphOf, radiusOf, overChar, clamp } = env;
  const { nebCv, nebCtx, nebPuff, neb, nebFil, vnoise } = state;
  const s = shells.outer;
  if (!shown(s)) return;
  const em = emphOf(s);
  if (em < 0.01) return;
  const { T, W, H, cx, cy0 } = frameState;
  const sw = Math.max(8, Math.round(W / 4));
  const sh = Math.max(8, Math.round(H / 4));
  if (nebCv.width !== sw || nebCv.height !== sh) { nebCv.width = sw; nebCv.height = sh; }
  const g = nebCtx;
  const sc = sw / W;
  g.setTransform(sc, 0, 0, sc, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, W, H);
  g.globalCompositeOperation = 'lighter';
  const r = radiusOf(s);
  const Rr = silR(r);
  g.strokeStyle = 'rgb(' + NEBCOL[0] + ')';
  g.globalAlpha = 0.13 * em; g.lineWidth = 30;
  g.beginPath(); g.arc(cx, cy0, Rr, 0, TAU); g.stroke();
  g.globalAlpha = 0.09 * em; g.lineWidth = 11; g.stroke();
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (let i = 0; i < nebFil.length; i++) {
    const f = nebFil[i];
    const cl = Math.cos(f.lat), sl = Math.sin(f.lat);
    g.beginPath();
    for (let j = 0; j <= 22; j++) {
      const a = f.a0 + f.span * j / 22;
      rotShell(s, cl * Math.cos(a), sl, cl * Math.sin(a));
      const p = proj(R.x * r, R.y * r, R.z * r);
      const y = p.y + vnoise(f.ph + j * 0.55 + T * f.sp) * 18;
      if (j) g.lineTo(p.x, y);
      else g.moveTo(p.x, y);
    }
    g.strokeStyle = 'rgb(' + NEBCOL[f.c] + ')';
    g.globalAlpha = 0.12 * em; g.lineWidth = f.w; g.stroke();
  }
  for (let i = 0; i < neb.length; i++) {
    const n = neb[i];
    rotShell(s, n.ux, n.uy, n.uz);
    const p = proj(R.x * r, R.y * r, R.z * r);
    const sz = n.s * p.k * 2.3;
    g.globalAlpha = clamp(
      n.a * 0.75 * (0.62 + 0.38 * Math.sin(T * n.tw + n.ph)) * em * (p.z > 0 ? 1 : 0.55) * (overChar(p.x, p.y) ? 0.3 : 1),
      0, 1,
    );
    g.drawImage(nebPuff[n.c], p.x - sz, p.y - sz, sz * 2, sz * 2);
  }
  g.globalAlpha = 1;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'low';
  ctx.globalAlpha = 1;
  ctx.drawImage(nebCv, 0, 0, W, H);
  ctx.restore();
}

function drawStarsLayer(env, { stars, bokeh }, sparse) {
  const { ctx, sprites, view, frameState, overChar, CAM } = env;
  const { T, W, H, cx, cy0, fov } = frameState;
  const cy = Math.cos(view.yaw * 0.12), sy = Math.sin(view.yaw * 0.12);
  const cp = Math.cos(view.pitch * 0.12), sp = Math.sin(view.pitch * 0.12);
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < (sparse ? 0 : bokeh.length); i++) {
    const s = bokeh[i];
    const x1 = s.x * cy + s.z * sy, z1 = -s.x * sy + s.z * cy;
    const y2 = s.y * cp - z1 * sp, z2 = s.y * sp + z1 * cp;
    const k = fov / (CAM - z2), px = cx + x1 * k, py = cy0 - y2 * k;
    if (px < -60 || px > W + 60 || py < -60 || py > H + 60) continue;
    ctx.globalAlpha = s.a * (0.6 + 0.4 * Math.sin(T * s.tw + s.p));
    ctx.drawImage(sprites[s.c], px - s.r, py - s.r, s.r * 2, s.r * 2);
  }
  for (let i = 0; i < stars.length; i++) {
    if (sparse && i % 3) continue;
    const s = stars[i];
    const x1 = s.x * cy + s.z * sy, z1 = -s.x * sy + s.z * cy;
    const y2 = s.y * cp - z1 * sp, z2 = s.y * sp + z1 * cp;
    const k = fov / (CAM - z2), px = cx + x1 * k, py = cy0 - y2 * k;
    if (px < 0 || px > W || py < 0 || py > H) continue;
    let al = s.a * (0.6 + 0.4 * Math.sin(T * s.tw + s.p));
    if (sparse && overChar(px, py)) al *= 0.15;
    ctx.globalAlpha = al;
    ctx.fillRect(px, py, s.s, s.s);
  }
}

function drawMotesLayer(env, motes) {
  const { ctx, shells, sprites, Q, frameState, proj, emphOf, clamp, CAM } = env;
  if (!Q.motes) return;
  const em = emphOf(shells.field);
  if (em < 0.01) return;
  const { T, W, H } = frameState;
  for (let i = 0; i < motes.length; i++) {
    const m = motes[i];
    const lon = m.lon + T * m.v, cl = Math.cos(m.lat), sl = Math.sin(m.lat);
    const p = proj(cl * Math.cos(lon) * m.rad, sl * m.rad, cl * Math.sin(lon) * m.rad);
    if (CAM - p.z < 0.8 || p.x < -20 || p.x > W + 20 || p.y < -20 || p.y > H + 20) continue;
    const a = m.a * (0.45 + 0.55 * Math.sin(T * m.tw + m.ph)) * (0.4 + 0.6 * clamp(p.z / m.rad * 0.5 + 0.5, 0, 1)) * em;
    const sz = m.size * p.k * 2.4;
    ctx.globalAlpha = clamp(a, 0, 1);
    ctx.drawImage(sprites[m.c], p.x - sz, p.y - sz, sz * 2, sz * 2);
  }
}

function drawCoreLayer(env, coreState) {
  const { ctx, core, sprites, C, S, frameState, proj, silR, emphOf, clamp, CAM } = env;
  const { vnoise, arcs, NS, NSX, NSY, NSZ } = coreState;
  const em = emphOf(core.shell);
  if (em < 0.01) return;
  const { T, cx, cy0, fov } = frameState;
  const k = fov / CAM;
  const breathe = 1 + 0.05 * Math.sin(T * 2.1) + S.think * 0.12 + core.flash * 0.28;
  const RS = 0.075 * breathe, Rb = silR(RS);
  const { m, e1, e2 } = NS;
  const st = Math.sin(NS.tilt), ct = Math.cos(NS.tilt);
  const spin = T * NS.spin, cs = Math.cos(spin), sn = Math.sin(spin);
  m[0] = st * cs; m[1] = ct; m[2] = st * sn;
  e1[0] = sn; e1[1] = 0; e1[2] = -cs;
  e2[0] = -ct * cs; e2[1] = st; e2[2] = -ct * sn;

  const eeg = vnoise(T * 1.9) * 0.62 + vnoise(T * 4.3 + 11.7) * 0.28;
  const stretch = 1 + 0.09 * eeg * (0.35 + S.think) + core.flash * 0.12;
  ctx.globalCompositeOperation = 'lighter';
  let aura = Rb * (6 + S.think * 1.5 + core.flash * 2);
  ctx.globalAlpha = clamp((0.22 + 0.16 * S.think + core.flash * 0.2) * em, 0, 1);
  ctx.drawImage(sprites.core2, cx - aura, cy0 - aura, aura * 2, aura * 2);
  aura = Rb * 3;
  ctx.globalAlpha = clamp((0.45 + 0.2 * S.think + core.flash * 0.25) * em, 0, 1);
  ctx.drawImage(sprites.core, cx - aura, cy0 - aura, aura * 2, aura * 2);

  for (let li = 0; li < NS.L.length; li++) {
    for (let pi = 0; pi < NS.nphi; pi++) {
      const base = (li * NS.nphi + pi) * (NS.seg + 1);
      const a1 = pi * TAU / NS.nphi + 0.3, cph = Math.cos(a1), sph = Math.sin(a1);
      for (let j = 0; j <= NS.seg; j++) {
        const lam = (-80 + 160 * j / NS.seg) * Math.PI / 180, cl = Math.cos(lam), sl = Math.sin(lam);
        const rr = NS.L[li] * cl * cl * RS * stretch;
        const p = proj(
          rr * (cl * cph * e1[0] + cl * sph * e2[0] + sl * m[0]),
          rr * (cl * cph * e1[1] + cl * sph * e2[1] + sl * m[1]),
          rr * (cl * cph * e1[2] + cl * sph * e2[2] + sl * m[2]),
        );
        NSX[base + j] = p.x; NSY[base + j] = p.y; NSZ[base + j] = p.z;
      }
    }
  }
  ctx.strokeStyle = 'rgb(150,214,255)'; ctx.lineWidth = 1;
  for (let pass = 0; pass < 2; pass++) {
    ctx.globalAlpha = clamp((pass ? 0.5 : 0.16) * em, 0, 1);
    ctx.beginPath();
    for (let li = 0; li < NS.L.length; li++) {
      for (let pi = 0; pi < NS.nphi; pi++) {
        const base = (li * NS.nphi + pi) * (NS.seg + 1);
        for (let j = 0; j < NS.seg; j++) {
          if (((NSZ[base + j] + NSZ[base + j + 1]) > 0) !== !!pass) continue;
          ctx.moveTo(NSX[base + j], NSY[base + j]); ctx.lineTo(NSX[base + j + 1], NSY[base + j + 1]);
        }
      }
    }
    ctx.stroke();
  }
  for (let i = 0; i < 2; i++) {
    const sg = i ? -1 : 1;
    for (let j = 0; j < 12; j++) {
      const t = j / 12, rr = RS * (1.15 + 6.2 * t) * stretch * sg;
      const p = proj(m[0] * rr, m[1] * rr, m[2] * rr), sz = Rb * (0.45 + 1.5 * t);
      ctx.globalAlpha = clamp(0.62 * (1 - t) * (1 - t) * em * (p.z > 0 ? 1 : 0.45), 0, 1);
      ctx.drawImage(sprites.core, p.x - sz, p.y - sz, sz * 2, sz * 2);
    }
  }
  const g = ctx.createRadialGradient(cx, cy0, 0, cx, cy0, Rb * 1.9);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.42, 'rgba(232,244,255,0.96)');
  g.addColorStop(0.72, 'rgba(160,214,255,0.5)');
  g.addColorStop(1, 'rgba(110,180,255,0)');
  ctx.globalAlpha = clamp(em, 0, 1); ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(cx, cy0, Rb * 1.9, 0, TAU); ctx.fill();

  const amp = S.think * em;
  if (amp >= 0.02) {
    ctx.lineWidth = 1;
    for (let i = 0; i < arcs.length; i++) {
      const a = arcs[i];
      ctx.beginPath();
      for (let j = 0; j <= 26; j++) {
        const n = j / 26;
        const rr = a.r * k * (1 + 0.12 * amp * vnoise(a.ph + n * 5.2 + T * a.sp));
        const ang = a.a0 + n * a.span + T * 0.12 * (i % 2 ? 1 : -1);
        const x = cx + Math.cos(ang) * rr, y = cy0 + Math.sin(ang) * rr * 0.86;
        if (j) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.strokeStyle = i % 3 === 0 ? '#eaf2ff' : C.eeg;
      ctx.globalAlpha = clamp(amp * (i % 3 === 0 ? 0.5 : 0.26), 0, 1);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

function drawEffectsLayer(env) {
  const { ctx, pulses, PT_PULSE, sprites, frameState, silR, clamp } = env;
  const { cx, cy0 } = frameState;
  ctx.lineCap = 'round';
  for (let i = 0; i < pulses.length; i++) {
    const q = pulses[i];
    const a = q.strength * 0.24 * (1 - q.r / PT_PULSE.end);
    if (a <= 0) continue;
    const rr = silR(q.r);
    ctx.strokeStyle = q.color;
    ctx.globalAlpha = clamp(a, 0, 1); ctx.lineWidth = 1.1;
    ctx.beginPath(); ctx.arc(cx, cy0, rr, 0, TAU); ctx.stroke();
    ctx.globalAlpha = clamp(a * 0.2, 0, 1); ctx.lineWidth = 10; ctx.stroke();
    ctx.globalAlpha = clamp(a * 0.08, 0, 1); ctx.lineWidth = 28; ctx.stroke();
    const sz = 3.2 + 2.2 * q.strength;
    ctx.globalAlpha = clamp(a * 2.4, 0, 1);
    for (let j = 0; j < 12; j++) {
      const ang = q.ph + j * TAU / 12;
      ctx.drawImage(sprites.white, cx + Math.cos(ang) * rr - sz, cy0 + Math.sin(ang) * rr - sz, sz * 2, sz * 2);
    }
  }
  ctx.lineCap = 'butt';
}

export function createSceneFx(env) {
  const starfield = buildStarfield(env.mulberry32);
  const vnoise = buildNoise(env.mulberry32);
  const sectors = buildSectors(env.mulberry32);
  const nebCv = document.createElement('canvas');
  const nebState = { nebCv, nebCtx: nebCv.getContext('2d'), vnoise, ...buildOuterNebulaAssets(env.mulberry32) };
  const NS = { tilt: 0.46, spin: 0.4, L: [1.7, 2.6, 3.8, 5.3], nphi: 6, seg: 26, m: [0, 1, 0], e1: [1, 0, 0], e2: [0, 0, 1] };
  const nsSize = NS.L.length * NS.nphi * (NS.seg + 1);
  const coreState = {
    vnoise, arcs: buildThinkArcs(env.mulberry32), NS,
    NSX: new Float32Array(nsSize), NSY: new Float32Array(nsSize), NSZ: new Float32Array(nsSize),
  };
  const constellationState = { sectors, sectorHover: -1 };
  const shellFx = createShellFx(env, vnoise);

  return {
    sectors,
    setSectorHover(index) { constellationState.sectorHover = index; },
    sectorAt: (mx, my) => findSectorAt(env, sectors, mx, my),
    drawConstellations: () => drawConstellationsLayer(env, constellationState),
    drawOuterNebula: () => drawOuterNebulaLayer(env, nebState),
    drawStars: (sparse) => drawStarsLayer(env, starfield, sparse),
    drawMotes: () => drawMotesLayer(env, starfield.motes),
    drawGalaxy: shellFx.drawGalaxy,
    drawShells: shellFx.drawShells,
    drawCore: () => drawCoreLayer(env, coreState),
    drawEffects: () => drawEffectsLayer(env),
  };
}

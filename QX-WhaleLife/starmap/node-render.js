/** 记忆星图节点投影、连线、归档条、标签、柔光后处理与脑电波形绘制模块。 */
import { titleOf, trunc } from './panel-ui.js';

const TAU = Math.PI * 2;
const FONT = '"Inter","PingFang SC","HarmonyOS Sans SC","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC",system-ui,sans-serif';

function fieldFaceDim(env, x, y) {
  if (!env.hasVideoBg()) return 1;
  const { videoCrop, smooth, clamp } = env;
  const u = ((x - videoCrop.x) / videoCrop.w - 0.29) / 0.16;
  const v = ((y - videoCrop.y) / videoCrop.h - 0.42) / 0.24;
  return 0.28 + 0.72 * smooth(clamp((u * u + v * v - 0.42) / 0.70, 0, 1));
}

function fieldEmphasis(env, n) {
  return n.field && n !== env.getSelected() && n !== env.getHover() ? n.faceDim : 1;
}

export function projectNodes(env) {
  const { core, frameState, R, rotShell, proj, fitFieldPoint, isoScale, CAM } = env;
  const nodes = env.getNodes();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    let sc = isoScale(n.shell);
    if (n.r * sc > CAM - 0.8) sc = (CAM - 0.8) / n.r;
    if (n.strip) {
      const st = n.strip, s = n.shell, N = st.N;
      const cl = Math.cos(st.lat), sl = Math.sin(st.lat);
      for (let j = 0; j <= N; j++) {
        const a = st.a0 + st.span * j / N;
        rotShell(s, cl * Math.cos(a), sl, cl * Math.sin(a));
        const p = proj(R.x * n.r * sc, R.y * n.r * sc, R.z * n.r * sc);
        if (n.field) fitFieldPoint(p);
        st.px[j] = p.x; st.py[j] = p.y; st.pz[j] = p.z; st.pk[j] = p.k;
        if (j === (N >> 1)) {
          n.wx = R.x * n.r * sc; n.wy = R.y * n.r * sc; n.wz = R.z * n.r * sc;
        }
      }
      const m = N >> 1;
      n.sx = st.px[m]; n.sy = st.py[m]; n.z = st.pz[m]; n.k = st.pk[m];
      n.ready = true;
      if (n.field) n.faceDim = fieldFaceDim(env, n.sx, n.sy);
      continue;
    }
    rotShell(n.shell, n.ux, n.uy, n.uz);
    n.wx = R.x * n.r * sc; n.wy = R.y * n.r * sc; n.wz = R.z * n.r * sc;
    const p = proj(n.wx, n.wy, n.wz);
    if (n.field) {
      fitFieldPoint(p);
      n.faceDim = fieldFaceDim(env, p.x, p.y);
    }
    n.sx = p.x; n.sy = p.y; n.z = p.z; n.k = p.k;
    n.ready = true;
  }
  core.sx = frameState.cx;
  core.sy = frameState.cy0;
  core.k = frameState.fov / CAM;
}

export function drawLinks(env) {
  const { ctx, S, proj, fitFieldPoint, shown, isCurrent, emphOf, isoScale, clamp } = env;
  const links = env.getLinks();
  ctx.lineWidth = 1;
  for (let i = 0; i < links.length; i++) {
    const L = links[i], A = L.a, B = L.b;
    if (!shown(A.shell) || !shown(B.shell)) continue;
    if (S.level !== 0 && !(isCurrent(A.shell) && isCurrent(B.shell))) continue;
    const sc = isoScale(A.shell);
    const f = clamp((A.z + B.z) / (2 * L.r) * 0.5 + 0.5, 0, 1);
    let a = ((L.kind === 'cross' ? 0.085 : 0.12) * (0.3 + 0.7 * f) + L.flash * 0.75) * (emphOf(A.shell) + emphOf(B.shell)) / 2;
    if (a < 0.012) continue;
    const mx = (A.wx + B.wx) / 2, my = (A.wy + B.wy) / 2, mz = (A.wz + B.wz) / 2;
    const ml = Math.hypot(mx, my, mz) || 1;
    const p = proj(mx / ml * L.r * sc, my / ml * L.r * sc, mz / ml * L.r * sc);
    if (A.field || B.field) {
      fitFieldPoint(p);
      a *= Math.min(fieldEmphasis(env, A), fieldEmphasis(env, B));
    }
    L.cx = p.x; L.cy = p.y;
    ctx.strokeStyle = L.flash > 0.04 ? L.color : '#9fb4e8';
    ctx.beginPath();
    ctx.moveTo(A.sx, A.sy);
    ctx.quadraticCurveTo(L.cx, L.cy, B.sx, B.sy);
    if (f > 0.55) {
      ctx.globalAlpha = clamp(a * 0.18, 0, 1);
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.lineWidth = 1;
    }
    ctx.globalAlpha = a > 1 ? 1 : a;
    ctx.stroke();
  }
}

function drawStripText(env, n, st, hl, em) {
  const { ctx, view, clamp, lerp } = env;
  const N = st.N, mid = N >> 1;
  let acc = 0;
  for (let j = 0; j < N; j++) {
    st.acc[j] = acc;
    acc += Math.hypot(st.px[j + 1] - st.px[j], st.py[j + 1] - st.py[j]);
  }
  st.acc[N] = acc;
  if (st.pz[mid] <= 0.3 * n.r || acc < 26) return;
  const fs = clamp(9.5 * Math.sqrt(view.zoom), 9.5, 17);
  const chars = String(n.data.text || '').split('');
  const span = Math.min(acc - 12, chars.length * fs * 1.06);
  const count = Math.min(chars.length, Math.floor(span / (fs * 1.02)));
  if (count <= 0) return;
  const depth = clamp(st.pz[mid] / n.r, 0, 1);
  const wMid = st.thick * st.pk[mid];
  ctx.globalCompositeOperation = 'source-over';
  ctx.font = fs + 'px ' + FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = n === env.getSelected() ? '#ffffff' : '#ffe6bd';
  const rev = st.px[mid + 1] - st.px[mid] < 0;
  for (let c = 0; c < count; c++) {
    const ci = rev ? count - 1 - c : c;
    const d = acc / 2 + ((ci + 0.5) / count - 0.5) * span;
    let ii = 0;
    while (ii < N - 1 && st.acc[ii + 1] < d) ii++;
    const tt = clamp((d - st.acc[ii]) / Math.max(1e-3, st.acc[ii + 1] - st.acc[ii]), 0, 1);
    const x = lerp(st.px[ii], st.px[ii + 1], tt);
    const y = lerp(st.py[ii], st.py[ii + 1], tt);
    let ang = Math.atan2(st.py[ii + 1] - st.py[ii], st.px[ii + 1] - st.px[ii]);
    if (Math.cos(ang) < 0) ang += Math.PI;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    ctx.globalAlpha = clamp((0.45 + 0.45 * depth + hl * 0.4) * em, 0, 1);
    ctx.fillText(chars[c], 0, -(wMid * 0.5 + fs * 0.75));
    ctx.restore();
  }
  ctx.globalCompositeOperation = 'lighter';
}

export function drawStrips(env) {
  const { ctx, S, frameState, shown, isCurrent, emphOf, pulseBoost, clamp, lerp } = env;
  const { T, cx, cy0 } = frameState;
  const nodes = env.getNodes();
  const selected = env.getSelected();
  const hover = env.getHover();
  ctx.lineCap = 'round';
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!n.strip || !shown(n.shell)) continue;
    const em = emphOf(n.shell) * fieldEmphasis(env, n);
    const st = n.strip, N = st.N;
    const hl = n.flash + pulseBoost(n.r) + (n === selected ? 0.7 : 0) + (n === hover ? 0.4 : 0) + n.reveal * 0.45;
    let j = 0;
    while (j < N) {
      const front = (st.pz[j] + st.pz[j + 1]) > 0;
      let k = j, wsum = 0, cnt = 0;
      while (k < N && ((st.pz[k] + st.pz[k + 1]) > 0) === front) {
        wsum += Math.max(0.8, st.thick * st.pk[k]);
        cnt++;
        k++;
      }
      const w = wsum / cnt * (1 + hl * 0.45);
      const a = ((front ? 0.8 : 0.2) * (0.5 + 0.5 * n.weight) * (n.field ? 0.62 : 1) + hl * 0.28) * em;
      ctx.globalAlpha = clamp(a, 0, 1);
      ctx.strokeStyle = hl > 0.75 ? '#ffeccb' : n.color;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(st.px[j], st.py[j]);
      for (let q = j + 1; q <= k; q++) ctx.lineTo(st.px[q], st.py[q]);
      ctx.stroke();
      if (hl > 0.12) {
        ctx.globalAlpha = clamp(hl * 0.12, 0, 1);
        ctx.strokeStyle = n.color;
        ctx.lineWidth = w * 3.2;
        ctx.stroke();
      }
      j = k;
    }
    for (let e = 0; e < 2; e++) {
      const jx = e ? N : 0, ex = st.px[jx], ey = st.py[jx];
      const dx = ex - cx, dy = ey - cy0, dl = Math.hypot(dx, dy) || 1;
      ctx.globalAlpha = (st.pz[jx] > 0 ? 0.9 : 0.25) * em;
      ctx.strokeStyle = n.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ex - dx / dl * 4, ey - dy / dl * 4);
      ctx.lineTo(ex + dx / dl * 5, ey + dy / dl * 5);
      ctx.stroke();
      const sz = Math.max(3.5, st.thick * st.pk[jx] * 2.4);
      ctx.globalAlpha = (st.pz[jx] > 0 ? 0.6 : 0.16) * em;
      ctx.drawImage(n.sprite, ex - sz, ey - sz, sz * 2, sz * 2);
    }
    const u = (T * 0.22 + n.phase / TAU) % 1;
    const jFlow = Math.floor(u * N);
    if (jFlow < N && st.pz[jFlow] > 0) {
      const tt = u * N - jFlow;
      const x = lerp(st.px[jFlow], st.px[jFlow + 1], tt);
      const y = lerp(st.py[jFlow], st.py[jFlow + 1], tt);
      const sz = Math.max(3.5, st.thick * st.pk[jFlow] * 3.4);
      ctx.globalAlpha = clamp(0.85 * em, 0, 1);
      ctx.drawImage(n.sprite, x - sz, y - sz, sz * 2, sz * 2);
    }
    if (S.labels && isCurrent(n.shell)) drawStripText(env, n, st, hl, em);
  }
  ctx.lineCap = 'butt';
}

export function drawNodes(env) {
  const { ctx, shown, emphOf, pulseBoost, clamp } = env;
  const nodes = env.getNodes();
  const selected = env.getSelected();
  const hover = env.getHover();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.strip || !shown(n.shell)) continue;
    const depth = clamp(n.z / n.r * 0.5 + 0.5, 0, 1);
    const boost = n.flash + pulseBoost(n.r);
    const em = emphOf(n.shell) * fieldEmphasis(env, n);
    const Rr = n.size * n.k;
    ctx.globalAlpha = clamp((0.1 + boost * 0.22) * em, 0, 1);
    ctx.drawImage(n.sprite, n.sx - Rr * 2.8, n.sy - Rr * 2.8, Rr * 5.6, Rr * 5.6);
    const dot = 1 + 0.5 * depth;
    ctx.globalAlpha = clamp((0.45 + 0.55 * depth + boost * 0.6) * em, 0, 1);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(n.sx, n.sy, dot, 0, TAU);
    ctx.fill();
    if (n === selected || n === hover) {
      ctx.globalAlpha = 0.9 * em;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(n.sx, n.sy, 8, 0, TAU);
      ctx.stroke();
    }
  }
}

export function glowPass(env) {
  const { ctx, bloomCv, bloomCtx, shells, core, pulses, PT_PULSE, sprites, S, Q, view, frameState, silR, shown, emphOf, radiusOf, clamp, CAM } = env;
  if (!Q.bloom) return;
  const { W, H, cx, cy0, baseFov } = frameState;
  const nodes = env.getNodes();
  const selected = env.getSelected();
  const g = bloomCtx;
  const keys = ['outer', 'middle', 'inner'];
  const sw = Math.max(8, Math.round(W / (Q.bloom > 1 ? 8 : 13)));
  const sh = Math.max(8, Math.round(H / (Q.bloom > 1 ? 8 : 13)));
  if (bloomCv.width !== sw || bloomCv.height !== sh) { bloomCv.width = sw; bloomCv.height = sh; }
  g.setTransform(sw / W, 0, 0, sh / H, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, W, H);
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 3; i++) {
    const s = shells[keys[i]];
    if (!shown(s)) continue;
    g.globalAlpha = clamp(0.11 * emphOf(s), 0, 1);
    g.strokeStyle = 'rgb(' + s.rgb + ')';
    g.lineWidth = 5;
    g.beginPath(); g.arc(cx, cy0, silR(radiusOf(s)), 0, TAU); g.stroke();
  }
  g.lineCap = 'round';
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!n.strip || !shown(n.shell)) continue;
    const st = n.strip;
    const a = (0.08 + n.flash * 0.25 + n.reveal * 0.15 + (n === selected ? 0.2 : 0)) * emphOf(n.shell) * fieldEmphasis(env, n);
    if (a < 0.02) continue;
    g.globalAlpha = clamp(a, 0, 1);
    g.strokeStyle = n.color;
    g.lineWidth = clamp(st.thick * st.pk[st.N >> 1] * 3.6, 2, 22);
    g.beginPath();
    g.moveTo(st.px[0], st.py[0]);
    for (let j = 1; j <= st.N; j++) g.lineTo(st.px[j], st.py[j]);
    g.stroke();
  }
  g.lineCap = 'butt';
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.strip || !shown(n.shell)) continue;
    const Rr = Math.min(34, n.size * n.k * 2.2);
    g.globalAlpha = clamp((0.17 + n.flash * 0.35 + (n === selected ? 0.3 : 0)) * emphOf(n.shell) * fieldEmphasis(env, n), 0, 1);
    g.drawImage(n.sprite, n.sx - Rr, n.sy - Rr, Rr * 2, Rr * 2);
  }
  if (shown(core.shell)) {
    const Rr = 0.13 * (baseFov / CAM) * Math.sqrt(view.zoom) * 3.4;
    g.globalAlpha = clamp(0.26 + 0.2 * S.think + core.flash * 0.25, 0, 1);
    g.drawImage(sprites.core, cx - Rr, cy0 - Rr, Rr * 2, Rr * 2);
  }
  for (let i = 0; i < pulses.length; i++) {
    const p = pulses[i];
    const a = p.strength * 0.11 * (1 - p.r / PT_PULSE.end);
    if (a <= 0) continue;
    g.globalAlpha = clamp(a, 0, 1);
    g.strokeStyle = p.color;
    g.lineWidth = 6;
    g.beginPath(); g.arc(cx, cy0, silR(p.r), 0, TAU); g.stroke();
  }
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'low';
  ctx.globalAlpha = (Q.bloom > 1 ? 0.55 : 0.4) / Math.sqrt(view.zoom);
  ctx.drawImage(bloomCv, 0, 0, W, H);
  ctx.restore();
}

export function drawLabels(env) {
  const { ctx, S, frameState, shown, isCurrent, emphOf, clamp } = env;
  if (!S.labels) return;
  const nodes = env.getNodes();
  ctx.globalCompositeOperation = 'source-over';
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.strip || !shown(n.shell) || !isCurrent(n.shell)) continue;
    const depth = clamp(n.z / n.r * 0.5 + 0.5, 0, 1);
    if (depth < 0.6) continue;
    const em = emphOf(n.shell) * fieldEmphasis(env, n);
    const out = n.sx >= frameState.cx ? 1 : -1;
    const str = trunc(titleOf(n), 14);
    ctx.font = '11px ' + FONT;
    ctx.textAlign = out > 0 ? 'left' : 'right';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = clamp((0.35 + 0.5 * depth) * em, 0, 1);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(4,6,12,0.85)';
    ctx.strokeText(str, n.sx + out * 8, n.sy - 9);
    ctx.fillStyle = n.color;
    ctx.fillText(str, n.sx + out * 8, n.sy - 9);
  }
  ctx.globalCompositeOperation = 'lighter';
}

export function drawEeg(eegCtx, C, S, frameState) {
  const w = 480, h = 92;
  eegCtx.clearRect(0, 0, w, h);
  eegCtx.strokeStyle = 'rgba(150,175,255,0.12)';
  eegCtx.lineWidth = 1;
  eegCtx.beginPath(); eegCtx.moveTo(0, h / 2); eegCtx.lineTo(w, h / 2); eegCtx.stroke();
  const amp = 0.14 + S.think * 0.62;
  eegCtx.beginPath();
  for (let x = 0; x <= w; x += 2) {
    const t = frameState.T * 1.6 + x * 0.028;
    const raw = Math.sin(t * 2.1) * 0.42 + Math.sin(t * 3.7 + 1.3) * 0.24 + Math.sin(t * 6.3 + 0.4) * 0.1;
    const y = h / 2 - raw * amp * h * 0.4;
    if (x) eegCtx.lineTo(x, y);
    else eegCtx.moveTo(x, y);
  }
  eegCtx.strokeStyle = C.eeg;
  eegCtx.lineWidth = 6;
  eegCtx.globalAlpha = 0.18;
  eegCtx.stroke();
  eegCtx.globalAlpha = 1;
  eegCtx.lineWidth = 2;
  eegCtx.stroke();
}

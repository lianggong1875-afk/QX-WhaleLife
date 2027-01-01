/** 记忆星图三层球壳（内核玻璃球、中层能量网格、外环尘埃）与旋臂光带渲染模块。 */

const TAU = Math.PI * 2;

function buildDust(mulberry32) {
  const dust = [];
  const r = mulberry32(31337);
  for (let i = 0; i < 260; i++) {
    let y;
    do { y = r() * 2 - 1; } while (r() > 1 - y * y);
    const a = r() * TAU;
    const rad = Math.sqrt(1 - y * y);
    dust.push({
      ux: rad * Math.cos(a),
      uy: y,
      uz: rad * Math.sin(a),
      s: 1 + r() * 1.2,
      a: 0.35 + r() * 0.5,
      tw: 0.4 + r() * 1.4,
      ph: r() * TAU,
      c: r() < 0.3 ? 1 : 0,
    });
  }
  return dust;
}

function buildMiddleNodes() {
  const midNode = [];
  for (let i = 0; i < 11; i++) {
    for (let j = 0; j < 24; j++) {
      midNode.push({
        lat: (-75 + i * 15) * Math.PI / 180,
        lon: j / 24 * TAU,
        ph: ((i * 7 + j * 13) % 17) / 17 * TAU,
        tw: 0.7 + ((i * 5 + j * 3) % 9) / 9 * 1.6,
        k: 0.6 + ((i * 3 + j * 11) % 7) / 7 * 0.9,
      });
    }
  }
  return midNode;
}

function buildInnerFxAssets(mulberry32) {
  const caus = [];
  const aur = [];
  const ispark = [];
  const r = mulberry32(2024);
  for (let i = 0; i < 12; i++) caus.push({ a0: r() * TAU, span: 0.8 + r() * 1.5, lat: (r() * 2 - 1) * 0.9, ph: r() * 50, sp: 0.3 + r() * 0.5, w: 2 + r() * 3 });
  for (let i = 0; i < 34; i++) aur.push({ lon: i / 34 * TAU, ph: r() * 40, sp: 0.4 + r() * 0.8, len: 0.16 + r() * 0.26 });
  for (let i = 0; i < 46; i++) {
    const u = r() * 2 - 1;
    const a = r() * TAU;
    const rad = Math.sqrt(1 - u * u);
    ispark.push({ ux: rad * Math.cos(a), uy: u, uz: rad * Math.sin(a), rr: 0.92 + r() * 0.32, ph: r() * TAU, tw: 1.2 + r() * 2.2, k: 0.6 + r() * 0.8 });
  }
  return { caus, aur, ispark };
}

function drawGraticule(env, buffers, s, em) {
  const { ctx, R, rotShell, proj, radiusOf } = env;
  const { GPX, GPY, GPZ } = buffers;
  const SEG = 36;
  const FADE_D = [0.12, 0.4, 0.75, 1, 1];
  const FADE_M = [0.1, 0.45, 1, 0.45, 0.1];
  const r = radiusOf(s);
  ctx.strokeStyle = 'rgb(' + s.rgb + ')';
  ctx.lineWidth = 0.8;
  for (let i = 0; i < 11; i++) {
    const lat = (-75 + i * 15) * Math.PI / 180;
    const cl = Math.cos(lat);
    const sl = Math.sin(lat);
    for (let j = 0; j <= SEG; j++) {
      const a = j / SEG * TAU;
      rotShell(s, cl * Math.cos(a), sl, cl * Math.sin(a));
      const p = proj(R.x * r, R.y * r, R.z * r);
      GPX[j] = p.x; GPY[j] = p.y; GPZ[j] = p.z;
    }
    for (let band = 0; band < 5; band++) {
      ctx.globalAlpha = 0.3 * em * FADE_D[band];
      ctx.beginPath();
      let started = false;
      for (let j = 0; j <= SEG; j++) {
        if (GPZ[j] <= 0) { started = false; continue; }
        const b = Math.min(4, Math.floor(GPZ[j] / r * 5));
        if (b !== band) { started = false; continue; }
        if (started) ctx.lineTo(GPX[j], GPY[j]);
        else { ctx.moveTo(GPX[j], GPY[j]); started = true; }
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 0.09 * em;
    ctx.beginPath();
    let started = false;
    for (let j = 0; j <= SEG; j++) {
      if (GPZ[j] > 0) { started = false; continue; }
      if (started) ctx.lineTo(GPX[j], GPY[j]);
      else { ctx.moveTo(GPX[j], GPY[j]); started = true; }
    }
    ctx.stroke();
  }
  for (let i = 0; i < 24; i++) {
    const a = i / 24 * TAU;
    for (let j = 0; j <= SEG; j++) {
      const ph = (-75 + 150 * j / SEG) * Math.PI / 180;
      rotShell(s, Math.cos(ph) * Math.cos(a), Math.sin(ph), Math.cos(ph) * Math.sin(a));
      const p = proj(R.x * r, R.y * r, R.z * r);
      GPX[j] = p.x; GPY[j] = p.y; GPZ[j] = p.z;
    }
    for (let band = 0; band < 5; band++) {
      const r0 = Math.floor(SEG * band / 5);
      const r1 = Math.floor(SEG * (band + 1) / 5);
      ctx.globalAlpha = (GPZ[r0] > 0 || GPZ[r1] > 0 ? 0.3 : 0.1) * em * FADE_M[band];
      ctx.beginPath();
      for (let j = r0; j <= r1; j++) {
        if (j === r0) ctx.moveTo(GPX[j], GPY[j]);
        else ctx.lineTo(GPX[j], GPY[j]);
      }
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

function drawMiddleFx(env, midNode, s, em) {
  const { ctx, sprites, frameState, R, rotShell, proj, radiusOf, clamp } = env;
  const T = frameState.T;
  const r = radiusOf(s);
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgb(' + s.rgb + ')';
  ctx.beginPath();
  let started = false;
  for (let j = 0; j <= 48; j++) {
    const ang = j / 48 * TAU;
    rotShell(s, Math.cos(ang), 0, Math.sin(ang));
    const p = proj(R.x * r, R.y * r, R.z * r);
    if (p.z <= 0) { started = false; continue; }
    if (started) ctx.lineTo(p.x, p.y);
    else { ctx.moveTo(p.x, p.y); started = true; }
  }
  ctx.globalAlpha = 0.07 * em; ctx.lineWidth = 10; ctx.stroke();
  ctx.globalAlpha = 0.15 * em; ctx.lineWidth = 4; ctx.stroke();
  ctx.globalAlpha = 0.55 * em; ctx.lineWidth = 1.1; ctx.stroke();

  const lat = Math.asin(clamp(Math.sin(T * 0.42) * 0.92, -1, 1));
  const cl = Math.cos(lat);
  const sl = Math.sin(lat);
  ctx.beginPath();
  started = false;
  for (let j = 0; j <= 48; j++) {
    const ang = j / 48 * TAU;
    rotShell(s, cl * Math.cos(ang), sl, cl * Math.sin(ang));
    const p = proj(R.x * r, R.y * r, R.z * r);
    if (p.z <= 0) { started = false; continue; }
    if (started) ctx.lineTo(p.x, p.y);
    else { ctx.moveTo(p.x, p.y); started = true; }
  }
  ctx.strokeStyle = '#eaf6ff';
  ctx.globalAlpha = 0.07 * em; ctx.lineWidth = 18; ctx.stroke();
  ctx.globalAlpha = 0.17 * em; ctx.lineWidth = 6; ctx.stroke();
  ctx.globalAlpha = 0.6 * em; ctx.lineWidth = 1.3; ctx.stroke();

  for (let i = 0; i < midNode.length; i++) {
    const n = midNode[i];
    const ncl = Math.cos(n.lat);
    const nsl = Math.sin(n.lat);
    rotShell(s, ncl * Math.cos(n.lon), nsl, ncl * Math.sin(n.lon));
    const p = proj(R.x * r, R.y * r, R.z * r);
    if (p.z <= 0) continue;
    const tw = 0.5 + 0.5 * Math.sin(T * n.tw + n.ph);
    const sz = (1.4 + 2.4 * n.k) * (0.65 + 0.35 * tw);
    ctx.globalAlpha = clamp((0.25 + 0.6 * tw) * em * (0.4 + 0.6 * p.z / r), 0, 1);
    ctx.drawImage(sprites.white, p.x - sz, p.y - sz, sz * 2, sz * 2);
  }

  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.6;
  for (let i = 0; i < 24; i++) {
    const lon = i / 24 * TAU;
    const u = (T * 0.11 + i * 0.37) % 1;
    let x0 = 0, y0 = 0, x1 = 0, y1 = 0, z0 = 0;
    for (let j = 0; j < 3; j++) {
      const ph = (-75 + 150 * clamp(u - j * 0.03, 0, 1)) * Math.PI / 180;
      rotShell(s, Math.cos(ph) * Math.cos(lon), Math.sin(ph), Math.cos(ph) * Math.sin(lon));
      const p = proj(R.x * r, R.y * r, R.z * r);
      if (j === 0) { x0 = p.x; y0 = p.y; z0 = p.z; }
      else if (j === 1) { x1 = p.x; y1 = p.y; }
    }
    if (z0 <= 0) continue;
    ctx.globalAlpha = clamp(0.5 * em * (0.35 + 0.65 * z0 / r), 0, 1);
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    const sz = 3.4;
    ctx.globalAlpha = clamp(0.85 * em * (0.35 + 0.65 * z0 / r), 0, 1);
    ctx.drawImage(sprites.white, x0 - sz, y0 - sz, sz * 2, sz * 2);
  }
  ctx.lineCap = 'butt';
}

function drawInnerFx(env, assets, s, em) {
  const { ctx, sprites, frameState, R, rotShell, proj, silR, radiusOf, clamp } = env;
  const { vnoise, caus, aur, ispark } = assets;
  const { T, cx, cy0 } = frameState;
  const r = radiusOf(s);
  const Rr = silR(r);
  ctx.lineCap = 'round';

  ctx.strokeStyle = 'rgb(' + s.rgb + ')';
  ctx.globalAlpha = 0.09 * em; ctx.lineWidth = Rr * 0.2;
  ctx.beginPath(); ctx.arc(cx, cy0, Rr * 1.02, 0, TAU); ctx.stroke();
  ctx.globalAlpha = 0.15 * em; ctx.lineWidth = Rr * 0.07;
  ctx.beginPath(); ctx.arc(cx, cy0, Rr * 1.01, 0, TAU); ctx.stroke();

  ctx.strokeStyle = '#fff3dc';
  ctx.globalAlpha = 0.22 * em; ctx.lineWidth = Math.max(4, Rr * 0.05);
  ctx.beginPath(); ctx.arc(cx, cy0, Rr * 0.93, -2.35, -1.55); ctx.stroke();
  ctx.globalAlpha = 0.5 * em; ctx.lineWidth = Math.max(1.2, Rr * 0.012);
  ctx.beginPath(); ctx.arc(cx, cy0, Rr * 0.93, -2.5, -1.35); ctx.stroke();

  ctx.strokeStyle = 'rgb(255,214,150)';
  for (let i = 0; i < caus.length; i++) {
    const c = caus[i];
    ctx.beginPath();
    let started = false;
    for (let j = 0; j <= 20; j++) {
      const u = j / 20;
      const lon = c.a0 + c.span * u + T * c.sp * 0.15;
      const lat = c.lat + 0.24 * vnoise(c.ph + u * 3.1 + T * c.sp);
      const cl = Math.cos(lat);
      const sl = Math.sin(lat);
      rotShell(s, cl * Math.cos(lon), sl, cl * Math.sin(lon));
      const p = proj(R.x * r, R.y * r, R.z * r);
      if (p.z <= 0) { started = false; continue; }
      if (started) ctx.lineTo(p.x, p.y);
      else { ctx.moveTo(p.x, p.y); started = true; }
    }
    ctx.globalAlpha = 0.07 * em; ctx.lineWidth = c.w * 3.2; ctx.stroke();
    ctx.globalAlpha = 0.3 * em; ctx.lineWidth = c.w * 0.5; ctx.stroke();
  }

  for (let sg = -1; sg <= 1; sg += 2) {
    for (let i = 0; i < aur.length; i++) {
      const c = aur[i];
      const lon = c.lon + T * 0.08 * sg;
      const lat = sg * 1.02;
      const cl = Math.cos(lat);
      const sl = Math.sin(lat);
      rotShell(s, cl * Math.cos(lon), sl, cl * Math.sin(lon));
      let p = proj(R.x * r, R.y * r, R.z * r);
      const x0 = p.x, y0 = p.y, z0 = p.z;
      const L = 1.04 + c.len * (0.5 + 0.5 * vnoise(c.ph + T * c.sp));
      p = proj(R.x * r * L, R.y * r * L, R.z * r * L);
      if (z0 <= 0) continue;
      const t = 0.5 + 0.5 * vnoise(c.ph + 3.3 + T * c.sp);
      ctx.strokeStyle = i % 3 === 0 ? 'rgb(255,150,190)' : 'rgb(255,206,140)';
      ctx.globalAlpha = 0.06 * em * t; ctx.lineWidth = 7;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(p.x, p.y); ctx.stroke();
      ctx.globalAlpha = 0.34 * em * t; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(p.x, p.y); ctx.stroke();
    }
  }

  for (let i = 0; i < ispark.length; i++) {
    const n = ispark[i];
    rotShell(s, n.ux, n.uy, n.uz);
    const p = proj(R.x * r * n.rr, R.y * r * n.rr, R.z * r * n.rr);
    const t = 0.5 + 0.5 * Math.sin(T * n.tw + n.ph);
    const sz = (1.2 + 2 * n.k) * (0.6 + 0.4 * t);
    ctx.globalAlpha = clamp((0.2 + 0.6 * t) * em * (p.z > 0 ? 1 : 0.35), 0, 1);
    ctx.drawImage(sprites.white, p.x - sz, p.y - sz, sz * 2, sz * 2);
  }
  ctx.lineCap = 'butt';
}

function fillRing(env, ring, s, r) {
  const { R, rotShell, proj } = env;
  for (let j = 0; j <= ring.n; j++) {
    const a = j / ring.n * TAU;
    rotShell(s, Math.cos(a), 0, Math.sin(a));
    const p = proj(R.x * r, R.y * r, R.z * r);
    ring.x[j] = p.x; ring.y[j] = p.y; ring.z[j] = p.z;
  }
}

function drawGalaxyLayer(env) {
  const { ctx, shells, frameState, R, rotShell, proj, shown, emphOf, isoScale } = env;
  const s = shells.field;
  if (!shown(s)) return;
  const sc = isoScale(s);
  const T = frameState.T;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < 4; i++) {
    const arm = i < 2 ? i * Math.PI : (i - 2) * Math.PI + 0.6;
    const main = i < 2;
    for (let pass = 0; pass < 4; pass++) {
      ctx.beginPath();
      for (let k = 0; k <= 40; k++) {
        const rho = (1.25 + 2.2 * k / 40) * sc;
        const th = arm + Math.log(rho / sc / 1.25) / 0.42 + T * 0.012;
        rotShell(s, Math.cos(th), 0, Math.sin(th));
        const p = proj(R.x * rho, R.y * rho, R.z * rho);
        if (k) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      }
      if (pass === 3) {
        ctx.globalAlpha = (main ? 0.26 : 0.12) * emphOf(s);
        ctx.strokeStyle = main ? '#e4e9ff' : '#ead9ff';
        ctx.lineWidth = 1.1;
      } else {
        ctx.globalAlpha = (main ? [0.065, 0.09, 0.125][pass] : [0.04, 0.055, 0.075][pass]) * emphOf(s);
        ctx.strokeStyle = main ? '#9db2ff' : '#c3a2ff';
        ctx.lineWidth = main ? [30, 17, 7][pass] : [22, 12, 5][pass];
      }
      ctx.stroke();
    }
  }
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.globalAlpha = 1;
}

function drawShellsLayer(env, assets, buffers) {
  const { ctx, shells, middleOrbit, sprites, frameState, iso, R, rotShell, proj, silR, shown, emphOf, radiusOf, clamp } = env;
  const { RING, RING_SPAN } = buffers;
  const { T, cx, cy0 } = frameState;

  let s = shells.inner;
  if (shown(s)) {
    const em = emphOf(s);
    const Rr = silR(radiusOf(s));
    const g = ctx.createRadialGradient(cx, cy0, Rr * 0.25, cx, cy0, Rr);
    g.addColorStop(0, 'rgba(' + s.rgb + ',0.015)');
    g.addColorStop(0.7, 'rgba(' + s.rgb + ',' + (0.05 * em).toFixed(4) + ')');
    g.addColorStop(0.92, 'rgba(' + s.rgb + ',' + (0.26 * em).toFixed(4) + ')');
    g.addColorStop(1, 'rgba(' + s.rgb + ',' + (0.72 * em).toFixed(4) + ')');
    ctx.globalAlpha = 1;
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy0, Rr, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(' + s.rgb + ',' + (0.78 * em).toFixed(4) + ')';
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(cx, cy0, Rr, 0, TAU); ctx.stroke();
    drawInnerFx(env, assets, s, em);
  }

  if (shown(shells.middle)) {
    drawGraticule(env, buffers, shells.middle, emphOf(shells.middle));
    drawMiddleFx(env, assets.midNode, shells.middle, emphOf(shells.middle));
  }

  s = shells.outer;
  if (shown(s)) {
    const em = emphOf(s);
    const r = radiusOf(s);
    const Rr = silR(r);
    ctx.strokeStyle = 'rgba(' + s.rgb + ',' + (0.07 * em).toFixed(4) + ')';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy0, Rr, 0, TAU); ctx.stroke();
    for (let i = 0; i < assets.dust.length; i++) {
      const d = assets.dust[i];
      rotShell(s, d.ux, d.uy, d.uz);
      const p = proj(R.x * r, R.y * r, R.z * r);
      ctx.globalAlpha = clamp(d.a * (0.55 + 0.45 * Math.sin(T * d.tw + d.ph)) * em * (p.z > 0 ? 1 : 0.4), 0, 1);
      const sz = d.s * 1.9;
      ctx.drawImage(d.c ? sprites.note2 : sprites.white, p.x - sz, p.y - sz, sz * 2, sz * 2);
    }
  }

  s = shells.middle;
  if (shown(s)) {
    const em = emphOf(s);
    fillRing(env, RING, middleOrbit, 0.8 * iso.curR.middle);
    ctx.strokeStyle = middleOrbit.color;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.12 * em;
    ctx.beginPath();
    ctx.moveTo(RING.x[0], RING.y[0]);
    for (let i = 1; i <= RING.n; i++) ctx.lineTo(RING.x[i], RING.y[i]);
    ctx.stroke();
    ctx.globalAlpha = 0.34 * em;
    ctx.beginPath();
    for (let i = 0; i < RING.n; i++) {
      if (RING.z[i] > 0 && RING.z[i + 1] > 0) {
        ctx.moveTo(RING.x[i], RING.y[i]);
        ctx.lineTo(RING.x[i + 1], RING.y[i + 1]);
      }
    }
    ctx.stroke();
    for (let i = 0; i < 3; i++) {
      const a0 = T * 0.05 + i * TAU / 3;
      const j0 = Math.floor(((a0 / TAU) % 1 + 1) % 1 * RING.n);
      ctx.beginPath();
      for (let j = 0; j < RING_SPAN; j++) {
        const a1 = (j0 + j) % RING.n;
        const a2 = (j0 + j + 1) % RING.n;
        ctx.moveTo(RING.x[a1], RING.y[a1]);
        ctx.lineTo(RING.x[a2], RING.y[a2]);
      }
      ctx.globalAlpha = 0.42 * em; ctx.lineWidth = 1.3; ctx.stroke();
      ctx.globalAlpha = 0.09 * em; ctx.lineWidth = 8; ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

export function createShellFx(env, vnoise) {
  const assets = {
    vnoise,
    dust: buildDust(env.mulberry32),
    midNode: buildMiddleNodes(),
    ...buildInnerFxAssets(env.mulberry32),
  };
  const buffers = {
    GPX: new Float32Array(64),
    GPY: new Float32Array(64),
    GPZ: new Float32Array(64),
    RING: { n: 96, x: new Float32Array(97), y: new Float32Array(97), z: new Float32Array(97) },
    RING_SPAN: 8,
  };
  return {
    drawGalaxy: () => drawGalaxyLayer(env),
    drawShells: () => drawShellsLayer(env, assets, buffers),
  };
}

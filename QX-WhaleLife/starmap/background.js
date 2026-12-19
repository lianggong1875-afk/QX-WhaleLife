export function buildBackground(W, H, DPR, BGM, document, mulberry32) {
  var bg, nebA, nebB;
  function buildBg() {
    var g, gr, i, Wp = W + 2 * BGM.x, Hp = H + 2 * BGM.y, blobs = [[0.22, 0.28, 0.42, '90,60,200', 0.10], [0.78, 0.72, 0.46, '20,120,170', 0.09], [0.7, 0.2, 0.3, '200,90,60', 0.05], [0.3, 0.8, 0.34, '40,70,190', 0.08]];
    bg = document.createElement('canvas');
    bg.width = Math.max(1, Math.round(Wp * DPR));
    bg.height = Math.max(1, Math.round(Hp * DPR));
    g = bg.getContext('2d');
    g.scale(DPR, DPR);
    gr = g.createRadialGradient(W * 0.5, H * 0.48, 0, W * 0.5, H * 0.48, Math.max(W, H) * 0.75);
    gr.addColorStop(0, '#1b1038');
    gr.addColorStop(0.45, '#110a26');
    gr.addColorStop(1, '#07040f');
    g.fillStyle = gr;
    g.fillRect(0, 0, Wp, Hp);
    for (i = 0; i < blobs.length; i++) {
      var b = blobs[i], r = Math.max(W, H) * b[2], x = W * b[0], y = H * b[1];
      gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(' + b[3] + ',' + b[4] + ')');
      gr.addColorStop(1, 'rgba(' + b[3] + ',0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, W, H);
    }
    nebA = buildNebula(11, 14, 0.06, 1.0);
    nebB = buildNebula(29, 24, 0.042, 0.62);
    g.globalCompositeOperation = 'lighter';
    g.drawImage(nebB, -W * 0.15, -H * 0.15, W * 1.3, H * 1.3);
    g.globalCompositeOperation = 'source-over';
  }
  /* 星云：预渲染的柔光团，逐帧只做缓慢漂移（1x 分辨率即可，本身就是糊的） */
  function buildNebula(seed, count, alpha, sizeMul) {
    var c = document.createElement('canvas'), g, r = mulberry32(seed), i, x, y, rad, col, gr;
    var cols = ['120,90,255', '60,190,255', '255,150,110', '90,255,200', '255,120,220', '90,120,255'];
    var w = W * 1.3, h = H * 1.3, m = Math.max(W, H);
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    g = c.getContext('2d');
    for (i = 0; i < count; i++) {
      x = r() * w;
      y = r() * h;
      rad = (0.1 + r() * 0.28) * m * sizeMul;
      col = cols[(r() * cols.length) | 0];
      gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, 'rgba(' + col + ',' + (alpha * (0.35 + r() * 0.65)).toFixed(3) + ')');
      gr.addColorStop(0.5, 'rgba(' + col + ',' + (alpha * 0.22).toFixed(3) + ')');
      gr.addColorStop(1, 'rgba(' + col + ',0)');
      g.fillStyle = gr;
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    return c;
  }
  buildBg();
  return { bg, nebA, nebB };
}

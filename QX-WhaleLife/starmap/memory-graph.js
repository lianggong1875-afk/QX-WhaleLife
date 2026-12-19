/** 将星图只读投影排成球壳、星野和布局连线。既不取原文，也不读写画布或界面状态。 */
const turn = Math.PI * 2;

export function rgbChannels(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255].join(',');
}

function onSphere(items, jitter, random, place) {
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  // 先取完整壳层的坐标，再给节点取视觉属性，两者共用原有的布局随机序列。
  const positions = items.map((_, index) => {
    const y = 1 - (index + 0.5) * 2 / items.length;
    const latitude = Math.acos(y) + (random() - 0.5) * jitter;
    const longitude = goldenAngle * index + (random() - 0.5) * jitter * 2;
    return [Math.sin(latitude) * Math.cos(longitude), Math.cos(latitude), Math.sin(latitude) * Math.sin(longitude)];
  });
  items.forEach((item, index) => place(item, positions[index], index));
}

function fieldPosition(index, random) {
  const halo = random() < 0.42;
  const radius = 1.35 + Math.pow(random(), 0.85) * 1.5;
  const angle = (index % 2) * Math.PI + radius * 1.35 + (random() - 0.5) * 1.7;
  const y = halo ? (random() * 2 - 1) * 1.4 : (random() - 0.5) * 0.7 * (1.15 - radius / 3.2);
  const distance = Math.sqrt(radius * radius + y * y);
  return { direction: [Math.cos(angle) * radius / distance, y / distance, Math.sin(angle) * radius / distance], distance };
}

function strip(latitude, start, span, thick, segments) {
  const points = () => new Float32Array(segments + 1);
  return { lat: latitude, a0: start, span, thick, N: segments,
    px: points(), py: points(), pz: points(), pk: points(), acc: points() };
}

function sample(pool, limit) {
  const values = pool.slice();
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values.slice(0, limit);
}

function connectNodes(nodes, random) {
  const links = [];
  function link(a, b, kind) {
    if (!a || !b || a === b || a.links.some(edge => edge.a === b || edge.b === b)) return;
    const edge = { a, b, kind, r: (a.r + b.r) / 2, flash: 0, color: kind === 'cross' ? b.color : a.color, cx: 0, cy: 0 };
    links.push(edge);
    a.links.push(edge);
    b.links.push(edge);
  }

  const similarity = (a, b) => a.ux * b.ux + a.uy * b.uy + a.uz * b.uz;
  function linkNearest(node, pool, limit) {
    const closest = pool.filter(other => other !== node)
      .map(other => ({ other, score: similarity(node, other) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    for (const { other } of closest) link(node, other, 'same');
  }
  function linkAcross(node, pool, limit) {
    let best;
    let bestScore = -2;
    for (const other of sample(pool, limit)) {
      const score = similarity(other, node);
      if (score > bestScore) {
        bestScore = score;
        best = other;
      }
    }
    link(best, node, 'cross');
  }

  const strips = nodes.filter(node => node.strip);
  const inside = strips.filter(node => !node.field);
  const middle = nodes.filter(node => node.shell.key === 'middle');
  const notes = nodes.filter(node => node.layer === 'note' && !node.field);
  const field = nodes.filter(node => node.field);
  for (const node of inside) linkNearest(node, inside, 1);
  for (const node of middle) linkNearest(node, middle, 2);
  for (const node of notes) linkNearest(node, notes, 2);
  for (const node of middle) linkAcross(node, strips, 3);
  for (const node of notes) linkAcross(node, middle, 5);
  for (const node of field) {
    linkNearest(node, field, 1);
    const pool = node.layer === 'memory' || node.layer === 'note' ? middle : inside;
    if (random() < 0.4 && pool.length) link(pool[Math.floor(Math.random() * pool.length)], node, 'cross');
  }
  return links;
}

function partitionRecords({ memory = [], diary = [], wiki = [], notes = [] }) {
  const inner = [], middle = [], outer = [], field = [];
  memory.forEach((record, index) => {
    if (index % 2 === 1) field.push({ layer: 'memory', record });
    else inner.push({ record, index });
  });
  const alternating = [];
  for (let i = 0; i < Math.max(diary.length, wiki.length); i++) {
    if (i < diary.length) alternating.push({ layer: 'diary', record: diary[i] });
    if (i < wiki.length) alternating.push({ layer: 'wiki', record: wiki[i] });
  }
  alternating.forEach((item, index) => {
    const spread = index >= 2 && (index % 4 === 1 || index % 4 === 2);
    (spread ? field : middle).push(item);
  });
  notes.forEach((record, index) => {
    if (index > 0 && index % 5 < 3) field.push({ layer: 'note', record });
    else outer.push(record);
  });
  return { inner, middle, outer, field };
}

export function buildMemoryGraph(data, { shells, colors, sprites, random }) {
  const rows = partitionRecords(data);
  const nodes = [];
  const between = (min, max) => min + random() * (max - min);
  function add(layer, record, shell, direction, color, sprite, size, radius = shell.r) {
    const [ux, uy, uz] = direction;
    const node = {
      id: record.id || layer + '-' + Math.random().toString(36).slice(2, 7), layer, shell,
      r: radius, field: shell === shells.field, ux, uy, uz, size, color: colors[color], rgb: rgbChannels(colors[color]),
      sprite: sprites[sprite], phase: random() * turn, ph: Math.atan2(uz, ux), tw: between(0.7, 2.2),
      flash: 0, links: [], data: record, sx: 0, sy: 0, z: 0, k: 1, wx: 0, wy: 0, wz: 0, ready: false,
      tier: random() < 0.12 ? 1 : random() < 0.42 ? 2 : 3, reveal: 0,
    };
    nodes.push(node);
    return node;
  }

  for (const { record, index } of rows.inner) {
    const latitude = between(-1.12, 1.12);
    const start = between(0, turn);
    const span = between(0.75, 2.2);
    const mid = start + span / 2;
    const cosLat = Math.cos(latitude);
    const position = [cosLat * Math.cos(mid), Math.sin(latitude), cosLat * Math.sin(mid)];
    const node = add('memory', record, shells.inner, position, index % 3 === 0 ? 'memory2' : 'memory', 'memory', 0.02);
    node.strip = strip(latitude, start, span, between(0.008, 0.014), 20);
    node.weight = between(0.4, 1);
  }
  onSphere(rows.middle, 0.42, random, ({ layer, record }, direction) => {
    const size = layer === 'wiki' ? between(0.026, 0.034) : between(0.02, 0.027);
    add(layer, record, shells.middle, direction, layer, layer, size);
  });
  onSphere(rows.outer, 0.5, random, (record, direction, index) => {
    const style = index % 4 === 0 ? 'note2' : 'note';
    add('note', record, shells.outer, direction, style, style, between(0.016, 0.024));
  });
  rows.field.forEach(({ layer, record }, index) => {
    const { direction, distance } = fieldPosition(index, random);
    const color = layer === 'note' && random() < 0.3 ? 'note2' : layer;
    let size = 0.026;
    if (layer === 'wiki') size = between(0.03, 0.04);
    else if (layer === 'note') size = between(0.022, 0.032);
    else if (layer === 'diary') size = between(0.026, 0.036);
    const node = add(layer, record, shells.field, direction, color, layer, size, distance);
    if (layer === 'memory') {
      const latitude = Math.asin(Math.max(-1, Math.min(1, direction[1])));
      const start = Math.atan2(direction[2], direction[0]) - 0.26 / distance;
      node.strip = strip(latitude, start, 0.52 / distance, between(0.012, 0.018), 16);
      node.weight = between(0.4, 1);
    }
    node.tier = random() < 0.2 ? 1 : random() < 0.5 ? 2 : 3;
  });
  return { nodes, links: connectNodes(nodes, random) };
}

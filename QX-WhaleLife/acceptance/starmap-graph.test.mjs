/** 星图的分层和近邻连线可以直接按记录验证，不需要启动动画或访问真人资料。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMemoryGraph } from '../starmap/memory-graph.js';

const shells = Object.fromEntries(['inner', 'middle', 'outer', 'field'].map(key => [key, { key, r: 1 }]));
const colors = Object.fromEntries(['memory', 'memory2', 'diary', 'wiki', 'note', 'note2'].map(key => [key, '#abcdef']));
const display = { shells, colors, sprites: {}, random: () => 0.5 };
const records = (kind, n) => Array.from({ length: n }, (_, i) => ({ id: kind + i, ref: kind + i }));

test('mixed records occupy exactly one shell or the field, sharing one edge with both neighbours', () => {
  const data = { memory: records('m', 4), diary: records('d', 3), wiki: records('w', 3), notes: records('n', 5) };
  const { nodes, links } = buildMemoryGraph(data, display);
  const ids = key => nodes.filter(node => node.shell.key === key).map(node => node.id);
  assert.deepEqual(ids('inner'), ['m0', 'm2']);
  assert.deepEqual(ids('middle'), ['d0', 'w0', 'w1', 'd2']);
  assert.deepEqual(ids('outer'), ['n0', 'n3', 'n4']);
  assert.deepEqual(ids('field'), ['m1', 'm3', 'd1', 'w2', 'n1', 'n2']);
  assert.deepEqual(new Set(nodes.map(node => node.data)), new Set(Object.values(data).flat()));
  assert.equal(links.filter(edge => edge.kind === 'cross').length, 7);
  for (const edge of links) {
    assert.notEqual(edge.a, edge.b);
    assert.ok(edge.a.links.includes(edge) && edge.b.links.includes(edge));
  }
  assert.equal(new Set(links.map(({ a, b }) => [a.id, b.id].sort().join(':'))).size, links.length);
  for (const node of nodes.filter(node => node.strip)) {
    assert.equal(node.strip.px.length, node.field ? 17 : 21);
  }
});

test('empty and sparsely imported worlds do not retain neighbouring records from a previous graph', () => {
  assert.deepEqual(buildMemoryGraph({}, display), { nodes: [], links: [] });
  for (const shelf of ['diary', 'wiki', 'notes', 'memory']) {
    const one = buildMemoryGraph({ [shelf]: records('one', 1) }, display);
    assert.equal(one.nodes.length, 1);
    assert.equal(one.nodes[0].data.ref, 'one0');
    assert.deepEqual(one.links, []);
  }
});

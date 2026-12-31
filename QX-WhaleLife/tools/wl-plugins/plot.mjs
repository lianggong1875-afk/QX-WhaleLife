// World supplies watered minutes. The mesh has no clock or independent growth state.
export const plot = { x: 21.57, z: 12.02, width: 0.88, depth: 1.64 };

export function createPlot(T, parent, floor) {
  const root = new T.Group();
  root.name = 'qx-vegetable-bed';
  root.position.set(plot.x, floor, plot.z);
  root.rotation.y = Math.PI / 2;
  root.visible = false;
  parent.add(root);
  const box = new T.BoxGeometry();
  const bulb = new T.SphereGeometry(1, 12, 8);
  const stem = new T.CylinderGeometry(.016, .028, 1, 8);
  const materials = new Map();
  function mesh(group, shape, color, x, y, z, w, h, d) {
    if (!materials.has(color)) materials.set(color, new T.MeshStandardMaterial({ color, roughness: .82 }));
    const part = new T.Mesh(shape, materials.get(color));
    part.position.set(x, y, z);
    part.scale.set(w, h, d);
    part.castShadow = part.receiveShadow = true;
    group.add(part);
    return part;
  }

  const { width, depth } = plot;
  for (const sign of [-1, 1]) {
    mesh(root, box, 0x995333, sign * (width - .06) / 2, .16, 0, .06, .32, depth);
    mesh(root, box, 0xc17a49, 0, .16, sign * (depth - .06) / 2, width - .12, .32, .06);
    mesh(root, box, 0xd89a63, sign * (width - .06) / 2, .33, 0, .09, .04, depth);
  }
  mesh(root, box, 0x503529, 0, .15, 0, width - .12, .29, depth - .12);

  function seedling(z, turn) {
    const plant = new T.Group();
    root.add(plant);
    plant.position.set(0, .29, z);
    plant.rotation.y = turn;
    mesh(plant, stem, 0x537234, 0, .5, 0, 1, 1, 1);
    const leaves = [];
    const fruit = [];
    for (let i = 0; i < 8; i++) {
      const branch = new T.Group();
      branch.rotation.y = i * 2.4;
      branch.position.y = .96 - i * .106;
      plant.add(branch);
      leaves.push(mesh(branch, bulb, i % 2 ? 0x78a442 : 0x4f863c, .155, 0, 0, .18, .028, .083));
      if (i === 2 || i === 5 || i === 7) {
        fruit.push(mesh(branch, bulb, 0xea5634, .126, -.097, 0, .084, .084, .084));
      }
    }
    return state => {
      plant.visible = !!state.stage;
      if (!plant.visible) return;
      const progress = Math.min(1, state.growth / (48 * 60));
      const size = .25 + .75 * Math.sqrt(progress);
      plant.scale.set(size, .19 + .81 * size * size, size);
      leaves.forEach((leaf, i) => {
        leaf.visible = i < 2 + Math.floor(progress * 6);
        const pitch = state.thirsty ? -.78 : .55 - i * .065;
        leaf.rotation.z = pitch;
        leaf.position.set(.155 * Math.cos(pitch), .155 * Math.sin(pitch), 0);
      });
      for (const item of fruit) item.visible = state.stage === 'ripe';
    };
  }
  const plants = [seedling(-.49, .2), seedling(0, 1.6), seedling(.49, 3)];
  let previous;
  return state => {
    const key = state ? [state.stage, state.growth, state.thirsty].join('/') : '';
    if (previous === key) return false;
    previous = key;
    root.visible = !!state;
    if (state) for (const update of plants) update(state);
    return true;
  };
}

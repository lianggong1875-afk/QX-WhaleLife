// World supplies watered minutes. The mesh has no clock or independent growth state.
export const plot = { x: 21.57, z: 12.02, width: 0.88, depth: 1.64 };

function growthScale(state) {
  return .25 + .75 * Math.sqrt(Math.min(1, state.growth / (48 * 60)));
}

// Home owns decoding, cancellation, instance sharing and disposal. These copies never enter the room layout.
function libraryCrop(T, bed, slots, home) {
  const group = new T.Group();
  group.position.y = .29;
  bed.add(group);
  const library = home.library(group, draw);
  let state;
  let assets = [];
  function draw() {
    const hash = state?.appearance?.model;
    const asset = hash && assets.find(a => a.model?.hash === hash && !a.model.builtin);
    const entries = new Map();
    let items = [];
    if (asset) {
      const { width, depth, height } = asset.model;
      const size = growthScale(state) * width / Math.max(Math.hypot(width, depth) / .46, height / 1.15);
      entries.set(asset.id, asset);
      items = slots.map(({ position, rotation }, i) => ({
        id: 'crop-' + i, assetId: asset.id, x: 0, z: position.z, size,
        rotation: -rotation.y * 180 / Math.PI, roll: state.thirsty ? 14 : 0,
      }));
    }
    const visible = library.sync(items, entries).size > 0;
    for (const slot of slots) slot.visible = !!state?.stage && !visible;
    home.changed(visible ? 'glb' : hash ? 'fallback' : 'preset');
  }
  return {
    set(next) {
      state = next;
      draw();
    },
    assets(next) {
      if (assets === next) return;
      assets = next;
      if (state?.appearance?.model) draw();
    },
  };
}

function plantParts(T, atlas) {
  const bulb = new T.SphereGeometry(1, 12, 8);
  const stem = new T.CylinderGeometry(.016, .028, 1, 8);
  const materials = new Map();
  function surface(color) {
    if (!materials.has(color)) materials.set(color, new T.MeshStandardMaterial({ color, roughness: .82 }));
    return materials.get(color);
  }
  function mesh(group, shape, color, x, y, z, w, h, d) {
    const part = new T.Mesh(shape, surface(color));
    part.position.set(x, y, z);
    part.scale.set(w, h, d);
    part.castShadow = part.receiveShadow = true;
    group.add(part);
    return part;
  }

  // Share the courtyard's botanical atlas. Only the cutout's UVs belong to the plot.
  const spray = new T.PlaneGeometry(1, 1);
  const uv = spray.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * .5, uv.getY(i) * .5);
  const foliage = new T.MeshStandardMaterial({ map: atlas ?? null, color: 0x94ec71, alphaTest: .35, side: T.DoubleSide });
  const cone = new T.ConeGeometry(1, 1, 12);
  const tapered = bulb.clone();
  const vertices = tapered.attributes.position;
  for (let i = 0; i < vertices.count; i++) {
    const width = 1 + vertices.getY(i) * .6;
    vertices.setXYZ(i, vertices.getX(i) * width, vertices.getY(i), vertices.getZ(i) * width);
  }
  tapered.computeVertexNormals();
  const defaults = { form: 'vine', tone: 0xea5634, height: 1, aspect: 1 };

  function flower(plant) {
    const head = new T.Group();
    plant.add(head);
    head.position.y = .99;
    head.rotation.order = 'YXZ';
    head.name = 'bloom';
    mesh(head, bulb, 0x653515, 0, 0, .02, .104, .104, .048);
    for (let i = 0; i < 12; i++) {
      const angle = i * Math.PI / 6;
      const petal = mesh(head, bulb, 0xffb822, Math.cos(angle) * .144, Math.sin(angle) * .144, 0, .094, .035, .019);
      petal.rotation.z = angle;
    }
    return head;
  }

  return { mesh, surface, bulb, stem, foliage, spray, cone, tapered, defaults, flower };
}

export function createPlot(T, parent, floor, atlas, home) {
  const root = new T.Group();
  root.name = 'qx-vegetable-bed';
  root.position.set(plot.x, floor, plot.z);
  root.rotation.y = Math.PI / 2;
  root.visible = false;
  parent.add(root);
  const box = new T.BoxGeometry();
  const { mesh, surface, bulb, stem, foliage, spray, cone, tapered, defaults, flower } = plantParts(T, atlas);
  const { width, depth } = plot;
  for (const sign of [-1, 1]) {
    mesh(root, box, 0x995333, sign * (width - .06) / 2, .16, 0, .06, .32, depth);
    mesh(root, box, 0xc17a49, 0, .16, sign * (depth - .06) / 2, width - .12, .32, .06);
    mesh(root, box, 0xd89a63, sign * (width - .06) / 2, .33, 0, .09, .04, depth);
  }
  mesh(root, box, 0x503529, 0, .15, 0, width - .12, .29, depth - .12);

  function seedling(z, turn) {
    const plant = new T.Group();
    slots.push(plant);
    root.add(plant);
    plant.position.set(0, .29, z);
    plant.rotation.y = turn;
    const stalk = mesh(plant, stem, 0x537234, 0, .5, 0, 1, 1, 1);
    const leaves = [];
    const fruit = [];
    for (let i = 0; i < 8; i++) {
      const branch = new T.Group();
      branch.rotation.y = i * 2.4;
      plant.add(branch);
      leaves.push(mesh(branch, bulb, i % 2 ? 0x78a442 : 0x4f863c, .155, 0, 0, .18, .028, .083));
      if (i === 2 || i === 5 || i === 7) {
        fruit.push(mesh(branch, bulb, defaults.tone, .126, -.097, 0, .084, .084, .084));
      }
    }
    const rootCrop = mesh(plant, bulb, 0xf18427, 0, .05, 0, .155, .19, .155);
    rootCrop.name = 'root';
    const crown = flower(plant);
    const fronds = new T.Group();
    fronds.name = 'fronds';
    plant.add(fronds);
    for (let i = 0; i < 3; i++) {
      const plume = new T.Mesh(spray, foliage);
      plume.scale.set(.62, 1, 1);
      plume.rotation.y = i * Math.PI / 3;
      plume.position.y = .55;
      fronds.add(plume);
    }
    return state => {
      plant.visible = !!state.stage;
      if (!plant.visible) return;
      const { form, tone, height, aspect } = state.appearance ?? defaults;
      const progress = Math.min(1, state.growth / (48 * 60));
      const mature = state.stage === 'ripe';
      const compact = form === 'rosette' || form === 'berry';
      const size = growthScale(state);
      plant.scale.set(size, .19 + (height - .19) * size * size, size);
      stalk.visible = !compact;
      const top = form === 'flower' ? .71 : .96;
      const base = form === 'vine' ? Math.max(.23, .19 * Math.sqrt(aspect) / height) : .15;
      leaves.forEach((leaf, i) => {
        leaf.visible = i < 2 + Math.floor(progress * 6);
        const pitch = state.thirsty ? -.78 : .55 - i * .065;
        leaf.parent.position.y = compact ? .34 - i * .034 : top - (top - base) * i / 7;
        leaf.scale.set(.18, compact ? .07 : .028, compact ? .13 : .083);
        leaf.material = surface(form === 'rosette' ? tone : i % 2 ? 0x78a442 : 0x4f863c);
        leaf.rotation.z = compact && !state.thirsty ? pitch + .45 : pitch;
        leaf.position.set(.155 * Math.cos(leaf.rotation.z), .155 * Math.sin(leaf.rotation.z), 0);
      });
      for (const item of fruit) {
        item.visible = mature && (form === 'vine' || form === 'berry');
        item.material = surface(tone);
        item.geometry = compact || (aspect > 2.5 && aspect < 3) ? tapered : bulb;
        const width = .09 / Math.sqrt(aspect);
        item.scale.set(width, width * aspect / height, width);
        item.position.set(compact ? .23 : .126, compact ? .13 : -.075 * Math.sqrt(aspect), 0);
      }
      rootCrop.visible = mature && form === 'root';
      rootCrop.material = surface(tone);
      rootCrop.geometry = aspect > 1 ? cone : bulb;
      rootCrop.rotation.z = Math.PI;
      rootCrop.scale.y = aspect > 1 ? .72 : .31;
      rootCrop.position.y = aspect > 1 ? -.1 : .06;
      crown.visible = mature && form === 'flower';
      crown.rotation.y = -turn - Math.PI / 2;
      crown.rotation.x = state.thirsty ? .25 : -.32;
      if (crown.visible) for (const petal of crown.children.slice(1)) petal.material = surface(tone);
      fronds.visible = !!atlas && (form === 'herb' || form === 'root');
      fronds.rotation.z = state.thirsty ? .45 : 0;
    };
  }
  const slots = [];
  const plants = [seedling(-.49, .2), seedling(0, 1.6), seedling(.49, 3)];
  const custom = home && libraryCrop(T, root, slots, home);
  let previous;
  function updatePlot(state) {
    const key = state ? JSON.stringify([state.stage, state.growth, state.thirsty, state.appearance]) : '';
    if (previous === key) return false;
    previous = key;
    root.visible = !!state;
    if (state) for (const update of plants) update(state);
    custom?.set(state);
    return true;
  }
  updatePlot.assets = custom?.assets;
  return updatePlot;
}

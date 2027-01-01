/** 小屋 3D 场景中的千星纸片精灵贴图切分、地面贴合与多视角预览渲染器；仅依赖 Three.js 与浏览器 Canvas，不接触网络或后端状态。 */
import * as THREE from 'three';

const HEIGHT = 1.25, ALPHA = .16;
const UP = new THREE.Vector3(0, 0, 1);
const vertex = 'varying vec2 tex; void main(){tex=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}';
const fragment = 'uniform sampler2D portrait; varying vec2 tex; void main(){if(texture2D(portrait,tex).a<0.16)discard;gl_FragColor=vec4(0.5,0.5,1.0,0.91);}';

// Tiles in reading order and tightly measured once; the lowest opaque shoe line stays on the floor.
function tiles(texture, columns, rows) {
  const {width, height} = texture.image, picture = document.createElement('canvas');
  picture.width = width; picture.height = height;
  const pen = picture.getContext('2d', {willReadFrequently: true});
  pen.drawImage(texture.image, 0, 0);
  const {data} = pen.getImageData(0, 0, width, height);
  return Array.from({length: columns*rows}, (_, index) => {
    const x0 = Math.floor(index%columns*width/columns), x1 = Math.floor((index%columns+1)*width/columns);
    const y0 = Math.floor(Math.floor(index/columns)*height/rows), y1 = Math.floor((Math.floor(index/columns)+1)*height/rows);
    let l = x1, r = x0, t = y1, b = y0, feet = 0, count = 0;
    for (let y = y0; y<y1; y++)for (let x = x0; x<x1; x++) {
      if (data[(y*width+x)*4+3]<116)continue;
      l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y);
    }
    if (r <= l || b <= t)return null;
    for (let y = Math.max(t, b-Math.ceil((b-t)*.06)); y <= b; y++)for (let x = l; x <= r; x++) {
      if (data[(y*width+x)*4+3] >= 116) {feet += x; count++;}
    }
    return {texture, u: (l+.5)/width, v: 1-(b+.5)/height, w: (r-l)/width, h: (b-t)/height,
      aspect: (r-l)/(b-t), dx: ((l+r)/2-feet/count)/(b-t)};
  });
}

// The drawn plane stays upright: only the artwork changes with the relative viewing angle.
function anglePose(angle) {
  const a = Math.atan2(Math.sin(angle), Math.cos(angle)), edge = Math.abs(a);
  if (edge<.24)return {name: 'front', tile: null, sign: 1};
  if (edge>2.65)return {name: 'back', tile: 1, sign: 1};
  const back = edge>1.55;
  return {name: back ? 'back-quarter' : 'front-quarter', tile: back ? 2 : 0, sign: a>0 ? 1 : -1};
}
const views = [0, .25, .75, 1, -.75, -.25].map(a => a*Math.PI);
const actionPoses = {reading: {tile: 3, height: .95}, sitting: {tile: 4, height: .97}, sleeping: {tile: 5, height: .72}};
export function createQxSprite({redraw, fault}) {
  let closed = false, clip = '', left = true, started = 0, still = null, walk = null, poses = null, selected, selectedSign, changed = true;
  let turn = 0, azimuth = 0, initialAzimuth;
  const textures = new Set();
  const look = new THREE.MeshBasicMaterial({alphaTest: ALPHA, alphaToCoverage: true, side: THREE.DoubleSide, toneMapped: false});
  const depth = new THREE.MeshDepthMaterial({depthPacking: THREE.RGBADepthPacking, alphaTest: ALPHA});
  const surface = new THREE.ShaderMaterial({side: THREE.DoubleSide, uniforms: {portrait: {value: null}}, vertexShader: vertex, fragmentShader: fragment});
  const geometry = new THREE.PlaneGeometry(1, 1).translate(0, .5, 0);
  const uv = geometry.attributes.uv, baseUV = Array.from(uv.array);
  const picture = new THREE.Mesh(geometry, look), object = new THREE.Group();
  object.name = 'qx-persona';
  picture.userData.surface = surface; picture.customDepthMaterial = depth;
  picture.castShadow = true; object.add(picture); object.visible = false;
  const roomRotation = new THREE.Quaternion(), right = new THREE.Vector3(), away = new THREE.Vector3(),
    normal = new THREE.Vector3(), basis = new THREE.Matrix4();
  function load(file, cols, rows, apply) {
    new THREE.TextureLoader().load(new URL('../'+file, location.href).href, texture => {
      if (closed) {texture.dispose(); return;}
      texture.colorSpace = THREE.SRGBColorSpace;
      textures.add(texture);
      try {
        const poses = tiles(texture, cols, rows);
        if (poses.some(item => !item))throw Error('empty pose');
        apply(poses); redraw();
      } catch {fault(file);}
    }, undefined, () => {if (!closed)fault(file);});
  }
  load('cottage-persona.png', 1, 1, poses => {still = poses[0];});
  load('cottage-walk.png', 2, 2, frames => {walk = frames;});
  load('cottage-poses.png', 3, 2, frames => {poses = frames;});
  return {
    object,
    available() {return {still: !!still, walk: !!walk, poses: !!poses};},
    play(names) {
      const next = names?.[0] ?? '';
      if (next === clip)return;
      clip = next; started = performance.now(); changed = true;
      redraw();
    },
    mirror(rightward) {
      if (left === !rightward)return;
      left = !rightward; changed = true; redraw();
    },
    rotatePreview() {turn = (turn+1)%views.length; redraw();},
    resetPreview() {turn = 0; redraw();},
    face(camera) {
      if (!object.parent)return;
      object.parent.getWorldQuaternion(roomRotation).invert().multiply(camera.quaternion);
      right.set(1, 0, 0).applyQuaternion(roomRotation);
      away.set(0, 0, 1).applyQuaternion(roomRotation);
      const seen = Math.hypot(away.x, away.y);
      if (seen<.05)return;
      azimuth = Math.atan2(away.x, away.y);
      initialAzimuth ??= azimuth;
      right.z = 0; right.normalize();
      object.quaternion.setFromRotationMatrix(basis.makeBasis(right, UP, normal.crossVectors(right, UP)));
      object.scale.y = 1/seen;
    },
    paint(now) {
      const moving = clip === 'step' || clip === 'run';
      const index = moving && walk ? Math.floor(Math.max(0, now-started)/145)%walk.length : null;
      const angle = anglePose(azimuth-(initialAzimuth ?? azimuth)+views[turn]);
      const activity = actionPoses[clip];
      const angleTile = angle.tile == null ? null : poses?.[angle.tile];
      const tile = clip && (moving ? (index === null ? still : walk[index]) : activity ? poses?.[activity.tile] : angleTile ?? still);
      const height = activity?.height ?? HEIGHT;
      const sign = moving ? (left ? 1 : -1) : activity ? (angle.sign === -1 ? -1 : 1) : angleTile ? angle.sign : 1;
      object.visible = !!tile;
      if (!tile)return {visible: false, motion: clip, frame: '', facing: '', view: ''};
      if (tile !== selected || sign !== selectedSign || changed) {
        for (let i = 0; i<uv.count; i++)uv.setXY(i, tile.u+baseUV[i*2]*tile.w, tile.v+baseUV[i*2+1]*tile.h);
        uv.needsUpdate = true;
        if (tile.texture !== look.map) {
          look.map = depth.map = surface.uniforms.portrait.value = tile.texture;
          look.needsUpdate = depth.needsUpdate = true;
        }
        picture.position.x = tile.dx*height*sign;
        picture.scale.x = tile.aspect*height*sign;
        selected = tile; selectedSign = sign; changed = false;
      }
      const t = now-started;
      picture.scale.y = height*(moving ? 1 : 1+(clip === 'sleeping' ? .019 : .012)*Math.sin(t/460));
      picture.rotation.z = clip === 'reading' ? .014*Math.sin(t/770) : clip === 'sitting' ? .007*Math.sin(t/650) : 0;
      return {visible: true, motion: clip, frame: index === null ? (activity ? clip : 'still') : String(index+1), facing: left ? 'left' : 'right',
        view: moving ? 'walk' : activity ? clip : angleTile ? angle.name : 'front'};
    },
    tint(color) {look.color.set(color);},
    close() {
      closed = true; object.removeFromParent();
      geometry.dispose(); look.dispose(); surface.dispose(); depth.dispose();
      for (const texture of textures)texture.dispose();
    },
  };
}

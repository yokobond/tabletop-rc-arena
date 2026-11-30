/* eslint-disable @typescript-eslint/no-explicit-any */
import { RESPAWN_HOVER_Y, FIXED_STEP, MAX_BOOST_SPEED, TABLE_HALF_X, TABLE_HALF_Z, TABLE_THICKNESS, FLOOR_Y, tableHalfX } from '../game/constants';
import type { ArenaList } from '../game/arena';
import {
  ReplayPlayer,
  ReplayRecorder,
  SAMPLE_INTERVAL,
  captureReplayFrame,
  type ReplayCarSnapshot,
  type ReplayPartPose,
  type ReplayPose,
} from '../game/replay';
import type { CameraPreset, CarInput, GameEvent, MatchPhase, PlayerId, PropDefinition, StageDefinition, StaticObstacle, TableArt } from '../game/types';
import { NO_INPUT } from '../game/types';
import { audio } from '../runtime/audio';
import { input } from '../runtime/input';
import { currentView, isOnline, onlineHooks } from '../net/session';
import {
  getCpu,
  heldForSettings,
  getEngine,
  getState,
  playerName,
  publishTelemetry,
  replayHooks,
  setReplayState,
  showFallBanner,
  showGoFlash,
  subscribe,
} from '../runtime/store';
import { AFRAME, THREE, applyCanvasTexture } from './helpers';
import { CAR_COLORS, buildBooks, buildCar, buildMug, buildProp, buildRamp, ent, type CarParts } from './models';
import { jointBond, type CarDesign } from '../game/bodyParts';
import { buildBondMesh, placedPiece } from './pieceMeshes';
import { meshFor, meshVersion } from '../runtime/meshStore';
import { resolveArtImage } from '../runtime/tableArt';
import { VR_WORLD_SCALE, pulseControllers } from './vr';
import './ar';
import './editor';
import { floorTexture, makeCanvas, sparkTexture, skyTexture, tableTexture, woodSideTexture } from './textures';

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

// ---------------------------------------------------------------------------
// Sparks: pooled point clouds for live play and slow-motion replay.
// ---------------------------------------------------------------------------
const SPARK_COUNT = 360;
const REPLAY_SPARK_COUNT = 260;
const SPARK_SIZE = 0.075;
const tmpColor = new THREE.Color();

interface SparkPool {
  count: number;
  positions: Float32Array;
  colors: Float32Array;
  velocities: Float32Array;
  life: Float32Array;
  maxLife: Float32Array;
  next: number;
  geometry: any;
  points: any;
  material: any;
}

function createSparkPool(count: number): SparkPool {
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) positions[i * 3 + 1] = -99;
  return {
    count,
    positions,
    colors: new Float32Array(count * 3),
    velocities: new Float32Array(count * 3),
    life: new Float32Array(count),
    maxLife: new Float32Array(count),
    next: 0,
    geometry: null,
    points: null,
    material: null,
  };
}

function emitPoolSparks(pool: SparkPool, x: number, y: number, z: number, count: number, color: number, speed: number, up = 1) {
  tmpColor.set(color);
  for (let n = 0; n < count; n++) {
    const i = pool.next;
    pool.next = (i + 1) % pool.count;
    const angle = Math.random() * Math.PI * 2;
    const v = speed * (0.3 + Math.random() * 0.8);
    pool.positions[i * 3] = x;
    pool.positions[i * 3 + 1] = y;
    pool.positions[i * 3 + 2] = z;
    pool.velocities[i * 3] = Math.cos(angle) * v;
    pool.velocities[i * 3 + 1] = up * (0.4 + Math.random()) * speed * 0.7;
    pool.velocities[i * 3 + 2] = Math.sin(angle) * v;
    pool.colors[i * 3] = tmpColor.r;
    pool.colors[i * 3 + 1] = tmpColor.g;
    pool.colors[i * 3 + 2] = tmpColor.b;
    pool.maxLife[i] = pool.life[i] = 0.3 + Math.random() * 0.45;
  }
}

function clearSparkPool(pool: SparkPool) {
  pool.life.fill(0);
  for (let i = 0; i < pool.count; i++) pool.positions[i * 3 + 1] = -99;
  if (pool.geometry) {
    pool.geometry.attributes.position.needsUpdate = true;
    pool.geometry.attributes.color.needsUpdate = true;
  }
}

function stepSparkPool(pool: SparkPool, dt: number) {
  if (dt <= 0) return;
  let dirty = false;
  for (let i = 0; i < pool.count; i++) {
    if (pool.life[i] <= 0) continue;
    dirty = true;
    pool.life[i] -= dt;
    if (pool.life[i] <= 0) {
      pool.positions[i * 3 + 1] = -99;
      continue;
    }
    pool.velocities[i * 3 + 1] -= 6 * dt;
    pool.positions[i * 3] += pool.velocities[i * 3] * dt;
    pool.positions[i * 3 + 1] += pool.velocities[i * 3 + 1] * dt;
    pool.positions[i * 3 + 2] += pool.velocities[i * 3 + 2] * dt;
    const fade = Math.max(0, 1 - dt * 3.2);
    pool.colors[i * 3] *= fade;
    pool.colors[i * 3 + 1] *= fade;
    pool.colors[i * 3 + 2] *= fade;
  }
  if (dirty && pool.geometry) {
    pool.geometry.attributes.position.needsUpdate = true;
    pool.geometry.attributes.color.needsUpdate = true;
  }
}

const sparks = createSparkPool(SPARK_COUNT);
const replaySparks = createSparkPool(REPLAY_SPARK_COUNT);

function emitSparks(x: number, y: number, z: number, count: number, color: number, speed: number, up = 1) {
  emitPoolSparks(sparks, x, y, z, count, color, speed, up);
}

function emitReplaySparks(x: number, y: number, z: number, count: number, color: number, speed: number, up = 1) {
  emitPoolSparks(replaySparks, x, y, z, count, color, speed, up);
}

function buildSparkPoints(pool: SparkPool, texture: any) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pool.positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(pool.colors, 3));
  const material = new THREE.PointsMaterial({
    size: SPARK_SIZE,
    map: texture,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  pool.geometry = geometry;
  pool.material = material;
  pool.points = points;
  return points;
}

AFRAME.registerComponent('spark-burst', {
  init(this: any) {
    const texture = new THREE.CanvasTexture(sparkTexture());
    const livePoints = buildSparkPoints(sparks, texture);
    const replayPoints = buildSparkPoints(replaySparks, texture);
    replayPoints.visible = false;
    // Point sizes ignore the scale of the VR rig, unlike everything else in the view.
    this.el.sceneEl.addEventListener('enter-vr', () => (sparks.material.size = SPARK_SIZE * VR_WORLD_SCALE));
    this.el.sceneEl.addEventListener('exit-vr', () => (sparks.material.size = SPARK_SIZE));
    this.el.setObject3D('mesh', livePoints);
    this.el.setObject3D('replay', replayPoints);
  },
  setMode(this: any, liveVisible: boolean, replayVisible: boolean) {
    if (sparks.points) sparks.points.visible = liveVisible;
    if (replaySparks.points) replaySparks.points.visible = replayVisible;
  },
  tick(this: any, _t: number, dtMs: number) {
    const dt = Math.min(dtMs / 1000, 0.05);
    stepSparkPool(sparks, dt);
  },
});

// ---------------------------------------------------------------------------
// Camera shake is requested by the manager and consumed by the rig.
// ---------------------------------------------------------------------------
let shake = 0;

const CAMERA_PRESETS: Record<CameraPreset, { elevation: number; azimuth: number; distance: number }> = {
  high: { elevation: 74, azimuth: 0, distance: 6.3 },
  angled: { elevation: 50, azimuth: 0, distance: 6.2 },
  low: { elevation: 19, azimuth: 0, distance: 5.9 },
};

const VIEW_TARGET_Z = 0.06;
/** How far from its middle the key light's shadow reaches on the standard table (see GameScene). */
const SHADOW_REACH = 4.5;
/** `lift` moves the table up the screen, clear of the editor's panel: more on a tall, narrow screen. */
const EDIT_VIEW = { elevation: 72, distance: 7.4, lift: 0.1, liftPortrait: 0.16 };

AFRAME.registerComponent('camera-rig', {
  init(this: any) {
    const p = CAMERA_PRESETS.angled;
    this.elevation = 34;
    this.azimuth = 30;
    this.distance = p.distance + 1.4;
    this.time = 0;
    this.eye = new THREE.Vector3();
    this.target = new THREE.Vector3(0, -0.05, VIEW_TARGET_Z);
    this.up = new THREE.Vector3(0, 1, 0);
    this.matrix = new THREE.Matrix4();
    this.reducedMotion = prefersReducedMotion();
  },
  tick(this: any, _t: number, dtMs: number) {
    // In a headset this entity is the rig that vr-session positions; the player's head moves the view.
    // In AR, ar-session puts it where the device is.
    if (this.el.sceneEl.is('vr-mode') || getState().arActive) return;
    const dt = Math.min(dtMs / 1000, 0.05);
    this.time += dt;
    const s = getState();
    const preset = CAMERA_PRESETS[s.cameraPreset];
    // The arena editor needs a still view from above: things are dragged on the table through it.
    const editing = s.editing;
    const idle = s.phase === 'idle' && !this.reducedMotion && !editing;

    const wantElevation = editing ? EDIT_VIEW.elevation : Math.max(8, Math.min(88, preset.elevation + s.cameraHeight * 38));
    const wantAzimuth = editing ? 0 : preset.azimuth + s.cameraAngle + (idle ? Math.sin(this.time * 0.22) * 16 : 0);

    // Fit the table in narrow viewports; horizontal FOV shrinks with the aspect ratio.
    // Before the first layout the aspect can be 0 or NaN; one bad frame would poison the easing for good.
    const rawAspect = this.el.sceneEl.camera?.aspect;
    const aspect = Number.isFinite(rawAspect) && rawAspect > 0 ? rawAspect : 1.6;
    const fitHalfWidth = tableHalfX(s.stage) + 0.35;
    const fov = ((this.el.getAttribute('camera')?.fov ?? 42) * Math.PI) / 180;
    const fitDistance = fitHalfWidth / (Math.tan(fov / 2) * aspect) + 1;
    // The presets frame the standard table; a larger one is seen from further away, framed the same.
    const wantDistance = Math.max((editing ? EDIT_VIEW.distance : preset.distance) * s.stage.tableScale, fitDistance);

    const k = 1 - Math.exp(-4.5 * dt);
    // While editing, look at a point nearer the viewer than the middle of the table.
    // The further away the camera, the further the point has to move for the same shift on screen.
    const lift = wantDistance * (aspect < 1 ? EDIT_VIEW.liftPortrait : EDIT_VIEW.lift);
    this.target.z += ((editing ? lift : VIEW_TARGET_Z) - this.target.z) * k;
    this.elevation += (wantElevation - this.elevation) * k;
    this.azimuth += (wantAzimuth - this.azimuth) * k;
    this.distance += (wantDistance - this.distance) * k;
    if (!Number.isFinite(this.distance)) this.distance = preset.distance;
    if (!Number.isFinite(this.elevation)) this.elevation = wantElevation;
    if (!Number.isFinite(this.azimuth)) this.azimuth = wantAzimuth;

    const el = (this.elevation * Math.PI) / 180;
    const az = (this.azimuth * Math.PI) / 180;
    this.eye.set(
      Math.sin(az) * Math.cos(el) * this.distance,
      Math.sin(el) * this.distance,
      Math.cos(az) * Math.cos(el) * this.distance,
    );
    this.eye.add(this.target);

    const object = this.el.object3D;
    object.position.copy(this.eye);
    if (shake > 0.001 && !this.reducedMotion) {
      object.position.x += (Math.random() - 0.5) * shake;
      object.position.y += (Math.random() - 0.5) * shake;
      object.position.z += (Math.random() - 0.5) * shake;
    }
    shake *= Math.exp(-9 * dt);
    this.matrix.lookAt(object.position, this.target, this.up);
    object.quaternion.setFromRotationMatrix(this.matrix);
  },
});

// ---------------------------------------------------------------------------
// The room, the table and the painted arena.
// ---------------------------------------------------------------------------
AFRAME.registerComponent('tabletop-arena', {
  init(this: any) {
    const root = this.el;
    // The room around the table; in AR the real room is there instead.
    const room: any[] = [];
    const tableW = TABLE_HALF_X * 2;
    const tableD = TABLE_HALF_Z * 2;

    const sky = ent(root, {
      geometry: 'primitive: sphere; radius: 40; segmentsWidth: 16; segmentsHeight: 12',
      material: 'shader: flat; side: back; fog: false',
      cast: false,
    });
    applyCanvasTexture(sky, skyTexture());
    room.push(sky);

    const floor = ent(root, {
      geometry: 'primitive: plane; width: 30; height: 30',
      material: 'roughness: 0.92',
      position: `0 ${FLOOR_Y} 0`,
      rotation: '-90 0 0',
      cast: false,
      receive: true,
    });
    applyCanvasTexture(floor, floorTexture());
    room.push(floor);

    // Rug under the table.
    const rug = ent(root, {
      geometry: 'primitive: plane; width: 7.4; height: 5.4',
      material: 'color: #2E3A4F; roughness: 1',
      position: `0 ${FLOOR_Y + 0.006} 0`,
      rotation: '-90 0 0',
      cast: false,
      receive: true,
    });
    room.push(rug);

    const top = ent(root, {
      geometry: `primitive: box; width: ${tableW}; height: ${TABLE_THICKNESS}; depth: ${tableD}`,
      material: 'roughness: 0.55; metalness: 0.02',
      position: `0 ${-TABLE_THICKNESS / 2} 0`,
      receive: true,
    });
    this.top = top;
    this.rug = rug;
    this.artKey = '';
    this.showArt(getState().stage.art);

    // Apron and legs.
    const apron = `primitive: box; width: ${tableW - 0.3}; height: 0.2; depth: ${tableD - 0.3}`;
    const apronEl = ent(root, {
      geometry: apron,
      material: 'color: #7C4A22; roughness: 0.7',
      position: `0 ${-TABLE_THICKNESS - 0.1} 0`,
    });
    applyCanvasTexture(apronEl, woodSideTexture());
    room.push(apronEl);
    this.apron = apronEl;
    const legHeight = -FLOOR_Y - TABLE_THICKNESS;
    this.legs = [];
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const leg = ent(root, {
          geometry: `primitive: box; width: 0.18; height: ${legHeight}; depth: 0.18`,
          material: 'color: #6B3F1D; roughness: 0.7',
          position: `${sx * (TABLE_HALF_X - 0.24)} ${FLOOR_Y + legHeight / 2} ${sz * (TABLE_HALF_Z - 0.24)}`,
        });
        applyCanvasTexture(leg, woodSideTexture());
        room.push(leg);
        this.legs.push({ el: leg, sx, sz, y: FLOOR_Y + legHeight / 2 });
      }
    }
    this.tableScale = 1;
    this.resize(getState().stage.tableScale);

    // Only the table top is left in AR, lying on the real table like a mat.
    this.room = room;
    this.roomForced = false;
    let shown = true;
    this.unsubscribe = subscribe(() => {
      const s = getState();
      this.showArt(s.stage.art);
      this.resize(s.stage.tableScale);
      const show = !s.arActive;
      if (show === shown) return;
      shown = show;
      if (!this.roomForced) {
        for (const el of room) el.object3D.visible = show;
      }
    });
  },
  setRoomForced(this: any, forced: boolean) {
    this.roomForced = forced;
    const show = forced || !getState().arActive;
    for (const el of this.room) el.object3D.visible = show;
  },
  remove(this: any) {
    this.unsubscribe?.();
  },
  /**
   * Makes the table the size the arena says. The parts were built for the standard table: the top
   * and the rug stretch (and the picture with them), the apron and the legs stay as thick as they were.
   */
  resize(this: any, scale: number) {
    if (scale === this.tableScale) return;
    this.tableScale = scale;
    const halfX = TABLE_HALF_X * scale;
    const halfZ = TABLE_HALF_Z * scale;
    // Through the components, so it also holds for an entity that has not initialised yet.
    this.top.setAttribute('scale', `${scale} 1 ${scale}`);
    this.rug.setAttribute('scale', `${scale} ${scale} 1`);
    this.apron.setAttribute('scale', `${(halfX - 0.15) / (TABLE_HALF_X - 0.15)} 1 ${(halfZ - 0.15) / (TABLE_HALF_Z - 0.15)}`);
    for (const leg of this.legs) leg.el.setAttribute('position', `${leg.sx * (halfX - 0.24)} ${leg.y} ${leg.sz * (halfZ - 0.24)}`);
    // The sun's shadow has to reach the corners of the table.
    const reach = SHADOW_REACH * scale;
    this.el.sceneEl.querySelector('#key-light')?.setAttribute('light', {
      shadowCameraLeft: -reach,
      shadowCameraRight: reach,
      shadowCameraTop: reach,
      shadowCameraBottom: -reach,
    });
  },
  /** Paints the table top. A picture may take a moment to arrive; the last design stays until then. */
  showArt(this: any, art: TableArt) {
    const key = art.kind === 'preset' ? art.id : art.src;
    if (key === this.artKey) return;
    const first = this.artKey === '';
    this.artKey = key;
    if (art.kind === 'preset') {
      applyCanvasTexture(this.top, tableTexture(art.id));
      return;
    }
    if (first) applyCanvasTexture(this.top, tableTexture('wood'));
    resolveArtImage(art.src)
      .then((image) => {
        if (this.artKey === key) applyCanvasTexture(this.top, tableTexture(image));
      })
      .catch((err: unknown) => {
        console.error(err);
        // The picture is gone (another device's, or storage was cleared): plain wood rather than a wrong design.
        if (this.artKey === key) applyCanvasTexture(this.top, tableTexture('wood'));
      });
  },
});

// ---------------------------------------------------------------------------
// Stage builder: creates obstacles and props; props follow the simulation.
// ---------------------------------------------------------------------------
const MUG_COLORS = ['#DC2626', '#2563EB', '#16A34A', '#D97706'];

/** One object of the stage as an entity; the arena editor finds it through `userData.arenaItem`. */
interface StageItem {
  list: ArenaList;
  id: string;
  /** Everything but the pose: when this changes the entity is rebuilt, otherwise only moved. */
  shape: string;
  root: any;
}

AFRAME.registerComponent('stage-builder', {
  init(this: any) {
    this.stage = null;
    this.items = new Map<string, StageItem>();
    this.propItems = [];
    /** Id of a prop the arena editor is dragging: it is not put back where physics has it. */
    this.hold = null;
  },
  /**
   * Brings the entities in line with a stage. Objects are matched by id, so editing one thing
   * moves or rebuilds that one entity and leaves the rest alone.
   */
  sync(this: any, stage: StageDefinition) {
    this.stage = stage;
    this.hold = null;
    const items: Map<string, StageItem> = this.items;
    const wanted = new Set<string>();
    for (const o of stage.obstacles) wanted.add(`obstacles:${o.id}`);
    for (const p of stage.props) wanted.add(`props:${p.id}`);
    for (const [key, item] of items) {
      if (wanted.has(key)) continue;
      item.root.remove();
      items.delete(key);
    }

    // `look` picks the colours: the nth mug or stack of books, so every browser paints them alike.
    const place = (list: ArenaList, def: StaticObstacle | PropDefinition, look: number, build: () => any) => {
      const key = `${list}:${def.id}`;
      const shape = JSON.stringify({ ...def, x: 0, z: 0, rotation: 0, angle: 0, look });
      let item = items.get(key);
      if (item && item.shape !== shape) {
        item.root.remove();
        item = undefined;
      }
      if (!item) {
        item = { list, id: def.id, shape, root: build() };
        item.root.object3D.userData.arenaItem = { list, id: def.id };
        items.set(key, item);
      }
      return item;
    };

    const count = { mug: 0, books: 0, ramp: 0 };
    for (const o of stage.obstacles) {
      const look = count[o.kind]++;
      const item = place('obstacles', o, look, () =>
        o.kind === 'mug' ? buildMug(this.el, o, MUG_COLORS[look % MUG_COLORS.length]) : o.kind === 'books' ? buildBooks(this.el, o, look) : buildRamp(this.el, o),
      );
      // Through the component, so it also holds for an entity that has not initialised yet, and
      // directly, so a preview the editor left on the object is undone even if nothing changed.
      item.root.setAttribute('position', `${o.x} 0 ${o.z}`);
      item.root.setAttribute('rotation', `0 ${(o.rotation * 180) / Math.PI} 0`);
      item.root.object3D.position.set(o.x, 0, o.z);
      item.root.object3D.rotation.set(0, o.rotation, 0);
    }
    this.propItems = stage.props.map((p) => place('props', p, 0, () => buildProp(this.el, p).root));
  },
  tick(this: any) {
    const engine = getEngine();
    if (engine.stage !== this.stage) this.sync(engine.stage);
    const smooth = smoothing();
    this.propItems.forEach((item: StageItem, i: number) => {
      const p = engine.props[i];
      if (!p || item.id === this.hold || !item.root.object3D) return;
      followPose(item.root.object3D, p, smooth);
    });
  },
  applyReplayProps(this: any, poses: ReplayPose[]) {
    this.savedProps = this.propItems.map((item: StageItem) => {
      const o3 = item.root.object3D;
      return o3 ? { pos: o3.position.clone(), quat: o3.quaternion.clone() } : null;
    });
    this.propItems.forEach((item: StageItem, i: number) => {
      const p = poses[i];
      const o3 = item.root.object3D;
      if (!p || !o3) return;
      o3.position.set(p.x, p.y, p.z);
      o3.quaternion.set(p.qx, p.qy, p.qz, p.qw);
    });
  },
  restoreLiveProps(this: any) {
    if (!this.savedProps) return;
    this.propItems.forEach((item: StageItem, i: number) => {
      const saved = this.savedProps[i];
      const o3 = item.root.object3D;
      if (!saved || !o3) return;
      o3.position.copy(saved.pos);
      o3.quaternion.copy(saved.quat);
    });
    this.savedProps = null;
  },
});

// ---------------------------------------------------------------------------
// rc-car-physics: mirrors one simulated car onto its composite entity. The
// simulation itself runs in the manager at a fixed step so both cars share it.
// ---------------------------------------------------------------------------
// Pawn smoothing, like Microverse's PM_Smoothed: online, the model advances in reflector
// ticks, so views ease towards it; a big jump (respawn, teleport) snaps.
const SNAP_DISTANCE = 0.5;
const smoothing = () => (isOnline() ? 0.45 : 1);
const tmpQuat = new THREE.Quaternion();
function followPose(object: any, pose: { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number }, k: number) {
  tmpQuat.set(pose.qx, pose.qy, pose.qz, pose.qw);
  const far = Math.hypot(object.position.x - pose.x, object.position.y - pose.y, object.position.z - pose.z) > SNAP_DISTANCE;
  if (k >= 1 || far) {
    object.position.set(pose.x, pose.y, pose.z);
    object.quaternion.copy(tmpQuat);
    return;
  }
  object.position.x += (pose.x - object.position.x) * k;
  object.position.y += (pose.y - object.position.y) * k;
  object.position.z += (pose.z - object.position.z) * k;
  object.quaternion.slerp(tmpQuat, k);
}

const partMatrix = new THREE.Matrix4();
const rootInverse = new THREE.Matrix4();
const unitScale = new THREE.Vector3(1, 1, 1);

// ---------------------------------------------------------------------------
// Name tag over each car: 1P / 2P / CPU, or YOU for this browser's car online.
// ---------------------------------------------------------------------------
const LABEL_W = 256;
const LABEL_H = 160;
const LABEL_HEIGHT = 0.36;
const LABEL_SCALE = 0.42;

function drawLabel(canvas: HTMLCanvasElement, g: CanvasRenderingContext2D, player: PlayerId, name: string, mine: boolean) {
  g.clearRect(0, 0, canvas.width, canvas.height);
  const color = CAR_COLORS[player].body;
  const edge = mine ? '#FACC15' : '#FFFFFF';
  const pillW = mine ? 236 : 200;
  const x = (LABEL_W - pillW) / 2;
  const y = 8;
  const h = 96;
  // Pointer under the tag, aimed at the car.
  g.beginPath();
  g.moveTo(LABEL_W / 2 - 26, y + h - 4);
  g.lineTo(LABEL_W / 2 + 26, y + h - 4);
  g.lineTo(LABEL_W / 2, LABEL_H - 6);
  g.closePath();
  g.fillStyle = edge;
  g.fill();
  g.beginPath();
  g.roundRect(x, y, pillW, h, h / 2);
  g.fillStyle = color;
  g.fill();
  g.lineWidth = 10;
  g.strokeStyle = edge;
  g.stroke();
  g.fillStyle = '#FFFFFF';
  g.font = '800 64px system-ui, -apple-system, "Segoe UI", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 8;
  g.strokeStyle = 'rgba(15, 23, 42, 0.55)';
  g.strokeText(name, LABEL_W / 2, y + h / 2 + 3);
  g.fillText(name, LABEL_W / 2, y + h / 2 + 3);
}

function createLabel(parent: any) {
  const { canvas, g } = makeCanvas(LABEL_W, LABEL_H);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // Drawn over everything, so a tag stays readable behind books and mugs.
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(LABEL_SCALE, (LABEL_SCALE * LABEL_H) / LABEL_W, 1);
  sprite.center.set(0.5, 0);
  sprite.renderOrder = 10;
  parent.add(sprite);
  return { sprite, canvas, g, texture, key: '' };
}

AFRAME.registerComponent('rc-car-physics', {
  schema: { player: { type: 'string', default: 'p1' } },
  /**
   * Each part's visual follows the body it is on. Every visual group has its origin at the car
   * origin, and a part that broke off is on a body that started in the chassis' place, so the
   * group simply takes that body's pose (relative to the car).
   */
  applyPartPoses(this: any, poses: ReplayPartPose[], brokenSet: Set<string>) {
    const parts: CarParts = this.parts;
    const root = this.el.object3D;
    let rootReady = false;
    for (const { partId, attached, pose } of poses) {
      const o3 = this.pieceGroups.get(partId) ?? (parts.partEls as any)[partId]?.object3D;
      if (!o3) continue;
      if (attached) {
        if (o3.userData.detached) {
          o3.position.set(0, 0, 0);
          o3.quaternion.identity();
          o3.userData.detached = false;
        }
        continue;
      }
      if (!rootReady) {
        root.updateMatrixWorld();
        rootInverse.copy(root.matrixWorld).invert();
        rootReady = true;
      }
      partMatrix.compose(o3.position.set(pose.x, pose.y, pose.z), tmpQuat.set(pose.qx, pose.qy, pose.qz, pose.qw), unitScale);
      partMatrix.premultiply(rootInverse);
      partMatrix.decompose(o3.position, o3.quaternion, o3.scale);
      o3.userData.detached = true;
    }
    // Hot glue and superglue that let go disappear.
    for (const [key, bond] of this.bondMeshes as Map<string, any>) {
      bond.visible = !brokenSet.has(key);
    }
  },
  placeParts(this: any, engine: ReturnType<typeof getEngine>) {
    const broken = new Set<string>();
    for (const j of engine.physics.joints) {
      if (j.owner === this.player && j.broken) broken.add(`${j.a}|${j.b}`);
    }
    this.applyPartPoses(engine.partPoses(this.player as PlayerId), broken);
  },
  /** Dresses the chassis in a garage body (or the classic shell and wing for null). */
  dress(this: any, design: CarDesign | null) {
    this.design = design;
    const parts: CarParts = this.parts;
    const body = (parts.body as any).object3D;
    for (const g of this.pieceGroups.values()) body.remove(g);
    this.pieceGroups = new Map();
    this.bondMeshes = new Map();
    for (const id of ['shell', 'spoiler'] as const) {
      const o3 = (parts.partEls[id] as any).object3D;
      if (o3) o3.visible = !design;
    }
    // Looks of made-up parts still on their way: their plain shapes stand in until then.
    this.meshWait = (design?.pieces ?? []).map((p) => p.made?.mesh).filter((id): id is string => !!id && !meshFor(id));
    this.meshSeen = meshVersion();
    this.meshPoll = 0;
    if (!design) return;
    for (const piece of design.pieces) {
      const group = new THREE.Group();
      group.add(placedPiece(piece, this.player));
      body.add(group);
      this.pieceGroups.set(piece.id, group);
    }
    // A joint's hot glue or superglue rides with the piece that was stuck on.
    for (const joint of design.joints) {
      const bond = jointBond(design, joint);
      const group = this.pieceGroups.get(joint.b) ?? this.pieceGroups.get(joint.a);
      if (!bond || !group) continue;
      const m = buildBondMesh(bond);
      group.add(m);
      this.bondMeshes.set(`${joint.a}|${joint.b}`, m);
    }
  },
  init(this: any) {
    this.player = this.data.player as PlayerId;
    this.parts = buildCar(this.el, this.player) as CarParts;
    this.pieceGroups = new Map();
    this.bondMeshes = new Map();
    this.design = undefined;
    this.time = 0;
    // A pulsing ring on the table marks where the car will land.
    this.marker = ent(this.el.sceneEl, {
      geometry: 'primitive: ring; radiusInner: 0.2; radiusOuter: 0.27; segmentsTheta: 32',
      material: `shader: flat; color: ${CAR_COLORS[this.player as PlayerId].body}; transparent: true; opacity: 0.85; side: double`,
      rotation: '-90 0 0',
      cast: false,
    });
    this.marker.setAttribute('visible', 'false');
    // The tag lives beside the car, not under it, so it stays upright while the car tumbles.
    this.label = createLabel(this.el.object3D.parent ?? this.el.sceneEl.object3D);
  },
  remove(this: any) {
    const label = this.label;
    if (!label) return;
    label.sprite.parent?.remove(label.sprite);
    label.texture.dispose();
    label.sprite.material.dispose();
  },
  updateLabel(this: any, car: { status: string }, blinkOn: boolean) {
    const label = this.label;
    const player = this.player as PlayerId;
    const s = getState();
    const name = playerName(s, player);
    const mine = s.online.status === 'on' && s.online.seat === player;
    const key = `${name}|${mine}`;
    if (key !== label.key) {
      drawLabel(label.canvas, label.g, player, name, mine);
      label.texture.needsUpdate = true;
      label.key = key;
    }
    const object = this.el.object3D;
    const sprite = label.sprite;
    sprite.visible = car.status !== 'falling' && (car.status === 'driving' || blinkOn);
    sprite.position.set(object.position.x, object.position.y + LABEL_HEIGHT, object.position.z);
  },
  tick(this: any, _t: number, dtMs: number) {
    const dt = Math.min(dtMs / 1000, 0.05);
    this.time += dt;
    const engine = getEngine();
    const car = engine.cars[this.player as PlayerId];
    const object = this.el.object3D;
    followPose(object, car, smoothing());
    const design = engine.designs[this.player as PlayerId];
    if ((design !== this.design || (this.meshWait?.length && meshVersion() !== this.meshSeen)) && (this.parts.body as any).object3D) this.dress(design);
    else if (this.meshWait?.length && (this.meshPoll += dt) > 1) {
      // The place of a look may reach the model after the design: ask again now and then.
      this.meshPoll = 0;
      for (const id of this.meshWait) meshFor(id);
    }
    this.placeParts(engine);

    const parts: CarParts = this.parts;
    for (const w of parts.wheels) {
      const o3 = (w as any).object3D;
      if (o3) o3.rotation.x = car.wheelSpin;
    }
    for (const p of parts.frontPivots) {
      const o3 = (p as any).object3D;
      if (o3) o3.rotation.y = -car.steer * 0.42;
    }

    const flame = (parts.flame as any).object3D;
    if (flame) {
      flame.visible = car.boosting && car.status === 'driving';
      if (flame.visible) {
        const flicker = 0.75 + Math.random() * 0.55;
        flame.scale.set(1, flicker, 1);
      }
    }

    // Blink while hovering or invulnerable.
    const ghost = car.status === 'respawning' || car.invulnerable > 0;
    const blinkOn = Math.sin(this.time * 22) > -0.35;
    const body = (parts.body as any).object3D;
    if (body) body.visible = !ghost || blinkOn;
    const shield = (parts.shield as any).object3D;
    if (shield) shield.visible = ghost;

    const marker = this.marker.object3D;
    if (marker) {
      marker.visible = car.status === 'respawning';
      if (marker.visible) {
        marker.position.set(car.spawnX, 0.012, car.spawnZ);
        const s = 1 + Math.sin(this.time * 7) * 0.14;
        marker.scale.set(s, s, 1);
      }
    }
    if (car.status === 'respawning') {
      // Bob gently while waiting to drop.
      object.position.y = RESPAWN_HOVER_Y + Math.sin(this.time * 4) * 0.03;
    }
    this.updateLabel(car, blinkOn);
  },
  applyReplayCar(this: any, carSnap: ReplayCarSnapshot, design: CarDesign | null, time: number) {
    const object = this.el.object3D;
    const parts: CarParts = this.parts;
    const body = (parts.body as any).object3D;
    const flame = (parts.flame as any).object3D;
    const shield = (parts.shield as any).object3D;
    const marker = this.marker?.object3D;
    const sprite = this.label?.sprite;

    this.savedLive = {
      pos: object.position.clone(),
      quat: object.quaternion.clone(),
      wheelRot: parts.wheels.map((w: any) => w.object3D?.rotation.x ?? 0),
      pivotRot: parts.frontPivots.map((p: any) => p.object3D?.rotation.y ?? 0),
      flameVis: flame ? flame.visible : false,
      flameScaleY: flame ? flame.scale.y : 1,
      bodyVis: body ? body.visible : true,
      shieldVis: shield ? shield.visible : false,
      markerVis: marker ? marker.visible : false,
      markerPos: marker ? marker.position.clone() : null,
      markerScale: marker ? marker.scale.clone() : null,
      labelVis: sprite ? sprite.visible : false,
      labelPos: sprite ? sprite.position.clone() : null,
      design: this.design,
    };

    if (design !== this.design && body) this.dress(design);

    const { pose } = carSnap;
    object.position.set(pose.x, pose.y, pose.z);
    object.quaternion.set(pose.qx, pose.qy, pose.qz, pose.qw);
    if (carSnap.status === 'respawning') {
      object.position.y = RESPAWN_HOVER_Y + Math.sin(time * 4) * 0.03;
    }

    this.applyPartPoses(carSnap.parts, new Set(carSnap.brokenBonds));

    for (const w of parts.wheels) {
      const o3 = (w as any).object3D;
      if (o3) o3.rotation.x = carSnap.wheelSpin;
    }
    for (const p of parts.frontPivots) {
      const o3 = (p as any).object3D;
      if (o3) o3.rotation.y = -carSnap.steer * 0.42;
    }
    if (flame) {
      flame.visible = carSnap.boosting && carSnap.status === 'driving';
      if (flame.visible) flame.scale.set(1, 0.85 + Math.sin(time * 32) * 0.25, 1);
    }

    const ghost = carSnap.status === 'respawning' || carSnap.invulnerable;
    const blinkOn = Math.sin(time * 22) > -0.35;
    if (body) body.visible = !ghost || blinkOn;
    if (shield) shield.visible = ghost;
    if (marker) {
      marker.visible = carSnap.status === 'respawning';
      if (marker.visible) {
        marker.position.set(carSnap.spawnX, 0.012, carSnap.spawnZ);
        const s = 1 + Math.sin(time * 7) * 0.14;
        marker.scale.set(s, s, 1);
      }
    }
    this.updateLabel({ status: carSnap.status }, blinkOn);
  },
  restoreLiveCar(this: any) {
    const saved = this.savedLive;
    if (!saved) return;
    this.savedLive = null;
    const object = this.el.object3D;
    const parts: CarParts = this.parts;
    const body = (parts.body as any).object3D;
    const flame = (parts.flame as any).object3D;
    const shield = (parts.shield as any).object3D;
    const marker = this.marker?.object3D;
    const sprite = this.label?.sprite;

    if (saved.design !== this.design && body) this.dress(saved.design);
    object.position.copy(saved.pos);
    object.quaternion.copy(saved.quat);
    parts.wheels.forEach((w: any, i: number) => {
      if (w.object3D) w.object3D.rotation.x = saved.wheelRot[i] ?? 0;
    });
    parts.frontPivots.forEach((p: any, i: number) => {
      if (p.object3D) p.object3D.rotation.y = saved.pivotRot[i] ?? 0;
    });
    if (flame) {
      flame.visible = saved.flameVis;
      flame.scale.y = saved.flameScaleY;
    }
    if (body) body.visible = saved.bodyVis;
    if (shield) shield.visible = saved.shieldVis;
    if (marker && saved.markerPos && saved.markerScale) {
      marker.visible = saved.markerVis;
      marker.position.copy(saved.markerPos);
      marker.scale.copy(saved.markerScale);
    }
    if (sprite && saved.labelPos) {
      sprite.visible = saved.labelVis;
      sprite.position.copy(saved.labelPos);
    }
    this.placeParts(getEngine());
  },
});

// ---------------------------------------------------------------------------
// sumo-arena-manager: owns the fixed-step loop and routes events.
// ---------------------------------------------------------------------------
const SKIP_GUARD_SECONDS = 0.4;
const VR_FILL_LIGHT_INTENSITY = 9;
let activeManager: any = null;

function handleEvent(e: GameEvent) {
  switch (e.type) {
    case 'countdown':
      audio.countdown();
      break;
    case 'go':
      audio.go();
      showGoFlash();
      break;
    case 'crash': {
      audio.crash(e.strength, e.boosted);
      const count = Math.min(70, Math.round(12 + e.strength * 11));
      emitSparks(e.x, e.y, e.z, count, e.boosted ? 0xfde047 : 0xfb923c, 1.1 + e.strength * 0.42);
      shake = Math.min(0.14, shake + e.strength * 0.018 + (e.boosted ? 0.04 : 0));
      pulseControllers(Math.min(1, 0.3 + e.strength * 0.15), 90);
      break;
    }
    case 'bump':
      audio.bump(e.surface, e.strength);
      if (e.surface !== 'prop') emitSparks(e.x, e.y, e.z, 6 + Math.round(e.strength * 4), 0xffedd5, 0.9);
      break;
    case 'break':
      audio.unstick(e.kind);
      emitSparks(e.x, e.y, e.z, 14, e.kind === 'hotglue' ? 0xf9a8d4 : 0x93c5fd, 1.2);
      shake = Math.min(0.14, shake + 0.03);
      pulseControllers(0.5, 70);
      break;
    case 'jump':
      audio.jump();
      break;
    case 'land':
      audio.land(e.strength);
      emitSparks(e.x, e.y + 0.02, e.z, 8, 0xcbd5e1, 0.7, 0.5);
      break;
    case 'boost':
      audio.boost();
      break;
    case 'fall': {
      audio.fall();
      pulseControllers(0.6, 220);
      if (e.scoredBy) window.setTimeout(() => audio.score(), 380);
      emitSparks(e.x, 0.02, e.z, 34, CAR_COLORS[e.player].hex, 1.5);
      emitSparks(e.x, 0.02, e.z, 14, 0xffffff, 1);
      showFallBanner(e.player, e.scoredBy);
      break;
    }
    case 'floor':
      audio.floor();
      emitSparks(e.x, e.y + 0.03, e.z, 26, 0xfacc15, 1.5);
      break;
    case 'respawn':
      audio.respawn();
      break;
    case 'win':
      if (activeManager) activeManager.startReplayMontage(e.player);
      else audio.win();
      break;
  }
}

const sameInput = (a: CarInput | null, b: CarInput) =>
  a !== null && a.throttle === b.throttle && a.steer === b.steer && a.boost === b.boost;

// Online, model-to-view events arrive through the Croquet view.
onlineHooks.events = (events) => {
  if (activeManager) activeManager.handleOnlineEvents(events);
  else events.forEach(handleEvent);
};

const tmpClearColor = new THREE.Color();
const tmpViewport = new THREE.Vector4();
const tmpScissor = new THREE.Vector4();
const tmpReplayTarget = new THREE.Vector3();
const tmpReplayEye = new THREE.Vector3();

AFRAME.registerComponent('sumo-arena-manager', {
  init(this: any) {
    this.accumulator = 0;
    this.sincePublish = 0;
    this.lastSent = null;
    this.sinceSent = 0;
    this.recorder = new ReplayRecorder();
    this.player = null as ReplayPlayer | null;
    this.pendingEvents = [] as GameEvent[];
    this.simTime = 0;
    this.sampleAccum = 0;
    this.replayTime = 0;
    this.replayShake = 0;
    this.lastPhase = 'idle' as MatchPhase;
    this.lastReplayKey = '';
    this.replayCamera = new THREE.PerspectiveCamera(42, 16 / 9, 0.05, 120);
    this.camTarget = new THREE.Vector3();
    this.camEye = new THREE.Vector3();
    this.camReady = false;
    this.vrRenderTarget = null;
    this.vrScreen = null;

    activeManager = this;
    replayHooks.skip = (immediate) => this.skipReplay(immediate);
    replayHooks.clear = () => this.clearReplay();
    input.attach(window);
    audio.setMuted(!getState().sound);
  },
  remove(this: any) {
    if (activeManager === this) activeManager = null;
    replayHooks.skip = null;
    replayHooks.clear = null;
    this.vrRenderTarget?.dispose?.();
    if (this.vrScreen?.parent) this.vrScreen.parent.remove(this.vrScreen);
  },
  resetRecorder(this: any) {
    this.recorder.reset();
    this.pendingEvents = [];
    this.simTime = 0;
    this.sampleAccum = 0;
  },
  clearReplay(this: any) {
    this.player = null;
    this.lastReplayKey = '';
    this.replayShake = 0;
    this.camReady = false;
    if (this.vrScreen) this.vrScreen.visible = false;
    clearSparkPool(replaySparks);
    this.resetRecorder();
    setReplayState(null);
  },
  cancelReplay(this: any) {
    if (!this.player) return;
    this.player = null;
    this.lastReplayKey = '';
    this.replayShake = 0;
    this.camReady = false;
    if (this.vrScreen) this.vrScreen.visible = false;
    clearSparkPool(replaySparks);
    setReplayState(null);
  },
  finishReplay(this: any) {
    this.cancelReplay();
    audio.win();
  },
  skipReplay(this: any, immediate = false) {
    if (!this.player) return;
    if (!immediate && this.player.elapsedReal < SKIP_GUARD_SECONDS) return;
    this.finishReplay();
  },
  startReplayMontage(this: any, winner: PlayerId) {
    const engine = getEngine();
    const clips = this.recorder.buildMontage(winner);
    if (clips.length === 0) {
      this.cancelReplay();
      audio.win();
      return;
    }
    this.player = new ReplayPlayer(clips, engine.stage.tableScale, prefersReducedMotion(), true);
    this.replayTime = 0;
    this.replayShake = 0;
    this.camReady = false;
    clearSparkPool(replaySparks);
    audio.silenceEngines();
    audio.replayCut();
    this.syncReplayStore();
  },
  syncReplayStore(this: any) {
    if (!this.player || !this.player.active) return;
    const clip = this.player.currentClip;
    if (!clip) return;
    const flash = Math.round(this.player.cutFlash * 20) / 20;
    const key = `${this.player.clipIndex}|${this.player.clipCount}|${clip.kind}|${flash}`;
    if (key === this.lastReplayKey) return;
    this.lastReplayKey = key;
    setReplayState({
      clipIndex: this.player.clipIndex,
      clipCount: this.player.clipCount,
      kind: clip.kind,
      cutFlash: flash,
    });
  },
  handleOnlineEvents(this: any, events: GameEvent[]) {
    const engine = getEngine();
    for (const e of events) {
      if (e.type === 'countdown' && e.value === 3) {
        this.cancelReplay();
        this.resetRecorder();
      }
      if (e.type === 'win') {
        if (this.pendingEvents.length > 0 || engine.phase === 'finished') {
          this.recorder.record(captureReplayFrame(engine, this.simTime, this.pendingEvents));
          this.pendingEvents = [];
        }
        handleEvent(e);
      } else {
        if (engine.phase === 'playing' || engine.phase === 'finishing' || e.type === 'fall' || e.type === 'floor') {
          this.pendingEvents.push(e);
        }
        handleEvent(e);
      }
    }
  },
  handleReplayEvent(this: any, e: GameEvent) {
    switch (e.type) {
      case 'crash': {
        audio.replayCrash(e.strength, e.boosted);
        const count = Math.min(70, Math.round(12 + e.strength * 11));
        emitReplaySparks(e.x, e.y, e.z, count, e.boosted ? 0xfde047 : 0xfb923c, 1.1 + e.strength * 0.42);
        this.replayShake = Math.min(0.11, this.replayShake + e.strength * 0.015 + (e.boosted ? 0.03 : 0));
        break;
      }
      case 'bump':
        audio.replayBump(e.surface, e.strength);
        if (e.surface !== 'prop') emitReplaySparks(e.x, e.y, e.z, 6 + Math.round(e.strength * 4), 0xffedd5, 0.9);
        break;
      case 'break':
        audio.replayUnstick(e.kind);
        emitReplaySparks(e.x, e.y, e.z, 14, e.kind === 'hotglue' ? 0xf9a8d4 : 0x93c5fd, 1.2);
        this.replayShake = Math.min(0.11, this.replayShake + 0.025);
        break;
      case 'land':
        emitReplaySparks(e.x, e.y + 0.02, e.z, 8, 0xcbd5e1, 0.7, 0.5);
        break;
      case 'fall':
        audio.replayFall();
        emitReplaySparks(e.x, 0.02, e.z, 34, CAR_COLORS[e.player].hex, 1.5);
        emitReplaySparks(e.x, 0.02, e.z, 14, 0xffffff, 1);
        break;
      case 'floor':
        audio.floor();
        emitReplaySparks(e.x, e.y + 0.03, e.z, 26, 0xfacc15, 1.5);
        break;
    }
  },
  stepReplay(this: any, dt: number, paused: boolean) {
    if (!this.player) return;
    audio.silenceEngines();
    if (paused) return;
    const res = this.player.step(dt);
    this.replayTime += dt * this.player.timeScale;
    stepSparkPool(replaySparks, dt * this.player.timeScale);
    this.replayShake *= Math.exp(-9 * dt);
    if (res.switchedClip) {
      clearSparkPool(replaySparks);
      this.replayShake = 0;
      this.camReady = false;
      audio.replayCut();
    }
    for (const re of res.events) this.handleReplayEvent(re);
    if (res.finished) {
      this.finishReplay();
      return;
    }
    this.syncReplayStore();
  },
  tick(this: any, _t: number, dtMs: number) {
    const s = getState();
    const dt = Math.min(dtMs / 1000, 0.05);
    const engine = getEngine();

    if (engine.phase === 'countdown' && this.lastPhase !== 'countdown') {
      this.cancelReplay();
      this.resetRecorder();
    }
    this.lastPhase = engine.phase;

    if (isOnline()) {
      // The model steps itself on every browser; this view only sends its own car's input.
      const view = currentView();
      if (this.player && engine.phase !== 'finished') {
        this.cancelReplay();
      }
      if ((engine.phase === 'playing' || engine.phase === 'finishing') && view?.synced) {
        this.simTime += dt;
        this.sampleAccum += dt;
        if (this.sampleAccum >= SAMPLE_INTERVAL || this.pendingEvents.length > 0) {
          this.sampleAccum = 0;
          this.recorder.record(captureReplayFrame(engine, this.simTime, this.pendingEvents));
          this.pendingEvents = [];
        }
      }
      this.stepReplay(dt, s.paused || heldForSettings(s));

      this.sincePublish += dt;
      if (this.sincePublish >= 1 / 20) {
        this.sincePublish = 0;
        publishTelemetry();
      }
      this.sinceSent += dt;
      if (view?.seat && view.synced) {
        const running = !s.paused && s.phase !== 'idle' && s.phase !== 'finished';
        const mine: CarInput = running ? input.read('p1', true) : NO_INPUT;
        // Send on change (at most 30 per second), plus a slow keep-alive.
        if ((!sameInput(this.lastSent, mine) && this.sinceSent >= 1 / 30) || this.sinceSent > 1) {
          view.sendInput(mine);
          this.lastSent = { ...mine };
          this.sinceSent = 0;
        }
      }
      this.updateEngineSounds(engine, Boolean(this.player) || s.paused || s.phase === 'idle');
      return;
    }

    if (this.player) {
      this.stepReplay(dt, s.paused || heldForSettings(s));
      this.sincePublish += dt;
      if (this.sincePublish >= 1 / 20) {
        this.sincePublish = 0;
        publishTelemetry();
      }
      return;
    }

    if (s.paused || heldForSettings(s) || s.phase === 'idle') return;

    this.accumulator += dt;
    const cpu = getCpu();
    const shared = s.mode === 'cpu';
    while (this.accumulator >= FIXED_STEP) {
      this.accumulator -= FIXED_STEP;
      const prevPhase = engine.phase;
      const playing = engine.phase === 'playing' || engine.phase === 'finishing';
      const p1: CarInput = input.read('p1', shared);
      const p2: CarInput = cpu ? (playing ? cpu.update(engine, FIXED_STEP) : NO_INPUT) : input.read('p2');
      engine.step(FIXED_STEP, { p1, p2 });
      const stepEvents = engine.drainEvents();
      let winEvent: Extract<GameEvent, { type: 'win' }> | null = null;
      for (const e of stepEvents) {
        if (e.type === 'win') winEvent = e;
        else {
          if (prevPhase === 'playing' || prevPhase === 'finishing') this.pendingEvents.push(e);
          handleEvent(e);
        }
      }
      if (prevPhase === 'playing' || prevPhase === 'finishing') {
        this.simTime += FIXED_STEP;
        this.sampleAccum += FIXED_STEP;
        if (this.sampleAccum >= SAMPLE_INTERVAL || this.pendingEvents.length > 0 || engine.phase === 'finished') {
          this.sampleAccum = 0;
          this.recorder.record(captureReplayFrame(engine, this.simTime, this.pendingEvents));
          this.pendingEvents = [];
        }
      }
      if (winEvent) handleEvent(winEvent);
    }
    this.updateEngineSounds(engine, Boolean(this.player));

    this.sincePublish += dt;
    if (this.sincePublish >= 1 / 20) {
      this.sincePublish = 0;
      publishTelemetry();
    }
  },
  ensureVrScreen(this: any, sceneEl: any) {
    if (this.vrScreen) return;
    const rt = new THREE.WebGLRenderTarget(1280, 720);
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    this.vrRenderTarget = rt;

    const group = new THREE.Group();
    const bezel = new THREE.Mesh(
      new THREE.PlaneGeometry(2.86, 1.68),
      new THREE.MeshBasicMaterial({ color: 0x090d16, side: THREE.DoubleSide }),
    );
    bezel.position.z = -0.01;
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(2.7, 1.51875),
      new THREE.MeshBasicMaterial({ map: rt.texture, toneMapped: false, side: THREE.DoubleSide }),
    );
    group.add(bezel, screen);
    group.position.set(0, 1.15, 1.2);
    group.rotation.x = (-22 * Math.PI) / 180;
    group.visible = false;
    sceneEl.object3D.add(group);
    this.vrScreen = group;
  },
  tock(this: any, _t: number, dtMs: number) {
    if (!this.player || !this.player.active) {
      if (this.vrScreen) this.vrScreen.visible = false;
      return;
    }
    const sample = this.player.currentSample();
    if (!sample) return;

    const sceneEl = this.el.sceneEl;
    const renderer = sceneEl?.renderer;
    if (!renderer) return;

    const { frame, camera: cam } = sample;
    const dt = Math.min(dtMs / 1000, 0.05);
    const elRad = (cam.elevation * Math.PI) / 180;
    const azRad = (cam.azimuth * Math.PI) / 180;
    tmpReplayTarget.set(cam.targetX, cam.targetY, cam.targetZ);
    tmpReplayEye.set(
      cam.targetX + Math.sin(azRad) * Math.cos(elRad) * cam.distance,
      cam.targetY + Math.sin(elRad) * cam.distance,
      cam.targetZ + Math.cos(azRad) * Math.cos(elRad) * cam.distance,
    );
    if (!this.camReady || cam.cut) {
      this.camTarget.copy(tmpReplayTarget);
      this.camEye.copy(tmpReplayEye);
      this.camReady = true;
    } else {
      const k = 1 - Math.exp(-9 * dt);
      this.camTarget.lerp(tmpReplayTarget, k);
      this.camEye.lerp(tmpReplayEye, k);
    }
    this.replayCamera.position.copy(this.camEye);
    if (this.replayShake > 0.001 && !prefersReducedMotion()) {
      this.replayCamera.position.x += (Math.random() - 0.5) * this.replayShake;
      this.replayCamera.position.y += (Math.random() - 0.5) * this.replayShake;
      this.replayCamera.position.z += (Math.random() - 0.5) * this.replayShake;
    }
    this.replayCamera.lookAt(this.camTarget);

    const arenaComp = sceneEl.querySelector('[tabletop-arena]')?.components['tabletop-arena'];
    const stageComp = sceneEl.querySelector('[stage-builder]')?.components['stage-builder'];
    const sparkComp = sceneEl.querySelector('[spark-burst]')?.components['spark-burst'];
    const vrHudEl = sceneEl.querySelector('[vr-hud]');
    const carComps: { id: PlayerId; comp: any }[] = [];
    for (const el of sceneEl.querySelectorAll('[rc-car-physics]')) {
      const comp = el.components['rc-car-physics'];
      if (comp && (comp.player === 'p1' || comp.player === 'p2')) {
        carComps.push({ id: comp.player as PlayerId, comp });
      }
    }

    const prevClips = renderer.clippingPlanes;
    const prevSceneVisible = sceneEl.object3D.visible;
    const prevAutoClear = renderer.autoClear;
    const prevClearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(tmpClearColor);
    renderer.getViewport(tmpViewport);
    renderer.getScissor(tmpScissor);
    const prevScissorTest = renderer.getScissorTest();
    const prevHudVisible = vrHudEl?.object3D?.visible ?? true;
    const isXr = Boolean(renderer.xr?.isPresenting);
    const fillLightEl = isXr ? sceneEl.querySelector('#fill-light') : null;
    const prevFillIntensity = fillLightEl?.getAttribute('light')?.intensity;

    try {
      sceneEl.object3D.visible = true;
      renderer.clippingPlanes = [];
      arenaComp?.setRoomForced(true);
      stageComp?.applyReplayProps(frame.props);
      for (const { id, comp } of carComps) {
        comp.applyReplayCar(frame.cars[id], frame.designs[id], this.replayTime);
      }
      sparkComp?.setMode(false, true);
      if (vrHudEl?.object3D) vrHudEl.object3D.visible = false;
      if (this.vrScreen) this.vrScreen.visible = false;

      if (isXr) {
        this.ensureVrScreen(sceneEl);
        if (fillLightEl) fillLightEl.setAttribute('light', 'intensity', VR_FILL_LIGHT_INTENSITY);
        const prevXrEnabled = renderer.xr.enabled;
        const prevTarget = renderer.getRenderTarget();
        renderer.xr.enabled = false;
        renderer.setRenderTarget(this.vrRenderTarget);
        this.replayCamera.aspect = 16 / 9;
        this.replayCamera.updateProjectionMatrix();
        renderer.setScissorTest(false);
        renderer.setClearColor(0x0f172a, 1);
        renderer.autoClear = false;
        renderer.clear(true, true, true);
        renderer.render(sceneEl.object3D, this.replayCamera);
        renderer.setRenderTarget(prevTarget);
        renderer.xr.enabled = prevXrEnabled;
      } else {
        const viewportEl = document.getElementById('replay-viewport');
        if (viewportEl) {
          const rect = viewportEl.getBoundingClientRect();
          const canvasRect = renderer.domElement.getBoundingClientRect();
          const scale = canvasRect.width > 0 && Math.abs(tmpViewport.z - canvasRect.width) > 4 ? tmpViewport.z / canvasRect.width : 1;
          const vx = (rect.left - canvasRect.left) * scale;
          const vy = (canvasRect.bottom - rect.bottom) * scale;
          const vw = rect.width * scale;
          const vh = rect.height * scale;
          if (vw > 2 && vh > 2) {
            this.replayCamera.aspect = vw / vh;
            this.replayCamera.updateProjectionMatrix();
            renderer.setScissorTest(true);
            renderer.setViewport(vx, vy, vw, vh);
            renderer.setScissor(vx, vy, vw, vh);
            renderer.setClearColor(0x0f172a, 1);
            renderer.autoClear = false;
            renderer.clear(true, true, true);
            renderer.render(sceneEl.object3D, this.replayCamera);
          }
        }
      }
    } finally {
      if (fillLightEl && prevFillIntensity !== undefined) fillLightEl.setAttribute('light', 'intensity', prevFillIntensity);
      renderer.setScissorTest(prevScissorTest);
      renderer.setViewport(tmpViewport);
      renderer.setScissor(tmpScissor);
      renderer.setClearColor(tmpClearColor, prevClearAlpha);
      renderer.autoClear = prevAutoClear;
      renderer.clippingPlanes = prevClips;
      sceneEl.object3D.visible = prevSceneVisible;
      arenaComp?.setRoomForced(false);
      stageComp?.restoreLiveProps();
      for (const { comp } of carComps) comp.restoreLiveCar();
      sparkComp?.setMode(true, false);
      if (vrHudEl?.object3D) vrHudEl.object3D.visible = prevHudVisible;
      if (this.vrScreen) this.vrScreen.visible = Boolean(isXr && this.player?.active);
    }
  },
  updateEngineSounds(this: any, engine: ReturnType<typeof getEngine>, silent: boolean) {
    for (const id of ['p1', 'p2'] as PlayerId[]) {
      const car = engine.cars[id];
      const speed = Math.min(1, Math.hypot(car.vx, car.vz) / MAX_BOOST_SPEED);
      const live = !silent && car.status === 'driving' && engine.phase !== 'finished' && engine.phase !== 'countdown';
      audio.updateEngine(id, speed, car.boosting, live);
    }
  },
});



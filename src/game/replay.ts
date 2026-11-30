import type { CarDesign } from './bodyParts';
import { tableHalfX, tableHalfZ } from './constants';
import type { GameEngine } from './engine';
import type { Pose } from './physics';
import type { CarStatus, GameEvent, PlayerId } from './types';

export type ReplayClipKind = 'part-break' | 'heavy-crash' | 'decisive';

export type ReplayPose = Pose;

export interface ReplayPartPose {
  partId: string;
  attached: boolean;
  pose: ReplayPose;
}

export interface ReplayCarSnapshot {
  pose: ReplayPose;
  steer: number;
  wheelSpin: number;
  boosting: boolean;
  status: CarStatus;
  invulnerable: boolean;
  spawnX: number;
  spawnZ: number;
  parts: ReplayPartPose[];
  brokenBonds: string[];
}

export interface ReplayFrame {
  t: number;
  designs: Record<PlayerId, CarDesign | null>;
  cars: Record<PlayerId, ReplayCarSnapshot>;
  props: ReplayPose[];
  events: GameEvent[];
}

export interface ReplayClip {
  kind: ReplayClipKind;
  frames: ReplayFrame[];
  startTime: number;
  endTime: number;
  focusTime: number;
  focusPlayer: PlayerId | null;
  focusPoint: { x: number; y: number; z: number };
  score: number;
}

export interface ReplayStatus {
  clipIndex: number;
  clipCount: number;
  kind: ReplayClipKind;
  cutFlash: number;
}

export interface ReplayCameraPose {
  targetX: number;
  targetY: number;
  targetZ: number;
  distance: number;
  elevation: number;
  azimuth: number;
  cut: boolean;
}

export const LIVE_BUFFER_SECONDS = 3.5;
export const SAMPLE_INTERVAL = 1 / 60;
export const HEAVY_CRASH_STRENGTH = 3.0;
export const HEAVY_CRASH_BOOST_STRENGTH = 2.2;
export const HIGHLIGHT_PRE_ROLL = 0.35;
export const HIGHLIGHT_POST_ROLL = 0.55;
export const HIGHLIGHT_MERGE_GAP = 0.8;
export const HIGHLIGHT_MAX_DURATION = 1.4;
export const MAX_HIGHLIGHT_CLIPS = 3;
export const DECISIVE_LOOKBACK = 2.2;
export const DECISIVE_HIT_PRE_ROLL = 0.45;
export const DECISIVE_FALL_PRE_ROLL = 1.4;
export const DECISIVE_POST_ROLL = 0.45;
export const DECISIVE_OVERLAP_MARGIN = 0.4;

const MAX_CANDIDATES = 24;
const SNAP_DISTANCE = 0.8;
const PART_SNAP_DISTANCE = 1.0;
const CUT_FLASH_DURATION = 0.14;
const REPLAYABLE_EVENTS = new Set<GameEvent['type']>(['crash', 'bump', 'break', 'boost', 'jump', 'land', 'fall', 'floor']);

const PLAYERS: PlayerId[] = ['p1', 'p2'];

const copyPose = (p: Pose): ReplayPose => ({
  x: p.x,
  y: p.y,
  z: p.z,
  qx: p.qx,
  qy: p.qy,
  qz: p.qz,
  qw: p.qw,
});

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

function slerpQuat(a: ReplayPose, b: ReplayPose, t: number): Pick<ReplayPose, 'qx' | 'qy' | 'qz' | 'qw'> {
  let bx = b.qx;
  let by = b.qy;
  let bz = b.qz;
  let bw = b.qw;
  let dot = a.qx * bx + a.qy * by + a.qz * bz + a.qw * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let qx: number;
  let qy: number;
  let qz: number;
  let qw: number;
  if (dot > 0.9995) {
    qx = lerp(a.qx, bx, t);
    qy = lerp(a.qy, by, t);
    qz = lerp(a.qz, bz, t);
    qw = lerp(a.qw, bw, t);
  } else {
    const theta0 = Math.acos(clamp(dot, -1, 1));
    const theta = theta0 * t;
    const sinTheta = Math.sin(theta);
    const sinTheta0 = Math.sin(theta0);
    const s0 = Math.cos(theta) - (dot * sinTheta) / sinTheta0;
    const s1 = sinTheta / sinTheta0;
    qx = s0 * a.qx + s1 * bx;
    qy = s0 * a.qy + s1 * by;
    qz = s0 * a.qz + s1 * bz;
    qw = s0 * a.qw + s1 * bw;
  }
  const len = Math.hypot(qx, qy, qz, qw) || 1;
  return { qx: qx / len, qy: qy / len, qz: qz / len, qw: qw / len };
}

function interpolatePose(a: ReplayPose, b: ReplayPose, t: number): ReplayPose {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
    ...slerpQuat(a, b, t),
  };
}

/** Captures a lightweight snapshot of the simulation at time `t` for replay recording. */
export function captureReplayFrame(engine: GameEngine, t: number, events: readonly GameEvent[]): ReplayFrame {
  const carSnap = (id: PlayerId): ReplayCarSnapshot => {
    const car = engine.cars[id];
    const brokenBonds: string[] = [];
    for (const j of engine.physics.joints) {
      if (j.owner === id && j.broken) brokenBonds.push(`${j.a}|${j.b}`);
    }
    return {
      pose: copyPose(car),
      steer: car.steer,
      wheelSpin: car.wheelSpin,
      boosting: car.boosting,
      status: car.status,
      invulnerable: car.invulnerable > 0,
      spawnX: car.spawnX,
      spawnZ: car.spawnZ,
      parts: engine.partPoses(id).map((p) => ({
        partId: p.partId,
        attached: p.attached,
        pose: copyPose(p.pose),
      })),
      brokenBonds,
    };
  };

  return {
    t,
    designs: { p1: engine.designs.p1, p2: engine.designs.p2 },
    cars: { p1: carSnap('p1'), p2: carSnap('p2') },
    props: engine.props.map((p) => copyPose(p)),
    events: events.slice(),
  };
}

interface PendingHighlight {
  kind: 'part-break' | 'heavy-crash';
  frames: ReplayFrame[];
  startTime: number;
  endTime: number;
  lastTriggerTime: number;
  focusTime: number;
  focusPlayer: PlayerId | null;
  focusPoint: { x: number; y: number; z: number };
  maxCrashStrength: number;
  boosted: boolean;
  detachedCount: number;
}

/**
 * Two-stage recorder: keeps a rolling 3.5s live buffer for the decisive moment while
 * extracting compact highlight clips whenever parts detach or heavy collisions occur.
 */
export class ReplayRecorder {
  private rolling: ReplayFrame[] = [];
  private candidates: ReplayClip[] = [];
  private pending: PendingHighlight | null = null;
  private prevFrame: ReplayFrame | null = null;

  reset() {
    this.rolling = [];
    this.candidates = [];
    this.pending = null;
    this.prevFrame = null;
  }

  record(frame: ReplayFrame) {
    this.rolling.push(frame);
    const cutoff = frame.t - LIVE_BUFFER_SECONDS;
    while (this.rolling.length > 2 && this.rolling[1].t < cutoff) {
      this.rolling.shift();
    }

    const trigger = this.detectTrigger(frame);

    if (this.pending) {
      this.pending.frames.push(frame);
      if (trigger && frame.t - this.pending.lastTriggerTime <= HIGHLIGHT_MERGE_GAP && frame.t - this.pending.startTime < HIGHLIGHT_MAX_DURATION) {
        this.mergePending(this.pending, frame, trigger);
      }
      if (frame.t >= this.pending.endTime) {
        this.finalizePending();
      }
    } else if (trigger) {
      const preStart = frame.t - HIGHLIGHT_PRE_ROLL;
      const frames = this.sliceRolling(preStart, frame.t);
      if (frames.length === 0 || frames[frames.length - 1] !== frame) frames.push(frame);
      this.pending = {
        kind: trigger.detachedCount > 0 ? 'part-break' : 'heavy-crash',
        frames,
        startTime: frames[0].t,
        endTime: frame.t + HIGHLIGHT_POST_ROLL,
        lastTriggerTime: frame.t,
        focusTime: frame.t,
        focusPlayer: trigger.detachedPlayer,
        focusPoint: trigger.point,
        maxCrashStrength: trigger.crashStrength,
        boosted: trigger.boosted,
        detachedCount: trigger.detachedCount,
      };
    }

    this.prevFrame = frame;
  }

  private detectTrigger(frame: ReplayFrame) {
    let detachedCount = 0;
    let detachedPlayer: PlayerId | null = null;
    let dx = 0;
    let dy = 0;
    let dz = 0;

    if (this.prevFrame) {
      for (const id of PLAYERS) {
        const curCar = frame.cars[id];
        const prevCar = this.prevFrame.cars[id];
        if (frame.designs[id] !== this.prevFrame.designs[id]) continue;
        if (curCar.status !== 'driving' && prevCar.status !== 'driving') continue;

        const prevAttached = new Map<string, boolean>();
        for (const p of prevCar.parts) prevAttached.set(p.partId, p.attached);

        for (const p of curCar.parts) {
          if (prevAttached.get(p.partId) === true && !p.attached) {
            detachedCount++;
            detachedPlayer ??= id;
            dx += p.pose.x;
            dy += p.pose.y;
            dz += p.pose.z;
          }
        }
      }
    }

    let crashStrength = 0;
    let boosted = false;
    let crashPoint: { x: number; y: number; z: number } | null = null;
    for (const e of frame.events) {
      if (e.type !== 'crash') continue;
      if (e.strength >= HEAVY_CRASH_STRENGTH || (e.boosted && e.strength >= HEAVY_CRASH_BOOST_STRENGTH)) {
        if (e.strength > crashStrength) {
          crashStrength = e.strength;
          boosted = e.boosted;
          crashPoint = { x: e.x, y: e.y, z: e.z };
        }
      }
    }

    if (detachedCount === 0 && crashStrength === 0) return null;

    const point =
      detachedCount > 0
        ? { x: dx / detachedCount, y: dy / detachedCount, z: dz / detachedCount }
        : crashPoint ?? {
            x: (frame.cars.p1.pose.x + frame.cars.p2.pose.x) * 0.5,
            y: (frame.cars.p1.pose.y + frame.cars.p2.pose.y) * 0.5,
            z: (frame.cars.p1.pose.z + frame.cars.p2.pose.z) * 0.5,
          };

    return { detachedCount, detachedPlayer, crashStrength, boosted, point };
  }

  private mergePending(
    pending: PendingHighlight,
    frame: ReplayFrame,
    trigger: NonNullable<ReturnType<ReplayRecorder['detectTrigger']>>,
  ) {
    pending.endTime = Math.min(pending.startTime + HIGHLIGHT_MAX_DURATION, frame.t + HIGHLIGHT_POST_ROLL);
    pending.lastTriggerTime = frame.t;

    if (trigger.detachedCount > 0) {
      const wasCrashOnly = pending.detachedCount === 0;
      pending.kind = 'part-break';
      pending.detachedCount += trigger.detachedCount;
      if (wasCrashOnly || trigger.detachedCount >= 1) {
        pending.focusTime = frame.t;
        pending.focusPlayer = trigger.detachedPlayer ?? pending.focusPlayer;
        pending.focusPoint = trigger.point;
      }
    }
    if (trigger.crashStrength > pending.maxCrashStrength) {
      pending.maxCrashStrength = trigger.crashStrength;
      if (pending.detachedCount === 0) {
        pending.focusTime = frame.t;
        pending.focusPoint = trigger.point;
      }
    }
    if (trigger.boosted) pending.boosted = true;
  }

  private finalizePending() {
    if (!this.pending) return;
    const p = this.pending;
    this.pending = null;
    if (p.frames.length < 2) return;
    const score = p.maxCrashStrength + (p.boosted ? 1.2 : 0) + p.detachedCount * 2.8;
    const clip: ReplayClip = {
      kind: p.kind,
      frames: p.frames,
      startTime: p.frames[0].t,
      endTime: p.frames[p.frames.length - 1].t,
      focusTime: p.focusTime,
      focusPlayer: p.focusPlayer,
      focusPoint: p.focusPoint,
      score,
    };
    this.candidates.push(clip);
    if (this.candidates.length > MAX_CANDIDATES) {
      let lowestIdx = 0;
      for (let i = 1; i < this.candidates.length; i++) {
        if (this.candidates[i].score < this.candidates[lowestIdx].score) lowestIdx = i;
      }
      this.candidates.splice(lowestIdx, 1);
    }
  }

  private sliceRolling(startTime: number, endTime: number): ReplayFrame[] {
    if (this.rolling.length === 0) return [];
    let startIdx = 0;
    for (let i = 0; i < this.rolling.length; i++) {
      if (this.rolling[i].t >= startTime) {
        startIdx = Math.max(0, i - 1);
        break;
      }
      startIdx = i;
    }
    let endIdx = this.rolling.length - 1;
    for (let i = startIdx; i < this.rolling.length; i++) {
      endIdx = i;
      if (this.rolling[i].t >= endTime) break;
    }
    return this.rolling.slice(startIdx, endIdx + 1);
  }

  /** Builds the montage playlist: up to 3 chronological highlights followed by the decisive finish. */
  buildMontage(winner: PlayerId | null): ReplayClip[] {
    this.finalizePending();
    if (this.rolling.length < 2) return [];

    const firstT = this.rolling[0].t;
    const lastT = this.rolling[this.rolling.length - 1].t;

    let fallEvent: Extract<GameEvent, { type: 'fall' }> | null = null;
    let tFall = lastT;
    for (let i = this.rolling.length - 1; i >= 0; i--) {
      const f = this.rolling[i];
      for (let j = f.events.length - 1; j >= 0; j--) {
        const e = f.events[j];
        if (e.type === 'fall') {
          if (!fallEvent || (winner && e.scoredBy === winner && fallEvent.scoredBy !== winner)) {
            fallEvent = e;
            tFall = f.t;
            if (!winner || e.scoredBy === winner) break;
          }
        }
      }
      if (fallEvent && (!winner || fallEvent.scoredBy === winner)) break;
    }

    const loser: PlayerId = fallEvent?.player ?? (winner === 'p1' ? 'p2' : 'p1');

    let tHit: number | null = null;
    let hitPoint: { x: number; y: number; z: number } | null = null;
    const lookbackStart = tFall - DECISIVE_LOOKBACK;
    for (let i = this.rolling.length - 1; i >= 0; i--) {
      const f = this.rolling[i];
      if (f.t > tFall) continue;
      if (f.t < lookbackStart) break;
      for (let j = f.events.length - 1; j >= 0; j--) {
        const e = f.events[j];
        if (e.type === 'crash' || e.type === 'break' || e.type === 'bump') {
          tHit = f.t;
          hitPoint = { x: e.x, y: e.y, z: e.z };
          break;
        }
      }
      if (tHit !== null) break;
    }

    const startTime = tHit !== null ? Math.max(firstT, tHit - DECISIVE_HIT_PRE_ROLL) : Math.max(firstT, tFall - DECISIVE_FALL_PRE_ROLL);
    const endTime = Math.min(lastT, tFall + DECISIVE_POST_ROLL);
    const decisiveFrames = this.sliceRolling(startTime, endTime);
    if (decisiveFrames.length < 2) return [];

    const loserPose = decisiveFrames[decisiveFrames.length - 1].cars[loser].pose;
    const decisiveClip: ReplayClip = {
      kind: 'decisive',
      frames: decisiveFrames,
      startTime: decisiveFrames[0].t,
      endTime: decisiveFrames[decisiveFrames.length - 1].t,
      focusTime: tHit ?? tFall,
      focusPlayer: loser,
      focusPoint: hitPoint ?? (fallEvent ? { x: fallEvent.x, y: fallEvent.y, z: fallEvent.z } : { x: loserPose.x, y: loserPose.y, z: loserPose.z }),
      score: Infinity,
    };

    const marginStart = decisiveClip.startTime - DECISIVE_OVERLAP_MARGIN;
    const marginEnd = decisiveClip.endTime + DECISIVE_OVERLAP_MARGIN;
    const nonOverlapping = this.candidates.filter((c) => c.endTime < marginStart || c.startTime > marginEnd);

    const selected = nonOverlapping
      .slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_HIGHLIGHT_CLIPS)
      .sort((a, b) => a.startTime - b.startTime);

    return [...selected, decisiveClip];
  }
}

/** Smoothly varies playback rate: 0.55x approach -> 0.22x peak slow-mo -> ~0.46x follow-through. */
export function speedAt(clip: ReplayClip, t: number): number {
  const peakStart = clip.focusTime - (clip.kind === 'decisive' ? 0.12 : 0.15);
  const peakEnd = clip.kind === 'decisive' ? Math.max(peakStart + 0.15, clip.endTime - 0.15) : clip.focusTime + 0.4;
  const followSpeed = clip.kind === 'decisive' ? 0.45 : 0.48;
  const blend = 0.12;

  if (t < peakStart - blend) return 0.55;
  if (t < peakStart) return lerp(0.55, 0.22, smoothstep((t - (peakStart - blend)) / blend));
  if (t <= peakEnd) return 0.22;
  if (t < peakEnd + blend) return lerp(0.22, followSpeed, smoothstep((t - peakEnd) / blend));
  return followSpeed;
}

function sampleCar(a: ReplayCarSnapshot, b: ReplayCarSnapshot, alpha: number): ReplayCarSnapshot {
  const dist = Math.hypot(b.pose.x - a.pose.x, b.pose.y - a.pose.y, b.pose.z - a.pose.z);
  const snap = dist > SNAP_DISTANCE || (a.status !== b.status && b.status === 'respawning');
  const ref = alpha < 0.5 ? a : b;
  const pose = snap ? copyPose(ref.pose) : interpolatePose(a.pose, b.pose, alpha);

  const bParts = new Map<string, ReplayPartPose>();
  for (const p of b.parts) bParts.set(p.partId, p);

  const parts: ReplayPartPose[] = a.parts.map((pa) => {
    const pb = bParts.get(pa.partId);
    if (!pb) return { partId: pa.partId, attached: pa.attached, pose: copyPose(pa.pose) };
    if (!pa.attached && !pb.attached) {
      const pDist = Math.hypot(pb.pose.x - pa.pose.x, pb.pose.y - pa.pose.y, pb.pose.z - pa.pose.z);
      return {
        partId: pa.partId,
        attached: false,
        pose: pDist > PART_SNAP_DISTANCE ? copyPose(alpha < 0.5 ? pa.pose : pb.pose) : interpolatePose(pa.pose, pb.pose, alpha),
      };
    }
    const chosen = alpha < 0.5 ? pa : pb;
    return { partId: chosen.partId, attached: chosen.attached, pose: copyPose(chosen.pose) };
  });

  return {
    pose,
    steer: snap ? ref.steer : lerp(a.steer, b.steer, alpha),
    wheelSpin: snap ? ref.wheelSpin : lerp(a.wheelSpin, b.wheelSpin, alpha),
    boosting: ref.boosting,
    status: ref.status,
    invulnerable: ref.invulnerable,
    spawnX: ref.spawnX,
    spawnZ: ref.spawnZ,
    parts,
    brokenBonds: ref.brokenBonds.slice(),
  };
}

/** Samples an interpolated `ReplayFrame` at simulation timestamp `t`. */
export function sampleClipFrame(clip: ReplayClip, t: number): ReplayFrame {
  const frames = clip.frames;
  if (frames.length === 1 || t <= frames[0].t) return frames[0];
  const last = frames[frames.length - 1];
  if (t >= last.t) return last;

  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = frames[lo];
  const b = frames[hi];
  const span = b.t - a.t;
  const alpha = span > 1e-6 ? clamp((t - a.t) / span, 0, 1) : 0;
  const ref = alpha < 0.5 ? a : b;

  return {
    t,
    designs: ref.designs,
    cars: {
      p1: sampleCar(a.cars.p1, b.cars.p1, alpha),
      p2: sampleCar(a.cars.p2, b.cars.p2, alpha),
    },
    props: a.props.map((pa, i) => {
      const pb = b.props[i];
      if (!pb) return copyPose(pa);
      const dist = Math.hypot(pb.x - pa.x, pb.y - pa.y, pb.z - pa.z);
      return dist > SNAP_DISTANCE ? copyPose(alpha < 0.5 ? pa : pb) : interpolatePose(pa, pb, alpha);
    }),
    events: [],
  };
}

function computeReplayCamera(
  clip: ReplayClip,
  frame: ReplayFrame,
  progress: number,
  elapsedInClip: number,
  reducedMotion: boolean,
  tableScale: number,
  cut: boolean,
): ReplayCameraPose {
  const p1 = frame.cars.p1.pose;
  const p2 = frame.cars.p2.pose;
  const midX = (p1.x + p2.x) * 0.5;
  const midY = (p1.y + p2.y) * 0.5;
  const midZ = (p1.z + p2.z) * 0.5;

  const halfX = tableHalfX({ tableScale }) + 0.6;
  const halfZ = tableHalfZ({ tableScale }) + 0.6;
  const baseAzimuth = clamp(clip.focusPoint.x * -10, -25, 25);

  if (clip.kind === 'part-break') {
    const focusCar = clip.focusPlayer ? frame.cars[clip.focusPlayer] : frame.cars.p1;
    let dx = 0;
    let dy = 0;
    let dz = 0;
    let detached = 0;
    for (const part of focusCar.parts) {
      if (!part.attached) {
        dx += part.pose.x;
        dy += part.pose.y;
        dz += part.pose.z;
        detached++;
      }
    }
    const tx = detached > 0 ? lerp(focusCar.pose.x, dx / detached, 0.35) : focusCar.pose.x;
    const ty = detached > 0 ? lerp(focusCar.pose.y, dy / detached, 0.35) : focusCar.pose.y;
    const tz = detached > 0 ? lerp(focusCar.pose.z, dz / detached, 0.35) : focusCar.pose.z;

    return {
      targetX: clamp(tx, -halfX, halfX),
      targetY: clamp(ty + 0.08, -1.2, 1.2),
      targetZ: clamp(tz, -halfZ, halfZ),
      distance: 2.7 * Math.max(1, Math.sqrt(tableScale)),
      elevation: 23,
      azimuth: baseAzimuth + (reducedMotion ? 0 : elapsedInClip * 10),
      cut,
    };
  }

  if (clip.kind === 'heavy-crash') {
    return {
      targetX: clamp(lerp(midX, clip.focusPoint.x, 0.35), -halfX, halfX),
      targetY: clamp(lerp(midY, clip.focusPoint.y, 0.35) + 0.08, -1.2, 1.2),
      targetZ: clamp(lerp(midZ, clip.focusPoint.z, 0.35), -halfZ, halfZ),
      distance: 2.95 * Math.max(1, Math.sqrt(tableScale)),
      elevation: 21,
      azimuth: baseAzimuth + (reducedMotion ? 0 : elapsedInClip * 12),
      cut,
    };
  }

  // Decisive: blend from midpoint of both cars toward the falling loser.
  const loserPose = clip.focusPlayer ? frame.cars[clip.focusPlayer].pose : p2;
  const follow = smoothstep((progress - 0.25) / 0.6);
  return {
    targetX: clamp(lerp(midX, loserPose.x, follow * 0.8), -halfX, halfX),
    targetY: clamp(lerp(midY, loserPose.y, follow * 0.8) + 0.05, -1.6, 1.2),
    targetZ: clamp(lerp(midZ, loserPose.z, follow * 0.8), -halfZ, halfZ),
    distance: 3.45 * Math.max(1, Math.sqrt(tableScale)),
    elevation: 25,
    azimuth: baseAzimuth + (reducedMotion ? 0 : elapsedInClip * 12),
    cut,
  };
}

export interface ReplayStepResult {
  frame: ReplayFrame | null;
  events: GameEvent[];
  switchedClip: boolean;
  finished: boolean;
  camera: ReplayCameraPose | null;
}

/** Drives playback of a highlight montage across one or more `ReplayClip`s. */
export class ReplayPlayer {
  readonly clips: ReplayClip[];
  readonly tableScale: number;
  readonly reducedMotion: boolean;
  /** When true, the montage wraps back to the first clip instead of finishing (exit via skip). */
  readonly loop: boolean;
  clipIndex = 0;
  /** Number of times the montage has wrapped back to the first clip. */
  loopCount = 0;
  elapsedReal = 0;
  timeScale = 0.55;
  cutFlash = 1;

  private cursor = 0;
  private clipElapsedReal = 0;
  private emittedUpTo = -Infinity;
  private finished = false;
  private pendingCut = true;

  constructor(clips: ReplayClip[], tableScale = 1, reducedMotion = false, loop = false) {
    this.clips = clips;
    this.tableScale = tableScale;
    this.reducedMotion = reducedMotion;
    this.loop = loop;
    if (clips.length === 0) {
      this.finished = true;
      this.cutFlash = 0;
    } else {
      this.cursor = clips[0].startTime;
      this.emittedUpTo = clips[0].startTime - 1e-6;
      this.cutFlash = reducedMotion ? 0 : 1;
    }
  }

  get active() {
    return !this.finished && this.clipIndex < this.clips.length;
  }

  get clipCount() {
    return this.clips.length;
  }

  get currentClip(): ReplayClip | null {
    return this.clips[this.clipIndex] ?? null;
  }

  currentSample(): { frame: ReplayFrame; camera: ReplayCameraPose } | null {
    const clip = this.currentClip;
    if (!clip || this.finished) return null;
    const frame = sampleClipFrame(clip, this.cursor);
    const span = Math.max(1e-4, clip.endTime - clip.startTime);
    const progress = clamp((this.cursor - clip.startTime) / span, 0, 1);
    const camera = computeReplayCamera(clip, frame, progress, this.clipElapsedReal, this.reducedMotion, this.tableScale, this.pendingCut);
    return { frame, camera };
  }

  step(dtReal: number): ReplayStepResult {
    if (!this.active) {
      return { frame: null, events: [], switchedClip: false, finished: true, camera: null };
    }
    const clip = this.clips[this.clipIndex];
    const dt = Math.max(0, dtReal);
    this.elapsedReal += dt;
    this.clipElapsedReal += dt;
    this.cutFlash = this.reducedMotion ? 0 : Math.max(0, this.cutFlash - dt / CUT_FLASH_DURATION);

    this.timeScale = speedAt(clip, this.cursor);
    this.cursor += dt * this.timeScale;

    const events: GameEvent[] = [];
    for (const f of clip.frames) {
      if (f.t > this.emittedUpTo && f.t <= this.cursor) {
        for (const e of f.events) {
          if (REPLAYABLE_EVENTS.has(e.type)) events.push(e);
        }
      }
    }
    this.emittedUpTo = Math.max(this.emittedUpTo, this.cursor);

    let switchedClip = false;
    if (this.cursor >= clip.endTime) {
      const hasNext = this.clipIndex + 1 < this.clips.length;
      if (hasNext || this.loop) {
        if (hasNext) {
          this.clipIndex++;
        } else {
          this.clipIndex = 0;
          this.loopCount++;
        }
        const next = this.clips[this.clipIndex];
        this.cursor = next.startTime;
        this.clipElapsedReal = 0;
        this.emittedUpTo = next.startTime - 1e-6;
        this.cutFlash = this.reducedMotion ? 0 : 1;
        this.pendingCut = true;
        switchedClip = true;
      } else {
        this.cursor = clip.endTime;
        this.finished = true;
        return { frame: null, events, switchedClip: false, finished: true, camera: null };
      }
    }

    const activeClip = this.clips[this.clipIndex];
    const frame = sampleClipFrame(activeClip, this.cursor);
    const span = Math.max(1e-4, activeClip.endTime - activeClip.startTime);
    const progress = clamp((this.cursor - activeClip.startTime) / span, 0, 1);
    const camera = computeReplayCamera(activeClip, frame, progress, this.clipElapsedReal, this.reducedMotion, this.tableScale, this.pendingCut);
    this.pendingCut = false;

    return { frame, events, switchedClip, finished: false, camera };
  }
}

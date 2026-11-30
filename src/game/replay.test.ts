import { beforeAll, describe, expect, it } from 'vitest';
import type { CarDesign } from './bodyParts';
import { FIXED_STEP, TABLE_HALF_X } from './constants';
import { GameEngine } from './engine';
import { initPhysics } from './physics';
import {
  HEAVY_CRASH_BOOST_STRENGTH,
  HEAVY_CRASH_STRENGTH,
  LIVE_BUFFER_SECONDS,
  ReplayPlayer,
  ReplayRecorder,
  SAMPLE_INTERVAL,
  captureReplayFrame,
  speedAt,
  type ReplayFrame,
  type ReplayPartPose,
  type ReplayPose,
} from './replay';
import type { CarStatus, GameEvent, PlayerId } from './types';

beforeAll(async () => {
  await initPhysics();
});

const DT = 1 / 60;
const BASE_POSE: ReplayPose = { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
const DESIGN_A: CarDesign = {
  pieces: [{ id: 'wing', kind: 'ruler', x: 0, y: 0.2, z: 0, rot: [0, 0, 0, 1], adhesive: 'hotglue' }],
  joints: [{ a: 'base', b: 'wing', kind: 'hotglue' }],
};

function makeFrame(
  t: number,
  options: {
    p1x?: number;
    p2x?: number;
    p1Status?: CarStatus;
    p2Status?: CarStatus;
    p1Attached?: boolean;
    p2Attached?: boolean;
    p1Pose?: Partial<ReplayPose>;
    p2Pose?: Partial<ReplayPose>;
    p1PartPose?: Partial<ReplayPose>;
    events?: GameEvent[];
    designs?: Record<PlayerId, CarDesign | null>;
  } = {},
): ReplayFrame {
  const p1Attached = options.p1Attached ?? true;
  const p2Attached = options.p2Attached ?? true;
  const part = (partId: string, attached: boolean, override?: Partial<ReplayPose>): ReplayPartPose => ({
    partId,
    attached,
    pose: { ...BASE_POSE, ...override },
  });
  return {
    t,
    designs: options.designs ?? { p1: DESIGN_A, p2: DESIGN_A },
    cars: {
      p1: {
        pose: { ...BASE_POSE, x: options.p1x ?? -0.5, ...options.p1Pose },
        steer: 0,
        wheelSpin: t * 5,
        boosting: false,
        status: options.p1Status ?? 'driving',
        invulnerable: false,
        spawnX: -0.9,
        spawnZ: 0,
        parts: [part('wing', p1Attached, options.p1PartPose)],
        brokenBonds: p1Attached ? [] : ['chassis|wing'],
      },
      p2: {
        pose: { ...BASE_POSE, x: options.p2x ?? 0.5, ...options.p2Pose },
        steer: 0,
        wheelSpin: t * 5,
        boosting: false,
        status: options.p2Status ?? 'driving',
        invulnerable: false,
        spawnX: 0.9,
        spawnZ: 0,
        parts: [part('wing', p2Attached)],
        brokenBonds: p2Attached ? [] : ['chassis|wing'],
      },
    },
    props: [{ ...BASE_POSE, x: 0.2, z: 0.3 }],
    events: options.events ?? [],
  };
}

function recordRange(
  recorder: ReplayRecorder,
  from: number,
  to: number,
  build: (t: number, step: number) => ReplayFrame = (t) => makeFrame(t),
) {
  let step = 0;
  for (let t = from; t <= to + 1e-6; t += DT) {
    recorder.record(build(Number(t.toFixed(4)), step++));
  }
}

describe('ReplayRecorder', () => {
  it('returns only the decisive clip when no highlights occurred', () => {
    const rec = new ReplayRecorder();
    recordRange(rec, 0, 6, (t) => {
      const events: GameEvent[] = [];
      if (Math.abs(t - 4.4) < DT * 0.5) events.push({ type: 'crash', x: 1.8, y: 0.1, z: 0, strength: 1.4, boosted: false });
      if (Math.abs(t - 5.0) < DT * 0.5) events.push({ type: 'fall', player: 'p2', x: 2.5, y: 0, z: 0, scoredBy: 'p1' });
      return makeFrame(t, { events });
    });

    const clips = rec.buildMontage('p1');
    expect(clips).toHaveLength(1);
    expect(clips[0].kind).toBe('decisive');
    expect(clips[0].startTime).toBeLessThan(4.1);
    expect(clips[0].endTime).toBeGreaterThan(5.35);
    expect(clips[0].frames[0].t).toBeGreaterThanOrEqual(6 - LIVE_BUFFER_SECONDS - 0.1);
  });

  it('ignores break events when all parts remain attached, but captures actual detachment even 15s before the finish', () => {
    const rec = new ReplayRecorder();
    recordRange(rec, 0, 20, (t) => {
      const events: GameEvent[] = [];
      // At t = 1.5, glue breaks partially while still attached -> should NOT trigger part-break clip.
      if (Math.abs(t - 1.5) < DT * 0.5) events.push({ type: 'break', player: 'p1', x: 0, y: 0.2, z: 0, kind: 'hotglue' });
      // At t = 4.0, p1's wing actually detaches -> MUST trigger part-break clip and survive until t = 20.
      const detached = t >= 4.0;
      if (Math.abs(t - 4.0) < DT * 0.5) events.push({ type: 'break', player: 'p1', x: 0, y: 0.2, z: 0, kind: 'superglue' });
      if (Math.abs(t - 19.0) < DT * 0.5) events.push({ type: 'fall', player: 'p2', x: 2.5, y: 0, z: 0, scoredBy: 'p1' });
      return makeFrame(t, { p1Attached: !detached, events });
    });

    const clips = rec.buildMontage('p1');
    expect(clips.map((c) => c.kind)).toEqual(['part-break', 'decisive']);
    expect(clips[0].focusTime).toBeCloseTo(4.0, 1);
    expect(clips[0].startTime).toBeLessThanOrEqual(3.7);
    expect(clips[0].endTime).toBeGreaterThanOrEqual(4.5);
  });

  it('does not trigger mid-match part-break when parts detach while a car is already falling', () => {
    const rec = new ReplayRecorder();
    recordRange(rec, 0, 5, (t) => {
      const falling = t >= 2.0 && t < 3.0;
      const detached = t >= 2.5;
      const events: GameEvent[] = [];
      if (Math.abs(t - 4.4) < DT * 0.5) events.push({ type: 'fall', player: 'p2', x: 2.5, y: 0, z: 0, scoredBy: 'p1' });
      return makeFrame(t, { p1Status: falling ? 'falling' : 'driving', p1Attached: !detached, events });
    });

    const clips = rec.buildMontage('p1');
    expect(clips.map((c) => c.kind)).toEqual(['decisive']);
  });

  it('captures heavy collisions (unboosted >= 3.0 or boosted >= 2.2) and ignores weak ones', () => {
    const rec = new ReplayRecorder();
    recordRange(rec, 0, 12, (t) => {
      const events: GameEvent[] = [];
      // Weak crash -> ignored
      if (Math.abs(t - 1.5) < DT * 0.5) events.push({ type: 'crash', x: 0, y: 0.1, z: 0, strength: 1.5, boosted: false });
      // Heavy unboosted -> captured
      if (Math.abs(t - 3.5) < DT * 0.5) events.push({ type: 'crash', x: 0, y: 0.1, z: 0, strength: HEAVY_CRASH_STRENGTH, boosted: false });
      // Heavy boosted -> captured
      if (Math.abs(t - 6.5) < DT * 0.5) events.push({ type: 'crash', x: 0.3, y: 0.1, z: 0, strength: HEAVY_CRASH_BOOST_STRENGTH, boosted: true });
      if (Math.abs(t - 11.2) < DT * 0.5) events.push({ type: 'fall', player: 'p2', x: 2.5, y: 0, z: 0, scoredBy: 'p1' });
      return makeFrame(t, { events });
    });

    const clips = rec.buildMontage('p1');
    expect(clips.map((c) => c.kind)).toEqual(['heavy-crash', 'heavy-crash', 'decisive']);
    expect(clips[0].focusTime).toBeCloseTo(3.5, 1);
    expect(clips[1].focusTime).toBeCloseTo(6.5, 1);
  });

  it('merges a heavy crash and an immediate part detachment into a single part-break clip', () => {
    const rec = new ReplayRecorder();
    recordRange(rec, 0, 8, (t) => {
      const events: GameEvent[] = [];
      if (Math.abs(t - 2.0) < DT * 0.5) events.push({ type: 'crash', x: 0, y: 0.1, z: 0, strength: 3.6, boosted: true });
      const detached = t >= 2.15;
      if (Math.abs(t - 7.0) < DT * 0.5) events.push({ type: 'fall', player: 'p2', x: 2.5, y: 0, z: 0, scoredBy: 'p1' });
      return makeFrame(t, { p1Attached: !detached, events });
    });

    const clips = rec.buildMontage('p1');
    expect(clips.map((c) => c.kind)).toEqual(['part-break', 'decisive']);
    expect(clips[0].endTime).toBeGreaterThanOrEqual(2.65);
  });

  it('excludes highlights overlapping the decisive clip and keeps top 3 by score in chronological order', () => {
    const rec = new ReplayRecorder();
    recordRange(rec, 0, 20, (t) => {
      const events: GameEvent[] = [];
      // 5 heavy crashes during match:
      // t=2.0 (strength 3.1)
      // t=4.5 (strength 4.8) -> top
      // t=7.0 (strength 3.0) -> weakest, should be dropped
      // t=9.5 (strength 4.1, boosted) -> top
      // t=12.0 (strength 3.5) -> top 3
      // t=18.2 (strength 5.0) -> overlaps decisive fall at 18.8 -> excluded!
      if (Math.abs(t - 2.0) < DT * 0.5) events.push({ type: 'crash', x: 0, y: 0.1, z: 0, strength: 3.1, boosted: false });
      if (Math.abs(t - 4.5) < DT * 0.5) events.push({ type: 'crash', x: 0, y: 0.1, z: 0, strength: 4.8, boosted: false });
      if (Math.abs(t - 7.0) < DT * 0.5) events.push({ type: 'crash', x: 0, y: 0.1, z: 0, strength: 3.0, boosted: false });
      if (Math.abs(t - 9.5) < DT * 0.5) events.push({ type: 'crash', x: 0, y: 0.1, z: 0, strength: 4.1, boosted: true });
      if (Math.abs(t - 12.0) < DT * 0.5) events.push({ type: 'crash', x: 0, y: 0.1, z: 0, strength: 3.5, boosted: false });
      if (Math.abs(t - 18.2) < DT * 0.5) events.push({ type: 'crash', x: 2.1, y: 0.1, z: 0, strength: 5.0, boosted: true });
      if (Math.abs(t - 18.8) < DT * 0.5) events.push({ type: 'fall', player: 'p2', x: 2.5, y: 0, z: 0, scoredBy: 'p1' });
      return makeFrame(t, { events });
    });

    const clips = rec.buildMontage('p1');
    expect(clips).toHaveLength(4);
    expect(clips.map((c) => c.kind)).toEqual(['heavy-crash', 'heavy-crash', 'heavy-crash', 'decisive']);
    const highlightFocusTimes = clips.slice(0, 3).map((c) => Math.round(c.focusTime * 10) / 10);
    expect(highlightFocusTimes).toEqual([4.5, 9.5, 12.0]);
  });
});

describe('ReplayPlayer', () => {
  it('plays clips sequentially with slow-mo speed ramp, shortest-path quaternion slerp, and single event emission', () => {
    const f0 = makeFrame(1.0, {
      p1x: 0,
      p1Attached: true,
      p1Pose: { qx: 0, qy: 0, qz: 0, qw: 1 },
      p1PartPose: { x: 0, y: 0.2, z: 0 },
    });
    // Antipodal quaternion (-qw = -1, same orientation) to verify shortest-path slerp doesn't flip 360 deg.
    const f1 = makeFrame(1.5, {
      p1x: 1.0,
      p1Attached: false,
      p1Pose: { qx: 0, qy: 0, qz: 0, qw: -1 },
      p1PartPose: { x: 0.4, y: 0.6, z: 0 },
      events: [{ type: 'break', player: 'p1', x: 0.5, y: 0.2, z: 0, kind: 'superglue' }],
    });
    const f2 = makeFrame(2.0, {
      p1x: 2.0,
      p1Attached: false,
      p1Pose: { qx: 0, qy: 0, qz: 0, qw: -1 },
      p1PartPose: { x: 0.8, y: 0.4, z: 0 },
    });

    const clip1 = {
      kind: 'part-break' as const,
      frames: [f0, f1, f2],
      startTime: 1.0,
      endTime: 2.0,
      focusTime: 1.5,
      focusPlayer: 'p1' as const,
      focusPoint: { x: 0.5, y: 0.2, z: 0 },
      score: 4,
    };

    const g0 = makeFrame(5.0, { p2x: 2.0 });
    const g1 = makeFrame(5.8, { p2x: 2.6, events: [{ type: 'fall', player: 'p2', x: 2.5, y: 0, z: 0, scoredBy: 'p1' }] });
    const clip2 = {
      kind: 'decisive' as const,
      frames: [g0, g1],
      startTime: 5.0,
      endTime: 5.8,
      focusTime: 5.5,
      focusPlayer: 'p2' as const,
      focusPoint: { x: 2.4, y: 0, z: 0 },
      score: Infinity,
    };

    expect(speedAt(clip1, 1.5)).toBeCloseTo(0.22, 4);
    expect(speedAt(clip1, 1.0)).toBeCloseTo(0.55, 4);

    const player = new ReplayPlayer([clip1, clip2], 1, false);
    const seenEvents: GameEvent[] = [];
    let switches = 0;
    let minSpeed = 1;
    let checkedMidpoint = false;

    for (let i = 0; i < 400; i++) {
      const res = player.step(0.03);
      minSpeed = Math.min(minSpeed, player.timeScale);
      seenEvents.push(...res.events);
      if (res.switchedClip) switches++;
      if (res.frame && player.clipIndex === 0 && res.frame.t > 1.7 && res.frame.t < 1.8 && !checkedMidpoint) {
        checkedMidpoint = true;
        // Part should be detached and smoothly interpolated between f1 (0.4, 0.6) and f2 (0.8, 0.4)
        expect(res.frame.cars.p1.parts[0].attached).toBe(false);
        expect(res.frame.cars.p1.parts[0].pose.x).toBeGreaterThan(0.5);
        expect(res.frame.cars.p1.parts[0].pose.x).toBeLessThan(0.7);
        // Antipodal quaternion slerp should stay unit length near w = ±1
        expect(Math.abs(res.frame.cars.p1.pose.qw)).toBeGreaterThan(0.99);
      }
      if (res.finished) break;
    }

    expect(player.active).toBe(false);
    expect(switches).toBe(1);
    expect(minSpeed).toBeCloseTo(0.22, 2);
    expect(checkedMidpoint).toBe(true);
    expect(seenEvents.map((e) => e.type)).toEqual(['break', 'fall']);
  });

  it('loops the montage back to the first clip until skipped when loop is enabled', () => {
    const clipA = {
      kind: 'heavy-crash' as const,
      frames: [
        makeFrame(1.0),
        makeFrame(1.5, { events: [{ type: 'fall', player: 'p2', x: 0, y: 0, z: 0, scoredBy: 'p1' }] }),
        makeFrame(2.0),
      ],
      startTime: 1.0,
      endTime: 2.0,
      focusTime: 1.5,
      focusPlayer: 'p2' as const,
      focusPoint: { x: 0, y: 0, z: 0 },
      score: Infinity,
    };
    const clipB = { ...clipA, kind: 'decisive' as const };
    const player = new ReplayPlayer([clipA, clipB], 1, false, true);
    const indices: number[] = [];
    let falls = 0;
    for (let i = 0; i < 2000 && player.loopCount < 2; i++) {
      const res = player.step(0.03);
      expect(res.finished).toBe(false);
      falls += res.events.filter((e) => e.type === 'fall').length;
      if (res.switchedClip) indices.push(player.clipIndex);
    }
    expect(player.active).toBe(true);
    expect(player.loopCount).toBe(2);
    expect(indices).toEqual([1, 0, 1, 0]);
    // Each pass through each clip re-emits its events once.
    expect(falls).toBe(4);
  });

  it('captures frames from a real GameEngine knock-off match and builds a valid montage', () => {
    const engine = new GameEngine();
    engine.startMatch({ stage: 'sumo', targetScore: 1 });
    const idle = { throttle: 0, steer: 0, boost: false };
    for (let i = 0; i < Math.round(3.05 / FIXED_STEP); i++) engine.step(FIXED_STEP, { p1: idle, p2: idle });
    engine.drainEvents();

    const rec = new ReplayRecorder();
    engine.placeCar('p2', { x: TABLE_HALF_X - 0.15, z: 0, heading: Math.PI / 2 });
    let simTime = 0;
    let accum = 0;
    let pending: GameEvent[] = [];

    for (let i = 0; i < Math.round(3 / FIXED_STEP); i++) {
      engine.step(FIXED_STEP, { p1: idle, p2: { throttle: 1, steer: 0, boost: true } });
      pending.push(...engine.drainEvents());
      simTime += FIXED_STEP;
      accum += FIXED_STEP;
      if (accum >= SAMPLE_INTERVAL || pending.length > 0) {
        accum = 0;
        rec.record(captureReplayFrame(engine, simTime, pending));
        pending = [];
      }
      if (engine.phase === 'finished') break;
    }

    expect(engine.phase).toBe('finished');
    const montage = rec.buildMontage(engine.winner);
    expect(montage.length).toBeGreaterThanOrEqual(1);
    expect(montage[montage.length - 1].kind).toBe('decisive');
  });
});

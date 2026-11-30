import { describe, expect, it } from 'vitest';
import { HINT_PUSH_SECONDS, type HintProgress, type HintSample, advanceHint, hintsFinished } from './hintSteps';

const idle: HintSample = { dt: 0.1, throttle: 0, steer: 0, speed: 0, boosting: false, scored: false };
const run = (p: HintProgress, s: Partial<HintSample>, times = 1) => {
  for (let i = 0; i < times; i++) p = advanceHint(p, { ...idle, ...s });
  return p;
};

describe('beginner hints', () => {
  it('waits on the first step while nothing happens', () => {
    expect(run({ step: 0, held: 0 }, {}, 50)).toEqual({ step: 0, held: 0 });
  });

  it('needs the car to actually move forward, not just the throttle pressed', () => {
    expect(run({ step: 0, held: 0 }, { throttle: 1, speed: 0 }, 20).step).toBe(0);
    expect(run({ step: 0, held: 0 }, { throttle: -1, speed: 2 }, 20).step).toBe(0);
    expect(run({ step: 0, held: 0 }, { throttle: 1, speed: 1 }, 6).step).toBe(1);
  });

  it('adds up time across breaks', () => {
    let p: HintProgress = { step: 0, held: 0 };
    p = run(p, { throttle: 1, speed: 1 }, 3);
    p = run(p, {}, 10);
    expect(p.step).toBe(0);
    p = run(p, { throttle: 1, speed: 1 }, 3);
    expect(p.step).toBe(1);
  });

  it('passes steering either way, then boosting', () => {
    expect(run({ step: 1, held: 0 }, { steer: -1 }, 6).step).toBe(2);
    expect(run({ step: 2, held: 0 }, { throttle: 1, speed: 2 }, 10).step).toBe(2);
    expect(run({ step: 2, held: 0 }, { boosting: true })).toEqual({ step: 3, held: 0 });
  });

  it('finishes the last step on a score or after a while', () => {
    expect(hintsFinished(run({ step: 3, held: 0 }, { scored: true }))).toBe(true);
    const p = run({ step: 3, held: 0 }, {}, Math.round(HINT_PUSH_SECONDS / 0.1) - 2);
    expect(hintsFinished(p)).toBe(false);
    expect(hintsFinished(run(p, {}, 3))).toBe(true);
  });

  it('stays finished', () => {
    expect(run({ step: 4, held: 0 }, { boosting: true, scored: true })).toEqual({ step: 4, held: 0 });
  });
});

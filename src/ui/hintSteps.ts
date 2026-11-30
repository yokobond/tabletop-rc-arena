/**
 * The practice hints of a first match: drive, steer, boost, then push the rival off. Each step is
 * passed by doing it, so the player learns the controls by using them. Time spent doing a step
 * adds up even with breaks, which suits small hands that let go of the controls now and then.
 */
export const HINT_STEPS = ['drive', 'steer', 'boost', 'push'] as const;
export type HintStepId = (typeof HINT_STEPS)[number];

/** Seconds of driving forward, or of steering, that pass those steps. */
export const HINT_HOLD_SECONDS = 0.5;
/** The last hint ("push them off") stays this long unless someone scores first. */
export const HINT_PUSH_SECONDS = 10;
/** Moving at least this fast (m/s) counts as driving; the top speed is about 2.9. */
export const HINT_MIN_SPEED = 0.4;

export interface HintProgress {
  /** Index into HINT_STEPS; HINT_STEPS.length when all are done. */
  step: number;
  /** Seconds the current step's action has been done so far. */
  held: number;
}

/** What the player's car and controls are doing right now. */
export interface HintSample {
  dt: number;
  throttle: number;
  steer: number;
  speed: number;
  boosting: boolean;
  /** Someone scored since the last sample. */
  scored: boolean;
}

export const hintsFinished = (p: HintProgress) => p.step >= HINT_STEPS.length;

function next(p: HintProgress): HintProgress {
  return { step: p.step + 1, held: 0 };
}

export function advanceHint(p: HintProgress, s: HintSample): HintProgress {
  if (hintsFinished(p)) return p;
  const hold = (doing: boolean, seconds: number) => {
    const held = doing ? p.held + s.dt : p.held;
    return held >= seconds ? next(p) : { step: p.step, held };
  };
  switch (HINT_STEPS[p.step]) {
    case 'drive':
      return hold(s.throttle > 0.3 && s.speed >= HINT_MIN_SPEED, HINT_HOLD_SECONDS);
    case 'steer':
      return hold(Math.abs(s.steer) > 0.3, HINT_HOLD_SECONDS);
    case 'boost':
      return s.boosting ? next(p) : p;
    case 'push':
      return s.scored ? next(p) : hold(true, HINT_PUSH_SECONDS);
  }
}

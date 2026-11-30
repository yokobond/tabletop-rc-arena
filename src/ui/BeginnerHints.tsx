import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { CarInput, PlayerId } from '../game/types';
import { loadHintsDone, saveHintsDone } from '../runtime/guideStorage';
import { input } from '../runtime/input';
import { type GameState, getState, useGame } from '../runtime/store';
import { HINT_STEPS, type HintProgress, type HintSample, type HintStepId, advanceHint, hintsFinished } from './hintSteps';
import { KeyCap } from './controls';
import { type ControlKind, controlKind } from './Hud';
import { R } from './Ruby';

/**
 * Practice hints for a first match on this device: one bubble at a time under the scoreboard,
 * each passed by doing what it says. Once done (or dismissed) they stay away until the guide's
 * "show the hints again" button.
 */

const TICK_SECONDS = 0.1;
/** How long the "you're ready" bubble stays after the last hint. */
const DONE_SECONDS = 2.5;

/** The cars driven by people at this screen. */
function localPlayers(s: GameState): PlayerId[] {
  if (s.online.status === 'on') return s.online.seat ? [s.online.seat] : [];
  return s.mode === 'pvp' ? ['p1', 'p2'] : ['p1'];
}

function readInput(s: GameState, player: PlayerId): CarInput {
  // Online and against the CPU, either side of the keyboard drives your car (it is "p1" locally).
  if (s.online.status === 'on' || s.mode === 'cpu') return input.read('p1', true);
  return input.read(player);
}

function sample(s: GameState, players: PlayerId[], scored: boolean): HintSample {
  const out: HintSample = { dt: TICK_SECONDS, throttle: 0, steer: 0, speed: 0, boosting: false, scored };
  for (const id of players) {
    const i = readInput(s, id);
    const t = s.carTelemetry[id];
    out.throttle = Math.max(out.throttle, i.throttle);
    if (Math.abs(i.steer) > Math.abs(out.steer)) out.steer = i.steer;
    out.speed = Math.max(out.speed, t.speed);
    out.boosting ||= t.boosting;
  }
  return out;
}

const TITLES: Record<HintStepId, ReactNode> = {
  drive: 'まえに すすもう！',
  steer: 'まがって みよう！',
  boost: 'ダッシュ して みよう！',
  push: (
    <>
      <R k="相手" r="あいて" />
      を
      <R k="机" r="つくえ" />
      から
      <R k="落" r="お" />
      とそう！
    </>
  ),
};

function keysFor(kind: ControlKind, step: HintStepId): ReactNode {
  const p1 = { drive: ['W'], steer: ['A', 'D'], boost: ['Space'] };
  const p2 = { drive: ['↑'], steer: ['←', '→'], boost: ['Enter'] };
  if (step === 'push') return null;
  const caps = (keys: string[]) => keys.map((k) => <KeyCap key={k}>{k}</KeyCap>);
  if (kind === 'keys-p1') return caps(p1[step]);
  if (kind === 'keys-p2') return caps(p2[step]);
  if (kind === 'keys-both') {
    return step === 'boost' ? caps(p1.boost) : <>{caps(p1[step])} か {caps(p2[step])}</>;
  }
  if (kind === 'vr') {
    return { drive: 'スティックを まえへ', steer: 'スティックを よこへ', boost: 'トリガーを ひく' }[step];
  }
  if (kind.startsWith('propo')) {
    return {
      drive: (
        <>
          アクセルを
          <R k="上" r="うえ" />
          へ
        </>
      ),
      steer: (
        <>
          ハンドルを
          <R k="左右" r="さゆう" />
          へ
        </>
      ),
      boost: (
        <>
          アクセルを いちばん
          <R k="上" r="うえ" />
          まで
        </>
      ),
    }[step];
  }
  return {
    drive: (
      <>
        スティックを
        <R k="上" r="うえ" />
        へ
      </>
    ),
    steer: (
      <>
        スティックを
        <R k="左右" r="さゆう" />
        へ
      </>
    ),
    boost: 'スティックを BOOST まで ぐっと',
  }[step];
}

function HowLine({ player, step, labelled }: { player: PlayerId; step: HintStepId; labelled: boolean }) {
  const kind = useGame((s) => controlKind(s, player));
  const how = keysFor(kind, step);
  if (!how) return null;
  return (
    <span className={`hint-how hint-how-${player}`}>
      {labelled && <b>{player === 'p1' ? '1P' : '2P'}</b>}
      {how}
    </span>
  );
}

export function BeginnerHints() {
  const [progress, setProgress] = useState<HintProgress | null>(() => (loadHintsDone() ? null : { step: 0, held: 0 }));
  const [doneFor, setDoneFor] = useState(0);
  const lastScore = useRef<number | null>(null);
  const visible = useGame((s) => s.phase === 'playing' && !s.paused && !s.settingsOpen && s.replay === null);
  const players = useGame((s) => localPlayers(s).join(','));

  useEffect(() => {
    if (!progress || !visible) return;
    const timer = window.setInterval(() => {
      const s = getState();
      const total = s.scores.p1 + s.scores.p2;
      const scored = lastScore.current !== null && total > lastScore.current;
      lastScore.current = total;
      const ids = localPlayers(s);
      if (ids.length === 0) return;
      setProgress((p) => {
        if (!p) return p;
        const next = advanceHint(p, sample(s, ids, scored));
        if (hintsFinished(next)) {
          saveHintsDone(true);
          setDoneFor(DONE_SECONDS);
          return null;
        }
        return next;
      });
    }, TICK_SECONDS * 1000);
    return () => window.clearInterval(timer);
  }, [Boolean(progress), visible]);

  useEffect(() => {
    if (doneFor <= 0) return;
    const timer = window.setTimeout(() => setDoneFor(0), doneFor * 1000);
    return () => window.clearTimeout(timer);
  }, [doneFor]);

  if (!visible || !players) return null;
  if (!progress) {
    return doneFor > 0 ? (
      <div className="hint-bubble is-done" role="status">
        <span className="hint-title">じゅんび オッケー！ がんばって！</span>
      </div>
    ) : null;
  }

  const step = HINT_STEPS[progress.step];
  const ids = players.split(',') as PlayerId[];
  return (
    <div className="hint-bubble" role="status" key={step}>
      <span className="hint-step" aria-label={`ヒント ${progress.step + 1} / ${HINT_STEPS.length}`}>
        {progress.step + 1}/{HINT_STEPS.length}
      </span>
      <div className="hint-main">
        <span className="hint-title">{TITLES[step]}</span>
        {step === 'push' ? (
          <span className="hint-how">
            ゲージが たまったら ダッシュで ドン！
          </span>
        ) : (
          ids.map((id) => <HowLine key={id} player={id} step={step} labelled={ids.length > 1} />)
        )}
      </div>
      <button
        type="button"
        className="hint-skip"
        onClick={() => {
          saveHintsDone(true);
          setProgress(null);
        }}
      >
        ヒントを けす
      </button>
    </div>
  );
}

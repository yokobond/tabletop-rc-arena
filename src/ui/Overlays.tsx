import { useEffect } from 'react';
import type { ReplayClipKind } from '../game/replay';
import type { PlayerId } from '../game/types';
import {
  backToTitle,
  canEditArena,
  enterVr,
  openGarage,
  playerName,
  setEditing,
  setSettingsOpen,
  replayAcceptsInput,
  startMatch,
  togglePause,
  useGame,
} from '../runtime/store';
import { ArPanel } from './ArPanel';
import { ControlsHelp } from './controls';
import { HowToPlayButton } from './HowToPlay';
import { OnlinePanel } from './OnlinePanel';
import { RuleFields } from './RuleFields';

export function TitleOverlay() {
  const vrSupported = useGame((s) => s.vrSupported);
  const vrError = useGame((s) => s.vrError);
  const mode = useGame((s) => s.mode);
  const online = useGame((s) => s.online.status === 'on');
  const canEdit = useGame(canEditArena);
  return (
    <div className="overlay">
      <section className="modal title-card" aria-labelledby="game-title">
        <p className="eyebrow">TABLETOP RC BATTLE</p>
        <h1 id="game-title">
          RC <span className="title-accent">SUMO</span> ARENA
        </h1>
        <p className="lead">机の上のリモコンカー相撲。体当たりで相手をテーブルから突き落とせ。</p>
        <HowToPlayButton firstVisit className="title-howto" />
        <div className="title-fields">
          <RuleFields />
        </div>
        <div className="title-workshop">
          <button type="button" className="secondary-button garage-button" onClick={() => openGarage('p1')}>
            車をつくる
          </button>
          {canEdit && (
            <button type="button" className="secondary-button arena-edit-button" onClick={() => setEditing(true)}>
              アリーナを編集
            </button>
          )}
        </div>
        {!canEdit && online && <p className="online-note">ステージを選んだり、アリーナを編集したりできるのは、アリーナマスターです。</p>}
        <OnlinePanel />
        <button type="button" className="primary-button" onClick={startMatch} autoFocus>
          {online ? 'みんなでバトル開始' : 'バトル開始'}
        </button>
        {vrSupported && (
          <button type="button" className="secondary-button vr-button" onClick={() => enterVr(true)}>
            VRで開始
          </button>
        )}
        {vrSupported && mode === 'pvp' && !online && (
          <p className="vr-note">VRの人が1Pです。2Pはキーボードで操作するので、一体型ヘッドセットならCPU戦がおすすめです。</p>
        )}
        {vrError && (
          <p className="vr-note vr-error" role="alert">
            {vrError}
          </p>
        )}
        <ArPanel />
        <ControlsHelp />
      </section>
    </div>
  );
}

export function PauseOverlay() {
  return (
    <div className="overlay">
      <section className="modal small-card" aria-labelledby="pause-title">
        <h2 id="pause-title">一時停止</h2>
        <button type="button" className="primary-button" onClick={togglePause} autoFocus>
          再開
        </button>
        <div className="button-row">
          <button type="button" className="secondary-button" onClick={() => setSettingsOpen(true)}>
            設定
          </button>
          <button type="button" className="secondary-button" onClick={startMatch}>
            最初から
          </button>
          <button type="button" className="secondary-button" onClick={backToTitle}>
            タイトルへ
          </button>
        </div>
        <HowToPlayButton />
        <ControlsHelp />
      </section>
    </div>
  );
}

export function WinnerOverlay() {
  const winner = useGame((s) => s.winner) as PlayerId;
  const scores = useGame((s) => s.scores);
  const mode = useGame((s) => s.mode);
  const difficulty = useGame((s) => s.cpuDifficulty);
  const online = useGame((s) => s.online.status === 'on');
  const name = useGame((s) => playerName(s, winner));
  return (
    <div className="overlay">
      <section className={`modal small-card winner-card winner-${winner}`} aria-labelledby="winner-title">
        <p className="eyebrow">{online ? 'ONLINE MATCH' : mode === 'cpu' ? `VS CPU ${difficulty.toUpperCase()}` : 'MATCH RESULT'}</p>
        <h2 id="winner-title">{name} WIN!</h2>
        <p className="final-score">
          <span className="score-p1">{scores.p1}</span>
          <span className="final-dash">-</span>
          <span className="score-p2">{scores.p2}</span>
        </p>
        <button type="button" className="primary-button" onClick={startMatch} autoFocus>
          リマッチ
        </button>
        <button type="button" className="secondary-button" onClick={backToTitle}>
          設定を変える
        </button>
      </section>
    </div>
  );
}

const REPLAY_LABELS: Record<ReplayClipKind, string> = {
  'part-break': '部品破損',
  'heavy-crash': '激突！',
  decisive: '決着の瞬間',
};

export function ReplayInsert() {
  const replay = useGame((s) => s.replay);
  const paused = useGame((s) => s.paused);
  const winner = useGame((s) => s.winner);
  const scores = useGame((s) => s.scores);
  const winnerName = useGame((s) => (s.winner ? playerName(s, s.winner) : ''));

  useEffect(() => {
    if (!replay || paused) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.code === 'Enter') {
        e.preventDefault();
        if (!e.repeat && replayAcceptsInput()) startMatch();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [Boolean(replay), paused]);

  if (!replay) return null;
  const tag = replay.clipCount > 1 && replay.kind === 'decisive' ? 'FINAL' : 'REPLAY';
  const badgeText = `${tag} — ${REPLAY_LABELS[replay.kind]}`;

  return (
    <div className="replay-insert" role="region" aria-label="ハイライトリプレイ">
      <div className="replay-stack">
        <div className="replay-frame">
          <div id="replay-viewport" className="replay-viewport" />
          {replay.cutFlash > 0.02 && <div className="replay-flash" style={{ opacity: replay.cutFlash * 0.65 }} />}
          <div className="replay-topbar">
            <span className={`replay-badge is-${replay.kind}`}>
              <span className="replay-dot" aria-hidden="true" />
              {badgeText}
            </span>
            {replay.clipCount > 1 && (
              <span className="replay-counter">
                {replay.clipIndex + 1} / {replay.clipCount}
              </span>
            )}
          </div>
        </div>
        <div className={`replay-result${winner ? ` winner-${winner}` : ''}`}>
          {winner && (
            <div className="replay-result-text">
              <h2 className="replay-winner">{winnerName} WIN!</h2>
              <p className="replay-score final-score">
                <span className="score-p1">{scores.p1}</span>
                <span className="final-dash">-</span>
                <span className="score-p2">{scores.p2}</span>
              </p>
            </div>
          )}
          <div className="replay-actions">
            <button type="button" className="primary-button" onClick={startMatch}>
              リマッチ
            </button>
            <button type="button" className="secondary-button" onClick={backToTitle}>
              設定を変える
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

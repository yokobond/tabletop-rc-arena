import { type ReactNode, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { loadHowToSeen, saveHintsDone, saveHowToSeen } from '../runtime/guideStorage';
import { useGame } from '../runtime/store';
import { KeyCap } from './controls';
import { R } from './Ruby';

/**
 * "How to play" for someone who has never played, written for primary-school children: one picture
 * and a few short lines per page, mostly hiragana, with readings over every kanji.
 */

const RED = '#ef4444';
const CYAN = '#22d3ee';

function Car({ x, y, color, angle = 0 }: { x: number; y: number; color: string; angle?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${angle})`}>
      <rect x={-17} y={-13} width={9} height={6} rx={2} fill="#1e293b" />
      <rect x={8} y={-13} width={9} height={6} rx={2} fill="#1e293b" />
      <rect x={-17} y={7} width={9} height={6} rx={2} fill="#1e293b" />
      <rect x={8} y={7} width={9} height={6} rx={2} fill="#1e293b" />
      <rect x={-20} y={-9} width={40} height={18} rx={6} fill={color} />
      <rect x={2} y={-6} width={10} height={12} rx={3} fill="rgba(255,255,255,0.55)" />
    </g>
  );
}

function Table({ children }: { children?: ReactNode }) {
  return (
    <>
      <rect x={30} y={36} width={200} height={108} rx={8} fill="#a16207" />
      <rect x={36} y={42} width={188} height={96} rx={5} fill="#ca8a04" />
      <circle cx={130} cy={90} r={40} fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth={2} strokeDasharray="5 5" />
      {children}
    </>
  );
}

function GoalPicture() {
  return (
    <svg viewBox="0 0 300 170" className="howto-picture" aria-hidden="true">
      <Table>
        <Car x={150} y={92} color={RED} />
        <path d="M112 92 h18" stroke="#fff" strokeWidth={4} strokeLinecap="round" />
        <path d="M120 84 l10 8 l-10 8" fill="none" stroke="#fff" strokeWidth={4} strokeLinecap="round" />
      </Table>
      <Car x={252} y={128} color={CYAN} angle={35} />
      <path d="M232 98 q20 4 22 18" fill="none" stroke="#fff" strokeWidth={2} strokeDasharray="4 4" />
      <text x={262} y={70} className="howto-svg-point">
        +1
      </text>
    </svg>
  );
}

function KeysPicture() {
  return (
    <div className="howto-keys" aria-hidden="true">
      <div className="howto-keyset howto-keyset-p1">
        <span className="howto-keyset-tag">1P</span>
        <div className="howto-keygrid">
          <span />
          <KeyCap>W</KeyCap>
          <span />
          <KeyCap>A</KeyCap>
          <KeyCap>S</KeyCap>
          <KeyCap>D</KeyCap>
        </div>
        <KeyCap>Space</KeyCap>
      </div>
      <div className="howto-keyset howto-keyset-p2">
        <span className="howto-keyset-tag">2P</span>
        <div className="howto-keygrid">
          <span />
          <KeyCap>↑</KeyCap>
          <span />
          <KeyCap>←</KeyCap>
          <KeyCap>↓</KeyCap>
          <KeyCap>→</KeyCap>
        </div>
        <KeyCap>Enter</KeyCap>
      </div>
    </div>
  );
}

/** The two touch controllers side by side: the propo (default) and the stick. */
function TouchPicture() {
  return (
    <svg viewBox="0 0 320 170" className="howto-picture" aria-hidden="true">
      {/* Propo: left thumb steers, right thumb throttles; the orange band at the top boosts. */}
      <rect x={6} y={14} width={178} height={150} rx={16} fill="#1e293b" stroke="#475569" strokeWidth={3} />
      <text x={95} y={36} className="howto-svg-caption howto-svg-dim">
        プロポ
      </text>
      <rect x={18} y={104} width={80} height={14} rx={7} fill="#334155" />
      <circle cx={58} cy={111} r={13} fill="#f1f5f9" />
      <text x={24} y={92} className="howto-svg-arrow">
        ◀
      </text>
      <text x={92} y={92} className="howto-svg-arrow">
        ▶
      </text>
      <text x={58} y={150} className="howto-svg-caption">
        ハンドル
      </text>
      <rect x={136} y={46} width={14} height={86} rx={7} fill="#334155" />
      <rect x={136} y={46} width={14} height={20} rx={7} fill="#f59e0b" />
      <circle cx={143} cy={100} r={13} fill="#f1f5f9" />
      <text x={166} y={64} className="howto-svg-arrow">
        ▲
      </text>
      <text x={166} y={128} className="howto-svg-arrow">
        ▼
      </text>
      <text x={143} y={150} className="howto-svg-caption">
        アクセル
      </text>
      {/* Stick: one ring; pushing hard into the arc ahead boosts. */}
      <rect x={192} y={14} width={122} height={150} rx={16} fill="#1e293b" stroke="#475569" strokeWidth={3} />
      <text x={253} y={36} className="howto-svg-caption howto-svg-dim">
        スティック
      </text>
      <path d="M223 70 A46 46 0 0 1 283 70" fill="none" stroke="#f59e0b" strokeWidth={9} strokeLinecap="round" />
      <text x={253} y={58} className="howto-svg-caption howto-svg-shine">
        BOOST
      </text>
      <circle cx={253} cy={112} r={34} fill="#334155" stroke="#64748b" strokeWidth={2} />
      <circle cx={253} cy={100} r={14} fill="#f1f5f9" />
      <text x={253} y={157} className="howto-svg-caption">
        ゆび 1ぽんで
      </text>
    </svg>
  );
}

function BoostPicture() {
  return (
    <svg viewBox="0 0 300 170" className="howto-picture" aria-hidden="true">
      <rect x={40} y={22} width={220} height={18} rx={9} fill="#334155" />
      <rect x={40} y={22} width={150} height={18} rx={9} fill="#facc15" />
      <text x={150} y={62} className="howto-svg-caption">
        ゲージ
      </text>
      <path d="M50 112 h40 M60 124 h34 M50 136 h40" stroke="#f59e0b" strokeWidth={5} strokeLinecap="round" />
      <Car x={130} y={124} color={RED} />
      <path d="M160 124 h50" stroke="#fff" strokeWidth={4} strokeLinecap="round" strokeDasharray="2 10" />
      <Car x={238} y={124} color={CYAN} angle={-14} />
      <text x={238} y={96} className="howto-svg-point">
        ドン！
      </text>
    </svg>
  );
}

function FallPicture() {
  return (
    <svg viewBox="0 0 300 170" className="howto-picture" aria-hidden="true">
      <Table />
      <Car x={262} y={150} color={RED} angle={60} />
      <path d="M262 132 C 280 40, 200 10, 150 60" fill="none" stroke="#fff" strokeWidth={2} strokeDasharray="5 5" />
      <path d="M156 50 l-6 10 l12 0" fill="#fff" />
      <circle cx={130} cy={90} r={26} fill="rgba(250,204,21,0.25)" stroke="#facc15" strokeWidth={2} />
      <Car x={130} y={90} color={RED} />
      <text x={130} y={130} className="howto-svg-caption howto-svg-shine">
        むてき
      </text>
    </svg>
  );
}

function ChoicePicture() {
  return (
    <div className="howto-choices">
      <div className="howto-choice">
        <span className="howto-choice-icon" aria-hidden="true">
          🙋
        </span>
        <span>
          <b>
            1<R k="人" r="にん" />
          </b>
          で あそぶ
        </span>
        <span className="howto-choice-pick">1P vs CPU ＋ Easy</span>
      </div>
      <div className="howto-choice">
        <span className="howto-choice-icon" aria-hidden="true">
          🤝
        </span>
        <span>
          <b>
            2<R k="人" r="にん" />
          </b>
          で あそぶ
        </span>
        <span className="howto-choice-pick">1P vs 2P</span>
      </div>
      <div className="howto-choice">
        <span className="howto-choice-icon" aria-hidden="true">
          🔁
        </span>
        <span>
          <b>
            <R k="練習" r="れんしゅう" />
          </b>
          する
        </span>
        <span className="howto-choice-pick">フリー練習</span>
      </div>
    </div>
  );
}

interface Page {
  title: ReactNode;
  picture: ReactNode;
  body: ReactNode;
}

function usePages(): Page[] {
  const touch = useGame((s) => s.touchControls);
  const target = useGame((s) => s.targetScore);
  const [hintsReset, setHintsReset] = useState(false);
  const touchBody: ReactNode = (
    <>
      <p>
        <b>プロポ</b>：
        <R k="左" r="ひだり" />
        の
        <R k="指" r="ゆび" />
        で ハンドルを
        <R k="左右" r="さゆう" />
        に うごかすと まがる。
        <R k="右" r="みぎ" />
        の
        <R k="指" r="ゆび" />
        で アクセルを
        <R k="上" r="うえ" />
        に おすと すすむ、
        <R k="下" r="した" />
        で バック。
      </p>
      <p>
        <b>スティック</b>：1
        <R k="本" r="ぽん" />
        の
        <R k="指" r="ゆび" />
        で まるを うごかす。
        <R k="上" r="うえ" />
        で すすむ、よこで まがる。
      </p>
      <p className="howto-small">
        はじめは プロポ。バトル
        <R k="中" r="ちゅう" />
        の「
        <R k="設定" r="せってい" />
        」→「
        <R k="操作方式" r="そうさほうしき" />
        」で かえられるよ。2
        <R k="人" r="にん" />
        で 1
        <R k="台" r="だい" />
        の iPad なら、「2P
        <R k="配置" r="はいち" />
        」で よこならび か むかいあわせ を えらべるよ。
      </p>
    </>
  );
  const keysBody: ReactNode = (
    <>
      <p>
        1P（
        <R k="赤" r="あか" />
        ）は <KeyCap>W</KeyCap>
        <KeyCap>A</KeyCap>
        <KeyCap>S</KeyCap>
        <KeyCap>D</KeyCap>、2P（
        <R k="水色" r="みずいろ" />
        ）は <KeyCap>↑</KeyCap>
        <KeyCap>←</KeyCap>
        <KeyCap>↓</KeyCap>
        <KeyCap>→</KeyCap> で
        <R k="走" r="はし" />
        るよ。
      </p>
      <p>↑ で まえ、↓ で バック、← → で まがる。</p>
      <p className="howto-small">CPU と たたかうときは、どちらの キーでも うごかせるよ。</p>
    </>
  );
  const touchPage: Page = { title: 'iPad・スマホで うごかす', picture: <TouchPicture />, body: touchBody };
  const keysPage: Page = { title: 'キーボードで うごかす', picture: <KeysPicture />, body: keysBody };
  // The way this device is played comes first.
  const controlPages = touch ? [touchPage, keysPage] : [keysPage, touchPage];
  return [
    {
      title: 'かちまけ',
      picture: <GoalPicture />,
      body: (
        <>
          <p>
            <R k="机" r="つくえ" />
            の
            <R k="上" r="うえ" />
            で、
            <R k="赤" r="あか" />
            い
            <R k="車" r="くるま" />
            と
            <R k="水色" r="みずいろ" />
            の
            <R k="車" r="くるま" />
            が すもうを とるよ。
          </p>
          <p>
            ぶつかって、
            <R k="相手" r="あいて" />
            を
            <R k="机" r="つくえ" />
            から
            <R k="落" r="お" />
            とすと <b>1
            <R k="点" r="てん" /></b>！
          </p>
          <p>
            {target > 0 ? (
              <>
                <R k="先" r="さき" />
                に <b>{target}
                <R k="点" r="てん" /></b> とったほうの
                <R k="勝" r="か" />
                ち。
              </>
            ) : (
              <>
                いまは「フリー
                <R k="練習" r="れんしゅう" />
                」。
                <R k="勝" r="か" />
                ちまけは なく、ずっと あそべるよ。
              </>
            )}
          </p>
        </>
      ),
    },
    ...controlPages,
    {
      title: 'ダッシュ（ブースト）',
      picture: <BoostPicture />,
      body: (
        <>
          <p>
            <b>ダッシュ</b>すると はやく なって、
            <R k="強" r="つよ" />
            く ぶつかれるよ。
          </p>
          <ul className="howto-list">
            <li>
              プロポ：アクセルを いちばん
              <R k="上" r="うえ" />
              の オレンジまで おしあげる
            </li>
            <li>スティック：まるを BOOST まで ぐっと おしこむ</li>
            <li>
              キーボード：<KeyCap>Space</KeyCap>（2P は <KeyCap>Enter</KeyCap>）
            </li>
          </ul>
          <p>
            <R k="画面" r="がめん" />
            の
            <R k="上" r="うえ" />
            の ゲージが へっていくよ。つかわないで まつと また たまる。ここぞ というときに つかおう。
          </p>
        </>
      ),
    },
    {
      title: 'おちても だいじょうぶ',
      picture: <FallPicture />,
      body: (
        <>
          <p>
            <R k="落" r="お" />
            ちても、すこし まつと
            <R k="机" r="つくえ" />
            の
            <R k="上" r="うえ" />
            に もどってくるよ。
          </p>
          <p>
            もどって すぐは <b>むてき</b>（ぶつかられても
            <R k="平気" r="へいき" />
            ）。そのあいだに にげよう！
          </p>
          <p>
            <R k="机" r="つくえ" />
            の はしは あぶない。
            <R k="真" r="ま" />
            ん
            <R k="中" r="なか" />
            の ほうで まちぶせするのも さくせんだよ。
          </p>
        </>
      ),
    },
    {
      title: 'あそびかたを えらぶ',
      picture: <ChoicePicture />,
      body: (
        <>
          <p>
            タイトルの「モード」と「ルール」で えらんで、「バトル
            <R k="開始" r="かいし" />
            」を おそう。CPU は Easy が いちばん やさしいよ。
          </p>
          <p>
            「
            <R k="車" r="くるま" />
            をつくる」では、けしゴムや えんぴつを くっつけて、じぶんだけの
            <R k="車" r="くるま" />
            が つくれるよ。
          </p>
          <p className="howto-small">
            はじめての バトルでは、
            <R k="画面" r="がめん" />
            に
            <R k="練習" r="れんしゅう" />
            の ヒントが でるよ。{' '}
            <button
              type="button"
              className="howto-link"
              disabled={hintsReset}
              onClick={() => {
                saveHintsDone(false);
                setHintsReset(true);
              }}
            >
              {hintsReset ? 'つぎの バトルで ヒントが でるよ ✓' : 'ヒントを もういちど だす'}
            </button>
          </p>
        </>
      ),
    },
  ];
}

export function HowToPlay({ onClose }: { onClose: () => void }) {
  const pages = usePages();
  const [index, setIndex] = useState(0);
  const last = index === pages.length - 1;
  const page = pages[index];

  useEffect(() => {
    // Capture, so Esc closes the guide rather than also reaching the pause key.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      } else if (e.code === 'ArrowRight') {
        setIndex((i) => Math.min(pages.length - 1, i + 1));
      } else if (e.code === 'ArrowLeft') {
        setIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, pages.length]);

  return (
    <div className="overlay howto-overlay">
      <section className="modal howto-card" role="dialog" aria-modal="true" aria-labelledby="howto-title">
        <header className="howto-head">
          <p className="eyebrow">あそびかた {index + 1} / {pages.length}</p>
          <button type="button" className="howto-close" onClick={onClose} aria-label="あそびかたを とじる">
            とじる ✕
          </button>
        </header>
        <h2 id="howto-title" className="howto-title">
          {page.title}
        </h2>
        <div className="howto-stage">{page.picture}</div>
        <div className="howto-body">{page.body}</div>
        <div className="howto-dots" role="tablist" aria-label="ページ">
          {pages.map((_, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              className="howto-dot"
              aria-selected={i === index}
              aria-label={`${i + 1}ページめ`}
              onClick={() => setIndex(i)}
            />
          ))}
        </div>
        <div className="button-row howto-nav">
          <button type="button" className="secondary-button" disabled={index === 0} onClick={() => setIndex(index - 1)}>
            ◀ もどる
          </button>
          {last ? (
            <button type="button" className="primary-button howto-next" onClick={onClose} autoFocus>
              あそんでみる！
            </button>
          ) : (
            <button type="button" className="primary-button howto-next" onClick={() => setIndex(index + 1)} autoFocus>
              つぎへ ▶
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

/**
 * The button that opens the guide. With `firstVisit`, the guide also opens by itself until it
 * has been closed once on this device.
 */
export function HowToPlayButton({ firstVisit = false, className = '' }: { firstVisit?: boolean; className?: string }) {
  const [open, setOpen] = useState(() => firstVisit && !loadHowToSeen());
  const close = () => {
    saveHowToSeen();
    setOpen(false);
  };
  return (
    <>
      <button type="button" className={`secondary-button howto-button ${className}`} onClick={() => setOpen(true)}>
        <span aria-hidden="true">❓</span> あそびかた
      </button>
      {/* On top of the whole screen, not inside the card (its backdrop blur would contain it). */}
      {open && createPortal(<HowToPlay onClose={close} />, document.querySelector('.app') ?? document.body)}
    </>
  );
}

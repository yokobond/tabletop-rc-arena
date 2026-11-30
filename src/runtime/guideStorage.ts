/**
 * What this device remembers about teaching a newcomer: whether the "how to play" guide has
 * been seen (it opens by itself until then), and whether the practice hints of a first match
 * are finished. Blocked storage just means the guide and hints show again next time.
 */
const HOW_TO_SEEN_KEY = 'rc-sumo-arena.how-to-seen.v1';
const HINTS_DONE_KEY = 'rc-sumo-arena.hints-done.v1';

function readFlag(key: string) {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string, on: boolean) {
  try {
    if (on) window.localStorage.setItem(key, '1');
    else window.localStorage.removeItem(key);
  } catch {
    // Storage is blocked: the flag lasts until the page is closed.
  }
}

let hintsDoneThisPage = false;

export const loadHowToSeen = () => readFlag(HOW_TO_SEEN_KEY);
export const saveHowToSeen = () => writeFlag(HOW_TO_SEEN_KEY, true);

export const loadHintsDone = () => hintsDoneThisPage || readFlag(HINTS_DONE_KEY);
export function saveHintsDone(done: boolean) {
  hintsDoneThisPage = done;
  writeFlag(HINTS_DONE_KEY, done);
}

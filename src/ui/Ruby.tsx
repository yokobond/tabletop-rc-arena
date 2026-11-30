/** A word with its reading above it, so younger players can read the kanji. */
export function R({ k, r }: { k: string; r: string }) {
  return (
    <ruby>
      {k}
      <rt>{r}</rt>
    </ruby>
  );
}

/**
 * Text while you still talk, from a model that only knows whole recordings: it hears the same piece
 * again and again as it grows. Its newest words are guesses ("staff" until it hears "styles in"),
 * and what is typed cannot be taken back, so a word counts once two passes in a row agree on it and
 * it is not the last one. The last one counts when more sound adds nothing: you paused.
 */

/** Seconds of sound without a new word that make a pause. Loudness would not tell in a noisy room. */
const PAUSE = 1;

/** Written without spaces between words. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}ー、。！？，]/u;

/** The words of `text`, each with the space that follows it; every character where there are none. */
export function words(text: string): string[] {
  const out: string[] = [];
  let word = "";
  const end = (space: string) => {
    if (word !== "") out.push(word + space);
    word = "";
  };
  for (const char of text) {
    if (/\s/.test(char)) end(" ");
    else if (UNSPACED.test(char)) {
      end("");
      out.push(char);
    } else word += char;
  }
  end(" ");
  return out;
}

const plain = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export class LiveText {
  #before: string[] = [];
  /** How long the piece was when its words last changed. */
  #changedAt = 0;
  #typed: string[] = [];

  /** Takes what the model hears in the piece's first `seconds`. Returns the words now certain. */
  hear(text: string, seconds: number): string {
    const now = words(text);
    const before = this.#before;
    this.#before = now;
    if (now.map(plain).join(" ") !== before.map(plain).join(" ")) this.#changedAt = seconds;
    const guesses = seconds - this.#changedAt >= PAUSE ? 0 : 1;
    const from = this.#end(now, before);
    if (from === null) return "";
    let certain = from;
    while (certain < now.length - guesses && now[certain] === before[certain]) certain++;
    this.#typed = now.slice(0, certain);
    return now.slice(from, certain).join("");
  }

  /**
   * Where the typed words end in `now`. It may hear some differently by now ("er griff" for
   * "ergriff"); then two passes must agree on that and on the last typed word, else null: the next
   * pass may come back to what is typed.
   */
  #end(now: string[], before: string[]): number | null {
    const typed = this.#typed.map(plain);
    const heard = now.map(plain);
    if (typed.every((word, i) => word === heard[i])) return typed.length;
    const [used, end, changes] = this.#meeting(now);
    const same = used === typed.length && typed.at(-1) === heard[end - 1] &&
      changes <= Math.max(2, typed.length / 4) &&
      heard.slice(0, end).every((word, i) => word === plain(before[i] ?? ""));
    return same ? end : null;
  }

  /**
   * Takes what the model made of the whole piece. Returns the rest of it. A piece is cut in a pause
   * some seconds back, so words from after the cut may be typed already: they start the next piece.
   */
  finish(text: string): string {
    const final = words(text);
    const [typed, heard] = this.#meeting(final);
    this.#before = [];
    this.#typed = this.#typed.slice(typed);
    return final.slice(heard).join("");
  }

  /**
   * How many of the typed and of the final words tell the same, though some may be heard differently
   * now: the fewest changes from one to the other (edit distance) that use up either of them.
   */
  #meeting(final: string[]): [typed: number, heard: number, changes: number] {
    const typed = this.#typed.map(plain);
    const heard = final.map(plain);
    let best: [number, number] = [0, 0];
    let fewest = Infinity;
    let row: number[] = [];
    for (let i = 0; i <= typed.length; i++) {
      const next: number[] = [];
      for (let j = 0; j <= heard.length; j++) {
        const changes = i === 0 ? j : j === 0 ? i : Math.min(
          row[j - 1]! + (typed[i - 1] === heard[j - 1] ? 0 : 1),
          row[j]! + 1,
          next[j - 1]! + 1,
        );
        next.push(changes);
        // Of equals the longest: rather a word too few than one twice.
        const end = i === typed.length || j === heard.length;
        if (end && (changes < fewest || changes === fewest && i + j >= best[0] + best[1])) {
          fewest = changes;
          best = [i, j];
        }
      }
      row = next;
    }
    return [...best, fewest];
  }
}

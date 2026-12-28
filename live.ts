/**
 * Text while you still talk, from a model that only knows whole recordings: it hears the same piece
 * again and again as it grows. Its newest words are guesses ("staff" until it hears "styles in"),
 * so each pass types over what the one before got wrong.
 */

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

/** Words from the end that may still change. Those before stay: long rewrites are hard to follow. */
const CHANGEABLE = 12;
/** The model ends every guess like a sentence, though you are in the middle of one. */
const GUESSED_END = /[.,…。、，]*\s*$/u;

/** `text` takes the place of `over`, which was typed last. */
export type Change = { text: string; over: string };

export class LiveText {
  /** The words of the piece as they stand. */
  #typed: string[] = [];

  /** Takes what the model hears so far. */
  hear(text: string): Change {
    const now = words(text.replace(GUESSED_END, ""));
    const last = now.pop();
    if (last === undefined) return { text: "", over: "" };
    const { typed, next } = this.#merge([...now, last.trimEnd()]);
    // Less than what is settled: a slip, which the next pass mends.
    if (next.length >= CHANGEABLE) return { text: "", over: "" };
    return this.#become(typed);
  }

  /**
   * Takes what the model made of the whole piece. A piece is cut in a pause some seconds back, so
   * words from after the cut may be typed already: unless it is the `last`, they start the next.
   */
  finish(text: string, last: boolean): Change {
    const { typed, next } = this.#merge(words(text));
    const change = this.#become(last ? typed : [...typed, ...next]);
    this.#typed = last ? [] : next;
    return change;
  }

  #become(typed: string[]): Change {
    const over = this.#typed.join("");
    this.#typed = typed;
    return { text: typed.join(""), over };
  }

  /** The piece's words when `heard` is all of it, and the typed ones that lie beyond it. */
  #merge(heard: string[]): { typed: string[]; next: string[] } {
    const settled = this.#typed.slice(0, -CHANGEABLE);
    const [used, end] = meeting(settled, heard);
    // Less than what is settled.
    if (used < settled.length) {
      return { typed: this.#typed.slice(0, used), next: this.#typed.slice(used) };
    }
    const rest = heard.slice(end);
    const guessed = this.#typed.slice(settled.length);
    return { typed: [...settled, ...rest], next: guessed.slice(meeting(guessed, rest)[0]) };
  }
}

/**
 * How many of the `typed` and of the `heard` words tell the same, though some may be heard
 * differently now: the fewest changes from one to the other (edit distance) that use up either.
 */
function meeting(typedWords: string[], heardWords: string[]): [typed: number, heard: number] {
  const typed = typedWords.map(plain);
  const heard = heardWords.map(plain);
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
  return best;
}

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

/** Said to press Enter. The model may write either as one word. */
const ENTER = [["press", "enter"], ["enter", "press"]];
/** Nothing said for this long after it is a pause, in seconds. "Press enter to continue" has none. */
const ENTER_PAUSE = 0.6;
/** What tells of a pause when a recording is only heard whole: the model may write just a comma. */
const PAUSE_MARK = /[.,;:!?…。、，！？]\s*$/u;
/** What is left dangling when a sentence ends with that. */
const BEFORE_ENTER = /[\s,;:–—-]+$/u;

type Enter = { at: number; length: number };

/** Where Enter is asked for in `list`, from `from` on, if it `counts` there. */
function findEnter(
  list: string[],
  from: number,
  counts: (end: number) => boolean,
): Enter | null {
  for (let at = from; at < list.length; at++) {
    const word = plain(list[at]!);
    const next = plain(list[at + 1] ?? "");
    for (const [first, second] of ENTER) {
      if (word === `${first}${second}` && counts(at + 1)) return { at, length: 1 };
      if (word === first && next === second && counts(at + 2)) return { at, length: 2 };
    }
  }
  return null;
}

/** `text` takes the place of `over`, which was typed last. Then Enter is pressed, if `enter`. */
export type Change = { text: string; over: string; enter?: boolean };

export class LiveText {
  /** The words of the piece as they stand. */
  #typed: string[] = [];
  /** How many of them came before Enter was last pressed, and can never change again. */
  #sent = 0;
  /** How long the piece was when Enter was first heard at its end, if nothing followed since. */
  #enterSince: number | null = null;
  /** The piece is heard while it grows, so a pause shows by itself. */
  #growing = false;

  constructor(private readonly enterPress = false) {}

  /** Takes what the model hears so far, in the piece's first `seconds`. */
  hear(text: string, seconds: number): Change[] {
    this.#growing = true;
    const now = words(text.replace(GUESSED_END, ""));
    const last = now.pop();
    if (last === undefined) return [];
    const { typed, next } = this.#merge([...now, last.trimEnd()]);
    // Less than what is settled: a slip, which the next pass mends.
    if (next.length >= CHANGEABLE || typed.length < this.#sent) return [];
    const enter = this.#enterIn(typed);
    if (enter === null) {
      this.#enterSince = null;
      return this.#become(typed);
    }
    this.#enterSince ??= seconds;
    // Kept back until it is clear whether it is one.
    if (seconds - this.#enterSince < ENTER_PAUSE) return this.#become(typed.slice(0, enter.at));
    this.#enterSince = null;
    return this.#become(typed);
  }

  /**
   * Takes what the model made of the whole piece. A piece is cut in a pause some seconds back, so
   * words from after the cut may be typed already: unless it is the `last`, they start the next.
   */
  finish(text: string, last: boolean): Change[] {
    const { typed, next } = this.#merge(words(text));
    const sent = this.#typed.slice(0, this.#sent);
    const changes = this.#become(
      !last ? [...typed, ...next] : typed.length < sent.length ? sent : typed,
    );
    this.#typed = last ? [] : next;
    this.#sent = last ? 0 : Math.max(0, this.#sent - typed.length);
    this.#enterSince = null;
    return changes;
  }

  /** Enter counts at the end, and before a pause. */
  #enterIn(typed: string[]): Enter | null {
    if (!this.enterPress) return null;
    return findEnter(typed, this.#sent, (end) =>
      end === typed.length || !this.#growing && PAUSE_MARK.test(typed[end - 1]!));
  }

  #become(typed: string[]): Change[] {
    const changes: Change[] = [];
    let over = this.#typed.slice(this.#sent).join("");
    for (let enter = this.#enterIn(typed); enter; enter = this.#enterIn(typed)) {
      const text = typed.slice(this.#sent, enter.at).join("").replace(BEFORE_ENTER, "");
      changes.push({ text, over, enter: true });
      over = "";
      this.#sent = enter.at + enter.length;
    }
    const text = typed.slice(this.#sent).join("");
    if (text !== over) changes.push({ text, over });
    this.#typed = typed;
    return changes;
  }

  /** The piece's words when `heard` is all of it, and the typed ones that lie beyond it. */
  #merge(heard: string[]): { typed: string[]; next: string[] } {
    const settled = this.#typed.slice(0, Math.max(this.#sent, this.#typed.length - CHANGEABLE));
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

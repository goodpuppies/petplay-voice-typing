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

/** In words. */
const LONGEST_CORRECTION = 6;
/** In letters: "no, no" and "bye bye" are not corrections. */
const SHORTEST_CORRECTION = 4;
/** How many passes back a word may have been heard as another. */
const PASSES = 60;
/** What follows a word's last letter. */
const AFTER_WORD = /[^\p{L}\p{N}]*$/u;

/** Said to press Enter. The model may write either as one word. */
const ENTER = [["press", "enter"], ["enter", "press"]];
/** Nothing said for this long after it is a pause, in seconds. "Press enter to continue" has none. */
const ENTER_PAUSE = 0.6;
/** What tells of a pause when a recording is only heard whole: the model may write just a comma. */
const PAUSE_MARK = /[.,;:!?…。、，！？]\s*$/u;
/** What is left dangling when a sentence ends with that. */
const BEFORE_ENTER = /[\s,;:–—-]+$/u;

/** Said for a mark. The model writes the mark, and often the words after it as well. */
const SPOKEN_MARKS: [mark: string, words: string[]][] = [
  ["!", ["exclamation", "mark"]],
  ["!", ["exclamation", "point"]],
  ["!", ["exclamation"]],
  ["?", ["question", "mark"]],
];

/** The mark that `list` names at `at` in a sentence of its own, and in how many words. */
function spokenMark(list: string[], at: number): { mark: string; length: number } | null {
  for (const [mark, named] of SPOKEN_MARKS) {
    const end = at + named.length;
    if (!named.every((word, i) => plain(list[at + i] ?? "") === word)) continue;
    if (end === list.length || PAUSE_MARK.test(list[end - 1]!)) return { mark, length: named.length };
  }
  return null;
}

/**
 * `list` with only the marks where they were also written out: "Cool! Exclamation mark." is "Cool!".
 * `before` is the word before the list.
 */
function withMarks(list: string[], before: string): string[] {
  const out: string[] = [];
  for (let at = 0; at < list.length; at++) {
    const spoken = spokenMark(list, at);
    const last = (out.at(-1) ?? before).trimEnd();
    if (spoken && last.endsWith(spoken.mark)) at += spoken.length - 1;
    else if (spoken && out.length > 0 && /[^.]\.$/.test(last)) {
      out.push(out.pop()!.replace(".", spoken.mark));
      at += spoken.length - 1;
    } else out.push(list[at]!);
  }
  return out;
}

/** A comma, but not in a number such as 3,000. */
const COMMA = /(?<!\p{N})[,،、，]|[,،、，](?!\p{N})/gu;
const APOSTROPHE = /['’‘ʼ＇]/gu;
/** What ends a sentence, but not the point in 3.5 or in petplay.fi. */
const PERIOD = /[.…。।۔]+(?![\p{L}\p{N}.])/gu;

/** The `word` as people write in a chat: no capitals, commas, apostrophes or periods. */
function casual(word: string, language: string): string {
  // Writing without spaces has nothing else to tell its sentences apart.
  if (/^[、。，]$/u.test(word)) return " ";
  const out = word
    .replace(COMMA, (_, at: number) => /^[\p{L}\p{N}]/u.test(word.slice(at + 1)) ? " " : "")
    .replace(APOSTROPHE, "")
    .replace(PERIOD, "")
    .toLocaleLowerCase(language);
  return out.trim() === "" ? "" : out;
}

export type LiveTextOptions = {
  /** "Press enter" and "enter press" press Enter. */
  enterPress?: boolean;
  /** No capitals, commas, apostrophes or periods. */
  lowercase?: boolean;
  /** Whose small letters: Turkish has its own. */
  language?: string;
};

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
  /** The words of the piece as the model wrote them. {@link #written} is what stands there. */
  #typed: string[] = [];
  /** How many of them came before Enter was last pressed, and can never change again. */
  #sent = 0;
  /** The word before the piece, unless Enter was pressed after it. */
  #before = "";
  /** How long the piece was when Enter was first heard at its end, if nothing followed since. */
  #enterSince: number | null = null;
  /** The piece is heard while it grows, so a pause shows by itself. */
  #growing = false;
  /** The plain words of the last passes. */
  #passes: string[][] = [];

  constructor(private readonly options: LiveTextOptions = {}) {}

  /** `list` as it is typed. */
  #written(list: string[]): string {
    const { lowercase, language = "en" } = this.options;
    return (lowercase ? list.map((word) => casual(word, language)) : list).join("");
  }

  /** Takes what the model hears so far, in the piece's first `seconds`. */
  hear(text: string, seconds: number): Change[] {
    return this.#hear(text, seconds).changes;
  }

  /**
   * Takes what the model hears when the piece is cut: in the `whole` of it, up to now, and in the
   * `tail` after the cut, with which the next piece starts. `tailSeconds` is how long that is.
   */
  cut(whole: string, tail: string, seconds: number, tailSeconds: number): Change[] {
    let after = words(tail);
    if (after.length === 0) return this.finish(whole);
    const { changes, heard, length } = this.#hear(whole, seconds);
    // The tail may start with the name of a mark that stands before the cut.
    const spoken = spokenMark(after, 0);
    if (spoken && !heard.some((word) => plain(word) === plain(after[0]!))) {
      after = after.slice(spoken.length);
    }
    if (after.length === 0) return [...changes, ...this.finish(whole)];
    after = withMarks(after, "").reverse();
    const kept = length - meeting(after, [...heard].reverse())[1];
    this.#remember(Math.max(0, kept));
    this.#typed = this.#typed.slice(Math.max(0, kept));
    this.#sent = Math.max(0, this.#sent - Math.max(0, kept));
    if (this.#enterSince !== null) this.#enterSince -= seconds - tailSeconds;
    return changes;
  }

  /** Takes what the model made of the whole piece, which is over. */
  finish(text: string): Change[] {
    const { typed, slip } = this.#merge(this.#corrected(withMarks(words(text), this.#before)));
    const changes = this.#become(slip ? this.#typed : typed);
    this.#remember(this.#typed.length);
    this.#typed = [];
    this.#sent = 0;
    this.#enterSince = null;
    return changes;
  }

  /** The next piece starts after the first `kept` words of this one. */
  #remember(kept: number): void {
    if (kept > 0) this.#before = kept > this.#sent ? this.#typed[kept - 1] ?? "" : "";
  }

  /** `length`: how many words the piece has now, with those kept back. */
  #hear(text: string, seconds: number): { changes: Change[]; heard: string[]; length: number } {
    this.#growing = true;
    const now = withMarks(words(text.replace(GUESSED_END, "")), this.#before);
    const heard = this.#corrected(now);
    this.#passes.push(now.map(plain));
    if (this.#passes.length > PASSES) this.#passes.shift();
    const last = heard.pop();
    if (last !== undefined) heard.push(last.trimEnd());
    const { typed, slip } = this.#merge(heard);
    // The next pass mends it.
    if (last === undefined || slip) return { changes: [], heard, length: this.#typed.length };
    const enter = this.#enterIn(typed);
    if (enter !== null) this.#enterSince ??= seconds;
    // Kept back until it is clear whether it is one.
    const unsure = enter !== null && seconds - this.#enterSince! < ENTER_PAUSE;
    if (!unsure) this.#enterSince = null;
    const changes = this.#become(unsure ? typed.slice(0, enter.at) : typed);
    return { changes, heard, length: typed.length };
  }

  /**
   * Without what was said twice to correct it. The model mends the first with the second, but
   * writes both: "bed play" becomes "pet play, pet play". What was heard the same from the start
   * was meant twice.
   */
  #corrected(heard: string[]): string[] {
    const out = [...heard];
    for (let at = 0; at < out.length; at++) {
      for (let length = Math.min(LONGEST_CORRECTION, (out.length - at) >> 1); length > 0; length--) {
        const first = out.slice(at, at + length);
        const second = out.slice(at + length, at + 2 * length);
        const said = first.map(plain).join("");
        if (said !== second.map(plain).join("") || !this.#wasOther(out.slice(0, at), said)) continue;
        // Written as the first, with what follows the second.
        const end = first.pop()!.replace(AFTER_WORD, "") + second.at(-1)!.match(AFTER_WORD)![0];
        out.splice(at, 2 * length, ...first, end);
        break;
      }
    }
    return out;
  }

  /** Whether `said`, after the words `before`, was heard as something like it at first. */
  #wasOther(before: string[], said: string): boolean {
    if (said.length < SHORTEST_CORRECTION) return false;
    const context = before.slice(-3).map(plain);
    return this.#passes.some((pass) => {
      let at = pass.length - 1;
      while (at >= 0 && !context.every((word, i) => pass[at - context.length + i] === word)) at--;
      const other = at < 0 ? "" : pass.slice(at).join("");
      // A word cut off in the middle is not another word.
      if (other === "" || said.startsWith(other) || other.startsWith(said)) return false;
      return distance([...other], [...said]) <= said.length * 0.6;
    });
  }

  /** Enter counts at the end, and before a pause. */
  #enterIn(typed: string[]): Enter | null {
    if (!this.options.enterPress) return null;
    return findEnter(typed, this.#sent, (end) =>
      end === typed.length || !this.#growing && PAUSE_MARK.test(typed[end - 1]!));
  }

  #become(typed: string[]): Change[] {
    const changes: Change[] = [];
    let over = this.#written(this.#typed.slice(this.#sent));
    for (let enter = this.#enterIn(typed); enter; enter = this.#enterIn(typed)) {
      const text = this.#written(typed.slice(this.#sent, enter.at)).replace(BEFORE_ENTER, "");
      changes.push({ text, over, enter: true });
      over = "";
      this.#sent = enter.at + enter.length;
    }
    const text = this.#written(typed.slice(this.#sent));
    if (text !== over) changes.push({ text, over });
    this.#typed = typed;
    return changes;
  }

  /** The piece's words when `heard` is all of it. A `slip` is less than what is settled. */
  #merge(heard: string[]): { typed: string[]; slip: boolean } {
    const settled = this.#typed.slice(0, Math.max(this.#sent, this.#typed.length - CHANGEABLE));
    const [used, end] = meeting(settled, heard);
    return { typed: [...settled, ...heard.slice(end)], slip: used < settled.length };
  }
}

/** The fewest characters to change, add or leave out between two words. */
function distance(a: string[], b: string[]): number {
  let row = b.map((_, j) => j + 1);
  a.forEach((x, i) => {
    let left = i + 1;
    let corner = i;
    row = row.map((above, j) => {
      const here = Math.min(corner + (x === b[j] ? 0 : 1), above + 1, left + 1);
      corner = above;
      return left = here;
    });
  });
  return row.at(-1) ?? a.length;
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

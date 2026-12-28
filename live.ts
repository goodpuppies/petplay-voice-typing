/**
 * Text while you still talk, from a model that only knows whole recordings: it hears the same piece
 * again and again as it grows. Its newest words are guesses ("staff" until it hears "styles in"),
 * and what is typed cannot be taken back, so a word counts once two passes in a row agree on it and
 * it is not the last one.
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

export class LiveText {
  #before: string[] = [];
  #typed: string[] = [];

  /** Takes what the model hears so far. Returns the words that are now certain. */
  hear(text: string): string {
    const now = words(text);
    const before = this.#before;
    this.#before = now;
    // It changed its mind about what is typed already; the next pass may come back to it.
    if (!this.#typed.every((word, i) => plain(word) === plain(now[i] ?? ""))) return "";
    let certain = this.#typed.length;
    while (certain < now.length - 1 && now[certain] === before[certain]) certain++;
    return this.#type(now.slice(this.#typed.length, certain));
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

  #type(certain: string[]): string {
    this.#typed.push(...certain);
    return certain.join("");
  }

  /**
   * How many of the typed and of the final words tell the same, though some may be heard differently
   * now: the fewest changes from one to the other (edit distance) that use up either of them.
   */
  #meeting(final: string[]): [typed: number, heard: number] {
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
    return best;
  }
}

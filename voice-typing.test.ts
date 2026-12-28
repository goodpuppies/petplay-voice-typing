import { assert, assertEquals } from "@std/assert";
import { isSilent, level, quietestPoint, RATE, Recording } from "./audio.ts";
import { DEFAULT_CONFIG, sanitizeConfig } from "./config.ts";
import { tarFiles } from "./downloads.ts";
import { LiveText, words } from "./live.ts";
import { enginePackage } from "./models.ts";

/** Noise as loud as speech, with silence between `from` and `to` seconds. */
function speech(seconds: number, from: number, to: number): Float32Array<ArrayBuffer> {
  return Float32Array.from(
    { length: seconds * RATE },
    (_, i) => i >= from * RATE && i < to * RATE ? 0 : (i * 7919 % 200 - 100) / 1000,
  );
}

Deno.test("a long recording is cut in a pause, and nothing is lost", () => {
  const whole = speech(16, 11, 11.6);
  const recording = new Recording(8, 14);
  const pieces: Float32Array[] = [];
  for (let at = 0; at < whole.length; at += 1600) {
    const piece = recording.add(whole.slice(at, at + 1600));
    if (piece) pieces.push(piece);
  }
  pieces.push(recording.finish());
  assertEquals(pieces.length, 2);
  const cut = pieces[0]!.length / RATE;
  assert(cut > 11 && cut < 11.6, `cut at ${cut} s`);
  assertEquals(pieces[0]!.length + pieces[1]!.length, whole.length);
});

Deno.test("live: only words two passes agree on, never the newest, and each one once", () => {
  // As Qwen3 ASR heard it.
  const live = new LiveText();
  const typed = [
    "However, due to",
    "However, due to the slow communication.",
    "However, due to the slow communication channels, staff.",
    "However, due to the slow communication channels, styles in the West.",
    "However, due to the slow communication channels, styles in the West could lag behind.",
  ].map((heard) => live.hear(heard, 0));
  assertEquals(typed, [
    "",
    "However, due to ",
    "the slow ",
    "communication channels, ",
    "styles in the ",
  ]);
  const whole = "However, due to the slow communication channels, styles in the West could lag.";
  assertEquals(live.finish(whole), "West could lag. ");
  // The next piece starts anew.
  assertEquals(live.finish("Hello."), "Hello. ");
});

Deno.test("live: a changed mind types nothing twice", () => {
  const live = new LiveText();
  live.hear("I scream now and", 0);
  assertEquals(live.hear("I scream now and then", 0), "I scream now and ");
  assertEquals(live.hear("Ice cream now and then we", 0), "");
  assertEquals(live.finish("Ice cream now and then we go."), "then we go. ");
  live.hear("one two three four", 0);
  live.hear("one two three four five", 0);
  // One word fewer than was typed.
  assertEquals(live.finish("Twelve three four five six."), "five six. ");
});

Deno.test("live: a piece worded differently in the end does not start over", () => {
  const live = new LiveText();
  const heard = "years. And so, my fellow Americans, ask not what your country can do for";
  live.hear(heard, 0);
  live.hear(heard, 0);
  live.hear(`${heard} you`, 0);
  const whole = "And so my fellow Americans. Ask not what your country can do for you. Ask what";
  assertEquals(live.finish(whole), "you. Ask what ");
});

Deno.test("live: words typed from after a cut are not typed again with the next piece", () => {
  const live = new LiveText();
  const heard = "30 years. And so, my fellow Americans, ask not what your country";
  live.hear(heard, 0);
  live.hear(heard, 0);
  assertEquals(live.finish("30 years. And so, my fellow Americans."), "");
  live.hear("Ask not what your country can do", 0);
  assertEquals(live.hear("Ask not what your country can do for you.", 0), "country can do ");
  assertEquals(live.finish("Ask not what your country can do for you."), "for you. ");
});

Deno.test("live: the last word is typed in a pause, and what follows goes on from it", () => {
  const live = new LiveText();
  assertEquals(live.hear("Hello there.", 2), "");
  assertEquals(live.hear("Hello there.", 2.7), "Hello ");
  assertEquals(live.hear("Hello there.", 3.4), "there. ");
  assertEquals(live.hear("Hello there.", 4.1), "");
  assertEquals(live.hear("Hello there, my friend.", 5), "");
  assertEquals(live.hear("Hello there, my friend.", 5.7), "my ");
  assertEquals(live.finish("Hello there, my friend."), "friend. ");
});

Deno.test("live: typing goes on when a typed word is heard differently for good", () => {
  const live = new LiveText();
  live.hear("Ergriff auch alles", 0);
  assertEquals(live.hear("Ergriff auch alles", 0), "Ergriff auch ");
  assertEquals(live.hear("Er griff auch alles an, was", 0), "");
  assertEquals(live.hear("Er griff auch alles an, was ins", 0), "alles an, was ");
  // Something else altogether is not trusted.
  live.hear("Nur das hier und sonst nichts", 0);
  assertEquals(live.hear("Nur das hier und sonst nichts", 0), "");
  assertEquals(live.finish("Er griff auch alles an, was ins Wasser kam."), "ins Wasser kam. ");
});

Deno.test("live: writing without spaces goes by character", () => {
  assertEquals(words("今日は GPU です。").join("|"), "今|日|は|GPU |で|す|。");
  const live = new LiveText();
  live.hear("今日は", 0);
  assertEquals(live.hear("今日は晴れ", 0), "今日は");
  assertEquals(live.finish("今日は晴れです。"), "晴れです。");
});

Deno.test("silence is told from speech", () => {
  assert(isSilent(new Float32Array(RATE)));
  assert(!isSilent(speech(2, 0, 1.5)));
  assertEquals(level(new Float32Array(1600)), 0);
  assert(level(speech(1, 0, 0)) > 0.4);
  assertEquals(quietestPoint(new Float32Array(100), 0, 100), 50);
});

Deno.test("settings from a file are checked", () => {
  assertEquals(sanitizeConfig(null), DEFAULT_CONFIG);
  assertEquals(sanitizeConfig({ model: "gone", language: "xx", device: 3 }), DEFAULT_CONFIG);
  const mine = {
    model: "parakeet-ultra",
    language: "fi",
    device: "cpu",
    live: false,
    muteVrchat: false,
  };
  assertEquals(sanitizeConfig(mine), mine as typeof DEFAULT_CONFIG);
  // Cantonese is one of Qwen's.
  assertEquals(sanitizeConfig({ ...mine, language: "yue" }).language, null);
});

Deno.test("the engine's package has a hash on every system PetPlay runs on", () => {
  assert(enginePackage("windows", "x86_64")!.url.includes("win32-x64"));
  assert(enginePackage("linux", "x86_64"));
  assert(enginePackage("linux", "aarch64"));
  assertEquals(enginePackage("darwin", "aarch64"), null);
});

Deno.test("only plain files of the package itself come out of an archive", () => {
  const entry = (name: string, body: string) => {
    const block = new Uint8Array(1024);
    const put = (at: number, text: string) => block.set(new TextEncoder().encode(text), at);
    put(0, name);
    put(124, body.length.toString(8).padStart(11, "0"));
    put(156, "0");
    put(512, body);
    return block;
  };
  const tar = new Uint8Array(4096);
  tar.set(entry("package/a.so", "abc"), 0);
  tar.set(entry("package/../../evil", "x"), 1024);
  tar.set(entry("package/licenses/L", "x"), 2048);
  const files = [...tarFiles(tar)].map(({ name, data }) => [name, new TextDecoder().decode(data)]);
  assertEquals(files, [["a.so", "abc"]]);
});

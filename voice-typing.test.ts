import { assert, assertEquals } from "@std/assert";
import { isSilent, level, quietestPoint, RATE, Recording } from "./audio.ts";
import { DEFAULT_CONFIG, sanitizeConfig } from "./config.ts";
import { install, tarFiles } from "./downloads.ts";
import { graphicsMemory } from "./engine.ts";
import { type Change, LiveText, words } from "./live.ts";
import { openMicrophone } from "./microphone.ts";
import { enginePackage, modelsFor } from "./models.ts";
import { type Game, isLoading, VrchatMute } from "./vrchat.ts";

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

/** What stands on the screen after each step. */
function screen(enterPress = false, lowercase = false, language?: string) {
  const live = new LiveText({ enterPress, lowercase, language });
  let text = "";
  let seconds = 0;
  const apply = (changes: Change[]) => {
    for (const { text: words, over, enter } of changes) {
      assert(text.endsWith(over), `"${text}" does not end with "${over}"`);
      assert(!over.includes("⏎"), "nothing before an Enter is erased");
      text = text.slice(0, text.length - over.length) + words + (enter ? "⏎" : "");
    }
    return text;
  };
  return {
    /** `after`: how much longer the recording is than the last time, in seconds. */
    hear: (heard: string, after = 1) => apply(live.hear(heard, seconds += after)),
    cut: (whole: string, tail: string) => apply(live.cut(whole, tail, seconds, seconds / 2)),
    finish: (heard: string) => apply(live.finish(heard)),
  };
}

Deno.test("live: every word at once, and changed when it is heard differently", () => {
  // As Qwen3 ASR heard it.
  const { hear, finish } = screen();
  assertEquals(hear("However, due to"), "However, due to");
  assertEquals(
    hear("However, due to the slow communication channels, staff."),
    "However, due to the slow communication channels, staff",
  );
  assertEquals(
    hear("However, due to the slow communication channels, styles in the West."),
    "However, due to the slow communication channels, styles in the West",
  );
  const whole = "However, due to the slow communication channels, styles in the West could lag.";
  assertEquals(finish(whole), `${whole} `);
});

Deno.test("live: what is long settled stays", () => {
  const { hear, finish } = screen();
  const rest = "one two three four five six seven eight nine ten eleven twelve";
  hear(`Ergriff auch ${rest}`);
  assertEquals(hear(`Er griff auch ${rest} thirteen`), `Ergriff auch ${rest} thirteen`);
  // A slip of the model takes nothing away.
  assertEquals(hear("Ergriff"), `Ergriff auch ${rest} thirteen`);
  assertEquals(finish(`Er griff auch ${rest} 13.`), `Ergriff auch ${rest} 13. `);
});

Deno.test("live: words from after a cut belong to the next piece", () => {
  const { hear, cut, finish } = screen();
  hear("30 years. And so, my fellow Americans, ask not what your");
  assertEquals(
    cut("30 years. And so, my fellow Americans. ask not what your cow.", "Ask not what your cow."),
    "30 years. And so, my fellow Americans. ask not what your cow",
  );
  assertEquals(
    hear("Ask not what your country can do"),
    "30 years. And so, my fellow Americans. Ask not what your country can do",
  );
  assertEquals(
    finish("Ask not what your country can do for you."),
    "30 years. And so, my fellow Americans. Ask not what your country can do for you. ",
  );
});

Deno.test("live: \"enter press\" presses Enter once, and is not typed", () => {
  const { hear, cut, finish } = screen(true);
  assertEquals(hear("See you there, enter."), "See you there, enter");
  // There may be more to come.
  assertEquals(hear("See you there. Enter press."), "See you there. ");
  assertEquals(hear("See you there. Enter press.", 0.4), "See you there. ");
  assertEquals(hear("See you there. Enter press.", 0.4), "See you there.⏎");
  assertEquals(hear("See you there. Enter, press."), "See you there.⏎");
  // Hearing the start differently changes nothing that was sent, nor does a slip.
  assertEquals(hear("See you their enter press and bring"), "See you there.⏎and bring");
  assertEquals(hear("See you"), "See you there.⏎and bring");
  assertEquals(cut("See you there. Enter press. And bring.", "And bring."), "See you there.⏎And bring");
  hear("And bring cake enter press");
  assertEquals(finish("And bring cake. Enter-press."), "See you there.⏎And bring cake.⏎");
});

Deno.test("\"press enter\" is text when you go on talking", () => {
  const { hear, finish } = screen(true);
  assertEquals(hear("Then press enter", 0.4), "Then ");
  assertEquals(hear("Then press enter to", 0.4), "Then press enter to");
  assertEquals(hear("Then press enter to continue.", 0.4), "Then press enter to continue");
  assertEquals(finish("Then press enter to continue."), "Then press enter to continue. ");
  // Heard whole, as on a processor.
  assertEquals(
    screen(true).finish("Then press enter to go on. Bye. Press enter, hello, press enter now."),
    "Then press enter to go on. Bye.⏎hello, press enter now. ",
  );
});

Deno.test("live: Enter pressed after a cut is not pressed again in the next piece", () => {
  const { hear, cut, finish } = screen(true);
  hear("One two. Three enter press");
  hear("One two. Three enter press");
  assertEquals(cut("One two. Three. Enter press.", "Three. Enter press."), "One two. Three⏎");
  assertEquals(hear("Three. Enter press."), "One two. Three⏎");
  assertEquals(finish("Three. Enter press. Four."), "One two. Three⏎Four. ");
});

Deno.test("\"press enter\" does the same, and either only when it is on", () => {
  const { hear, finish } = screen(true);
  hear("It was enter press");
  hear("It was enter pressing");
  assertEquals(finish("It was entering, pressed."), "It was entering, pressed. ");
  const other = screen(true);
  other.hear("Hello. Press enter");
  assertEquals(other.hear("Hello. Press enter."), "Hello.⏎");
  assertEquals(other.finish("Hello. Press Enter. Bye, press enter."), "Hello.⏎Bye⏎");
  assertEquals(screen().finish("Hello. Enter press."), "Hello. Enter press. ");
  assertEquals(screen().finish("Hello. Press enter."), "Hello. Press enter. ");
  assertEquals(screen(true).finish("Enter press."), "⏎");
});

Deno.test("live: what is repeated to correct it is typed once", () => {
  // As Qwen3 ASR heard it.
  const { hear, finish } = screen();
  hear("and the name of it is Medley.");
  hear("and the name of it is Bedplay.");
  assertEquals(hear("and the name of it is Pet Play. Pet Play."), "and the name of it is Pet Play");
  assertEquals(
    hear("and the name of it is Pet Play. Pet Play, you can use"),
    "and the name of it is Pet Play, you can use",
  );
  const rest = "you can use it in many games at the same time, and it also works.";
  assertEquals(
    finish(`and the name of it is Pet Play. Pet Play. Y${rest.slice(1)}`),
    `and the name of it is Pet Play. Y${rest.slice(1)} `,
  );
});

Deno.test("live: a correction right after a cut is typed once", () => {
  const { hear, cut, finish } = screen();
  hear("the name of it is bed play");
  hear("the name of it is pet play");
  assertEquals(
    cut("the name of it is pet play. Pet play.", "Pet play."),
    "the name of it is pet play",
  );
  assertEquals(finish("Pet play is great."), "the name of it is Pet play is great. ");
});

Deno.test("a mark that is said leaves only the mark", () => {
  const whole = (heard: string) => screen(true).finish(heard);
  // As Qwen3 ASR and Cohere's Nano heard them.
  assertEquals(whole("That is so cool! Exclamation."), "That is so cool! ");
  assertEquals(whole("That is so cool! Exclamation mark!"), "That is so cool! ");
  assertEquals(whole("That is so cool. Exclamation mark."), "That is so cool! ");
  assertEquals(whole("Cool! Exclamation point. See you."), "Cool! See you. ");
  assertEquals(whole("Are you coming? Question mark. I am ready."), "Are you coming? I am ready. ");
  assertEquals(whole("Cool! Exclamation mark. Press enter."), "Cool!⏎");
  for (
    const text of [
      "You should put an exclamation mark at the end of that sentence. ",
      "That was a good question mark. Thank you. ",
      "Wow! Exclamation marks are fun. ",
      "Wow! Exclamation mark is what it says. ",
      "Wait... Exclamation. ",
    ]
  ) assertEquals(whole(text), text);
  assertEquals(screen(false, true).finish("So cool. Exclamation mark."), "so cool! ");
});

Deno.test("live: a mark that is said leaves only the mark, also across a cut", () => {
  const { hear, cut, finish } = screen(true);
  assertEquals(hear("That is so cool."), "That is so cool");
  assertEquals(hear("That is so cool exclamation."), "That is so cool exclamation");
  assertEquals(hear("That is so cool! Exclamation."), "That is so cool!");
  assertEquals(hear("That is so cool! Exclamation mark."), "That is so cool!");
  assertEquals(
    cut("That is so cool! Exclamation mark. See you.", "Exclamation mark. See you."),
    "That is so cool! See you",
  );
  assertEquals(hear("Exclamation mark. See you tomorrow."), "That is so cool! See you tomorrow");
  assertEquals(finish("Exclamation mark. See you tomorrow."), "That is so cool! See you tomorrow. ");
  // Heard in whole pieces.
  const other = screen();
  other.finish("Are you coming?");
  assertEquals(other.finish("Question mark. I am."), "Are you coming? I am. ");
  // The cut is before the last words, and nothing but the name follows it.
  const third = screen();
  third.hear("Cool! Exclamation mark");
  assertEquals(third.cut("Cool! Exclamation mark.", "Exclamation mark."), "Cool! ");
  assertEquals(third.hear("Exclamation mark. Bye"), "Cool! Bye");
});

Deno.test("live: what is meant twice stays twice", () => {
  for (
    const [first, both] of [
      ["It was very", "It was very, very good. "],
      ["I real", "I really, really like it. "],
      ["By", "Bye, bye. "],
      ["Thank you", "Thank you. Thank you. "],
      ["Turn it on", "Turn it on. Turn it off. "],
    ]
  ) {
    const { hear, finish } = screen();
    hear(first!);
    hear(both!);
    assertEquals(finish(both!), both);
  }
});

Deno.test("lowercase mode: no capitals, commas, apostrophes or periods", () => {
  const { hear, cut, finish } = screen(true, true);
  assertEquals(hear("Well, I'm"), "well im");
  assertEquals(hear("Well, I’m at PetPlay.fi. It's"), "well im at petplay.fi its");
  assertEquals(
    cut("Well, I’m at PetPlay.fi. It's 3.5, or 3,000.", "It's 3.5, or 3,000."),
    "well im at petplay.fi its 3.5 or 3,000",
  );
  hear("It's 3.5, or 3,000. Press enter.");
  assertEquals(
    hear("It's 3.5, or 3,000. Press enter."),
    "well im at petplay.fi its 3.5 or 3,000⏎",
  );
  assertEquals(
    finish("It's 3.5, or 3,000. Press enter. Really? Wait... \"Yes.\" Oh, no!"),
    "well im at petplay.fi its 3.5 or 3,000⏎really? wait \"yes\" oh no! ",
  );
  // Heard whole, a pause still shows by the period that is not typed.
  assertEquals(screen(true, true).finish("Hello, you. Press enter. Bye."), "hello you⏎bye ");
  assertEquals(screen(false, true).finish("今日は、晴れです。明日も。"), "今日は 晴れです 明日も ");
  assertEquals(screen(false, true, "tr").finish("Işık, İyi."), "ışık iyi ");
});

Deno.test("live: writing without spaces goes by character", () => {
  assertEquals(words("今日は GPU です。").join("|"), "今|日|は|GPU |で|す|。");
  const { hear, finish } = screen();
  assertEquals(hear("今日は。"), "今日は");
  assertEquals(finish("今日は晴れです。"), "今日は晴れです。");
});

Deno.test("silence is told from speech", () => {
  assert(isSilent(new Float32Array(RATE)));
  assert(!isSilent(speech(2, 0, 1.5)));
  assertEquals(level(new Float32Array(1600)), 0);
  assert(level(speech(1, 0, 0)) > 0.4);
  assertEquals(quietestPoint(new Float32Array(100), 0, 100), 50);
});

/** A VRChat that ignores its voice button while it loads, and `mute` that uses it. */
function vrchat(muted: boolean, inWorld = true) {
  const game = { muted, inWorld, presses: 0, unmuted: 0 };
  const api: Game = {
    isMuted: () => Promise.resolve(game.muted),
    isInWorld: () => Promise.resolve(game.inWorld),
    pressVoice: () => {
      game.presses++;
      if (game.inWorld) game.muted = !game.muted;
      return Promise.resolve();
    },
  };
  const mute = new VrchatMute(() => Promise.resolve(api));
  return { game, mute, start: (on = true) => mute.start(on, () => game.unmuted++) };
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

Deno.test("VRChat is muted while recording, and only then", async () => {
  const { game, mute, start } = vrchat(false);
  start();
  await pause(300);
  assertEquals(game, { muted: true, inWorld: true, presses: 1, unmuted: 0 });
  await mute.stop();
  assertEquals(game, { muted: false, inWorld: true, presses: 2, unmuted: 0 });
  // Muted before: left so.
  game.muted = true;
  start();
  await pause(300);
  await mute.stop();
  assertEquals(game, { muted: true, inWorld: true, presses: 2, unmuted: 0 });
});

Deno.test("a VRChat that never sends anything is not taken for one that loads", () => {
  assertEquals([null, 0, 3_000, 10_000, 90_000].map(isLoading), [false, false, false, true, false]);
});

Deno.test("a recording started while a world loads is muted in the world", async () => {
  const { game, mute, start } = vrchat(false, false);
  start();
  await pause(500);
  assertEquals(game.presses, 0);
  game.inWorld = true;
  await pause(500);
  assertEquals(game.muted, true);
  // Ended while the next world loads: unmuted there.
  game.inWorld = false;
  const stopped = mute.stop();
  await pause(500);
  assertEquals(game.muted, true);
  game.inWorld = true;
  await stopped;
  assertEquals(game, { muted: false, inWorld: true, presses: 2, unmuted: 0 });
});

Deno.test("a recording started before the last has unmuted stays muted, and unmutes at its end", async () => {
  const { game, mute, start } = vrchat(false);
  start();
  await pause(300);
  game.inWorld = false;
  void mute.stop();
  await pause(300);
  start();
  game.inWorld = true;
  await pause(600);
  assertEquals(game, { muted: true, inWorld: true, presses: 1, unmuted: 0 });
  await mute.stop();
  assertEquals(game.muted, false);
});

Deno.test("unmuting in VRChat is noticed, but not being unmuted all along", async () => {
  const { game, mute, start } = vrchat(false);
  start();
  await pause(300);
  game.muted = false;
  await pause(700);
  assertEquals(game.unmuted, 1);
  await mute.stop();
  assertEquals(game, { muted: false, inWorld: true, presses: 1, unmuted: 1 });
  // Told not to mute.
  start(false);
  await pause(500);
  assertEquals([game.unmuted, game.presses], [1, 1]);
  game.muted = true;
  await pause(300);
  // What it says while a world loads does not count.
  game.muted = game.inWorld = false;
  await pause(600);
  assertEquals(game.unmuted, 1);
  game.inWorld = true;
  await pause(600);
  assertEquals([game.unmuted, game.presses], [2, 1]);
  await mute.stop();
});

Deno.test("settings from a file are checked", () => {
  assertEquals(sanitizeConfig(null), DEFAULT_CONFIG);
  assertEquals(sanitizeConfig({ model: "gone", language: "xx", device: 3 }), DEFAULT_CONFIG);
  const mine = {
    model: "parakeet-ultra",
    language: "fi",
    device: "cpu",
    live: false,
    enterPress: true,
    lowercase: true,
    muteVrchat: false,
  };
  assertEquals(sanitizeConfig(mine), mine as typeof DEFAULT_CONFIG);
  assertEquals(sanitizeConfig({ model: "auto", language: "fi" }).language, "fi");
  assertEquals(sanitizeConfig({ model: "cohere-2", language: "fi" }).language, null);
  assertEquals(sanitizeConfig({ model: "auto", language: "ja" }).language, "ja");
  // Cantonese is one of Qwen's.
  assertEquals(sanitizeConfig({ ...mine, language: "yue" }).language, null);
});

Deno.test("the automatic model is Nano on a processor, and has it to fall back on", () => {
  const ids = (id: string, device: "auto" | "gpu" | "cpu", language: string | null = null) =>
    modelsFor(id, device, language).map((m) => m.id);
  assertEquals(ids("auto", "auto"), ["qwen3-asr-1.7b", "cohere-2-nano"]);
  // Nano has no Finnish.
  assertEquals(ids("auto", "auto", "fi"), ["qwen3-asr-1.7b", "qwen3-asr-0.6b"]);
  assertEquals(ids("auto", "cpu", "ja"), ["cohere-2-nano"]);
  assertEquals(ids("auto", "gpu"), ["qwen3-asr-1.7b"]);
  assertEquals(ids("auto", "cpu"), ["cohere-2-nano"]);
  assertEquals(ids("parakeet-ultra", "auto"), ["parakeet-ultra"]);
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

// Downloads 20 MB, so only when asked to, as PetPlay's CI does on every system.
Deno.test({
  name: "the engine opens on this system",
  ignore: !Deno.env.get("VOICE_TYPING_ENGINE_TEST"),
  // It cannot be closed again.
  sanitizeResources: false,
  async fn() {
    const { libraryDir } = await install([], AbortSignal.timeout(120_000), () => {});
    assert(await graphicsMemory(libraryDir) >= 0);
  },
});

Deno.test({
  name: "the Windows microphone opens and closes, or says why not",
  ignore: Deno.build.os !== "windows",
  async fn() {
    try {
      const microphone = await openMicrophone(() => {}, () => {});
      await microphone.stop();
    } catch (error) {
      // As on a CI machine, which has none.
      assert((error as Error).message.includes("the microphone did not open"), String(error));
    }
  },
});

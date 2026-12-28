import { assert, assertEquals } from "@std/assert";
import { isSilent, level, quietestPoint, RATE, Recording } from "./audio.ts";
import { DEFAULT_CONFIG, sanitizeConfig } from "./config.ts";
import { tarFiles } from "./downloads.ts";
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
  const mine = { model: "parakeet-ultra", language: "fi", device: "cpu", muteVrchat: false };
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

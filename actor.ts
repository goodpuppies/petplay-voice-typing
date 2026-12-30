/**
 * Voice typing's own actor: the button's presses, the downloads, the listening process and what
 * comes of it. Tap the button to start and tap to end, or hold it while talking.
 */
import { dirname, join } from "@std/path";
import { actorState, PostMan } from "@petplay/submodules/stageforge/mod.ts";
import { configDir } from "@petplay/classes/appPaths.ts";
import { childProcessArgs } from "@petplay/classes/childModule.ts";
import { getPetplayLogger, initLogging } from "@petplay/classes/logging.ts";
import type { KeyboardButtonPress, KeyboardButtonState } from "@petplay/classes/mods/mod.ts";
import { setKeyboardButton } from "@petplay/classes/mods/keyboardButton.ts";
import { hideHudMessage, showHudMessage } from "@petplay/classes/toaster.ts";
import { pressEnter, typeText } from "@petplay/classes/typeText.ts";
import { BUTTON_ID, sanitizeConfig, type VoiceConfig, type VoiceStatus } from "./config.ts";
import { install, looksInstalled } from "./downloads.ts";
import { modelsFor } from "./models.ts";
import { type FromWorker, LINE_MARK, type ToWorker, type WorkerOptions } from "./protocol.ts";
import { muteInVrchat, unmutedInVrchat } from "./vrchat.ts";

initLogging({ actor: "voiceTyping" });
const log = getPetplayLogger(["voiceTyping"]);

/** Held longer than this, the button works as push to talk. */
const HOLD_MS = 500;
/** Ended sooner than this without a word, it was pressed by mistake: nothing to tell about. */
const MISTAKE_MS = 1_500;
const LONGEST_MS = 5 * 60_000;
/** The model holds gigabytes, so it leaves when it has not been used for this long. */
const UNLOAD_MS = 5 * 60_000;
const DOWNLOAD_MESSAGE = "voice-typing-download";
const STDERR_TAIL = 2_000;

const configPath = join(configDir(), "voice-typing.json");

function loadConfig(): VoiceConfig {
  try {
    return sanitizeConfig(JSON.parse(Deno.readTextFileSync(configPath)));
  } catch {
    return sanitizeConfig(null);
  }
}

const state = actorState({
  name: "voice_typing",
  config: loadConfig(),
  phase: "idle" as VoiceStatus["phase"],
  progress: null as number | null,
  installed: false,
  runsOn: null as string | null,
  problem: null as string | null,
});

const modelsOf = ({ model, device, language }: VoiceConfig) => modelsFor(model, device, language);
const chosenModels = () => modelsOf(state.config);
const sameModels = (a: VoiceConfig, b: VoiceConfig) =>
  modelsOf(a).map(({ id }) => id).join() === modelsOf(b).map(({ id }) => id).join();
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const button = (shown: KeyboardButtonState) => void setKeyboardButton(BUTTON_ID, shown);

function show(phase: VoiceStatus["phase"]): void {
  state.phase = phase;
  if (phase === "recording") {
    button({ icon: "mic", active: true, label: "Listening", fill: 0 });
  } else if (phase === "working") {
    button({ icon: "more_horiz", active: true, label: "Writing", fill: null });
  } else if (phase === "idle") {
    button({ icon: "mic", active: false, label: null, fill: null });
  }
}

function problem(message: string): void {
  // Not a warning: Toaster shows those too, and this has its own message.
  log.info("voice typing: {message}", { message });
  state.problem = message;
  show("idle");
  void showHudMessage({ kind: "warning", text: `Voice typing: ${message}` });
}

// The listening process.

type Worker = { process: Deno.ChildProcess; send(message: ToWorker): void };
let worker: Worker | null = null;
let unloadTimer: ReturnType<typeof setTimeout> | undefined;

function startWorker(options: WorkerOptions): Worker {
  const process = new Deno.Command(Deno.execPath(), {
    args: childProcessArgs(new URL("./worker.ts", import.meta.url), [JSON.stringify(options)]),
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const input = process.stdin.getWriter();
  const encoder = new TextEncoder();
  const mine: Worker = {
    process,
    send: (message) => {
      void input.write(encoder.encode(`${JSON.stringify(message)}\n`)).catch(() => {});
    },
  };
  let stderr = "";
  void (async () => {
    for await (const text of process.stderr.pipeThrough(new TextDecoderStream())) {
      stderr = (stderr + text).slice(-STDERR_TAIL);
    }
  })().catch(() => {});
  void (async () => {
    let buffered = "";
    for await (const text of process.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (buffered + text).split("\n");
      buffered = lines.pop()!;
      for (const line of lines) {
        if (worker !== mine || !line.startsWith(LINE_MARK)) continue;
        heard(JSON.parse(line.slice(LINE_MARK.length)) as FromWorker);
      }
    }
  })().catch(() => {});
  void process.status.then(({ code, signal }) => {
    if (worker !== mine) return;
    worker = null;
    state.runsOn = null;
    log.error("the speech process ended ({code}): {stderr}", { code: signal ?? code, stderr });
    if (state.phase === "recording" || state.phase === "working") {
      finish();
      problem("the speech engine crashed");
    }
  });
  return mine;
}

function stopWorker(): void {
  clearTimeout(unloadTimer);
  const old = worker;
  worker = null;
  state.runsOn = null;
  try {
    old?.process.kill("SIGKILL");
  } catch {
    // Already gone.
  }
}

function heard(message: FromWorker): void {
  switch (message.is) {
    case "loaded":
      state.runsOn = `${message.backend} (${message.model})`;
      log.info("{model} loaded on {backend}", { model: message.model, backend: message.backend });
      return;
    case "level":
      if (state.phase === "recording") button({ fill: message.level });
      return;
    case "words":
      type(message.text, message.over, message.enter === true);
      return;
    case "done":
      finish();
      show("idle");
      if (message.silent && listenedMs >= MISTAKE_MS) problem("heard nothing. Is the right microphone your default?");
      return;
    case "error":
      if (message.fatal) stopWorker();
      if (state.phase === "recording" || state.phase === "working" || message.fatal) {
        finish();
        problem(message.message);
      }
  }
}

/** One after another: pieces of a sentence must not pass each other. */
let typing: Promise<void> = Promise.resolve();

function type(text: string, over: string, enter: boolean): void {
  typing = typing.then(async () => {
    if (!await typeText(text, over) || enter && !await pressEnter()) {
      problem("there is no keyboard to type with");
    }
  }).catch((error) => problem(messageOf(error)));
}

// Recording.

let pressedAt = 0;
let startedAt = 0;
let listenedMs = 0;
let limit: ReturnType<typeof setTimeout> | undefined;
/** The way back from muting, in order: a short dictation can end before VRChat has muted. */
let unmute: Promise<(() => Promise<void>) | null> = Promise.resolve(null);
let preparing: AbortController | null = null;
/** Ends the watch for the user unmuting themselves. */
let listening: AbortController | null = null;

async function begin(input?: string): Promise<void> {
  if (state.phase !== "idle") return;
  state.problem = null;
  clearTimeout(unloadTimer);
  if (!worker) {
    if (!await prepare()) return;
  }
  const { language, live, enterPress, lowercase } = state.config;
  worker!.send({ do: "start", language, live, enterPress, lowercase, input });
  show("recording");
  startedAt = performance.now();
  limit = setTimeout(end, LONGEST_MS);
  // A recording from a file says nothing aloud.
  if (state.config.muteVrchat && input == null) {
    unmute = unmute.then(() => muteInVrchat()).catch(() => null);
  }
  if (input == null) {
    listening?.abort();
    const { signal } = listening = new AbortController();
    // Who unmutes talks to the room, not to the keyboard.
    void unmutedInVrchat(signal).then((unmuted) => unmuted && end()).catch(() => {});
  }
}

function end(): void {
  if (state.phase !== "recording") return;
  show("working");
  listenedMs = performance.now() - startedAt;
  listening?.abort();
  clearTimeout(limit);
  worker?.send({ do: "stop" });
  restoreVoice();
}

function restoreVoice(): Promise<void> {
  const restoring = unmute.then((restore) => restore?.()).catch(() => {});
  unmute = restoring.then(() => null);
  return restoring;
}

/** After a recording, however it went. */
function finish(): void {
  listening?.abort();
  clearTimeout(limit);
  clearTimeout(unloadTimer);
  void restoreVoice();
  unloadTimer = setTimeout(stopWorker, UNLOAD_MS);
}

/** Starts the process if the model is here; else gets it, and the user presses again after. */
async function prepare(): Promise<boolean> {
  const models = chosenModels();
  const here = await looksInstalled(models);
  // Pressed twice, or changed in the settings meanwhile.
  if (state.phase !== "idle" || preparing) return false;
  const mine = preparing = new AbortController();
  if (!here) {
    state.phase = "downloading";
    state.progress = 0;
    button({ icon: "mic", active: false, label: "Downloading 0%", fill: 0 });
    void showHudMessage({
      id: DOWNLOAD_MESSAGE,
      text: "Getting voice typing ready",
      progress: 0,
    });
  }
  try {
    let shown = 0;
    const installed = await install(models, mine.signal, (part) => {
      state.progress = part;
      const percent = Math.floor(part * 100);
      if (percent === shown) return;
      shown = percent;
      button({ label: `Downloading ${percent}%`, fill: part });
      void showHudMessage({
        id: DOWNLOAD_MESSAGE,
        text: "Getting voice typing ready",
        // 1 would end the message, and the file is checked first.
        progress: Math.min(0.99, part),
      });
    });
    state.installed = true;
    worker = startWorker({ ...installed, device: state.config.device });
    if (here) return true;
    show("idle");
    void hideHudMessage(DOWNLOAD_MESSAGE);
    void showHudMessage({ icon: "🎤", text: "Voice typing is ready" });
    unloadTimer = setTimeout(stopWorker, UNLOAD_MS);
    return false;
  } catch (error) {
    void hideHudMessage(DOWNLOAD_MESSAGE);
    if (mine.signal.aborted) show("idle");
    else problem(messageOf(error));
    return false;
  } finally {
    state.progress = null;
    preparing = null;
  }
}

function press({ pressed }: KeyboardButtonPress): void {
  if (pressed) {
    if (state.phase === "recording") {
      pressedAt = 0;
      end();
      return;
    }
    pressedAt = performance.now();
    void begin().catch((error) => problem(messageOf(error)));
  } else if (pressedAt > 0 && performance.now() - pressedAt > HOLD_MS) {
    end();
  }
}

// Settings.

async function updateConfig(patch: Partial<VoiceConfig>): Promise<VoiceStatus> {
  const before = state.config;
  state.config = sanitizeConfig({ ...before, ...(patch ?? {}) });
  try {
    await Deno.mkdir(dirname(configPath), { recursive: true });
    await Deno.writeTextFile(configPath, JSON.stringify(state.config, null, 2));
  } catch (error) {
    log.warning("settings not saved: {error}", { error: String(error) });
  }
  // With the automatic model, the language has a say too.
  if (before.device !== state.config.device || !sameModels(before, state.config)) {
    preparing?.abort();
    if (state.phase === "recording" || state.phase === "working") {
      finish();
      show("idle");
    }
    stopWorker();
    state.problem = null;
    state.installed = await looksInstalled(chosenModels());
  }
  return status();
}

function status(): VoiceStatus {
  const { config, phase, progress, installed, runsOn, problem } = state;
  return { config, phase, progress, installed, runsOn, problem };
}

new PostMan(
  state,
  {
    __INIT__: () => {
      void looksInstalled(chosenModels()).then((here) => state.installed = here);
    },
    BUTTON: press,
    GETSTATE: () => status(),
    UPDATECONFIG: updateConfig,
    /** Gets the model without waiting for the first press. */
    DOWNLOAD: () => {
      if (state.phase === "idle" && !worker) void prepare();
      return status();
    },
    CANCELDOWNLOAD: () => {
      if (state.phase === "downloading") preparing?.abort();
      return status();
    },
    /** For tests: types what a 16 kHz mono WAV file says, instead of the microphone. */
    DICTATEFILE: async (payload: { path: string }) => {
      await begin(payload.path);
      return status();
    },
    STOPDICTATION: () => {
      end();
      return status();
    },
    __SHUTDOWN__: async () => {
      preparing?.abort();
      listening?.abort();
      clearTimeout(limit);
      stopWorker();
      await restoreVoice();
    },
  } as const,
);

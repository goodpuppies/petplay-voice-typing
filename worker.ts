/**
 * The process that listens and transcribes, started by `actor.ts`. It loads the model at once and
 * can record meanwhile. Ending it frees the model's memory.
 */
import { isSilent, level, RATE, Recording } from "./audio.ts";
import { type Engine, openEngine } from "./engine.ts";
import { type Change, LiveText } from "./live.ts";
import { type Microphone, openMicrophone, playFile } from "./microphone.ts";
import { type FromWorker, LINE_MARK, type ToWorker, type WorkerOptions } from "./protocol.ts";

const encoder = new TextEncoder();
function send(message: FromWorker): void {
  Deno.stdout.writeSync(encoder.encode(`${LINE_MARK}${JSON.stringify(message)}\n`));
}
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

const options = JSON.parse(Deno.args[0]!) as WorkerOptions;
// The game needs the other half, and threads waiting for each other are slower than fewer of them.
const threads = Math.max(2, Math.floor(navigator.hardwareConcurrency / 2));

const engine: Promise<Engine> = openEngine({ ...options, threads });
engine.then(
  ({ backend, model }) => send({ is: "loaded", backend, model: model.name }),
  (error) => send({ is: "error", message: messageOf(error), fatal: true }),
);

/** Between two listens to the same piece: at least this, and most of the time leaves the GPU or processor free. */
const LIVE_PAUSE_MS = 300;
const LIVE_PAUSE_PER_PASS = 2;
/** Less than this is only guessed at. */
const LIVE_LEAST = RATE;

type Session = {
  recording: Recording;
  microphone: Promise<Microphone>;
  language: string | undefined;
  /** Pieces in order. */
  transcribing: Promise<void>;
  live: LiveText;
  /** Pieces are heard while they grow. */
  growing: boolean;
  /** Words kept until the end, unless they are wanted at once. */
  kept: Change[] | null;
  heard: boolean;
  stopping: boolean;
};
let session: Session | null = null;

function transcribe(to: Session, pcm: Float32Array<ArrayBuffer>, last: boolean): void {
  // The model makes words up when there are none.
  if (isSilent(pcm)) return;
  to.heard = true;
  const tail = to.recording.pending;
  to.transcribing = to.transcribing.then(async () => {
    const hear = async (sound: Float32Array<ArrayBuffer>) =>
      (await (await engine).transcribe(sound, to.language)).text;
    if (last || !to.growing) return sendWords(to, to.live.finish(await hear(pcm)));
    // A cut falls in a pause, just where someone repeats a word to correct it: hear both sides.
    const whole = new Float32Array(pcm.length + tail.length);
    whole.set(pcm);
    whole.set(tail, pcm.length);
    const after = isSilent(tail) ? "" : await hear(tail);
    sendWords(to, to.live.cut(await hear(whole), after, whole.length / RATE, tail.length / RATE));
  });
  // Reported when the recording ends.
  to.transcribing.catch(() => {});
}

function sendWords(from: Session, changes: Change[]): void {
  for (const change of changes) {
    const before = from.kept?.at(-1);
    if (!from.kept) send({ is: "words", ...change });
    else if (!before || before.enter) from.kept.push({ ...change });
    else {
      before.text += change.text;
      before.enter = change.enter;
    }
  }
}

/** Listens again and again to the piece being spoken, if the model is fast enough where it runs. */
async function listenLive(to: Session): Promise<void> {
  const { backend, model } = await engine;
  if (backend.toLowerCase() === "cpu" && !model.quick) return;
  to.growing = true;
  let pause = LIVE_PAUSE_MS;
  while (session === to) {
    await new Promise((resolve) => setTimeout(resolve, pause));
    // A finished piece goes first, and starts the text anew.
    await to.transcribing;
    if (session !== to || to.stopping) return;
    const pcm = to.recording.pending;
    if (pcm.length < LIVE_LEAST || isSilent(pcm)) continue;
    const started = performance.now();
    to.transcribing = to.transcribing.then(async () => {
      const { text } = await (await engine).transcribe(pcm, to.language);
      sendWords(to, to.live.hear(text, pcm.length / RATE));
    });
    await to.transcribing;
    pause = Math.max(LIVE_PAUSE_MS, (performance.now() - started) * LIVE_PAUSE_PER_PASS);
  }
}

function start(message: Extract<ToWorker, { do: "start" }>): void {
  if (session) return;
  const mine: Session = session = {
    // Long pieces are more accurate; shorter ones keep a processor busy while you still talk.
    recording: new Recording(8, 14),
    microphone: null!,
    language: message.language ?? undefined,
    transcribing: Promise.resolve(),
    live: new LiveText({
      enterPress: message.enterPress,
      lowercase: message.lowercase,
      language: message.language ?? undefined,
    }),
    growing: false,
    kept: message.live ? null : [],
    heard: false,
    stopping: false,
  };
  void engine.then(({ backend }) => {
    if (backend.toLowerCase() === "cpu") return;
    // Not much longer: when the language changes in a piece, the model may skip what came before.
    mine.recording.shortest = 12;
    mine.recording.longest = 20;
  }).catch(() => {});
  const onSound = (pcm: Float32Array) => {
    if (session !== mine) return;
    send({ is: "level", level: level(pcm) });
    const piece = mine.recording.add(pcm);
    if (piece) transcribe(mine, piece, false);
  };
  const fail = (error: unknown) => {
    if (session !== mine) return;
    session = null;
    send({ is: "error", message: messageOf(error), fatal: false });
  };
  mine.microphone = message.input
    ? playFile(message.input, onSound)
    : openMicrophone(onSound, fail);
  mine.microphone.catch(fail);
  // Its errors are reported when the recording ends.
  if (message.live) void listenLive(mine).catch(() => {});
}

async function stop(): Promise<void> {
  const ending = session;
  if (!ending || ending.stopping) return;
  ending.stopping = true;
  try {
    // The last sound still arrives while it stops.
    await (await ending.microphone).stop();
    session = null;
    transcribe(ending, ending.recording.finish(), true);
    await ending.transcribing;
    for (const change of ending.kept ?? []) send({ is: "words", ...change });
    send({ is: "done", silent: !ending.heard });
  } catch (error) {
    session = null;
    send({ is: "error", message: messageOf(error), fatal: false });
  }
}

let buffered = "";
for await (const text of Deno.stdin.readable.pipeThrough(new TextDecoderStream())) {
  const lines = (buffered + text).split("\n");
  buffered = lines.pop()!;
  for (const line of lines) {
    const message = JSON.parse(line) as ToWorker;
    if (message.do === "start") start(message);
    else void stop();
  }
}
// PetPlay is gone. Unloading while the model works crashes, so just end.
Deno.exit(0);

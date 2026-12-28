/**
 * The process that listens and transcribes, started by `actor.ts`. It loads the model at once and
 * can record meanwhile. Ending it frees the model's memory.
 */
import { isSilent, level, Recording } from "./audio.ts";
import { type Engine, openEngine } from "./engine.ts";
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
  ({ backend }) => send({ is: "loaded", backend }),
  (error) => send({ is: "error", message: messageOf(error), fatal: true }),
);

type Session = {
  recording: Recording;
  microphone: Promise<Microphone>;
  language: string | undefined;
  /** Pieces in order, and the text of those done. */
  transcribing: Promise<string[]>;
  heard: boolean;
};
let session: Session | null = null;

function transcribe(to: Session, pcm: Float32Array<ArrayBuffer>): void {
  // The model makes words up when there are none.
  if (isSilent(pcm)) return;
  to.heard = true;
  to.transcribing = to.transcribing.then(async (texts) => {
    const { text } = await (await engine).transcribe(pcm, to.language);
    return text === "" ? texts : [...texts, text];
  });
  // Reported when the recording ends.
  to.transcribing.catch(() => {});
}

function start(message: Extract<ToWorker, { do: "start" }>): void {
  if (session) return;
  const mine: Session = session = {
    // Long pieces are more accurate; shorter ones keep a processor busy while you still talk.
    recording: new Recording(8, 14),
    microphone: null!,
    language: message.language ?? undefined,
    transcribing: Promise.resolve([]),
    heard: false,
  };
  void engine.then(({ backend }) => {
    if (backend.toLowerCase() === "cpu") return;
    mine.recording.shortest = 20;
    mine.recording.longest = 35;
  }).catch(() => {});
  const onSound = (pcm: Float32Array) => {
    if (session !== mine) return;
    send({ is: "level", level: level(pcm) });
    const piece = mine.recording.add(pcm);
    if (piece) transcribe(mine, piece);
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
}

async function stop(): Promise<void> {
  const ending = session;
  if (!ending) return;
  try {
    // The last sound still arrives while it stops.
    await (await ending.microphone).stop();
    session = null;
    transcribe(ending, ending.recording.finish());
    const text = (await ending.transcribing).join(" ");
    send({ is: "text", text, silent: !ending.heard });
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

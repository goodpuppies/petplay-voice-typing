/** The system's default microphone as 16 kHz mono, without anything to install or compile. */
import { boundCommand } from "@petplay/classes/parentProcess.ts";
import { RATE, readWav } from "./audio.ts";

export type Microphone = { stop(): Promise<void> };
type OnSound = (pcm: Float32Array) => void;
type OnFailure = (message: string) => void;

export async function openMicrophone(onSound: OnSound, onFailure: OnFailure): Promise<Microphone> {
  return Deno.build.os === "windows"
    ? openWaveIn(onSound, onFailure)
    : await openRecorder(onSound, onFailure);
}

/** A recording in place of the microphone, at the speed of speech. For tests. */
export async function playFile(path: string, onSound: OnSound): Promise<Microphone> {
  const pcm = readWav(await Deno.readFile(path));
  const step = RATE / 10;
  let at = 0;
  const timer = setInterval(() => {
    if (at < pcm.length) onSound(pcm.slice(at, at += step));
  }, 100);
  return {
    stop() {
      clearInterval(timer);
      return Promise.resolve();
    },
  };
}

// Linux: PipeWire's own recorder, else PulseAudio's or ALSA's.

const RECORDERS: [string, string[]][] = [
  ["pw-record", ["--raw", "--rate=16000", "--channels=1", "--format=f32", "-"]],
  ["parec", ["--raw", "--rate=16000", "--channels=1", "--format=float32le", "--latency-msec=50"]],
  ["arecord", ["-q", "-t", "raw", "-f", "FLOAT_LE", "-r", "16000", "-c", "1"]],
];

async function openRecorder(onSound: OnSound, onFailure: OnFailure): Promise<Microphone> {
  for (const [command, args] of RECORDERS) {
    let child: Deno.ChildProcess;
    try {
      child = boundCommand(command, { args, stdin: "null", stdout: "piped", stderr: "null" })
        .spawn();
    } catch {
      continue;
    }
    // One that does not know its arguments ends at once.
    const failed = await Promise.race([
      child.status.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 60)),
    ]);
    if (failed) {
      await child.stdout.cancel();
      continue;
    }
    let stopping = false;
    const reading = (async () => {
      // Samples can be split between two reads.
      let rest = new Uint8Array(0);
      for await (const bytes of child.stdout) {
        const all = new Uint8Array(rest.length + bytes.length);
        all.set(rest);
        all.set(bytes, rest.length);
        const whole = all.length - all.length % 4;
        rest = all.slice(whole);
        if (whole > 0) onSound(new Float32Array(all.buffer, 0, whole / 4));
      }
      if (!stopping) onFailure("the microphone stopped");
    })();
    return {
      async stop() {
        stopping = true;
        try {
          child.kill("SIGTERM");
        } catch {
          // Already gone.
        }
        await reading;
        await child.status;
      },
    };
  }
  throw new Error("no way to record: install pipewire's tools (pw-record)");
}

// Windows: winmm, which converts to the asked format and follows the default device.

const WAVE_MAPPER = 0xffffffff;
const HEADER_SIZE = 48;
const HEADER_DONE = 1;
const BUFFER_BYTES = RATE * 2 / 10;
const BUFFERS = 8;
const POLL_MS = 30;

function openWaveIn(onSound: OnSound, onFailure: OnFailure): Microphone {
  const library = Deno.dlopen("winmm.dll", {
    waveInOpen: {
      parameters: ["buffer", "u32", "buffer", "usize", "usize", "u32"],
      result: "u32",
    },
    waveInPrepareHeader: { parameters: ["pointer", "buffer", "u32"], result: "u32" },
    waveInUnprepareHeader: { parameters: ["pointer", "buffer", "u32"], result: "u32" },
    waveInAddBuffer: { parameters: ["pointer", "buffer", "u32"], result: "u32" },
    waveInStart: { parameters: ["pointer"], result: "u32" },
    waveInReset: { parameters: ["pointer"], result: "u32" },
    waveInClose: { parameters: ["pointer"], result: "u32" },
  });
  const { symbols: winmm } = library;
  // WAVEFORMATEX: 16-bit PCM, mono.
  const format = new DataView(new ArrayBuffer(18));
  format.setUint16(0, 1, true);
  format.setUint16(2, 1, true);
  format.setUint32(4, RATE, true);
  format.setUint32(8, RATE * 2, true);
  format.setUint16(12, 2, true);
  format.setUint16(14, 16, true);
  const out = new BigUint64Array(1);
  const status = winmm.waveInOpen(out, WAVE_MAPPER, new Uint8Array(format.buffer), 0n, 0n, 0);
  if (status !== 0) {
    library.close();
    throw new Error(
      `the microphone did not open (${status}): check Windows' default input device, and that ` +
        "desktop apps may use the microphone",
    );
  }
  const device = Deno.UnsafePointer.create(out[0]);
  // Windows writes into both while recording; `buffers` keeps them alive until `stop`.
  const buffers = Array.from({ length: BUFFERS }, () => {
    const data = new Uint8Array(BUFFER_BYTES);
    const header = new Uint8Array(HEADER_SIZE);
    const view = new DataView(header.buffer);
    view.setBigUint64(0, BigInt(Deno.UnsafePointer.value(Deno.UnsafePointer.of(data))), true);
    view.setUint32(8, BUFFER_BYTES, true);
    winmm.waveInPrepareHeader(device, header, HEADER_SIZE);
    winmm.waveInAddBuffer(device, header, HEADER_SIZE);
    return { data, header, view };
  });
  // They fill in turn.
  let next = 0;
  const take = (again: boolean) => {
    for (let i = 0; i < BUFFERS; i++) {
      const { data, header, view } = buffers[next]!;
      if ((view.getUint32(24, true) & HEADER_DONE) === 0) return;
      const count = view.getUint32(12, true) / 2;
      const samples = new Int16Array(data.buffer, 0, count);
      if (count > 0) onSound(Float32Array.from(samples, (sample) => sample / 32768));
      next = (next + 1) % BUFFERS;
      if (!again) continue;
      if (winmm.waveInAddBuffer(device, header, HEADER_SIZE) !== 0) {
        clearInterval(timer);
        onFailure("the microphone was unplugged");
        return;
      }
    }
  };
  const timer = setInterval(() => take(true), POLL_MS);
  winmm.waveInStart(device);
  return {
    stop() {
      clearInterval(timer);
      // Hands back every buffer, the last one part full.
      winmm.waveInReset(device);
      take(false);
      for (const { header } of buffers) winmm.waveInUnprepareHeader(device, header, HEADER_SIZE);
      winmm.waveInClose(device);
      library.close();
      return Promise.resolve();
    },
  };
}

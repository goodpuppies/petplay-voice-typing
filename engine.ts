/**
 * The speech engine, transcribe.cpp (https://github.com/handy-computer/transcribe.cpp, MIT), called
 * straight from its C API (`include/transcribe.h`, 0.6.0), so nothing has to be compiled. Only
 * `worker.ts` loads it, in a process of its own: a crash in native code must not take PetPlay along.
 *
 * Struct offsets are for 64-bit targets. `openEngine` compares the struct sizes with the library's.
 */

import type { Device } from "./config.ts";
import type { ModelFile } from "./protocol.ts";

const SYMBOLS = {
  transcribe_version: { parameters: [], result: "pointer" },
  transcribe_status_string: { parameters: ["i32"], result: "pointer" },
  transcribe_abi_struct_size: { parameters: ["i32"], result: "usize" },
  transcribe_device_count: { parameters: [], result: "i32" },
  transcribe_device_get: { parameters: ["i32"], result: "pointer" },
  transcribe_device_info_init: { parameters: ["buffer"], result: "void" },
  transcribe_device_get_info: { parameters: ["pointer", "buffer"], result: "i32" },
  transcribe_init_backends: { parameters: ["buffer"], result: "i32", nonblocking: true },
  transcribe_model_load_params_init: { parameters: ["buffer"], result: "void" },
  transcribe_model_load_file: {
    parameters: ["buffer", "buffer", "buffer"],
    result: "i32",
    nonblocking: true,
  },
  transcribe_model_backend: { parameters: ["pointer"], result: "pointer" },
  transcribe_session_params_init: { parameters: ["buffer"], result: "void" },
  transcribe_session_init: { parameters: ["pointer", "buffer", "buffer"], result: "i32" },
  transcribe_session_free: { parameters: ["pointer"], result: "void" },
  transcribe_run_params_init: { parameters: ["buffer"], result: "void" },
  transcribe_run: {
    parameters: ["pointer", "buffer", "i32", "buffer"],
    result: "i32",
    nonblocking: true,
  },
  transcribe_full_text: { parameters: ["pointer"], result: "pointer" },
  transcribe_detected_language: { parameters: ["pointer"], result: "pointer" },
} as const satisfies Deno.ForeignLibraryInterface;

const VERSION = "0.6.0";
/** `transcribe_abi_struct`: the structs used here, and their sizes. */
const MODEL_LOAD_PARAMS = { id: 0, size: 32 };
const SESSION_PARAMS = { id: 1, size: 24 };
const RUN_PARAMS = { id: 2, size: 112 };
const DEVICE_INFO = { id: 13, size: 72 };
const BACKEND_CPU = 1;
const DEDICATED_GPU = 1;
/** Beside the model itself: its working memory, and some left for the game. */
const GPU_HEADROOM = 1.5 * 1024 ** 3;
const OUTPUT_TRUNCATED = 18;
const OUTPUT_REPETITION = 19;
const INPUT_TOO_SHORT = 21;

export type Transcript = { text: string; language: string };

export type Engine = {
  /** What it runs on, as the engine names it. */
  readonly backend: string;
  readonly model: ModelFile;
  /** 16 kHz mono. `language` is a code such as `fi`; without one the model detects it. */
  transcribe(pcm: Float32Array<ArrayBuffer>, language?: string): Promise<Transcript>;
};

function cString(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`${text}\0`);
}

function readString(pointer: Deno.PointerValue): string {
  return pointer === null ? "" : new Deno.UnsafePointerView(pointer).getCString();
}

/**
 * Windows does not look for what `transcribe.dll` needs in the folder it is in, but takes a library
 * of that name that is loaded already. In the order they need each other.
 */
function loadHelpers(libraryDir: string): void {
  try {
    Deno.dlopen(`${libraryDir}\\ggml-base.dll`, {});
  } catch (error) {
    // All it needs besides Windows itself.
    throw new Error("it needs the Microsoft Visual C++ Redistributable (x64); install it and try again", {
      cause: error,
    });
  }
  Deno.dlopen(`${libraryDir}\\ggml.dll`, {});
}

/** The engine in the folder `libraryDir`, ready for use. */
async function openLibrary(libraryDir: string) {
  const windows = Deno.build.os === "windows";
  if (windows) loadHelpers(libraryDir);
  const file = windows ? "\\transcribe.dll" : "/libtranscribe.so";
  const { symbols: c } = Deno.dlopen(libraryDir + file, SYMBOLS);

  const version = readString(c.transcribe_version());
  if (version !== VERSION) throw new Error(`speech engine is ${version}, expected ${VERSION}`);
  for (const { id, size } of [MODEL_LOAD_PARAMS, SESSION_PARAMS, RUN_PARAMS, DEVICE_INFO]) {
    const actual = Number(c.transcribe_abi_struct_size(id));
    if (actual !== size) {
      throw new Error(`speech engine struct ${id} is ${actual} bytes, not ${size}`);
    }
  }
  const check = (status: number, what: string) => {
    if (status !== 0) {
      throw new Error(`${what}: ${readString(c.transcribe_status_string(status))} (${status})`);
    }
  };

  check(await c.transcribe_init_backends(cString(libraryDir)), "starting the speech engine");

  /** The dedicated graphics cards, and their memory in bytes. */
  const graphicsCards = () => {
    const cards: { device: Deno.PointerValue; total: number; free: number }[] = [];
    for (let i = 0; i < c.transcribe_device_count(); i++) {
      const device = c.transcribe_device_get(i);
      const info = new Uint8Array(DEVICE_INFO.size);
      c.transcribe_device_info_init(info);
      if (c.transcribe_device_get_info(device, info) !== 0) continue;
      const view = new DataView(info.buffer);
      if (view.getInt32(56, true) !== DEDICATED_GPU) continue;
      cards.push({
        device,
        total: Number(view.getBigUint64(40, true)),
        free: Number(view.getBigUint64(48, true)),
      });
    }
    return cards;
  };
  return { c, check, graphicsCards };
}

/** The memory of the largest dedicated graphics card in bytes, 0 without one. */
export async function graphicsMemory(libraryDir: string): Promise<number> {
  const { graphicsCards } = await openLibrary(libraryDir);
  return Math.max(0, ...graphicsCards().map(({ total }) => total));
}

export async function openEngine(options: {
  /** The folder with the engine's libraries. */
  libraryDir: string;
  /** The best first: the first that a graphics card has room for, else the last on the processor. */
  models: ModelFile[];
  device: Device;
  threads: number;
}): Promise<Engine> {
  const { c, check, graphicsCards } = await openLibrary(options.libraryDir);
  const last = options.models.at(-1)!;

  const choose = (): { file: ModelFile; device: Deno.PointerValue } => {
    const cards = options.device === "cpu" ? [] : graphicsCards();
    for (const file of options.models) {
      for (const { device, free } of cards) {
        if (options.device === "gpu" || free > file.size + GPU_HEADROOM) return { file, device };
      }
    }
    return { file: last, device: null };
  };
  const loadOn = async (file: ModelFile, device: Deno.PointerValue) => {
    const params = new Uint8Array(MODEL_LOAD_PARAMS.size);
    c.transcribe_model_load_params_init(params);
    const view = new DataView(params.buffer);
    if (device) view.setBigUint64(16, BigInt(Deno.UnsafePointer.value(device)), true);
    else view.setInt32(8, BACKEND_CPU, true);
    const out = new BigUint64Array(1);
    const status = await c.transcribe_model_load_file(cString(file.path), params, out);
    return { status, file, model: Deno.UnsafePointer.create(out[0]) };
  };
  const { file, device } = choose();
  let loaded = await loadOn(file, device);
  if (loaded.status !== 0 && device) loaded = await loadOn(last, null);
  check(loaded.status, "loading the speech model");
  const { model } = loaded;

  const session = new Uint8Array(SESSION_PARAMS.size);
  c.transcribe_session_params_init(session);
  new DataView(session.buffer).setInt32(8, options.threads, true);

  return {
    backend: readString(c.transcribe_model_backend(model)),
    model: loaded.file,
    async transcribe(pcm, language) {
      const slot = new BigUint64Array(1);
      check(c.transcribe_session_init(model, session, slot), "starting to transcribe");
      const active = Deno.UnsafePointer.create(slot[0]);
      try {
        const run = new Uint8Array(RUN_PARAMS.size);
        c.transcribe_run_params_init(run);
        const code = language ? cString(language) : null;
        if (code) {
          const address = Deno.UnsafePointer.value(Deno.UnsafePointer.of(code));
          new DataView(run.buffer).setBigUint64(32, BigInt(address), true);
        }
        const status = await c.transcribe_run(active, pcm, pcm.length, run);
        // Read after the call, which keeps the string `run` points at alive until then.
        const used = code?.length ?? 0;
        if (status === INPUT_TOO_SHORT) return { text: "", language: "" };
        // Both still leave the text so far.
        if (status !== OUTPUT_TRUNCATED && status !== OUTPUT_REPETITION) {
          check(status, used ? `transcribing (${language})` : "transcribing");
        }
        return {
          text: readString(c.transcribe_full_text(active)).trim(),
          language: readString(c.transcribe_detected_language(active)),
        };
      } finally {
        c.transcribe_session_free(active);
      }
    },
  };
}

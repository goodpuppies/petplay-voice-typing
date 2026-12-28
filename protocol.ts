/** Between `actor.ts` and its process, `worker.ts`: one JSON object a line. */
import type { Device } from "./config.ts";

export type ToWorker =
  /** `input`: a WAV file to hear instead of the microphone. */
  | { do: "start"; language: string | null; input?: string }
  | { do: "stop" };

export type FromWorker =
  | { is: "loaded"; backend: string }
  | { is: "level"; level: number }
  /** The end of a recording; empty when nothing was said. */
  | { is: "text"; text: string; silent: boolean }
  /** `fatal`: the process is of no more use. */
  | { is: "error"; message: string; fatal: boolean };

/** The process's arguments. */
export type WorkerOptions = { libraryDir: string; modelPath: string; modelSize: number; device: Device };

/** Marks our lines among whatever else gets printed. */
export const LINE_MARK = "@voice ";

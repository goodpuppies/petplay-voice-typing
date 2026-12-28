/** Between `actor.ts` and its process, `worker.ts`: one JSON object a line. */
import type { Device } from "./config.ts";

export type ToWorker =
  /** `input`: a WAV file to hear instead of the microphone. */
  | { do: "start"; language: string | null; live: boolean; input?: string }
  | { do: "stop" };

export type FromWorker =
  | { is: "loaded"; backend: string }
  | { is: "level"; level: number }
  /** The next words, each with the space after it. Only at its end unless `live`. */
  | { is: "words"; text: string }
  /** The end of a recording: all its words were sent. `silent`: there was nothing to hear. */
  | { is: "done"; silent: boolean }
  /** `fatal`: the process is of no more use. */
  | { is: "error"; message: string; fatal: boolean };

/** The process's arguments. */
export type WorkerOptions = {
  libraryDir: string;
  modelPath: string;
  modelSize: number;
  device: Device;
};

/** Marks our lines among whatever else gets printed. */
export const LINE_MARK = "@voice ";

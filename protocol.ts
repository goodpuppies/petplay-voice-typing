/** Between `actor.ts` and its process, `worker.ts`: one JSON object a line. */
import type { Device } from "./config.ts";

export type ToWorker =
  /** `input`: a WAV file to hear instead of the microphone. */
  | {
    do: "start";
    language: string | null;
    live: boolean;
    enterPress: boolean;
    lowercase: boolean;
    input?: string;
  }
  | { do: "stop" };

export type FromWorker =
  /** `model`: its name. */
  | { is: "loaded"; backend: string; model: string }
  | { is: "level"; level: number }
  /** `text` in place of `over`, which was typed last, and then Enter if `enter`. Only at the recording's end unless `live`. */
  | { is: "words"; text: string; over: string; enter?: boolean }
  /** The end of a recording: all its words were sent. `silent`: there was nothing to hear. */
  | { is: "done"; silent: boolean }
  /** `fatal`: the process is of no more use. */
  | { is: "error"; message: string; fatal: boolean };

export type ModelFile = { name: string; path: string; size: number; quick: boolean };

/** The process's arguments. */
export type WorkerOptions = {
  libraryDir: string;
  /** The best first. The last is for when there is no room for the others on a graphics card. */
  models: ModelFile[];
  device: Device;
};

/** Marks our lines among whatever else gets printed. */
export const LINE_MARK = "@voice ";

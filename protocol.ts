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
  | { is: "loaded"; backend: string }
  | { is: "level"; level: number }
  /** `text` in place of `over`, which was typed last, and then Enter if `enter`. Only at the recording's end unless `live`. */
  | { is: "words"; text: string; over: string; enter?: boolean }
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

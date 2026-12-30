import { AUTO_MODEL_ID, MODELS, modelsFor } from "./models.ts";

export const BUTTON_ID = "voice-typing";

/** `auto`: the graphics card when it has room for the model beside the game, else the processor. */
export type Device = "auto" | "gpu" | "cpu";

export type VoiceConfig = {
  /** One of `MODELS`, or `AUTO_MODEL_ID`. */
  model: string;
  /** A code such as `fi`, or null to let the model detect it. */
  language: string | null;
  device: Device;
  /** Type while you still talk (a slow model only does on a graphics card). */
  live: boolean;
  /** Saying "press enter" or "enter press" presses Enter instead of being typed. */
  enterPress: boolean;
  /** Type without capitals, commas, apostrophes and periods. */
  lowercase: boolean;
  /** Mute yourself in VRChat while dictating. */
  muteVrchat: boolean;
};

export const DEFAULT_CONFIG: VoiceConfig = {
  model: AUTO_MODEL_ID,
  language: null,
  device: "auto",
  live: true,
  enterPress: false,
  lowercase: false,
  muteVrchat: true,
};

export function sanitizeConfig(value: unknown): VoiceConfig {
  const v = (value ?? {}) as Partial<VoiceConfig>;
  const model = MODELS.find((m) => m.id === v.model)?.id ?? AUTO_MODEL_ID;
  const { languages } = modelsFor(model, "auto")[0]!;
  return {
    model,
    language: languages.includes(v.language ?? "") ? v.language! : null,
    device: v.device === "gpu" || v.device === "cpu" ? v.device : "auto",
    live: v.live !== false,
    enterPress: v.enterPress === true,
    lowercase: v.lowercase === true,
    muteVrchat: v.muteVrchat !== false,
  };
}

/** What the settings page shows. */
export type VoiceStatus = {
  config: VoiceConfig;
  phase: "idle" | "downloading" | "recording" | "working";
  /** 0 to 1 while downloading. */
  progress: number | null;
  /** The chosen model is on this PC. */
  installed: boolean;
  /** What the model runs on while it is loaded. */
  runsOn: string | null;
  problem: string | null;
};

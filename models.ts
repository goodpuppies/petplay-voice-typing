/**
 * What gets downloaded, each pinned by hash: the engine's prebuilt libraries (npm packages of
 * transcribe.cpp, MIT) and the speech models (GGUF files on Hugging Face). To move to a newer engine,
 * change its version and hashes here and check `engine.ts` against its `transcribe.h`.
 */
import type { Device } from "./config.ts";

export type SpeechModel = {
  id: string;
  name: string;
  /** One line for the settings page. */
  hint: string;
  repo: string;
  revision: string;
  file: string;
  size: number;
  sha256: string;
  languages: readonly string[];
  /** Fast enough on a processor to type while you still talk. */
  quick?: boolean;
};

// deno-fmt-ignore
const QWEN_LANGUAGES = [
  "zh", "en", "yue", "ar", "de", "fr", "es", "pt", "id", "it", "ko", "ru", "th", "vi", "ja",
  "tr", "hi", "ms", "nl", "sv", "da", "fi", "pl", "cs", "fil", "fa", "el", "ro", "hu", "mk",
];

const QWEN: SpeechModel = {
  id: "qwen3-asr-1.7b",
  name: "Qwen3 ASR 1.7B",
  hint: "2.2 GB, 30 languages, best at spoken corrections",
  repo: "handy-computer/Qwen3-ASR-1.7B-gguf",
  revision: "92282af1610a2db19d66f2bef1e260f5deca782d",
  file: "Qwen3-ASR-1.7B-Q8_0.gguf",
  size: 2185030624,
  sha256: "9a0d81792dfea2d5f278b8a63deb3ea6e02139ce42c2301f32ea19c4f77526b7",
  languages: QWEN_LANGUAGES,
};

const QWEN_SMALL: SpeechModel = {
  id: "qwen3-asr-0.6b",
  name: "Qwen3 ASR 0.6B",
  hint: "0.9 GB, 30 languages, lighter",
  repo: "handy-computer/Qwen3-ASR-0.6B-gguf",
  revision: "e4e16599b900eb0cb36e524514756bb92eb092b7",
  file: "Qwen3-ASR-0.6B-Q8_0.gguf",
  size: 850423456,
  sha256: "f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8",
  languages: QWEN_LANGUAGES,
};

// deno-fmt-ignore
const COHERE_LANGUAGES = [
  "en", "fr", "de", "it", "es", "pt", "el", "nl", "pl", "zh", "ja", "ko", "vi", "ar",
];

const COHERE: SpeechModel = {
  id: "cohere-2",
  name: "Cohere 2.0",
  hint: "2.4 GB, 14 languages, the most accurate",
  repo: "handy-computer/cohere-transcribe-2.0-gguf",
  revision: "c5ee570b152bafdede71a08da15a10526d889209",
  file: "cohere-transcribe-2.0-Q8_0.gguf",
  size: 2352361856,
  sha256: "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca",
  languages: COHERE_LANGUAGES,
};

const COHERE_NANO: SpeechModel = {
  id: "cohere-2-nano",
  name: "Cohere 2.0 Nano",
  hint: "0.5 GB, 14 languages, the fastest",
  repo: "handy-computer/cohere-transcribe-2.0-nano-gguf",
  revision: "e964315c3683c5c767418452ccce0819f455ac11",
  file: "cohere-transcribe-2.0-nano-Q8_0.gguf",
  size: 527797280,
  sha256: "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89",
  languages: COHERE_LANGUAGES,
  quick: true,
};

/**
 * Not one model: Qwen3 ASR 1.7B on a graphics card with room for it, for it alone mends a word when
 * you say it again; else Cohere's Nano, which is quick on a processor, or for a language that one
 * does not know the small Qwen3.
 */
export const AUTO_MODEL_ID = "auto";

export const MODELS: readonly SpeechModel[] = [
  QWEN,
  QWEN_SMALL,
  COHERE,
  COHERE_NANO,
  {
    id: "parakeet-ultra",
    name: "Parakeet Ultra",
    hint: "0.7 GB, 25 European languages, best Finnish",
    repo: "handy-computer/parakeet-ultra-gguf",
    revision: "39eeb55181f0d354fd934f06e92fd8d5037fed8e",
    file: "parakeet-ultra-Q8_0.gguf",
    size: 740363168,
    sha256: "007a59761e9258779f189df396b50d12b83bb5b79e66df4b955c230d2f2a0a59",
    // deno-fmt-ignore
    languages: [
      "en", "de", "fr", "es", "it", "pt", "ru", "uk", "hr", "sl", "lv", "lt", "et", "fi", "sv",
      "da", "nl", "pl", "cs", "sk", "hu", "ro", "bg", "el", "mt",
    ],
  },
];

/** The languages to choose from with a choice of model. */
export function languagesFor(id: string): readonly string[] {
  return MODELS.find((model) => model.id === id)?.languages ?? QWEN_LANGUAGES;
}

/** What a choice of model means on `device`, the best first. The last also runs on a processor. */
export function modelsFor(
  id: string,
  device: Device,
  language: string | null,
): readonly SpeechModel[] {
  const chosen = MODELS.find((model) => model.id === id);
  if (chosen) return [chosen];
  const light = language === null || COHERE_LANGUAGES.includes(language) ? COHERE_NANO : QWEN_SMALL;
  return device === "cpu" ? [light] : device === "gpu" ? [QWEN] : [QWEN, light];
}

export const ENGINE_VERSION = "0.6.0";

const ENGINE_SHA512: Record<string, string> = {
  "linux-x64-cpu-vulkan":
    "e263U+LEvahKQS907B+/gKymIQf0Znl8VzkD2VpJlkzYCj1W6dIkzr7qZcoy/EmKgmEg2g0xqapTZ0OrudIbUA==",
  "linux-arm64-cpu-vulkan":
    "e5enhwuzJ9EdO9U/JrLCYunZ8cQm1065GCpI2g4LJ6zz7mSdTfSUegDpLlUX+ScKYUOtjNVT22boWkR8XOITdw==",
  "win32-x64-cpu-vulkan":
    "G9em/adZI7z/vvYcU1253b3qe2QaXvbKC9qqJCrAtXMFAEtAY/PFRdA64jIkiMETWamQ69FDDjhf9bfb9fQ51g==",
};

export type EnginePackage = { name: string; url: string; sha512: string };

/** Null on a system there is no engine for. */
export function enginePackage(
  os: string = Deno.build.os,
  arch: string = Deno.build.arch,
): EnginePackage | null {
  const name = `${os === "windows" ? "win32" : os}-${
    arch === "aarch64" ? "arm64" : "x64"
  }-cpu-vulkan`;
  const sha512 = ENGINE_SHA512[name];
  if (!sha512) return null;
  const url = `https://registry.npmjs.org/@transcribe-cpp/${name}/-/${name}-${ENGINE_VERSION}.tgz`;
  return { name, url, sha512 };
}

/**
 * What gets downloaded, each pinned by hash: the engine's prebuilt libraries (npm packages of
 * transcribe.cpp, MIT) and the speech models (GGUF files on Hugging Face). To move to a newer engine,
 * change its version and hashes here and check `engine.ts` against its `transcribe.h`.
 */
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
};

// deno-fmt-ignore
const QWEN_LANGUAGES = [
  "zh", "en", "yue", "ar", "de", "fr", "es", "pt", "id", "it", "ko", "ru", "th", "vi", "ja",
  "tr", "hi", "ms", "nl", "sv", "da", "fi", "pl", "cs", "fil", "fa", "el", "ro", "hu", "mk",
];

export const DEFAULT_MODEL_ID = "qwen3-asr-1.7b";

export const MODELS: readonly SpeechModel[] = [
  {
    id: DEFAULT_MODEL_ID,
    name: "Qwen3 ASR 1.7B",
    hint: "2.2 GB, 30 languages, the most accurate",
    repo: "handy-computer/Qwen3-ASR-1.7B-gguf",
    revision: "92282af1610a2db19d66f2bef1e260f5deca782d",
    file: "Qwen3-ASR-1.7B-Q8_0.gguf",
    size: 2185030624,
    sha256: "9a0d81792dfea2d5f278b8a63deb3ea6e02139ce42c2301f32ea19c4f77526b7",
    languages: QWEN_LANGUAGES,
  },
  {
    id: "qwen3-asr-0.6b",
    name: "Qwen3 ASR 0.6B",
    hint: "0.9 GB, 30 languages, lighter",
    repo: "handy-computer/Qwen3-ASR-0.6B-gguf",
    revision: "e4e16599b900eb0cb36e524514756bb92eb092b7",
    file: "Qwen3-ASR-0.6B-Q8_0.gguf",
    size: 850423456,
    sha256: "f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8",
    languages: QWEN_LANGUAGES,
  },
  {
    id: "parakeet-ultra",
    name: "Parakeet Ultra",
    hint: "0.7 GB, 25 European languages, fast, best Finnish",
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

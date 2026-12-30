# Voice Typing

A mod for [PetPlay](https://github.com/goodpuppies/petplay) that puts a microphone on the VR
keyboard and types what you say, wherever the keyboard types.

It ships with PetPlay, turned off: Settings → Mods → Voice Typing.

- **Tap** the microphone, talk, and tap again. Or **hold** it while you talk.
- The words appear while you talk, and a word is corrected in place when the rest
  of the sentence makes it clearer. Click elsewhere or press a key of the VR keyboard meanwhile, and
  nothing before that is changed any more. Qwen3 and Parakeet only do this on a graphics card; on a
  processor their words come some sentences at a time. This can be turned off, and then everything
  is typed when you stop.
- Say a word again to correct it: "bed play, pet play" becomes "pet play", while the words appear as
  you talk. What was understood the same from the start, as in "very, very good", stays twice. Qwen3 understands
  this best; the other models mostly type both words.
- Say "exclamation mark" or "question mark" after a sentence to end it with one. The words themselves
  are left out when the model writes them too.
- Nothing presses Enter for you, unless you turn on **Press Enter by voice** in the settings: then
  saying "press enter" or "enter press" and pausing does, and it is not typed. When you go on
  talking, as in "press enter to continue", it is text like any other.
- **Lowercase mode** in the settings types everything in lowercase, without commas, apostrophes and
  the periods that end sentences: "i dont know its 3.5 meters". Question marks and exclamation marks
  stay, and so do the points and commas inside numbers and web addresses.
- Everything runs on this PC. Nothing you say leaves it.
- The first press downloads the speech engine (23 MB) and the models (2.7 GB, or 0.5 GB without a
  graphics card for the large one), then you press again.
  A copy of the model that T3 Code, Handy or the Hugging Face cache has is used instead.
- In VRChat you are muted while you dictate, if the VRChat mod is on. While a world loads, that waits
  until you are in it. Unmute yourself and it stops
  listening, and types what you said until then.
- The microphone is the system's default one.

Its settings page has the model, the language, what it runs on, typing while you talk, pressing Enter by
voice, lowercase mode and the muting.

## Models

| Model | Size | Good for |
|---|---|---|
| Automatic (default) | 2.7 GB | Qwen3 ASR 1.7B on a graphics card with room for it, else Cohere 2.0 Nano, or Qwen3 ASR 0.6B for a language Nano does not have |
| Cohere 2.0 | 2.4 GB | 14 languages, the most accurate |
| Cohere 2.0 Nano | 0.5 GB | the same languages, by far the fastest on a processor |
| Qwen3 ASR 1.7B | 2.2 GB | 30 languages, and correcting a word by saying it again |
| Qwen3 ASR 0.6B | 0.9 GB | the same languages with less memory |
| Parakeet Ultra | 0.7 GB | 25 European languages; Finnish, Swedish and others Qwen is weak in |

Cohere's languages are English, French, German, Italian, Spanish, Portuguese, Greek, Dutch, Polish,
Chinese, Japanese, Korean, Vietnamese and Arabic. For another on a processor choose it under Language; what is detected there is
one of these.

**Run on: Auto** uses a dedicated graphics card with 1.5 GB to spare beside the model, else half the
processor's cores. Ten seconds of speech, on a Radeon RX 7900 XTX and on 8 processor cores, without a game
running:

| | Graphics card | Processor |
|---|---|---|
| Cohere 2.0 | 0.14 s | 1.4 s |
| Cohere 2.0 Nano | 0.07 s | 0.5 s |
| Qwen3 ASR 1.7B | 0.19 s | 3.9 s |

 The model leaves memory after five minutes without use.

## How it works

| File | |
|---|---|
| `mod.ts` | adds the button and the settings page |
| `actor.ts` | the button's presses, downloads, muting, and typing the text |
| `worker.ts` | a process of its own that records and transcribes, so a crash there stays there |
| `live.ts` | what to type over while you still talk |
| `microphone.ts` | `pw-record` (or `parec`, `arecord`) on Linux, winmm on Windows |
| `engine.ts` | [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) through its C API |
| `models.ts`, `downloads.ts` | what is downloaded, pinned by hash |
| `probe.ts` | a process that asks how much memory the graphics card has |

There is nothing to compile: the engine's prebuilt libraries come from its npm packages.

## Working on it

It lives in PetPlay as the submodule `mods/utilities/voice-typing`, and uses its type checker:

```sh
deno task check
deno test -A mods/utilities/voice-typing   # VOICE_TYPING_ENGINE_TEST=1 also opens the engine
deno task look up --mods=voice-typing --fresh
```

To try it without a microphone, send `DICTATEFILE {path}` to the `voice_typing` actor with a 16 kHz
mono WAV file, then `STOPDICTATION`.

## License

MIT, see [LICENSE](LICENSE). The speech engine and the models are downloaded from their own projects and
have their own licenses.

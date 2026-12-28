/**
 * Voice typing: a microphone button on the VR keyboard. `actor.ts` runs it; the speech model runs in
 * a process of its own (`worker.ts`). See README.md.
 */
import type { Mod } from "@petplay/classes/mods/mod.ts";
import { PostMan } from "@petplay/submodules/stageforge/mod.ts";
import { BUTTON_ID } from "./config.ts";

export default async function start(mod: Mod) {
  await PostMan.create(new URL("./actor.ts", import.meta.url));
  await mod.shell.addKeyboardButton({
    id: BUTTON_ID,
    icon: "mic",
    tooltip: "Voice typing",
    target: "voice_typing",
    type: "BUTTON",
  });
  await mod.shell.addSettingsPage({
    id: "voice-typing",
    label: "Voice Typing",
    icon: "mic",
    page: new URL("./page.tsx", import.meta.url),
  });
}

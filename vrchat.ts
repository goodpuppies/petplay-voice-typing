/**
 * Mutes the user in VRChat while they dictate, so the room does not hear it, and notices when they
 * unmute themselves to talk to it. Through the VRChat
 * mod's link (`vrchatLink`), which knows where VRChat listens; without it nothing is muted.
 */
import { encodeOscMessage } from "@petplay/classes/oscQuery/osc.ts";
import { PostMan } from "@petplay/submodules/stageforge/mod.ts";

type Link = {
  osc: { connected: boolean; targetHttpPort: number | null; targetOscPort: number } | null;
};
type Ports = { http: number; osc: number };

const HOST = "127.0.0.1";
/** VRChat reads its inputs once a frame. */
const PRESS_MS = 80;
const CONFIRM_MS = 600;
const WATCH_MS = 200;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function vrchat(): Promise<Ports | null> {
  const link = await PostMan.find("vrchatLink");
  if (!link) return null;
  const { osc } = await PostMan.PostMessage(
    { target: link, type: "__HEALTH__", payload: null },
    true,
  ) as Link;
  if (!osc?.connected || osc.targetHttpPort == null) return null;
  return { http: osc.targetHttpPort, osc: osc.targetOscPort };
}

async function isMuted({ http }: Ports): Promise<boolean | null> {
  try {
    const response = await fetch(`http://${HOST}:${http}/avatar/parameters/MuteSelf`, {
      signal: AbortSignal.timeout(1_000),
    });
    const value = (await response.json() as { VALUE?: unknown[] }).VALUE?.[0];
    return typeof value === "boolean" ? value : null;
  } catch {
    return null;
  }
}

/** Presses the voice button, which toggles the microphone. With push to talk it ends muted. */
async function pressVoice({ osc }: Ports): Promise<void> {
  const socket = Deno.listenDatagram({ transport: "udp", hostname: HOST, port: 0 });
  try {
    for (const down of [false, true, false]) {
      await socket.send(encodeOscMessage("/input/Voice", [{ type: "i", value: down ? 1 : 0 }]), {
        transport: "udp",
        hostname: HOST,
        port: osc,
      });
      await wait(PRESS_MS);
    }
  } finally {
    socket.close();
  }
}

/** Mutes, if VRChat runs and the user is not muted. Returns the way back, or null. */
export async function muteInVrchat(): Promise<(() => Promise<void>) | null> {
  const ports = await vrchat();
  if (!ports || await isMuted(ports) !== false) return null;
  await pressVoice(ports);
  for (let waited = 0; waited < CONFIRM_MS; waited += 100) {
    if (await isMuted(ports)) {
      return async () => {
        // Whoever unmuted themselves meanwhile stays unmuted.
        if (await isMuted(ports)) await pressVoice(ports);
      };
    }
    await wait(100);
  }
  return null;
}

/** Waits until the user, muted by whomever, is unmuted. False once `signal` ends the wait. */
export async function unmutedInVrchat(
  signal: AbortSignal,
  find: () => Promise<Ports | null> = vrchat,
): Promise<boolean> {
  const ports = await find();
  let muted = false;
  while (ports && !signal.aborted) {
    const now = await isMuted(ports);
    if (signal.aborted) break;
    if (muted && now === false) return true;
    muted = now ?? muted;
    await wait(WATCH_MS);
  }
  return false;
}

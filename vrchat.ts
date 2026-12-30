/**
 * Mutes the user in VRChat while they dictate, so the room does not hear it, and notices when they
 * unmute themselves to talk to it. Through the VRChat mod's link (`vrchatLink`), which knows where
 * VRChat listens; without it nothing is muted.
 */
import { encodeOscMessage } from "@petplay/classes/oscQuery/osc.ts";
import { PostMan } from "@petplay/submodules/stageforge/mod.ts";

type Link = {
  osc: {
    connected: boolean;
    targetHttpPort: number | null;
    targetOscPort: number;
    lastPacketAgeMs: number | null;
  } | null;
};
type Ports = { http: number; osc: number };

const HOST = "127.0.0.1";
/** VRChat reads its inputs once a frame. */
const PRESS_MS = 80;
const CONFIRM_MS = 600;
const WATCH_MS = 200;
/** After a press that did nothing, or that VRChat has yet to tell about: a second one would undo it. */
const RETRY_MS = 1_000;
/**
 * VRChat tells of the avatar all the time, if only every few seconds when it stands still, but not
 * while a world loads. Silent for longer than a world takes, or from the start, it just does not
 * talk to us, as after a restart of the VRChat mod; it still takes the voice button.
 */
const LOADING_MS = { from: 5_000, to: 60_000 };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function askLink(): Promise<Link["osc"]> {
  const link = await PostMan.find("vrchatLink");
  if (!link) return null;
  const { osc } = await PostMan.PostMessage(
    { target: link, type: "__HEALTH__", payload: null },
    true,
  ) as Link;
  return osc?.connected ? osc : null;
}

/** By how long ago VRChat last sent anything, null if never. */
export function isLoading(lastPacketAgeMs: number | null): boolean {
  return lastPacketAgeMs !== null && lastPacketAgeMs > LOADING_MS.from &&
    lastPacketAgeMs < LOADING_MS.to;
}

/** The running VRChat. */
export type Game = {
  /** Null when it does not say. */
  isMuted(): Promise<boolean | null>;
  /** In a world. While one loads it ignores the voice button, and what it says may be old. */
  isInWorld(): Promise<boolean>;
  pressVoice(): Promise<void>;
};

async function vrchat(): Promise<Game | null> {
  const osc = await askLink();
  if (osc?.targetHttpPort == null) return null;
  const ports = { http: osc.targetHttpPort, osc: osc.targetOscPort };
  return {
    isMuted: () => isMuted(ports),
    isInWorld: async () => !isLoading((await askLink())?.lastPacketAgeMs ?? null),
    pressVoice: () => pressVoice(ports),
  };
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

/** One for all recordings, for the next may start before the last has unmuted. */
export class VrchatMute {
  /** While recording. */
  #recording: { mute: boolean; onUnmuted: () => void } | null = null;
  /** The user was muted since the recording started. */
  #muted = false;
  /** Muted by us, so it is ours to undo. */
  #ours = false;
  #running: Promise<void> | null = null;

  constructor(private readonly find: () => Promise<Game | null> = vrchat) {}

  /**
   * A recording starts: mutes the user if `mute`, once they are in a world. `onUnmuted` is called
   * when they, muted by whomever, unmute themselves.
   */
  start(mute: boolean, onUnmuted: () => void): void {
    this.#recording = { mute, onUnmuted };
    this.#muted = this.#ours;
    this.#running ??= this.#run();
  }

  /** The recording is over. Resolves when the user is as they were. */
  async stop(): Promise<void> {
    this.#recording = null;
    await this.#running;
  }

  async #run(): Promise<void> {
    let game: Game | null = null;
    while (this.#recording || this.#ours) {
      let pause: number | null = null;
      try {
        game ??= await this.find();
        // VRChat is gone, and starts as the user has set it.
        if (!game) this.#ours = false;
        else pause = await this.#step(game);
      } catch {
        // The VRChat mod restarts.
      }
      // It may have started again, on other ports.
      if (pause === null) game = null;
      await wait(pause ?? RETRY_MS);
    }
    this.#running = null;
  }

  /** Returns how long to wait for the next, or null if VRChat does not answer. */
  async #step(game: Game): Promise<number | null> {
    const muted = await game.isMuted();
    const recording = this.#recording;
    if (muted === null) return null;
    if (recording && muted) {
      this.#muted = true;
      return WATCH_MS;
    }
    if (recording && !this.#muted && !recording.mute) return WATCH_MS;
    if (!await game.isInWorld()) return WATCH_MS;
    if (!muted && (this.#muted || !recording)) {
      // Not for a moment only, as when an avatar loads.
      await wait(WATCH_MS);
      if (await game.isMuted() !== false || !await game.isInWorld()) return WATCH_MS;
      this.#ours = this.#muted = false;
      if (recording && recording === this.#recording) {
        this.#recording = null;
        recording.onUnmuted();
      }
      return 0;
    }
    // Ended or started anew meanwhile.
    if (recording !== this.#recording) return 0;
    await game.pressVoice();
    for (let waited = 0; waited < CONFIRM_MS; waited += 100) {
      if (await game.isMuted() === !muted) {
        this.#ours = this.#muted = !muted;
        return 0;
      }
      await wait(100);
    }
    return RETRY_MS;
  }
}

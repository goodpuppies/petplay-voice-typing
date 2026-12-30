import React, { useEffect, useState } from "react";
import {
  Buttons,
  Choice,
  Cycler,
  SettingCell,
  SettingsPage,
  ToggleSetting,
} from "@petplay/classes/environment/ui/settingsControls.tsx";
import { getAgentReplBaseUrl } from "@petplay/classes/utils.ts";
import { DEFAULT_CONFIG, type Device, type VoiceConfig, type VoiceStatus } from "./config.ts";
import { AUTO_MODEL_ID, languagesFor, MODELS, modelsFor } from "./models.ts";

async function send(type: string, payload: unknown = null): Promise<VoiceStatus | null> {
  try {
    const response = await fetch(`${getAgentReplBaseUrl()}/message`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ target: "voice_typing", type, payload, reply: true }),
    });
    const body = await response.json();
    return body?.ok ? body.result as VoiceStatus : null;
  } catch {
    return null;
  }
}

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });
const DEVICES: { value: Device; label: string }[] = [
  { value: "auto", label: "AUTO" },
  { value: "gpu", label: "GPU" },
  { value: "cpu", label: "CPU" },
];

/** The entry `by` places from `current`, going round. */
function step<T>(list: readonly T[], current: T, by: number): T {
  return list[(list.indexOf(current) + by + list.length) % list.length]!;
}

/** No redraw for less than a percent of a download. */
const shown = (s: VoiceStatus) =>
  JSON.stringify({ ...s, progress: Math.floor((s.progress ?? 0) * 100) });

export default function VoiceTypingPage(
  { showGuides, active }: { showGuides: boolean; active: boolean },
) {
  const [status, setStatus] = useState<VoiceStatus>({
    config: DEFAULT_CONFIG,
    phase: "idle",
    progress: null,
    installed: true,
    runsOn: null,
    problem: null,
  });
  const take = (next: VoiceStatus | null) => {
    if (next) setStatus((prev) => shown(prev) === shown(next) ? prev : next);
  };

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const poll = async () => {
      const next = await send("GETSTATE");
      if (alive) take(next);
    };
    void poll();
    const timer = setInterval(() => void poll(), 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [active]);

  const { config, phase, progress, installed, runsOn, problem } = status;
  const update = (patch: Partial<VoiceConfig>) => {
    setStatus((prev) => ({ ...prev, config: { ...prev.config, ...patch } }));
    void send("UPDATECONFIG", patch).then(take);
  };
  const chosen = MODELS.find((m) => m.id === config.model);
  const usable = modelsFor(config.model, config.device, config.language);
  const models = [AUTO_MODEL_ID, ...MODELS.map((m) => m.id)];
  const languages: (string | null)[] = [
    null,
    ...[...languagesFor(config.model)].sort((a, b) =>
      (languageNames.of(a) ?? a).localeCompare(languageNames.of(b) ?? b)
    ),
  ];
  const downloading = phase === "downloading";

  return (
    <SettingsPage showGuides={showGuides}>
      <SettingCell
        row={0}
        title={downloading
          ? `Downloading ${Math.floor((progress ?? 0) * 100)}%`
          : installed
          ? "Ready"
          : "Not downloaded yet"}
        hint={problem ??
          (installed
            ? "Tap the microphone on the keyboard, or hold it while you talk"
            : "Starts by itself the first time you use it")}
        hintTone={problem ? "danger" : "dim"}
        controlCols={3}
      >
        {installed && !downloading ? null : (
          <Buttons
            buttons={[
              downloading
                ? { label: "CANCEL", onClick: () => void send("CANCELDOWNLOAD").then(take) }
                : { label: "DOWNLOAD", onClick: () => void send("DOWNLOAD").then(take) },
            ]}
          />
        )}
      </SettingCell>
      <SettingCell row={1} title="Model" hint={chosen?.hint ?? `${usable.map((m) => m.name).join(" on the GPU, ")} on the ${config.device === "gpu" ? "GPU" : "CPU"}`}>
        <Cycler
          label={chosen?.name ?? "Automatic"}
          onPrevious={() => update({ model: step(models, config.model, -1) })}
          onNext={() => update({ model: step(models, config.model, 1) })}
        />
      </SettingCell>
      <SettingCell row={2} title="Language" hint="What you speak">
        <Cycler
          label={config.language ? languageNames.of(config.language) ?? config.language : "Detect"}
          onPrevious={() => update({ language: step(languages, config.language, -1) })}
          onNext={() => update({ language: step(languages, config.language, 1) })}
        />
      </SettingCell>
      <SettingCell
        row={3}
        title="Run on"
        hint={runsOn ? `Now on ${runsOn}` : "Auto uses the GPU if it has the memory to spare"}
      >
        <Choice options={DEVICES} value={config.device} onChange={(device) => update({ device })} />
      </SettingCell>
      <ToggleSetting
        row={4}
        span={1}
        title="Type while you talk"
        hint={usable.at(-1)!.quick ? "Words appear as you speak" : "On the GPU only"}
        value={config.live}
        onChange={(live) => update({ live })}
      />
      <ToggleSetting
        row={4}
        col={1}
        span={1}
        title="Lowercase mode"
        hint="No commas, apostrophes or periods"
        value={config.lowercase}
        onChange={(lowercase) => update({ lowercase })}
      />
      <ToggleSetting
        row={5}
        span={1}
        title="Press Enter by voice"
        hint='Say "press enter", then pause'
        value={config.enterPress}
        onChange={(enterPress) => update({ enterPress })}
      />
      <ToggleSetting
        row={5}
        col={1}
        span={1}
        title="Mute in VRChat"
        hint="While you dictate"
        value={config.muteVrchat}
        onChange={(muteVrchat) => update({ muteVrchat })}
      />
    </SettingsPage>
  );
}

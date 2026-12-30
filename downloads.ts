/** Gets the engine and a model onto this PC, checked against the hashes in `models.ts`. */
import { createHash } from "node:crypto";
import { basename, dirname, join } from "@std/path";
import { dataDir } from "@petplay/classes/appPaths.ts";
import { childProcessArgs } from "@petplay/classes/childModule.ts";
import { ENGINE_VERSION, enginePackage, type SpeechModel } from "./models.ts";
import { LINE_MARK, type ModelFile } from "./protocol.ts";

/** No data for this long: the connection is dead, whatever it says. */
const STALL_MS = 30_000;
const ATTEMPTS = 5;
const RETRY_MS = 3_000;
/** A smaller card never has room for the large model beside VRChat. */
const LARGE_MODEL_CARD = 7.5 * 1024 ** 3;

const root = () => join(dataDir(), "voice-typing");
const exists = (path: string) => Deno.stat(path).then(() => true, () => false);

async function hashFile(
  path: string,
  algorithm: "sha256" | "sha512",
): Promise<ReturnType<typeof createHash>> {
  const hash = createHash(algorithm);
  const file = await Deno.open(path);
  for await (const chunk of file.readable) hash.update(chunk);
  return hash;
}

/** Fetches `url` to `path`, going on from what an earlier try left there. */
async function fetchTo(
  url: string,
  path: string,
  signal: AbortSignal,
  onBytes: (total: number) => void,
): Promise<void> {
  for (let attempt = 1;; attempt++) {
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(), STALL_MS);
    try {
      let have = (await Deno.stat(path).catch(() => null))?.size ?? 0;
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, stall.signal]),
        headers: have > 0 ? { range: `bytes=${have}-` } : {},
      });
      // The whole file is there already.
      if (response.status === 416) {
        await response.body?.cancel();
        return;
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`the server answered ${response.status}`);
      }
      const append = response.status === 206;
      if (!append) have = 0;
      const file = await Deno.open(path, { write: true, create: true, append, truncate: !append });
      const writer = file.writable.getWriter();
      try {
        for await (const chunk of response.body) {
          clearTimeout(timer);
          timer = setTimeout(() => stall.abort(), STALL_MS);
          await writer.write(chunk);
          have += chunk.length;
          onBytes(have);
        }
      } finally {
        await writer.close().catch(() => {});
      }
      return;
    } catch (error) {
      signal.throwIfAborted();
      if (attempt === ATTEMPTS) {
        throw new Error("the download failed; check the internet connection", { cause: error });
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    } finally {
      clearTimeout(timer);
    }
  }
}

/** The files in an npm package's archive, by their name without folders; subfolders are left out. */
export function* tarFiles(tar: Uint8Array): Generator<{ name: string; data: Uint8Array }> {
  const text = (from: number, length: number) =>
    new TextDecoder().decode(tar.subarray(from, from + length)).split("\0")[0]!;
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const size = parseInt(text(at + 124, 12).trim(), 8) || 0;
    const type = String.fromCharCode(tar[at + 156]!);
    const path = text(at, 100);
    if ((type === "0" || type === "\0") && /^package\/[\w.-]+$/.test(path)) {
      yield { name: basename(path), data: tar.subarray(at + 512, at + 512 + size) };
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

function engineDir(): string {
  const pack = enginePackage();
  if (!pack) throw new Error("there is no speech engine for this system");
  return join(root(), `engine-${ENGINE_VERSION}-${pack.name}`);
}

async function ensureEngine(signal: AbortSignal): Promise<string> {
  const dir = engineDir();
  if (await exists(dir)) return dir;
  const pack = enginePackage()!;
  const archive = `${dir}.tgz`;
  await Deno.mkdir(root(), { recursive: true });
  await fetchTo(pack.url, archive, signal, () => {});
  if ((await hashFile(archive, "sha512")).digest("base64") !== pack.sha512) {
    await Deno.remove(archive);
    throw new Error("the speech engine arrived damaged; try again");
  }
  const file = await Deno.open(archive);
  const tar = new Uint8Array(
    await new Response(file.readable.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(),
  );
  // Complete or not there at all.
  const staging = `${dir}.new`;
  await Deno.remove(staging, { recursive: true }).catch(() => {});
  await Deno.mkdir(staging);
  for (const { name, data } of tarFiles(tar)) await Deno.writeFile(join(staging, name), data);
  await Deno.rename(staging, dir);
  await Deno.remove(archive).catch(() => {});
  return dir;
}

/** Copies other apps have of the same file: T3 Code, Handy and the Hugging Face cache. */
function modelPaths(model: SpeechModel): string[] {
  const home = Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE") ?? "";
  const appData = Deno.build.os === "windows"
    ? Deno.env.get("APPDATA") ?? join(home, "AppData", "Roaming")
    : join(home, ".local", "share");
  return [
    join(root(), "models", model.file),
    join(home, ".t3", "userdata", "speech", "models", model.file),
    join(appData, "com.pais.handy", "models", model.file),
    join(
      home,
      ".cache",
      "huggingface",
      "hub",
      `models--${model.repo.replace("/", "--")}`,
      "snapshots",
      model.revision,
      model.file,
    ),
  ];
}

/** Hashing gigabytes takes seconds, so a file is hashed once and then known by size and time. */
async function verified(model: SpeechModel, path: string): Promise<boolean> {
  const info = await Deno.stat(path).catch(() => null);
  if (info?.size !== model.size) return false;
  const record = join(root(), "verified.json");
  const known: Record<string, string> = await Deno.readTextFile(record).then(JSON.parse).catch(
    () => ({}),
  );
  const mark = `${model.sha256}:${info.mtime?.getTime()}`;
  if (known[path] === mark) return true;
  if ((await hashFile(path, "sha256")).digest("hex") !== model.sha256) return false;
  await Deno.mkdir(root(), { recursive: true });
  await Deno.writeTextFile(record, JSON.stringify({ ...known, [path]: mark }, null, 2));
  return true;
}

async function looksPresent(model: SpeechModel): Promise<boolean> {
  for (const path of modelPaths(model)) {
    if ((await Deno.stat(path).catch(() => null))?.size === model.size) return true;
  }
  return false;
}

/** The graphics card's memory, asked for once and kept in this file. */
const cardRecord = () => join(root(), "graphics-memory.json");

/** Null when nobody has asked yet. */
const knownCard = (): Promise<number | null> =>
  Deno.readTextFile(cardRecord()).then((text) => Number(JSON.parse(text))).catch(() => null);

async function askCard(libraryDir: string): Promise<number> {
  const known = await knownCard();
  if (known !== null) return known;
  const { stdout } = await new Deno.Command(Deno.execPath(), {
    args: childProcessArgs(new URL("./probe.ts", import.meta.url), [libraryDir]),
    stdin: "null",
    stderr: "null",
  }).output();
  const line = new TextDecoder().decode(stdout).split("\n").find((l) => l.startsWith(LINE_MARK));
  // It crashed. The engine would too on that card, so do as if there were none, but ask again.
  if (!line) return 0;
  const bytes = Number(line.slice(LINE_MARK.length));
  await Deno.writeTextFile(cardRecord(), JSON.stringify(bytes));
  return bytes;
}

/** The files for `openEngine`, in its order. */
export type Installed = { libraryDir: string; models: ModelFile[] };

/** Whether nothing would have to be downloaded for `models`, by file sizes alone. */
export async function looksInstalled(models: readonly SpeechModel[]): Promise<boolean> {
  if (!enginePackage() || !await exists(engineDir())) return false;
  const present = await Promise.all(models.map(looksPresent));
  if (present.every(Boolean)) return true;
  // The large one is left out where it would never run.
  return models.length > 1 && present.at(-1)! && (await knownCard() ?? Infinity) < LARGE_MODEL_CARD;
}

/**
 * Gets what is missing of the engine and `models`. Of several, a PC without a graphics card for the
 * first gets only the last.
 */
export async function install(
  models: readonly SpeechModel[],
  signal: AbortSignal,
  onProgress: (part: number) => void,
): Promise<Installed> {
  const libraryDir = await ensureEngine(signal);
  const found = await Promise.all(models.map(async (model) => ({
    model,
    path: await presentPath(model),
  })));
  const wanted = found.length > 1 && !found[0]!.path && await askCard(libraryDir) < LARGE_MODEL_CARD
    ? found.slice(-1)
    : found;
  const total = wanted.reduce((sum, { model, path }) => sum + (path ? 0 : model.size), 0);
  let before = 0;
  const files: ModelFile[] = [];
  for (const { model, path } of wanted) {
    const at = path ?? await download(model, signal, (bytes) => onProgress((before + bytes) / total));
    if (!path) before += model.size;
    files.push({ name: model.name, path: at, size: model.size, quick: model.quick === true });
  }
  return { libraryDir, models: files };
}

async function presentPath(model: SpeechModel): Promise<string | null> {
  for (const path of modelPaths(model)) if (await verified(model, path)) return path;
  return null;
}

async function download(
  model: SpeechModel,
  signal: AbortSignal,
  onBytes: (bytes: number) => void,
): Promise<string> {
  const path = modelPaths(model)[0]!;
  const partial = `${path}.part`;
  await Deno.mkdir(dirname(path), { recursive: true });
  const url = `https://huggingface.co/${model.repo}/resolve/${model.revision}/${model.file}`;
  await fetchTo(url, partial, signal, onBytes);
  await Deno.rename(partial, path);
  if (!await verified(model, path)) {
    await Deno.remove(path);
    throw new Error("the speech model arrived damaged; try again");
  }
  return path;
}

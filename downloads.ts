/** Gets the engine and a model onto this PC, checked against the hashes in `models.ts`. */
import { createHash } from "node:crypto";
import { basename, dirname, join } from "@std/path";
import { dataDir } from "@petplay/classes/appPaths.ts";
import { ENGINE_VERSION, enginePackage, type SpeechModel } from "./models.ts";

/** No data for this long: the connection is dead, whatever it says. */
const STALL_MS = 30_000;
const ATTEMPTS = 5;
const RETRY_MS = 3_000;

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

export type Installed = { libraryDir: string; modelPath: string };

/** Whether nothing would have to be downloaded, by file sizes alone. */
export async function looksInstalled(model: SpeechModel): Promise<boolean> {
  if (!enginePackage() || !await exists(engineDir())) return false;
  for (const path of modelPaths(model)) {
    if ((await Deno.stat(path).catch(() => null))?.size === model.size) return true;
  }
  return false;
}

export async function install(
  model: SpeechModel,
  signal: AbortSignal,
  onProgress: (part: number) => void,
): Promise<Installed> {
  const libraryDir = await ensureEngine(signal);
  const paths = modelPaths(model);
  for (const path of paths) {
    if (await verified(model, path)) return { libraryDir, modelPath: path };
  }
  const path = paths[0]!;
  const partial = `${path}.part`;
  await Deno.mkdir(dirname(path), { recursive: true });
  const url = `https://huggingface.co/${model.repo}/resolve/${model.revision}/${model.file}`;
  await fetchTo(url, partial, signal, (bytes) => onProgress(bytes / model.size));
  await Deno.rename(partial, path);
  if (!await verified(model, path)) {
    await Deno.remove(path);
    throw new Error("the speech model arrived damaged; try again");
  }
  return { libraryDir, modelPath: path };
}

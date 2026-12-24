import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { freeBytes, freeInodeShare, inodeFloorShare, shownInodes } from "../../base/lib/disk.ts";
import { trimLog } from "../../base/lib/prune.ts";
import { numberSetting, resolvedSettings } from "../../base/lib/settings.ts";
import type { Env, Result } from "./process.ts";
import { spawnText } from "./hub-job.ts";

const gigabyte = 1024 ** 3;
const minute = 60_000;
const cleanerMinutes = 10;
const duMinutes = 5;
const largestCount = 10;
const megabyte = 1024 ** 2;
const alertInodeShare = 0.05;
const usage = "Usage: hedge disk-sweep [--dry-run] [--floor <gigabytes>] [--alert-floor <gigabytes>]";

type Trim = { path: string; limitBytes: number; keepBytes: number };
/** A read-only command whose output must match before the cleaner runs, and why. */
type Guard = { argv: string[]; match: RegExp; why: string };
/** A read-only command that shows, in a dry run, what the cleaner would remove. */
type Preview = { argv: string[]; match?: RegExp };

export type Cleaner = { name: string; tool: string; argv: string[]; guard?: Guard; preview?: Preview } | { name: string; trim: Trim };

export type DiskSweepOptions = {
  home: string; dryRun: boolean; floorGigabytes: number; alertGigabytes: number;
  free: () => number;
  inodes: () => number;
  cleaners: Cleaner[];
  installed: (tool: string) => boolean;
  run: (argv: string[], timeoutMs: number) => Promise<Result>;
  trimLog: (path: string, limitBytes: number, keepBytes: number) => void;
  log: (line: string) => void;
  print: (line: string) => void;
};

export function sweepCleaners(home: string, env: Env): Cleaner[] {
  const launcher = join(env.HEDGE_ENGINE_DIR ?? join(home, ".local/share/hedge/engine"), "hedge");
  return [
    { name: "hedge prune", tool: launcher, argv: ["sh", launcher, "prune"] },
    { name: "trim the T3 boot log", trim: { path: join(home, ".t3/userdata/logs/boot-service.log"), limitBytes: 100 * megabyte, keepBytes: 20 * megabyte } },
    { name: "pnpm store prune", tool: "pnpm", argv: ["pnpm", "store", "prune"] },
    { name: "uv cache prune", tool: "uv", argv: ["uv", "cache", "prune"] },
    { name: "go clean -cache", tool: "go", argv: ["go", "clean", "-cache"] },
    ...(dockerSetting(env) ? dockerCleaners : []),
  ];
}

// Podman answers to `docker` too, and there `builder prune --all` removes tagged images. Only an engine
// that names itself as Docker is pruned; an error, an empty answer or any other name skips the prune.
const dockerEngine: Guard = {
  argv: ["docker", "version", "--format", "{{.Server.Platform.Name}}"],
  match: /^Docker (Engine|Desktop)\b/,
  why: "the docker command does not name its engine as Docker, and on Podman this prune removes tagged images",
};

const dockerCleaners: Cleaner[] = [
  { name: "docker builder prune", tool: "docker", argv: ["docker", "builder", "prune", "--all", "--force"], guard: dockerEngine, preview: { argv: ["docker", "builder", "du"], match: /^Reclaimable:/ } },
  { name: "docker image prune", tool: "docker", argv: ["docker", "image", "prune", "--force"], guard: dockerEngine, preview: { argv: ["docker", "image", "ls", "--filter", "dangling=true", "--format", "{{.ID}} {{.Size}}"] } },
];

/** hub.diskSweepDocker, off when it is unset or not a boolean. */
function dockerSetting(env: Env): boolean {
  return env.HEDGE_SETTINGS ? resolvedSettings(env)["hub.diskSweepDocker"] === true : false;
}

const shownGigabytes = (bytes: number) => `${(bytes / gigabyte).toFixed(1)}G`;
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? "";

export async function diskSweep(options: DiskSweepOptions): Promise<number> {
  const shownFree = () => `${shownGigabytes(options.free())} free, ${shownInodes(options.inodes())}`;
  const roomy = () => options.free() >= options.floorGigabytes * gigabyte && options.inodes() >= inodeFloorShare;
  const floors = `the ${options.floorGigabytes}G and ${inodeFloorShare * 100}% inode floors`;
  options.log(`Sweep${options.dryRun ? " (dry run)" : ""}: ${shownFree()}, floor ${options.floorGigabytes}G.`);
  for (const cleaner of options.cleaners) {
    if ("tool" in cleaner && !options.installed(cleaner.tool)) { options.log(`Skipped ${cleaner.name}: ${cleaner.tool} is not installed.`); continue; }
    if (!options.dryRun && roomy()) {
      options.log(`${shownFree()}, above ${floors}, so the sweep stops.`);
      return 0;
    }
    const blocked = "guard" in cleaner && cleaner.guard ? await guardBlocks(cleaner.guard, options) : undefined;
    if (blocked) { options.log(`Skipped ${cleaner.name}: ${blocked}.`); continue; }
    if (options.dryRun) { options.log(await dryRunLine(cleaner, options)); continue; }
    options.log(`${await runCleaner(cleaner, options)} ${shownFree()}.`);
  }
  if (options.dryRun) return 0;
  if (roomy()) {
    options.log(`${shownFree()}, above ${floors}, so the sweep stops.`);
    return 0;
  }
  if (options.free() < options.alertGigabytes * gigabyte) {
    options.log(`Still ${shownFree()}, below the ${options.alertGigabytes}G alert floor. Nothing else is removed.`);
    options.print(await largestFolders(options));
  }
  if (options.inodes() < alertInodeShare) {
    options.log(`Still ${shownFree()}, below the ${alertInodeShare * 100}% inode alert floor. Nothing else is removed.`);
    options.print(await mostFiles(options));
  }
  return 0;
}

/** Why the guard holds the cleaner back, or undefined when its check passed. Any failure holds it back. */
async function guardBlocks(guard: Guard, options: DiskSweepOptions): Promise<string | undefined> {
  try {
    const ran = await options.run(guard.argv, cleanerMinutes * minute);
    const answer = ran.stdout.trim();
    if (ran.code === 0 && guard.match.test(answer)) return undefined;
    return `${guard.why} (${guard.argv.join(" ")} ${ran.code === 0 ? `printed ${JSON.stringify(answer)}` : `failed with exit ${ran.code}`})`;
  } catch (error) {
    return `${guard.why} (${guard.argv.join(" ")} failed: ${errorText(error)})`;
  }
}

async function dryRunLine(cleaner: Cleaner, options: DiskSweepOptions): Promise<string> {
  if (!("preview" in cleaner) || !cleaner.preview) return `Would run ${cleaner.name}.`;
  const { argv, match } = cleaner.preview;
  try {
    const ran = await options.run(argv, cleanerMinutes * minute);
    if (ran.code !== 0) return `Would run ${cleaner.name}; ${argv.join(" ")} failed with exit ${ran.code}: ${lastLine(ran.stderr) || "it printed nothing"}.`;
    const lines = ran.stdout.split("\n").filter((line) => line.trim() && (!match || match.test(line)));
    return `Would run ${cleaner.name}: ${lines.length ? lines.join("; ") : "nothing to remove."}`;
  } catch (error) {
    return `Would run ${cleaner.name}; ${argv.join(" ")} failed: ${errorText(error)}.`;
  }
}

async function runCleaner(cleaner: Cleaner, options: DiskSweepOptions): Promise<string> {
  try {
    if ("trim" in cleaner) {
      options.trimLog(cleaner.trim.path, cleaner.trim.limitBytes, cleaner.trim.keepBytes);
      return `${cleaner.name}: done.`;
    }
    const ran = await options.run(cleaner.argv, cleanerMinutes * minute);
    if (ran.code === 0) return `${cleaner.name}: done.`;
    if (ran.code === 124) return `${cleaner.name} stopped at its ${cleanerMinutes} minute limit.`;
    return `${cleaner.name} failed with exit ${ran.code}: ${lastLine(ran.stderr) || lastLine(ran.stdout) || "it printed nothing"}.`;
  } catch (error) {
    return `${cleaner.name} failed: ${errorText(error)}.`;
  }
}

async function largestFolders(options: DiskSweepOptions): Promise<string> {
  const du = await options.run(["du", "-x", "-k", "-d", "2", options.home], duMinutes * minute).catch((error) => ({ code: 1, stdout: "", stderr: errorText(error) }));
  const folders = du.stdout.split("\n").flatMap((line) => {
    const [kilobytes, path] = line.split("\t");
    return path && path !== options.home && Number.isFinite(Number(kilobytes)) ? [{ path, bytes: Number(kilobytes) * 1024 }] : [];
  }).sort((a, b) => b.bytes - a.bytes).slice(0, largestCount);
  const note = du.code === 0 ? [] : [du.code === 124 ? `du did not finish in ${duMinutes} minutes, so the list may miss folders.` : "du could not read every folder, so the list may miss folders."];
  return ["The largest folders under $HOME, for you to decide:", ...folders.map((folder) => `${shownGigabytes(folder.bytes)} ${folder.path}`), ...note].join("\n");
}

async function mostFiles(options: DiskSweepOptions): Promise<string> {
  const du = await options.run(["du", "--inodes", "-x", "-d", "2", options.home], duMinutes * minute).catch((error) => ({ code: 1, stdout: "", stderr: errorText(error) }));
  const folders = du.stdout.split("\n").flatMap((line) => {
    const [count, path] = line.split("\t");
    return path && path !== options.home && Number.isFinite(Number(count)) ? [{ path, count: Number(count) }] : [];
  }).sort((a, b) => b.count - a.count).slice(0, largestCount);
  const note = du.code === 0 ? [] : [du.code === 124 ? `du did not finish in ${duMinutes} minutes, so the list may miss folders.` : "du could not read every folder, so the list may miss folders."];
  return ["The folders under $HOME with the most files, for you to decide:", ...folders.map((folder) => `${folder.count} ${folder.path}`), ...note].join("\n");
}

type SweepArgs = { dryRun: boolean; floor?: number; alertFloor?: number };

function parseSweepArgs(args: string[]): SweepArgs {
  const parsed: SweepArgs = { dryRun: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--dry-run") { parsed.dryRun = true; continue; }
    const value = Number(args[++index]);
    if ((arg !== "--floor" && arg !== "--alert-floor") || !(value > 0)) throw new Error(usage);
    parsed[arg === "--floor" ? "floor" : "alertFloor"] = value;
  }
  return parsed;
}

export type DiskSweepContext = {
  home: string; env: Env;
  log?: (line: string) => void; print?: (line: string) => void;
};

export async function diskSweepCommand(args: string[], context: DiskSweepContext): Promise<number> {
  const parsed = parseSweepArgs(args);
  const { home, env } = context;
  const floorGigabytes = parsed.floor ?? numberSetting("base.diskFloorGigabytes", env);
  const log = context.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
  return diskSweep({
    home, dryRun: parsed.dryRun, floorGigabytes, alertGigabytes: parsed.alertFloor ?? floorGigabytes,
    free: () => freeBytes(home),
    inodes: () => freeInodeShare(home),
    cleaners: sweepCleaners(home, env),
    installed: (tool) => (isAbsolute(tool) ? existsSync(tool) : Boolean(Bun.which(tool, { PATH: env.PATH ?? "" }))),
    run: (argv, timeoutMs) => spawnText(argv, env, { timeoutMs, cwd: home }),
    trimLog: (path, limitBytes, keepBytes) => trimLog(path, limitBytes, keepBytes, log),
    log,
    print: context.print ?? ((line) => console.log(line)),
  });
}

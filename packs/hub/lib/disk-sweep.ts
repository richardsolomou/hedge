import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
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
const day = 24 * 60 * minute;
const usage = "Usage: hedge disk-sweep [--dry-run] [--floor <gigabytes>] [--alert-floor <gigabytes>]";

type Trim = { path: string; limitBytes: number; keepBytes: number };
type Preview = { argv: string[]; match?: RegExp };
type Stale = { root: string; days: number };

export type Cleaner = { name: string; tool: string; argv: string[]; preview?: Preview } | { name: string; trim: Trim } | { name: string; stale: Stale };

/** What other processes are using: the paths they hold open or run in, and their command lines. */
export type InUse = { paths: string[]; cmdlines: string[] };

export type DiskSweepOptions = {
  home: string; dryRun: boolean; floorGigabytes: number; alertGigabytes: number;
  free: () => number;
  inodes: () => number;
  cleaners: Cleaner[];
  installed: (tool: string) => boolean;
  run: (argv: string[], timeoutMs: number) => Promise<Result>;
  trimLog: (path: string, limitBytes: number, keepBytes: number) => void;
  uid: number;
  now: () => number;
  inUse: () => InUse;
  remove: (path: string) => void;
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
    ...extraCleaners(home, env),
  ];
}

function optionalSetting<T>(env: Env, key: string, fallback: T): T {
  const value = env.HEDGE_SETTINGS ? resolvedSettings(env)[key] : undefined;
  return typeof value === typeof fallback ? (value as T) : fallback;
}

function extraCleaners(home: string, env: Env): Cleaner[] {
  const docker: Cleaner[] = [
    { name: "docker builder prune", tool: "docker", argv: ["docker", "builder", "prune", "--all", "--force"], preview: { argv: ["docker", "builder", "du"], match: /^Reclaimable:/ } },
    { name: "docker image prune", tool: "docker", argv: ["docker", "image", "prune", "--force"], preview: { argv: ["docker", "image", "ls", "--filter", "dangling=true", "--format", "{{.ID}} {{.Size}}"] } },
  ];
  const days = optionalSetting(env, "hub.diskSweepStaleDays", 0);
  const folders = optionalSetting(env, "hub.diskSweepFolders", "").split(/\s+/).filter(Boolean).map((folder) => (folder === "~" ? home : folder.startsWith("~/") ? join(home, folder.slice(2)) : folder));
  const stale: Cleaner[] = days > 0 ? ["/tmp", ...folders].map((root) => ({ name: `remove stale entries of ${root}`, stale: { root, days } })) : [];
  return [...(optionalSetting(env, "hub.diskSweepDocker", false) ? docker : []), ...stale];
}

const shownGigabytes = (bytes: number) => `${(bytes / gigabyte).toFixed(1)}G`;
const shownSize = (bytes: number) => (bytes >= gigabyte ? shownGigabytes(bytes) : bytes >= megabyte ? `${(bytes / megabyte).toFixed(1)}M` : `${(bytes / 1024).toFixed(1)}K`);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? "";

export async function diskSweep(options: DiskSweepOptions): Promise<number> {
  const shownFree = () => `${shownGigabytes(options.free())} free, ${shownInodes(options.inodes())}`;
  const roomy = () => options.free() >= options.floorGigabytes * gigabyte && options.inodes() >= inodeFloorShare;
  const floors = `the ${options.floorGigabytes}G and ${inodeFloorShare * 100}% inode floors`;
  options.log(`Sweep${options.dryRun ? " (dry run)" : ""}: ${shownFree()}, floor ${options.floorGigabytes}G.`);
  for (const cleaner of options.cleaners) {
    if ("tool" in cleaner && !options.installed(cleaner.tool)) { options.log(`Skipped ${cleaner.name}: ${cleaner.tool} is not installed.`); continue; }
    if (options.dryRun) { options.log(await dryRunLine(cleaner, options)); continue; }
    if (roomy()) {
      options.log(`${shownFree()}, above ${floors}, so the sweep stops.`);
      return 0;
    }
    options.log(`${await runCleaner(cleaner, options, roomy)} ${shownFree()}.`);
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

async function dryRunLine(cleaner: Cleaner, options: DiskSweepOptions): Promise<string> {
  try {
    if ("stale" in cleaner) {
      const found = staleEntries(cleaner.stale, options);
      if (typeof found === "string") return `${found}`.replace("{name}", cleaner.name);
      for (const entry of found) options.log(`Would remove ${entry.path}: ${shownSize(entry.bytes)}, untouched ${Math.floor((options.now() - entry.newest) / day)} days.`);
      const bytes = found.reduce((sum, entry) => sum + entry.bytes, 0);
      return found.length ? `${cleaner.name} would remove ${found.length} ${found.length === 1 ? "entry" : "entries"}, ${shownSize(bytes)} in all.` : `${cleaner.name} would remove nothing.`;
    }
    if (!("preview" in cleaner) || !cleaner.preview) return `Would run ${cleaner.name}.`;
    const { argv, match } = cleaner.preview;
    const ran = await options.run(argv, cleanerMinutes * minute);
    if (ran.code !== 0) return `Would run ${cleaner.name}; ${argv.join(" ")} failed with exit ${ran.code}: ${lastLine(ran.stderr) || "it printed nothing"}.`;
    const lines = ran.stdout.split("\n").filter((line) => line.trim() && (!match || match.test(line)));
    return `Would run ${cleaner.name}: ${lines.length ? lines.join("; ") : "nothing to remove."}`;
  } catch (error) {
    return `Would run ${cleaner.name}; its check failed: ${errorText(error)}.`;
  }
}

async function runCleaner(cleaner: Cleaner, options: DiskSweepOptions, roomy: () => boolean): Promise<string> {
  try {
    if ("stale" in cleaner) return removeStale(cleaner, options, roomy);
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

type Entry = { path: string; bytes: number; newest: number };

/** Why a folder must never be swept, or undefined when the sweep may look inside it. */
function refusal(root: string, home: string): string | undefined {
  if (!isAbsolute(root)) return "is not an absolute path";
  const given = resolve(root);
  if (given === "/") return "is /";
  if (!existsSync(given) && !isSymlink(given)) return undefined;
  if (isSymlink(given)) return "is a symlink, and the sweep never follows one";
  if (!lstatSync(given).isDirectory()) return "is not a folder";
  const real = realpathSync(given);
  const homes = [...new Set([resolve(home), existsSync(home) ? realpathSync(home) : resolve(home)])];
  const guarded = homes.flatMap((path) => [".t3", ".local/share/hedge", ".agents"].map((part) => join(path, part)));
  const inside = (path: string, folder: string) => path === folder || !relative(folder, path).startsWith("..") && !isAbsolute(relative(folder, path));
  for (const path of [given, real]) {
    if (homes.includes(path)) return "is $HOME";
    if (homes.some((me) => inside(me, path))) return "holds $HOME";
    const within = guarded.find((folder) => inside(path, folder));
    if (within) return `is in ${within}`;
    const holds = guarded.find((folder) => inside(folder, path));
    if (holds) return `holds ${holds}`;
  }
  for (let folder = real; ; folder = dirname(folder)) {
    if (existsSync(join(folder, ".git"))) return "is in a Git checkout";
    if (folder === dirname(folder)) return undefined;
  }
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Walks an entry without following a symlink. Returns undefined as soon as any part of it
 * belongs to someone else, was touched since the cutoff, or cannot be read, so the sweep keeps it.
 */
function measure(path: string, uid: number, cutoff: number): { bytes: number; newest: number } | undefined {
  const stat = lstatSync(path);
  if (stat.uid !== uid) return undefined;
  // A folder's access time moves whenever anyone lists it, the sweep included, so only a file's counts.
  let newest = Math.max(stat.mtimeMs, stat.ctimeMs, stat.isDirectory() ? 0 : stat.atimeMs);
  let bytes = stat.blocks * 512;
  if (newest >= cutoff) return undefined;
  if (!stat.isDirectory()) return { bytes, newest };
  for (const name of readdirSync(path)) {
    const inner = measure(join(path, name), uid, cutoff);
    if (!inner) return undefined;
    bytes += inner.bytes;
    newest = Math.max(newest, inner.newest);
  }
  return { bytes, newest };
}

/** The entries of a stale cleaner's folder that it may remove, oldest first, or the reason it looks at none. */
function staleEntries(stale: Stale, options: DiskSweepOptions): Entry[] | string {
  const refused = refusal(stale.root, options.home);
  if (refused) return `Refused {name}: ${stale.root} ${refused}.`;
  if (!existsSync(stale.root)) return `Skipped {name}: ${stale.root} does not exist.`;
  const root = realpathSync(stale.root);
  const cutoff = options.now() - stale.days * day;
  const use = options.inUse();
  const held = new Set<string>();
  for (const open of use.paths) for (let path = open; path.startsWith("/") && !held.has(path); path = dirname(path)) held.add(path);
  const busy = (path: string) => held.has(path) || use.cmdlines.some((line) => line.includes(path));
  const entries: Entry[] = [];
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    try {
      if (busy(path) || (!isSymlink(path) && existsSync(join(path, ".git")))) continue;
      const size = measure(path, options.uid, cutoff);
      if (!size) continue;
      entries.push({ path, ...size });
    } catch {
      continue;
    }
  }
  return entries.sort((a, b) => a.newest - b.newest);
}

function removeStale(cleaner: { name: string; stale: Stale }, options: DiskSweepOptions, roomy: () => boolean): string {
  const found = staleEntries(cleaner.stale, options);
  if (typeof found === "string") return found.replace("{name}", cleaner.name);
  let removed = 0;
  let bytes = 0;
  const failed: string[] = [];
  for (const entry of found) {
    if (roomy()) break;
    try {
      options.remove(entry.path);
      removed++;
      bytes += entry.bytes;
    } catch (error) {
      failed.push(`${entry.path} (${errorText(error)})`);
    }
  }
  const note = failed.length ? ` Could not remove ${failed.join(", ")}.` : "";
  return `${cleaner.name}: removed ${removed} ${removed === 1 ? "entry" : "entries"}, ${shownSize(bytes)}.${note}`;
}

/** Reads /proc for every process but this one: a scan whose own command line names a path must not count as using it. */
export function processUse(self = process.pid, proc = "/proc"): InUse {
  const use: InUse = { paths: [], cmdlines: [] };
  for (const pid of readdirSync(proc)) {
    if (!/^\d+$/.test(pid) || Number(pid) === self) continue;
    const dir = join(proc, pid);
    const attempt = (read: () => void) => { try { read(); } catch { /* the process ended or is not ours */ } };
    attempt(() => use.cmdlines.push(readFileSync(join(dir, "cmdline"), "utf8").split("\0").join(" ")));
    for (const link of ["cwd", "root", "exe"]) attempt(() => use.paths.push(readlinkSync(join(dir, link))));
    attempt(() => { for (const fd of readdirSync(join(dir, "fd"))) attempt(() => use.paths.push(readlinkSync(join(dir, "fd", fd)))); });
    attempt(() => { for (const line of readFileSync(join(dir, "maps"), "utf8").split("\n")) { const path = line.split(/\s+/).slice(5).join(" "); if (path.startsWith("/")) use.paths.push(path); } });
  }
  return use;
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
  home: string; env: Env; now?: () => number;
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
    uid: process.getuid?.() ?? -1,
    now: context.now ?? Date.now,
    inUse: () => processUse(),
    remove: (path) => rmSync(path, { recursive: true }),
    log,
    print: context.print ?? ((line) => console.log(line)),
  });
}

import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempDirs } from "../../../src/testing/git.ts";
import { pruneOptions } from "../../base/lib/prune.ts";
import type { Result } from "./process.ts";
import { diskSweep, diskSweepCommand, processUse, sweepCleaners, type DiskSweepOptions, type InUse } from "./disk-sweep.ts";

const gigabyte = 1024 ** 3;
const temp = tempDirs();
afterEach(() => temp.cleanup());

const home = "/home/me";
const launcher = "/home/me/.local/share/hedge/engine/hedge";
const bootLog = "/home/me/.t3/userdata/logs/boot-service.log";
const done: Result = { code: 0, stdout: "", stderr: "" };

function sweep(fields: Partial<DiskSweepOptions> = {}, freed: Record<string, number> = {}) {
  const logged: string[] = [];
  const printed: string[] = [];
  const ran: string[] = [];
  let free = 4 * gigabyte;
  const options: DiskSweepOptions = {
    home, dryRun: false, floorGigabytes: 15, alertGigabytes: 10, free: () => free, inodes: () => 0.5,
    cleaners: sweepCleaners(home, {}),
    installed: () => true,
    run: async (argv) => {
      ran.push(argv.join(" "));
      free += (freed[argv[0] === "sh" ? "hedge" : argv[0]!] ?? 0) * gigabyte;
      return argv[0] === "du" ? { code: 0, stdout: duOutput, stderr: "" } : done;
    },
    trimLog: (path, limitBytes, keepBytes) => {
      ran.push(`trim ${path} ${limitBytes / 1024 ** 2}M ${keepBytes / 1024 ** 2}M`);
      free += (freed.trim ?? 0) * gigabyte;
    },
    uid: process.getuid!(), now: () => Date.now(), inUse: () => ({ paths: [], cmdlines: [] }), remove: (path) => rmSync(path, { recursive: true }),
    log: (line) => logged.push(line), print: (line) => printed.push(line),
    ...fields,
  };
  return { options, logged, printed, ran };
}

const sizes: Array<[number, string]> = [
  [90, ""], [30, ".cache"], [20, ".cache/uv"], [12, "dev"], [11, "dev/big"], [9, ".t3"], [8, ".t3/worktrees"], [5, "notes"],
  [4, ".bun"], [3, ".bun/install"], [2, "go"], [1, "go/pkg"], [0.5, ".local"],
];
const duOutput = sizes.map(([gigabytes, path]) => `${gigabytes * 1024 * 1024}\t${path ? `${home}/${path}` : home}`).join("\n");

test("the cleaners are the base pack's plain hedge prune, the T3 boot log trim, then the pnpm, uv and Go cache cleaners, in this order, and never hedge prune --auto, T3's storage cleanup, Bun's cache, or docker", async () => {
  expect(sweepCleaners(home, {}).map((cleaner) => ("argv" in cleaner ? cleaner.argv : "trim" in cleaner ? ["trim", cleaner.trim.path] : ["stale", cleaner.stale.root]))).toEqual([
    ["sh", launcher, "prune"],
    ["trim", bootLog],
    ["pnpm", "store", "prune"],
    ["uv", "cache", "prune"],
    ["go", "clean", "-cache"],
  ]);
  expect((sweepCleaners(home, { HEDGE_ENGINE_DIR: "/opt/engine" })[0] as { argv: string[] }).argv).toEqual(["sh", "/opt/engine/hedge", "prune"]);
  const run = sweep();
  expect(await diskSweep(run.options)).toBe(0);
  expect(run.ran).toEqual([`sh ${launcher} prune`, `trim ${bootLog} 100M 20M`, "pnpm store prune", "uv cache prune", "go clean -cache", `du -x -k -d 2 ${home}`]);
  expect(run.ran.some((line) => /--auto|docker|bun|runStorageCleanup|nix|cargo/.test(line))).toBe(false);
});

test("the base pack runs the sweep's prune arguments as a plain prune, without the --auto pass that collects Nix garbage and removes Cargo, uv and old T3 files", () => {
  const prune = sweepCleaners(home, {})[0] as { argv: string[] };
  const parsed = pruneOptions(prune.argv.slice(3), () => {}, { home, env: {}, floorGigabytes: 10 });
  expect(parsed.auto).toBeNull();
  expect(parsed.options.dryRun).toBe(false);
});

test("a cleaner whose tool is not installed is skipped", async () => {
  const run = sweep({ installed: (tool) => tool !== "pnpm" && tool !== "go" });
  await diskSweep(run.options);
  expect(run.ran.slice(0, -1)).toEqual([`sh ${launcher} prune`, `trim ${bootLog} 100M 20M`, "uv cache prune"]);
  expect(run.logged).toContain("Skipped pnpm store prune: pnpm is not installed.");
  expect(run.logged).toContain("Skipped go clean -cache: go is not installed.");
});

test("a failing or hanging cleaner is logged, and the next one runs", async () => {
  const run = sweep({
    run: async (argv) => {
      run.ran.push(argv.join(" "));
      if (argv[0] === "uv") return { code: 1, stdout: "", stderr: "uv: something broke\nerror: cache is locked" };
      if (argv[0] === "pnpm") return { code: 124, stdout: "", stderr: "" };
      return argv[0] === "du" ? { code: 0, stdout: duOutput, stderr: "" } : done;
    },
  });
  expect(await diskSweep(run.options)).toBe(0);
  expect(run.ran.slice(0, -1)).toEqual([`sh ${launcher} prune`, `trim ${bootLog} 100M 20M`, "pnpm store prune", "uv cache prune", "go clean -cache"]);
  expect(run.logged).toEqual([
    "Sweep: 4.0G free, 50% of inodes free, floor 15G.",
    "hedge prune: done. 4.0G free, 50% of inodes free.",
    "trim the T3 boot log: done. 4.0G free, 50% of inodes free.",
    "pnpm store prune stopped at its 10 minute limit. 4.0G free, 50% of inodes free.",
    "uv cache prune failed with exit 1: error: cache is locked. 4.0G free, 50% of inodes free.",
    "go clean -cache: done. 4.0G free, 50% of inodes free.",
    "Still 4.0G free, 50% of inodes free, below the 10G alert floor. Nothing else is removed.",
  ]);
});

test("the sweep stops once free space is back above the floor", async () => {
  const run = sweep({}, { hedge: 6, pnpm: 6 });
  expect(await diskSweep(run.options)).toBe(0);
  expect(run.ran).toEqual([`sh ${launcher} prune`, `trim ${bootLog} 100M 20M`, "pnpm store prune"]);
  expect(run.logged.slice(-2)).toEqual(["pnpm store prune: done. 16.0G free, 50% of inodes free.", "16.0G free, 50% of inodes free, above the 15G and 10% inode floors, so the sweep stops."]);
  expect(run.printed).toEqual([]);
  const roomy = sweep({ free: () => 40 * gigabyte });
  await diskSweep(roomy.options);
  expect(roomy.ran).toEqual([]);
});

test("above the alert floor nothing is listed; below it, the report ends with the ten largest folders under $HOME from a read-only du", async () => {
  const between = sweep({}, { hedge: 8 });
  await diskSweep(between.options);
  expect(between.ran.at(-1)).toBe("go clean -cache");
  expect(between.printed).toEqual([]);
  const low = sweep();
  await diskSweep(low.options);
  expect(low.ran.at(-1)).toBe(`du -x -k -d 2 ${home}`);
  expect(low.printed).toEqual([[
    "The largest folders under $HOME, for you to decide:",
    `30.0G ${home}/.cache`, `20.0G ${home}/.cache/uv`, `12.0G ${home}/dev`, `11.0G ${home}/dev/big`, `9.0G ${home}/.t3`,
    `8.0G ${home}/.t3/worktrees`, `5.0G ${home}/notes`, `4.0G ${home}/.bun`, `3.0G ${home}/.bun/install`, `2.0G ${home}/go`,
  ].join("\n")]);
  const slow = sweep({ run: async (argv) => (argv[0] === "du" ? { code: 124, stdout: `${20 * 1024 * 1024}\t${home}/.cache\n`, stderr: "" } : done) });
  await diskSweep(slow.options);
  expect(slow.printed).toEqual([`The largest folders under $HOME, for you to decide:\n20.0G ${home}/.cache\ndu did not finish in 5 minutes, so the list may miss folders.`]);
});

test("a dry run lists the cleaners it would run, and runs none", async () => {
  const run = sweep({ dryRun: true, installed: (tool) => tool !== "go" });
  expect(await diskSweep(run.options)).toBe(0);
  expect([run.ran, run.printed]).toEqual([[], []]);
  expect(run.logged).toEqual([
    "Sweep (dry run): 4.0G free, 50% of inodes free, floor 15G.",
    "Would run hedge prune.",
    "Would run trim the T3 boot log.",
    "Would run pnpm store prune.",
    "Would run uv cache prune.",
    "Skipped go clean -cache: go is not installed.",
  ]);
});

function stubTools(dir: string) {
  mkdirSync(dir, { recursive: true });
  const script = (name: string, body: string) => (writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >> "${dir}/calls.log"\n${body}\n`), chmodSync(join(dir, name), 0o755));
  script("pnpm", "");
  script("uv", "exit 1");
  for (const tool of ["sh", "du"]) symlinkSync(`/usr/bin/${tool}`, join(dir, tool));
  return dir;
}

test("hedge disk-sweep runs the installed cleaners from PATH and the engine launcher, takes its floors from its arguments, and lists the largest folders", async () => {
  const sandbox = temp.make("sweep-home-");
  const bin = stubTools(join(sandbox, "bin"));
  mkdirSync(join(sandbox, "engine"));
  writeFileSync(join(sandbox, "engine/hedge"), `echo "hedge $*" >> "${bin}/calls.log"`);
  mkdirSync(join(sandbox, "data/inner"), { recursive: true });
  const env = { HOME: sandbox, PATH: bin, HEDGE_ENGINE_DIR: join(sandbox, "engine"), HEDGE_SETTINGS: JSON.stringify({ "base.diskFloorGigabytes": 10 }) };
  const lines: string[] = [];
  const code = await diskSweepCommand(["--floor", "1000000", "--alert-floor", "1000000"], { home: sandbox, env, log: (line) => lines.push(line), print: (line) => lines.push(line) });
  expect(code).toBe(0);
  expect(readFileSync(join(bin, "calls.log"), "utf8").trim().split("\n")).toEqual(["hedge prune", "pnpm store prune", "uv cache prune"]);
  expect(lines).toContain("Skipped go clean -cache: go is not installed.");
  expect(lines.some((line) => line.startsWith("uv cache prune failed with exit 1"))).toBe(true);
  expect(lines.at(-1)).toContain(`${sandbox}/data/inner`);
});

test("hedge disk-sweep takes only --dry-run and its two floors", async () => {
  const usage = "Usage: hedge disk-sweep [--dry-run] [--floor <gigabytes>] [--alert-floor <gigabytes>]";
  await expect(diskSweepCommand(["--all"], { home: "/nowhere", env: {} })).rejects.toThrow(usage);
  await expect(diskSweepCommand(["--floor"], { home: "/nowhere", env: {} })).rejects.toThrow(usage);
  await expect(diskSweepCommand(["--floor", "lots"], { home: "/nowhere", env: {} })).rejects.toThrow(usage);
});

test("the Disk watch risk text names each removal the sweep can make, and each one it never makes", () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dir, "../pack.json"), "utf8")) as { workflows: Array<{ id: string; risk?: string }> };
  const risk = manifest.workflows.find((workflow) => workflow.id === "disk-watch")!.risk!;
  const [removes, never] = risk.split("It never");
  for (const removal of [
    "hedge prune", "idle for 6 hours, or 24", "on the default branch", "merged pull request", "T3 thread is closed", "agent has been idle for a day",
    "lockfile and tool output changes", "Git no longer tracks", "boot log over 100 MB", "pnpm store prune", "uv cache prune", "go clean -cache",
    "Only when you turn them on", "docker builder prune --all", "docker image prune", "/tmp", "folders you list", "no process holds open", "refuse $HOME", "follow no symlink",
  ]) expect(removes).toContain(removal);
  for (const untouched of ["Nix garbage", "Cargo build output", "uv cache folder", "old T3 versions", "Docker volumes or containers", "Bun's cache"]) expect(never).toContain(untouched);
  expect(risk).toContain("It deletes no other file.");
});

test("a disk out of inodes with bytes to spare runs every cleaner, and below 5% the report lists the folders with the most files", async () => {
  const files = `26000000\t${home}\n9000000\t${home}/dev\n6000000\t${home}/dev/app-export\n2000000\t${home}/.cache\n`;
  const run = sweep({
    free: () => 14 * gigabyte, inodes: () => 0,
    run: async (argv) => { if (argv[0] !== "du") return done; return argv[1] === "--inodes" ? { code: 0, stdout: files, stderr: "" } : { code: 0, stdout: duOutput, stderr: "" }; },
  });
  expect(await diskSweep(run.options)).toBe(0);
  expect(run.logged.at(-1)).toBe("Still 14.0G free, 0% of inodes free, below the 5% inode alert floor. Nothing else is removed.");
  expect(run.printed).toEqual([`The folders under $HOME with the most files, for you to decide:\n9000000 ${home}/dev\n6000000 ${home}/dev/app-export\n2000000 ${home}/.cache`]);
});

const day = 24 * 60 * 60 * 1000;
const later = Date.now() + 30 * day;
const nobody: InUse = { paths: [], cmdlines: [] };
const settingsEnv = (settings: Record<string, unknown>) => ({ HEDGE_SETTINGS: JSON.stringify(settings) });

function touch(path: string, daysAgo: number, body = "x".repeat(4096)) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  const time = new Date(later - daysAgo * day);
  utimesSync(path, time, time);
}

function stale(root: string, fields: Partial<DiskSweepOptions> = {}) {
  return sweep({ cleaners: [{ name: "remove stale entries", stale: { root, days: 7 } }], now: () => later, inUse: () => nobody, ...fields });
}

test("the new cleaners are off unless set: Docker's build cache and dangling images, then /tmp, then each listed folder, with ~ expanded", () => {
  const names = (env: Record<string, string>) => sweepCleaners(home, env).map((cleaner) => cleaner.name);
  const base = ["hedge prune", "trim the T3 boot log", "pnpm store prune", "uv cache prune", "go clean -cache"];
  expect(names({})).toEqual(base);
  expect(names(settingsEnv({ "hub.diskSweepDocker": false, "hub.diskSweepStaleDays": 0, "hub.diskSweepFolders": "~/.cache/converter" }))).toEqual(base);
  const all = sweepCleaners(home, settingsEnv({ "hub.diskSweepDocker": true, "hub.diskSweepStaleDays": 3, "hub.diskSweepFolders": " ~/.cache/converter  /data/scratch " })).slice(base.length);
  expect(all).toEqual([
    { name: "docker builder prune", tool: "docker", argv: ["docker", "builder", "prune", "--all", "--force"], preview: { argv: ["docker", "builder", "du"], match: /^Reclaimable:/ } },
    { name: "docker image prune", tool: "docker", argv: ["docker", "image", "prune", "--force"], preview: { argv: ["docker", "image", "ls", "--filter", "dangling=true", "--format", "{{.ID}} {{.Size}}"] } },
    { name: "remove stale entries of /tmp", stale: { root: "/tmp", days: 3 } },
    { name: "remove stale entries of /home/me/.cache/converter", stale: { root: "/home/me/.cache/converter", days: 3 } },
    { name: "remove stale entries of /data/scratch", stale: { root: "/data/scratch", days: 3 } },
  ]);
  expect(all.some((cleaner) => "argv" in cleaner && /volume|container|system/.test(cleaner.argv.join(" ")))).toBe(false);
});

test("a stale cleaner removes only entries untouched for the set days, judged by the newest file inside, a recent read, and a recent move into place", async () => {
  const root = temp.make("sweep-stale-");
  touch(join(root, "old.bin"), 10);
  touch(join(root, "old-dir/a/b.bin"), 20);
  touch(join(root, "fresh.bin"), 1);
  touch(join(root, "mixed/old.bin"), 20);
  touch(join(root, "mixed/deep/fresh.bin"), 2);
  touch(join(root, "read-yesterday.bin"), 20);
  utimesSync(join(root, "read-yesterday.bin"), new Date(later - day), new Date(later - 20 * day));
  touch(join(root, "moved-in.bin"), 20);
  // Moved into place just now with an old modification time, as an extracted archive is: only its change time is recent.
  utimesSync(join(root, "moved-in.bin"), new Date(Date.now() - 20 * day), new Date(Date.now() - 20 * day));
  const run = stale(root, { now: () => Date.now() });
  await diskSweep(run.options);
  expect(readdirSync(root).sort()).toEqual(["fresh.bin", "mixed", "moved-in.bin", "old-dir", "old.bin", "read-yesterday.bin"]);
  const aged = stale(root);
  await diskSweep(aged.options);
  expect(readdirSync(root).sort()).toEqual(["fresh.bin", "mixed", "read-yesterday.bin"]);
  expect(aged.logged.some((line) => line.startsWith("remove stale entries: removed 3 entries"))).toBe(true);
});

test("a stale cleaner keeps an entry a process holds open, runs in, or names on its command line, and keeps entries it cannot own outright", async () => {
  const root = temp.make("sweep-busy-");
  for (const name of ["open.log", "cwd/x", "named.bin", "free.bin", "git/.git/HEAD"]) touch(join(root, name), 20);
  const run = stale(root, { inUse: () => ({ paths: [join(root, "open.log"), join(root, "cwd")], cmdlines: [`tail -f ${join(root, "named.bin")}`] }) });
  await diskSweep(run.options);
  expect(readdirSync(root).sort()).toEqual(["cwd", "git", "named.bin", "open.log"]);
  const foreign = stale(root, { uid: process.getuid!() + 1 });
  await diskSweep(foreign.options);
  expect(readdirSync(root).sort()).toEqual(["cwd", "git", "named.bin", "open.log"]);
});

test("the process scan sees a child's working folder and command line, but never its own process, so a scan that names a path does not count itself", async () => {
  const root = temp.make("sweep-proc-");
  touch(join(root, "work/file"), 0);
  const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)", join(root, "named")], { cwd: join(root, "work") });
  try {
    await Bun.sleep(300);
    const seen = processUse();
    expect(seen.paths).toContain(join(root, "work"));
    expect(seen.cmdlines.some((line) => line.includes(join(root, "named")))).toBe(true);
    const asChild = processUse(child.pid);
    expect(asChild.paths).not.toContain(join(root, "work"));
    expect(asChild.cmdlines.some((line) => line.includes(join(root, "named")))).toBe(false);
  } finally {
    child.kill();
    await child.exited;
  }
});

test("a stale cleaner never follows a symlink out of its folder: a linked entry loses only its link, and a link inside an entry keeps its target", async () => {
  const outside = temp.make("sweep-outside-");
  touch(join(outside, "keep.bin"), 30);
  const root = temp.make("sweep-links-");
  symlinkSync(outside, join(root, "link-to-outside"));
  touch(join(root, "dir/old.bin"), 30);
  symlinkSync(outside, join(root, "dir/inner-link"));
  const run = stale(root);
  await diskSweep(run.options);
  expect(readdirSync(root)).toEqual([]);
  expect(readdirSync(outside)).toEqual(["keep.bin"]);
  const linked = temp.make("sweep-linked-folder-");
  symlinkSync(outside, join(linked, "folder"));
  const viaLink = stale(join(linked, "folder"));
  await diskSweep(viaLink.options);
  expect(readdirSync(outside)).toEqual(["keep.bin"]);
  expect(viaLink.logged[1]).toStartWith(`Refused remove stale entries: ${join(linked, "folder")} is a symlink, and the sweep never follows one. `);
});

test("a stale cleaner refuses $HOME, /, a folder that holds $HOME, a relative path, a Git checkout or a folder inside one, and anything in .t3, .local/share/hedge or .agents", async () => {
  const sandbox = temp.make("sweep-refuse-");
  const me = join(sandbox, "home");
  const checkout = join(sandbox, "repo");
  for (const name of [".t3/worktrees/old", ".local/share/hedge/engine/old", ".agents/memory/old"]) touch(join(me, name, "file"), 30);
  touch(join(checkout, ".git/HEAD"), 30);
  touch(join(checkout, "node_modules/old/file"), 30);
  symlinkSync(me, join(sandbox, "alias"));
  const cases: Array<[string, string]> = [
    [me, "is $HOME"],
    ["/", "is /"],
    [sandbox, "holds $HOME"],
    ["relative/cache", "is not an absolute path"],
    [checkout, "is in a Git checkout"],
    [join(checkout, "node_modules"), "is in a Git checkout"],
    [join(me, ".t3"), `is in ${join(me, ".t3")}`],
    [join(me, ".t3/worktrees"), `is in ${join(me, ".t3")}`],
    [join(me, ".local/share/hedge"), `is in ${join(me, ".local/share/hedge")}`],
    [join(me, ".local"), `holds ${join(me, ".local/share/hedge")}`],
    [join(me, ".agents/memory"), `is in ${join(me, ".agents")}`],
    [`${me}/dev/../.t3/`, `is in ${join(me, ".t3")}`],
    [join(sandbox, "alias/.agents/memory"), `is in ${join(me, ".agents")}`],
  ];
  for (const [root, reason] of cases) {
    const run = stale(root, { home: me });
    await diskSweep(run.options);
    expect(run.logged[1]).toStartWith(`Refused remove stale entries: ${root} ${reason}. `);
  }
  expect(readdirSync(join(me, ".t3/worktrees"))).toEqual(["old"]);
  expect(readdirSync(join(me, ".local/share/hedge/engine"))).toEqual(["old"]);
  expect(readdirSync(join(me, ".agents/memory"))).toEqual(["old"]);
  expect(readdirSync(join(checkout, "node_modules"))).toEqual(["old"]);
});

test("a stale cleaner removes the oldest entries first and stops once the disk is back above the floor", async () => {
  const root = temp.make("sweep-order-");
  touch(join(root, "a"), 30);
  touch(join(root, "b"), 20);
  touch(join(root, "c"), 10);
  let free = 4 * gigabyte;
  const run = stale(root, { free: () => free, remove: (path) => { rmSync(path, { recursive: true }); free += 6 * gigabyte; } });
  await diskSweep(run.options);
  expect(readdirSync(root)).toEqual(["c"]);
  expect(run.logged.at(-1)).toBe("16.0G free, 50% of inodes free, above the 15G and 10% inode floors, so the sweep stops.");
});

test("a dry run lists each entry a stale cleaner would remove with its size, and what Docker would free, and removes nothing", async () => {
  const root = temp.make("sweep-dry-");
  touch(join(root, "old.bin"), 10, "x".repeat(3 * 1024 * 1024));
  touch(join(root, "fresh.bin"), 1);
  const run = sweep({
    dryRun: true, now: () => later, inUse: () => nobody,
    cleaners: [...sweepCleaners(home, settingsEnv({ "hub.diskSweepDocker": true })).slice(5), { name: "remove stale entries", stale: { root, days: 7 } }],
    run: async (argv) => {
      run.ran.push(argv.join(" "));
      if (argv[1] === "builder") return { code: 0, stdout: "ID\tRECLAIMABLE\nabc\ttrue\nShared:\t\t4GB\nReclaimable:\t16.59GB\nTotal:\t\t16.59GB\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  expect(await diskSweep(run.options)).toBe(0);
  expect(run.ran).toEqual(["docker builder du", "docker image ls --filter dangling=true --format {{.ID}} {{.Size}}"]);
  expect(readdirSync(root).sort()).toEqual(["fresh.bin", "old.bin"]);
  expect(run.logged.slice(1)).toEqual([
    "Would run docker builder prune: Reclaimable:\t16.59GB",
    "Would run docker image prune: nothing to remove.",
    `Would remove ${join(root, "old.bin")}: 3.0M, untouched 10 days.`,
    "remove stale entries would remove 1 entry, 3.0M in all.",
  ]);
});

test("hedge disk-sweep --dry-run reads the folders setting and lists stale entries without removing them", async () => {
  const sandbox = temp.make("sweep-cmd-");
  const folder = join(sandbox, "cache");
  touch(join(folder, "old.bin"), 40);
  const env = { HOME: sandbox, PATH: "", HEDGE_ENGINE_DIR: join(sandbox, "engine"), HEDGE_SETTINGS: JSON.stringify({ "base.diskFloorGigabytes": 10, "hub.diskSweepStaleDays": 7, "hub.diskSweepFolders": folder }) };
  const lines: string[] = [];
  expect(await diskSweepCommand(["--dry-run"], { home: sandbox, env, now: () => later, log: (line) => lines.push(line), print: (line) => lines.push(line) })).toBe(0);
  expect(lines).toContain(`remove stale entries of ${folder} would remove 1 entry, 4.0K in all.`);
  expect(readdirSync(folder)).toEqual(["old.bin"]);
});

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { optionalStringSetting } from "../../base/lib/settings.ts";
import type { Env } from "./decision-ledger.ts";
import { readPullRequest, type Run } from "./pr-ci.ts";
import { gradeOf, type Grade } from "./proof-autonomy.ts";
import { isProductionFile, mergeBase } from "./proof-checkout.ts";
import { runRecordOf } from "./proof-provenance.ts";
import { liveRunCovered, proofDirectory, readOwed, type ProofIdentity, type SweepExclusion } from "./proof.ts";

export const mutationSweepKind = "mutation-sweep";
export const sweepExclusionSetting = "pull-requests.sweepExcludedPaths";

type Hunk = { path: string; start: number; end: number };

const hunkHeader = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const verdicts = [["killed ", /^(\d+) by +\S/], ["equivalent ", /^(\d+) because +\S/]] as const;

export async function requireMutationSweep(home: string, head: ProofIdentity, run: Run, env: Env, body?: string) {
  const reason = mutationSweepReason(gradeOf(body ?? readPullRequest(head, run).body));
  if (!reason) return;
  const excluded = excludedPaths(head.repository, env);
  const leftToLiveRun = excluded !== undefined && Boolean((await readOwed(home, head))?.kinds.includes("live-run"));
  const hunks = changedHunks(head, run);
  const skipped = leftToLiveRun ? hunks.filter(({ path }) => excluded(path)) : [];
  const swept = hunks.filter((hunk) => !skipped.includes(hunk));
  const paths = [...new Set(swept.map(({ path }) => path))];
  const liveRunPaths = [...new Set(skipped.map(({ path }) => path))];
  let ignored = 0;
  const covered = (await evidenceLines(home, head)).flatMap((line) => {
    const named = paths.flatMap((path) => namedLine(path, line));
    if (named.length === 1) return named;
    const candidate = line.trimStart();
    if (!named.length && liveRunPaths.some((path) => namedLine(path, candidate).length)) return [];
    if (verdicts.some(([prefix]) => candidate.startsWith(prefix))) ignored++;
    return [];
  });
  const uncovered = swept.filter(({ path, start, end }) => !covered.some((named) => named.path === path && named.line >= start && named.line <= end));
  if (!uncovered.length) return;
  const owesNoLiveRun = excluded && !leftToLiveRun && uncovered.some(({ path }) => excluded(path))
    ? `${sweepExclusionSetting} leaves a hunk of an excluded path to the live-run only while the PR owes one: run hedge proof require --kinds live-run.\n`
    : "";
  const ignoredNote = ignored
    ? `\nIgnored ${ignored} verdict ${ignored === 1 ? "line" : "lines"} that did not match either verdict format for exactly one swept path.\n`
    : " ";
  throw new Error(`${head.repository}#${head.pr} is ${reason}, so its first final read needs mutation-sweep evidence at HEAD ${head.commit.slice(0, 7)}: in each changed production hunk, a mutant that a test killed.${ignoredNote}No killed mutant covers:
${hunkList(uncovered)}${skipped.length ? `Hunks ${liveRunCovered}:\n${hunkList(skipped)}` : ""}${owesNoLiveRun}Mutate each hunk, run the tests that should catch it, and print one line per killed mutant: "killed <path>:<line> by <test>". For a hunk that no mutant can change, such as a comment, print "equivalent <path>:<line> because <why>". Save that output at HEAD with hedge proof run --kind ${mutationSweepKind} -- <your sweep command>, then run this command again. Only output that hedge proof run captured counts.`);
}

export const liveRunCoverage = (head: ProofIdentity, run: Run, env: Env) => (body: string): SweepExclusion | undefined => {
  const excluded = mutationSweepReason(gradeOf(body)) ? excludedPaths(head.repository, env) : undefined;
  if (!excluded) return undefined;
  try {
    const hunks = changedHunks(head, run).filter(({ path }) => excluded(path)).map(hunkName);
    return hunks.length ? { hunks } : undefined;
  } catch (error) { return { unread: (error as Error).message }; }
};

function excludedPaths(repository: string, env: Env) {
  const globs = (optionalStringSetting(sweepExclusionSetting, env) ?? "").split(",").flatMap((pair) => {
    const split = pair.indexOf("=");
    const glob = pair.slice(split + 1).trim();
    return split > 0 && glob && pair.slice(0, split).trim().toLowerCase() === repository.toLowerCase() ? [new Bun.Glob(glob)] : [];
  });
  return globs.length ? (path: string) => globs.some((glob) => glob.match(path)) : undefined;
}

export function mutationSweepReason({ tier, oneWay }: Grade) {
  const critical = tier === "critical";
  if (critical && oneWay) return "critical and a one-way door";
  return critical ? "critical" : oneWay ? "a one-way door" : undefined;
}

function namedLine(path: string, line: string) {
  return verdicts.flatMap(([verdict, rest]) => {
    const prefix = `${verdict}${path}:`;
    const named = line.startsWith(prefix) && rest.exec(line.slice(prefix.length));
    return named ? [{ path, line: Number(named[1]) }] : [];
  });
}

const hunkName = ({ path, start, end }: Hunk) => `${path}:${start === end ? start : `${start}-${end}`}`;
const hunkList = (hunks: Hunk[]) => hunks.map((hunk) => `- ${hunkName(hunk)}\n`).join("");

function git(run: Run, args: string[]) {
  const result = run(["env", "-u", "GIT_DIFF_OPTS", "git", "-c", "core.quotePath=false", ...args]);
  if (result.code !== 0) throw new Error(`Cannot read the changed hunks here: git ${args[0]} failed (${result.stderr.trim().split("\n")[0] ?? ""})`);
  return result.stdout;
}

function changedHunks(head: ProofIdentity, run: Run) {
  const base = mergeBase(head, run);
  const fields = git(run, ["diff", "--raw", "-z", "--find-renames", "-l0", "--no-relative", base, head.commit]).split("\0");
  const hunks: Hunk[] = [];
  for (let index = 0; index + 1 < fields.length;) {
    const [oldMode, mode, , , status] = fields[index]!.split(" ");
    const paired = /^[RC]/.test(status ?? "");
    const oldPath = fields[index + 1]!;
    const path = fields[index + (paired ? 2 : 1)]!;
    index += paired ? 3 : 2;
    if (regular(mode) && isProductionFile(path)) hunks.push(...blobHunks(path, regular(oldMode) ? `${base}:${oldPath}` : undefined, `${head.commit}:${path}`, run));
  }
  return hunks;
}

const regular = (mode = "") => /^:?100/.test(mode);

function blobHunks(path: string, before: string | undefined, after: string, run: Run): Hunk[] {
  if (!before) {
    const lines = git(run, ["cat-file", "blob", after]).split("\n");
    const count = lines.at(-1) === "" ? lines.length - 1 : lines.length;
    return count > 0 ? [{ path, start: 1, end: count }] : [];
  }
  return hunksOf(path, git(run, ["diff", "--text", "--unified=0", "--inter-hunk-context=0", "--no-color", "--no-ext-diff", "--no-textconv", before, after, "--"]));
}

function hunksOf(path: string, diff: string) {
  return diff.split("\n").flatMap((line): Hunk[] => {
    const hunk = hunkHeader.exec(line);
    if (!hunk) return [];
    const start = Number(hunk[1]);
    const count = Number(hunk[2] ?? 1);
    return count > 0 ? [{ path, start, end: start + count - 1 }] : [];
  });
}

async function evidenceLines(home: string, head: ProofIdentity) {
  const directory = join(proofDirectory(home, head), mutationSweepKind);
  const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error; });
  const captured = (await Promise.all(files.map(async (file) => await runRecordOf(join(directory, file)) ? join(directory, file) : undefined))).filter((file) => file !== undefined);
  const texts = await Promise.all(captured.map((file) => readFile(file, "utf8")));
  return texts.flatMap((text) => text.split("\n"));
}

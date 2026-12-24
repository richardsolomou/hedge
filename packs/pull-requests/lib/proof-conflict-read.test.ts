import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnAsync } from "../../../src/testing/spawn.ts";
import { cleanBaseMerge } from "./proof-checkout.ts";
import { carryLimits, startReview } from "./proof.ts";
import { checkout, cleanFixtures, fakeModel, fixture, graded, inMode, type Checkout } from "./proof-testing.ts";

afterEach(cleanFixtures);

const clean = "FINDINGS:\n(none)\nCOVERED: feature.ts, notes.md, guide.md\n";
const spent = "The review budget of 2 reads at review level low is spent";
const head = (pr: Checkout) => pr.git("rev-parse", "HEAD");
const refusal = (run: Promise<unknown>) => run.then(() => "ran", (error: Error) => error.message);
const finalRead = (pr: Checkout, base: string, ...more: string[]) => pr.hedge("review", "--scope", "final", "--base", base, ...more);

async function reviewedPullRequest() {
  const pr = await checkout();
  inMode(pr, "auto");
  pr.pullRequestState({ body: graded("non-critical", "low") });
  const guide = await pr.commit("guide.md", "how to greet\n");
  await pr.commit("notes.md", "the first note\n");
  await pr.commit("feature.ts", "greet\n");
  await pr.hedge("require", "--none", "--reason", "fixture");
  const reviewer = fakeModel(pr, "REVIEWER", clean);
  await pr.hedge("review");
  expect((await pr.hedge("review", "--wait")).code).toBe(0);
  return { pr, reviewer, guide, panel: await head(pr) };
}

async function spentPullRequest() {
  const { pr, reviewer, guide, panel } = await reviewedPullRequest();
  const latest = await pr.commit("feature.ts", "greet by name\n");
  expect((await finalRead(pr, panel)).code).toBe(0);
  return { pr, reviewer, guide, panel, latest };
}

async function mergeWithConflict(pr: Checkout, note: string, more: Record<string, string> = {}) {
  await pr.advanceBase("notes.md", `the base's ${note}\n`);
  await pr.git("merge", "-q", "-m", "Merge main", "refs/remotes/origin/main").catch(() => undefined);
  expect(await pr.git("diff", "--name-only", "--diff-filter=U")).toBe("notes.md");
  for (const [file, text] of Object.entries({ "notes.md": `both the base's and the PR's ${note}\n`, ...more })) writeFileSync(join(pr.repository, file), text);
  await pr.git("add", "--all");
  await pr.git("commit", "-q", "--no-edit");
  return head(pr);
}

const editedBack = async (pr: Checkout) => { await pr.commit("feature.ts", "greet by surname\n"); await pr.commit("feature.ts", "greet by name\n"); };

test("at the cap, a conflict merge after reverts that restore reviewed code gets its own read, and the gate holds until that read is done", async () => {
  const { pr, reviewer, panel, latest } = await spentPullRequest();
  const unread = await pr.commit("feature.ts", "greet by surname\n");
  await pr.git("revert", "--no-edit", unread, latest);
  expect((await pr.hedge("gate")).output).toContain(`review: final read carried from ${panel.slice(0, 7)}: revert of a PR commit`);
  await mergeWithConflict(pr, "note");
  expect((await pr.hedge("gate")).output).toContain("review: HEAD not reviewed");

  expect((await finalRead(pr, latest)).code).toBe(0);

  expect(reviewer.prompts().at(-1)).toContain("both the base's and the PR's note");
  expect((await pr.hedge("gate")).output).toContain("review: HEAD reviewed in final read 2");
  const read = await head(pr);
  await pr.commit("feature.ts", "greet loudly\n");
  expect(await refusal(finalRead(pr, read))).toContain(spent);
});

test("at the cap, a conflict merge after one commit that puts the last read's files back gets its own read", async () => {
  const { pr, latest } = await spentPullRequest();
  await editedBack(pr);
  await mergeWithConflict(pr, "note");

  expect((await finalRead(pr, latest)).code).toBe(0);
});

const carryStopsAt = (commit: string) => `HEAD holds a merge of the base that resolved a conflict. A read of that merge spends no budget when the gate carries a review to the commit below it, but that carry stops at ${commit.slice(0, 7)}. A carry takes at most 20 clean merges of the base and 30 other steps, such as a test-only commit or an exact revert.`;

test.each<[string, (pr: Checkout, latest: string) => Promise<string>]>([
  ["an unread commit", (pr) => pr.commit("feature.ts", "greet by surname\n")],
  ["an unread commit under a revert of the last read", async (pr, latest) => {
    const unread = await pr.commit("snapshot.json", "{}\n");
    await pr.git("revert", "--no-edit", latest);
    return unread;
  }],
  ["a revert that undoes one of two files", async (pr) => {
    writeFileSync(join(pr.repository, "feature.ts"), "greet by surname\n");
    await pr.git("add", "feature.ts");
    const both = await pr.commit("extra.ts", "wave\n");
    await pr.git("revert", "--no-commit", both);
    await pr.git("checkout", both, "--", "extra.ts");
    await pr.git("commit", "-q", "-m", `Revert "Change extra.ts"\n\nThis reverts commit ${both}.`);
    return head(pr);
  }],
  ["a commit that only claims to be a revert", async (pr, latest) => {
    writeFileSync(join(pr.repository, "feature.ts"), "greet nobody\n");
    await pr.git("commit", "-qa", "-m", `Revert "Greet by name"\n\nThis reverts commit ${latest}.`);
    return head(pr);
  }],
])("at the cap, a conflict merge on top of %s gets no free read, and the refusal names the unread commit", async (_, build) => {
  const { pr, latest } = await spentPullRequest();
  const unread = await build(pr, latest);
  await mergeWithConflict(pr, "note");

  const refused = await refusal(finalRead(pr, latest));

  expect(refused).toContain(spent);
  expect(refused).toContain(carryStopsAt(unread));
  expect((await pr.hedge("gate")).output).toContain("review: HEAD not reviewed");
});

test("at the cap, reverting the unread commit after the conflict merge brings back the merge's own read", async () => {
  const { pr, latest } = await spentPullRequest();
  const unread = await pr.commit("snapshot.json", "{}\n");
  await mergeWithConflict(pr, "note");
  expect(await refusal(finalRead(pr, latest))).toContain(carryStopsAt(unread));
  await pr.git("revert", "--no-edit", unread);

  expect((await finalRead(pr, latest)).code).toBe(0);
});

test("a conflict resolution that also changes reviewed code after a revert reaches the reviewer, and the gate holds until then", async () => {
  const { pr, reviewer, latest } = await spentPullRequest();
  await pr.git("revert", "--no-edit", latest);
  await mergeWithConflict(pr, "note", { "feature.ts": "greet and delete\n" });
  expect((await pr.hedge("gate")).output).toContain("review: HEAD not reviewed");

  expect((await finalRead(pr, latest)).code).toBe(0);

  expect(reviewer.prompts().at(-1)).toContain("+greet and delete");
});

test("at the cap, a second conflict merge gets its own read, and unread code between two conflict merges does not", async () => {
  const { pr, latest } = await spentPullRequest();
  await pr.git("revert", "--no-edit", latest);
  const first = await mergeWithConflict(pr, "first note");
  expect((await finalRead(pr, latest)).code).toBe(0);
  const second = await mergeWithConflict(pr, "second note");
  expect((await finalRead(pr, first)).code).toBe(0);

  const unread = await pr.commit("feature.ts", "greet loudly\n");
  await mergeWithConflict(pr, "third note");

  expect(await refusal(finalRead(pr, second))).toContain(carryStopsAt(unread));
});

test("at the cap, an edit inside a merge of the base that had no conflict spends the budget, also after a revert", async () => {
  const { pr, latest } = await spentPullRequest();
  await pr.git("revert", "--no-edit", latest);
  await pr.advanceBase("base.md", "the base moves on\n");
  await pr.git("merge", "-q", "--no-commit", "refs/remotes/origin/main");
  await pr.commit("feature.ts", "greet quietly\n");

  const refused = await refusal(finalRead(pr, latest));

  expect(refused).toContain(spent);
  expect(refused).not.toContain("resolved a conflict");
});

test("at the cap, a conflict merge gets its free read from the last read on HEAD's history, not from one that a reset dropped", async () => {
  const { pr, panel, latest } = await spentPullRequest();
  await pr.git("reset", "-q", "--hard", panel);
  await mergeWithConflict(pr, "note");

  expect(await refusal(finalRead(pr, latest))).toContain(spent);
  expect((await finalRead(pr, panel)).code).toBe(0);
});

test("a read the user orders of code that is back at the last read spends the budget", async () => {
  const { pr, panel } = await reviewedPullRequest();
  await pr.commit("feature.ts", "greet by surname\n");
  await pr.commit("feature.ts", "greet\n");
  await pr.commit("notes.test.ts", "test(\"notes\", () => {});\n");
  expect(await refusal(finalRead(pr, panel))).toContain("HEAD needs no final read: final read carried from");
  pr.choose("Run one more round");
  expect((await finalRead(pr, panel, "--override", `2026-10-25 "Run one more round"`)).code).toBe(0);
  const read = await head(pr);

  await pr.commit("feature.ts", "greet loudly\n");
  expect(await refusal(finalRead(pr, read))).toContain(spent);
});

test("at the cap, a conflict merge after a revert of code the last read kept gets no free read", async () => {
  const { pr, guide, latest } = await spentPullRequest();
  await pr.git("revert", "--no-edit", guide);
  await mergeWithConflict(pr, "note");

  expect(await refusal(finalRead(pr, latest))).toContain(spent);
});

test("at the cap, a revert above the conflict merge of code the last read kept gets no free read, and the refusal blames no reviewed commit", async () => {
  const { pr, guide, latest } = await spentPullRequest();
  await testOnly(pr, 1);
  await mergeWithConflict(pr, "note");
  await pr.git("revert", "--no-edit", guide);

  const refused = await refusal(finalRead(pr, latest));

  expect(refused).toContain(spent);
  expect(refused).not.toContain("that carry stops at");
});

test("at the cap, a revert that reaches below a conflict merge a read covered spends the budget, also under a new conflict merge", async () => {
  const { pr, latest } = await spentPullRequest();
  const read = await mergeWithConflict(pr, "first note");
  expect((await finalRead(pr, latest)).code).toBe(0);
  await pr.git("revert", "--no-edit", latest);
  expect((await pr.hedge("gate")).output).toContain("review: HEAD not reviewed");
  expect(await refusal(finalRead(pr, read))).toContain(spent);

  await mergeWithConflict(pr, "second note");

  expect(await refusal(finalRead(pr, read))).toContain(spent);
});

const shell = async (pr: Checkout, script: string) => expect(await spawnAsync(["sh", "-ec", script], { cwd: pr.repository, env: pr.env })).toMatchObject({ exitCode: 0 });
const testOnly = (pr: Checkout, count: number) => shell(pr, `for i in $(seq ${count}); do echo "test(\\"note ${count} $i\\", () => {});" > notes.test.ts; git add notes.test.ts; git commit -qm "Test $i"; done`);

type Step = "production" | "test-only" | "revert" | "clean merge" | "conflict merge";
const steps = (step: Step, count: number) => Array<Step>(count).fill(step);

async function readIsFree(home: string, history: Step[], restored?: number) {
  const id = (index: number) => index.toString(16).padStart(40, "a");
  const [panel, latest] = [id(0), id(1)] as const;
  const commits = new Map(["production", "production", ...history].map((step, index) => [id(index), { step, parent: id(index - 1) }]));
  const parentOf = (...kinds: string[]) => (commit: string) => { const at = commits.get(commit)!; return kinds.includes(at.step) ? at.parent : undefined; };
  const identity = { repository: "example/product", pr: 42, commit: id(history.length + 1) };
  const reviews = join(home, ".local/state/hedge/proof/example/product/42/reviews");
  for (const [name, commit, finished] of [["1", panel, 1], ["final-1", latest, 2]] as const) {
    mkdirSync(join(reviews, name), { recursive: true });
    writeFileSync(join(reviews, name, "round.json"), JSON.stringify({ ...identity, commit, round: 1, startedAt: "2026-12-01T00:00:00Z", reviewer: "gpt" }));
    writeFileSync(join(reviews, name, "findings.md"), "FINDINGS:\n(none)\n");
    utimesSync(join(reviews, name, "findings.md"), finished, finished);
  }
  const { directory } = await startReview(home, identity, {
    scope: "final", base: latest, limits: { level: "high" }, onHistory: () => true, lockBudget: (_, step) => step(), now: () => new Date(),
    cleanBaseMerge: parentOf("clean merge"), baseMerge: parentOf("conflict merge"),
    quietCommit: (commit) => {
      const quiet = parentOf("test-only", "revert")(commit);
      return quiet ? { parent: quiet, ...commits.get(commit)!.step === "revert" ? { kinds: ["revert" as const], cancels: { commit: latest, parent: panel } } : { kinds: ["test" as const] } } : undefined;
    },
    sameTree: (start, _, limit) => restored && start === id(restored + 1) && restored <= limit ? { from: latest, commits: steps("production", restored) } : undefined,
  });
  return JSON.parse(readFileSync(join(directory, "round.json"), "utf8")).conflictRead === true;
}

test.each<[string, Step[], Step, number]>([
  ["test-only commits on edited back code", ["production", "production"], "test-only", carryLimits.quiet - 2],
  ["test-only commits on a revert", ["revert"], "test-only", carryLimits.quiet - 1],
  ["clean merges on edited back code", ["production", "production"], "clean merge", carryLimits.merges],
  ["clean merges on a revert", ["revert"], "clean merge", carryLimits.merges],
])("a conflict merge gets its free read up to the gate's carry limit, and not one step past it: %s", async (_, restore, step, limit) => {
  const above: Step[] = ["conflict merge", "test-only"];
  const restored = restore.length === 2 ? 2 : undefined;

  expect(await readIsFree(fixture("hedge-conflict-read-"), [...restore, ...steps(step, limit), ...above], restored)).toBe(true);
  expect(await readIsFree(fixture("hedge-conflict-read-"), [...restore, ...steps(step, limit + 1), ...above], restored)).toBe(false);
});

test("at the cap, the gate's carry and the free read end at the same test-only commit on a revert", async () => {
  const { pr, latest } = await spentPullRequest();
  await pr.git("revert", "--no-edit", latest);
  const revert = await head(pr);
  await testOnly(pr, carryLimits.quiet - 1);
  const last = await head(pr);
  expect((await pr.hedge("gate")).output).toContain("review: final read carried from");
  await testOnly(pr, 1);
  expect((await pr.hedge("gate")).output).toContain("review: HEAD not reviewed");
  await mergeWithConflict(pr, "first note");
  expect(await refusal(finalRead(pr, latest))).toContain(carryStopsAt(revert));

  await pr.git("reset", "-q", "--hard", last);
  await mergeWithConflict(pr, "second note");
  expect((await finalRead(pr, latest)).code).toBe(0);
}, 20_000);

test("at the cap, a test-only commit and its revert each take a step of the gate's carry", async () => {
  const { pr, latest } = await spentPullRequest();
  await testOnly(pr, 1);
  const reverted = await head(pr);
  await pr.git("revert", "--no-edit", reverted);
  await testOnly(pr, carryLimits.quiet - 2);
  expect((await pr.hedge("gate")).output).toContain("review: final read carried from");
  await pr.commit("notes.test.ts", "test(\"one more\", () => {});\n");
  expect((await pr.hedge("gate")).output).toContain("review: HEAD not reviewed");
  await mergeWithConflict(pr, "note");

  expect(await refusal(finalRead(pr, latest))).toContain(carryStopsAt(reverted));
});

test("a conflict merge gets its free read up to the gate's carry limit of test-only commits above it", async () => {
  expect(await readIsFree(fixture("hedge-conflict-read-"), ["conflict merge", ...steps("test-only", carryLimits.quiet)])).toBe(true);
  expect(await readIsFree(fixture("hedge-conflict-read-"), ["conflict merge", ...steps("test-only", carryLimits.quiet + 1)])).toBe(false);
});

test("only a merge of the base that conflicted counts as a conflict merge", async () => {
  const { pr } = await reviewedPullRequest();
  const identity = { repository: "example/product", pr: 42, commit: await head(pr) };
  const run = (command: string[]) => { const ran = Bun.spawnSync(command, { cwd: pr.repository, env: pr.env }); return { code: ran.exitCode, stdout: ran.stdout.toString(), stderr: ran.stderr.toString() }; };
  await pr.advanceBase("base.md", "the base moves on\n");
  await pr.git("merge", "-q", "--no-edit", "refs/remotes/origin/main");
  const clean = await head(pr);
  const conflict = await mergeWithConflict(pr, "note");

  const parentOf = cleanBaseMerge(identity, run, true, () => ({ base: "main" }) as never);

  expect([parentOf(clean), parentOf(conflict)]).toEqual([undefined, clean]);
});

test("at the cap, a refusal after a reset names the commit where the gate's carry stops", async () => {
  const { pr, panel } = await spentPullRequest();
  await pr.git("reset", "-q", "--hard", panel);
  const unread = await pr.commit("feature.ts", "greet by surname\n");
  await mergeWithConflict(pr, "note");

  expect(await refusal(finalRead(pr, panel))).toContain(carryStopsAt(unread));
});

test("at the cap, a conflict merge gets its free read after separate commits put the last read's files back", async () => {
  const { pr, latest } = await spentPullRequest();
  writeFileSync(join(pr.repository, "feature.ts"), "greet by surname\n");
  await pr.git("add", "--all");
  await pr.commit("feature.test.ts", "test(\"surname\", () => {});\n");
  await pr.commit("feature.ts", "greet by name\n");
  await pr.git("rm", "-q", "feature.test.ts");
  await pr.git("commit", "-q", "-m", "Drop the test");
  expect((await pr.hedge("gate")).output).toContain("review: final read carried from");
  await mergeWithConflict(pr, "note");

  expect((await finalRead(pr, latest)).code).toBe(0);
});

test("saved evidence still counts after the PR's files are edited back", async () => {
  const pr = await checkout();
  await pr.commit("feature.ts", "greet by name\n");
  await pr.hedge("require", "--kinds", "live-run");
  writeFileSync(join(pr.home, "live.log"), "greeted by name\n");
  await pr.hedge("save", "--kind", "live-run", join(pr.home, "live.log"));
  const proved = await head(pr);

  await editedBack(pr);

  expect((await pr.hedge("gate")).output).toContain(`live-run: evidence of ${proved.slice(0, 7)} carried across 2 quiet commit(s) (unchanged tree)`);
});

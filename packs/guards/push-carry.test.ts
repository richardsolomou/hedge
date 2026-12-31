import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolateGit } from "../../src/testing/git.ts";
import { spawnAsync } from "../../src/testing/spawn.ts";
import { checkout, cleanFixtures, graded, type Checkout } from "../pull-requests/lib/proof-testing.ts";
import { guardCall } from "./hooks/guards.ts";

isolateGit();

const roots: string[] = [];
afterAll(() => { cleanFixtures(); roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })); });

async function refusal(pr: Checkout, command: string, cwd = pr.repository) {
  const root = mkdtempSync(join(tmpdir(), "push-carry-root-"));
  roots.push(root);
  return (await guardCall({ tool_name: "Bash", tool_input: { command }, cwd }, pr.home, root))?.hookSpecificOutput.permissionDecisionReason;
}

const lensAnswer = (findings: string) => `FINDINGS:\n${findings}\nCOVERED: app.ts, feature.txt, limits.test.ts\n`;
const minor = lensAnswer("- feature.txt:1 | minor | Design | a name reads plain | rename it | anchor: greet");

async function finishWith(pr: Checkout, round: string, findings: string) {
  writeFileSync(join(pr.repository, "findings.md"), findings);
  expect((await pr.hedge("review-finish", "--round", round, "--reviewer", "gpt-6.1-sol", "findings.md")).code).toBe(0);
}

async function spentBudget(headRef?: string) {
  const pr = await checkout();
  pr.pullRequestState({ body: graded("non-critical", "low"), headRef });
  await pr.commit("limits.test.ts", "export const most = 3;\n");
  await pr.commit("app.ts", "import { most } from \"./limits.test.ts\";\nexport const app = most;\n");
  await pr.commit("feature.txt", "greet\n");
  await pr.hedge("require", "--none", "--reason", "fixture");
  pr.env.HEDGE_PROOF_REVIEWER = `cat >/dev/null; printf '%s' '${minor}'`;
  await pr.hedge("review", "--lens", "correctness");
  expect((await pr.hedge("review", "--wait")).code).toBe(0);
  const panel = await pr.git("rev-parse", "HEAD");
  const read = await pr.commit("feature.txt", "greet every member\n");
  await pr.hedge("review-start", "--scope", "final", "--base", panel);
  await finishWith(pr, "final-1", "No findings.\n");
  return { pr, read };
}

const moving = "Hedge blocked this push: a pull request of this repository has spent its review budget and its last read has not reached the base branch, and this command also runs another Git command, which can move a branch or change where the push goes, so Hedge cannot tell which commit the push sends or whether it carries that read. Run the push in a command of its own.";
const short = (commit: string) => commit.slice(0, 12);
const inShell = async (pr: Checkout, script: string) => expect((await spawnAsync(["sh", "-c", script], { cwd: pr.repository, env: pr.env })).exitCode).toBe(0);
const conflictMerge = "git checkout -q main && echo 'greet base' > feature.txt && git add feature.txt && git commit -qm 'Base greeting' && git update-ref refs/remotes/origin/main HEAD && git checkout -q feature && ! git merge -q main && echo 'greet every member' > feature.txt && git add feature.txt && git commit -q --no-edit";

describe("a push to a pull request past its review budget", () => {
  let pr: Checkout;
  let read: string;
  let base: string;
  beforeAll(async () => {
    ({ pr, read } = await spentBudget());
    base = await pr.git("rev-parse", "main");
  });

  const fresh = async () => {
    await pr.git("checkout", "-qf", "feature");
    await pr.git("reset", "-q", "--hard", read);
    await pr.git("branch", "-f", "main", base);
    await pr.git("update-ref", "refs/remotes/origin/main", base);
  };

  test("passes when it only adds test commits, which carry the last read", async () => {
    await fresh();
    await pr.commit("feature.test.ts", "test(\"greets every member\", () => {});\n");
    expect(await refusal(pr, "git push origin feature")).toBeUndefined();
  });

  test("is refused when a commit changes a non-test file, and names that commit, the read, and the ways out", async () => {
    await fresh();
    await pr.commit("feature.test.ts", "test(\"greets\", () => {});\n");
    const code = await pr.commit("feature.txt", "greet each member\n");
    const denied = await refusal(pr, "git push origin feature");
    expect(denied).toStartWith(`Hedge blocked this push: example/product#42 has spent its review budget of 2 reads at review level low, and pushing ${code.slice(0, 12)} to feature does not carry the last read of ${read.slice(0, 12)}, so hedge proof gate will hold the PR with "HEAD not reviewed".`);
    expect(denied).toContain(`The commits that break the carry:\n- ${short(code)}: a change to a non-test file: feature.txt\nDrop each such commit, or revert it exactly with git revert <sha>`);
    expect(denied).toContain("HEDGE_PUSH_UNREAD='<why>' git push <remote> <branch>");
    expect(denied).not.toContain("Change feature.txt");
  });

  test("passes once the push names its reason in HEDGE_PUSH_UNREAD, and not with an empty one or one the shell fills in", async () => {
    await fresh();
    await pr.commit("feature.txt", "greet each member\n");
    expect(await refusal(pr, "HEDGE_PUSH_UNREAD='The judge asked for this fix.' git push origin feature")).toBeUndefined();
    expect(await refusal(pr, "HEDGE_PUSH_UNREAD= git push origin feature")).toContain("Hedge blocked this push");
    expect(await refusal(pr, "HEDGE_PUSH_UNREAD=\"$reason\" git push origin feature")).toContain("Hedge blocked this push");
    expect(await refusal(pr, "export HEDGE_PUSH_UNREAD='An earlier reason.'; git push origin feature")).toContain("Hedge blocked this push");
    expect(await refusal(pr, "HEDGE_PUSH_UNREAD='A reason.' env -u HEDGE_PUSH_UNREAD git push origin feature")).toContain("Hedge blocked this push");
  });

  test("is refused when the same command also moves the branch, since the commit it pushes does not exist yet", async () => {
    await fresh();
    writeFileSync(join(pr.repository, "feature.txt"), "greet each member\n");
    expect(await refusal(pr, "git commit -qam 'Greet each member' && git push origin feature")).toContain(moving);
    expect(await refusal(pr, "git checkout -qb scratch && git commit -qam 'Greet each member' && git push origin scratch:feature")).toContain(moving);
    expect(await refusal(pr, "ls && git push origin feature")).toBeUndefined();
    expect(await refusal(pr, "git restore feature.txt && git push origin feature")).toContain(moving);
    expect(await refusal(pr, "git status && git push origin feature")).toContain(moving);
    expect(await refusal(pr, "git reset --soft HEAD -- && git push origin feature")).toContain(moving);
    expect(await refusal(pr, "git stash -q && git push origin feature")).toContain(moving);
    expect(await refusal(pr, "git fetch -q . main:feature && git push origin feature")).toContain(moving);
    expect(await refusal(pr, "git config branch.feature.pushRemote origin && git push")).toContain(moving);
    expect(await refusal(pr, "git remote set-url origin ../elsewhere && git push origin feature")).toContain(moving);
    await pr.git("checkout", "-qf", "-B", "other", "main");
    expect(await refusal(pr, "git switch -q feature && git push origin HEAD")).toContain(moving);
    expect(await refusal(pr, "git branch -f feature main && git push origin feature")).toContain(moving);
  });

  test("checks the named push normally when Git reads follow it", async () => {
    await fresh();
    const commands = [
      "git push -u origin HEAD:refs/heads/feature 2>&1 | tail -1; git rev-parse HEAD",
      "git --no-pager rev-parse --verify HEAD && git push origin feature && git status --short",
      "git push origin feature; git log --oneline -1; git diff --stat",
    ];
    for (const command of commands) expect(await refusal(pr, command)).toBeUndefined();
    await pr.commit("feature.txt", "greet each member\n");
    for (const command of commands) {
      const denied = await refusal(pr, command);
      expect(denied).toContain("does not carry the last read");
      expect(denied).not.toContain(moving);
    }
  });

  test("still refuses compound pushes whose ordering or inputs the guard cannot establish", async () => {
    await fresh();
    for (const command of [
      "git push origin; git rev-parse HEAD",
      "git push origin $BRANCH; git rev-parse HEAD",
      "git push origin HEAD:refs/heads/feature & git status",
      "git push origin HEAD:refs/heads/feature | git status",
      "git push origin HEAD:refs/heads/feature; git diff --output=changes.patch",
      "git push origin HEAD:refs/heads/feature; git fetch origin main",
      "git -c pager.rev-parse=custom rev-parse HEAD && git push origin feature",
    ]) expect(await refusal(pr, command)).toContain(moving);
  });

  test("lets a command that moves a branch push once the last read landed in the base", async () => {
    await fresh();
    await pr.git("update-ref", "refs/remotes/origin/main", read);
    writeFileSync(join(pr.repository, "feature.txt"), "greet each member\n");
    expect(await refusal(pr, "git commit -qam 'Greet each member' && git push origin feature")).toBeUndefined();
  });

  test("runs no signature verifier the repository configures for git log", async () => {
    await fresh();
    const marker = join(pr.repository, "..", "verifier-ran");
    const verifier = join(pr.repository, "..", "verifier.sh");
    writeFileSync(verifier, `#!/bin/sh\ntouch ${marker}\nexit 1\n`, { mode: 0o755 });
    await pr.commit("feature.txt", "greet each member\n");
    const object = (await pr.git("cat-file", "commit", "HEAD")).replace(/\n\n/, "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n fake\n -----END PGP SIGNATURE-----\n\n");
    writeFileSync(join(pr.repository, "..", "signed-commit"), `${object}\n`);
    const signed = await pr.git("hash-object", "-t", "commit", "-w", join(pr.repository, "..", "signed-commit"));
    await pr.git("update-ref", "refs/heads/feature", signed);
    await pr.git("config", "log.showSignature", "true");
    await pr.git("config", "gpg.program", verifier);
    const denied = await refusal(pr, "git push origin feature");
    await pr.git("config", "--unset", "log.showSignature");
    await pr.git("config", "--unset", "gpg.program");
    expect([denied?.includes(`- ${short(signed)}: a change to a non-test file: feature.txt`), existsSync(marker)]).toEqual([true, false]);
  });

  const withRounds = async (change: (round: { pullHead: Record<string, unknown> }) => void, check: () => Promise<void>) => {
    const reviews = join(pr.pullRequest, "reviews");
    const files = readdirSync(reviews).map((round) => join(reviews, round, "round.json")).filter((file) => existsSync(file));
    const saved = files.map((file) => readFileSync(file, "utf8"));
    files.forEach((file, at) => {
      const round = JSON.parse(saved[at]!);
      change(round);
      writeFileSync(file, JSON.stringify(round));
    });
    try { await check(); } finally { files.forEach((file, at) => writeFileSync(file, saved[at]!)); }
  };

  test("skips a pull request whose rounds an older Hedge wrote without a base branch", async () => {
    await fresh();
    await pr.commit("feature.txt", "greet each member\n");
    await withRounds((round) => { delete round.pullHead.baseRef; }, async () => {
      expect(await refusal(pr, "git push origin feature")).toBeUndefined();
      expect(await refusal(pr, "git commit --allow-empty -qm 'Empty' && git push origin feature")).toBeUndefined();
    });
  });

  test("keeps a secret-shaped file name out of the refusal", async () => {
    await fresh();
    const name = ["gh", "p_", "a1".repeat(18)].join("");
    await pr.commit(`${name}.txt`, "greet\n");
    const denied = await refusal(pr, "git push origin feature");
    expect(denied).toContain("a change to a non-test file: [redacted GitHub token]");
    expect(denied).not.toContain(name);
  });

  test("checks against a base remote that has the base branch, when another remote of the repository lacks it", async () => {
    await fresh();
    await pr.git("remote", "add", "mirror", await pr.git("remote", "get-url", "origin"));
    const code = await pr.commit("feature.txt", "greet each member\n");
    const denied = await refusal(pr, "git push origin feature");
    await pr.git("remote", "remove", "mirror");
    expect(denied).toContain(`- ${short(code)}: a change to a non-test file: feature.txt`);
  });

  test("lets the push go when Git fails while it checks", async () => {
    await fresh();
    await pr.commit("feature.test.ts", "test(\"greets\", () => {});\n");
    await pr.git("config", "grep.patternType", "unknown");
    const answer = await refusal(pr, "git push origin feature");
    await pr.git("config", "--unset", "grep.patternType");
    expect(answer).toBeUndefined();
  });

  test("runs no merge driver the repository configures, and lets the push go unchecked", async () => {
    await fresh();
    const marker = join(pr.repository, "..", "driver-ran");
    await inShell(pr, conflictMerge);
    await pr.git("config", "merge.custom.driver", `touch ${marker}; false`);
    writeFileSync(join(pr.repository, ".git", "info", "attributes"), "feature.txt merge=custom\n");
    const answer = await refusal(pr, "git push origin feature");
    await pr.git("config", "--unset", "merge.custom.driver");
    rmSync(join(pr.repository, ".git", "info", "attributes"));
    expect([answer, existsSync(marker)]).toEqual([undefined, false]);
  });

  test("lets a push go when the read is only on a merged side branch, without walking the base history", async () => {
    await fresh();
    await pr.git("checkout", "-q", "main");
    await pr.commit("base.txt", "base\n");
    await pr.git("merge", "-q", "--no-ff", "--no-edit", "feature");
    const merged = await pr.git("rev-parse", "HEAD");
    await pr.git("checkout", "-q", "feature");
    expect(await refusal(pr, `git push origin ${merged}:refs/heads/feature`)).toBeUndefined();
  });

  test("names only the commits above a tree the read already covered", async () => {
    await fresh();
    const changed = await pr.commit("feature.txt", "greet each member\n");
    await pr.commit("feature.txt", "greet every member\n");
    const docs = await pr.commit("README.md", "Greets each member.\n");
    const denied = await refusal(pr, "git push origin feature");
    expect(denied).toContain(`The commits that break the carry:\n- ${short(docs)}: a change to a non-test file: README.md\nDrop`);
    expect(denied).not.toContain(short(changed));
  });

  test("is refused for a docs hunk, which is no test either", async () => {
    await fresh();
    const docs = await pr.commit("README.md", "Greets each member.\n");
    expect(await refusal(pr, "git push origin HEAD:feature")).toContain(`- ${short(docs)}: a change to a non-test file: README.md`);
  });

  test("is refused when a test it changes is imported by code, and names the importer", async () => {
    await fresh();
    const test = await pr.commit("limits.test.ts", "export const most = 4;\n");
    expect(await refusal(pr, "git push origin feature")).toContain(`- ${short(test)}: a change to a test that code imports: limits.test.ts, imported by app.ts`);
  });

  test("passes an exact revert of a commit since the read, and refuses one that is not exact", async () => {
    await fresh();
    const code = await pr.commit("feature.txt", "greet each member\n");
    await pr.git("revert", "--no-edit", code);
    expect(await refusal(pr, "git push origin feature")).toBeUndefined();
    await fresh();
    await pr.commit("feature.txt", "greet each member\n");
    writeFileSync(join(pr.repository, "feature.txt"), "greet all members\n");
    await pr.git("commit", "-q", "-am", `Revert "Change feature.txt"\n\nThis reverts commit ${await pr.git("rev-parse", "HEAD")}.`);
    const loose = await pr.git("rev-parse", "HEAD");
    expect(await refusal(pr, "git push origin feature")).toContain(`- ${short(loose)}: a revert of ${(await pr.git("rev-parse", "HEAD~1")).slice(0, 12)} that is not exact: it does not undo that commit file for file`);
  });

  test("leaves a push with a merge since the read to the gate, a clean merge of the base and a conflict merge alike", async () => {
    await fresh();
    await pr.advanceBase("shared.txt", "base\n");
    await pr.git("merge", "-q", "--no-edit", "origin/main");
    await pr.commit("feature.txt", "greet each member\n");
    expect(await refusal(pr, "git push origin feature")).toBeUndefined();
    await fresh();
    await inShell(pr, conflictMerge);
    expect(await refusal(pr, "git push origin feature")).toBeUndefined();
  });
});

test("a same-command push names no branch, since the pull request past its budget may live on a branch outside this checkout", async () => {
  const branch = ["gh", "p_", "b2".repeat(18)].join("");
  const { pr } = await spentBudget(branch);
  const denied = await refusal(pr, "git commit --allow-empty -qm 'Empty' && git push origin feature");
  expect(denied).toBe(moving);
  expect(denied).not.toContain(branch);
  expect(denied).not.toContain("redacted");
});

test("a push to a pull request within its review budget passes, whatever it changes and whatever else the command runs", async () => {
  const pr = await checkout();
  pr.pullRequestState({ body: graded("non-critical", "medium") });
  await pr.commit("feature.txt", "greet\n");
  await pr.hedge("require", "--none", "--reason", "fixture");
  pr.env.HEDGE_PROOF_REVIEWER = `cat >/dev/null; printf '%s' 'FINDINGS:\n(none)\nCOVERED: feature.txt\n'`;
  await pr.hedge("review");
  expect((await pr.hedge("review", "--wait")).code).toBe(0);
  await pr.commit("feature.txt", "greet the member\n");
  expect(await refusal(pr, "git push origin feature")).toBeUndefined();
  writeFileSync(join(pr.repository, "feature.txt"), "greet each member\n");
  expect(await refusal(pr, "git commit -qam 'Greet each member' && git push origin feature")).toBeUndefined();
});

test("a danger PR keeps its extra read at the push: the push passes at its level's cap and is refused past the danger read", async () => {
  const pr = await checkout();
  pr.pullRequestState({ body: graded("non-critical", "low") });
  await pr.commit("feature.txt", "greet\n");
  await pr.commit("auth-token.ts", "export const token = 1;\n");
  await pr.hedge("require", "--none", "--reason", "fixture");
  pr.env.HEDGE_PROOF_REVIEWER = `cat >/dev/null; printf '%s' '${lensAnswer("(none)").replace("COVERED: app.ts, feature.txt, limits.test.ts", "COVERED: auth-token.ts, feature.txt")}'`;
  expect((await pr.hedge("level")).output).toStartWith("Review level: low with a danger read (");
  await pr.hedge("review");
  expect((await pr.hedge("review", "--wait")).code).toBe(0);
  let base = await pr.git("rev-parse", "HEAD");
  await pr.commit("feature.txt", "greet every member\n");
  await pr.hedge("review-start", "--scope", "final", "--base", base);
  await finishWith(pr, "final-1", "No findings.\n");
  await pr.git("update-ref", "refs/remotes/origin/main", "main");
  await pr.commit("feature.txt", "greet each member\n");
  expect(await refusal(pr, "git push origin feature")).toBeUndefined();

  base = await pr.git("rev-parse", "HEAD~1");
  await pr.hedge("review-start", "--scope", "final", "--base", base);
  await finishWith(pr, "final-2", "No findings.\n");
  await pr.commit("feature.txt", "greet all members\n");
  expect(await refusal(pr, "git push origin feature")).toStartWith("Hedge blocked this push: example/product#42 has spent its review budget of 3 reads at review level low with a danger read, ");
});

test("a repository whose project workflow is off skips its own carry check, and keeps the one of a pull request elsewhere", async () => {
  const { pr } = await spentBudget();
  await pr.commit("feature.txt", "greet each member\n");
  const clone = join(pr.home, "dev/github.com/example/product");
  cpSync(pr.repository, clone, { recursive: true });
  mkdirSync(join(pr.home, ".local/state/hedge"), { recursive: true });
  const settings = join(pr.home, ".local/state/hedge/settings.json");
  writeFileSync(settings, "{}");
  expect(await refusal(pr, "git push origin feature", clone)).toContain("example/product#42 has spent its review budget");
  writeFileSync(settings, JSON.stringify({ "guards.workflow-off-repos": "example/product" }));
  expect(await refusal(pr, "git push origin feature", clone)).toBeUndefined();
  expect(await refusal(pr, "git push origin feature")).toContain("example/product#42 has spent its review budget");
  expect(await refusal(pr, "git status && git push origin feature", clone)).toContain(moving);
  const proof = join(pr.home, ".local/state/hedge/proof");
  cpSync(join(proof, "example/product"), join(proof, "upstream/product"), { recursive: true });
  await pr.git("-C", clone, "remote", "add", "upstream", "https://github.com/upstream/product.git");
  await pr.git("-C", clone, "update-ref", "refs/remotes/upstream/main", "refs/remotes/origin/main");
  expect(await refusal(pr, "git push origin feature", clone)).toContain("upstream/product#42 has spent its review budget");
});

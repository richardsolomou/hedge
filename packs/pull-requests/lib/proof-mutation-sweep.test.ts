import { afterEach, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runIn } from "./pr-ci.ts";
import { liveRunCoverage } from "./proof-mutation-sweep.ts";
import { renderSection } from "./proof-receipt.ts";
import { renderPage } from "./proof-receipt-page.ts";
import type { ProofSummary } from "./proof.ts";
import { checkout, clean, cleanFixtures, fakeModel, fixture, graded, noDecisions, reviewJson, verdict, type Checkout } from "./proof-testing.ts";

afterEach(cleanFixtures);

const oneWayDoor = `## Merge risk\n\n<!-- merge-risk -->\n**Merge risk: medium** · one-way door: the stored greetings change shape\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n${noDecisions}`;
const quoted = 'send to "all".txt';
const spaced = " lead.txt";
const colon = "policy:1 by default.txt";

async function reviewedPr(body: string) {
  const pr = await checkout();
  pr.pullRequestState({ body });
  await pr.git("config", "diff.interHunkContext", "5");
  await pr.advanceBase("names.txt", "ada\ngrace\nalan\nlinus\n");
  await pr.advanceBase("crlf.txt", "hi\n");
  await pr.advanceBase("roster.txt", "one\ntwo\nthree\nfour\nfive\nsix\n");
  await pr.advanceBase(".gitattributes", "wire.txt diff\n");
  await pr.advanceBase("wire.txt", "a\0\nb\nc\n");
  await pr.advanceBase("colors.txt", "red\norange\nyellow\ngreen\nblue\nviolet\n");
  await pr.git("checkout", "-q", "main");
  symlinkSync("hi", join(pr.repository, "link.txt"));
  await pr.git("add", "link.txt");
  await pr.git("commit", "-q", "-m", "Link the greeting");
  await pr.git("update-ref", "refs/remotes/origin/main", "HEAD");
  await pr.git("checkout", "-q", "feature");
  await pr.git("merge", "-q", "--ff-only", "main");
  await pr.git("config", "diff.renameLimit", "1");
  pr.env.GIT_DIFF_OPTS = "--unified=3";
  await pr.commit("feature.txt", "greet\n");
  await pr.hedge("require", "--none", "--reason", "the greeting has no runtime");
  const reviewer = fakeModel(pr, "REVIEWER", clean);
  expect((await pr.hedge("review")).code).toBe(0);
  expect((await pr.hedge("review", "--wait")).code).toBe(0);
  const reviewed = await pr.git("rev-parse", "HEAD");
  reviewer.answer("No findings.");
  await pr.commit("feature.txt", "greet\nwave\n");
  await pr.commit("shared.txt", "one\ntwo\n");
  await pr.commit("names.txt", "ada\nalan\nlinus!\n");
  await pr.commit(quoted, "hi\n");
  await pr.commit(spaced, "hi\nthere");
  await pr.commit("empty.txt", "");
  await pr.git("mv", "roster.txt", "lineup.txt");
  await pr.commit("lineup.txt", "one\ntwo!\nthree\nfour\nfive!\nsix\n");
  await pr.git("mv", "colors.txt", "palette.txt");
  await pr.commit("palette.txt", "red\norange\nyellow!\ngreen\nblue\nviolet\n");
  await pr.git("rm", "-q", "link.txt");
  await pr.commit("link.txt", "hi");
  await pr.commit("wire.txt", "a\0\nB\nc\n");
  await pr.commit(colon, "strict\n");
  await pr.commit("policy", "open\n");
  const odd = `${await pr.git("merge-base", "main", "HEAD")}:wire.txt`;
  await pr.commit(odd, "odd\n");
  writeFileSync(join(pr.repository, ".git", "info", "attributes"), "wire.txt -diff\n");
  await pr.commit("crlf.txt", "hi\r@@ -1 +7,3 @@\n");
  mkdirSync(join(pr.repository, "vendor"));
  await pr.git("update-index", "--add", "--cacheinfo", `160000,${await pr.git("rev-parse", "main")},vendor`);
  await pr.git("commit", "-q", "-m", "Add the vendored module");
  await pr.commit("greet.test.ts", "expect(greet()).toBe(\"hi\");\n");
  return { pr, reviewed, reviewer, odd };
}

const finalRead = (pr: Checkout, base: string) => pr.hedge("review", "--scope", "final", "--base", base);
const sweep = (pr: Checkout, ...lines: string[]) => pr.hedge("run", "--kind", "mutation-sweep", "--", "printf", "%s\\n", ...lines);
const refused = (read: Promise<unknown>) => read.then(() => "the read ran", (error: Error) => error.message);

test("the first final read of a critical PR names each changed production hunk that no captured killed mutant covers, and the command that saves the sweep", async () => {
  const { pr, reviewed, reviewer, odd } = await reviewedPr(graded("critical"));
  const typed = join(pr.home, "typed.txt");
  writeFileSync(typed, "killed shared.txt:2 by shared.test.ts\n");
  expect((await pr.hedge("save", "--kind", "mutation-sweep", typed)).code).toBe(0);
  expect((await sweep(pr, "killed feature.txt:2 by greet.test.ts", `killed ${quoted}:1 by send.test.ts`, "equivalent names.txt:3 because the name is only shown", `killed ${spaced}:1 by lead.test.ts`, "killed lineup.txt:5 by roster.test.ts", "killed crlf.txt:1 by retries 503:2 by timeout", "killed palette.txt:3 by colors.test.ts", "killed link.txt:1 by link.test.ts", "killed wire.txt:2 by wire.test.ts", `killed ${colon}:1 by policy.test.ts`, `killed ${odd}:1 by odd.test.ts`, "survived shared.txt:2 by shared.test.ts", "killed shared.txt:1 by shared.test.ts", "killed shared.txt:2 (no test named)", "killed mutant-021 shared.txt:2 by shared.test.ts")).code).toBe(0);
  const asked = reviewer.prompts().length;

  const refusal = await refused(finalRead(pr, reviewed));

  expect(refusal).toContain("example/product#42 is critical, so its first final read needs mutation-sweep evidence");
  expect(refusal).toContain(`No killed mutant covers:\n- lineup.txt:2\n- policy:1\n- ${colon}:1\n- shared.txt:2\nMutate each hunk`);
  // The named policy path also has a prefix that matches another changed path.
  expect(refusal).toContain("Ignored 3 verdict lines that did not match either verdict format for exactly one swept path.");
  expect(refusal).toContain("hedge proof run --kind mutation-sweep -- <your sweep command>");
  expect(await refused(pr.hedge("review-start", "--scope", "final", "--base", reviewed))).toBe(refusal);
  expect(reviewer.prompts().length).toBe(asked);
});

test("the first final read of a one-way door needs the sweep of every changed production hunk, one per separate edit", async () => {
  const { pr, reviewed, odd } = await reviewedPr(oneWayDoor);

  const refusal = await refused(finalRead(pr, reviewed));

  expect(refusal).toContain(`\n- ${odd}:1\n`);
  expect(refusal).toContain("example/product#42 is a one-way door, so its first final read needs mutation-sweep evidence");
  expect(refusal.replace(`- ${odd}:1\n`, "")).toContain(`No killed mutant covers:\n- ${spaced}:1-2\n- crlf.txt:1\n- feature.txt:1-2\n- lineup.txt:2\n- lineup.txt:5\n- link.txt:1\n- names.txt:3\n- palette.txt:3\n- policy:1\n- ${colon}:1\n- ${quoted}:1\n- shared.txt:2\n- wire.txt:2\nMutate each hunk`);
});

test("a sweep that covers every changed production hunk at HEAD lets the first final read run, the refusal before it reserved nothing, and later final reads need no new sweep", async () => {
  const { pr, reviewed, odd } = await reviewedPr(graded("critical"));
  expect((await sweep(pr, "killed feature.txt:1 by greet.test.ts")).code).toBe(0);
  expect(await refused(finalRead(pr, reviewed))).toContain("\n- names.txt:3\n");
  const complete = ["killed feature.txt:1 by greet.test.ts", "killed shared.txt:2 by shared.test.ts", "killed names.txt:3 by names.test.ts", `killed ${quoted}:1 by send.test.ts`, `killed ${spaced}:1 by lead.test.ts`, "killed lineup.txt:2 by roster.test.ts", "killed lineup.txt:5 by roster.test.ts", "killed crlf.txt:1 by crlf.test.ts", "killed palette.txt:3 by colors.test.ts", "killed link.txt:1 by link.test.ts", "killed wire.txt:2 by wire.test.ts", `equivalent ${colon}:1 because the policy is only shown`, "killed policy:1 by policy.test.ts", `killed ${odd}:1 by odd.test.ts`];
  expect((await sweep(pr, ...complete)).code).toBe(0);
  await pr.commit("notes.test.ts", "expect(notes()).toBe(1);\n");
  expect(await refused(finalRead(pr, reviewed))).toContain("\n- names.txt:3\n");
  expect((await sweep(pr, ...complete)).code).toBe(0);

  const first = await finalRead(pr, reviewed);
  const firstRead = await pr.git("rev-parse", "HEAD");
  await pr.commit("feature.txt", "greet\nwave\nbow\n");
  const second = await finalRead(pr, firstRead);

  expect(reviewJson(first.output)).toMatchObject({ round: "final", id: "final-1" });
  expect(reviewJson(second.output)).toMatchObject({ round: "final", id: "final-2" });
});

const excluding = (pr: Checkout, pairs: string) => {
  pr.env.HEDGE_SETTINGS = JSON.stringify({ ...JSON.parse(pr.env.HEDGE_SETTINGS!), "pull-requests.sweepExcludedPaths": pairs });
};

async function scriptedPr(...owed: string[]) {
  const pr = await checkout();
  pr.pullRequestState({ body: graded("critical") });
  excluding(pr, "other/repo=src/**, example/product=scripts/**");
  await pr.commit("feature.txt", "greet\n");
  await pr.hedge("require", ...owed);
  const reviewer = fakeModel(pr, "REVIEWER", clean);
  expect((await pr.hedge("review")).code).toBe(0);
  expect((await pr.hedge("review", "--wait")).code).toBe(0);
  const reviewed = await pr.git("rev-parse", "HEAD");
  reviewer.answer("No findings.");
  for (const folder of ["src", "scripts/deep"]) mkdirSync(join(pr.repository, folder), { recursive: true });
  await pr.commit("src/send.ts", "send\n");
  await pr.commit("scripts/parity.ts", "check\n");
  await pr.commit("scripts/deep/report.ts", "report\n");
  return { pr, reviewed };
}

test("a repository's excluded paths leave their hunks to the live-run the PR owes, the refusal lists them apart, and a sweep of the rest lets the first final read run", async () => {
  const { pr, reviewed } = await scriptedPr("--kinds", "live-run");

  expect((await sweep(pr,
    "killed scripts/parity.ts:1 by parity.test.ts",
    "  equivalent scripts/deep/report.ts:1 because the report is covered by the live run",
    "killed src/send.ts:1 (missing test)",
  )).code).toBe(0);
  const refusal = await refused(finalRead(pr, reviewed));
  expect((await sweep(pr, "killed feature.txt:1 by greet.test.ts", "killed src/send.ts:1 by send.test.ts")).code).toBe(0);
  const read = await finalRead(pr, reviewed);

  expect(refusal).toContain("Ignored 1 verdict line that did not match either verdict format for exactly one swept path.");
  expect(refusal).toContain("No killed mutant covers:\n- feature.txt:1\n- src/send.ts:1\nHunks covered by live-run (excluded path):\n- scripts/deep/report.ts:1\n- scripts/parity.ts:1\nMutate each hunk");
  expect(reviewJson(read.output)).toMatchObject({ round: "final", id: "final-1" });
});

test("while the PR owes no live-run, an excluded path needs the sweep like any other, and the refusal names the command that owes one", async () => {
  const { pr, reviewed } = await scriptedPr("--none", "--reason", "the greeting has no runtime");

  const refusal = await refused(finalRead(pr, reviewed));

  expect(refusal).toContain("No killed mutant covers:\n- feature.txt:1\n- scripts/deep/report.ts:1\n- scripts/parity.ts:1\n- src/send.ts:1\npull-requests.sweepExcludedPaths leaves a hunk of an excluded path to the live-run only while the PR owes one: run hedge proof require --kinds live-run.\nMutate each hunk");
});

test("the gate's live-run line of a critical PR names each hunk it covers for the sweep, and the judge reads it", async () => {
  const { pr, reviewed } = await scriptedPr("--kinds", "live-run");
  const judge = fakeModel(pr, "JUDGE", verdict());
  expect((await pr.hedge("run", "--kind", "live-run", "--", "echo", "parity holds")).code).toBe(0);
  expect((await sweep(pr, "killed feature.txt:1 by greet.test.ts", "killed src/send.ts:1 by send.test.ts")).code).toBe(0);
  expect((await finalRead(pr, reviewed)).code).toBe(0);

  const gate = await pr.hedge("gate");

  const covered = "; covered by live-run (excluded path): scripts/deep/report.ts:1, scripts/parity.ts:1\n";
  expect(gate.output).toContain(covered);
  expect(judge.prompts().at(-1) ?? "").toContain(covered.trim());
});

test("a report outside the checkout still reads the gate of a PR whose live-run covers excluded hunks", async () => {
  const { pr, reviewed } = await scriptedPr("--kinds", "live-run");
  fakeModel(pr, "JUDGE", verdict());
  expect((await pr.hedge("run", "--kind", "live-run", "--", "echo", "parity holds")).code).toBe(0);
  expect((await sweep(pr, "killed feature.txt:1 by greet.test.ts", "killed src/send.ts:1 by send.test.ts")).code).toBe(0);
  expect((await finalRead(pr, reviewed)).code).toBe(0);
  expect((await pr.hedge("gate")).code).toBe(0);

  const report = await pr.decideIn(fixture("hedge-report-elsewhere-"), "report", "--pr", "example/product#42");

  expect(report.output).toContain("- Merge example/product#42: its proofs pass, and it waits on your merge word.");
});

async function sweepReceipt(path: string) {
  const { pr, reviewed } = await scriptedPr("--kinds", "live-run");
  await pr.commit(path, "report\n".repeat(1000));
  fakeModel(pr, "JUDGE", verdict());
  expect((await pr.hedge("run", "--kind", "live-run", "--", "echo", "parity holds")).code).toBe(0);
  expect((await sweep(pr, "killed feature.txt:1 by greet.test.ts", "killed src/send.ts:1 by send.test.ts")).code).toBe(0);
  expect((await finalRead(pr, reviewed)).code).toBe(0);
  const summary = JSON.parse((await pr.hedge("gate", "--json")).output) as ProofSummary;
  const display = { lines: {}, screenshots: [] };

  return { summary, gated: true, display, notChecked: [], reviews: [], screenshots: [] };
}

test("both receipts list excluded hunks even when the line range reaches four digits", async () => {
  const receipt = await sweepReceipt("scripts/deep/report.ts");
  const { summary, display } = receipt;
  const { section } = renderSection(receipt);
  const page = renderPage({ summary, title: "Test PR", commits: [], records: [], rounds: [], verdicts: [], display, decisions: [], notChecked: [], notes: {} });

  const covered = "covered by live-run (excluded path): scripts/deep/report.ts:1-1000, scripts/parity.ts:1";
  expect([section.includes(covered), page.includes(covered)]).toEqual([true, true]);
});

test("the PR receipt still checks the excluded file name for production figures", async () => {
  const receipt = await sweepReceipt("scripts/report-1234.ts");
  expect(() => renderSection(receipt)).toThrow("the excluded paths of live-run looks like a production figure");
});

test("where git cannot read the changed hunks, the live-run coverage says so instead of naming none", async () => {
  const pr = await checkout();
  excluding(pr, "example/product=scripts/**");
  const outside = runIn(fixture("hedge-no-checkout-"), pr.env);

  const coverage = liveRunCoverage({ repository: "example/product", pr: 42, commit: await pr.git("rev-parse", "HEAD") }, outside, pr.env)(graded("critical"));

  expect(coverage).toEqual({ unread: expect.stringContaining("no remote of this checkout points at example/product") });
});

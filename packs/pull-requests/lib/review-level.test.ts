import { afterEach, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { localLedger, type DecisionState, type GateResult } from "./decision-ledger.ts";
import { checkout, cleanFixtures, fakeModel, graded, hubAt, inMode, ledgerDecisions, strand, type Checkout } from "./proof-testing.ts";
import { derivedLevel, levelQuestion, reviewLevel } from "./review-level.ts";

afterEach(cleanFixtures);

const major = (anchor: string) => `FINDINGS:\n- feature.ts:1 | major | Correctness | the greeting drops the name | greet by name | anchor: ${anchor}\nCOVERED: feature.ts\n`;
const clean = "FINDINGS:\n(none)\nCOVERED: feature.ts\n";
const jsonLine = (output: string) => JSON.parse(output.split("\n").find((line) => line.startsWith("{"))!);
const knownIssuesStep = `list it in a "## Known issues" section of the PR body`;
const override = `2026-10-25 "Run one more round"`;

async function pullRequestAt(body: string) {
  const pr = await checkout();
  inMode(pr, "auto");
  pr.pullRequestState({ body });
  await pr.commit("feature.ts", "greet\n");
  await pr.hedge("require", "--none", "--reason", "fixture");
  return { pr, reviewer: fakeModel(pr, "REVIEWER", major("greet")) };
}

async function answer(pr: Checkout, round: string) {
  const numbers = [...(await pr.hedge("show", "--round", round)).output.matchAll(/^(\d+)\. /gm)].map(([, number]) => number);
  writeFileSync(join(pr.repository, "responses.md"), numbers.map((number) => `${number}. fixed: the greeting names the member\n`).join(""));
  expect((await pr.hedge("respond", "--round", round, "responses.md")).code).toBe(0);
}

async function panel(pr: Checkout, answered = true) {
  const started = await pr.hedge("review");
  expect((await pr.hedge("review", "--wait")).code).toBe(0);
  if (answered) await answer(pr, "1");
  return { started, reviewed: await pr.git("rev-parse", "HEAD") };
}

async function fixThenRead(pr: Checkout, reviewer: ReturnType<typeof fakeModel>, base: string, read: number, findings: string, ...more: string[]) {
  await pr.commit("feature.ts", `greet ${read}\n`);
  reviewer.answer(findings);
  const result = await pr.hedge("review", "--scope", "final", "--base", base, ...more);
  if (findings !== clean) await answer(pr, `final-${read}`);
  return { result, reviewed: await pr.git("rev-parse", "HEAD") };
}

test("level prerequisites show the recorded proofs, risk callout and sweep before a read", async () => {
  const pr = await checkout();
  pr.pullRequestState({ body: "Greets new members." });

  const missing = await pr.hedge("level", "--prerequisites");
  expect(missing.code).toBe(1);
  expect(missing.output).toContain("- Owed proofs: run hedge proof require");
  expect(missing.output).toContain("- Merge-risk callout: the PR body has no merge-risk callout");
  expect(missing.output).toContain("- Mutation sweep: grade the PR to check");

  await pr.hedge("require", "--kinds", "live-run,prod-shape");
  pr.pullRequestState({ body: graded("critical") });
  const critical = await pr.hedge("level", "--prerequisites");
  expect(critical.code).toBe(0);
  expect(critical.output).toContain("- Owed proofs: live-run, prod-shape");
  expect(critical.output).toContain("- Merge-risk callout: grade and Tier recorded");
  expect(critical.output).toContain("- Mutation sweep: required before the first final read for production hunks outside live-run coverage (critical)");

  pr.pullRequestState({ body: graded("non-critical").replace("**Merge risk: low**", "**Merge risk: low** · one-way door: the stored format changes") });
  expect((await pr.hedge("level", "--prerequisites")).output).toContain("- Mutation sweep: required before the first final read for production hunks outside live-run coverage (a one-way door)");

  const ordinaryPr = await checkout();
  ordinaryPr.pullRequestState({ body: graded("non-critical") });
  await ordinaryPr.hedge("require", "--none", "--reason", "prose only");
  const ordinary = await ordinaryPr.hedge("level", "--prerequisites");
  expect(ordinary.output).toContain("- Owed proofs: declared none");
  expect(ordinary.output).toContain("- Mutation sweep: not required");
  expect(ordinary.output).not.toContain("pinned");
  expect(existsSync(join(pr.pullRequest, "reviews"))).toBe(false);
  expect(existsSync(join(ordinaryPr.pullRequest, "reviews"))).toBe(false);
});

test("hedge proof level derives the level from the merge-risk grade and the Tier line, and names what an ungraded PR lacks", async () => {
  const pr = await checkout();
  const levelOf = async (body: string) => {
    pr.pullRequestState({ body });
    return pr.hedge("level");
  };
  expect((await levelOf(graded("non-critical", "low"))).output).toBe("Review level: low (derived: merge-risk grade low, Tier non-critical)");
  expect((await levelOf(graded("non-critical", "none"))).output).toBe("Review level: low (derived: merge-risk grade none, Tier non-critical)");
  expect((await levelOf(graded("non-critical", "medium"))).output).toBe("Review level: medium (derived: merge-risk grade medium, Tier non-critical)");
  expect((await levelOf(graded("critical (b)", "low"))).output).toBe("Review level: high with a danger read (derived: merge-risk grade low, Tier critical)");
  expect((await levelOf(graded("non-critical", "high"))).output).toBe("Review level: high (derived: merge-risk grade high, Tier non-critical)");
  const ungraded = await levelOf("Greets new members. Merge risk: low.");
  expect(ungraded).toEqual({ code: 1, output: "Review level: ungraded: the PR body has no merge-risk callout" });
  expect((await levelOf(graded("non-critical", "low/medium"))).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf(graded("someday", "low"))).output).toBe("Review level: ungraded: the merge-risk callout has no Tier line");
  expect((await levelOf("Greets new members.\n\n<!-- merge-risk -->\n> **Merge risk: low / medium**\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade and no Tier line");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low or high**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low** or **high**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low** · **Merge risk: high**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: medium** · two-way door, merge risk is limited to retries\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: medium (derived: merge-risk grade medium, Tier non-critical)");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: medium** · Why the merge risk: retries only\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: medium (derived: merge-risk grade medium, Tier non-critical)");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n**Tier:**\n\n```\nan example\n```\n\nnon-critical follow-up work\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk:** low, maybe High · two-way door\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n> 🟡 **Merge risk: medium** · two-way door, low rollback cost\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n> 🟡 **Merge risk: medium** · two-way door, small rollback cost\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: medium (derived: merge-risk grade medium, Tier non-critical)");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low** · high\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low** (high)\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n<!-- an example:\n```\n-->\n**Tier:** critical\n\n```\n**Tier:** non-critical\n```\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n> 🟡 **Merge risk: medium** · two-way door\n> - **Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: medium (derived: merge-risk grade medium, Tier non-critical)");
  expect((await levelOf("<!-- merge-risk -->\n**Alignment:** an earlier estimate said Merge risk: low.\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: medium**\n\n```\n**Merge risk: low**\n```\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: medium**\n\n~~~\n```\n**Merge risk: low**\n~~~\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n~~~\n```\n**Merge risk: low**\n~~~\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk:**_low\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n**Merge risk: high**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: low (derived: merge-risk grade low, Tier non-critical)");
  expect((await levelOf("<!-- merge-risk -->\n<!-- Merge risk: low -->\n**Merge risk: high**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n```md\n**Merge risk: low**\n```\n**Merge risk: high**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n> [!WARNING]\n> **Merge risk: high**\n> **Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n> [!WARNING]\n**Merge risk: low**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n    **Merge risk: low**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n\t**Merge risk: low**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n>     **Merge risk: low**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n   **Merge risk: low**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: low (derived: merge-risk grade low, Tier non-critical)");
  expect((await levelOf("<!-- merge-risk -->\n   **Merge risk:** low\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low · high**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n> 🔵 **Merge risk: low, two-way door.** Test files only.\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: low (derived: merge-risk grade low, Tier non-critical)");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low.** Or **high**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low** · Why the merge risk: high-volume retries\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: low (derived: merge-risk grade low, Tier non-critical)");
  expect((await levelOf("<!-- merge-risk -->\n> 🟢 **Merge risk: low** at merge; 🟡 medium once a profile sets it · two-way door\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk:__ low**\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n__Merge risk: low__\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\nMerge risk:** low\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n```md\n**Tier:** non-critical\n```\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n````\n```\n**Tier:** non-critical\n````\n\n**Tier:** critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**. Test files only.\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: low (derived: merge-risk grade low, Tier non-critical)");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**, test files only\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: low (derived: merge-risk grade low, Tier non-critical)");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**. Later high.\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\nAn example:\n\n    **Tier:** non-critical\n\n**Tier:** critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has more than one Tier line; keep only the real one");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\nAn example:\n\n    **Tier:**\n    non-critical\n\n**Tier:** critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has more than one Tier line; keep only the real one");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n\u00a0**Tier:** non-critical\n\n**Tier:** critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has more than one Tier line; keep only the real one");
  expect((await levelOf("<!-- merge-risk -->\n> 🟢 **Merge risk: low**\n>\n> ```\n> **Tier:** non-critical\n> ```\n>\n> **Tier:** critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n- an example:\n  ```\n  **Tier:** non-critical\n  ```\n\n**Tier:** critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n1. ~~~\n   **Tier:** non-critical\n   ~~~\n\n**Tier:** critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n```not `a` fence\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n<!--\n```\n-->\n\n**Tier:** critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n```html\n<!-- an example\n```\n\n**Tier:** critical\n\n<!-- a note -->\n\n```\n**Tier:** non-critical\n```\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n**Merge risk: low**\n\n<!-- a note\n--> **Tier:** critical\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout holds a code fence or an HTML comment; take them out");
  expect((await levelOf("<!-- merge-risk -->\n> [!MADEUP]\n> **Merge risk: low**\n> **Tier:** non-critical\n<!-- /merge-risk -->\n")).output).toBe("Review level: ungraded: the merge-risk callout has no grade");
});

test("a set level counts for the PR whatever case names its repository, and only an answer that is a level sets one", () => {
  const body = graded("non-critical", "medium");
  const set = (question: string, answer: string) => ({ id: "d-1", at: "2026-10-25T12:00:00Z", class: "review", mark: "🤖", question, answer, rejected: "Keep medium", reason: "seam check", scope: { prs: ["Example/Product#42"] }, where: { thread: "t", machine: "m" } }) as unknown as DecisionState;
  const ref = { repository: "example/product", pr: 42 };
  expect(reviewLevel(body, [set("Which review level does Example/Product#42 get?", "high")], ref)).toMatchObject({ level: "high" });
  expect(reviewLevel(body, [set("Which review level does example/product#42 get?", "not low")], ref)).toMatchObject({ level: "medium" });
  expect(reviewLevel(body, [set("Which review level does Example/Product#42 get?", '2026-10-25 "high"')], ref)).toMatchObject({ level: "high" });
  expect(reviewLevel(body, [set("Which review level does Example/Product#42 get?", '2026-10-25 "high, then low"')], ref)).toMatchObject({ level: "medium" });
  for (const malformed of ['"low', 'low"', '2026-10-25 low"', '2026-10-25 "low']) expect(reviewLevel(body, [set("Which review level does Example/Product#42 get?", malformed)], ref)).toMatchObject({ level: "medium" });
});


test("a level set in mode auto before the first read records a 🤖 decision that wins over the derived level, and every read runs at it", async () => {
  const { pr } = await pullRequestAt(graded("non-critical", "medium"));
  fakeModel(pr, "REVIEWER", clean);
  await expect(pr.hedge("level", "low", "high", "--reason", "typo")).rejects.toThrow("Pass set and one level");
  expect((await pr.hedge("level", "set", "low", "--reason", "seam check")).code).toBe(0);
  expect((await pr.hedge("level")).output).toBe("Review level: low (set by 🤖 on 2026-10-25: seam check)");
  expect(ledgerDecisions(pr).at(-1)).toMatchObject({ class: "review", mark: "🤖", answer: "low", reason: "seam check", scope: { prs: ["example/product#42"] } });
  const started = await pr.hedge("review");
  expect(jsonLine(started.output).lenses).toEqual([{ name: "combined", family: "gpt" }]);
  expect(JSON.parse((await pr.hedge("gate", "--json")).output).reviewLevel).toBe("low");
  await expect(pr.hedge("level", "set", "high", "--reason", "touches the budget")).rejects.toThrow("The review level of example/product#42 is pinned at low by its first read");

  pr.pullRequestState({ body: "Greets new members." });
  expect((await pr.hedge("level")).output).toBe("Review level: ungraded: the PR body has no merge-risk callout");
  await expect(pr.hedge("review")).rejects.toThrow("Review level: ungraded: the PR body has no merge-risk callout");
  pr.pullRequestState({ body: "<!-- merge-risk -->\n**Tier:** non-critical\n<!-- /merge-risk -->\n" });
  await expect(pr.hedge("level", "set", "high", "--reason", "too low")).rejects.toThrow("Reviews run once the PR is graded");
});

test("the first read pins the level: a regrade, a level set, a raced or respelled level decision, a voided one and a ledger outage after it change nothing", async () => {
  const { pr } = await pullRequestAt(graded("non-critical", "medium"));
  fakeModel(pr, "REVIEWER", clean);
  expect((await pr.hedge("level", "set", "low", "--reason", "seam check")).code).toBe(0);
  const set = ledgerDecisions(pr).at(-1)!.id;
  await panel(pr, false);
  const pinned = "Review level: low (set by 🤖 on 2026-10-25: seam check, pinned at the PR's first read)";
  expect((await pr.hedge("level")).output).toBe(pinned);

  pr.pullRequestState({ body: graded("non-critical", "high") });
  expect((await pr.hedge("level")).output).toBe(pinned);
  await expect(pr.hedge("level", "set", "high", "--reason", "touches the budget")).rejects.toThrow("The review level of example/product#42 is pinned at low by its first read. A level set, a regrade or a voided level decision changes nothing on this PR");
  await pr.decide("record", "--mark", "🤖", "--class", "review", "--pr", "Example/Product#42", "--question", "Which review level does Example/Product#42 get?", "--answer", "high", "--rejected", "Keep low", "--reason", "raced the first read");
  await pr.decide("void", set, "--reason", "the seam check is over");
  expect((await pr.hedge("level")).output).toBe(pinned);
  expect(JSON.parse((await pr.hedge("gate", "--json")).output).reviewLevel).toBe("low");

  hubAt(pr, false);
  expect((await pr.hedge("level")).output).toBe(pinned);
  pr.pullRequestState({ unreadable: "API rate limit exceeded" });
  expect((await pr.hedge("review", "--wait")).code).toBe(0);
});

test("the pin and the level set hold for the PR whatever case names its repository", async () => {
  const { pr } = await pullRequestAt(graded("non-critical", "medium"));
  fakeModel(pr, "REVIEWER", clean);
  await panel(pr, false);
  pr.pullRequestState({ body: graded("non-critical", "high") });
  const respelled = ["--repo", "Example/Product", "--pr", "42"];
  expect((await pr.hedge("level", ...respelled)).output).toBe("Review level: medium (derived: merge-risk grade medium, Tier non-critical, pinned at the PR's first read)");
  await expect(pr.hedge("level", "set", "high", "--reason", "respelled", ...respelled)).rejects.toThrow("The review level of Example/Product#42 is pinned at medium by its first read");
});

test("a round from an earlier engine carries no pin, so a level set before the first read after the update still counts", async () => {
  const { pr } = await pullRequestAt(graded("non-critical", "medium"));
  const round = join(pr.pullRequest, "reviews/1");
  mkdirSync(round, { recursive: true });
  writeFileSync(join(round, "round.json"), JSON.stringify({ repository: "example/product", pr: 42, commit: await pr.git("rev-parse", "HEAD"), round: 1, scope: "full", capturedBy: "hedge", startedAt: "2026-10-24T12:00:00.000Z" }));
  writeFileSync(join(round, "findings.md"), "No findings.\n");
  expect((await pr.hedge("level", "set", "high", "--reason", "set after the update")).output).toContain("Review level: high (set by 🤖 on 2026-10-25: set after the update)");
});

test("a spelling of the repository that cannot be listed fails the level, and never reads as a PR without a pin", async () => {
  const { pr } = await pullRequestAt(graded("non-critical", "medium"));
  fakeModel(pr, "REVIEWER", clean);
  await panel(pr, false);
  const hidden = join(pr.home, ".local/state/hedge/proof/Example");
  mkdirSync(hidden, { recursive: true });
  chmodSync(hidden, 0);
  try { await expect(pr.hedge("level")).rejects.toThrow("EACCES"); }
  finally { chmodSync(hidden, 0o700); }
});

function firstReadElsewhere(pr: Checkout, level: string, user = false) {
  const round = join(pr.pullRequest, "reviews/final-1");
  mkdirSync(round, { recursive: true });
  writeFileSync(join(round, "round.json"), JSON.stringify({ startedAt: "2026-10-25T11:00:00.000Z", pin: { level, source: "derived: merge-risk grade high, Tier non-critical", ...user ? { user: true } : {} } }));
}

test("a first read that another command reserves while a review resolves its level wins, and the review fails", async () => {
  const other = await pullRequestAt(graded("non-critical", "medium"));
  const otherHub = hubAt(other.pr);
  inMode(other.pr, "auto");
  otherHub.state.afterRead = () => { firstReadElsewhere(other.pr, "high"); };
  await expect(other.pr.hedge("review")).rejects.toThrow("The review level of example/product#42 is high now: another command set or pinned it while this one resolved medium");
  expect(existsSync(join(other.pr.pullRequest, "reviews/1"))).toBe(false);
});

test("a user's level set to the derived level while a review resolves it fails the review, so the pin never drops who set it", async () => {
  const { pr } = await pullRequestAt(graded("non-critical", "medium"));
  const hub = hubAt(pr);
  inMode(pr, "auto");
  hub.state.afterRead = () => { hub.state.afterRead = undefined; firstReadElsewhere(pr, "medium", true); };
  await expect(pr.hedge("review")).rejects.toThrow("The review level of example/product#42 is medium, set by the user, now: another command set or pinned it while this one resolved medium");
  expect(jsonLine((await pr.hedge("review")).output)).toMatchObject({ round: 1 });
});

test("a level set voids a pass at the local head and a pass at a different pushed head", async () => {
  const { pr } = await pullRequestAt(graded("non-critical", "medium"));
  const head = await pr.git("rev-parse", "HEAD");
  const pushed = "b".repeat(40);
  pr.githubHead(pushed);
  const ledger = join(pr.home, ".local/state/hedge/decisions.jsonl");
  mkdirSync(dirname(ledger), { recursive: true });
  const pass = (commit: string) => JSON.stringify({ type: "gate", repository: "example/product", pr: 42, commit, passed: true, machine: "box", at: "2026-10-24T12:00:00Z" });
  appendFileSync(ledger, `${pass(head)}\n${pass(pushed)}\n`);
  const passes = async () => Promise.all([head, pushed].map(async (commit) => (await localLedger(pr.home).read()).filter((event) => event.type === "gate" && event.commit === commit).toSorted((a, b) => (a as GateResult).at.localeCompare((b as GateResult).at)).map((event) => (event as GateResult).passed).at(-1)));
  expect(await passes()).toEqual([true, true]);
  expect((await pr.hedge("level", "set", "low", "--reason", "seam check")).code).toBe(0);
  expect(await passes()).toEqual([false, false]);
});

test("a level set voids a pass at a head pushed while it records the level", async () => {
  const { pr } = await pullRequestAt(graded("non-critical", "medium"));
  const hub = hubAt(pr);
  inMode(pr, "auto");
  const moved = "c".repeat(40);
  const events = () => hub.lines().map((line) => JSON.parse(line));
  hub.state.afterAppend = () => {
    if (!events().some((event) => event.type === "decide")) return;
    hub.state.afterAppend = undefined;
    pr.githubHead(moved);
    hub.append({ type: "gate", repository: "example/product", pr: 42, commit: moved, passed: true, machine: "box", at: "2026-10-25T11:59:00.000Z" });
  };
  expect((await pr.hedge("level", "set", "low", "--reason", "seam check")).code).toBe(0);
  expect(events().filter((event) => event.type === "gate" && event.commit === moved).at(-1)).toMatchObject({ passed: false });
});

test("at review level low the first read is one combined lens, the cap is 2 reads, and only the user's --override runs a read past it", async () => {
  const { pr, reviewer } = await pullRequestAt(graded("non-critical", "low"));
  const { started, reviewed } = await panel(pr);
  expect(started.output.split("\n")[0]).toBe("Review level: low (derived: merge-risk grade low, Tier non-critical)");
  expect(jsonLine(started.output).lenses).toEqual([{ name: "combined", family: "gpt" }]);
  const second = await fixThenRead(pr, reviewer, reviewed, 1, major("greet 1"));
  expect(second.result.code).toBe(0);

  await pr.commit("feature.ts", "greet 2\n");
  const third = ["review", "--scope", "final", "--base", second.reviewed];
  await expect(pr.hedge(...third)).rejects.toThrow("The review budget of 2 reads at review level low is spent");
  await expect(pr.hedge(...third)).rejects.toThrow(knownIssuesStep);
  pr.choose("Run one more round");
  expect((await pr.hedge(...third, "--override", override)).code).toBe(0);
  writeFileSync(join(pr.repository, "responses.md"), "1. known: listed under Known issues\n");
  expect((await pr.hedge("respond", "--round", "final-2", "responses.md")).code).toBe(0);
});

test("at review level medium the panel runs three lenses, a clean read counts, and the cap is 3 reads", async () => {
  const { pr, reviewer } = await pullRequestAt(graded("non-critical", "medium"));
  const { started, reviewed } = await panel(pr);
  expect(jsonLine(started.output).lenses.map(({ name }: { name: string }) => name)).toEqual(["correctness", "risk", "fresh-eyes"]);
  let base = (await fixThenRead(pr, reviewer, reviewed, 1, clean)).reviewed;
  base = (await fixThenRead(pr, reviewer, base, 2, major("greet 2"))).reviewed;
  await pr.commit("feature.ts", "greet four\n");
  await expect(pr.hedge("review", "--scope", "final", "--base", base)).rejects.toThrow("The review budget of 3 reads at review level medium is spent");
});

test("at review level high the panel adds the security lens, and the PR is done at its first clean read", async () => {
  const { pr, reviewer } = await pullRequestAt(graded("non-critical", "high"));
  const { started, reviewed } = await panel(pr);
  expect(jsonLine(started.output).lenses.map(({ name }: { name: string }) => name)).toEqual(["fresh-eyes", "correctness", "risk", "security"]);
  const base = (await fixThenRead(pr, reviewer, reviewed, 1, major("greet 1"))).reviewed;
  const last = await fixThenRead(pr, reviewer, base, 2, clean);
  expect(last.result.code).toBe(0);
  expect((await pr.hedge("gate")).code).toBe(0);
  await expect(pr.hedge("review", "--scope", "fixes", "--base", last.reviewed)).rejects.toThrow("found no bug in production code that the PR introduced, so the review loop stops");
  writeFileSync(join(pr.repository, "responses.md"), "1. known: listed under Known issues\n");
  expect((await pr.hedge("respond", "--round", "final-1", "responses.md")).code).toBe(0);
});

function germanGit(pr: Checkout) {
  const real = Bun.which("git")!;
  writeFileSync(join(pr.env.PATH!.split(":")[0]!, "git"), `#!/bin/sh\ncase " $* " in *" --remerge-diff "*) [ "$LC_ALL" = C ] || { out=$("${real}" "$@") || exit $?; printf '%s\\n' "$out" | sed 's/^remerge CONFLICT /remerge KONFLIKT /'; exit 0; } ;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
}

test.each([["", "plain"], [" with Git's colour forced on", "coloured"], [" under a Git that speaks German", "german"]])("a merge of the base that resolves a conflict gets a read that leaves the cap's last read free, and a merge without a conflict spends one%s", async (_, git) => {
  const { pr, reviewer } = await pullRequestAt(graded("non-critical", "low"));
  if (git === "coloured") await pr.git("config", "color.ui", "always");
  if (git === "german") germanGit(pr);
  const { reviewed } = await panel(pr);
  await pr.advanceBase("feature.ts", "hello\n");
  await pr.git("merge", "-q", "-m", "Merge main", "refs/remotes/origin/main").catch(() => undefined);
  writeFileSync(join(pr.repository, "feature.ts"), "greet and hello\n");
  await pr.git("add", "feature.ts");
  await pr.git("commit", "-q", "--no-edit");
  reviewer.answer(clean);
  expect((await pr.hedge("review", "--scope", "final", "--base", reviewed)).code).toBe(0);
  const merged = await pr.git("rev-parse", "HEAD");

  const fixed = await fixThenRead(pr, reviewer, merged, 2, clean);
  expect(fixed.result.code).toBe(0);
  await pr.commit("feature.ts", "greet 3\n");
  await expect(pr.hedge("review", "--scope", "final", "--base", fixed.reviewed)).rejects.toThrow("The review budget of 2 reads at review level low is spent");
});

test("at the cap a conflict merge followed by a clean merge of the base still gets its own read", async () => {
  const { pr, reviewer } = await pullRequestAt(graded("non-critical", "low"));
  const { reviewed } = await panel(pr);
  const fixed = await fixThenRead(pr, reviewer, reviewed, 1, clean);
  await pr.advanceBase("feature.ts", "hello\n");
  await pr.git("merge", "-q", "-m", "Merge main", "refs/remotes/origin/main").catch(() => undefined);
  writeFileSync(join(pr.repository, "feature.ts"), "greet and hello\n");
  await pr.git("add", "feature.ts");
  await pr.git("commit", "-q", "--no-edit");
  await pr.advanceBase("other.ts", "more\n");
  await pr.git("merge", "-q", "-m", "Merge main again", "refs/remotes/origin/main");
  reviewer.answer(clean);
  expect((await pr.hedge("review", "--scope", "final", "--base", fixed.reviewed)).code).toBe(0);
});

test("a merge of the base without a conflict, with an edit made before its commit, spends a read", async () => {
  const { pr, reviewer } = await pullRequestAt(graded("non-critical", "low"));
  const { reviewed } = await panel(pr);
  await pr.advanceBase("other.ts", "hello\n");
  await pr.git("merge", "-q", "--no-commit", "refs/remotes/origin/main");
  writeFileSync(join(pr.repository, "feature.ts"), "greet quietly\n");
  await pr.git("add", "feature.ts");
  await pr.git("commit", "-q", "--no-edit");
  reviewer.answer(clean);
  expect((await pr.hedge("review", "--scope", "final", "--base", reviewed)).code).toBe(0);
  const merged = await pr.git("rev-parse", "HEAD");
  await pr.commit("feature.ts", "greet 2\n");
  await expect(pr.hedge("review", "--scope", "final", "--base", merged)).rejects.toThrow("The review budget of 2 reads at review level low is spent");
});

test("the public receipt shows the review level and keeps the read count and elapsed time in the CLI", async () => {
  const { pr } = await pullRequestAt(graded("non-critical", "low"));
  fakeModel(pr, "REVIEWER", clean);
  pr.env.HEDGE_PROOF_REVIEWER_MODEL = "gpt-6.1-sol";
  await panel(pr, false);
  pr.timeline("2026-10-25T11:30:00Z");
  const gate = await pr.hedge("gate");
  expect(gate.output).toContain("Review level low · reads 1 · 30 min");
  pr.timeline("2026-10-25T11:30:00Z", ["2026-10-25T11:45:00Z"]);
  const receipt = await pr.hedge("receipt");
  expect(receipt.output).toContain("Review level low · reads 1 · 30 min");
  expect(pr.githubBody()).toContain("Review level low");
  expect(pr.githubBody()).not.toMatch(/reads \d|\d+ min/);
});

test("a pin held only by a final read the CLI dropped still holds the level", async () => {
  const { pr, reviewer } = await pullRequestAt(graded("non-critical", "medium"));
  const { reviewed } = await panel(pr);
  const panelRound = join(pr.pullRequest, "reviews/1/round.json");
  const { pin: _, ...earlierEngine } = JSON.parse(readFileSync(panelRound, "utf8"));
  writeFileSync(panelRound, JSON.stringify(earlierEngine));
  await pr.commit("feature.ts", "greet 1\n");
  const working = pr.env.HEDGE_PROOF_REVIEWER;
  pr.env.HEDGE_PROOF_REVIEWER = "cat >/dev/null; echo 'the reviewer failed' >&2; exit 1";
  await expect(pr.hedge("review", "--scope", "final", "--base", reviewed)).rejects.toThrow("gave no findings");
  pr.env.HEDGE_PROOF_REVIEWER = working;
  pr.pullRequestState({ body: graded("non-critical", "high") });
  await pr.commit("feature.ts", "greet 2\n");
  pr.choose("Run one more round");

  const started = await pr.hedge("review-start", "--scope", "final", "--base", reviewed, "--override", override);
  expect(started.code).toBe(0);
  strand(pr, JSON.parse(started.output).id);
  await pr.commit("feature.ts", "greet 3\n");
  reviewer.answer(clean);

  const read = await pr.hedge("review", "--scope", "final", "--base", reviewed);

  expect(read.output).toContain("Review level: medium (derived: merge-risk grade medium, Tier non-critical, pinned at the PR's first read)");
  expect((await pr.hedge("show")).output).toMatch(/final read 1 on [0-9a-f]{7} dropped at [0-9a-f]{7}/);
});

test("a callout with a long run of blank lines derives its level in one pass", () => {
  expect(derivedLevel(`<!-- merge-risk -->\n**Merge risk: low**\n\n**Tier:** non-critical${"\n".repeat(128_000)}<!-- /merge-risk -->\n`)).toMatchObject({ level: "low" });
});

test("a callout with a long line of asterisks derives its level in one pass", () => {
  expect(derivedLevel(`<!-- merge-risk -->\n**Merge risk: low**\n\n**Tier:** non-critical\n\n${"*".repeat(256_000)}\n<!-- /merge-risk -->\n`)).toMatchObject({ level: "low" });
});

test("the level help quotes the question whose answer counts", async () => {
  const help = (await (await checkout()).hedge("level", "--help")).output;
  expect(help).toContain(`changes the derived level: ask "${levelQuestion({ repository: "<owner/repo>", pr: 1 }).replace("#1", "#<n>")}"`);
});

import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeCardGate, mergeGate } from "../../guards/hooks/merge-gate.ts";
import { hearUser, type Hearing } from "./decision-cli.ts";
import { mergeCardQuestion } from "./decision-ledger.ts";
import { quotaFallbackNote } from "./proof-merge-card.ts";
import { checkout, cleanFixtures, graded, noDecisions, reviewHead, settings, inRepoMode, type Checkout } from "./proof-testing.ts";

afterEach(cleanFixtures);

const knownIssues = `\n## Known issues\n\n- major: feature.txt:1 The greeting repeats on reload.\n- major: feature.txt:2 The farewell is missing.\n${noDecisions}`;
const reason = "No production read access";
const cardQuestion = (head: string, held: string[] = []) => mergeCardQuestion({ repository: "example/product", pr: 42 }, head, held);

async function agentAcceptedGap(body = graded("non-critical", "medium")) {
  const pr = await checkout();
  inRepoMode(pr.home, "auto");
  pr.pullRequestState({ body: `Adds the greeting.\n\n${body}${knownIssues}` });
  pr.timeline("2026-10-25T09:00:00Z", ["2026-10-25T10:00:00Z", "2026-10-25T11:00:00Z"]);
  await pr.commit("feature.txt", "new\n");
  await reviewHead(pr);
  await pr.hedge("require", "--kinds", "prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", reason);
  const decided = await pr.decide("record", "--mark", "🤖", "--class", "proof-gap", "--kind", "prod-shape", "--pr", "example/product#42", "--question", `Accept the prod-shape gap? example/product#42: ${reason}`, "--answer", "Accept the gap", "--rejected", "Keep the gap open", "--reason", "The change reads no stored rows");
  const id = /\[(d-[0-9a-f]+)\]/.exec(decided.output)?.[1];
  expect(id).toBeDefined();
  return { pr, id, head: await pr.git("rev-parse", "HEAD") };
}

test("a passing gate prints the merge card line: grade and door, reads, each gap and who accepted it, each known issue, and the minutes to ready and to the card", async () => {
  const { pr, id } = await agentAcceptedGap();
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(gate.output.split("\n")).toContain(`merge card: example/product#42: medium, two-way door · Review level medium · reads 1 · 180 min · gaps: prod-shape (🤖 agent ${id}): ${reason} · held: ${id} for prod-shape · 2 known issues: major: feature.txt:1 The greeting repeats on reload.; major: feature.txt:2 The farewell is missing. · 120 min opened to ready, 60 min ready to card`);
  expect(gate.output.split("\n").at(-1)).toStartWith("gate: pass");
});

test("the merge card line names each held decision once, with every kind it accepts", async () => {
  const { pr, id } = await agentAcceptedGap();
  await pr.hedge("require", "--kinds", "prod-shape,live-run,cross-version");
  await pr.hedge("gap", "--kind", "live-run", "--reason", "No sandbox");
  await pr.hedge("gap", "--kind", "cross-version", "--reason", "No old client");
  const decided = await pr.decide("record", "--mark", "🤖", "--class", "proof-gap", "--kind", "live-run", "--kind", "cross-version", "--pr", "example/product#42", "--question", "Accept the live-run and cross-version gaps? example/product#42: No sandbox", "--answer", "Accept the gaps", "--rejected", "Keep the gaps open", "--reason", "The hook runs in its own tests");
  const other = /\[(d-[0-9a-f]+)\]/.exec(decided.output)?.[1];
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(/ · held: ([^·]+) · /.exec(gate.output)?.[1]).toBe(`${other} for live-run/cross-version, ${id} for prod-shape`);
  const json = await pr.hedge("gate", "--json");
  expect((JSON.parse(json.output.trim().split("\n").at(-1) ?? "{}") as { mergeCard?: string }).mergeCard).toContain(` · held: ${other} for live-run/cross-version, ${id} for prod-shape · `);
});

test("the merge card takes the door from the grade line, and a draft has no ready time yet", async () => {
  const { pr } = await agentAcceptedGap(`<!-- merge-risk -->\n> 🔴 **Merge risk: high** · one-way door: the stored senders change shape\n> - **Tier:** non-critical\n<!-- /merge-risk -->\n`);
  pr.pullRequestState({ draft: true });
  expect((await pr.hedge("gate")).output).toMatch(/^merge card: example\/product#42: high, one-way door · .* · still a draft$/m);
  pr.pullRequestState({ body: `<!-- merge-risk -->\n> 🟡 **Merge risk: medium** · two-way door\n> - No one-way door: the stored senders keep their shape\n> - **Tier:** non-critical\n<!-- /merge-risk -->\n${knownIssues}` });
  expect((await pr.hedge("gate")).output).toMatch(/^merge card: example\/product#42: medium, two-way door · /m);
});

test("the merge card reads the grade below an alert marker, as on main", async () => {
  const { pr } = await agentAcceptedGap(`<!-- merge-risk -->\n> 🔴 **Merge risk: high** · one-way door: the stored senders change shape\n> - **Tier:** non-critical\n<!-- /merge-risk -->\n`);
  pr.pullRequestState({ body: `<!-- merge-risk -->\n> [!CAUTION]\n> 🔴 **Merge risk: high** · one-way door: the stored senders change shape\n> - **Tier:** non-critical\n<!-- /merge-risk -->\n${knownIssues}` });
  expect((await pr.hedge("gate")).output).toMatch(/^merge card: example\/product#42: high, one-way door · /m);
});

test("the merge card takes the door from the Rollback cost verdict of a merge-risk block", async () => {
  const block = (grade: string, rollback: string, gap: string) => `<!-- merge-risk -->\n**Merge risk: ${grade}**\n\n**Impact:** small ✅\n\n**Rollback cost:** ${rollback}\n- ${gap}\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n`;
  const { pr } = await agentAcceptedGap(block("high", "high ⚠️", "The stored senders change shape"));
  expect((await pr.hedge("gate")).output).toMatch(/^merge card: example\/product#42: high, one-way door · /m);
  pr.pullRequestState({ body: `${block("medium", "low ✅", "No one-way door: the stored senders keep their shape")}${knownIssues}` });
  expect((await pr.hedge("gate")).output).toMatch(/^merge card: example\/product#42: medium, two-way door · /m);
});

test("the merge card reads a one-way door from the Rollback cost line or a one-way door bullet, in any bold or emoji order, and from nothing else", async () => {
  const block = (lines: string) => `<!-- merge-risk -->\n**Merge risk: medium**\n\n${lines}\n\n**Tier:** non-critical\n<!-- /merge-risk -->\n${knownIssues}`;
  const { pr } = await agentAcceptedGap(block("**Rollback cost:** low ✅"));
  const doors: [string, string][] = [
    ["**Rollback cost:** ⚠️ high", "one-way"],
    ["**Rollback cost**: high ⚠️", "one-way"],
    ["**Rollback cost:** **high**", "one-way"],
    ["**Rollback cost:** **⚠️ high**", "one-way"],
    ["- **Rollback cost:** high ⚠️", "one-way"],
    ["**Rollback cost:** 🔴 `high`", "one-way"],
    ["**Rollback cost:** low ✅\n- two-way until the SDK release: the field becomes public", "two-way"],
    ["**Rollback cost:** medium 👀\n- one-way door: the welcome email is sent", "one-way"],
    ["**Rollback cost:** medium 👀\n- At the SDK release, rollback cost: high", "two-way"],
    ["**Rollback cost:** low ✅\n\n## Rollout\n\n- **Decided:** we judged Rollback cost: high for the old plan", "two-way"],
  ];
  for (const [lines, door] of doors) {
    pr.pullRequestState({ body: block(lines) });
    expect([lines, /^merge card: example\/product#42: medium, (\S+) door · /m.exec((await pr.hedge("gate")).output)?.[1]]).toEqual([lines, door]);
  }
}, 15_000);

test("a failing gate prints no merge card line, and its receipt writes no merge card", async () => {
  const { pr } = await agentAcceptedGap();
  delete pr.env.HEDGE_HANDLERS;
  await pr.hedge("require", "--kinds", "prod-shape,live-run");
  const gate = await pr.hedge("gate");
  expect(gate.code).not.toBe(0);
  expect(gate.output).not.toContain("merge card:");
  const receipt = await pr.hedge("receipt");
  expect(receipt.code).toBe(0);
  expect(receipt.output).not.toContain("merge card:");
  expect(pr.githubBody()).not.toContain("**Merge card:**");
});

test("the public merge card omits counts, decision IDs and timings while the CLI prints the full line", async () => {
  const { pr, id } = await agentAcceptedGap();
  delete pr.env.HEDGE_HANDLERS;
  expect((await pr.hedge("gate")).code).toBe(0);
  const receipt = await pr.hedge("receipt");
  expect(receipt.code).toBe(0);
  expect(pr.githubBody()).toContain("**Merge card:** medium, two-way door · Review level medium · gaps: prod-shape · known issues listed\n");
  expect(receipt.output).toContain(`reads 1 · 180 min · gaps: prod-shape (🤖 agent ${id})`);
  expect(receipt.output).toContain("· 120 min opened to ready, 60 min ready to card");
  expect(receipt.output).not.toContain("held:");
  expect(pr.githubBody()).not.toContain("held:");
  pr.clock.now = new Date("2026-10-25T13:00:00Z");
  expect((await pr.hedge("receipt")).output.split("\n").at(-1)).toBe("receipt current");
});

test("a gate pass with a gap the agent accepted holds the merge, own tooling included, until the user's merge word for that head", async () => {
  const { pr, head, id } = await agentAcceptedGap();
  expect((await pr.hedge("gate")).code).toBe(0);
  const other = join(tmpdir(), `merge-card-hold-${process.pid}-${Date.now()}`);
  mkdirSync(join(other, ".local/state/hedge"), { recursive: true });
  const github = { pull: async () => ({ head, base: "main", defaultBranch: "main", open: true }), pullFor: async () => undefined };
  const mergeOn = (exempt: string) => {
    writeFileSync(join(other, ".local/state/hedge/settings.json"), JSON.stringify({ "guards.merge-gate-exempt": exempt }));
    writeFileSync(join(other, ".local/state/hedge/decisions.jsonl"), readFileSync(join(pr.home, ".local/state/hedge/decisions.jsonl"), "utf8"));
    return mergeGate({ tool_name: "Bash", tool_input: { command: "gh pr comment 42 --repo example/product --body '/trunk merge'" }, cwd: "/" }, { home: other, env: { HEDGE_SETTINGS: "{}" }, github });
  };
  const mergeWord = async (at: string, choice = "Merge", question = cardQuestion(at, [`${id} for prod-shape`])) => {
    pr.choose(choice, question);
    return pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${at}: merge card`);
  };
  try {
    for (const exempt of ["", "example/*"]) {
      const refusal = (await mergeOn(exempt))?.hookSpecificOutput.permissionDecisionReason;
      expect(refusal).toMatch(new RegExp(`an agent accepted proof gaps of example/product#42 at ${head.slice(0, 12)} \\(🤖 d-[0-9a-f]+ for prod-shape\\) itself`));
      expect(refusal).toContain("hedge decision record --mark 👤 --class merge --pr <owner/repo#n>");
    }
    const bare = join(tmpdir(), `merge-card-bare-${process.pid}-${Date.now()}`);
    mkdirSync(join(bare, ".local/state/hedge"), { recursive: true });
    writeFileSync(join(bare, ".local/state/hedge/decisions.jsonl"), readFileSync(join(pr.home, ".local/state/hedge/decisions.jsonl"), "utf8"));
    try {
      const unreadable = await mergeGate({ tool_name: "Bash", tool_input: { command: "gh pr comment 42 --repo example/product --body '/trunk merge'" }, cwd: "/" }, { home: bare, env: { HEDGE_SETTINGS: "{" }, github });
      expect(unreadable?.hookSpecificOutput.permissionDecision).toBe("deny");
    }
    finally { rmSync(bare, { recursive: true, force: true }); }
    await expect(mergeWord(head, "Later")).rejects.toThrow('The user chose "Later", not "Merge" or "Keep it open"');
    await expect(mergeWord(head, "Merge", "Merge example/product#42?")).rejects.toThrow("is not the merge card");
    await expect(mergeWord(head.toUpperCase(), "Keep it open")).rejects.toThrow("A merge card answer needs --condition '<full 40-character lowercase head sha>: merge card'");
    expect((await mergeWord("c".repeat(40))).code).toBe(0);
    expect(await mergeOn("example/*")).toBeDefined();
    expect((await mergeWord(head)).code).toBe(0);
    expect(await mergeOn("")).toBeUndefined();
    expect(await mergeOn("example/*")).toBeUndefined();
    await pr.hedge("require", "--kinds", "live-run");
    await pr.hedge("gap", "--kind", "live-run", "--reason", "No sandbox");
    await pr.decide("record", "--mark", "🤖", "--class", "proof-gap", "--kind", "live-run", "--pr", "example/product#42", "--question", "Accept the live-run gap? example/product#42: No sandbox", "--answer", "Accept the gap", "--rejected", "Keep the gap open", "--reason", "The hook runs in its own tests");
    expect(await mergeOn("example/*")).toBeDefined();
  } finally { rmSync(other, { recursive: true, force: true }); }
});

test("the card the precheck lets through is the one the recorder takes and the merge hook counts, read from the ledger on disk", async () => {
  const { pr, head, id } = await agentAcceptedGap();
  expect((await pr.hedge("gate")).code).toBe(0);
  const other = join(tmpdir(), `merge-card-precheck-${process.pid}-${Date.now()}`);
  mkdirSync(join(other, ".local/state/hedge"), { recursive: true });
  writeFileSync(join(other, ".local/state/hedge/settings.json"), JSON.stringify({ "guards.merge-gate-exempt": "" }));
  const where = { home: other, env: { HEDGE_SETTINGS: "{}" }, github: { pull: async () => ({ head, base: "main", defaultBranch: "main", open: true }), pullFor: async () => undefined } };
  const copyLedger = () => writeFileSync(join(other, ".local/state/hedge/decisions.jsonl"), readFileSync(join(pr.home, ".local/state/hedge/decisions.jsonl"), "utf8"));
  const precheck = async (question: string) => (await mergeCardGate({ tool_name: "AskUserQuestion", tool_input: { questions: [{ question, header: "Merge", options: [{ label: "Merge", description: "x" }, { label: "Keep it open", description: "y" }], multiSelect: false }] } }, where))?.hookSpecificOutput.permissionDecisionReason;
  const record = (question: string) => {
    pr.choose("Merge", question);
    return pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`);
  };
  const merges = async () => { copyLedger(); return !(await mergeGate({ tool_name: "Bash", tool_input: { command: "gh pr comment 42 --repo example/product --body '/trunk merge'" }, cwd: "/" }, where)); };
  try {
    copyLedger();
    const loose = `Merge example/product#42 at ${head}? CI is green.`;
    const exact = /Ask exactly the question "(.*?)" with two single-select options/.exec(await precheck(loose) ?? "")?.[1];
    expect(exact).toBe(cardQuestion(head, [`${id} for prod-shape`]));
    expect(await precheck(exact!)).toBeUndefined();
    expect(await precheck(cardQuestion(head))).toContain(`Ask exactly the question "${exact}"`);
    await expect(record(loose)).rejects.toThrow("is not the merge card");
    await expect(record(cardQuestion(head, [`${id} for prod-shape/live-run`]))).rejects.toThrow("kinds");
    expect(await merges()).toBe(false);
    const reworded = `Should we merge example/product#42 at head ${head}? An agent accepted ${id} for prod-shape.`;
    expect(await precheck(reworded)).toBeUndefined();
    expect((await record(reworded)).code).toBe(0);
    expect((await pr.decide("list", "--class", "merge")).output).toContain(exact!);
    expect(await merges()).toBe(true);
  } finally { rmSync(other, { recursive: true, force: true }); }
});

test("the person's Keep it open on a merge card is recorded, and holds a direct merge under a full grant until their newer Merge card at the head", async () => {
  const pr: Checkout = await checkout();
  pr.env.HEDGE_SETTINGS = JSON.stringify({ ...settings, "pull-requests.autonomy": "end" });
  pr.pullRequestState({ body: graded("non-critical", "medium") });
  await pr.commit("feature.txt", "new\n");
  await reviewHead(pr);
  await pr.hedge("require", "--none", "--reason", "docs only");
  const head = await pr.git("rev-parse", "HEAD");
  expect((await pr.hedge("gate")).code).toBe(0);
  appendFileSync(join(pr.home, ".local/state/hedge/decisions.jsonl"), `${JSON.stringify({ type: "mode", mode: "full", for: "mcp:thread-1", words: '2026-10-25 "mode full"', thread: "mcp:thread-1", message: "m-mode", machine: "hub", at: "2026-10-25T08:00:00Z" })}\n`);
  const github = { pull: async (repository: string, number: number) => repository === "example/product" && number === 42 ? { head, base: "main", defaultBranch: "main", open: true } : undefined, pullFor: async () => undefined };
  const threads = async () => [{ id: "mcp:thread-1", title: "thread-1", projectId: "p", status: "idle" }];
  const merge = async () => (await mergeGate({ tool_name: "Bash", tool_input: { command: `gh pr merge 42 --repo example/product --squash --match-head-commit ${head}` }, cwd: "/" },
    { home: pr.home, env: { HEDGE_SETTINGS: pr.env.HEDGE_SETTINGS, T3CODE_THREAD_ID: "mcp:thread-1" }, github, threads }))?.hookSpecificOutput.permissionDecisionReason;
  const answer = async (choice: string, minutes: number) => {
    pr.clock.now = new Date(Date.parse("2026-10-25T12:00:00Z") + minutes * 60_000);
    pr.choose(choice, cardQuestion(head));
    return pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`);
  };
  expect(await merge()).toBeUndefined();
  const kept = await answer("Keep it open (Recommended)", 1);
  expect(kept.code).toBe(0);
  expect(kept.output.split("\n").at(-1)).toBe(`This is the user's "Keep it open" for example/product#42: the merge hook refuses every direct agent merge of it unless they chose "Merge" on a merge card at its head after this answer, in the thread that merges. The Trunk enqueue does not check it, and a machine on an older Hedge engine does not know it, so merge or enqueue it from neither.`);
  expect(await merge()).toContain('chose "Keep it open" for example/product#42');
  const earlier = await answer("Merge", 0);
  expect(earlier.code).toBe(0);
  expect(earlier.output.split("\n").at(-1)).toEndWith("never enqueue it with Trunk, which does not check holds.");
  expect(await merge()).toContain('chose "Keep it open" for example/product#42');
  const merged = await answer("Merge", 2);
  expect(merged.code).toBe(0);
  expect(merged.output.split("\n").at(-1)).toEndWith("never enqueue it with Trunk, which does not check holds.");
  expect(await merge()).toBeUndefined();
  const late = await answer("Keep it open", 1.5);
  expect(late.output.split("\n").at(-1)).toBe(kept.output.split("\n").at(-1));
  expect(await merge()).toBeUndefined();
  pr.clock.now = new Date(Date.parse("2026-10-25T12:03:00Z"));
  pr.choose("Keep it open", `Keep the review of example/product#42 at ${head} open?`);
  await expect(pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`)).rejects.toThrow("is not the merge card");
  expect((await answer("Keep it open", 4)).code).toBe(0);
  pr.clock.now = new Date(Date.parse("2026-10-25T12:05:00Z"));
  pr.choose("Merge", `Resolve the review thread on example/product#42 at ${head}? It came from example/merge-bot.`);
  await expect(pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`)).rejects.toThrow("is not the merge card");
  expect(await merge()).toContain('chose "Keep it open" for example/product#42');
});

test("Keep it open on a legacy card repeating a held decision blocks an earlier approval and cannot be voided or reversed", async () => {
  const pr: Checkout = await checkout();
  pr.env.HEDGE_SETTINGS = JSON.stringify({ ...settings, "pull-requests.autonomy": "end" });
  pr.pullRequestState({ body: graded("non-critical", "medium") });
  await pr.commit("feature.txt", "new\n");
  await reviewHead(pr);
  await pr.hedge("require", "--none", "--reason", "docs only");
  const head = await pr.git("rev-parse", "HEAD");
  expect((await pr.hedge("gate")).code).toBe(0);
  appendFileSync(join(pr.home, ".local/state/hedge/decisions.jsonl"), `${JSON.stringify({ type: "mode", mode: "full", for: "mcp:thread-1", words: '2026-10-25 "mode full"', thread: "mcp:thread-1", message: "m-mode", machine: "hub", at: "2026-10-25T08:00:00Z" })}\n`);
  const github = { pull: async (repository: string, number: number) => repository === "example/product" && number === 42 ? { head, base: "main", defaultBranch: "main", open: true } : undefined, pullFor: async () => undefined };
  const threads = async () => [{ id: "mcp:thread-1", title: "thread-1", projectId: "p", status: "idle" }];
  const merge = async () => (await mergeGate({ tool_name: "Bash", tool_input: { command: `gh pr merge 42 --repo example/product --squash --match-head-commit ${head}` }, cwd: "/" },
    { home: pr.home, env: { HEDGE_SETTINGS: pr.env.HEDGE_SETTINGS, T3CODE_THREAD_ID: "mcp:thread-1" }, github, threads }))?.hookSpecificOutput.permissionDecisionReason;
  pr.clock.now = new Date(Date.parse("2026-10-25T12:01:00Z"));
  pr.choose("Merge", cardQuestion(head));
  const card = await pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`);
  const cardId = /\[(d-[0-9a-f]+)\]/.exec(card.output)?.[1] ?? "";
  pr.clock.now = new Date(Date.parse("2026-10-25T12:02:00Z"));
  pr.say("Keep it open");
  await expect(pr.decide("reverse", cardId, "--thread", "mcp:thread-1", "--words", '"Keep it open" 2026-10-25')).rejects.toThrow(`Decision ${cardId} is a merge card, and a merge card is never reversed`);
  expect(await merge()).toBeUndefined();
  pr.clock.now = new Date(Date.parse("2026-10-25T12:05:00Z"));
  const held = "d-agent for live-run";
  const legacy = cardQuestion(head, [held, held]);
  pr.choose("Keep it open", `Should we ${legacy}`);
  await expect(pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`)).rejects.toThrow("is not the merge card");
  pr.choose("Keep it open", legacy);
  const kept = await pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`);
  const id = /\[(d-[0-9a-f]+)\]/.exec(kept.output)?.[1] ?? "";
  expect(await merge()).toContain(`chose "Keep it open" for example/product#42 (${id})`);
  const refused = `Decision ${id} is the user's "Keep it open", and only their newer "Merge" on a merge card at the head lifts it`;
  await expect(pr.decide("void", id, "--reason", "the agent wants to merge")).rejects.toThrow(refused);
  pr.clock.now = new Date(Date.parse("2026-10-25T12:06:00Z"));
  pr.say("Merge");
  await expect(pr.decide("reverse", id, "--thread", "mcp:thread-1", "--words", '2026-10-25 "Merge"')).rejects.toThrow(refused);
  expect(await merge()).toContain(`chose "Keep it open" for example/product#42 (${id})`);
});

test("a Merge answer is the merge word of the thread that asked: it tells that thread to enqueue now, and lifts the hold there and nowhere else", async () => {
  const { pr, head, id } = await agentAcceptedGap();
  expect((await pr.hedge("gate")).code).toBe(0);
  const github = { pull: async () => ({ head, base: "main", defaultBranch: "main", open: true }), pullFor: async () => undefined };
  const topLevel = ["mcp:thread-1", "mcp:conductor-thread"].map((id) => ({ id, title: id, projectId: "p", status: "idle" }));
  const enqueueFrom = async (thread: string) => (await mergeGate({ tool_name: "Bash", tool_input: { command: "gh pr comment 42 --repo example/product --body '/trunk merge'" }, cwd: "/" },
    { home: pr.home, env: { HEDGE_SETTINGS: pr.env.HEDGE_SETTINGS, T3CODE_THREAD_ID: thread }, github, threads: async () => topLevel }))?.hookSpecificOutput.permissionDecisionReason;
  const recordMerge = async (question: string, ...thread: string[]) => {
    pr.choose("Merge", question);
    const recorded = await pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`, ...thread);
    return recorded.output.split("\n").at(-1);
  };
  const nextStep = (where: string) => `This is the user's merge word for example/product#42 at ${head.slice(0, 12)}, given in ${where}: merge or enqueue it from ${where} in the same turn, `
    + `once the merge gate lets that head through, which outside the repositories that skip the gate takes a \`hedge proof gate --repo example/product --pr 42 --commit ${head}\` pass. `
    + "It never passes to another thread, so never hand it on or ask the user to repeat it elsewhere. A new head voids it.";
  const partial = await recordMerge(cardQuestion(head));
  expect(partial).toBe(nextStep("this thread"));
  pr.env.T3CODE_THREAD_ID = "mcp:conductor-thread";
  const word = await recordMerge(cardQuestion(head, [`${id} for prod-shape`]), "--thread", "mcp:thread-1");
  expect(word).toBe(nextStep("thread mcp:thread-1"));
  expect(await enqueueFrom("mcp:thread-1")).toBeUndefined();
  expect(await enqueueFrom("thread-1")).toBeUndefined();
  const relayed = await enqueueFrom("mcp:conductor-thread");
  expect(relayed).toContain(`an agent accepted proof gaps of example/product#42 at ${head.slice(0, 12)} (🤖 ${id} for prod-shape) itself`);
  expect(relayed).toContain("The answer lifts only the decisions its question named that way, only in the T3 thread that asked it");
});

test("a merge word lifts an agent's gap decision only when its card named every proof kind that decision accepts", async () => {
  const pr: Checkout = await checkout();
  inRepoMode(pr.home, "auto");
  pr.pullRequestState({ body: graded("non-critical", "medium") });
  await pr.commit("feature.txt", "new\n");
  await reviewHead(pr);
  await pr.hedge("require", "--kinds", "live-run");
  await pr.hedge("gap", "--kind", "live-run", "--reason", "No sandbox");
  const decided = await pr.decide("record", "--mark", "🤖", "--class", "proof-gap", "--kind", "prod-shape", "--kind", "live-run", "--pr", "example/product#42", "--question", "Accept the live-run gap? example/product#42: No sandbox", "--answer", "Accept the gap", "--rejected", "Keep the gap open", "--reason", "The hook runs in its own tests");
  const id = /\[(d-[0-9a-f]+)\]/.exec(decided.output)?.[1] ?? "";
  const head = await pr.git("rev-parse", "HEAD");
  expect((await pr.hedge("gate")).code).toBe(0);
  const github = { pull: async () => ({ head, base: "main", defaultBranch: "main", open: true }), pullFor: async () => undefined };
  const merge = async () => (await mergeGate({ tool_name: "Bash", tool_input: { command: "gh pr comment 42 --repo example/product --body '/trunk merge'" }, cwd: "/" }, { home: pr.home, env: { HEDGE_SETTINGS: pr.env.HEDGE_SETTINGS }, github }))?.hookSpecificOutput.permissionDecisionReason;
  expect(await merge()).toContain(`(🤖 ${id} for prod-shape/live-run) itself`);
  pr.choose("Merge", cardQuestion(head, [`${id} for live-run`]));
  await expect(pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`)).rejects.toThrow("kinds");
  await pr.hedge("require", "--kinds", "prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production read access");
  const gate = await pr.hedge("gate");
  expect(gate.output).toContain(`prod-shape: gap from ${head.slice(0, 7)}, accepted by 🤖 decision ${id}`);
  const held = / · held: ([^·]+) · /.exec(gate.output)?.[1];
  expect(held).toBe(`${id} for prod-shape/live-run`);
  expect(await merge()).toContain(`(🤖 ${id} for prod-shape/live-run) itself`);
  pr.choose("Merge", cardQuestion(head, [`${id} for live-run`, "d-0000 for prod-shape"]));
  await expect(pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`)).rejects.toThrow("kinds");
  expect(await merge()).toContain(`(🤖 ${id} for prod-shape/live-run) itself`);
  pr.choose("Merge", cardQuestion(head, [held ?? ""]));
  expect((await pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`)).code).toBe(0);
  expect(await merge()).toBeUndefined();
});

test("a gate pass that read a gap the agent accepted, and did not rely on it, merges without the user's word", async () => {
  const pr: Checkout = await checkout();
  inRepoMode(pr.home, "auto");
  pr.pullRequestState({ body: graded("non-critical", "medium") });
  await pr.commit("feature.txt", "new\n");
  await reviewHead(pr);
  await pr.hedge("require", "--none", "--reason", "docs only");
  await pr.decide("record", "--mark", "🤖", "--class", "proof-gap", "--kind", "live-run", "--pr", "example/product#42", "--question", "Accept the live-run gap? example/product#42: no sandbox", "--answer", "Accept the gap", "--rejected", "Keep the gap open", "--reason", "Nothing runs");
  const head = await pr.git("rev-parse", "HEAD");
  expect((await pr.hedge("gate")).code).toBe(0);
  const github = { pull: async () => ({ head, base: "main", defaultBranch: "main", open: true }), pullFor: async () => undefined };
  const merge = () => mergeGate({ tool_name: "Bash", tool_input: { command: "gh pr comment 42 --repo example/product --body '/trunk merge'" }, cwd: "/" }, { home: pr.home, env: { HEDGE_SETTINGS: pr.env.HEDGE_SETTINGS }, github });
  expect(await merge()).toBeUndefined();
});

test("a reworded merge card normalizes the answer time and preserves a hold for older readers", async () => {
  const pr = await checkout();
  const head = "a".repeat(40);
  const words = pr.reader.words!;
  pr.reader.words = async (thread) => (await words(thread)).map((word) => ({ ...word, at: "2026-12-3 08:00:00 GMT" }));
  pr.choose("Keep it open", `Should I merge example/product#42 at ${head}?`);
  const result = await pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`);
  expect(result.output).toContain(`**Merge [example/product#42](https://github.com/example/product/pull/42) at ${head}?** 2026-12-03 "Keep it open"`);
  expect(result.output).toContain("the merge hook refuses");
});

test("a merge approval cannot use a clipped, conditional, ambiguous or stale question", async () => {
  const pr = await checkout();
  const head = "a".repeat(40);
  const question = cardQuestion(head);
  const held = "d-agent for live-run";
  const cards = [
    "", question.padEnd(1000), question.replace(head, "b".repeat(40)), question.replace(head, head.slice(0, 12)),
    question.replace("example/product#42", "#42"), question.replace("example/product#42", "example/product#8"),
    question.replaceAll("example/product", "fork/product"), question.replace("/pull/42", "/pull/7"),
    question.replace("product", "prоduct"), `Do not ${question}`, `Ask: "${question}"`, `${question} If CI passes.`,
    `${question} ${question}`, cardQuestion(head, [held, held]), `Merge example/product#42 at ${head}? An agent accepted d-${"b".repeat(885)} for live-run.`,
  ];
  for (const [i, text] of cards.entries()) {
    pr.choose("Merge", text);
    await expect(pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`, "--message", `request-${i + 1}:0`)).rejects.toThrow("is not the merge card");
  }
  expect((await pr.decide("list", "--class", "merge")).output).not.toContain("example/product#42");
});

test("a merge approval cannot use an answer time outside a four-digit year", async () => {
  const pr = await checkout();
  const head = "b".repeat(40);
  const words = pr.reader.words!;
  pr.reader.words = async (thread) => (await words(thread)).map((word) => ({ ...word, at: "+010000-01-01T00:00:00Z" }));
  pr.choose("Merge", cardQuestion(head));
  await expect(pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`)).rejects.toThrow("time");
});

test("a legacy link with emphasis can still hold a merge but cannot authorize one", async () => {
  const pr = await checkout();
  const head = "a".repeat(40);
  const question = `Merge [example/__product__#42](https://github.com/example/__product__/pull/42) at ${head}?`;
  const record = (choice: string) => {
    pr.choose(choice, question);
    return pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/__product__#42", "--condition", `${head}: merge card`);
  };
  await expect(record("Merge")).rejects.toThrow("is not the merge card");
  expect((await record("Keep it open")).output).toContain("the merge hook refuses");
});

test("a missing decision cannot authorize a merge before the ledger catches up", async () => {
  const pr = await checkout();
  const head = "a".repeat(40);
  for (const name of ["d-abcd", "d-abcd for live-run/ui-walk"]) {
    pr.choose("Merge", `Should we merge example/product#42 at ${head}? An agent accepted ${name}.`);
    await expect(pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`)).rejects.toThrow("Cannot confirm the proof kinds for d-abcd");
  }
});

test("matching a quoted Merge reads the ledger once across earlier heads, even on failure", async () => {
  const pr = await checkout();
  const head = "a".repeat(40);
  pr.choose("Merge", cardQuestion(head));
  pr.choose("Merge", cardQuestion("b".repeat(40)));
  const input: Hearing = { class: "merge", mark: "👤", prs: [{ repository: "example/product", pr: 42 }], condition: `${head}: merge card`, words: '2026-10-25 "Merge"' };
  const context = { home: pr.home, cwd: pr.home, env: pr.env, print: () => {}, threadWords: pr.reader.words };
  let reads = 0;
  const ledger = { read: async () => { reads++; return []; }, append: async () => {} };
  expect((await hearUser(input, context, ledger)).question).toBe(cardQuestion(head));
  expect(reads).toBe(1);
  reads = 0;
  await expect(hearUser(input, context, { ...ledger, read: async () => { reads++; throw new Error("unavailable"); } })).rejects.toThrow("unavailable");
  expect(reads).toBe(1);
});

test("the merge card names a Claude answer after Codex quota, and calls it same-family only when the author is Claude", () => {
  const switched = "claude-opus-5-6 (after Codex quota on gpt-6.1-sol)";
  expect(quotaFallbackNote(["gpt-6.1-sol", undefined], "gpt-6.1-sol", "claude")).toBeUndefined();
  expect(quotaFallbackNote([`gpt-6.1-sol, ${switched}`], "gpt-6.1-sol", "gpt")).toBe("review on Claude after Codex quota");
  expect(quotaFallbackNote(["gpt-6.1-sol"], switched, "claude")).toBe("judge on Claude after Codex quota, same-family: the author is Claude too");
  expect(quotaFallbackNote([switched], switched, undefined)).toBe("review and judge on Claude after Codex quota");
});

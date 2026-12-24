import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeCardGate } from "../../guards/hooks/merge-gate.ts";
import { recordSlackStart } from "../../base/lib/slack-started.ts";
import { ledgerPath, mergeCardQuestion, type LedgerEvent } from "./decision-ledger.ts";
import { checkout, cleanFixtures, graded, hubAt, inMode, inRepoMode, reviewHead, verdict, type Checkout } from "./proof-testing.ts";

afterEach(cleanFixtures);

const ref = { repository: "example/product", pr: 42 };
const lower = { repository: "example/product", pr: 41 };
const lowerHead = "a".repeat(40);
const reason = "No production read access";

async function passing(pr: Checkout) {
  pr.pullRequestState({ body: graded("non-critical", "medium") });
  await pr.commit("feature.txt", "new\n");
  await reviewHead(pr);
}

async function withoutGaps() {
  const pr = await checkout();
  await passing(pr);
  await pr.hedge("require", "--none", "--reason", "docs only");
  return { pr, head: await pr.git("rev-parse", "HEAD") };
}

async function withHeldGap() {
  const pr = await checkout();
  inRepoMode(pr.home, "auto");
  await passing(pr);
  await pr.hedge("require", "--kinds", "prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", reason);
  const decided = await pr.decide("record", "--mark", "🤖", "--class", "proof-gap", "--kind", "prod-shape", "--pr", "example/product#42", "--question", `Accept the prod-shape gap? example/product#42: ${reason}`, "--answer", "Accept the gap", "--rejected", "Keep the gap open", "--reason", "The change reads no stored rows");
  const id = /\[(d-[0-9a-f]+)\]/.exec(decided.output)![1]!;
  return { pr, id, head: await pr.git("rev-parse", "HEAD") };
}

const afterCard = (output: string) => {
  const lines = output.split("\n");
  return lines.slice(lines.findIndex((line) => line.startsWith("merge card:")) + 1, -1);
};

const ledgerEvents = (pr: Checkout) => readFileSync(ledgerPath(pr.home), "utf8").trim().split("\n").map((line) => JSON.parse(line) as LedgerEvent);

const lastDecision = (pr: Checkout) => ledgerEvents(pr).findLast((event) => event.type === "decide");

const keepOpen = async (pr: Checkout, at: { repository: string; pr: number }, head: string, question: string) => {
  pr.choose("Keep it open", question);
  expect((await pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", `${at.repository}#${at.pr}`, "--condition", `${head}: merge card`)).code).toBe(0);
  const decided = lastDecision(pr);
  return decided?.type === "decide" ? decided.decision.id : undefined;
};

const lowerGatePass = (pr: Checkout, agentGaps: string[], onEnd: boolean) =>
  appendFileSync(ledgerPath(pr.home), `${JSON.stringify({ type: "gate", engineVersion: "gate-v1", base: "main", repository: lower.repository, pr: lower.pr, commit: lowerHead, passed: true, machine: "box", at: "2026-10-25T11:00:00Z", landed: false, ...onEnd ? { onEnd: true } : {}, agentGaps, seenGaps: [] })}\n`);

const githubFile = (pr: Checkout, name: string) => join(pr.repository, "../github", name);

const sharedPass = (pr: Checkout, head: string) => expect(ledgerEvents(pr).findLast((event) => event.type === "gate")).toMatchObject({ repository: "example/product", pr: 42, commit: head, passed: true });

const underInheritedFull = (pr: Checkout) => {
  pr.env.T3CODE_THREAD_ID = "conductor";
  inMode(pr, "full");
  pr.env.T3CODE_THREAD_ID = "thread-1";
  pr.t3.threads = async () => [{ id: "conductor", title: "conductor", projectId: "product", status: "idle" }, { id: "thread-1", title: "thread-1", projectId: "product", status: "idle", lineage: { parentThreadId: "conductor" } }];
};

const stackOnLower = async (pr: Checkout) => {
  await pr.git("update-ref", "refs/remotes/origin/topic", "refs/remotes/origin/main");
  pr.pullRequestState({ base: "topic" });
  pr.stackedOn(lower.pr, "topic", lowerHead);
};

const typedStep = expect.stringMatching(/^typed merge: If the user typed a merge command .* record it with `hedge decision record --mark 👤 --class merge --pr example\/product#42 --words .*, then merge, and ask no card\./);

test("a combined question waits for the latest lower gate and any held lower decisions", async () => {
  const pr = await checkout();
  await passing(pr);
  await stackOnLower(pr);
  await pr.hedge("require", "--kinds", "prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", reason);
  const output = async () => (await pr.hedge("gate").catch((error: Error) => ({ output: error.message }))).output;
  const blocked = await output();
  expect(blocked).not.toContain("merge question with the gaps");
  expect(blocked).toContain(`--pr 41 --commit ${lowerHead}`);
  lowerGatePass(pr, ["d-agent"], false);
  const held = await output();
  expect(held).not.toContain("merge question with the gaps");
  expect(held).toContain(mergeCardQuestion(lower, lowerHead, ["d-agent"]));
  const pass = ledgerEvents(pr).find((event) => event.type === "gate" && event.pr === lower.pr);
  if (pass?.type !== "gate") throw new Error("missing lower pass");
  const newer = { ...pass, at: "2026-10-25T11:30:00Z", agentGaps: [] };
  const older = { ...pass, at: "2026-10-25T11:05:00Z", passed: false };
  appendFileSync(ledgerPath(pr.home), `${JSON.stringify(newer)}\n${JSON.stringify(older)}\n`);
  expect(await output()).toContain("merge question with the gaps");
});

test("a gate pass that holds a gap the agent accepted prints, right after the merge card line, the exact question the merge card hook takes", async () => {
  const { pr, id, head } = await withHeldGap();
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  const exact = mergeCardQuestion(ref, head, [`${id} for prod-shape`]);
  expect(afterCard(gate.output)).toEqual([`merge question (thread thread-1): ${exact}`]);
  const where = { home: pr.home, env: { HEDGE_SETTINGS: pr.env.HEDGE_SETTINGS!, T3CODE_THREAD_ID: "thread-1" }, threads: () => pr.t3.threads(), github: { pull: async () => ({ head, base: "main", defaultBranch: "main", open: true }), pullFor: async () => undefined } };
  const card = (question: string) => mergeCardGate({ tool_name: "AskUserQuestion", tool_input: { questions: [{ question, header: "Merge", options: [{ label: "Merge" }, { label: "Keep it open" }], multiSelect: false }] } }, where);
  expect(await card(exact)).toBeUndefined();
  expect(await card(mergeCardQuestion(ref, head))).toBeDefined();
});

test("in mode supervised a gate pass prints the bare merge question, since every merge waits for the person's word", async () => {
  const { pr, head } = await withoutGaps();
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual([`merge question (thread thread-1): ${mergeCardQuestion(ref, head)}`, typedStep]);
});

test("the person's Keep it open on the PR still prints the exact merge question, with the hold it must lift, in mode full too", async () => {
  const { pr, head } = await withoutGaps();
  inMode(pr, "full");
  const hold = await keepOpen(pr, ref, head, mergeCardQuestion(ref, head));
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual([
    `merge question (thread thread-1): ${mergeCardQuestion(ref, head)}`, typedStep,
    `merge hold: "Keep it open" holds example/product#42 (${hold}): only a newer "Merge" answer to this exact card, asked in this thread, or a newer typed merge command lifts it, in mode full too`,
  ]);
});

test("a Slack thread in Full still prints the card until the user answers it in T3", async () => {
  const { pr, head } = await withoutGaps();
  await recordSlackStart(pr.home, "thread-1");
  inMode(pr, "full");
  const question = mergeCardQuestion(ref, head);
  const record = () => pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`);
  pr.say("Merge", question);
  await expect(record()).rejects.toThrow("No answer");
  expect(afterCard((await pr.hedge("gate")).output)).toEqual([`merge question (thread thread-1): ${question}`]);
  pr.choose("Merge", question);
  expect((await record()).code).toBe(0);
  expect(afterCard((await pr.hedge("gate")).output)).toEqual([]);
});

test("a thread granted mode full itself prints no merge question", async () => {
  const { pr } = await withoutGaps();
  inMode(pr, "full");
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(gate.output).toContain("merge card:");
  expect(gate.output).not.toContain("merge question");
});

test("a dream PR under an inherited mode full still prints the merge question, and a plain PR under it prints none", async () => {
  const { pr, head } = await withoutGaps();
  underInheritedFull(pr);
  pr.pullRequestState({ headRef: "dream/nightly-notes" });
  const dream = await pr.hedge("gate");
  expect(dream.code).toBe(0);
  expect(afterCard(dream.output)).toEqual([`merge question (thread thread-1): ${mergeCardQuestion(ref, head)}`, typedStep]);
  pr.pullRequestState({ headRef: "feature" });
  const plain = await pr.hedge("gate");
  expect(plain.code).toBe(0);
  expect(plain.output).not.toContain("merge question");
});

test("a stacked PR whose lower layer holds a gap says to ask and record the lower card first, or to resolve its Keep it open", async () => {
  const { pr, id, head } = await withHeldGap();
  await stackOnLower(pr);
  lowerGatePass(pr, ["d-0a1b2c3d"], true);
  const lowerExact = mergeCardQuestion(lower, lowerHead, ["d-0a1b2c3d"]);
  const top = `merge question (thread thread-1): ${mergeCardQuestion(ref, head, [`${id} for prod-shape`])}`;
  const first = (step: string) => `merge question: first ask the card of each lower layer that holds a gap, alone, and record its answer before you ask this one: ${step}`;
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual([first(`ask "${lowerExact}" and record it with \`hedge decision record --mark 👤 --class merge --pr example/product#41 --condition '${lowerHead}: merge card'\``), top]);
  const hold = await keepOpen(pr, lower, lowerHead, lowerExact);
  expect(afterCard((await pr.hedge("gate")).output)).toEqual([first(`example/product#41 is held by "Keep it open" (${hold}): ask what should change before you ask its card again`), top]);
});

test("a merge question longer than T3 keeps says why it cannot be asked yet", async () => {
  const { pr } = await withoutGaps();
  await stackOnLower(pr);
  const held = Array.from({ length: 45 }, (_, index) => `d-${String(index).padStart(20, "0")}`);
  lowerGatePass(pr, held, false);
  const tooLong = mergeCardQuestion(lower, lowerHead, held);
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual([`merge question: cannot be asked yet: the exact question for example/product#41 is ${tooLong.length} characters, and T3 keeps 1000, so the recorded answer would not name every held decision. Clear some held decisions with a gate pass that does not rely on them, then run the gate again`]);
});

test("without T3CODE_THREAD_ID the merge question says no thread is set", async () => {
  const { pr, id, head } = await withHeldGap();
  delete pr.env.T3CODE_THREAD_ID;
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual([`merge question (no thread: T3CODE_THREAD_ID is unset, and the merge hook refuses a merge without one): ${mergeCardQuestion(ref, head, [`${id} for prod-shape`])}`]);
});

test("a failed read after the pass is shared prints the merge question as unavailable, and the gate still passes with its pass in the ledger", async () => {
  const { pr, head } = await withHeldGap();
  await stackOnLower(pr);
  pr.pullRequestState({ number: lower.pr, unreadable: "gh: Bad Gateway (HTTP 502)" });
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual(["merge question: unavailable (GitHub answered 502 for repos/example/product/pulls/41)"]);
  expect(gate.output.split("\n").at(-1)).toStartWith("gate: pass");
  sharedPass(pr, head);
});

test("a stack lookup that stalls is killed at the deadline, and the gate passes with the merge question unavailable", async () => {
  const { pr, head } = await withHeldGap();
  await stackOnLower(pr);
  pr.pullRequestState({ number: lower.pr, hangs: true });
  const holder = Bun.spawn(["cat", githubFile(pr, "pull-hang-41")], { stdout: "pipe" });
  try {
    const stalled = holder.stdout.getReader();
    pr.deadlines.mergeQuestion = async (_ms, signal) => {
      signal.addEventListener("abort", () => void stalled.cancel(), { once: true });
      await stalled.read();
    };
    const gate = await pr.hedge("gate");
    expect(gate.code).toBe(0);
    expect(afterCard(gate.output)).toEqual(["merge question: unavailable (no answer within 8 seconds)"]);
    sharedPass(pr, head);
    expect(await holder.exited).toBe(0);
  } finally { holder.kill(); }
});

test("the merge question reuses the T3 lineage the gate read, and makes no T3 call after the judge", async () => {
  const { pr, head } = await withoutGaps();
  underInheritedFull(pr);
  pr.pullRequestState({ headRef: "dream/nightly-notes" });
  const judged = githubFile(pr, "judged");
  pr.env.HEDGE_PROOF_JUDGE = `cat >/dev/null; : > "${judged}"; echo '${verdict()}'`;
  const threads = pr.t3.threads;
  pr.t3.threads = (thread) => {
    if (existsSync(judged)) throw new Error("the merge question read T3 after the judge");
    return threads(thread);
  };
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual([`merge question (thread thread-1): ${mergeCardQuestion(ref, head)}`, typedStep]);
});

test("the merge question reads the ledger the gate judged plus the pass it shared, so GitHub going down after the pass changes nothing", async () => {
  const pr = await checkout();
  const hub = hubAt(pr);
  await passing(pr);
  await pr.hedge("require", "--none", "--reason", "docs only");
  const head = await pr.git("rev-parse", "HEAD");
  hub.state.afterAppend = () => { hub.state.hub = "down"; };
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual([`merge question (thread thread-1): ${mergeCardQuestion(ref, head)}`, typedStep]);
  expect(hub.lines().join("\n")).toContain(`"commit":"${head}","passed":true`);
});

test("a PR head that moves while the judge reads fails the gate and prints no merge question", async () => {
  const { pr } = await withHeldGap();
  const moved = "b".repeat(40);
  pr.env.HEDGE_PROOF_JUDGE = `cat >/dev/null; echo ${moved} > "${githubFile(pr, "head")}"; echo '${verdict()}'`;
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(1);
  expect(gate.output).toContain("while the judge ran");
  expect(gate.output).not.toContain("merge question");
});

test("a stack list GitHub answers 404 for prints the merge question as unavailable, not as a stack without lower layers", async () => {
  const { pr, head } = await withHeldGap();
  await stackOnLower(pr);
  writeFileSync(githubFile(pr, "stacked-error"), "gh: Not Found (HTTP 404)");
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual(["merge question: unavailable (GitHub answered 404 for repos/example/product/pulls?state=open&per_page=2&head=example:topic)"]);
  sharedPass(pr, head);
});

test("once this thread answered Merge on the top card, a lower layer that holds a gap prints only its own card", async () => {
  const { pr, id, head } = await withHeldGap();
  await stackOnLower(pr);
  lowerGatePass(pr, ["d-0a1b2c3d"], true);
  pr.choose("Merge", mergeCardQuestion(ref, head, [`${id} for prod-shape`]));
  expect((await pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", "example/product#42", "--condition", `${head}: merge card`)).code).toBe(0);
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual([`merge question: first ask the card of each lower layer that holds a gap, alone, and record its answer: ask "${mergeCardQuestion(lower, lowerHead, ["d-0a1b2c3d"])}" and record it with \`hedge decision record --mark 👤 --class merge --pr example/product#41 --condition '${lowerHead}: merge card'\``]);
});

test("a Keep it open whose time the merge hook cannot read prints a blocker, not a card a fresh answer would lift", async () => {
  const { pr, head } = await withoutGaps();
  const hold = await keepOpen(pr, ref, head, mergeCardQuestion(ref, head));
  const events = ledgerEvents(pr).map((event) => event.type === "decide" && event.decision.id === hold ? { ...event, decision: { ...event.decision, at: "not a time" } } : event);
  writeFileSync(ledgerPath(pr.home), events.map((event) => `${JSON.stringify(event)}\n`).join(""));
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual([`merge question: cannot be asked yet: "Keep it open" (${hold}) holds example/product#42 with a time the merge hook cannot read, so the hook refuses its merge after every "Merge" answer, newer ones too. Fix that time in the decision ledger, then run the gate again`]);
});

test("a dream label added while the judge reads still prints the merge question under an inherited mode full", async () => {
  const { pr, head } = await withoutGaps();
  underInheritedFull(pr);
  pr.env.HEDGE_PROOF_JUDGE = `cat >/dev/null; echo '[{"name":"dream"}]' > "${githubFile(pr, "labels-42")}"; echo '${verdict()}'`;
  const gate = await pr.hedge("gate");
  expect(gate.code).toBe(0);
  expect(afterCard(gate.output)).toEqual([`merge question (thread thread-1): ${mergeCardQuestion(ref, head)}`, typedStep]);
});

test("under a mode full grant for the repository, a PR by the signed-in GitHub user prints no merge question, one by someone else prints it, and an unread login prints it as unavailable", async () => {
  const { pr, head } = await withoutGaps();
  inRepoMode(pr.home, "full");
  pr.pullRequestState({ author: "the-user" });
  const own = await pr.hedge("gate");
  expect(own.code).toBe(0);
  expect(own.output).toContain("merge card:");
  expect(own.output).not.toContain("merge question");
  pr.pullRequestState({ author: "someone-else" });
  const other = await pr.hedge("gate");
  expect(other.code).toBe(0);
  expect(afterCard(other.output)).toEqual([`merge question (thread thread-1): ${mergeCardQuestion(ref, head)}`, typedStep]);
  pr.pullRequestState({ author: "the-user" });
  writeFileSync(githubFile(pr, "user-error"), "gh: Not Found (HTTP 404)");
  const unread = await pr.hedge("gate");
  expect(unread.code).toBe(0);
  expect(afterCard(unread.output)).toEqual(["merge question: unavailable (GitHub answered 404 for user)"]);
});

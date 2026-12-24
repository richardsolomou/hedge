import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLinkedThreadWords, readThreadWords } from "./index.ts";
import { writeT3EventStore } from "./testing.ts";
import { askedLast } from "./typed-reply.ts";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

const question = "Merge [example/product#42](https://github.com/example/product/pull/42) at " + "a".repeat(40) + "?";
const at = "2026-10-25T07:00:00Z";
type Fields = Record<string, unknown> & { type: string };
type Turn = { item: Fields; visibility?: string; sourceThreadId?: string };
// As T3 shows a thread's own item; a fork shows its parent's as inherited.
const item = (fields: Fields, visibility: string | null = "local"): Turn => ({ item: { startedAt: at, updatedAt: at, ...fields }, ...visibility ? { visibility } : {} });
const said = (text: string) => item({ type: "assistant_message", text });
const typed = (id: string, text: string, fields: Partial<Fields> = {}) => item({ type: "user_message", createdBy: "user", creationSource: "web", inputIntent: "turn_start", messageId: id, text, ...fields });
const card = (id: string, answered: boolean) => item({ id, requestId: `r-${id}`, type: "user_input_request", ...answered ? { questionAnswer: { questionTextById: { "0": "Which branch?" }, answers: { "0": "main" } } } : {} });
const inherited = (turn: Turn): Turn => ({ ...turn, visibility: "inherited", sourceThreadId: "mcp:parent" });

async function wordsOf(items: Turn[], thread: Record<string, unknown> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "hedge-typed-reply-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const events = writeT3EventStore(join(directory, "statev2.sqlite"), items.flatMap(({ item }) => item.type === "user_input_request" && item.questionAnswer
    ? [{ thread: "mcp:thread-1", request: `r-${item.id}`, command: "0f38263e-3c0c-45c0-9c6c-1a73d6000001", answers: { "0": "main" } }] : []));
  const client = {
    getShell: async () => ({ projects: [], threads: [{ id: "mcp:thread-1" }] }),
    call: async () => ({ projects: [], threads: [] }),
    get: async () => ({ projection: { visibleTurnItems: items, thread: { id: "mcp:thread-1", ...thread } }, historyCursor: null, hasMoreHistory: false }),
  };
  return readThreadWords(client as never, "thread-1", events);
}

const pairs = async (items: Turn[], thread?: Record<string, unknown>) =>
  Object.fromEntries((await wordsOf(items, thread)).filter((word) => word.source === "typed").map((word) => [word.id, word.answered]));

// PostHog/hedge#839: A plan, an approval prompt or another card between Hedge's question and the reply must break the
// pair. The local T3 reader cleared the pair only on a card or a user message; the linked reader reads the messages
// view, which leaves out cards and approval requests.
test("a card, an approval, a plan, a tool call or a relayed message between Hedge's question and a typed reply breaks the pair, on this machine and on a linked one", async () => {
  expect(await pairs([said(question), item({ type: "checkpoint" }), typed("m1", "Merge")])).toEqual({ m1: question });
  for (const between of [
    card("q1", false), card("q2", true), item({ type: "approval_request", text: "Run rm -rf build?" }), item({ type: "plan", text: "1. Merge" }),
    item({ type: "command_execution" }), item({ type: "dynamic_tool", input: { message: "Deploy too?" } }), item({ type: "error", text: "Provider error" }),
    typed("relay", "The user says merge", { createdBy: "agent", creationSource: "mcp" }), item({ type: "user_input_request", id: "pending" }, "synthetic"),
  ]) {
    expect(await pairs([said(question), between, typed("m1", "Merge")])).toEqual({ m1: "" });
  }

  const linked = [
    { position: 1, itemId: "a1", type: "assistant_message", text: question, createdBy: null, creationSource: null, updatedAt: at },
    { position: 2, itemId: "m1", type: "user_message", text: "Merge", createdBy: "user", creationSource: "web", updatedAt: at },
    { position: 3, itemId: "p1", type: "user_message", text: "Merge", createdBy: "user", creationSource: "web", updatedAt: at, visibility: "inherited" },
  ];
  const client = { callTool: async () => ({ thread: {}, items: linked, nextPosition: null, hasMore: false }) };
  expect((await readLinkedThreadWords(client as never, "env-1", "mcp:thread-1")).map((word) => [word.id, word.answered, word.origin])).toEqual([["m1", "", undefined]]);
});

test("a typed reply pairs with the agent's messages since the user's last word: a card or a question tool earlier in the turn breaks it, an answered card starts the turn", async () => {
  expect(await pairs([typed("m0", "Go"), said("CI is green."), item({ type: "reasoning" }), item({ type: "file_change" }), said(question), typed("m1", "Merge")])).toEqual({ m0: "", m1: question });
  expect(await pairs([said("Should I deploy first?"), card("q1", true), said(question), typed("m1", "Merge")])).toEqual({ m1: question });
  expect(await pairs([said("Should I deploy first?"), item({ type: "command_execution" }), said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
  expect(await pairs([card("q1", false), said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
  expect(await pairs([item({ type: "dynamic_tool", input: { questions: [{ question: "Deploy?" }] } }), said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
  expect(await pairs([item({ type: "dynamic_tool", input: { file_path: "/x" } }), said(question), typed("m1", "Merge")])).toEqual({ m1: question });
  expect(await pairs([said(question), typed("m1", "Merge"), typed("m2", "Merge")])).toEqual({ m1: question, m2: "" });
});

// Review of PR 4, 1: a message typed before the question, then queued or steered in, lands right after it.
test("only a reply that started a turn pairs: a queued or steered one, or one without an intent, pairs nothing", async () => {
  expect(await pairs([said(question), typed("m1", "Merge")])).toEqual({ m1: question });
  for (const inputIntent of ["promoted_queued_to_steer", "steer", "queued_turn", undefined]) {
    const words = await wordsOf([said("Working."), said(question), typed("m1", "Merge", { inputIntent })]);
    expect(words.map((word) => [word.answered, word.origin])).toEqual([["", "steer"]]);
  }
});

// Review of PR 4, 2: a fork shows its parent's items, and a moved thread holds the other machine's.
test("a fork's inherited items are no words and break the pair, and a thread moved here from a linked machine pairs nothing", async () => {
  expect(await pairs([inherited(said(question)), inherited(typed("m1", "Merge"))])).toEqual({});
  expect(await pairs([inherited(said(question)), typed("m2", "Merge")])).toEqual({ m2: "" });
  expect(await pairs([inherited(said("Done.")), said(question), typed("m2", "Merge")])).toEqual({ m2: "" });
  const moved = await wordsOf([said(question), typed("m1", "Merge")], { linkOrigin: { environmentId: "env-1", threadId: "mcp:thread-1" } });
  expect(moved.map((word) => [word.id, word.answered, word.origin])).toEqual([["m1", "", undefined]]);
  const unmarked = await wordsOf([item({ type: "assistant_message", text: question }, null), item({ type: "user_message", createdBy: "user", creationSource: "web", inputIntent: "turn_start", messageId: "m1", text: "Merge" }, null)]);
  expect(unmarked.map((word) => [word.id, word.answered, word.origin])).toEqual([["m1", "", undefined]]);
});

// Review of PR 4, 3: a relay ended the backward scan, so an open question before it went unseen.
test("a relayed or agent message earlier in the turn does not end the scan: an open question or card before it still stops the pair", async () => {
  const relay = typed("r", "Child is done", { createdBy: "agent", creationSource: "mcp" });
  expect(await pairs([said("Should I deploy to production?"), relay, said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
  expect(await pairs([card("c", false), relay, said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
  expect(await pairs([typed("m0", "Go"), said("Working."), relay, said(question), typed("m1", "Merge")])).toEqual({ m0: "", m1: question });
});

// Review of PR 4, 5: raw HTML can hide the question, such as an open comment around it.
test("raw HTML anywhere in the agent's turn, outside a code span, pairs nothing", async () => {
  for (const hidden of [`Type Merge when I may merge main into the branch.\n\n<!--\n${question}`, `<details>\n${question}`, `Done.</p>\n${question}`, `<?x\n${question}`]) {
    expect(await pairs([said(hidden), typed("m1", "Merge")])).toEqual({ m1: "" });
  }
  expect(await pairs([said("Plan."), said(`See \`<b>\`.\n${question}`), typed("m1", "Merge")])).toEqual({ m1: question });
  expect(await pairs([said("```\n<div>\n```"), said(question), typed("m1", "Merge")])).toEqual({ m1: question });
  expect(await pairs([said("<b>Done</b>"), said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
});

test("a plan shown earlier in the turn, or a reply with an attachment, pairs nothing", async () => {
  expect(await pairs([item({ type: "dynamic_tool", toolName: "ExitPlanMode", input: { plan: "1. x" } }), said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
  const attached = await wordsOf([said(question), typed("m1", "Merge", { attachments: [{ type: "image", name: "wait.png" }] })]);
  expect(attached.map((word) => [word.answered, word.origin])).toEqual([["", undefined]]);
});

test("a message typed here carries its origin and the agent's turn before it; a latest-only read gives neither", async () => {
  const words = await wordsOf([typed("m0", "Go"), said("CI is green."), said(question), typed("m1", "Merge")]);
  expect(words.map(({ id, origin, turn }) => ({ id, origin, turn }))).toEqual([{ id: "m0", origin: "turn", turn: "" }, { id: "m1", origin: "turn", turn: `CI is green.\n${question}` }]);
  const long = await wordsOf([said("x".repeat(5000)), typed("m1", "Merge")]);
  expect(long[0]!.turn).toBe(`…${"x".repeat(4000)}`);
});

test("a message from an agent, a server relay or a typed reply on another surface is no word of the user's", async () => {
  const words = await pairs([
    said(question),
    typed("agent", "Merge", { createdBy: "agent", creationSource: "mcp" }),
    typed("agent-web", "Merge", { createdBy: "agent", creationSource: "web" }),
    typed("server", "Merge", { creationSource: "server" }),
    typed("slack", "Merge", { creationSource: "slack" }),
  ]);
  expect(words).toEqual({});
});

test("askedLast keeps the last line only when it holds the message's only question mark, in any script or form, and the message holds no raw HTML", () => {
  expect(askedLast(`CI is green.\n\n${question}\n`)).toBe(question);
  expect(askedLast("Run one more review round? example/product#42")).toBe("Run one more review round? example/product#42");
  for (const earlier of ["Ok?", "Ok?Reply", "Ok？", "Ok؟", "Ok\u037E", "Ok﹖", "Ok︖", "Ok¿", "Ok⸮", "Ok⁇", "Ok‽", "Ok❓", "Ok❔", "Ok&#63;", "Ok&#x3F;", "Ok&quest;", "see /a?b=1"]) {
    expect(askedLast(`${earlier}\n${question}`)).toBe("");
  }
  for (const separator of ["\r\n", "\r", "\u2028", "\u2029", "\u0085", "\v", "\f"]) expect(askedLast(`Ok?${separator}${question}`)).toBe("");
  expect(askedLast(`Ok? ${question}`)).toBe("");
  expect(askedLast(`${question}\nThanks.`)).toBe("");
  expect(askedLast("Merged.")).toBe("");
  for (const markup of ["<!-- x -->", "<br>", "</div>", "<a href=x>"]) expect(askedLast(`${markup}\n${question}`)).toBe("");
  expect(askedLast(`a < b and \`<br>\`\n${question}`)).toBe(question);
});

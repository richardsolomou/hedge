import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLinkedThreadWords, readThreadWords } from "./index.ts";
import { writeT3EventStore } from "./testing.ts";
import { askedAlone, toolCall } from "./typed-reply.ts";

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

// Second review of PR 4, 1: context goes first, through send_to_user or an earlier message; a question there still stops the pair.
test("send_to_user before the question keeps the pair; a question asked through it, a page or unreadable tool input breaks it", async () => {
  const send = (input: unknown, toolName = "mcp__t3-code__send_to_user") => item({ type: "dynamic_tool", toolName, input });
  expect(await pairs([typed("m0", "Go"), send({ message: "CI is green. The gaps are below." }), said(question), typed("m1", "Merge")])).toEqual({ m0: "", m1: question });
  expect(await pairs([send({ message: "CI is green." }, "t3-code.send_to_user"), said("The diff is small."), said(question), typed("m1", "Merge")])).toEqual({ m1: question });
  for (const asking of [
    send({ message: "Deploy to production too?" }), send(JSON.stringify({ message: "Deploy too?" })), send({ server: "t3-code", tool: "send_to_user", arguments: { message: "Deploy too?" } }),
    send({ server: "t3-code", tool: "send_to_user", arguments: JSON.stringify({ message: "Deploy too؟" }) }), send({ html: "<p>Merge my notes?</p>" }, "t3-code.html_render"),
    send({ html: "<p>Notes</p>" }, "t3-code.html_preview"), send("{\"message\": \"cut off at T3's size c"), send({ arguments: "not json" }), send({ label: "Token", reason: "To merge" }, "mcp__t3-code__request_secret"),
  ]) {
    expect(await pairs([asking, said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
  }
  expect(await pairs([said("Should I deploy too?"), said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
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

// Review of PR 4, 5, and its second review: raw HTML, a footnote T3 drops, or stray backticks before <details> hid the
// question while the user saw another one. Now the question must be the agent's whole message, so nothing can hide it.
test("only a message that is the question alone, on one line, without raw HTML or a footnote, pairs; context in an earlier message keeps it", async () => {
  const note = "Say Merge to fold my scratch notes into one file.";
  for (const hidden of [
    `${note}\n\n[^n]: see the notes\n${question}`, `${note} They are fenced with \`\`\` as usual.\n\n<details><summary>Notes</summary>\n\nfenced with \`\`\` too\n\n${question}`,
    `${note}\n\n<!--\n${question}`, `CI is green.\n\n${question}`, `${question}\nThanks.`, `${question} <!-- -->`, `${question.slice(0, -1)} [^n]?`, `<b>${question}</b>`,
  ]) {
    expect(await pairs([said(hidden), typed("m1", "Merge")])).toEqual({ m1: "" });
  }
  expect(await pairs([said(`${note}\n\n[^n]: see\n\n<details>`), said(question), typed("m1", "Merge")])).toEqual({ m1: question });
  expect(await pairs([said(`  ${question}\n`), typed("m1", "Merge")])).toEqual({ m1: question });
});

test("a plan shown earlier in the turn, or a reply with an attachment or a context record, pairs nothing", async () => {
  expect(await pairs([item({ type: "dynamic_tool", toolName: "ExitPlanMode", input: { plan: "1. x" } }), said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
  for (const fields of [{ attachments: [{ type: "image", name: "wait.png" }] }, { context: { records: [{ kind: "response", contextId: "c" }] } }, { context: {} }]) {
    const attached = await wordsOf([said(question), typed("m1", "Merge", fields)]);
    expect(attached.map((word) => [word.answered, word.origin])).toEqual([["", undefined]]);
  }
  expect(await pairs([said(question), typed("m1", "Merge", { attachments: [], context: null })])).toEqual({ m1: question });
});

test("a message typed here carries its origin and the agent's turn before it; a latest-only read gives neither", async () => {
  const words = await wordsOf([typed("m0", "Go"), said("CI is green."), item({ type: "dynamic_tool", toolName: "t3-code.send_to_user", input: { message: "Two files." } }), said(question), typed("m1", "Merge")]);
  expect(words.map(({ id, origin, turn }) => ({ id, origin, turn }))).toEqual([{ id: "m0", origin: "turn", turn: "" }, { id: "m1", origin: "turn", turn: `CI is green.\nTwo files.\n${question}` }]);
  const long = await wordsOf([said("x".repeat(5000)), typed("m1", "Merge")]);
  expect(long[0]!.turn).toBe(`…${"x".repeat(4000)}`);
});

test("a message from an agent, a server relay, a card answer T3 relays as a message, or a typed reply on another surface is no word of the user's", async () => {
  const words = await pairs([
    said(question),
    typed("agent", "Merge", { createdBy: "agent", creationSource: "mcp" }),
    typed("agent-web", "Merge", { createdBy: "agent", creationSource: "web" }),
    typed("server", "Merge", { creationSource: "server" }),
    typed("slack", "Merge", { creationSource: "slack" }),
    typed("async-answer:r-1", "Run one more round for\nexample/product#42", { inputIntent: "steer" }),
    typed("m9", "Merge", { id: "async-answer:r-2" }),
  ]);
  expect(words).toEqual({});
});

test("askedAlone keeps a message only when it is one line that asks, without raw HTML or a footnote", () => {
  expect(askedAlone(` ${question}\n`)).toBe(question);
  expect(askedAlone("Accept the prod-shape gap? example/product#42: Why no sandbox?")).toBe("Accept the prod-shape gap? example/product#42: Why no sandbox?");
  for (const mark of ["？", "؟", "\u037E", "﹖", "&#63;", "&quest;"]) expect(askedAlone(`Ok${mark}`)).toBe(`Ok${mark}`);
  for (const separator of ["\r\n", "\r", "\n", "\u2028", "\u2029", "\u0085", "\v", "\f"]) expect(askedAlone(`Ok.${separator}${question}`)).toBe("");
  expect(askedAlone("Merged.")).toBe("");
  expect(askedAlone("")).toBe("");
  for (const hiding of ["<!-- x -->", "<br>", "</div>", "<a href=x>", "<?x", "<!x", "[^n]", "`<b>`"]) expect(askedAlone(`${question} ${hiding}`)).toBe("");
  expect(askedAlone(`${question} a < b`)).toBe(`${question} a < b`);
});

test("toolCall reads send_to_user's message, nested or as JSON text, and counts a question tool, a page or unreadable input as a prompt", () => {
  expect(toolCall("t3-code.send_to_user", { message: "Hi." })).toEqual({ shows: "Hi." });
  expect(toolCall("x", JSON.stringify({ message: "Hi." }))).toEqual({ shows: "Hi." });
  expect(toolCall("x", { arguments: { message: "Hi." } })).toEqual({ shows: "Hi." });
  expect(toolCall("Read", { file_path: "/x" })).toEqual({});
  expect(toolCall("Read", undefined)).toEqual({});
  for (const [name, input] of [["AskUserQuestion", {}], ["Run ask_question", {}], ["x", { questions: [] }], ["x", { plan: "1" }], ["x", { html: "<p>" }], ["x", "{cut"], ["x", { arguments: "{cut" }], ["x", "\"text\""], ["x", { tool: "html_render" }], ["x", { arguments: { question: "?" } }]] as const) {
    expect(toolCall(name, input)).toEqual({ prompt: true });
  }
});

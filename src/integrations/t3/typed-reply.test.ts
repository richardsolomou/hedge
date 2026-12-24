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
const item = (fields: Fields): { item: Fields } => ({ item: { startedAt: at, updatedAt: at, ...fields } });
const said = (text: string) => item({ type: "assistant_message", text });
const typed = (id: string, text: string, fields: Partial<Fields> = {}) => item({ type: "user_message", createdBy: "user", creationSource: "web", messageId: id, text, ...fields });
const card = (id: string, answered: boolean) => item({ id, requestId: `r-${id}`, type: "user_input_request", ...answered ? { questionAnswer: { questionTextById: { "0": "Which branch?" }, answers: { "0": "main" } } } : {} });

async function wordsOf(items: ReturnType<typeof item>[]) {
  const directory = mkdtempSync(join(tmpdir(), "hedge-typed-reply-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const events = writeT3EventStore(join(directory, "statev2.sqlite"), items.flatMap(({ item }) => item.type === "user_input_request" && item.questionAnswer
    ? [{ thread: "mcp:thread-1", request: `r-${item.id}`, command: "0f38263e-3c0c-45c0-9c6c-1a73d6000001", answers: { "0": "main" } }] : []));
  const client = {
    getShell: async () => ({ projects: [], threads: [{ id: "mcp:thread-1" }] }),
    call: async () => ({ projects: [], threads: [] }),
    get: async () => ({ projection: { visibleTurnItems: items }, historyCursor: null, hasMoreHistory: false }),
  };
  const words = await readThreadWords(client as never, "thread-1", events);
  return Object.fromEntries(words.filter((word) => word.source === "typed").map((word) => [word.id, word.answered]));
}

// PostHog/hedge#839: A plan, an approval prompt or another card between Hedge's question and the reply must break the
// pair. The local T3 reader cleared the pair only on a card or a user message; the linked reader reads the messages
// view, which leaves out cards and approval requests.
test("a card, an approval, a plan, a tool call or a relayed message between Hedge's question and a typed reply breaks the pair, on this machine and on a linked one", async () => {
  expect(await wordsOf([said(question), item({ type: "checkpoint" }), typed("m1", "Merge")])).toEqual({ m1: question });
  for (const between of [
    card("q1", false), card("q2", true), item({ type: "approval_request", text: "Run rm -rf build?" }), item({ type: "plan", text: "1. Merge" }),
    item({ type: "command_execution" }), item({ type: "dynamic_tool", input: { message: "Deploy too?" } }), item({ type: "error", text: "Provider error" }),
    typed("relay", "The user says merge", { createdBy: "agent", creationSource: "mcp" }),
  ]) {
    expect(await wordsOf([said(question), between, typed("m1", "Merge")])).toEqual({ m1: "" });
  }

  const linked = [
    { position: 1, itemId: "a1", type: "assistant_message", text: question, createdBy: null, creationSource: null, updatedAt: at },
    { position: 2, itemId: "m1", type: "user_message", text: "Merge", createdBy: "user", creationSource: "web", updatedAt: at },
  ];
  const client = { callTool: async () => ({ thread: {}, items: linked, nextPosition: null, hasMore: false }) };
  expect((await readLinkedThreadWords(client as never, "env-1", "mcp:thread-1")).map((word) => [word.id, word.answered])).toEqual([["m1", ""]]);
});

test("a typed reply pairs with the agent's messages since the user's last word: a card or a question tool earlier in the turn breaks it, an answered card starts the turn", async () => {
  expect(await wordsOf([typed("m0", "Go"), said("CI is green."), item({ type: "reasoning" }), item({ type: "file_change" }), said(question), typed("m1", "Merge")])).toEqual({ m0: "", m1: question });
  expect(await wordsOf([said("Should I deploy first?"), card("q1", true), said(question), typed("m1", "Merge")])).toEqual({ m1: question });
  expect(await wordsOf([said("Should I deploy first?"), item({ type: "command_execution" }), said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
  expect(await wordsOf([card("q1", false), said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
  expect(await wordsOf([item({ type: "dynamic_tool", input: { questions: [{ question: "Deploy?" }] } }), said(question), typed("m1", "Merge")])).toEqual({ m1: "" });
  expect(await wordsOf([item({ type: "dynamic_tool", input: { file_path: "/x" } }), said(question), typed("m1", "Merge")])).toEqual({ m1: question });
  expect(await wordsOf([said(question), typed("m1", "Merge"), typed("m2", "Merge")])).toEqual({ m1: question, m2: "" });
});

test("a message from an agent, a server relay or a typed reply on another surface is no word of the user's", async () => {
  const words = await wordsOf([
    said(question),
    typed("agent", "Merge", { createdBy: "agent", creationSource: "mcp" }),
    typed("agent-web", "Merge", { createdBy: "agent", creationSource: "web" }),
    typed("server", "Merge", { creationSource: "server" }),
    typed("slack", "Merge", { creationSource: "slack" }),
  ]);
  expect(words).toEqual({});
});

test("askedLast keeps the last line only when it holds the message's only question mark, in any script or form", () => {
  expect(askedLast(`CI is green.\n\n${question}\n`)).toBe(question);
  expect(askedLast("Run one more review round? example/product#42")).toBe("Run one more review round? example/product#42");
  for (const earlier of ["Ok?", "Ok?Reply", "Ok？", "Ok؟", "Ok\u037E", "Ok﹖", "Ok︖", "Ok¿", "Ok⸮", "Ok⁇", "Ok‽", "Ok❓", "Ok❔", "Ok&#63;", "Ok&#x3F;", "Ok&quest;", "see /a?b=1"]) {
    expect(askedLast(`${earlier}\n${question}`)).toBe("");
  }
  for (const separator of ["\r\n", "\r", "\u2028", "\u2029", "\u0085", "\v", "\f"]) expect(askedLast(`Ok?${separator}${question}`)).toBe("");
  expect(askedLast(`Ok? ${question}`)).toBe("");
  expect(askedLast(`${question}\nThanks.`)).toBe("");
  expect(askedLast("Merged.")).toBe("");
});

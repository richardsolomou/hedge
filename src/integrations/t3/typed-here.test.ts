import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readThreadWords, type TurnItem } from "./index.ts";

// A bounded thread as T3 recorded it: the user's first message keeps T3's own fields, and only its text changes.
const captured = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "title-generated.json"), "utf8")) as { thread: Record<string, unknown>; visibleTurnItems: TurnItem[] };

async function wordsOf(items: TurnItem[], thread: Record<string, unknown> | null) {
  const client = {
    getShell: async () => ({ projects: [], threads: [{ id: captured.thread.id }] }), call: async () => ({ projects: [], threads: [] }),
    get: async () => ({ projection: { visibleTurnItems: items, ...thread ? { thread } : {} }, historyCursor: null, hasMoreHistory: false }),
  };
  return readThreadWords(client as never, String(captured.thread.id), "/nonexistent/state.sqlite", false, () => false);
}

test("a message of a captured T3 thread is typed here; inherited, synthetic, attached, in a moved thread or without the thread it is not", async () => {
  const [first] = captured.visibleTurnItems;
  const typed = (change: Partial<TurnItem["item"]> = {}, wrapper: Partial<TurnItem> = {}): TurnItem => ({ ...first!, ...wrapper, item: { ...first!.item, text: "run one more round for #42", ...change } });
  const here = async (items: TurnItem[], thread: Record<string, unknown> | null = captured.thread) => (await wordsOf(items, thread)).map((word) => [word.source, word.here ?? false]);
  expect(first!.visibility).toBe("local");
  expect(await here([typed()])).toEqual([["typed", true]]);
  expect(await here([typed()], { ...captured.thread, linkOrigin: null })).toEqual([["typed", true]]);
  expect(await here([typed({}, { visibility: "inherited" })])).toEqual([["typed", false]]);
  expect(await here([typed({}, { visibility: "synthetic" })])).toEqual([["typed", false]]);
  expect(await here([typed({ attachments: [{ type: "file", name: "plan.md" }] })])).toEqual([["typed", false]]);
  const linkOrigin = { sessionId: "s", label: "laptop" };
  expect(await here([typed()], { ...captured.thread, id: "mcp:launch:1", linkOrigin })).toEqual([["typed", true]]);
  for (const id of ["thread:import:1", undefined]) expect([id, await here([typed()], { ...captured.thread, id, linkOrigin })]).toEqual([id, [["typed", false]]]);
  expect(await here([typed()], null)).toEqual([["typed", false]]);
  expect(await here([typed({ creationSource: "server" })])).toEqual([]);
});

test("a captured message typed right after the agent's finished reply carries that whole reply; an unfinished one, a queued message or a message in between does not", async () => {
  const [first] = captured.visibleTurnItems;
  const reply = captured.visibleTurnItems.find(({ item }) => item.type === "assistant_message")!;
  const later = new Date(Date.parse(reply.item.completedAt!) + 1000).toISOString();
  const next = (change: Partial<TurnItem["item"]> = {}): TurnItem => ({ ...first!, item: { ...first!.item, text: "merge", startedAt: later, updatedAt: later, ...change } });
  const after = async (...items: TurnItem[]) => (await wordsOf(items, captured.thread)).at(-1)!.after;
  expect(reply.item.text).toBeString();
  expect(await after(reply, next())).toBe(reply.item.text!);
  expect(await after(reply, next({ inputIntent: "steer" }))).toBe(reply.item.text!);
  expect(await after(reply, next({ inputIntent: "queued_turn" }))).toBeUndefined();
  expect(await after({ ...reply, item: { ...reply.item, completedAt: null } }, next())).toBeUndefined();
  expect(await after(reply, next({ text: "wait" }), next())).toBeUndefined();
  expect(await after(next())).toBeUndefined();
});

// The one place that pairs a message the user typed with the question it answers. Both T3 readers pair with
// pairTypedReplies, and every recorder runs askedAlone again on what a reader gave it. When the pairing is unsure, the
// reply answers nothing ("").

// Every mark a reader can see as a question: ASCII, full-width, small and vertical forms, Arabic, Greek, Armenian,
// Ethiopic, Spanish, the interrobangs, the emoji, and the HTML entities a Markdown view renders as "?".
const questionMarks = /[?\uFF1F\uFE56\uFE16\u061F\u037E\u055E\u1367\u00BF\u2E2E\u2047\u2048\u2049\u203D\u2E18\u2753\u2754]|&(?:#0*63|#x0*3f|quest);?/giu;
const marksIn = (text: string) => text.match(questionMarks)?.length ?? 0;
const lineBreak = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/u;
// Text that can hide part of a message from the user: raw HTML, such as a comment or <details>, and a footnote, which
// T3 drops when nothing refers to it. A gap reason is the agent's own text, so the question itself may hold either.
const hidesText = (text: string) => /<[A-Za-z!?/]/u.test(text) || text.includes("[^");

/**
 * The agent's whole message, trimmed, when it is one line that asks a question and holds no raw HTML or footnote:
 * then nothing in it can hide from the user. Otherwise "". A recorder compares it with the text Hedge prints.
 */
export function askedAlone(message: string): string {
  const text = message.trim();
  return text !== "" && !lineBreak.test(text) && !hidesText(text) && marksIn(text) > 0 ? text : "";
}

/**
 * One timeline item as a reader sees it. typed: a message the user typed on this machine in this thread, with nothing
 * attached. opensTurn: T3 started a turn with it, rather than queueing or steering it into a running one. userWord:
 * a message of the user's, or a card they answered. prompt: an item that asks the user something or shows them a page.
 * shows: the text a tool call shows the user, such as send_to_user's message.
 */
export type PairItem = { type: string; text?: string | null; typed?: boolean; opensTurn?: boolean; userWord?: boolean; prompt?: boolean; shows?: string };

// Items the backward scan passes: tool work, and messages that did not come from the user, such as a relay.
const quietTypes = new Set(["reasoning", "command_execution", "file_change", "dynamic_tool", "checkpoint", "notification", "subagent", "user_message"]);

/** The agent's messages and what its tools showed since the user's previous word, oldest first, and whether a card, a prompt or an unknown item sits among them. */
function turnBefore(items: PairItem[], index: number) {
  const said: string[] = [];
  let broken = false;
  for (let at = index - 1; at >= 0; at -= 1) {
    const item = items[at]!;
    if (item.userWord) break;
    if (item.prompt) broken = true;
    if (item.type === "assistant_message") { if (item.text) said.unshift(item.text); continue; }
    if (item.shows) said.unshift(item.shows);
    if (!quietTypes.has(item.type)) broken = true;
  }
  return { said, broken };
}

function askedBefore(items: PairItem[], index: number): string {
  if (!items[index]?.opensTurn) return "";
  let at = index - 1;
  while (items[at]?.type === "checkpoint") at -= 1;
  const last = items[at];
  if (last?.type !== "assistant_message" || !last.text) return "";
  // The whole turn, the question too, may hold no prompt; the messages before the question hold no question mark.
  const { said, broken } = turnBefore(items, index);
  return broken || said.slice(0, -1).some((text) => marksIn(text) > 0) ? "" : askedAlone(last.text);
}

/**
 * For each typed item, the question it answers: the agent's message right before it (a turn's checkpoint aside), when
 * the reply started a turn and that message is a question alone on one line (askedAlone). Context comes first, in an
 * earlier message or through send_to_user. A question mark in any of them, a queued or steered reply, a card, an
 * approval, a plan, a page, a relayed message or any other item between breaks the pair, and so does a card or a
 * question tool anywhere in the turn. A relay earlier in the turn does not end it: the scan goes on to the user's own
 * previous word. A reader that cannot see every item (seesEveryItem false) pairs nothing.
 */
export const pairTypedReplies = (items: PairItem[], seesEveryItem: boolean): string[] =>
  items.map((item, index) => item.typed && seesEveryItem ? askedBefore(items, index) : "");

/** For each typed item, the agent's messages since the user's previous word, whatever the pairing found. */
export const turnsBefore = (items: PairItem[]): string[] => items.map((item, index) => item.typed ? turnBefore(items, index).said.join("\n") : "");

// Tools that ask the user or show them a page: a question card, a plan, a secret card, an HTML page.
const askingTools = /ask_?question|AskUserQuestion|ExitPlanMode|request_secret|html_(?:preview|render)/i;
const askingKeys = ["questions", "question", "plan", "html"];
const parsed = (input: unknown): unknown => {
  if (typeof input !== "string") return input;
  try { return JSON.parse(input) as unknown; } catch { return undefined; }
};

/**
 * What a tool call means to the pairing: prompt when it asks the user something or shows them a page, shows with the
 * message it shows them, such as send_to_user's, and nothing for other tools. Input that T3 gives as text it cannot read
 * as JSON, such as one past its size cap, counts as a prompt. Input nested under arguments counts too.
 */
export function toolCall(toolName: unknown, input: unknown): { prompt?: true; shows?: string } {
  const readable = (value: unknown, layer: unknown) => value === undefined || typeof layer === "object";
  const outer = parsed(input);
  const nested = (outer as { arguments?: unknown } | null | undefined)?.arguments;
  const inner = parsed(nested);
  if (!readable(input, outer) || !readable(nested, inner)) return { prompt: true };
  const layers = [outer, inner].filter((layer): layer is Record<string, unknown> => typeof layer === "object" && layer !== null);
  if ((typeof toolName === "string" && askingTools.test(toolName)) || layers.some((layer) => askingKeys.some((key) => Object.hasOwn(layer, key)))) return { prompt: true };
  if (layers.some((layer) => typeof layer.tool === "string" && askingTools.test(layer.tool))) return { prompt: true };
  const shows = layers.flatMap((layer) => Object.hasOwn(layer, "message") ? [typeof layer.message === "string" ? layer.message : JSON.stringify(layer.message)] : []);
  return shows.length ? { shows: shows.join("\n") } : {};
}

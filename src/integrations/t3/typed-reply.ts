// The one place that pairs a message the user typed with the question it answers. Both T3 readers pair with
// pairTypedReplies, and every recorder runs askedLast again on what a reader gave it. When the pairing is unsure, the
// reply answers nothing ("").

// Every mark a reader can see as a question: ASCII, full-width, small and vertical forms, Arabic, Greek, Armenian,
// Ethiopic, Spanish, the interrobangs, the emoji, and the HTML entities a Markdown view renders as "?".
const questionMarks = /[?\uFF1F\uFE56\uFE16\u061F\u037E\u055E\u1367\u00BF\u2E2E\u2047\u2048\u2049\u203D\u2E18\u2753\u2754]|&(?:#0*63|#x0*3f|quest);?/giu;
const marksIn = (text: string) => text.match(questionMarks)?.length ?? 0;
const lineBreak = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/u;

/** The last line of a message, when it holds the message's only question mark. Otherwise "". */
export function askedLast(message: string): string {
  const lines = message.split(lineBreak).map((line) => line.trim()).filter(Boolean);
  const last = lines.at(-1) ?? "";
  return marksIn(last) === 1 && lines.slice(0, -1).every((line) => marksIn(line) === 0) ? last : "";
}

/** One timeline item as a reader sees it. userWord: a message in the user's turn, or a card the user answered. prompt: an item that asks the user something. */
export type PairItem = { type: string; text?: string | null; typed?: boolean; userWord?: boolean; prompt?: boolean };

const quietTypes = new Set(["reasoning", "command_execution", "file_change", "dynamic_tool", "checkpoint", "notification", "subagent"]);

function askedBefore(items: PairItem[], index: number): string {
  let at = index - 1;
  while (items[at]?.type === "checkpoint") at -= 1;
  if (items[at]?.type !== "assistant_message" || !items[at]?.text) return "";
  const said: string[] = [];
  for (; at >= 0; at -= 1) {
    const item = items[at]!;
    if (item.userWord) break;
    if (item.type === "assistant_message") { if (item.text) said.unshift(item.text); continue; }
    if (item.prompt || !quietTypes.has(item.type)) return "";
  }
  return askedLast(said.join("\n"));
}

/**
 * For each typed item, the question it answers: the last line of the agent's messages since the user's previous word,
 * when an agent message comes right before the reply (a turn's checkpoint aside) and that line holds the turn's only
 * question mark. A card, an approval, a plan, a relayed message or any other item between breaks the pair, and so does
 * a card or a question tool earlier in the turn. A reader that cannot see every item (seesEveryItem false) pairs nothing.
 */
export const pairTypedReplies = (items: PairItem[], seesEveryItem: boolean): string[] =>
  items.map((item, index) => item.typed && seesEveryItem ? askedBefore(items, index) : "");

/** A tool call whose input asks the user a question or shows them a message, such as ask_question or send_to_user. */
export const asksUser = (input: unknown) => typeof input === "object" && input !== null && ["questions", "question", "message"].some((key) => Object.hasOwn(input, key));

// The one place that pairs a message the user typed with the question it answers. Both T3 readers pair with
// pairTypedReplies, and every recorder runs askedLast again on what a reader gave it. When the pairing is unsure, the
// reply answers nothing ("").

// Every mark a reader can see as a question: ASCII, full-width, small and vertical forms, Arabic, Greek, Armenian,
// Ethiopic, Spanish, the interrobangs, the emoji, and the HTML entities a Markdown view renders as "?".
const questionMarks = /[?\uFF1F\uFE56\uFE16\u061F\u037E\u055E\u1367\u00BF\u2E2E\u2047\u2048\u2049\u203D\u2E18\u2753\u2754]|&(?:#0*63|#x0*3f|quest);?/giu;
const marksIn = (text: string) => text.match(questionMarks)?.length ?? 0;
const lineBreak = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/u;
// Raw HTML outside a code span can hide text from the user, such as an open comment around the question.
const codeSpans = /```[\s\S]*?```|`[^`\n]*`/gu;
const holdsMarkup = (text: string) => /<[A-Za-z!?/]/u.test(text.replace(codeSpans, ""));

/** The last line of a message, when it holds the message's only question mark and the message holds no raw HTML. Otherwise "". */
export function askedLast(message: string): string {
  if (holdsMarkup(message)) return "";
  const lines = message.split(lineBreak).map((line) => line.trim()).filter(Boolean);
  const last = lines.at(-1) ?? "";
  return marksIn(last) === 1 && lines.slice(0, -1).every((line) => marksIn(line) === 0) ? last : "";
}

/**
 * One timeline item as a reader sees it. typed: a message the user typed on this machine in this thread, with nothing
 * attached. opensTurn: T3 started a turn with it, rather than queueing or steering it into a running one. userWord:
 * a message of the user's, or a card they answered. prompt: an item that asks the user something.
 */
export type PairItem = { type: string; text?: string | null; typed?: boolean; opensTurn?: boolean; userWord?: boolean; prompt?: boolean };

// Items the backward scan passes: tool work, and messages that did not come from the user, such as a relay.
const quietTypes = new Set(["reasoning", "command_execution", "file_change", "dynamic_tool", "checkpoint", "notification", "subagent", "user_message"]);

/** The agent's messages since the user's previous word, and whether a card, a prompt or an unknown item sits among them. */
function turnBefore(items: PairItem[], index: number) {
  const said: string[] = [];
  let broken = false;
  for (let at = index - 1; at >= 0; at -= 1) {
    const item = items[at]!;
    if (item.userWord) break;
    if (item.prompt) broken = true;
    if (item.type === "assistant_message") { if (item.text) said.unshift(item.text); continue; }
    if (!quietTypes.has(item.type)) broken = true;
  }
  return { said: said.join("\n"), broken };
}

function askedBefore(items: PairItem[], index: number): string {
  if (!items[index]?.opensTurn) return "";
  let at = index - 1;
  while (items[at]?.type === "checkpoint") at -= 1;
  if (items[at]?.type !== "assistant_message" || !items[at]?.text) return "";
  const { said, broken } = turnBefore(items, index);
  return broken ? "" : askedLast(said);
}

/**
 * For each typed item, the question it answers: the last line of the agent's messages since the user's previous word,
 * when the reply started a turn, an agent message comes right before it (a turn's checkpoint aside), and that line
 * holds the turn's only question mark. A queued or steered reply, a card, an approval, a plan, a relayed message or any
 * other item between breaks the pair, and so does a card or a question tool anywhere in the turn. A relay earlier in
 * the turn does not end it: the scan goes on to the user's own previous word. A reader that cannot see every item
 * (seesEveryItem false) pairs nothing.
 */
export const pairTypedReplies = (items: PairItem[], seesEveryItem: boolean): string[] =>
  items.map((item, index) => item.typed && seesEveryItem ? askedBefore(items, index) : "");

/** For each typed item, the agent's messages since the user's previous word, whatever the pairing found. */
export const turnsBefore = (items: PairItem[]): string[] => items.map((item, index) => item.typed ? turnBefore(items, index).said : "");

/** A tool call whose input asks the user a question, shows them a message or a plan, such as ask_question, send_to_user or ExitPlanMode. */
export const asksUser = (input: unknown) => typeof input === "object" && input !== null && ["questions", "question", "message", "plan"].some((key) => Object.hasOwn(input, key));

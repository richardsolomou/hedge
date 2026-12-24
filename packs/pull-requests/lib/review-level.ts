import { cardLabel, levelCardIn, typedChoice } from "./pr-card.ts";
import { optionalStringSetting } from "../../base/lib/settings.ts";
import { isProductionFile } from "./proof-checkout.ts";
import { covers, live, refText, riskCalloutOf, tierOf, type DecisionState, type PrRef } from "./decision-ledger.ts";

export const levels = ["low", "medium", "high"] as const;
export type Level = (typeof levels)[number];
export type Pin = { level: Level; source: string; user?: true; danger?: true };
export type ReviewLevel = (Pin & { pinned?: boolean }) | { ungraded: string };
export type ReadLimits = { level: Level; danger?: true };

export const readCaps: Record<Level, number> = { low: 2, medium: 3, high: 4 };
export const levelLenses: Record<Level, string[]> = {
  low: ["correctness:other", "risk:other"],
  medium: ["correctness:other", "risk:other", "fresh-eyes:same"],
  high: ["fresh-eyes", "correctness", "risk", "security"],
};

export const antiOverengineeringLens = "anti-overengineering";
export const antiOverengineeringLines = 400;
export const splitHintLines = 300;
export const antiOverengineeringSetting = "pull-requests.antiOverengineering";

export const lensesOf = (level: Level, env: Record<string, string | undefined>, addedLines?: number) =>
  optionalStringSetting(antiOverengineeringSetting, env) !== "off" && addedLines !== undefined && addedLines >= antiOverengineeringLines
    ? [...levelLenses[level], antiOverengineeringLens]
    : levelLenses[level];

const rebloated = (floor: number, current: number) => current - floor >= 50 && current > floor * 1.25;

export function rebloatWarning(priorAdded: number[], current: number) {
  let peak = 0;
  let trimmedFrom: number | undefined;
  let floor: number | undefined;
  for (const lines of priorAdded) {
    if (floor !== undefined && rebloated(floor, lines)) {
      peak = lines;
      trimmedFrom = undefined;
      floor = undefined;
      continue;
    }
    if (lines > peak) peak = lines;
    if (peak - lines >= 100 && lines <= peak * 0.75 && (floor === undefined || lines < floor)) {
      floor = lines;
      trimmedFrom = peak;
    }
  }
  if (floor !== undefined && trimmedFrom !== undefined && rebloated(floor, current)) {
    return `note: PR grew from ${floor} added lines (trimmed from ${trimmedFrom}) back to ${current}; check for re-bloat before merging.`;
  }
  return undefined;
}

export const capOf = ({ level, danger }: ReadLimits) => readCaps[level] + (danger ? 1 : 0);

export const dangerWords = /guard|scrub|redact|sanit|pars|auth|permission|secret|token|send|delete|purge/i;

export function criticalGlobs(list: string) {
  const blocks: string[] = [];
  Bun.markdown.render(list, { code: (text: string) => { blocks.push(text); return ""; } });
  return blocks.flatMap((block) => block.split("\n").map((line) => line.trim()).filter(Boolean));
}

export function dangerOf(paths: string[], list: string | undefined) {
  const globs = list === undefined ? [] : criticalGlobs(list).map((glob) => new Bun.Glob(glob));
  return paths.some((path) => isProductionFile(path) && path.split("/").some((segment) => dangerWords.test(segment)) || globs.some((glob) => glob.match(path)));
}

export function levelName(value: string | undefined): Level {
  if (!(levels as readonly (string | undefined)[]).includes(value)) throw new Error(`Name the level: ${levels.join(", ")}, not ${value ?? "nothing"}`);
  return value as Level;
}

const calloutMarkup = /`{3,}|~{3,}|<!--/;
const tierLabel = /^[\s>*-]*Tier\**:/i;
const declaration = /^ {0,3}(?:> ?)?(?:\p{Extended_Pictographic}\uFE0F? ?)?\*\*Merge risk: (?<grade>low|medium|high|none)(?<note>[^*]*)\*\*(?<rest>.*)$/iu;
const gradeWord = /(?<![\w-])(?:low|medium|high|none)(?![\w-])/i;
const plainNote = (note: string) => note === "" || /^(?:[.,](?: |$)| \()/u.test(note);
const plainRest = (rest: string, note: string) => rest === "" || /^(?:[.,;]?(?: · |: | \()|[.,;](?: |$))/u.test(rest) || (note.endsWith(".") && rest.startsWith(" "));

export function gradeOf(callout: string) {
  const first = callout.split("\n").find((line) => line.trim() !== "");
  const declared = first === undefined ? undefined : declaration.exec(first.trimEnd())?.groups;
  return declared && plainNote(declared.note!) && plainRest(declared.rest!, declared.note!) && !gradeWord.test(declared.note! + declared.rest!) ? declared.grade!.toLowerCase() : undefined;
}

export function derivedLevel(body: string | undefined): ReviewLevel {
  if (body === undefined) return { ungraded: "the PR body cannot be read" };
  const callout = riskCalloutOf(body);
  if (callout === undefined) return { ungraded: "the PR body has no merge-risk callout" };
  if (calloutMarkup.test(callout)) return { ungraded: "the merge-risk callout holds a code fence or an HTML comment; take them out" };
  if (callout.split("\n").filter((line) => tierLabel.test(line)).length > 1) return { ungraded: "the merge-risk callout has more than one Tier line; keep only the real one" };
  const grade = gradeOf(callout);
  const tier = tierOf(body);
  const missing = [...grade ? [] : ["grade"], ...tier === "ungraded" ? ["Tier line"] : []];
  if (missing.length) return { ungraded: `the merge-risk callout has no ${missing.join(" and no ")}` };
  const level = grade === "high" || tier === "critical" ? "high" : ["low", "none"].includes(grade!) && tier === "non-critical" ? "low" : "medium";
  return { level, source: `derived: merge-risk grade ${grade}, Tier ${tier}` };
}

export const levelQuestion = (ref: PrRef) => `Which review level does ${refText(ref)} get?`;

export const levelPrompt = (ref: PrRef) => `Which review level does ${cardLabel(ref)} get?`;

const asksLevel = (decision: DecisionState, ref: PrRef) => decision.question.toLowerCase() === levelQuestion(ref).toLowerCase();

export const answeredLevel = (answer: string) => /^(?:(low|medium|high)|\d{4}-\d{2}-\d{2} "(low|medium|high)")$/.exec(answer.trim())?.slice(1).find(Boolean) as Level | undefined;

export function levelCardChoice(question: string, choice: string, ref: PrRef, typed = false) {
  const card = levelCardIn(question, ref);
  if (!card) throw new Error(`The user answered "${question}", not the level card. Ask "${levelPrompt(ref)}" with the options low, medium and high, with the PR as owner/repo#n, a Markdown link or its URL${typed ? `; a typed level counts only right after your message that is that question alone` : ""}`);
  // A typed level answers only the text Hedge prints, with or without the head ending, so nothing in the question can hide.
  if (typed && ![levelPrompt(ref), levelPrompt(ref).replace(/\?$/, ` for the whole PR (current head ${card.head})?`)].includes(question)) throw new Error(`The user typed a level after "${question}". A typed level counts only right after your message that is "${levelPrompt(ref)}" alone, word for word, or that question ending "get for the whole PR (current head <full SHA>)?". Ask the level card with your question tool, or send any context first and end your turn with the question alone`);
  const level = (typed ? typedChoice(choice, [...levels]) : /^(low|medium|high)(?: \(recommended\))?$/i.exec(choice.trim())?.[1]?.toLowerCase()) as Level | undefined;
  if (!level) throw new Error(`The user chose "${choice}", which names no level. Ask the level card with the options low, medium and high`);
  return { level, head: card.head };
}

export const levelDecisionOf = (decisions: DecisionState[], ref: PrRef) => decisions.filter((decision) => live(decision) && decision.class === "review" && asksLevel(decision, ref) && covers(decision, ref) && answeredLevel(decision.answer)).at(-1);

const setLevelOf = (decisions: DecisionState[], ref: PrRef): ReviewLevel | undefined => {
  const set = levelDecisionOf(decisions, ref);
  return set && { level: answeredLevel(set.answer)!, source: `set by ${set.mark} on ${set.at.slice(0, 10)}: ${set.reason ?? set.question}`, ...set.mark === "🤖" ? {} : { user: true as const } };
};

export function reviewLevel(body: string | undefined, decisions: DecisionState[], ref: PrRef): ReviewLevel {
  const derived = derivedLevel(body);
  return "ungraded" in derived ? derived : setLevelOf(decisions, ref) ?? derived;
}

const setByUser = (pin: Pin) => pin.user === true || /^set by (?:👤|👍) /u.test(pin.source);

export function effectiveLevel(body: string | undefined, decisions: DecisionState[] | undefined, ref: PrRef, pin: Pin | undefined): ReviewLevel | undefined {
  const derived = derivedLevel(body);
  if ("ungraded" in derived) return derived;
  if (pin) return { level: pin.level, source: pin.source, ...setByUser(pin) ? { user: true as const } : {}, ...pin.danger ? { danger: true as const } : {}, pinned: true };
  return decisions && reviewLevel(body, decisions, ref);
}

export const isPin = (value: unknown): value is Pin => typeof value === "object" && value !== null && (levels as readonly unknown[]).includes((value as Pin).level) && typeof (value as Pin).source === "string";

export const levelLine = (reading: ReviewLevel) => "ungraded" in reading ? `Review level: ungraded: ${reading.ungraded}` : `Review level: ${reading.level}${reading.danger ? " with a danger read" : ""} (${reading.source}${reading.pinned ? ", pinned at the PR's first read" : ""})`;

export const levelValue = (reading: ReviewLevel) => "ungraded" in reading ? "ungraded" : reading.level;

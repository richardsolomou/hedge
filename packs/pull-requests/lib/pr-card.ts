import { answeredCap, askedLast } from "../../base/lib/t3/index.ts";
import { normalized, prLink, refText, type PrRef } from "./decision-ledger.ts";

export const cardLabel = (ref: PrRef) => /_.*_/.test(ref.repository) && /(?<![a-z0-9])_|_(?![a-z0-9])/i.test(ref.repository)
  ? "`" + refText(ref) + "`" : refText(ref);

const prToken = "§";
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const validRef = ({ repository, pr }: PrRef) => Number.isSafeInteger(pr) && pr > 0 && !repository.split("/").some((part) => part === "." || part === "..");

export const namedPrs = (question: string) => [...question.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)|(?<![\w./-])([\w.-]+\/[\w.-]+)#(\d+)/gi)]
  .map((match) => ({ repository: (match[1] ?? match[3])!, pr: Number(match[2] ?? match[4]) }));

export const onePr = (question: string): PrRef | undefined => {
  const refs = namedPrs(question);
  return new Set(refs.map((ref) => refText(ref).toLowerCase())).size === 1 ? refs[0] : undefined;
};

export function cardText(question: string, ref: PrRef): string {
  if (question.length >= answeredCap || !/^[\t\r\n -~]+$/.test(question) || !validRef(ref)) return "";
  const url = escaped(`https://github.com/${ref.repository}/pull/${ref.pr}`.toLowerCase());
  const labels = escaped(cardLabel(ref).toLowerCase());
  return question.replace(/\s+/g, " ").trim().toLowerCase()
    .replace(new RegExp(`\\[(?:${labels})\\]\\(${url}\\)`, "g"), prToken)
    .replace(new RegExp(`(?<![\\w/(\\[])${url}(?![\\w/#])`, "g"), prToken)
    .replace(new RegExp(`(?<![\\w./#\\[-])(?:${labels})(?![\\w-])`, "g"), prToken)
    .replace(/[\s?.!]+$/, "");
}

const sha = "([0-9a-f]{40})";
const heldItem = "d-[a-z0-9]+(?: for [a-z-]+(?:/[a-z-]+)*)?";
const gapRef = "[a-z][a-z-]* \\([0-9a-f]{16}\\)";
const mergeGrammar = new RegExp(`^(?:(?:should|shall|can|may) (?:i|we) |ready to )?merge (?:(?:the )?(?:pr|pull request) )?${prToken} at (?:(?:its |the )?head )?${sha}`
  + `(?:\\? an agent accepted (${heldItem}(?:, ${heldItem})*))?(?:[?.] it accepts the (${gapRef}(?: and ${gapRef})*) gaps?)?$`);
const levelGrammar = new RegExp(`^(?:which|what) review level (?:does|should) ${prToken} get(?: for the whole pr \\(current head ${sha}\\))?$`);
const kind = "[a-z][a-z-]*";
const roundGrammar = (typed: boolean) => new RegExp(`^run one more review round\\? ${prToken}${typed ? "" : "(?:: .*)?"}$`);
const typedGapGrammar = new RegExp(`^accept the (${kind}(?: and ${kind})*) gaps?\\? ${prToken}$`);

export type MergeCard = { head: string; held: string[]; gapRefs: string[]; gapKinds: string[] };

export function storedCard(question: string, ref: PrRef) {
  const label = cardLabel(ref);
  const text = label === refText(ref) ? question : question.replace(new RegExp(escaped(prLink(ref)), "i"), prLink(ref, label));
  return mergeCardIn(text, ref);
}

export function mergeCardIn(question: string, ref: PrRef): MergeCard | undefined {
  const match = mergeGrammar.exec(cardText(question, ref));
  if (!match) return undefined;
  const gapRefs = match[3]?.split(" and ") ?? [];
  return { head: match[1]!, held: match[2]?.split(", ") ?? [], gapRefs, gapKinds: gapRefs.map((ref) => ref.split(" ")[0]!) };
}

export const levelCardIn = (question: string, ref: PrRef) => {
  const match = levelGrammar.exec(cardText(question, ref));
  return match ? { head: match[1] } : undefined;
};

const namesAnotherPr = (text: string) => /#\d|\/pull\/\d/.test(text);
const onlyThisPr = (question: string, ref: PrRef) => {
  const text = cardText(question, ref);
  return namesAnotherPr(text) ? "" : text;
};

export const isRoundCardFor = (question: string, ref: PrRef, typed = false) => roundGrammar(typed).test(onlyThisPr(question, ref));

/** The gap kinds of the question a typed reply may accept: "Accept the <kind> gap? <PR>", with nothing after the PR. */
export const typedGapKinds = (question: string, ref: PrRef) => typedGapGrammar.exec(onlyThisPr(question, ref))?.[1]?.split(" and ");

/** Whether a typed reply's question is one of Hedge's questions for this one PR: a merge, gap, round or level question. */
export const asksHedgeQuestion = (message: string, ref: PrRef) => {
  const question = askedLast(message);
  return question !== "" && (mergeCardIn(question, ref) !== undefined || typedGapKinds(question, ref) !== undefined || isRoundCardFor(question, ref, true) || levelCardIn(question, ref) !== undefined);
};

const quoteMarks = /["'`\u2018\u2019\u201A\u201B\u201C\u201D\u201E\u201F\u00AB\u00BB\u2039\u203A\u300C-\u300F\uFF02\uFF07]/u;

/** A typed reply in lower case with single spaces and without one final "." or "!", or undefined when it is not plain ASCII, is quoted or is a block quote. */
export function typedWords(text: string): string | undefined {
  const reply = text.trim();
  if (!/^[\x20-\x7e]+$/.test(reply) || quoteMarks.test(reply) || reply.startsWith(">")) return undefined;
  return reply.replace(/[.!]$/, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * The option a typed reply chooses, in the option's own words, or undefined. The reply is the whole option in plain
 * ASCII, any case and spacing, with at most one final "." or "!"; "yes" counts only where yes is given. A quoted reply,
 * a block quote and any other words count as nothing.
 */
export function typedChoice(text: string, options: string[], yes?: string): string | undefined {
  const words = typedWords(text);
  if (words === undefined) return undefined;
  if (yes !== undefined && words === "yes") return yes;
  return options.find((option) => option.toLowerCase() === words);
}

export const choseOption = (option: string, words: string) => [option, `${option} (Recommended)`].map(normalized).includes(normalized(words));

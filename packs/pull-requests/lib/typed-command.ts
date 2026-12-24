import type { PrRef } from "./decision-ledger.ts";
import type { Mode } from "./mode.ts";

export type TypedPr = { repository?: string; pr: number };
/** The PRs the command names; none for "merge" or "ship it", and then many says that it means more than one. */
export type TypedMerge = { prs: TypedPr[]; many?: "both" | "all" };

const opening = /^(?:(?:ok|okay|yes|yep|yeah|sure|great|lgtm|looks good)(?:,? and |, ?| ))+/;
/** The whole message, without its opening, its outer "please" and one ending full stop. Quotes, Markdown and other punctuation stay, so they match no command. */
const command = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase().replace(/\.$/, "").replace(opening, "").replace(/^please /, "").replace(/,? please$/, "");
// The agent merges only once it is satisfied and the gate passes, so these add no condition of their own.
const ending = /,? (?:(?:when|once) (?:happy|ready|rdy|done|green)|if (?:ur|u r|you['’]?re|you are) happy(?: with it)?)$/;

/** The mode that a message switches to when the switch is all it says. */
export function typedMode(text: string): Mode | undefined {
  const name = "(supervised|auto|full)";
  const match = new RegExp(`^(?:(?:switch to |go )?(?:mode ${name}|${name} mode|[$/]mode-${name})|switch mode (?:to )?${name})$`).exec(command(text));
  return match?.slice(1).find(Boolean) as Mode | undefined;
}

const slug = "[\\w.-]+/[\\w.-]+";
// T3 stores a pasted PR URL as [owner/repo#n](URL). Its label must name the PR of its URL.
const link = `\\[(${slug})#([1-9]\\d*)\\]\\(https://github\\.com/(${slug})/pull/([1-9]\\d*)/?\\)`;
const onePr = `(?:${link}|https://github\\.com/(${slug})/pull/([1-9]\\d*)/?|(?:(${slug})?#)?([1-9]\\d*))`;
const mergeList = new RegExp(`^(?:merge|ship) (${onePr}(?:(?:, and |, ?| and | )${onePr})*)$`);

/** What a message merges when a merge command is all it says. */
export function typedMerge(text: string): TypedMerge | undefined {
  const whole = command(text);
  const said = whole.replace(ending, "");
  // "ship" alone is no command, but "ship when happy" is.
  const loose = /^(?:merge|(?:merge|ship) (it|them|em|both|all))$/.exec(said === "ship" && said !== whole ? "ship it" : said);
  if (loose) return { prs: [], ...loose[1] === "both" ? { many: "both" } : loose[1] && loose[1] !== "it" ? { many: "all" } : {} };
  const list = mergeList.exec(said)?.[1];
  if (list === undefined) return undefined;
  const named = [...list.matchAll(new RegExp(onePr, "g"))];
  if (named.some(([, label, labelPr, target, targetPr]) => label !== target || labelPr !== targetPr)) return undefined;
  return { prs: named.map((match) => {
    const repository = match[3] ?? match[5] ?? match[7];
    return { ...repository ? { repository } : {}, pr: Number(match[4] ?? match[6] ?? match[8]) };
  }) };
}

/** The user's own text in a ledger row, stored as <date> "<text>". */
export const typedIn = (answer: string) => /^\d{4}-\d{2}-\d{2} "([^"]*)"$/.exec(answer)?.[1] ?? "";

export const notTypedHere = (words: string, ask: string) => new Error(`"${words}" is a message the user typed that counts only as one they typed in this thread on this machine, with nothing attached, not one relayed, delegated, scheduled, inherited or moved here. ${ask}`);

/** A number in the agent's message. sure: it is shown and written as a PR, not only a number that could be one. */
type Name = { repository?: string; repo?: string; pr: number; sure: boolean };

// Marks in the rendered text: a PR link, a refusal, text the user does not see until they act, and the edge of a block. A line break inside a block is no edge.
const [linkStart, linkEnd, refuse, hide, show, less, edge] = ["\u0001", "\u0002", "\u0003", "\u0004", "\u0005", "\u0006", "\u0007"];
const prUrl = new RegExp(`^https?://(?:www\\.)?github\\.com/(${slug})/(?:pull|issues)/(\\d+)(?![\\w])`, "i");
const line = (text: string) => `${edge}${text}${edge}`;
const shield = (text: string) => text.replaceAll("<", less!);

function shownLink(label: string, { href }: { href: string }) {
  const [, repository, pr] = prUrl.exec(href) ?? [];
  if (!pr) return `${label}${/^https?:/i.test(href) ? `${hide} ${href} ${show}` : ""}`;
  const rest = label.replace(/(?:([\w.-]+\/)?[\w.-]+)?#(\d+)/g, (name, owner, number) => number === pr && (!owner || name.toLowerCase() === `${repository}#${pr}`.toLowerCase()) ? "" : refuse!);
  return ` ${linkStart}${repository}#${pr}${linkEnd} ${rest.replace(new RegExp(`(?<!\\d)${pr}(?!\\d)`, "g"), "")}`;
}

const hiding = new Set("script style template title textarea iframe noscript select option optgroup datalist object embed audio video canvas svg math dialog head noembed noframes xmp plaintext listing progress meter button input rp".split(" "));
function shownTag(_: string, closes: string, name: string, attributes: string) {
  if (attributes.replace("/", "").trim() || hiding.has(name.toLowerCase())) return refuse!;
  return name.toLowerCase() === "details" ? closes ? show! : hide! : "";
}

const names = new RegExp(`${linkStart}(${slug})#(\\d+)${linkEnd}|https?://(?:www\\.)?github\\.com/(${slug})/(?:pull|issues)/(\\d+)(?!\\w)|(?<![\\w./-])(?:(${slug})|([\\w.-]+))?#(\\d+)(?!\\w)|(?<![a-z0-9_])(?:prs?)?(\\d{1,6})(?![a-z0-9_])`, "gi");
const namesIn = (text: string, shown: boolean): Name[] => [...text.matchAll(names)].map((match) => {
  const repository = match[1] ?? match[3] ?? match[5];
  return { ...repository ? { repository } : match[6] ? { repo: match[6] } : {}, pr: Number(match[2] ?? match[4] ?? match[7] ?? match[8]), sure: shown && match[8] === undefined };
}).filter(({ pr }) => pr > 0);

/** Every number the message holds, for the whole message and for its last block. Undefined when the user may have read something else than Hedge can. */
export function numbersIn(message: string): { whole: Name[]; last: Name[] } | undefined {
  if (/[\u0000-\u0008]|\[\^[^\]]+\]/.test(message)) return undefined;
  const text = Bun.markdown.render(message, {
    link: shownLink, image: (alt) => `${hide} ${alt} ${show}`, codespan: shield, code: (code) => line(shield(code)),
    paragraph: line, heading: line, listItem: line, tr: line, td: (cell) => ` ${cell} `, th: (cell) => ` ${cell} `, html: line,
  }).replace(/<(\/?)([a-z][\w-]*)([^>]*)>/gi, shownTag);
  if (/<[!?]/.test(text) || text.includes(refuse!)) return undefined;
  const lines = [{ shown: "", hidden: "" }];
  let depth = 0;
  for (const char of text) {
    if (char === hide || char === show) depth += char === hide ? 1 : -1;
    if (depth < 0) return undefined;
    if (char === edge) lines.push({ shown: "", hidden: "" });
    else lines.at(-1)![depth ? "hidden" : "shown"] += char;
  }
  if (depth) return undefined;
  const all = lines.map(({ shown, hidden }) => ({ filled: shown.replace(/[\u0000-\u0008]/g, "").trim() !== "", names: [...namesIn(shown, true), ...namesIn(hidden, false)] }));
  return { whole: all.flatMap((one) => one.names), last: all.findLast(({ filled }) => filled)?.names ?? [] };
}

/** What GitHub says of a number: "none" when it is no PR. A ref it cannot read is missing from the answer. */
export type PullState = { createdAt: string; closedAt?: string; head: string } | "none";
export type ReadPulls = (refs: PrRef[]) => Promise<Map<string, PullState>>;
export const pullKey = ({ repository, pr }: PrRef) => `${repository}#${pr}`.toLowerCase();

/**
 * The PRs that a command without a number means, from the agent's message that the user had on screen when they typed it:
 * the PRs it names that were open then. A number that is written as no PR counts against it when it is an open PR too.
 */
export async function meantPrs(message: string | undefined, many: TypedMerge["many"], typedAt: number, checkout: string | undefined, read: ReadPulls): Promise<{ prs: string[] } | { why: string }> {
  if (message === undefined) return { why: "no finished message of yours was on screen right before it" };
  const found = numbersIn(message);
  if (!found) return { why: "your last message before it holds a comment, a footnote, a tag or a link label that can hide or change what the user read" };
  const named = found.whole.filter(({ sure }) => sure);
  if (!named.length) return { why: "your last message before it names no PR" };
  const repositories = [...new Set([...checkout ? [checkout] : [], ...named.flatMap(({ repository }) => repository ?? [])].map((name) => name.toLowerCase()))];
  // A number without its repository is the PR that the message names in full by that number, else one in any repository in play.
  const refsOf = ({ repository, repo, pr }: Name): PrRef[] => {
    if (repository) return [{ repository, pr }];
    const inPlay = repo ? repositories.filter((name) => name.endsWith(`/${repo.toLowerCase()}`)) : repositories;
    const full = named.filter((other) => other.repository && other.pr === pr && inPlay.includes(other.repository.toLowerCase()));
    return full.length ? full.map((other) => ({ repository: other.repository!, pr })) : inPlay.length ? inPlay.map((name) => ({ repository: name, pr })) : [{ repository: `?/${repo ?? ""}`, pr }];
  };
  const states = await read([...new Map(found.whole.flatMap(refsOf).filter(({ repository }) => !repository.startsWith("?")).map((ref) => [pullKey(ref), ref])).values()]);
  const open = (ref: PrRef) => {
    const state = states.get(pullKey(ref));
    return state === undefined || (state !== "none" && Date.parse(state.createdAt) <= typedAt && !(Date.parse(state.closedAt ?? "") <= typedAt));
  };
  const left = (all: Name[]) => {
    const keys = (some: Name[]) => new Set(some.flatMap(refsOf).filter(open).map(pullKey));
    const sure = keys(all.filter((name) => name.sure));
    const unclear = [...keys(all.filter((name) => !name.sure))].filter((key) => !sure.has(key));
    return { prs: [...sure], clear: !unclear.length && ![...sure].some((key) => key.startsWith("?")), all: [...sure, ...unclear] };
  };
  const whole = left(found.whole);
  if (many) {
    if (whole.clear && whole.prs.length && (many === "all" || whole.prs.length === 2)) return { prs: whole.prs };
  } else for (const { prs, clear } of [whole, left(found.last)]) {
    if (clear && prs.length === 1 && whole.prs.includes(prs[0]!)) return { prs };
  }
  return { why: whole.all.length ? `your last message before it leaves these open: ${whole.all.join(", ")}` : "every PR your last message before it names was merged or closed by then" };
}

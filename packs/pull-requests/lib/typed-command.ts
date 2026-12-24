import type { Mode } from "./mode.ts";

export type TypedPr = { repository?: string; pr: number };

/** The whole message, without its outer "please" and one ending full stop. Quotes, Markdown and other punctuation stay, so they match no command. */
const command = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase().replace(/\.$/, "").replace(/^please /, "").replace(/,? please$/, "");

/** The mode that a message switches to when the switch is all it says. */
export function typedMode(text: string): Mode | undefined {
  const match = /^(?:switch to )?(?:mode (supervised|auto|full)|(supervised|auto|full) mode|[$/]mode-(supervised|auto|full))$/.exec(command(text));
  return (match?.[1] ?? match?.[2] ?? match?.[3]) as Mode | undefined;
}

const slug = "[\\w.-]+/[\\w.-]+";
// T3 stores a pasted PR URL as [owner/repo#n](URL). Its label must name the PR of its URL.
const link = `\\[(${slug})#([1-9]\\d*)\\]\\(https://github\\.com/(${slug})/pull/([1-9]\\d*)/?\\)`;
const onePr = `(?:${link}|https://github\\.com/(${slug})/pull/([1-9]\\d*)/?|(${slug})?#([1-9]\\d*))`;
const mergeList = new RegExp(`^(?:merge|ship) (${onePr}(?:(?:, and |, ?| and | )${onePr})*)$`);

/** The PRs a message merges when a merge command is all it says: none named for "merge", "merge it" and "ship it". */
export function typedMerge(text: string): TypedPr[] | undefined {
  const said = command(text);
  if (/^(?:merge|merge it|ship it)$/.test(said)) return [];
  const list = mergeList.exec(said)?.[1];
  if (list === undefined) return undefined;
  const named = [...list.matchAll(new RegExp(onePr, "g"))];
  if (named.some(([, label, labelPr, target, targetPr]) => label !== target || labelPr !== targetPr)) return undefined;
  return named.map((match) => {
    const repository = match[3] ?? match[5] ?? match[7];
    return { ...repository ? { repository } : {}, pr: Number(match[4] ?? match[6] ?? match[8]) };
  });
}

/** A later typed message that is no typed command itself, or switches to another mode than this one, may take an earlier command back. */
export const takenBack = (later: string[], mode?: Mode) => later.find((text) => typedMerge(text) === undefined && (mode === undefined ? typedMode(text) === undefined : typedMode(text) !== mode));

/** The user's own text in a ledger row, stored as <date> "<text>". */
export const typedIn = (answer: string) => /^\d{4}-\d{2}-\d{2} "([^"]*)"$/.exec(answer)?.[1] ?? "";

const mdLink = /\[([^\]]*)\]\(([^)]*)\)/g;
const mention = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)(?!\w)|(?<=(?:^|\s)[([*_"'`]*)([\w.-]+\/[\w.-]+)?#(\d+)(?!\w)/gi;
// HTML, escapes, entities, footnotes, link definitions and images can show the user something else than the text says.
const rendersOtherwise = /<[a-z!/?]|\\|&#?\w+;|\[\^|!\[|^\s*\[[^\]]*\]:/im;

/** The one PR, as owner/repo#n in lower case, that a message of the agent's names where the user reads it. Undefined when it names none or more than one, or when Hedge cannot tell. */
export function onlyPrShown(message: string, checkout: string | undefined): string | undefined {
  if (rendersOtherwise.test(message)) return undefined;
  const shown = message.replace(mdLink, " $1 ");
  const targets = [...message.matchAll(mdLink)].map((match) => match[2]).join(" ");
  const refs = (text: string) => [...text.matchAll(mention)].map(([, urlRepository, urlPr, repository, pr]) => `${urlRepository ?? repository ?? checkout ?? ""}#${urlPr ?? pr}`.toLowerCase());
  const unclear = /#\d|\/(?:pull|issues)\/\d|\b(?:prs?|pull requests?) \d/i;
  if ([shown, targets].some((text) => unclear.test(text.replace(mention, " ")))) return undefined;
  const [only, ...others] = new Set([...refs(shown), ...refs(targets)]);
  return only !== undefined && !others.length && !only.startsWith("#") && refs(shown).length ? only : undefined;
}

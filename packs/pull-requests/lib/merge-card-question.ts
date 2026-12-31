import { cardLabel, choseOption, mergeCardIn, storedCard } from "./pr-card.ts";
import type { ThreadWord } from "./proof-answers.ts";
import { fold, gateEngineVersion, gateOverride, keepOpenChoice, keptOpen as keepsOpen, latestHold, live, mergeCardChoice, mergeCardCondition, mergeCardQuestion, prRef, sameThread, type DecisionState, type Env, type LedgerEvent, type PrRef } from "./decision-ledger.ts";
import { isTextList, latestGateResult, type GateResult } from "./proof.ts";
import { grantFor, grantOf, noGrant, rememberingThreads, startedFromSlack, threadMode, threadModeOf, type Mode, type ReadThreads, type ResolvedMode, type ThreadMode } from "./mode.ts";
import { normalized } from "./proof-answers.ts";
import { pullKey, typedIn, typedMerge } from "./typed-command.ts";
import { answeredCap } from "../../base/lib/t3/index.ts";

export type Pull = { head: string; base: string; defaultBranch: string; open: boolean; author?: string; labels?: string[]; branch?: string; createdAt?: string };
export type Grants = { own?: Mode; granted?: Mode; repository: ResolvedMode };
export type GateIO = {
  pull: (repository: string, pr: number) => Promise<Pull | undefined>;
  pullFor: (repository: string, branch: string) => Promise<number | undefined>;
  isIssue: (repository: string, number: number) => Promise<boolean>;
  ledger: () => Promise<LedgerEvent[]>;
  mode?: (repository: string, events: LedgerEvent[]) => Promise<Mode>;
  grants?: (repository: string, events: LedgerEvent[]) => Promise<Grants>;
  login?: () => Promise<string | undefined>;
  /** When the PR was last closed, in ms, also when it is open again. */
  closedAt?: (repository: string, pr: number) => Promise<number | undefined>;
  words?: () => Promise<ThreadWord[]>;
  fromSlack?: () => Promise<boolean>;
  thread?: string;
};

export type Layer = { repository: string; pr: number; head: string; base: string };
export type HeldLayer = { layer: Layer; gaps: string[] };
type StackTop = { repository: string; pr: number; via: string };
const stackDepth = 12;

export async function layersOf(target: StackTop, io: GateIO): Promise<Layer[]> {
  const layers: Layer[] = [];
  const seen = new Set<number>();
  let pr: number | undefined = target.pr;
  while (pr !== undefined) {
    if (seen.has(pr)) throw new Error(`the stack below ${target.repository}#${target.pr} loops back to #${pr}`);
    if (seen.size === stackDepth) throw new Error(`the stack below ${target.repository}#${target.pr} is deeper than ${stackDepth} PRs`);
    seen.add(pr);
    const pull = await io.pull(target.repository, pr);
    if (!pull) {
      if (seen.size === 1 && target.via.includes("comment") && await io.isIssue(target.repository, pr)) return [];
      throw new Error(`cannot read ${target.repository}#${pr} on GitHub`);
    }
    if (pull.open) layers.push({ repository: target.repository, pr, head: pull.head, base: pull.base });
    pr = pull.base === pull.defaultBranch ? undefined : await io.pullFor(target.repository, pull.base);
  }
  return layers;
}

const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function sharedResults(events: LedgerEvent[], layer: Layer): GateResult[] {
  return events.flatMap((event) => event.type === "gate" && sameRepo(event.repository, layer.repository) && event.pr === layer.pr && event.commit === layer.head
    ? [{ passed: event.passed && event.engineVersion === gateEngineVersion && event.base === layer.base, at: Date.parse(event.at), ...event.onEnd === true ? { onEnd: true as const } : {}, ...isTextList(event.agentGaps) ? { agentGaps: event.agentGaps } : {}, ...isTextList(event.seenGaps) ? { seenGaps: event.seenGaps } : {}, ...isTextList(event.gapCard) ? { gapCard: event.gapCard } : {} }] : []);
}

export function latestPassed(results: GateResult[], decidesAllNow: boolean) {
  const latest = latestGateResult(results);
  return latest?.passed === true && (!latest.onEnd || decidesAllNow);
}

const namesLayer = (decision: DecisionState, layer: Layer) => decision.scope.prs.some((ref) => sameRepo(ref.replace(/#\d+$/, ""), layer.repository) && ref.endsWith(`#${layer.pr}`));
const usersMergeAt = (decision: DecisionState, layer: Layer) => live(decision) && decision.class === "merge" && decision.mark === "👤" && namesLayer(decision, layer);
const overrideAt = (decision: DecisionState, layer: Layer) => usersMergeAt(decision, layer) && decision.scope.kinds?.includes(gateOverride) === true && decision.scope.condition?.startsWith(`${layer.head}:`) === true;
const chosen = (answer: string) => normalized(answer.replace(/^\d{4}-\d{2}-\d{2}\s+/, ""));
const choseMerge = (decision: DecisionState, layer: Layer) => isMergeCard(decision.question, layer, layer.head) && !keepsOpen(decision.answer)
  && choseOption(mergeCardChoice, chosen(decision.answer));
const askedIn = (decision: DecisionState, thread: string | undefined) => thread === undefined || sameThread(decision.where.thread, thread);
const mergeCardAt = (decision: DecisionState, layer: Layer) => usersMergeAt(decision, layer) && decision.scope.condition === mergeCardCondition(layer.head) && choseMerge(decision, layer);
const mergeWordAt = (decision: DecisionState, layer: Layer, thread: string | undefined) => overrideAt(decision, layer) || (mergeCardAt(decision, layer) && askedIn(decision, thread));

export function overrideIn(decisions: DecisionState[], layer: Layer): boolean {
  return decisions.some((decision) => overrideAt(decision, layer));
}

export const agentGap = (decision: DecisionState) => live(decision) && decision.mark === "🤖" && decision.class === "proof-gap" && decision.effect !== "keep-owed";
export const inRepository = (decision: DecisionState, repository: string) => decision.scope.prs.some((ref) => sameRepo(prRef(ref).repository, repository));

function agentGapsAt(results: GateResult[], decisions: DecisionState[], layer: Layer): string[] {
  const latest = latestGateResult(results);
  const counted = latest?.passed && latest.agentGaps ? latest : undefined;
  const unseen = decisions.filter((decision) => agentGap(decision) && namesLayer(decision, layer) && !counted?.seenGaps?.includes(decision.id));
  return [...new Set([...counted?.agentGaps ?? [], ...unseen.map((decision) => decision.id)])];
}

export const isMergeCard = (question: string, ref: PrRef, head: string) => storedCard(question, ref)?.head === head.toLowerCase();

export function mergeCardOf(question: string, ref: PrRef, head: string) {
  const card = mergeCardIn(question, ref);
  if (card?.head !== head.toLowerCase()) return undefined;
  const ids = card.held.map((item) => item.split(" ")[0]);
  return new Set(ids).size === ids.length && new Set(card.gapKinds).size === card.gapKinds.length && fits(mergePrompt(ref, head, card.held, card.gapRefs)) ? card : undefined;
}

const gapsSuffix = (gapRefs: string[]) => gapRefs.length ? ` It accepts the ${gapRefs.join(" and ")} gap${gapRefs.length === 1 ? "" : "s"}.` : "";
export const mergePrompt = (ref: PrRef, head: string, held: string[] = [], gapRefs: string[] = []) =>
  mergeCardQuestion(ref, head, held, cardLabel(ref)) + gapsSuffix(gapRefs);

const kindsOf = (decisions: DecisionState[], id: string) => decisions.find((decision) => decision.id === id)?.scope.kinds ?? [];
export const heldName = (decisions: DecisionState[], id: string) => kindsOf(decisions, id).length ? `${id} for ${kindsOf(decisions, id).join("/")}` : id;
const cardNames = (decisions: DecisionState[], id: string, decision: DecisionState, layer: Layer) => storedCard(decision.question, layer)?.held.includes(heldName(decisions, id).toLowerCase()) === true;

export const heldGaps = (results: GateResult[], decisions: DecisionState[], layer: Layer, thread: string | undefined) => decisions.some((decision) => overrideAt(decision, layer)) ? []
  : agentGapsAt(results, decisions, layer).filter((id) => !decisions.some((decision) => mergeWordAt(decision, layer, thread) && cardNames(decisions, id, decision, layer)));

export const isDream = (pull: Pull) => /^(?:dream|deep)\//.test(pull.branch ?? "") || (pull.labels ?? []).some((label) => /^(?:dream|deep-dream)$/i.test(label));

export function keptOpen(decisions: DecisionState[], layer: Layer, thread: string | undefined) {
  const hold = latestHold(decisions, layer);
  return hold && !decisions.some((decision) => mergeCardAt(decision, layer) && askedIn(decision, thread) && Date.parse(decision.at) > hold.since) ? hold.id : undefined;
}

/**
 * Whether the user's typed merge command, newer than their last "Keep it open", lets this thread merge the PR at any head.
 * It must be newer than the PR's opening and its last close. A PR that this machine's login did not open must be named in the message,
 * and where no gate checks a later head, the word covers only the head it was recorded at. What GitHub cannot show makes it not count.
 */
async function typedWordFor(layer: Layer, pull: Pull, io: GateIO, decisions: DecisionState[], since: number, gated: boolean) {
  const words = decisions.filter((decision) => usersMergeAt(decision, layer) && decision.where.typed === true && io.thread !== undefined && askedIn(decision, io.thread) && Date.parse(decision.at) > since);
  if (!words.length || !io.closedAt) return false;
  const opened = Math.max(Date.parse(pull.createdAt ?? ""), await io.closedAt(layer.repository, layer.pr) ?? -Infinity);
  const live = words.filter((word) => Date.parse(word.at) > opened);
  if (!live.length) return false;
  const prsOf = (word: DecisionState) => typedMerge(typedIn(word.answer))?.prs;
  const names = (word: DecisionState) => prsOf(word)?.some(({ repository, pr }) => pr === layer.pr && (!repository || sameRepo(repository, layer.repository)));
  if (live.some((word) => names(word) && (gated || word.where.heads?.[pullKey(layer)] === layer.head))) return true;
  if (!live.some((word) => names(word) || prsOf(word)?.length === 0)) return false;
  const login = await io.login?.();
  return login !== undefined && pull.author?.toLowerCase() === login.toLowerCase();
}

export const typedMergeStep = (person: string, ref: PrRef) => `If ${person} typed a merge command as a whole message in this thread, such as "merge #${ref.pr}", or "ship it" or "merge when happy" right after your message that names this PR, record it with `
  + `\`hedge decision record --mark 👤 --class merge --pr ${layerName(ref)} --words '<date> "<their whole message>"'\`, then merge, and ask no card. A PR that this machine's GitHub login did not open needs its number or URL in that message.`;

export type DirectNeed =
  | { card: false }
  | { card: true; why: "unread-hold"; hold: string }
  | { card: true; why: "kept"; hold: string }
  | { card: true; why: "dream" }
  | { card: true; why: "slack" }
  | { card: true; why: "word"; mode: Mode; grants: Grants };

export async function directNeed(layer: Layer, pull: Pull, io: GateIO, events: LedgerEvent[], decisions: DecisionState[], gated = true): Promise<DirectNeed> {
  const hold = latestHold(decisions, layer);
  if (decisions.some((decision) => mergeCardAt(decision, layer) && askedIn(decision, io.thread) && Date.parse(decision.at) > (hold?.since ?? -Infinity))) return { card: false };
  if (hold?.since === Infinity) return { card: true, why: "unread-hold", hold: hold.id };
  let word: Promise<boolean> | undefined;
  const typed = () => word ??= typedWordFor(layer, pull, io, decisions, hold?.since ?? -Infinity, gated).catch(() => false);
  if (hold && !await typed()) return { card: true, why: "kept", hold: hold.id };
  if (await io.fromSlack?.()) return { card: true, why: "slack" };
  const grants = await io.grants?.(layer.repository, events) ?? { repository: noGrant };
  if (grants.own === "full") return { card: false };
  if (isDream(pull)) return await typed() ? { card: false } : { card: true, why: "dream" };
  if (grants.granted === "full") return { card: false };
  const mode = grants.granted ?? grants.repository.mode;
  const ownTooling = grants.repository.mode === "full" && grants.repository.repo !== undefined && grants.repository.repo !== "*" && mode !== "supervised";
  const login = ownTooling ? await io.login?.() : undefined;
  if (login && pull.author?.toLowerCase() === login.toLowerCase()) return { card: false };
  if (await typed()) return { card: false };
  return { card: true, why: "word", mode, grants };
}

export const gateCommand = ({ repository, pr, head }: Layer) => `hedge proof gate --repo ${repository} --pr ${pr} --commit ${head}`;
export const fits = (question: string) => question.length < answeredCap;

export type CardLayers = { top: Layer; gaps: string[]; lower: HeldLayer[]; ungated: Layer[]; gapCard?: string[] };

export async function cardLayers(ref: PrRef, io: GateIO, events: LedgerEvent[], decisions: DecisionState[], skips: (repository: string) => boolean): Promise<CardLayers> {
  const layers = await layersOf({ ...ref, via: "merge card" }, io);
  const top = layers.find((layer) => layer.pr === ref.pr)!;
  const ungated: Layer[] = [];
  const lower: HeldLayer[] = [];
  let gaps: string[] = [];
  let gapCard: string[] | undefined;
  for (const layer of layers) {
    const results = sharedResults(events, layer);
    const mode = io.mode ? await io.mode(layer.repository, events) : "supervised";
    const skipped = skips(layer.repository);
    if (!skipped && !overrideIn(decisions, layer) && !latestPassed(results, mode !== "supervised")) ungated.push(layer);
    const scans = !skipped || decisions.some((decision) => agentGap(decision) && inRepository(decision, layer.repository));
    const held = mode === "full" || !scans ? [] : heldGaps(results, decisions, layer, io.thread);
    if (layer.pr === top.pr) { gaps = held; gapCard = latestGateResult(results)?.gapCard; }
    else if (held.length) lower.push({ layer, gaps: held });
  }
  return { top, gaps, lower, ungated, ...gapCard ? { gapCard } : {} };
}

export const exactQuestion = (decisions: DecisionState[], { layer, gaps }: HeldLayer, gapRefs?: string[]) => mergePrompt(layer, layer.head, gaps.map((id) => heldName(decisions, id)), gapRefs);

export const tooLongLayer = (decisions: DecisionState[], { top, gaps, lower }: CardLayers, thread: string | undefined) =>
  [{ layer: top, gaps }, ...lower.filter((held) => !keptOpen(decisions, held.layer, thread))].find((held) => !fits(exactQuestion(decisions, held)));

export function exemptList(value: unknown): string[] {
  if (value !== undefined && value !== null && typeof value !== "string") throw new Error("guards.merge-gate-exempt is not text");
  return typeof value === "string" ? value.split(/[\s,]+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean) : [];
}

export function settingsIn(file: string, text: string): Record<string, unknown> {
  const settings = JSON.parse(text) as unknown;
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) throw new Error(`${file} is not a JSON object`);
  return settings as Record<string, unknown>;
}

export const isExempt = (repository: string, exempt: string[]) => {
  const slug = repository.toLowerCase();
  return exempt.some((entry) => entry === slug || (entry.endsWith("/*") && slug.startsWith(entry.slice(0, -1))));
};

export const githubApi = (env: Env, signal?: AbortSignal) => async (path: string, ...args: string[]): Promise<unknown> => {
  if (signal?.aborted) throw new Error(`the read of ${path} was stopped`);
  const child = Bun.spawn(["gh", "api", "-i", path, ...args], { stdout: "pipe", stderr: "pipe", timeout: 8_000, env: { ...process.env, ...env, GH_PAGER: "cat" } });
  const stop = () => child.kill();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    const status = Number(stdout.match(/^HTTP\/[\d.]+ (\d{3})/)?.[1] ?? 0);
    if (status === 404) return undefined;
    if (code !== 0 || status !== 200) throw new Error(`GitHub answered ${status || `exit ${code}`} for ${path}`);
    return JSON.parse(stdout.slice(stdout.search(/\r?\n\r?\n/)).trim()) as unknown;
  } finally { signal?.removeEventListener("abort", stop); }
};

const lastClose = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) { nodes { ... on ClosedEvent { createdAt } } } } } }";

export function githubGateIO(env: Env, read: ReadThreads, api: (path: string, ...args: string[]) => Promise<unknown>, ledger: () => Promise<LedgerEvent[]>, home: string): GateIO {
  const thread = env.T3CODE_THREAD_ID || undefined;
  const threads = rememberingThreads(read);
  let slack: Promise<boolean> | undefined;
  let selected: Promise<ThreadMode> | undefined;
  let own: Promise<ResolvedMode | undefined> | undefined;
  let login: Promise<unknown> | undefined;
  return {
    pull: async (repository, pr) => {
      const pull = await api(`repos/${repository}/pulls/${pr}`) as { head: { sha: string; ref: string }; base: { ref: string; repo: { default_branch: string } }; state: string; user?: { login?: string }; labels?: { name?: string }[]; created_at?: string } | undefined;
      return pull && { head: pull.head.sha, base: pull.base.ref, defaultBranch: pull.base.repo.default_branch, open: pull.state === "open", author: pull.user?.login, labels: (pull.labels ?? []).flatMap((label) => label.name ?? []), branch: pull.head.ref, createdAt: pull.created_at };
    },
    pullFor: async (repository, branch) => {
      const head = `head=${repository.split("/")[0]}:${encodeURIComponent(branch)}`;
      const open = await api(`repos/${repository}/pulls?state=open&per_page=2&${head}`) as { number: number }[] | undefined;
      if (open && open.length > 1) throw new Error(`more than one open PR in ${repository} has the head branch ${branch}`);
      if (open?.[0]) return open[0].number;
      const closed = await api(`repos/${repository}/pulls?state=closed&sort=created&direction=desc&per_page=1&${head}`) as { number: number }[] | undefined;
      return closed?.[0]?.number;
    },
    isIssue: async (repository, number) => {
      const issue = await api(`repos/${repository}/issues/${number}`) as { pull_request?: unknown } | undefined;
      return issue !== undefined && issue.pull_request === undefined;
    },
    closedAt: async (repository, pr) => {
      const [owner, name] = repository.split("/");
      const answer = await api("graphql", "-f", `query=${lastClose}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${pr}`) as { data?: { repository?: { pullRequest?: { timelineItems?: { nodes?: { createdAt: string }[] } } } } } | undefined;
      const nodes = answer?.data?.repository?.pullRequest?.timelineItems?.nodes;
      if (!nodes) throw new Error(`cannot read when ${repository}#${pr} was last closed`);
      return nodes[0] && Date.parse(nodes[0].createdAt);
    },
    ledger,
    fromSlack: () => slack ??= startedFromSlack(home, thread, threads),
    mode: async (repository, events) => (await (selected ??= threadModeOf(home, events, thread, threads))).of(repository).mode,
    grants: async (repository, events) => ({
      own: thread ? grantFor(events, [thread])?.mode : undefined,
      granted: (await (own ??= grantOf(events, thread, threads)))?.mode,
      repository: threadMode(undefined, { events }).of(repository),
    }),
    login: async () => (await (login ??= api("user")) as { login?: string } | undefined)?.login,
    thread,
  };
}

const layerName = ({ repository, pr }: PrRef) => `${repository}#${pr}`;
const recordCommand = (layer: Layer) => `\`hedge decision record --mark 👤 --class merge --pr ${layerName(layer)} --condition '${layer.head}: merge card'\``;
const threadLabel = (thread: string | undefined) => thread ? `thread ${thread}` : "no thread: T3CODE_THREAD_ID is unset, and the merge hook refuses a merge without one";

export type OpenGap = { kind: string; ref: string; reason: string };

export async function mergeQuestionLines(ref: PrRef, seed: Pull, given: GateIO, open?: OpenGap[]): Promise<string[]> {
  if (!seed.open) return [];
  const io: GateIO = { ...given, pull: (repository, pr) => sameRepo(repository, ref.repository) && pr === ref.pr ? Promise.resolve(seed) : given.pull(repository, pr) };
  const events = await io.ledger();
  const decisions = fold(events);
  const layered = await cardLayers(ref, io, events, decisions, () => false);
  const { top, gaps, lower } = layered;
  const ungated = layered.ungated.filter((layer) => !open || layer.pr !== top.pr);
  if (ungated.length) return [`merge question: not yet: hedge proof gate has not passed at the head of ${ungated.map(layerName).join(", ")}. Run ${ungated.map((layer) => `\`${gateCommand(layer)}\``).join(", ")} until it exits 0, then run this gate again`];
  const need = await directNeed(top, seed, io, events, decisions);
  if (need.card && need.why === "unread-hold") return [`merge question: cannot be asked yet: "${keepOpenChoice}" (${need.hold}) holds ${layerName(top)} with a time the merge hook cannot read, so the hook refuses its merge after every "${mergeCardChoice}" answer, newer ones too. Fix that time in the decision ledger, then run the gate again`];
  const topNeedsCard = !!open || need.card || gaps.length > 0;
  if (!topNeedsCard && !lower.length) return [];
  const long = tooLongLayer(decisions, layered, io.thread);
  if (long) return [`merge question: cannot be asked yet: the exact question for ${layerName(long.layer)} is ${exactQuestion(decisions, long).length} characters, and T3 keeps ${answeredCap}, so the recorded answer would not name every held decision. Clear some held decisions with a gate pass that does not rely on them, then run the gate again`];
  const lowerStep = (held: HeldLayer) => {
    const kept = keptOpen(decisions, held.layer, io.thread);
    return kept ? `${layerName(held.layer)} is held by "${keepOpenChoice}" (${kept}): ask what should change before you ask its card again` : `ask "${exactQuestion(decisions, held)}" and record it with ${recordCommand(held.layer)}`;
  };
  if (open) {
    if (lower.length) return [`merge question: first handle the lower layers, then run this gate again: ${lower.toReversed().map(lowerStep).join("; ")}`];
    const refs = open.map((gap) => gap.ref);
    if (refs.join() !== layered.gapCard?.join()) return ["merge question: the latest gate changed. Run this gate again."];
    const question = exactQuestion(decisions, { layer: top, gaps }, refs);
    if (!mergeCardOf(question, top, top.head)) return [];
    return [`gaps the card accepts: ${open.map(({ kind, reason }) => `${kind}: ${reason}`).join("; ")}`,
      `merge question with the gaps (thread ${io.thread ?? "unset"}): ${question}`,
      `Show the gaps and their reasons in your message, then ask that question as one card in place of the gap cards, with the options "${mergeCardChoice}" and "${keepOpenChoice}", and record the answer, either one, with ${recordCommand(top)}. "${mergeCardChoice}" accepts the gaps at ${top.head.slice(0, 12)} and is the merge word for it. Copy the record IDs. Run the gate again. A replacement gap needs a new answer.`];
  }
  const hold = need.card && need.why === "kept" ? need.hold : undefined;
  return [
    ...lower.length ? [`merge question: first ask the card of each lower layer that holds a gap, alone, and record its answer${topNeedsCard ? " before you ask this one" : ""}: ${lower.toReversed().map(lowerStep).join("; ")}`] : [],
    ...topNeedsCard ? [`merge question (${threadLabel(io.thread)}): ${exactQuestion(decisions, { layer: top, gaps })}`] : [],
    ...need.card && need.why !== "slack" && !gaps.length ? [`typed merge: ${typedMergeStep("the user", top)}`] : [],
    ...hold ? [`merge hold: "${keepOpenChoice}" holds ${layerName(top)} (${hold}): only a newer "${mergeCardChoice}" answer to this exact card, asked in this thread, or a newer typed merge command lifts it, in mode full too`] : [],
  ];
}

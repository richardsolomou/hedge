import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { readLinkedItemText, readLinkedMessages, type LinkedTimelineItem } from "./environments.ts";
import { t3StatePath, t3UserData } from "./server.ts";
import type { T3Client, T3HttpClient } from "./session.ts";

export type PullRequestWatch = { headSha?: string; passed?: boolean; checksPending?: boolean; failedChecks?: string[]; passedChecks?: string[]; owedChecks?: string[]; awaitingApproval?: string[]; until?: string };
export type ShellPullRequest = { repository: string; number: number; url: string; source?: string; snapshot?: { state?: string; headBranch?: string } | null; watch?: PullRequestWatch | null };

export type ShellThread = {
  id: string; title: string; projectId: string; status: string;
  activeRunId?: string | null; activityRunStatus?: string | null; creationSource?: string;
  pendingBackgroundTasks?: { kind: string; taskId?: string; childThreadId?: string; awaited?: boolean; needsUserAction?: boolean; needsUserActionAt?: string }[];
  blockedOnThreadWait?: boolean; delegatedFrom?: { environmentId?: string; threadId?: string } | null;
  createdAt?: string; latestUserMessageAt?: string | null; latestRunRequestedAt?: string | null;
  latestRunStartedAt?: string | null; latestRunCompletedAt?: string | null;
  archivedAt?: string | null; deletedAt?: string | null; settledAt?: string | null; pinnedAt?: string | null; worktreePath?: string | null;
  snoozedAt?: string | null; snoozedUntil?: string | null;
  modelSelection?: { model: string }; providerInstanceId?: string; runtimeMode?: string; lastError?: string | null;
  pendingRuntimeRequest?: unknown; latestVisibleMessage?: { updatedAt: string; text: string } | null;
  branch?: string | null; latestUserAuthoredMessageAt?: string | null;
  lineage?: { parentThreadId?: string | null; rootThreadId?: string | null; relationshipToParent?: string | null; sideChat?: boolean; workflowStep?: boolean }; pullRequests?: ShellPullRequest[];
};

export type ShellProject = { id: string; title: string; workspaceRoot: string };
export type ShellSnapshot = { projects: ShellProject[]; threads: ShellThread[] };

type QuestionOption = { label: string; value?: string };
type Question = { id: string; question?: string; options?: QuestionOption[]; multiSelect?: boolean; allowCustomAnswer?: boolean };
type QuestionAnswer = { questionTextById: Record<string, string>; answers: Record<string, string | string[]> };
export type TurnItem = {
  item: {
    id?: string; type: string; createdBy?: string; creationSource?: string; messageId?: string; text?: string;
    startedAt: string; completedAt?: string | null; updatedAt?: string | null; requestId?: string;
    questions?: Question[]; questionAnswer?: QuestionAnswer; allowCustomAnswer?: boolean;
    attachments?: unknown; context?: unknown; scheduledTaskId?: unknown; inputIntent?: string; toolName?: string; runId?: string | null;
  };
  visibility?: string;
};
type ThreadHead = { id?: string; linkOrigin?: unknown } | null | undefined;
type Run = { userMessageId?: string; requestedAt?: string };
type BoundedThread = { projection: { visibleTurnItems: TurnItem[]; thread?: ThreadHead; runs?: Run[] }; historyCursor: string | null; hasMoreHistory: boolean };
type HistoryPage = { items: TurnItem[]; nextCursor: string | null; hasMoreHistory: boolean };

/**
 * Only when the caller passes asks: here, the user typed it in this thread on this machine with nothing attached (typedHere);
 * asked, a whole message of the agent's since the user's previous message typed here matched asks;
 * after, the whole message of the agent's that the user had on screen when they typed it (onScreen). at is then the time they typed it, or with until the earliest time, and until the latest.
 */
export type ThreadWord = { thread: string; id: string; text: string; answered: string; at: string; source: "question" | "typed"; here?: true; asked?: true; after?: string; until?: string };

export function readSnapshots(client: T3Client): Promise<[ShellSnapshot, ShellSnapshot]> {
  return Promise.all([client.getShell<ShellSnapshot>(), client.call<ShellSnapshot>("orchestration.getArchivedShellSnapshot", {})]);
}

export function matchThread<T>(threads: T[], value: string, id: (thread: T) => string): T | undefined {
  return threads.find((thread) => id(thread) === value) ?? threads.find((thread) => id(thread).endsWith(`:${value}`));
}

export function isWaiting(thread: ShellThread, { childTasks = true } = {}): boolean {
  return Boolean(thread.blockedOnThreadWait) || (thread.pendingBackgroundTasks ?? []).some((task) =>
    (task.kind !== "command" || task.awaited) && (childTasks || !task.childThreadId));
}

export function questionCard(thread: ShellThread | undefined): string | undefined {
  const card = thread?.pendingRuntimeRequest as { id?: unknown; kind?: unknown } | null | undefined;
  if (!thread || card?.kind !== "user_input") return undefined;
  return typeof card.id === "string" ? card.id : `${thread.id}:${thread.activeRunId ?? ""}`;
}

export async function findThread(client: T3Client, value: string): Promise<ShellThread | undefined> {
  return matchThread((await readSnapshots(client)).flatMap((snapshot) => snapshot.threads), value, (thread) => thread.id);
}

async function resolveThreadId(client: T3Client, value: string): Promise<string> {
  const thread = await findThread(client, value);
  if (!thread) throw new Error(`No thread ${value} on this machine; ids look like mcp:<uuid>`);
  return thread.id;
}

export async function readThread(client: T3Client, value: string): Promise<unknown> {
  return client.call("orchestration.getThreadProjection", { threadId: await resolveThreadId(client, value) });
}

export const sendModes = ["auto", "queue", "steer", "restart"] as const;
export type SendMode = (typeof sendModes)[number];
export type SentMessage = { threadId: string; messageId: string; delivery: "started" | "queued" | "steered" | "restarted" };

const slashCommandOnly = /^\/[\w:-]+(?:\s|$)/u;

const steersKeepingCard = ["claudeAgent", "codex"];

export type SendTarget = { waitsOnCard: boolean; providerInstanceId?: string };

export function queuesBehindCard(mode: SendMode, text: string, target: SendTarget): boolean {
  if (mode !== "auto" || !target.waitsOnCard) return false;
  return slashCommandOnly.test(text.trim()) || !steersKeepingCard.includes(target.providerInstanceId ?? "");
}

export async function sendMessage(client: Pick<T3HttpClient, "callTool">, thread: ShellThread, text: string, mode: SendMode = "auto"): Promise<SentMessage> {
  if (thread.archivedAt) throw new Error(`Thread ${thread.id} is archived. Unarchive it before you send it a message.`);
  const target = { waitsOnCard: Boolean(thread.activeRunId && thread.pendingRuntimeRequest), providerInstanceId: thread.providerInstanceId };
  const sent = await client.callTool<SentMessage>("t3_thread_send", { threadId: thread.id, message: text, mode: queuesBehindCard(mode, text, target) ? "queue" : mode, clientRequestId: `hedge-thread-send:${randomUUID()}` });
  return { threadId: sent.threadId, messageId: sent.messageId, delivery: sent.delivery };
}

export function lastActivityAt(thread: ShellThread): string {
  return [thread.createdAt, thread.latestUserMessageAt, thread.latestRunRequestedAt, thread.latestRunStartedAt, thread.latestRunCompletedAt, thread.latestVisibleMessage?.updatedAt]
    .filter((date): date is string => Boolean(date)).sort().at(-1) ?? "";
}

export async function readTurnItems(client: Pick<T3HttpClient, "get">, threadId: string, keepPaging: (oldest: TurnItem | undefined, page: TurnItem[], read: TurnItem[]) => boolean, onThread?: (thread: ThreadHead, runs: Run[]) => void): Promise<TurnItem[]> {
  const path = `/api/orchestration/threads/${encodeURIComponent(threadId)}`;
  const bounded = await client.get<BoundedThread>(`${path}/bounded`);
  onThread?.(bounded.projection.thread, bounded.projection.runs ?? []);
  let items = bounded.projection.visibleTurnItems;
  let last = items;
  let cursor = bounded.hasMoreHistory ? bounded.historyCursor : null;
  while (cursor && keepPaging(items[0], last, items)) {
    const page = await client.get<HistoryPage>(`${path}/history?cursor=${encodeURIComponent(cursor)}`);
    items = [...page.items, ...items];
    last = page.items;
    cursor = page.hasMoreHistory ? page.nextCursor : null;
  }
  return items;
}

export const answeredCap = 1000;
const typedByUser = (item: TurnItem["item"]) => item.type === "user_message" && item.createdBy === "user" && ["web", "mobile"].includes(item.creationSource ?? "");
// T3 marks a thread that a linked machine started, and one moved here with the messages typed there. Only the second has this id.
const movedHere = ({ id, linkOrigin }: NonNullable<ThreadHead>) => linkOrigin != null && (typeof id !== "string" || id.startsWith("thread:import:"));
// A message typedByUser counts as typed here when it is the thread's own item, in a thread that T3 shows and that did not
// move here from another machine, with nothing attached, neither scheduled nor a card answer T3 relays as a message. A missing field fails.
const typedHere = ({ item, visibility }: TurnItem, thread: ThreadHead) => Boolean(thread) && !movedHere(thread!)
  && visibility === "local" && Array.isArray(item.attachments) && item.attachments.length === 0 && item.context == null && item.scheduledTaskId == null
  && typeof item.messageId === "string" && !item.messageId.startsWith("async-answer:");

type Typed = { at: string; until?: string };
/**
 * When the user typed a message. T3 gives a queued one the time it ran, and its run the time it was typed. Without that run,
 * it is dated to the start of the turn it waited behind, so that every other word from then on is newer, and until says when it ran.
 */
function typedTimes(items: TurnItem[], runs: Run[]) {
  const requested = new Map(runs.map((run) => [run.userMessageId, run.requestedAt]));
  return ({ item }: TurnItem, index: number): Typed => {
    if (["turn_start", "steer"].includes(item.inputIntent ?? "")) return { at: item.startedAt };
    const asked = item.messageId === undefined ? undefined : requested.get(item.messageId);
    if (asked !== undefined && Date.parse(asked) <= Date.parse(item.startedAt)) return { at: asked };
    const run = item.inputIntent === "queued_turn" ? items.slice(0, index).findLast((earlier) => earlier.item.runId !== item.runId)?.item.runId : item.runId;
    return { at: (items.find((earlier) => run && earlier.item.runId === run) ?? items[0]!).item.startedAt, until: item.startedAt };
  };
}

/** The agent's message that was the last thing on screen when the user typed, and complete by then. */
function onScreen(items: TurnItem[], index: number, typedAt: (turn: TurnItem, index: number) => Typed): string | undefined {
  const typed = typedAt(items[index]!, index);
  if (typed.until) return undefined;
  const now = Date.parse(typed.at);
  let last: { item: TurnItem["item"]; at: number } | undefined;
  items.forEach((turn, other) => {
    const { item } = turn;
    if (other === index || !(covers(item) || (item.type === "assistant_message" && item.text))) return;
    const { at: from, until } = item.type === "user_message" ? typedAt(turn, other) : { at: item.startedAt };
    const at = Date.parse(until !== undefined && Date.parse(until) <= now ? until : from);
    if (!(at > now) && !(last && at < last.at)) last = { item, at };
  });
  return last?.item.type === "assistant_message" && Date.parse(last.item.completedAt ?? "") <= now ? last.item.text : undefined;
}
// Another message, card or send_to_user text after the agent's message is what the user may answer instead.
const covers = ({ type, toolName }: TurnItem["item"]) => type === "user_message" || type === "user_input_request" || (type === "dynamic_tool" && /send_to_user$/.test(toolName ?? ""));

function resolveAnswerText(questions: Question[] | undefined, questionId: string, answer: string | string[]): string {
  const options = questions?.find((question) => question.id === questionId)?.options;
  const labelOf = (value: string) => options?.find((option) => option.value === value)?.label ?? value;
  return [answer].flat().map(labelOf).join(", ");
}

export async function readThreadWords(client: T3HttpClient, value: string, statePath = t3StatePath(t3UserData(homedir())), latestOnly = false, asks?: (text: string) => boolean): Promise<ThreadWord[]> {
  const threadId = await resolveThreadId(client, value);
  const answeredInClient = questionsAnsweredInClient(statePath, threadId);
  const answerOf = (item: TurnItem["item"]) => item.type === "user_input_request" && answeredInClient().has(item.requestId ?? "") ? item.questionAnswer : undefined;
  const userWordAt = ({ item }: TurnItem) => (typedByUser(item) && Boolean(item.text)) || Object.keys(answerOf(item)?.answers ?? {}).length > 0;
  let thread: ThreadHead;
  let runs: Run[] = [];
  const items = await readTurnItems(client, threadId, (_oldest, _page, read) => !latestOnly || !read.some(userWordAt), (head, all) => { thread = head; runs = all; });
  const typedAt = typedTimes(items, runs);
  const words: ThreadWord[] = [];
  let lastAssistant = "";
  let asked = false;
  for (const [index, turn] of items.entries()) {
    const { item } = turn;
    if (item.type === "assistant_message" && item.text) { lastAssistant = item.text; asked ||= asks?.(item.text) === true; }
    if (typedByUser(item) && item.text) {
      const here = asks !== undefined && typedHere(turn, thread);
      const after = here ? onScreen(items, index, typedAt) : undefined;
      words.push({ thread: threadId, id: item.messageId ?? item.id ?? "", text: item.text, answered: lastAssistant.slice(0, answeredCap), at: item.updatedAt ?? item.startedAt, source: "typed", ...here ? { ...typedAt(turn, index), here: true as const, ...asked ? { asked: true as const } : {}, ...after === undefined ? {} : { after } } : {} });
      if (here) asked = false;
    }
    const answer = answerOf(item);
    Object.entries(answer?.answers ?? {}).forEach(([question, text], index) => words.push({
      thread: threadId, id: `${item.id}:${index}`, text: resolveAnswerText(item.questions, question, text), answered: (answer!.questionTextById[question] ?? question).slice(0, answeredCap), at: item.updatedAt ?? item.startedAt, source: "question",
    }));
  }
  return words;
}

export type CardAsk = { question: string; approve: string; cancel: string; after: string };
export type CardAnswer = { ok: true; threadId: string; messageId: string; answeredAt: string } | { ok: false; reason: string };

type Item = TurnItem["item"];

const questionTexts = (item: Item, question: Question) => [question.question, item.questionAnswer?.questionTextById[question.id]].filter((text) => text !== undefined);
const asks = (item: Item, text: string) => item.type === "user_input_request" && (item.questions ?? []).some((question) => questionTexts(item, question).includes(text));
const effectiveValue = (option: QuestionOption) => option.value ?? option.label;
const customAllowed = (item: Item, question: Question) => [item.allowCustomAnswer, question.allowCustomAnswer].some((value) => value !== undefined && value !== false);

function optionsProblem(options: QuestionOption[], ask: CardAsk): string | undefined {
  const labels = options.map((option) => option.label).sort();
  if (!Bun.deepEquals(labels, [ask.approve, ask.cancel].sort())) return `its options must be exactly "${ask.approve}" and "${ask.cancel}"`;
  const values = options.map(effectiveValue);
  if (values.some((value) => typeof value !== "string" || value.trim() === "") || new Set(values).size !== values.length) return "its two options must have distinct, non-empty values";
  return undefined;
}

function answerProblem(item: Item, question: Question, ask: CardAsk, answeredInClient: () => ClientAnswers): string | undefined {
  const answer = item.questionAnswer?.answers[question.id];
  if (answer === undefined) return "nobody answered it yet";
  const resolved = answeredInClient().get(item.requestId ?? "");
  if (!resolved) return "it was not answered by a person in T3";
  if (!Bun.deepEquals(resolved.answers, item.questionAnswer?.answers) || resolved.resolvedAt !== (item.completedAt ?? item.updatedAt)) return "T3's event store holds another answer or answer time than the card shows";
  const options = question.options!;
  const valueOf = (label: string) => effectiveValue(options.find((option) => option.label === label)!);
  if (typeof answer !== "string") return "its answer holds more than one choice";
  if (answer === valueOf(ask.cancel)) return `the person chose "${ask.cancel}"`;
  if (answer !== valueOf(ask.approve)) return `its answer is not "${ask.approve}"`;
  if (!(Date.parse(resolved.resolvedAt ?? "") > Date.parse(ask.after))) return "it was answered before the inspection it names";
  return undefined;
}

function cardProblem(item: Item, ask: CardAsk, answeredInClient: () => ClientAnswers): string | undefined {
  const questions = item.questions ?? [];
  if (questions.length !== 1) return "it asks more than one question";
  const [question] = questions as [Question];
  if (!questionTexts(item, question).every((text) => text === ask.question)) return "its question text differs from the one it was asked with";
  if (question.multiSelect === true) return "it lets the person pick more than one option";
  if (customAllowed(item, question)) return "it allows a custom answer";
  return optionsProblem(question.options ?? [], ask) ?? answerProblem(item, question, ask, answeredInClient);
}

export async function verifyAnsweredCard(client: T3HttpClient, value: string, ask: CardAsk, statePath = t3StatePath(t3UserData(homedir()))): Promise<CardAnswer> {
  if (ask.question.length >= answeredCap) return { ok: false, reason: `the question is ${ask.question.length} characters, and a card holds under ${answeredCap}` };
  const thread = await findThread(client, value);
  if (!thread) return { ok: false, reason: `no thread ${value} on this machine` };
  const answeredLater = resolvedSince(statePath, thread.id, ask.after);
  const unread = (read: TurnItem[]) => answeredLater.some((request) => !read.some(({ item }) => item.requestId === request));
  const items = await readTurnItems(client, thread.id, (_, page, read) => page.some(({ item }) => touchedSince(item, ask.after)) || unread(read));
  const card = items.map(({ item }) => item).findLast((item) => asks(item, ask.question));
  if (!card) return { ok: false, reason: `no question card in thread ${thread.id} asks the exact question` };
  const answeredInClient = questionsAnsweredInClient(statePath, thread.id);
  const problem = cardProblem(card, ask, answeredInClient);
  if (problem) return { ok: false, reason: `the question card in thread ${thread.id} does not approve: ${problem}` };
  return { ok: true, threadId: thread.id, messageId: card.requestId ?? card.id ?? "", answeredAt: answeredInClient().get(card.requestId ?? "")!.resolvedAt! };
}

const touchedSince = (item: Item, after: string) => [item.startedAt, item.updatedAt, item.completedAt].some((at) => at !== undefined && at !== null && at >= after);

export async function readLinkedThreadWords(client: Pick<T3HttpClient, "callTool">, environmentId: string, threadId: string): Promise<ThreadWord[]> {
  const words: ThreadWord[] = [];
  let lastAssistant = "";
  for (const item of (await readLinkedMessages(client, environmentId, threadId)).items) {
    if (item.type === "assistant_message" && item.text) lastAssistant = item.text;
    if (typedByUserRemotely(item) && item.text) {
      words.push({ thread: threadId, id: item.itemId, text: (await readLinkedItemText(client, environmentId, threadId, item))!, answered: lastAssistant.slice(0, answeredCap), at: item.updatedAt, source: "typed" });
    }
  }
  return words;
}

const typedByUserRemotely = (item: LinkedTimelineItem) => item.type === "user_message" && item.createdBy === "user" && ["web", "mobile"].includes(item.creationSource ?? "");

const clientCommand = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ClientAnswer = { answers: unknown; resolvedAt?: string };
type ClientAnswers = Map<string, ClientAnswer>;
type Resolution = ClientAnswer & { byClient: boolean };

function questionsAnsweredInClient(statePath: string, threadId: string) {
  let answered: ClientAnswers | undefined;
  return () => answered ??= new Map([...readResolutions(statePath, threadId)].filter(([, { byClient }]) => byClient));
}

const resolvedSince = (statePath: string, threadId: string, after: string) =>
  [...readResolutions(statePath, threadId)].filter(([, { resolvedAt }]) => resolvedAt !== undefined && Date.parse(resolvedAt) >= Date.parse(after)).map(([request]) => request);

function readResolutions(statePath: string, threadId: string): Map<string, Resolution> {
  let db: Database;
  try { db = new Database(statePath, { readonly: true }); }
  catch (error) { throw new Error(`Cannot read T3's event store at ${statePath} to tell who answered a question (${(error as Error).message})`); }
  try {
    const resolutions = db.query(`select json_extract(payload_json, '$.id') request, command_id command, json_extract(payload_json, '$.answers') answers,
        json_extract(payload_json, '$.resolvedAt') resolvedAt from orchestration_events
      where aggregate_kind = 'thread' and stream_id = ? and event_type = 'runtime-request.updated'
        and json_extract(payload_json, '$.status') = 'resolved' and json_extract(payload_json, '$.answers') is not null
      order by sequence`).all(threadId) as { request: string; command: string | null; answers: string; resolvedAt: unknown }[];
    const first = new Map<string, (typeof resolutions)[number]>();
    for (const resolution of resolutions) if (!first.has(resolution.request)) first.set(resolution.request, resolution);
    return new Map([...first].map(([request, { command, answers, resolvedAt }]) => [
      request, { answers: JSON.parse(answers) as unknown, ...(typeof resolvedAt === "string" ? { resolvedAt } : {}), byClient: clientCommand.test(command ?? "") },
    ]));
  } catch (error) {
    throw new Error(`Cannot read who answered the questions of ${threadId} in ${statePath} (${(error as Error).message})`);
  } finally { db.close(); }
}

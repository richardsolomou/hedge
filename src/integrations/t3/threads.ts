import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { readLinkedItemText, readLinkedMessages, type LinkedTimelineItem } from "./environments.ts";
import { t3StatePath, t3UserData } from "./server.ts";
import type { T3Client, T3HttpClient } from "./session.ts";
import { pairTypedReplies, toolCall, turnsBefore } from "./typed-reply.ts";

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
    questions?: Question[]; questionAnswer?: QuestionAnswer; allowCustomAnswer?: boolean; input?: unknown;
    inputIntent?: string; attachments?: unknown[]; context?: { records?: unknown } | null; toolName?: string;
  };
  visibility?: string;
};
type BoundedThread = { projection: { visibleTurnItems: TurnItem[]; thread?: { linkOrigin?: unknown } }; historyCursor: string | null; hasMoreHistory: boolean };
type HistoryPage = { items: TurnItem[]; nextCursor: string | null; hasMoreHistory: boolean };

/**
 * A word of the user's. For a typed word, answered holds the question it answers or "" (see pairTypedReplies). The local
 * reader adds origin and turn to a message the user typed here, in this thread, with nothing attached: origin "turn"
 * when T3 started a turn with it and "steer" when it was queued or steered in, and turn the agent's messages since the
 * user's previous word. A word without origin is from another machine, another thread, or carries an attachment.
 */
export type ThreadWord = { thread: string; id: string; text: string; answered: string; at: string; source: "question" | "typed"; origin?: "turn" | "steer"; turn?: string };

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

export async function readTurnItems(client: Pick<T3HttpClient, "get">, threadId: string, keepPaging: (oldest: TurnItem | undefined, page: TurnItem[], read: TurnItem[]) => boolean, onThread?: (thread: BoundedThread["projection"]["thread"]) => void): Promise<TurnItem[]> {
  const path = `/api/orchestration/threads/${encodeURIComponent(threadId)}`;
  const bounded = await client.get<BoundedThread>(`${path}/bounded`);
  onThread?.(bounded.projection.thread);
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
// The end of an agent's turn, with "…" in front when it was longer than the cap.
const tail = (text: string) => text.length > answeredCap * 4 ? `…${text.slice(-answeredCap * 4)}` : text;
// T3 relays a card answered while no turn runs as a user message with the id async-answer:<request>: the card's words, not typed ones.
const relaysCardAnswer = (id: string | undefined) => id?.startsWith("async-answer:") === true;
const typedByUser = (item: TurnItem["item"]) => item.type === "user_message" && item.createdBy === "user" && ["web", "mobile"].includes(item.creationSource ?? "") && !relaysCardAnswer(item.messageId) && !relaysCardAnswer(item.id);

function resolveAnswerText(questions: Question[] | undefined, questionId: string, answer: string | string[]): string {
  const options = questions?.find((question) => question.id === questionId)?.options;
  const labelOf = (value: string) => options?.find((option) => option.value === value)?.label ?? value;
  return [answer].flat().map(labelOf).join(", ");
}

export async function readThreadWords(client: T3HttpClient, value: string, statePath = t3StatePath(t3UserData(homedir())), latestOnly = false): Promise<ThreadWord[]> {
  const threadId = await resolveThreadId(client, value);
  const answeredInClient = questionsAnsweredInClient(statePath, threadId);
  const answerOf = (item: TurnItem["item"]) => item.type === "user_input_request" && answeredInClient().has(item.requestId ?? "") ? item.questionAnswer : undefined;
  const userWordAt = ({ item }: TurnItem) => (typedByUser(item) && Boolean(item.text)) || Object.keys(answerOf(item)?.answers ?? {}).length > 0;
  let movedHere = false;
  const items = await readTurnItems(client, threadId, (_oldest, _page, read) => !latestOnly || !read.some(userWordAt), (thread) => { movedHere = thread?.linkOrigin !== undefined; });
  // A fork shows its parent's items as inherited, and T3 adds synthetic ones, such as a pending request: they still break
  // a pair, but only the thread's own items are words in it.
  const own = (turn: TurnItem) => turn.visibility === undefined || turn.visibility === "local";
  const words: ThreadWord[] = [];
  // Typed here: in this thread's own items, on this machine (not in a thread moved here from a linked machine), with nothing
  // attached, in a read that saw the whole turn. Context records, such as a reply to one of the agent's earlier messages,
  // count as attached.
  const nothingAttached = ({ attachments, context }: TurnItem["item"]) => !attachments?.length && (context === undefined || context === null || (Array.isArray(context.records) && context.records.length === 0));
  const typedHere = ({ item, visibility }: TurnItem) => !latestOnly && typedByUser(item) && Boolean(item.text) && visibility === "local" && !movedHere && nothingAttached(item);
  const pairItems = items.map((turn) => {
    const tool = turn.item.type === "dynamic_tool" ? toolCall(turn.item.toolName, turn.item.input) : {};
    return {
      type: turn.item.type, text: turn.item.text, typed: typedHere(turn), opensTurn: turn.item.inputIntent === "turn_start",
      userWord: typedByUser(turn.item) || Object.keys(answerOf(turn.item)?.answers ?? {}).length > 0,
      prompt: turn.visibility !== "local" || (turn.item.type === "user_input_request" && !answerOf(turn.item)) || tool.prompt === true,
      shows: tool.shows,
    };
  });
  const asked = pairTypedReplies(pairItems, !latestOnly);
  const turns = turnsBefore(pairItems);
  for (const [index, turn] of items.entries()) {
    if (!own(turn)) continue;
    const { item } = turn;
    const here = typedHere(turn) ? { origin: item.inputIntent === "turn_start" ? "turn" as const : "steer" as const, turn: tail(turns[index]!) } : {};
    if (typedByUser(item) && item.text) words.push({ thread: threadId, id: item.messageId ?? item.id ?? "", text: item.text, answered: asked[index]!.slice(0, answeredCap), at: item.updatedAt ?? item.startedAt, source: "typed", ...here });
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
  const { items: read } = await readLinkedMessages(client, environmentId, threadId);
  const items = read.filter((item) => [undefined, "local"].includes((item as { visibility?: string }).visibility));
  // The messages view leaves out cards and approval requests, so this reader cannot see what came between a question and a reply.
  const asked = pairTypedReplies(items.map((item) => ({ type: item.type, text: item.text, typed: typedByUserRemotely(item) && Boolean(item.text) })), false);
  for (const [index, item] of items.entries()) {
    if (typedByUserRemotely(item) && item.text) {
      words.push({ thread: threadId, id: item.itemId, text: (await readLinkedItemText(client, environmentId, threadId, item))!, answered: asked[index]!, at: item.updatedAt, source: "typed" });
    }
  }
  return words;
}

const typedByUserRemotely = (item: LinkedTimelineItem) => item.type === "user_message" && item.createdBy === "user" && ["web", "mobile"].includes(item.creationSource ?? "") && !relaysCardAnswer(item.itemId);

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

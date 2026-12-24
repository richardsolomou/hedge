import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Hook, printing, runHook, t3CodexHook } from "../../base/lib/hook.ts";
import { workflowOff } from "../../base/lib/project-workflow.ts";
import { commandsIn, shellCommand, shellTools } from "../../base/lib/shell-words.ts";
import type { Env } from "../../pull-requests/lib/decision-ledger.ts";
import { NoMode, startedFromSlack, t3Threads, type ReadThreads } from "../../pull-requests/lib/mode.ts";
import { hookThread } from "../lib/codex-thread.ts";
import { beforeDeadline, cardDeadline, isCardAsk, isRoundCard, sharedEvents, exemptList, mergeCardRisk, roundCardRisk, mergeGateRisk, consentRisk, mergeIntent, realGateIO, realIntentIO, unreadBody, unreadBodyNote, type CardAsk, type GateIO, type IntentIO, type MergeIntent, type ToolCall } from "../lib/merge-gate.ts";
import { settingsIn } from "../../pull-requests/lib/merge-card-question.ts";

export type Denial = { hookSpecificOutput: { hookEventName: "PreToolUse"; permissionDecision: "deny"; permissionDecisionReason: string } };
export type Where = { home: string; env: Env; codexInput?: string; gate?: GateIO; github?: Pick<GateIO, "pull" | "pullFor"> & Partial<Pick<GateIO, "closedAt" | "login">>; intent?: IntentIO; deadline?: Promise<void>; threads?: ReadThreads };

const fallbackPerson = "the person who runs this machine";
const deny = (reason: string): Denial => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });

type GateSettings = { person: string; exempt: string[]; text: string };

function gateSettings(home: string): GateSettings {
  const file = join(home, ".local/state/hedge/settings.json");
  if (!existsSync(file)) return { person: fallbackPerson, exempt: [], text: "{}" };
  const text = readFileSync(file, "utf8");
  const settings = settingsIn(file, text);
  const person = settings["guards.person"];
  return { person: typeof person === "string" && person.trim() ? person.trim() : fallbackPerson, exempt: exemptList(settings["guards.merge-gate-exempt"]), text };
}

const questionTool = /(^|__)(AskUserQuestion|request_user_input)$/;
export const cardLog = ".local/state/hedge/logs/merge-card.log";

function cardAsks(input: Record<string, unknown> = {}): CardAsk[] {
  const questions = Array.isArray(input.questions) ? input.questions as Record<string, unknown>[] : [];
  return questions.flatMap((item) => {
    if (typeof item?.question !== "string") return [];
    const options = Array.isArray(item.options) ? item.options.flatMap((option) => typeof option?.label === "string" ? [option.label as string] : typeof option === "string" ? [option] : []) : [];
    return [{ question: item.question, options, multiSelect: item.multiSelect === true }];
  });
}

function logUnchecked(home: string, why: string) {
  try {
    mkdirSync(join(home, ".local/state/hedge/logs"), { recursive: true, mode: 0o700 });
    appendFileSync(join(home, cardLog), `${new Date().toISOString()} merge card went out unchecked: ${why}\n`, { mode: 0o600 });
  } catch {}
}

export async function mergeCardGate(call: ToolCall, where: Where): Promise<Denial | undefined> {
  const asks = cardAsks(call.tool_input);
  if (!asks.some(ask => isCardAsk(ask) || isRoundCard(ask))) return undefined;
  const deadline = where.deadline ?? cardDeadline();
  if (where.codexInput) {
    try {
      const at = await Promise.race([hookThread(where), deadline]);
      if (!at) { logUnchecked(where.home, "Codex lookup timed out"); return undefined; }
      where = at;
    } catch { logUnchecked(where.home, "the Codex turn could not be matched to T3"); }
  }
  let settings: GateSettings;
  try { settings = gateSettings(where.home); }
  catch { logUnchecked(where.home, "the guard settings could not be read"); return undefined; }
  const env = { ...where.env, HEDGE_SETTINGS: where.env.HEDGE_SETTINGS ?? settings.text };
  const io = where.gate ?? { ...realGateIO(where.home, env, where.threads), ...where.github };
  const round = await roundCardRisk(asks, io, settings.person, deadline);
  if (round.refusal) return deny(round.refusal);
  if (round.unchecked) logUnchecked(where.home, round.unchecked);
  const off = workflowOff(where.home, call.cwd);
  const check = await mergeCardRisk(asks, io, settings.exempt, settings.person, deadline, off);
  if (check.refusal) return deny(check.refusal);
  if (check.unchecked) logUnchecked(where.home, check.unchecked);
  return undefined;
}

const quoted = /'[^']*'|"(?:[^"\\]|\\.)*"|\\./gs;

function plainPrCall(command: string): boolean {
  const [gh, ...others] = commandsIn(command);
  return gh?.name === "gh" && gh.args[0] === "pr" && !others.length && !gh.rawPrefix.length && !gh.argExpands.some(Boolean)
    && !gh.rawArgs.some((arg) => /[*?[{~]/.test(arg.replace(quoted, "")));
}

function mergesWorkflowOff(call: ToolCall, { targets, exempt = [], refusal }: MergeIntent, home: string): boolean {
  const [target, ...others] = [...targets, ...exempt];
  if (refusal || !target || others.length || target.compound || target.direct?.refusal) return false;
  const { workdir = call.cwd } = call.tool_input ?? {};
  if (workdir !== call.cwd || (shellTools.has(call.tool_name ?? "") && !plainPrCall(shellCommand(call.tool_input)))) return false;
  return workflowOff(home, call.cwd) === target.repository.toLowerCase();
}

/** Refuses an enqueue or merge until `hedge proof gate` passed at the head of each open layer of the PR's stack, or the person's gate override covers that head, and while a layer holds a gap an agent accepted without the person's merge word for its head, exempt repositories included. */
export async function mergeGate(call: ToolCall, where: Where): Promise<Denial | undefined> {
  let settings: GateSettings | undefined;
  let problem = "";
  try { settings = gateSettings(where.home); }
  catch (error) { problem = (error as Error).message; }
  const intent = mergeIntent(call, shellCommand(call.tool_input), settings?.exempt ?? [], where.intent ?? realIntentIO);
  if (!intent.refusal && !intent.targets.length && !intent.exempt?.length) return undefined;
  const explained = (reason: string) => deny(unreadBody(intent) ? `${unreadBodyNote} ${reason}` : reason);
  if (!settings) return explained(`Hedge blocked this merge: the merge gate could not read its settings (${problem}), so it cannot tell which repositories skip the gate. Fix that file.`);
  const refusal = await beforeDeadline(async () => {
    if (intent.refusal) return intent.refusal;
    const at = await hookThread(where);
    const env = { ...at.env, HEDGE_SETTINGS: at.env.HEDGE_SETTINGS ?? settings.text };
    const io = at.gate ?? { ...realGateIO(at.home, env, at.threads, () => sharedEvents(at.home, env)), ...at.github };
    if (mergesWorkflowOff(call, intent, where.home)) {
      const slack = await startedFromSlack(at.home, at.env.T3CODE_THREAD_ID, at.threads ?? t3Threads(at.home));
      return consentRisk([...intent.targets, ...intent.exempt ?? []], io, settings.person, slack);
    }
    return mergeGateRisk(intent, io, settings.person);
  }, where.deadline);
  return refusal ? explained(refusal) : undefined;
}

async function answer(input: string, home: string, provider: string): Promise<Denial | undefined> {
  let call: ToolCall;
  try { call = JSON.parse(input); }
  catch { return deny("Hedge blocked this call: the merge gate could not read the hook input, which is not JSON."); }
  const where = { home, env: Bun.env, codexInput: t3CodexHook(provider) ? input : undefined };
  return questionTool.test(call.tool_name ?? "") ? mergeCardGate(call, where) : mergeGate(call, where);
}

export const hook: Hook = async (provider, readInput, home) => printing(await answer(await readInput(), home, provider));

export { hook as hedgeHook };

if (import.meta.main) await runHook(hook, { exitOnAnswer: true });

export async function slackMergeGate(call: ToolCall, where: Where): Promise<Denial | undefined> {
  const intent = mergeIntent(call, shellCommand(call.tool_input), [], where.intent ?? realIntentIO);
  if (!intent.refusal && !intent.targets.length) return undefined;
  const refusal = await beforeDeadline(async () => {
    const at = await hookThread(where);
    try {
      if (!await startedFromSlack(at.home, at.env.T3CODE_THREAD_ID, at.threads ?? t3Threads(at.home))) return undefined;
    } catch (error) {
      if (!(error instanceof NoMode)) throw error;
    }
    if (intent.refusal) return intent.refusal;
    const settings = gateSettings(where.home);
    const env = { ...at.env, HEDGE_SETTINGS: at.env.HEDGE_SETTINGS ?? settings.text };
    const gate = at.gate ?? { ...realGateIO(at.home, env, at.threads, () => sharedEvents(at.home, env)), ...at.github };
    return consentRisk(intent.targets, gate, settings.person, true);
  }, where.deadline);
  return refusal ? deny(refusal) : undefined;
}

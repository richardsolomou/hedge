import { realpathSync } from "node:fs";
import { join } from "node:path";
import { type Hook, printing, quiet, runHook, t3CodexHook } from "../lib/hook.ts";
import { commandsIn, shellCommand, shellTools } from "../lib/shell-words.ts";
import { readToolCall } from "../lib/ledger-guard.ts";
import type { ReadThreads } from "../../pull-requests/lib/mode.ts";

export function fullGateInstalled(home: string): boolean {
  try {
    const installed = realpathSync(join(home, ".config/hedge/hooks/PreToolUse/merge-gate.ts"));
    return installed === realpathSync(join(import.meta.dir, "../../guards/hooks/merge-gate.ts"));
  } catch { return false; }
}

const denial = (reason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });

export const sendDeadlineMs = 15_000;
// run.ts runs every PreToolUse hook in one process, one after another, under the host's 30 second timeout; merge-gate alone may take 15 seconds first.
// A hook read can block timers for two 3 second CLI calls (a timed-out issue and its retry), so the check stops 6 seconds short of 25.
export const hookChainMs = 19_000;
export const processClock = { now: () => performance.now() };
export const sendDeadlineReason = "Hedge blocked this send: it could not read in time whether Slack started this thread or the one it goes to. Try again; Slack work stays in this thread or goes through delegate_task.";
const after = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms).unref(); });

export type SendWhere = { home: string; env: Record<string, string | undefined>; codexInput?: string; threads?: ReadThreads; deadline?: Promise<void>; now?: () => number };

/** Denies a send or launch out of Slack work. The whole check, the Codex thread match included, answers within sendDeadlineMs and before hookChainMs from the hook process's start: a hook chain that runs past its host's timeout lets the call through. */
export async function slackSendCheck(call: { tool_name: string; tool_input: Record<string, unknown> }, send: boolean, where: SendWhere): Promise<object | undefined> {
  const now = where.now ?? processClock.now;
  const left = Math.max(0, Math.min(sendDeadlineMs, hookChainMs - now()));
  const endsAt = now() + left;
  if (left === 0) return denial(sendDeadlineReason);
  const check = async () => {
    const { startedFromSlack, t3Threads } = await import("../../pull-requests/lib/mode.ts");
    const { hookThread } = await import("../../guards/lib/codex-thread.ts");
    const at = await hookThread(where);
    const threads = at.threads ?? t3Threads(where.home);
    if (!await startedFromSlack(where.home, at.env.T3CODE_THREAD_ID, threads)) return undefined;
    const { threadId, environmentId } = call.tool_input;
    if (send && !environmentId && typeof threadId === "string" && await startedFromSlack(where.home, threadId, threads)) return undefined;
    return denial("Keep Slack work in this thread or use delegate_task so the child keeps the merge card requirement.");
  };
  const answer = await Promise.race([check(), (where.deadline ?? after(left)).then(() => denial(sendDeadlineReason))]);
  return now() > endsAt ? denial(sendDeadlineReason) : answer;
}

export const hedgeHook: Hook = async (provider, readInput, home) => {
  const codex = t3CodexHook(provider);
  if (!Bun.env.T3CODE_THREAD_ID && !codex) return quiet;
  const input = await readInput();
  const call = readToolCall(input);
  const where = { home, env: Bun.env, codexInput: codex ? input : undefined };
  if (!call || !(shellTools.has(call.tool_name) || /github|^mcp__t3[-_]code__/i.test(call.tool_name))) return quiet;
  try {
    const send = call.tool_name.endsWith("__t3_thread_send");
    const command = shellTools.has(call.tool_name) ? shellCommand(call.tool_input) : "";
    const shellSend = command.includes("thread") && commandsIn(command).some(({ args }) => args.some((arg, i) => arg === "thread" && args[i + 1] === "send"));
    if (send || shellSend || /__(t3_thread_launch|create_threads)$/.test(call.tool_name)) return printing(await slackSendCheck(call, send, where));
    if (fullGateInstalled(home)) return quiet;
    const { slackMergeGate } = await import("../../guards/hooks/merge-gate.ts");
    return printing(await slackMergeGate(call, where));
  } catch (error) {
    return printing({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `Hedge could not run the Slack merge check: ${(error as Error).message}` } });
  }
};

if (import.meta.main) await runHook(hedgeHook, { exitOnAnswer: true });

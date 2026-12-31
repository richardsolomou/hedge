import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { dispatch, runInProcessWithin } from "./run.ts";
import { startT3Stub } from "../../../src/integrations/t3/testing.ts";
import { hookT3 } from "../../pull-requests/lib/mode.ts";
import { hookChainMs, processClock, sendDeadlineReason, slackSendCheck } from "./slack-merge.ts";
import { tempDirs } from "../../../src/testing/git.ts";
import { slackThreadId } from "../lib/slack-started.ts";

test("the Base hook checks Slack work without a local launch record or the Guards pack", () => {
  const temp = tempDirs();
  const home = temp.make("slack-merge-");
  const run = (tool_name: string, tool_input: object) => {
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "slack-merge.ts"), "codex"], {
      stdin: Buffer.from(JSON.stringify({ tool_name, tool_input })),
      env: { HOME: home, T3CODE_THREAD_ID: slackThreadId("start"), HEDGE_SETTINGS: "{}" },
    });
    expect(result.exitCode).toBe(0);
    return result.stdout.toString();
  };
  try {
    expect(run("Read", { file_path: "README.md" })).toBe("");
    expect(run("Bash", { command: "git status" })).toBe("");
    expect(JSON.parse(run("mcp__t3_code__t3_thread_launch", {})).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(run("mcp__t3_code__delegate_task", {})).toBe("");
    expect(run("mcp__t3_code__t3_thread_send", { threadId: slackThreadId("other") })).toBe("");
    expect(run("Bash", { command: "hedge thread list" })).toBe("");
    expect(JSON.parse(run("mcp__t3_code__t3_thread_send", { threadId: "unknown" })).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(JSON.parse(run("Bash", { command: "hedge thread send other hello" })).hookSpecificOutput.permissionDecision).toBe("deny");
    const result = run("Bash", { command: "gh pr merge 9 --repo example/product --auto" });
    expect(JSON.parse(result).hookSpecificOutput.permissionDecision).toBe("deny");
  } finally { temp.cleanup(); }
});

test("a send check that cannot read T3 before its deadline is denied, the Codex thread match included", async () => {
  const temp = tempDirs();
  const send = { tool_name: "mcp__t3_code__t3_thread_send", tool_input: { threadId: "other" } };
  const denied = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: sendDeadlineReason } };
  const hung = () => new Promise<never>(() => {});
  const stub = await startT3Stub({ shell: { projects: [], threads: [] } });
  const silent = Bun.serve({ port: 0, fetch: hung });
  try {
    const home = temp.make("slack-send-");
    expect(await slackSendCheck(send, true, { home, env: { T3CODE_THREAD_ID: "lane" }, threads: hung, deadline: Promise.resolve() })).toEqual(denied);
    // A T3 that issues sessions but never answers a read, so the Codex thread match hangs.
    mkdirSync(join(home, ".t3/userdata"), { recursive: true });
    const runtime = JSON.parse(readFileSync(join(stub.home, ".t3/userdata/server-runtime.json"), "utf8"));
    writeFileSync(join(home, ".t3/userdata/server-runtime.json"), JSON.stringify({ ...runtime, origin: `http://127.0.0.1:${silent.port}` }));
    const codexInput = JSON.stringify({ session_id: "session", turn_id: "turn", hook_event_name: "PreToolUse" });
    expect(await slackSendCheck(send, true, { home, env: {}, codexInput, deadline: new Promise((done) => setTimeout(done, 50)) })).toEqual(denied);
    // An answer that comes after the deadline, because a blocking T3 call held the timer back, is denied too.
    let clock = 0;
    const late = async () => { clock = 20_000; return [{ id: "lane", title: "lane", projectId: "p", status: "idle" as const }]; };
    expect(await slackSendCheck(send, true, { home, env: { T3CODE_THREAD_ID: "lane" }, threads: late, deadline: hung(), now: () => clock })).toEqual(denied);
  } finally {
    silent.stop(true);
    await stub.stop();
    temp.cleanup();
  }
});

test("a send check after a slow hook in the same run answers by the hook chain's deadline, counted from the process start", async () => {
  const temp = tempDirs();
  const stub = await startT3Stub({ shell: { projects: [], threads: [] } });
  const silent = Bun.serve({ port: 0, fetch: () => new Promise<never>(() => {}) });
  const saved = { home: process.env.HOME, thread: process.env.T3CODE_THREAD_ID, now: processClock.now };
  try {
    // A T3 that issues sessions but never answers a read.
    const home = temp.make("slack-chain-");
    mkdirSync(join(home, ".t3/userdata"), { recursive: true });
    const runtime = JSON.parse(readFileSync(join(stub.home, ".t3/userdata/server-runtime.json"), "utf8"));
    writeFileSync(join(home, ".t3/userdata/server-runtime.json"), JSON.stringify({ ...runtime, origin: `http://127.0.0.1:${silent.port}` }));
    const hooks = temp.make("slack-chain-hooks-");
    writeFileSync(join(hooks, "a-merge-gate.ts"), "");
    symlinkSync(join(import.meta.dir, "slack-merge.ts"), join(hooks, "slack-merge.ts"));
    Object.assign(process.env, { HOME: home, T3CODE_THREAD_ID: "lane" });
    let clock = 0;
    processClock.now = () => clock;
    // The first hook stands in for merge-gate spending its time; the clock then shows 50 ms left of the chain.
    const inProcess = runInProcessWithin(resolve(import.meta.dir, "../../.."));
    const run = async (path: string, provider: string, input: string) => path.endsWith("a-merge-gate.ts") ? (clock = hookChainMs - 50, { code: 0, stdout: "", stderr: "" }) : inProcess(path, provider, input);
    const started = performance.now();
    const answer = await dispatch(hooks, "claude", JSON.stringify({ tool_name: "mcp__t3_code__t3_thread_send", tool_input: { threadId: "other" } }), run);
    expect(JSON.parse(answer.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: sendDeadlineReason });
    expect(performance.now() - started).toBeLessThan(2_000);
  } finally {
    processClock.now = saved.now;
    for (const [key, value] of [["HOME", saved.home], ["T3CODE_THREAD_ID", saved.thread]] as const) value === undefined ? delete process.env[key] : process.env[key] = value;
    silent.stop(true);
    await stub.stop();
    temp.cleanup();
  }
});

test("a send check with no time left denies at once and starts no T3 read, and its worst case stays inside 25 seconds", async () => {
  const temp = tempDirs();
  try {
    const reads: (string | undefined)[] = [];
    const threads = async (thread?: string) => { reads.push(thread); return []; };
    const send = { tool_name: "mcp__t3_code__t3_thread_send", tool_input: { threadId: "other" } };
    const answer = await slackSendCheck(send, true, { home: temp.make("slack-late-"), env: { T3CODE_THREAD_ID: "lane" }, threads, now: () => hookChainMs });
    expect(answer).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: sendDeadlineReason } });
    await Bun.sleep(50);
    expect(reads).toEqual([]);
    // A blocking CLI call holds back the deadline's timer, and a timed-out session issue is retried at once: two hook CLI limits.
    expect(hookChainMs + 2 * (hookT3.cliMs ?? hookT3.callMs)).toBeLessThanOrEqual(25_000);
  } finally { temp.cleanup(); }
});

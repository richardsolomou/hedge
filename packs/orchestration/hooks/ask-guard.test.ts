import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { AvailableSource } from "../../../src/pack/types.ts";
import { git, isolateGit, tempDirs } from "../../../src/testing/git.ts";
import { devbox, engineSource, resolveEngine, skillSources } from "../../../src/testing/packs.ts";
import { dispatch } from "../../base/hooks/run.ts";
import { asksForDecision } from "../lib/prose-question.ts";
import { t3CliRunner, type RunT3Cli, type ShellThread } from "../../base/lib/t3/index.ts";
import { realT3Clock, type T3Clock } from "../../pull-requests/lib/mode.ts";
import { stopCheckDeadlineMs } from "../lib/thread-waits.ts";
import { startT3Stub } from "../../../src/integrations/t3/testing.ts";
import { askGuardT3, guardBackground, guardCard, guardStop, hiddenIn, hook, hookWith, killSwitch, liveShell, type IsHidden, type ToolEvent, type StopEvent } from "./ask-guard.ts";

const temp = tempDirs();
afterEach(() => temp.cleanup());
let engine: AvailableSource;
beforeAll(async () => (engine = await engineSource()));

const topLevel: IsHidden = async (threadId) => threadId === "top";
const claudePrompt = (text: string) => ({ type: "user", message: { role: "user", content: text } });
const claudeSays = (text: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const claudeAsks = { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "AskUserQuestion", input: {} }] } };
const claudeSaysThenAsks = (text: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }, { type: "tool_use", id: "t3", name: "AskUserQuestion", input: {} }] } });
const toolResult = { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } };
const codexPrompt = (text: string) => ({ type: "event_msg", payload: { type: "user_message", message: text } });
const codexSays = (text: string) => ({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } });
const codexAsks = { type: "response_item", payload: { type: "function_call", name: "request_user_input", arguments: "{}" } };

function transcript(...lines: object[]) {
  const path = join(temp.make("transcript-"), "session.jsonl");
  writeFileSync(path, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
  return path;
}

function home(person?: string, settings: Record<string, unknown> = {}) {
  const dir = temp.make("home-");
  if (person) {
    mkdirSync(join(dir, ".local/state/hedge"), { recursive: true });
    writeFileSync(join(dir, ".local/state/hedge/settings.json"), JSON.stringify({ "guards.person": person, ...settings }));
  }
  return dir;
}

const proseTitles = { "orchestration.proseTitles": "⚠️, 🚨 , ✅ Workflows night" };

const stop = (event: StopEvent, threadId: string | undefined = "top", where = home("Robin")) => guardStop(event, where, threadId, topLevel);

describe("the prose question detector", () => {
  test.each([
    "Both PRs are green. Should I merge the bottom layer first?",
    "Which option do you prefer: A or B",
    "The stack is ready. Please send it when you're ready.",
    "The decision is on the map, ticket 4.",
    "Done with the review.\n\n**Want me to open the follow-up?**",
    "Let me know whether the timeout of 30 s is fine.",
    "I need your approval to delete the old branch.",
    "Three options:\n1. Retry\n2. Skip\n3. Revert\n\nWhich one?",
  ])("finds a decision for the person: %s", (message) => {
    expect(asksForDecision(message)).toBe(true);
  });

  test.each([
    "Merged both PRs. Nothing needs your decision.",
    "All checks pass and the PR is ready.",
    "The test asks:\n```\nwhy does it fail?\n```\nIt failed on a missing fixture, which I added.",
    "> Should we keep the flag?\n\nThe reviewer asked that; I kept the flag, as the spec says.",
    "Why did it fail? A missing fixture. I added it, and the suite passes now. Pushed the fix to the branch, and CI is green on the new head. The PR is ready for review and linked to this thread. "
      + "The next scheduled check runs tomorrow at 05:00 and needs nothing from anyone. ".repeat(10),
  ])("ignores a message that asks the person nothing: %s", (message) => {
    expect(asksForDecision(message)).toBe(false);
  });
});

describe("the ask guard", () => {
  test("blocks a top-level T3 thread once when its Claude turn ends on a prose decision, naming the person", async () => {
    const path = transcript(claudePrompt("Fix the flaky test"), claudeSays("Fixed. Should I also open the follow-up PR?"));
    const blocked = await stop({ transcript_path: path });
    expect(blocked).toEqual({ decision: "block", reason: expect.stringContaining("asks Robin a decision in prose") });
    expect(blocked!.reason).toContain("AskUserQuestion");
    expect(await stop({ transcript_path: path, stop_hook_active: true })).toBeUndefined();
  });

  test("blocks a Codex turn that ends on a prose decision", async () => {
    const path = transcript(codexPrompt("Fix it"), codexSays("Fixed. Do you want the follow-up too?"));
    expect(await stop({ transcript_path: path })).toMatchObject({ decision: "block" });
  });

  test("reads the last assistant message the event names before the transcript", async () => {
    const path = transcript(claudePrompt("Fix it"), claudeSays("Do you want the follow-up too?"));
    expect(await stop({ transcript_path: path, last_assistant_message: "Fixed and pushed." })).toBeUndefined();
    const quiet = transcript(claudePrompt("Fix it"), claudeSays("Fixed and pushed."));
    expect(await stop({ transcript_path: quiet, last_assistant_message: "Shall I merge it?" })).toMatchObject({ decision: "block" });
  });

  test("names a fallback person without settings", async () => {
    const path = transcript(claudePrompt("Fix it"), claudeSays("Shall I merge it?"));
    expect((await stop({ transcript_path: path }, "top", home()))!.reason).toContain("asks the person a decision");
  });

  test.each([
    ["Claude's question tool", [claudePrompt("Fix it"), claudeSays("Which one do you want?"), claudeAsks]],
    ["Claude's question tool in the same message", [claudePrompt("Fix it"), claudeSaysThenAsks("Which one do you want?")]],
    ["an MCP question tool", [claudePrompt("Fix it"), claudeSays("Which one do you want?"), { ...claudeAsks, message: { ...claudeAsks.message, content: [{ type: "tool_use", id: "t2", name: "mcp__t3__AskUserQuestion", input: {} }] } }]],
    ["Codex's question tool", [codexPrompt("Fix it"), codexSays("Which one do you want?"), codexAsks]],
  ])("lets the stop through when %s asks after the prose question", async (_, lines) => {
    expect(await stop({ transcript_path: transcript(...lines) })).toBeUndefined();
  });

  test("lets the stop through when the last message asks nothing", async () => {
    const path = transcript(claudePrompt("Fix it"), claudeSays("Should I fix it? Yes, the spec says so."), claudeSays("Fixed and pushed."));
    expect(await stop({ transcript_path: path })).toBeUndefined();
  });

  test.each([
    ["an earlier Claude question tool call", [claudePrompt("Fix it"), claudeAsks, toolResult, claudeSays("Asked above. Should I wait?")]],
    ["an earlier Codex question tool call", [codexPrompt("Fix it"), codexAsks, codexSays("Which one do you want?")]],
    ["a message that only names the tool", [claudePrompt("Fix it"), claudeSays('I will call request_user_input(options). "name": "AskUserQuestion". Should I merge?')]],
    ["a tool result that names the tool", [claudePrompt("Fix it"), { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t9", content: '"name": "AskUserQuestion"' }] } }, claudeSays("Should I merge?")]],
    ["a Codex call to another tool", [codexPrompt("Fix it"), codexSays("Which one do you want?"), { type: "response_item", payload: { type: "function_call", name: "shell", arguments: '{"cmd":"echo request_user_input("}' } }]],
  ])("blocks a prose question that only %s precedes or names", async (_, lines) => {
    expect(await stop({ transcript_path: transcript(...lines) })).toMatchObject({ decision: "block" });
  });

  test("blocks a final message the event names even when the turn asked with the tool earlier", async () => {
    const path = transcript(claudePrompt("Fix it"), claudeAsks, toolResult);
    expect(await stop({ transcript_path: path, last_assistant_message: "Done. Should I also open the follow-up?" })).toMatchObject({ decision: "block" });
  });

  test("counts only the current turn's question tool calls", async () => {
    const path = transcript(claudePrompt("Start"), claudeAsks, toolResult, claudePrompt("Now fix it"), claudeSays("Fixed. Should I merge?"));
    expect(await stop({ transcript_path: path })).toMatchObject({ decision: "block" });
  });

  test.each([
    ["a subagent thread", "child"],
    ["a session outside T3", ""],
  ])("lets %s stop on a prose question", async (_, threadId) => {
    const path = transcript(claudePrompt("Fix it"), claudeSays("Should I merge?"));
    expect(await stop({ transcript_path: path }, threadId)).toBeUndefined();
  });

  test("lets the stop through when the transcript is missing or unreadable, or the input is not JSON", async () => {
    expect(await stop({})).toBeUndefined();
    expect(await stop({ transcript_path: join(temp.make("gone-"), "none.jsonl") })).toBeUndefined();
    expect(await hook("claude", async () => "not json", home())).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  test("outside T3, the installed hook finds no thread and lets the stop through", async () => {
    const path = transcript(claudePrompt("Fix it"), claudeSays("Should I merge?"));
    const saved = process.env.T3CODE_THREAD_ID;
    delete process.env.T3CODE_THREAD_ID;
    try {
      expect(await hook("claude", async () => JSON.stringify({ transcript_path: path }), home())).toEqual({ code: 0, stdout: "", stderr: "" });
    } finally {
      if (saved !== undefined) process.env.T3CODE_THREAD_ID = saved;
    }
  });
});

describe("the hidden thread check", () => {
  const asker = "mcp:rfc-1";
  const question = "Here is the draft.\n\n1. Should I keep the hard cut on the homepage?";
  const delegated = { kind: "delegated_task", childThreadId: "thread:delegated-task:1" };
  const watched = (watch: Record<string, unknown>, state = "open") =>
    ({ pullRequests: [{ repository: "o/r", number: 7, url: "https://github.com/o/r/pull/7", snapshot: { state }, watch: { headSha: "abc", ...watch } }] });
  const check = (thread: Partial<ShellThread>, message = question, event: object = {}) => {
    const threads = [{ id: asker, title: "RFC", projectId: "p", status: "running", ...thread }] as ShellThread[];
    return guardStop({ transcript_path: transcript(claudePrompt("Draft it"), claudeSays(message)), ...event }, home("Robin"), "rfc-1", hiddenIn(async () => ({ threads })));
  };

  test("lets a prose question through when the thread lands in the person's inbox after the turn", async () => {
    expect(await check({})).toBeUndefined();
    expect(await check({ pendingBackgroundTasks: [{ kind: "command" }] })).toBeUndefined();
    expect(await check(watched({ passed: true, failedChecks: [] }))).toBeUndefined();
    expect(await check(watched({ passed: false, failedChecks: [] }, "merged"))).toBeUndefined();
    expect(await check({ snoozedUntil: "2020-01-01T00:00:00Z" })).toBeUndefined();
    expect(await check({ pendingBackgroundTasks: [delegated], lineage: { parentThreadId: "mcp:parent" } })).toBeUndefined();
  });

  test.each([
    ["snoozed", { snoozedUntil: "2999-01-01T00:00:00Z" }],
    ["waiting on a delegated task", { pendingBackgroundTasks: [delegated] }],
    ["waiting on an awaited monitor", { pendingBackgroundTasks: [{ kind: "monitor", awaited: true }] }],
    ["in a thread wait", { blockedOnThreadWait: true }],
    ["watching PR checks that still run", watched({ passed: false, failedChecks: [] })],
    ["watching a run that waits on an approval", watched({ passed: true, failedChecks: [], awaitingApproval: ["deploy"] })],
  ])("blocks a prose question while the thread is %s", async (_, thread) => {
    expect(await check(thread as Partial<ShellThread>)).toMatchObject({ decision: "block" });
  });

  test("a task that needs the user brings the thread back even with other work in flight", async () => {
    const monitor = { taskId: "task", kind: "monitor", awaited: true };
    const login = { taskId: "login", kind: "command", awaited: true, needsUserAction: true };
    const thread = { ...watched({ passed: false }), pendingRuntimeRequest: null, pendingBackgroundTasks: [monitor, login] };
    expect(await check(thread, "Waiting for your sign-in.")).toBeUndefined();
    expect(await check({ ...thread, pendingBackgroundTasks: [monitor] }, "Waiting for your sign-in.")).toMatchObject({ decision: "block" });
  });

  test("during Stop only the active provider's sign-in can surface a watched thread", async () => {
    const thread = { id: asker, title: "Login", projectId: "p", status: "running", activeRunId: "run", pendingBackgroundTasks: [], ...watched({ passed: false }) };
    const login = { taskId: "login", kind: "command", awaited: true, needsUserAction: true };
    const projection = {
      thread: { activeProviderThreadId: "provider" },
      providerThreads: [{ id: "provider", pendingBackgroundTasks: [login] }, { id: "other", pendingBackgroundTasks: [] }],
    };
    const stub = await startT3Stub({ shell: { projects: [], threads: [thread] }, projections: { [asker]: projection } });
    try {
      const stop = () => guardStop({ transcript_path: transcript(claudeSays("Waiting for your sign-in.")) }, stub.home, asker);
      expect(await stop()).toBeUndefined();
      projection.thread.activeProviderThreadId = "other";
      expect(await stop()).toMatchObject({ decision: "block" });
      projection.providerThreads = [];
      expect(await stop()).toMatchObject({ decision: "block" });
    } finally {
      await stub.stop();
    }
  });

  test("T3 rolls a child action up to its owner, unlike an ordinary wait or a fork", async () => {
    const root = { id: asker, title: "Owner", projectId: "p", status: "running", ...watched({ passed: false }) };
    const child = { ...root, id: "child", status: "completed", lineage: { parentThreadId: asker, relationshipToParent: "subagent" } };
    const task = { kind: "command", awaited: true, needsUserAction: true };
    const leaf = { ...child, creationSource: "mcp", id: "leaf", lineage: { ...child.lineage, parentThreadId: child.id }, pendingBackgroundTasks: [task] };
    const stop = () => guardStop({ transcript_path: transcript(claudeSays(question)) }, home(), asker, hiddenIn(async () => ({ threads: [root, child, leaf] })));
    expect(await stop()).toBeUndefined();
    task.needsUserAction = false;
    expect(await stop()).toMatchObject({ decision: "block" });
    task.needsUserAction = true;
    leaf.creationSource = "provider";
    expect(await stop()).toMatchObject({ decision: "block" });
    leaf.creationSource = "mcp";
    child.lineage.relationshipToParent = "fork";
    expect(await stop()).toMatchObject({ decision: "block" });
  });

  test("a snooze uses the newest known action time, even when another action is undated", async () => {
    const snooze = { snoozedAt: "2026-12-01T12:00:00Z", snoozedUntil: "2999-01-01T00:00:00Z" };
    const action = (needsUserActionAt: string) => ({ kind: "monitor", awaited: true, needsUserAction: true, needsUserActionAt });
    const undated = { kind: "command", awaited: true, needsUserAction: true };
    const first = action(snooze.snoozedAt);
    const older = action("2026-12-01T11:00:00Z");
    expect(await check({ ...snooze, pendingBackgroundTasks: [undated] })).toBeUndefined();
    expect(await check({ ...snooze, pendingBackgroundTasks: [undated, older] })).toMatchObject({ decision: "block" });
    expect(await check({ ...snooze, pendingBackgroundTasks: [older, undated] })).toMatchObject({ decision: "block" });
    expect(await check({ ...snooze, pendingBackgroundTasks: [first] })).toMatchObject({ decision: "block" });
    expect(await check({ ...snooze, pendingBackgroundTasks: [first, action("2026-12-01T12:01:00Z")] })).toBeUndefined();
  });

  test("an open card and a marked task share the same snooze cutoff", async () => {
    const snooze = { snoozedAt: "2026-12-01T12:00:00Z", snoozedUntil: "2999-01-01T00:00:00Z" };
    const pendingRuntimeRequest = { id: "question", kind: "user_input", createdAt: "2026-12-01T11:00:00Z" };
    const task = { kind: "command", awaited: true, needsUserAction: true };
    expect(await check({ ...snooze, pendingRuntimeRequest, pendingBackgroundTasks: [task] })).toMatchObject({ decision: "block" });
    pendingRuntimeRequest.createdAt = "2026-12-01T13:00:00Z";
    expect(await check({ ...snooze, pendingRuntimeRequest, pendingBackgroundTasks: [{ ...task, needsUserActionAt: snooze.snoozedAt }] })).toBeUndefined();
  });

  test("blocks a prose question while Claude runs a background agent", async () => {
    expect(await check({}, question, { background_tasks: [{ id: "a1", type: "local_agent", status: "running" }] })).toMatchObject({ decision: "block" });
    expect(await check({}, question, { background_tasks: [{ id: "s1", type: "shell", status: "running" }] })).toBeUndefined();
  });

  test("tells a blocked agent that cannot ask on a card to write its complete reply again", async () => {
    const blocked = await check({ pendingBackgroundTasks: [delegated] });
    expect(blocked?.reason).toContain("complete reply again");
    expect(blocked?.reason).toContain("shows only the last message");
  });

  test.each(["⚠️ Hog worker crash loop", "⚠ Hog worker crash loop", "🚨 EU email send failures", "✅ Workflows night to Mon 23.11."])(
    "lets a prose question through in a thread whose title starts with a prose title, %s", async (title) => {
      const threads = [{ id: asker, title, projectId: "p", status: "running", snoozedUntil: "2999-01-01T00:00:00Z" }] as ShellThread[];
      const ends = (where: string) => guardStop({ transcript_path: transcript(claudePrompt("Triage it"), claudeSays(question)) }, where, "rfc-1", hiddenIn(async () => ({ threads })));
      expect(await ends(home("Robin", proseTitles))).toBeUndefined();
      expect(await ends(home("Robin"))).toMatchObject({ decision: "block" });
    });

  test("still blocks a prose question in a thread whose title only contains a prose title", async () => {
    const threads = [{ id: asker, title: "Fix the ⚠️ banner", projectId: "p", status: "running", snoozedUntil: "2999-01-01T00:00:00Z" }] as ShellThread[];
    const path = transcript(claudePrompt("Fix it"), claudeSays(question));
    expect(await guardStop({ transcript_path: path }, home("Robin", proseTitles), "rfc-1", hiddenIn(async () => ({ threads })))).toMatchObject({ decision: "block" });
  });

  test("lets the stop through when T3 cannot be read", async () => {
    const path = transcript(claudePrompt("Draft it"), claudeSays(question));
    expect(await guardStop({ transcript_path: path }, home("Robin"), "rfc-1", hiddenIn(async () => { throw new Error("T3 down"); }))).toBeUndefined();
  });
});

describe("the question guard workflow", () => {
  const plan = (workflows: Record<string, boolean> = {}, plans: "claude" | "codex" | "both" = "both") =>
    resolveEngine([engine, ...skillSources(temp.make("skills-"), engine)], { packs: ["pull-requests", "orchestration"], workflows, plan: plans }, devbox);

  test("installs the Stop hook by default, and the base pack routes Stop to it for Claude and Codex", () => {
    expect(plan().files.map((file) => file.target)).toContain(".config/hedge/hooks/Stop/ask-guard.ts");
    expect(plan({ "question-guard": false }).files.map((file) => file.target)).not.toContain(".config/hedge/hooks/Stop/ask-guard.ts");
    const stops = plan().config.filter((entry) => entry.key === "hooks.Stop");
    expect(stops.map((entry) => entry.provider).sort()).toEqual(["claude", "codex"]);
    for (const entry of stops) expect(JSON.stringify(entry.value)).toContain(`run.sh\\" ${entry.provider} Stop`);
  });

  test("installs the card guard as a PreToolUse hook, and the base pack routes PreToolUse to it for Claude and Codex", () => {
    expect(plan().files.map((file) => file.target)).toContain(".config/hedge/hooks/PreToolUse/ask-guard.ts");
    expect(plan({ "question-guard": false }).files.map((file) => file.target)).not.toContain(".config/hedge/hooks/PreToolUse/ask-guard.ts");
    const preToolUse = plan().config.filter((entry) => entry.key === "hooks.PreToolUse");
    expect(preToolUse.map((entry) => entry.provider).sort()).toEqual(["claude", "codex"]);
    for (const entry of preToolUse) expect(JSON.stringify(entry.value)).toContain(`run.sh\\" ${entry.provider} PreToolUse`);
  });

  test("the hook dispatcher hands the block to the agent as JSON", async () => {
    const where = home("Robin");
    const target = join(where, ".config/hedge/hooks/Stop/ask-guard.ts");
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(join(import.meta.dir, "ask-guard.ts"), target);
    const path = transcript(claudePrompt("Fix it"), claudeSays("Should I merge?"));
    const result = await dispatch(dirname(target), "claude", JSON.stringify({ transcript_path: path }), async (hookPath, provider, input) => {
      expect(basename(hookPath)).toBe("ask-guard.ts");
      return { code: 0, stdout: `${JSON.stringify(await guardStop(JSON.parse(input), where, "top", topLevel))}\n`, stderr: provider === "claude" ? "" : "wrong provider" };
    });
    expect(JSON.parse(result.stdout)).toEqual({ decision: "block", reason: expect.stringContaining("asks Robin") });
  });
});

const started = (id: string) => [
  { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `toolu_${id}`, name: "Bash", input: { command: "bun run check", run_in_background: true } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${id}`, content: `Command running in background with ID: ${id}. Output is being written to: /tmp/tasks/${id}.output.` }] }, toolUseResult: { backgroundTaskId: id } },
];
const running = (id: string, type = "shell") => ({ id, type, status: "running" });

describe("the card guard", () => {
  const alertThread = { id: "mcp:alert-1", title: "🚨 EU email send failures", projectId: "p", status: "running" };
  const t3 = (...threads: Partial<ShellThread>[]) => async () => ({ threads: threads as ShellThread[] });
  const asked = {
    AskUserQuestion: { questions: [{ question: "Roll the fix back?", header: "Rollback", multiSelect: false, options: [{ label: "Roll back", description: "Undo the deploy" }, { label: "Keep it", description: "Watch for an hour" }] }] },
    request_user_input: { questions: [{ id: "rollback", header: "Rollback", question: "Roll the fix back?", options: [{ label: "Roll back", description: "Undo the deploy" }, { label: "Keep it", description: "Watch for an hour" }] }] },
  } as Record<string, unknown>;
  const card = (tool = "AskUserQuestion"): ToolEvent => ({ session_id: "s", tool_name: tool, tool_input: (asked[tool] ?? {}) as Record<string, unknown> });
  const guard = (event: ToolEvent, where: string, threadId: string | undefined = "alert-1", shell = t3(alertThread)) => guardCard(event, { home: where, shell }, threadId);

  test.each(["AskUserQuestion", "request_user_input"])("denies %s in a thread whose title starts with a prose title, and says to ask in the last message", async (tool) => {
    const answer = await guard(card(tool), home("Robin", proseTitles));
    expect(answer?.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(answer!.hookSpecificOutput.permissionDecisionReason).toContain("last message");
  });

  test.each([
    ["in a thread with another title", () => guard(card(), home("Robin", proseTitles), "alert-1", t3({ ...alertThread, title: "RFC" }))],
    ["without the setting", () => guard(card(), home("Robin"))],
    ["outside T3", () => guardCard(card(), { home: home("Robin", proseTitles), shell: t3(alertThread) }, undefined)],
    ["when T3 cannot be read", () => guard(card(), home("Robin", proseTitles), "alert-1", async () => { throw new Error("T3 down"); })],
    ["for a tool that is not a question tool", () => guard({ ...card("Bash"), tool_input: { command: "ls" } }, home("Robin", proseTitles))],
  ] as const)("lets a card through %s", async (_, answer) => {
    expect(await answer()).toBeUndefined();
  });

  test("lets every card through while the kill switch file exists", async () => {
    const where = home("Robin", proseTitles);
    mkdirSync(join(where, ".config/hedge"), { recursive: true });
    writeFileSync(join(where, ".config/hedge/ask-guard.off"), "");
    expect(await guard(card(), where)).toBeUndefined();
  });

  test.each([["claude", "AskUserQuestion"], ["codex", "request_user_input"]])("the %s PreToolUse dispatcher runs the installed hook, which reads T3 and denies the card", async (provider, tool) => {
    const stub = await startT3Stub({ shell: { projects: [], threads: [{ ...alertThread, pullRequests: [] }] } as never });
    try {
      mkdirSync(join(stub.home, ".local/state/hedge"), { recursive: true });
      writeFileSync(join(stub.home, ".local/state/hedge/settings.json"), JSON.stringify({ "guards.person": "Robin", ...proseTitles }));
      const target = join(stub.home, ".config/hedge/hooks/PreToolUse/ask-guard.ts");
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(join(import.meta.dir, "ask-guard.ts"), target);
      const installed = async (path: string, from: string, input: string) => {
        const child = Bun.spawn([process.execPath, path, from], { stdin: new Blob([input]), stdout: "pipe", stderr: "pipe", env: { ...process.env, HOME: stub.home, T3CODE_THREAD_ID: "alert-1" } });
        const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        return { code, stdout, stderr };
      };
      const result = await dispatch(dirname(target), provider, JSON.stringify(card(tool)), installed);
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("last message") });
    } finally {
      await stub.stop();
    }
  });
});

describe("the background work guard", () => {
  const waitOn = (...taskIds: string[]) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_wait", name: "mcp__t3-code__t3_background_wait", input: { taskIds } }] } });
  const background = (lines: object[], inFlight: object[], extra: object = {}, threadId = "lane") =>
    guardBackground({ transcript_path: transcript(claudePrompt("Run the gate"), ...lines), background_tasks: inFlight, ...extra }, home("Robin"), threadId || undefined);

  test("sends back a turn that leaves its background shell task running with nothing waiting on it", async () => {
    const blocked = await background([...started("bgate1"), claudeSays("Done.")], [running("bgate1")]);
    expect(blocked?.reason).toContain('t3_background_wait with taskIds ["bgate1"]');
    expect(blocked?.reason).toContain("ask Robin");
  });

  test("names only the task nothing waits on", async () => {
    const blocked = await background([...started("bgate1"), ...started("btest2"), waitOn("btest2"), claudeSays("Done.")], [running("bgate1"), running("btest2")]);
    expect(blocked?.reason).toContain('taskIds ["bgate1"]');
  });

  test.each([
    ["the task ended", [...started("bgate1"), claudeSays("Done.")], [], {}, "lane"],
    ["a wait names it", [...started("bgate1"), waitOn("bgate1"), claudeSays("Done.")], [running("bgate1")], {}, "lane"],
    ["an earlier turn started it", [...started("bold1"), claudePrompt("Next"), claudeSays("Done.")], [running("bold1")], {}, "lane"],
    ["only a subagent runs", [claudeSays("Done.")], [running("a1", "subagent")], {}, "lane"],
    ["the stop was sent back once", [...started("bgate1"), claudeSays("Done.")], [running("bgate1")], { stop_hook_active: true }, "lane"],
    ["the session is outside T3", [...started("bgate1"), claudeSays("Done.")], [running("bgate1")], {}, ""],
  ] as const)("lets the stop through when %s", async (_, lines, inFlight, extra, threadId) => {
    expect(await background([...lines], [...inFlight], extra, threadId)).toBeUndefined();
  });
});

describe("the wake guard", () => {
  const conductor = "mcp:conductor-1";
  const waitLine = "Lane #12 runs its review panel.\n\nTL;DR: the panel runs.\n\n⏳ **Waiting on** lane #12's review panel and the merge queue for #140205";
  const checkLine = "Deployed.\n\n🔕 This thread **settles until its check at 25th Nov 08:00**";
  const scheduleTable = `create table scheduled_tasks (task_id text primary key, title text not null, prompt text not null, enabled integer not null, schedule_json text not null,
    project_id text not null, thread_id text, workspace_strategy_json text not null, model_selection_json text not null, runtime_mode text not null,
    interaction_mode text not null, created_by text not null, creation_source text not null, created_at text not null, updated_at text not null,
    next_run_at text, last_run_at text, last_run_status text not null, last_run_error text, run_count integer not null,
    webhook_token text, webhook_secret text, last_run_webhook_delivery_id text, thread_mode text not null default 'new_thread')`;

  function scheduled(where: string, threadId: string, nextRunAt: string | null, enabled = true, ran = nextRunAt === null) {
    const dir = join(where, ".t3/userdata");
    mkdirSync(dir, { recursive: true });
    const db = new Database(join(dir, "statev2.sqlite"));
    db.run(scheduleTable.replace("create table", "create table if not exists"));
    db.run(`insert into scheduled_tasks (task_id, title, prompt, enabled, schedule_json, project_id, thread_id, workspace_strategy_json, model_selection_json,
        runtime_mode, interaction_mode, created_by, creation_source, created_at, updated_at, next_run_at, last_run_at, last_run_status, run_count, thread_mode)
      values (?, 'check', 'check', ?, ?, 'p', ?, ?, ?, 'full-access', 'default', 'agent', 'mcp', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z', ?, ?, ?, ?, 'continue')`,
      [crypto.randomUUID(), enabled ? 1 : 0, JSON.stringify({ type: "once", runAt: nextRunAt && Number.isFinite(Date.parse(nextRunAt)) && new Date(nextRunAt).toISOString() === nextRunAt ? nextRunAt : "2026-11-20T08:00:00.000Z" }), threadId, JSON.stringify({ type: "root" }),
        JSON.stringify({ instanceId: "claudeAgent", model: "claude-opus-5-6", options: [{ id: "effort", value: "high" }] }), nextRunAt,
        ran ? "2026-11-20T08:00:00.000Z" : null, ran ? "succeeded" : "never", ran ? 1 : 0]);
    db.close();
  }

  const lone = { pid: 30, table: async () => "1 0 t3\n20 1 claude\n30 20 bun\n" };
  const ends = async (thread: Partial<ShellThread>, message = waitLine, event: object = {}, where = home("Robin"), others: Partial<ShellThread>[] = [], processes = lone) => {
    const threads = [{ id: conductor, title: "Conductor", projectId: "p", status: "completed", ...thread }, ...others] as ShellThread[];
    const routed = hookWith(() => async () => ({ threads }), { threadId: conductor, processes });
    const result = await routed("claude", async () => JSON.stringify({ transcript_path: transcript(claudePrompt("Relay it"), claudeSays(message)), last_assistant_message: message, ...event }), where);
    return result.stdout ? JSON.parse(result.stdout) as { decision: string; reason: string } : undefined;
  };
  const watching = (watch: object) => ({ pullRequests: [{ repository: "o/r", number: 140205, url: "https://github.com/o/r/pull/140205", snapshot: { state: "open" }, watch: { headSha: "abc", passed: true, failedChecks: [], awaitingApproval: [], checksPending: false, ...watch } }] });
  const queuedWatch = watching({});
  const watchTask = { kind: "monitor", taskId: "pull-request-watch:github.com/o/r#140205" };

  test("only the selected checkout skips the end-of-turn check", async () => {
    isolateGit();
    const root = home("Robin", { "guards.workflow-off-repos": "example/project" });
    const cwd = join(root, "dev/github.com/example/project");
    git(root, "init", "-q", cwd);
    git(cwd, "remote", "add", "origin", "https://github.com/example/project.git");
    expect((await ends({}, waitLine, { cwd: root }, root))?.decision).toBe("block");
    expect(await ends({}, waitLine, { cwd }, root)).toBeUndefined();
  });

  test("sends back once a top-level thread that ends on a wait line with nothing that can wake it", async () => {
    const blocked = await ends({});
    expect(blocked).toEqual({ decision: "block", reason: expect.stringContaining("nothing will wake this thread") });
    expect(blocked!.reason).toContain('watch_pull_request with until: "merged"');
    expect(await ends({}, waitLine, { stop_hook_active: true })).toBeUndefined();
  });

  test("sends back a check line with no scheduled check bound to the thread", async () => {
    expect(await ends({}, checkLine)).toMatchObject({ decision: "block" });
  });

  test("sends back a wait whose only PR watch ended with its checks, though the PR still waits in the merge queue", async () => {
    expect(await ends({ ...queuedWatch, pendingBackgroundTasks: [watchTask] })).toMatchObject({ decision: "block" });
  });

  test("sends back a wait whose only PR watch waits on an approval, which T3 does not hold the thread for", async () => {
    expect(await ends({ ...watching({ passed: false, awaitingApproval: ["deploy"] }), status: "running" })).toMatchObject({ decision: "block" });
  });

  test.each([
    ["held until merge, on a merged PR", { until: "merged" }, "merged"],
    ["held until merge, on a closed PR", { until: "merged" }, "closed"],
    ["by default with its checks done, on a merged PR", {}, "merged"],
  ])("lets a wait through whose watch, %s, T3 still awaits", async (_, watch, state) => {
    const ended = watching(watch);
    ended.pullRequests[0]!.snapshot.state = state;
    expect(await ends({ ...ended, status: "running" })).toBeUndefined();
  });

  const told = { until: "merged", passedChecks: ["test"], owedChecks: [] };
  const ciLine = "The description is updated.\n\n⏳ **Waiting on** refreshed CI for [#140205](https://github.com/o/r/pull/140205) · Mode: Auto";

  test.each([
    ["still runs", { passed: false, checksPending: true }],
    ["is done", {}],
  ])("sends back a wait on CI that %s again at a commit whose pass T3 already told, held until merge", async (_, rerun) => {
    const blocked = await ends({ ...watching({ ...told, ...rerun }), pendingBackgroundTasks: [{ ...watchTask, awaited: true }] }, ciLine);
    expect(blocked).toEqual({ decision: "block", reason: expect.stringContaining("T3 announces passed checks once per commit") });
    expect(blocked!.reason).toContain("gh pr checks 140205 --repo o/r --watch");
  });

  test.each(["ci on #140205", "the checks (all 20) of #140205", "Checks"])("sends back a wait on %s, in any case and beside brackets", async (event) => {
    expect(await ends(watching(told), `⏳ **Waiting on** ${event}`)).toMatchObject({ decision: "block" });
  });

  test("sends back a wait on CI in a thread that another machine delegated, which nothing else wakes either", async () => {
    expect(await ends({ ...watching(told), delegatedFrom: { environmentId: "env-2", threadId: "mcp:x" } }, ciLine)).toMatchObject({ decision: "block" });
  });

  test.each([
    ["whose pass T3 has not told at this commit", watching({ ...told, passed: false, passedChecks: [], checksPending: true }), ciLine],
    ["whose other checks T3 still owes a wake for", watching({ ...told, owedChecks: ["deploy"], checksPending: true }), ciLine],
    ["after a push, while T3 still holds the pass of the commit before it", watching({ ...told, checksPending: undefined }), ciLine],
    ["read by a T3 that does not say which checks it told", watching({ until: "merged" }), ciLine],
    ["when the closing line waits on a person, not on CI", watching(told), "CI is green.\n\n⏳ **Waiting on** a review of [#140205](https://github.com/o/r/pull/140205)"],
    ["when the closing line waits on a person and names CI in brackets", watching(told), "⏳ **Waiting on** a review of #140205 (CI is green) · Mode: Auto"],
    ["on a merged PR, whose merge wakes the thread", { pullRequests: [{ ...watching(told).pullRequests[0]!, snapshot: { state: "merged" } }] }, ciLine],
    ["while a delegated lane runs", { ...watching(told), pendingBackgroundTasks: [{ ...watchTask, awaited: true }, { kind: "subagent", childThreadId: "thread:lane" }] }, ciLine],
    ["in a thread that waits on another thread", { ...watching(told), blockedOnThreadWait: true }, ciLine],
    ["in a snoozed thread", { ...watching(told), snoozedUntil: "2999-01-01T00:00:00Z" }, ciLine],
  ])("lets a wait through %s", async (_, thread, line) => {
    expect(await ends(thread as Partial<ShellThread>, line)).toBeUndefined();
  });

  test("reads only the PRs that the closing line names, and every watch when it names none", async () => {
    const [first] = watching(told).pullRequests;
    const running = { ...watching({ ...told, passed: false, passedChecks: [], checksPending: true }).pullRequests[0]!, number: 7, url: "https://github.com/o/r/pull/7" };
    const both = { pullRequests: [first!, running] };
    expect(await ends(both, ciLine)).toMatchObject({ decision: "block" });
    expect(await ends(both, "⏳ **Waiting on** CI for #7")).toBeUndefined();
    expect(await ends(both, "⏳ **Waiting on** CI")).toBeUndefined();
  });

  test("lets a wait on CI through when a scheduled check of the thread will read it", async () => {
    const where = home("Robin");
    scheduled(where, conductor, "2999-01-01T00:00:00.000Z");
    expect(await ends(watching(told), ciLine, {}, where)).toBeUndefined();
  });

  test("sends back a wait whose only watch, by default with its checks done, is on a closed PR, which T3 no longer awaits", async () => {
    const closed = watching({});
    closed.pullRequests[0]!.snapshot.state = "closed";
    expect(await ends({ ...closed, status: "running" })).toMatchObject({ decision: "block" });
  });

  test("sends back a wait whose only watch until merge is on a PR its stack dismissed, which T3 no longer awaits", async () => {
    const dismissed = watching({ until: "merged" });
    expect(await ends({ pullRequests: [{ ...dismissed.pullRequests[0]!, source: "stack-dismissed" }], status: "running" })).toMatchObject({ decision: "block" });
  });

  test("lets a wait through after a push, when T3 cleared checksPending and kept the old result", async () => {
    const pushed = watching({});
    delete (pushed.pullRequests[0]!.watch as { checksPending?: boolean }).checksPending;
    expect(await ends({ ...pushed, status: "running" })).toBeUndefined();
  });

  test.each([
    ["a PR watch held until merge, while T3 shows no task of the running turn", { ...watching({ until: "merged" }), status: "running", pendingBackgroundTasks: [] }],
    ["a PR watch held until merge, which T3 awaits between turns", { ...watching({ until: "merged" }), pendingBackgroundTasks: [{ ...watchTask, awaited: true }] }],
    ["a PR watch whose checks still run, while T3 shows no task of the running turn", { ...watching({ passed: false, checksPending: true }), status: "running", pendingBackgroundTasks: [] }],
    ["a delegated lane still running", { pendingBackgroundTasks: [{ kind: "subagent", childThreadId: "thread:lane" }] }],
    ["a thread wait", { blockedOnThreadWait: true }],
    ["a snooze the person set", { snoozedUntil: "2999-01-01T00:00:00Z" }],
    ["a pending question card", { pendingRuntimeRequest: { id: "card-1", kind: "user_input" } }],
    ["a parent thread it runs under as a subagent", { lineage: { parentThreadId: "mcp:conductor-0", relationshipToParent: "subagent" } }],
    ["a delegation from another machine", { delegatedFrom: { environmentId: "env-2", threadId: "mcp:x" } }],
  ])("lets a wait line through when the thread has %s", async (_, thread) => {
    expect(await ends(thread as Partial<ShellThread>)).toBeUndefined();
  });

  test.each([
    ["a side chat", { parentThreadId: "mcp:conductor-0", relationshipToParent: "fork", sideChat: true }],
    ["a workflow agent step", { parentThreadId: null, relationshipToParent: null, rootThreadId: "workflow:run-1", workflowStep: true }],
  ])("lets %s through, which T3 keeps out of its top-level list", async (_, lineage) => {
    expect(await ends({ lineage } as Partial<ShellThread>)).toBeUndefined();
  });

  test("sends back a fork, which T3 shows as a top-level thread, though it has a parent", async () => {
    expect(await ends({ lineage: { parentThreadId: "mcp:conductor-0", relationshipToParent: "fork" } })).toMatchObject({ decision: "block" });
  });

  test("lets a wait line through in a model session that another session started, such as codex exec in a lane", async () => {
    const nested = { pid: 40, table: async () => "1 0 t3\n20 1 claude\n30 20 bash\n35 30 codex\n40 35 bun\n" };
    expect(await ends({}, waitLine, {}, home("Robin"), [], nested)).toBeUndefined();
  });

  test("lets a wait line through while a child thread of this one runs", async () => {
    expect(await ends({}, waitLine, {}, home("Robin"), [{ id: "thread:lane", title: "Lane", projectId: "p", status: "running", lineage: { parentThreadId: conductor, relationshipToParent: "subagent" } }])).toBeUndefined();
  });

  test("lets a wait line through while Claude runs a background agent or shell, which wakes it when it ends, or a session cron", async () => {
    expect(await ends({}, waitLine, { background_tasks: [{ id: "a1", type: "local_agent", status: "running" }] })).toBeUndefined();
    expect(await ends({}, waitLine, { background_tasks: [{ id: "b1", type: "shell", status: "running" }] })).toBeUndefined();
    expect(await ends({}, waitLine, { session_crons: [{ id: "c1" }] })).toBeUndefined();
  });

  test.each([
    ["runs later", "2999-01-01T00:00:00.000Z"],
    ["is due and T3 has not run it yet", "2026-11-21T08:00:00.000Z"],
  ])("lets a wait or check line through when an enabled scheduled task bound to the thread %s", async (_, nextRunAt) => {
    const where = home("Robin");
    scheduled(where, conductor, nextRunAt);
    expect(await ends({}, checkLine, {}, where)).toBeUndefined();
    expect(await ends({}, waitLine, {}, where)).toBeUndefined();
  });

  test.each([
    ["is turned off", (where: string) => scheduled(where, conductor, "2999-01-01T00:00:00.000Z", false)],
    ["ran for the last time", (where: string) => scheduled(where, conductor, null)],
    ["is bound to another thread", (where: string) => scheduled(where, "mcp:other", "2999-01-01T00:00:00.000Z")],
    ["has a next run that is no time", (where: string) => scheduled(where, conductor, "soon")],
    ["has a next run in a form T3 does not write", (where: string) => scheduled(where, conductor, "Sat, 21 Nov 2026 08:00:00 GMT")],
    ["has a next run at a time that does not exist", (where: string) => scheduled(where, conductor, "2026-11-24T00:99:00.000Z")],
  ])("sends back a check line whose scheduled task %s", async (_, arrange) => {
    const where = home("Robin");
    arrange(where);
    expect(await ends({}, checkLine, {}, where)).toMatchObject({ decision: "block" });
  });

  test.each([
    "Done.\n\n➡️ You can **settle** this thread",
    "TL;DR: merged.\n\n💤 This thread **snoozes until 14th Nov 22:00**",
    "⏳ **Waiting on** CI\n\nThen I merge it, and you can settle.",
  ])("leaves a turn alone that does not close on a wait or check line: %s", async (message) => {
    expect(await ends({}, message)).toBeUndefined();
  });

  test("lets the stop through when the kill switch is on or T3 cannot be read", async () => {
    const off = home("Robin");
    mkdirSync(join(off, ".config/hedge"), { recursive: true });
    writeFileSync(join(off, killSwitch), "");
    expect(await ends({}, waitLine, {}, off)).toBeUndefined();
    const down = async () => { throw new Error("T3 down"); };
    const routed = hookWith(() => down, { threadId: conductor, processes: lone });
    expect((await routed("claude", async () => JSON.stringify({ transcript_path: transcript(claudePrompt("Go"), claudeSays(waitLine)) }), home("Robin"))).stdout).toBe("");
  });

  test("lets the stop through when the deadline the hook started ends during the wake check", async () => {
    const ends: (() => void)[] = [];
    const deadline = () => new Promise<void>((resolve) => { ends.push(resolve); });
    const wakeStalls = { pid: 30, table: () => new Promise<string>(() => { ends[0]?.(); }) };
    const threads = [{ id: conductor, title: "Conductor", projectId: "p", status: "completed" }] as ShellThread[];
    const routed = hookWith(() => async () => ({ threads }), { threadId: conductor, processes: wakeStalls, deadline });
    expect((await routed("claude", async () => JSON.stringify({ transcript_path: transcript(claudePrompt("Go"), claudeSays(waitLine)) }), home("Robin"))).stdout).toBe("");
  });

  test("lets the stop through when a read in the wake check that does not yield runs past the deadline", async () => {
    let clock = 0;
    const slowRead = { pid: 30, table: async () => { clock += 10_001; return lone.table(); } };
    const threads = [{ id: conductor, title: "Conductor", projectId: "p", status: "completed" }] as ShellThread[];
    const routed = hookWith(() => async () => ({ threads }), { threadId: conductor, processes: slowRead, deadline: () => new Promise<void>(() => {}), now: () => clock });
    expect((await routed("claude", async () => JSON.stringify({ transcript_path: transcript(claudePrompt("Go"), claudeSays(waitLine)), cwd: "/" }), home("Robin"))).stdout).toBe("");
  });

  test("lets the stop through when the check does not answer before the deadline the hook passes on", async () => {
    const stalled = { pid: 30, table: () => new Promise<string>(() => {}) };
    const threads = [{ id: conductor, title: "Conductor", projectId: "p", status: "completed" }] as ShellThread[];
    const routed = hookWith(() => async () => ({ threads }), { threadId: conductor, processes: stalled, deadline: async () => {} });
    expect((await routed("claude", async () => JSON.stringify({ transcript_path: transcript(claudePrompt("Go"), claudeSays(waitLine)), cwd: "/" }), home("Robin"))).stdout).toBe("");
  });

  test("the installed runner returns the ask-guard block and exits cleanly without hanging on the deadline timer", async () => {
    const hookHome = home("Robin");
    const stopDir = join(hookHome, ".config/hedge/hooks/Stop");
    mkdirSync(stopDir, { recursive: true });
    symlinkSync(join(import.meta.dir, "ask-guard.ts"), join(stopDir, "ask-guard.ts"));
    symlinkSync(join(import.meta.dir, "../../base/hooks/run.ts"), join(hookHome, ".config/hedge/hooks/run.ts"));
    const bgTurn = transcript(
      claudePrompt("Go"),
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "sleep 60", run_in_background: true } }] } },
      { type: "user", isMeta: true, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "running in background with ID: bg1" }] }, toolUseResult: { backgroundTaskId: "bg1" } },
      claudeSays("Done."),
    );
    const blocked = Bun.spawn([process.execPath, join(hookHome, ".config/hedge/hooks/run.ts"), "claude", "Stop"], {
      env: { ...process.env, HOME: hookHome, T3CODE_THREAD_ID: conductor },
      stdin: new Blob([JSON.stringify({ transcript_path: bgTurn, background_tasks: [{ id: "bg1", type: "shell", status: "running" }] })]),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await blocked.exited).toBe(0);
    expect(JSON.parse(await new Response(blocked.stdout).text())).toMatchObject({ decision: "block", reason: expect.stringContaining("bg1") });

    const quiet = Bun.spawn([process.execPath, join(hookHome, ".config/hedge/hooks/run.ts"), "claude", "Stop"], {
      env: { ...process.env, HOME: hookHome, T3CODE_THREAD_ID: conductor },
      stdin: new Blob([JSON.stringify({ transcript_path: transcript(claudePrompt("Go"), claudeSays("Done.")), cwd: "/" })]),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await quiet.exited).toBe(0);
    expect(await new Response(quiet.stdout).text()).toBe("");
  });

  test("reads the final message from a Codex transcript when the event names none", async () => {
    const threads = [{ id: conductor, title: "Conductor", projectId: "p", status: "completed" }] as ShellThread[];
    const routed = hookWith(() => async () => ({ threads }), { threadId: conductor, processes: lone });
    const lines = [codexPrompt("Relay it"), codexSays(waitLine)];
    const { stdout } = await routed("codex", async () => JSON.stringify({ transcript_path: transcript(...lines) }), home("Robin"));
    expect(JSON.parse(stdout).reason).toContain("nothing will wake this thread");
  });
});

describe("the hook's T3 read", () => {
  // A T3 CLI that hangs on the calls `hangs` picks, until the limit the hook gave it, and runs the stub's CLI otherwise.
  const slowCli = (hangs: (call: number) => boolean) => {
    const calls: { argv: string; ms: number }[] = [];
    const clock: T3Clock & { at: number } = {
      at: 0,
      now: () => clock.at,
      cli: (ms): RunT3Cli => (server, argv) => {
        calls.push({ argv: argv.slice(0, 3).join(" "), ms });
        if (!hangs(calls.length)) return t3CliRunner({ timeoutMs: ms })(server, argv);
        clock.at += ms;
        return { status: null, stdout: "", error: `timed out after ${ms} ms` };
      },
      timer: realT3Clock.timer,
    };
    return { clock, calls };
  };

  test("retries a timeout, and stops inside the wake check's deadline", async () => {
    const lone: ShellThread = { id: "lone", title: "lone", projectId: "p", status: "idle" };
    const stub = await startT3Stub({ shell: { projects: [], threads: [lone] } });
    try {
      const slow = slowCli((call) => call === 1);
      expect((await liveShell(stub.home, slow.clock)("lone")).threads).toEqual([lone]);
      expect(slow.calls.map(({ argv }) => argv)).toEqual(["auth session issue", "auth session issue", "auth session revoke"]);
      const hung = slowCli(() => true);
      await expect(liveShell(stub.home, hung.clock)("lone")).rejects.toThrow(`timed out after ${askGuardT3.callMs} ms`);
      expect(hung.calls.map(({ argv }) => argv)).toEqual(["auth session issue", "auth session issue"]);
      expect(hung.clock.at).toBeLessThanOrEqual(stopCheckDeadlineMs);
      expect(askGuardT3.budgetMs).toBeLessThanOrEqual(stopCheckDeadlineMs);
    } finally { await stub.stop(); }
  });
});

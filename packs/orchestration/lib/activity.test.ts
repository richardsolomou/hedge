import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { startT3Stub, type T3Fixture, type T3Stub } from "../../base/lib/t3/testing.ts";
import { listLinkedThreads } from "../../base/lib/t3/index.ts";
import { ownedLinks, readT3Threads } from "../../pull-requests/lib/pr-owners.ts";
import { readOpenWork, runActivity } from "./activity.ts";
import { linkedEnvironment, linkedItem, linkedThread, linkedTools, minutesAgo, shellThread, type LinkedThreadFixture } from "./testing.ts";

const command = join(import.meta.dir, "..", "commands", "activity.ts");
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function stub(fixture: T3Fixture): Promise<T3Stub> {
  const started = await startT3Stub(fixture);
  cleanups.push(() => started.stop());
  return started;
}

const linkedThreads: LinkedThreadFixture[] = [
  linkedThread("mcp:linked-busy", { status: "running", runtimeMode: "auto", updatedAt: minutesAgo(5), pullRequests: [{ host: "github.com", repository: "acme/app", number: 7, url: "https://github.com/acme/app/pull/7", source: "agent", state: null }] }),
  linkedThread("mcp:linked-done", { status: "completed", updatedAt: minutesAgo(90), branch: "feature/done", items: [
    linkedItem("user_message", "Old ask", { updatedAt: minutesAgo(200) }),
    linkedItem("assistant_message", "Done."),
    linkedItem("user_message", "Ship it", { updatedAt: minutesAgo(80) }),
    linkedItem("user_message", "agent note", { createdBy: "agent", creationSource: "mcp", updatedAt: minutesAgo(80) }),
  ] }),
  linkedThread("mcp:linked-child", { status: "idle", parentThreadId: "mcp:linked-busy", updatedAt: minutesAgo(10), pullRequests: [{ host: "github.com", repository: "acme/app", number: 8, url: "https://github.com/acme/app/pull/8", source: "agent", state: null }] }),
  linkedThread("mcp:linked-settled", { status: "completed", settled: true, updatedAt: minutesAgo(400) }),
];

function fixture(links = [linkedEnvironment]): T3Fixture {
  return {
    shell: {
      projects: [{ id: "project-local", title: "Local project", workspaceRoot: "/work/local" }],
      threads: [
        shellThread("mcp:local-busy", { status: "running", runtimeMode: "full-access", activeRunId: "run-1", latestRunStartedAt: minutesAgo(2), modelSelection: { model: "model-b" } }),
        shellThread("mcp:local-idle", { status: "completed", latestRunCompletedAt: minutesAgo(30), latestUserAuthoredMessageAt: minutesAgo(40) }),
      ],
    },
    archived: { projects: [], threads: [shellThread("mcp:local-archived", { archivedAt: minutesAgo(100), latestRunCompletedAt: minutesAgo(120) })] },
    turnItems: { "mcp:local-idle": [{ item: { type: "user_message", createdBy: "user", text: "Local ask", startedAt: minutesAgo(40) } }] },
    links,
    tools: linkedTools(linkedThreads),
  };
}

async function activity(t3: T3Stub, ...args: string[]) {
  const lines: string[] = [];
  const code = await runActivity(args, { home: t3.home, host: "this-box", print: (line) => lines.push(line) });
  return { code, output: lines.join("\n") };
}

test("hedge activity lists this machine and each linked environment from the local T3 server, with no peers.json", async () => {
  const t3 = await stub(fixture());
  const child = Bun.spawn(["bun", command], { env: { ...Bun.env, HOME: t3.home, HEDGE_SETTINGS: "{}" }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);

  expect(stderr).toBe("");
  expect(code).toBe(0);
  expect(existsSync(join(t3.home, ".config", "hedge", "peers.json"))).toBe(false);
  expect(stdout).toBe([
    hostname(),
    `  * running ${minutesAgo(2)} Local project: Thread mcp:local-busy`,
    "    mcp:local-busy model-b /work/local",
    `    completed ${minutesAgo(30)} Local project: Thread mcp:local-idle`,
    "    mcp:local-idle  /work/local",
    `    idle ${minutesAgo(120)} Local project: Thread mcp:local-archived`,
    "    mcp:local-archived  /work/local",
    "devbox-2",
    `  * running ${minutesAgo(5)} Linked project: Thread mcp:linked-busy`,
    "    mcp:linked-busy model-a ",
    `    idle ${minutesAgo(10)} Linked project: Thread mcp:linked-child`,
    "    mcp:linked-child model-a ",
    `    completed ${minutesAgo(90)} Linked project: Thread mcp:linked-done`,
    "    mcp:linked-done model-a ",
    `    completed ${minutesAgo(400)} Linked project: Thread mcp:linked-settled`,
    "    mcp:linked-settled model-a ",
    "",
  ].join("\n"));
});

test("--open lists the open top-level threads of every machine with the PRs their subagent threads link", async () => {
  const t3 = await stub(fixture());
  const { code, output } = await activity(t3, "--open");
  const reports = JSON.parse(output);

  expect(code).toBe(0);
  expect(reports.map((report: { host: string; work: { id: string }[] }) => [report.host, report.work.map((work) => work.id)])).toEqual([
    ["this-box", ["mcp:local-busy", "mcp:local-idle"]],
    ["devbox-2", ["mcp:linked-busy", "mcp:linked-done"]],
  ]);
  expect(reports[0].work[0].runtimeMode).toBe("full-access");
  expect(reports[1].work[0]).toMatchObject({
    title: "Thread mcp:linked-busy", project: "Linked project", status: "running", runtimeMode: "auto", waiting: false, updatedAt: minutesAgo(5),
    pullRequests: [{ repository: "acme/app", number: 7, url: "https://github.com/acme/app/pull/7" }, { repository: "acme/app", number: 8, url: "https://github.com/acme/app/pull/8" }],
  });
});

test("--open distinguishes a task that needs the user from a normal wait and a finished task", async () => {
  const monitor = { kind: "monitor", awaited: true };
  const login = { kind: "command", awaited: true, needsUserAction: true };
  const threads = [
    shellThread("mcp:login", { pendingBackgroundTasks: [monitor, login] }),
    shellThread("mcp:watch", { pendingBackgroundTasks: [monitor] }),
    shellThread("mcp:done", { pendingBackgroundTasks: [] }),
  ];
  const t3 = await stub({ shell: { projects: [], threads } });
  const { code, output } = await activity(t3, "--open", "--local");
  expect(code).toBe(0);
  expect(JSON.parse(output)[0].work).toMatchObject([
    { id: "mcp:login", waiting: true },
    { id: "mcp:watch", waiting: false },
    { id: "mcp:done", waiting: false },
  ]);
});

test("--since lists the top-level threads the user wrote in since then, with their messages from then on", async () => {
  const t3 = await stub(fixture());
  const { code, output } = await activity(t3, "--since", minutesAgo(150));
  const reports = JSON.parse(output);

  expect(code).toBe(0);
  expect(reports[0].work.map((work: { id: string; messages: string[] }) => [work.id, work.messages])).toEqual([["mcp:local-idle", ["Local ask"]]]);
  expect(reports[1].work).toEqual([{ id: "mcp:linked-done", title: "Thread mcp:linked-done", project: "Linked project", status: "completed", branch: "feature/done", pullRequests: [], messages: ["Ship it"] }]);
});

test("--since keeps a user message longer than one read whole", async () => {
  const long = "y".repeat(60_000);
  const t3 = await stub({ ...fixture(), tools: linkedTools([
    linkedThread("mcp:linked-long", { status: "completed", updatedAt: minutesAgo(10), items: [linkedItem("user_message", long, { itemId: "long-ask", updatedAt: minutesAgo(10) })] }),
  ]) });
  const reports = JSON.parse((await activity(t3, "--since", minutesAgo(150))).output);

  expect(reports[1].work.map((work: { id: string; messages: string[] }) => [work.id, work.messages.map((message) => message.length)])).toEqual([["mcp:linked-long", [60_000]]]);
  expect(reports[1].work[0].messages[0]).toBe(long);
});

test("a host reads one machine: a linked environment by label or id, or this one by name", async () => {
  const t3 = await stub(fixture());

  const linked = JSON.parse((await activity(t3, "devbox-2", "--thread", "mcp:linked-done")).output);
  expect(linked).toHaveLength(1);
  expect(linked[0].host).toBe("devbox-2");
  expect(linked[0].thread.thread.threadId).toBe("mcp:linked-done");

  const local = JSON.parse((await activity(t3, "--local", "--json", "--limit", "1")).output);
  expect(local.map((report: { host: string; threads: { id: string }[] }) => [report.host, report.threads.map((thread) => thread.id)])).toEqual([["this-box", ["mcp:local-busy", "mcp:local-idle"]]]);

  await expect(activity(t3, "nowhere")).rejects.toThrow("No linked environment nowhere. Linked: devbox-2.");
  const words = JSON.parse((await activity(t3, "env-linked", "--thread", "mcp:linked-done", "--words")).output);
  expect(words).toEqual([{ host: "devbox-2", words: [
    { thread: "mcp:linked-done", id: expect.any(String), text: "Old ask", answered: "", at: minutesAgo(200), source: "typed" },
    { thread: "mcp:linked-done", id: expect.any(String), text: "Ship it", answered: "Done.", at: minutesAgo(80), source: "typed" },
  ] }]);
});

test("a linked environment that cannot answer is named with its reason, and the command exits 1", async () => {
  const t3 = await stub(fixture([{ ...linkedEnvironment, status: "expired", lastError: "link expired" }]));
  const { code, output } = await activity(t3);

  expect(code).toBe(1);
  expect(output).toContain("devbox-2: its link expired. Link it again in T3 Code's Settings → Connections.");
});

test("without a running T3 server, hedge activity says so and exits 1 at once", async () => {
  const home = mkdtempSync(join(tmpdir(), "hedge-no-t3-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const child = Bun.spawn(["bun", command], { env: { ...Bun.env, HOME: home, HEDGE_SETTINGS: "{}" }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);

  expect(code).toBe(1);
  expect(stdout).toBe("");
  expect(stderr).toBe(`hedge: T3 is not running on this machine: no server-runtime.json in ${join(home, ".t3", "userdata")}. Start T3 Code, then try again.\n`);
});

test("a thread that awaits a shell command or waits on another thread is busy, and one with a plain background command is not", async () => {
  const t3 = await stub({
    shell: {
      projects: [{ id: "project-local", title: "Local project", workspaceRoot: "/work/local" }],
      threads: [
        shellThread("mcp:awaits-shell", { status: "completed", pendingBackgroundTasks: [{ kind: "command", awaited: true }] }),
        shellThread("mcp:waits-on-thread", { status: "completed", blockedOnThreadWait: true }),
        shellThread("mcp:dev-server", { status: "completed", pendingBackgroundTasks: [{ kind: "command" }] }),
      ],
    },
    archived: { projects: [], threads: [] },
    links: [],
  });
  const { output } = await activity(t3);
  const busy = output.split("\n").filter((line) => line.startsWith("  * ")).map((line) => line.split("Thread ").at(-1));
  expect(busy.sort()).toEqual(["mcp:awaits-shell", "mcp:waits-on-thread"]);
});

test("open work leaves out a PR link a thread or its subagent dismissed from a stack", async () => {
  const link = (number: number, source = "agent") => ({ repository: "acme/app", number, url: `https://github.com/acme/app/pull/${number}`, source });
  const shell = { projects: [], threads: [
    shellThread("mcp:root", { pullRequests: [link(1, "stack-dismissed"), link(2)] }),
    shellThread("mcp:kid", { lineage: { parentThreadId: "mcp:root", rootThreadId: "mcp:root" }, pullRequests: [link(3, "stack-dismissed"), link(4)] }),
  ] };
  const work = await readOpenWork({ getShell: async () => shell } as never);
  expect(work.map((thread) => thread.pullRequests.map((pr) => pr.number))).toEqual([[2, 4]]);
});

const pull = (number: number) => ({
  host: "github.com", repository: "acme/app", number, url: `https://github.com/acme/app/pull/${number}`, source: "agent",
  watching: true, state: "open", title: "Fix", headBranch: "fix", baseBranch: "main", isDraft: false, stack: null,
});

test("--open follows the linked thread's PR pages when its summary is short", async () => {
  const summary = linkedThread("mcp:stack", { openPullRequestCount: 3, pullRequestCount: 3, pullRequests: [pull(1)] });
  const tools = linkedTools([summary, linkedThread("mcp:small", { pullRequestCount: 9, openPullRequestCount: 1, pullRequests: [pull(4)] })]);
  const t3 = await stub({ ...fixture(), tools: (name, args) => {
    if (name !== "list_thread_pull_requests" || args.threadId !== summary.threadId || args.environmentId !== "env-linked") return tools(name, args);
    const all = [pull(1), { ...pull(4), state: "merged" }, pull(2), { ...pull(3), state: null }];
    const prs = Array.isArray(args.states) ? all.filter((pr) => (args.states as string[]).includes(pr.state ?? "")) : all;
    if (args.cursor === "more") return { pullRequests: prs.slice(2), chains: [], nextCursor: null };
    return { pullRequests: prs.slice(0, 2), chains: [], nextCursor: prs.length > 2 ? "more" : null };
  } });
  const { code, output } = await activity(t3, "--open", "devbox-2");
  expect(code).toBe(0);
  expect(JSON.parse(output)[0].work[0].pullRequests.map((pr: { number: number }) => pr.number)).toEqual([1, 2, 3]);
});

test("--open keeps forks independent, including when their parent settled, and distinguishes a watch from a question", async () => {
  const tools = linkedTools([
    linkedThread("mcp:fork", { parentThreadId: "mcp:settled", relationshipToParent: "fork", status: "waiting", waitingForInput: false, pullRequests: [pull(1)] }),
    linkedThread("mcp:sub", { parentThreadId: "mcp:fork", relationshipToParent: "subagent", pullRequests: [pull(2), { ...pull(3), source: "stack-dismissed" }] }),
    linkedThread("mcp:question", { parentThreadId: "mcp:fork", relationshipToParent: "fork", status: "waiting", waitingForInput: true }),
  ]);
  const local = fixture();
  local.shell.threads.push(shellThread("mcp:local-fork", { lineage: { parentThreadId: "mcp:local-idle", relationshipToParent: "fork" }, pullRequests: [pull(4)] }));
  local.shell.threads.push(shellThread("mcp:child", { lineage: { parentThreadId: "mcp:gone", rootThreadId: "mcp:local-fork" }, pendingRuntimeRequest: {}, pullRequests: [pull(5)] }));
  const t3 = await stub({ ...local, tools });
  const { output } = await activity(t3, "--open");
  const [here, linked] = JSON.parse(output);
  expect(linked.work).toMatchObject([
    { id: "mcp:fork", waiting: false, pullRequests: [{ number: 1 }, { number: 2 }] },
    { id: "mcp:question", waiting: true, pullRequests: [] },
  ]);
  expect(here.work.at(-1)).toMatchObject({ id: "mcp:local-fork", waiting: true, pullRequests: [{ number: 4 }, { number: 5 }] });
});

test.each([null, "same"])("--open marks the machine unread when a short PR list returns cursor %s", async (nextCursor) => {
  const tools = linkedTools([linkedThread("mcp:stack", { openPullRequestCount: 2, pullRequests: [pull(1)] })]);
  const t3 = await stub({ ...fixture(), tools: (name, args) => name === "list_thread_pull_requests"
    ? { pullRequests: [pull(1), pull(1)], chains: [], nextCursor } : tools(name, args) });
  const { code, output } = await activity(t3, "--open");
  expect(code).toBe(1);
  expect(JSON.parse(output)[1].error).toContain(nextCursor ? "cursor same again" : "incomplete PR list");
});

test("remote ownership checks the complete list, ignores dismissed links and tolerates a PR merging during the read", async () => {
  const first = linkedThread("mcp:first", { openPullRequestCount: 3, pullRequests: [pull(1)] });
  const tools = linkedTools([first, linkedThread("mcp:other", { pullRequests: [{ ...pull(2), source: "stack-dismissed" }] })]);
  const t3 = await stub({ ...fixture(), tools: (name, args) => {
    if (name === "list_thread_pull_requests") return { pullRequests: first.openPullRequestCount === 3 ? [pull(1), pull(3)] : [pull(1), pull(2)], chains: [], nextCursor: null };
    if (name === "t3_thread_read") {
      first.openPullRequestCount = 2;
      return { thread: first, items: [], hasMore: false, nextPosition: null };
    }
    return tools(name, args);
  } });
  const threads = await readT3Threads(t3.home, linkedEnvironment.environmentId);
  expect(ownedLinks(threads ?? [], first.threadId)).toEqual([pull(1).url, pull(2).url]);
});

test("--open counts a linked PR without a snapshot as open even after expanding its thread", async () => {
  const unknown = { ...pull(2), state: null };
  const tools = linkedTools([
    linkedThread("mcp:known", { openPullRequestCount: 1, pullRequests: [unknown] }),
    linkedThread("mcp:short", { openPullRequestCount: 2, pullRequests: [pull(1)] }),
  ]);
  const t3 = await stub({ ...fixture(), tools: (name, args) => {
    if (name !== "list_thread_pull_requests" || args.threadId !== "mcp:short") return tools(name, args);
    return { pullRequests: [pull(1), unknown], chains: [], nextCursor: null };
  } });
  const { code, output } = await activity(t3, "--open", "devbox-2");
  expect(code).toBe(0);
  expect(JSON.parse(output)[0].work[0].pullRequests).toHaveLength(1);
  expect(JSON.parse(output)[0].work[1].pullRequests).toHaveLength(2);
});

test("short PR lists expand concurrently with bounded fanout and keep thread order", async () => {
  const threads = Array.from({ length: 12 }, (_, i) => linkedThread(String(i), { openPullRequestCount: 1 }));
  let active = 0, peak = 0;
  const client = {
    async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
      if (name === "t3_thread_list") return { threads, nextCursor: null } as T;
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return { pullRequests: [pull(Number(args.threadId))], nextCursor: null } as T;
    },
  };
  const result = await listLinkedThreads(client, "env-linked", { expandPullRequests: true });
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThan(threads.length);
  expect(result.map((thread) => thread.pullRequests?.[0]?.number)).toEqual(threads.map((_, i) => i));
});

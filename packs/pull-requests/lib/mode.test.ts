import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { t3CliRunner, type RunT3Cli, type ShellThread, type T3Server } from "../../base/lib/t3/index.ts";
import { readThreadWords } from "../../../src/integrations/t3/index.ts";
import { startT3Stub, writeT3EventStore } from "../../../src/integrations/t3/testing.ts";
import { gitEnv, tempDirs } from "../../../src/testing/git.ts";
import { ledgerPath, localLedger, type Env, type LedgerEvent, type ModeGrant } from "./decision-ledger.ts";
import { modeCommand, type ModeContext } from "./mode-cli.ts";
import { chainOf, commandModes, commandT3, grantedBy, grantOf, hookT3, lineage, modeQuestion, realT3Clock, retryT3Timeout, startedFromSlack, t3Threads, threadMode, type T3Clock } from "./mode.ts";
import { slackThreadId, recordSlackStart } from "../../base/lib/slack-started.ts";
import { t3ThreadWords, type ThreadWord } from "./proof-answers.ts";
import { realGateIO } from "../../guards/lib/merge-gate.ts";
import { cleanFixtures, profileRemote } from "./proof-testing.ts";

const disclosure = "Full merges pull requests in every repository this scope covers on its own, also where a repository wants your approval for each one.";

const modeOf = async (events: LedgerEvent[], threads: ShellThread[], at: string, repository?: string) => threadMode(await grantOf(events, at, async () => threads)).of(repository);

const temp = tempDirs();
afterEach(() => { cleanFixtures(); temp.cleanup(); });

const settings = (values: Record<string, unknown>) => ({ HEDGE_SETTINGS: JSON.stringify(values) });
const thread = (id: string, parent?: string): ShellThread => ({ id, title: id, projectId: "p", status: "idle", ...parent ? { lineage: { parentThreadId: parent } } : {} });
const grant = (mode: ModeGrant["mode"], target: string, at = "2026-11-27T08:00:00.000Z"): ModeGrant => ({ type: "mode", mode, for: target, words: `2026-11-27 "mode ${mode}"`, thread: target, message: `m-${mode}-${at}`, machine: "box", at });

function ledgerHome(events: LedgerEvent[] | "unreadable") {
  const home = temp.make("mode-ledger-");
  mkdirSync(dirname(ledgerPath(home)), { recursive: true });
  if (events === "unreadable") mkdirSync(ledgerPath(home));
  else writeFileSync(ledgerPath(home), events.map((event) => `${JSON.stringify(event)}\n`).join(""));
  return home;
}

const noLineage = (problem: string) => `No mode: the T3 lineage of thread lane could not be read (${problem}). Hedge gives no lower or higher mode in its place. Run the same command again once; when it fails again, stop and ask the user`;

describe("the answer that grants a mode", () => {
  test("only a mode option, as the question tool returns it, grants that mode", () => {
    expect(grantedBy("mode full")).toBe("full");
    expect(grantedBy("Mode Auto (Recommended)")).toBe("auto");
    expect(grantedBy('2026-11-27 "mode supervised"')).toBe("supervised");
    expect(modeQuestion("lane-1")).toBe("Which mode should thread lane-1 run in?");
  });

  test("any other text grants nothing, however close", () => {
    for (const text of ["Mode full.", "Run this task in full mode.", "Mode full, please", "full mode", "Use this text for the heading. `Mode full`.", "Mode full. Scratch that, keep the current settings.", "mode full/auto", "mode fullest"]) {
      expect(grantedBy(text)).toBeUndefined();
    }
  });
});

describe("where a mode comes from", () => {
  test("a lane inherits the grant of the thread that started it, its own grant wins, the latest grant counts, and a thread on its own without a grant runs in mode supervised", async () => {
    const threads = [thread("conductor"), thread("lane", "conductor"), thread("grill", "lane"), thread("side-fix")];
    const events: LedgerEvent[] = [grant("full", "conductor"), grant("supervised", "grill"), grant("auto", "grill", "2026-11-27T09:00:00.000Z")];
    expect(lineage(threads, "grill")).toEqual(["grill", "lane", "conductor"]);
    expect(await modeOf(events, threads, "lane", "own/tools")).toEqual({ mode: "full", from: "inherited from thread conductor, granted 2026-11-27 in thread conductor" });
    expect((await modeOf(events, threads, "grill")).mode).toBe("auto");
    expect(await modeOf(events, threads, "side-fix", "own/tools")).toEqual({ mode: "supervised", from: "no grant for this thread or its repository" });
  });

  test("a lineage that loops, misses a parent, or names an unknown thread gives no mode", () => {
    expect(() => lineage([thread("lane", "b"), thread("b", "lane")], "lane")).toThrow(noLineage("it loops at thread lane"));
    expect(() => lineage([thread("lane", "gone")], "lane")).toThrow(noLineage("T3 does not list thread gone, which started thread lane"));
    expect(() => lineage([], "lane")).toThrow(noLineage("T3 does not list thread lane"));
    expect(() => lineage([{ ...thread("lane"), lineage: { parentThreadId: false as never } }], "lane")).toThrow(noLineage("T3 gives thread lane the parent false"));
    expect(() => lineage([{ ...thread("lane"), lineage: [] as never }], "lane")).toThrow(noLineage("T3 gives thread lane the lineage []"));
  });

  test("the lineage follows a parent that T3 archived, and reads the archive only when the active threads lack a parent", async () => {
    for (const [archived, chain] of [[{ projects: [], threads: [thread("conductor")] }, ["lane", "conductor"]], [false, ["side-fix"]], [{ projects: [], threads: [null, { title: "no id" }, thread("conductor")] }, ["lane", "conductor"]]] as const) {
      const stub = await startT3Stub({ shell: { projects: [], threads: [thread("lane", "conductor"), thread("side-fix")] }, archived: archived as never });
      try {
        const home = temp.make("t3-home-");
        mkdirSync(join(home, ".t3/userdata"), { recursive: true });
        copyFileSync(join(stub.home, ".t3/userdata/server-runtime.json"), join(home, ".t3/userdata/server-runtime.json"));
        expect(await chainOf(chain[0], t3Threads(home))).toEqual([...chain]);
      } finally { await stub.stop(); }
    }
    const down = await startT3Stub({ shell: { projects: [], threads: [thread("lane", "conductor")] }, archived: false as never });
    try {
      const home = temp.make("t3-home-");
      mkdirSync(join(home, ".t3/userdata"), { recursive: true });
      copyFileSync(join(down.home, ".t3/userdata/server-runtime.json"), join(home, ".t3/userdata/server-runtime.json"));
      await expect(chainOf("lane", t3Threads(home))).rejects.toThrow("No mode: the T3 lineage of thread lane could not be read (T3 RPC request failed)");
    } finally { await down.stop(); }
    for (const [shell, archived, which] of [[[thread("lane", "conductor")], "", "archived"], ["", [thread("lane", "conductor"), thread("conductor")], "active"]] as const) {
      const odd = await startT3Stub({ shell: { projects: [], threads: shell as never }, archived: { projects: [], threads: archived as never } });
      try {
        const home = temp.make("t3-home-");
        mkdirSync(join(home, ".t3/userdata"), { recursive: true });
        copyFileSync(join(odd.home, ".t3/userdata/server-runtime.json"), join(home, ".t3/userdata/server-runtime.json"));
        await expect(chainOf("lane", t3Threads(home))).rejects.toThrow(`No mode: the T3 lineage of thread lane could not be read (T3 gave no list of ${which} threads)`);
      } finally { await odd.stop(); }
    }
  });

  test("an answer from T3 that is not a list of threads gives no mode", async () => {
    const lane = "the T3 lineage of thread lane could not be read (T3 gave no list of threads)";
    for (const answer of [{}, [undefined], [{ title: "lane" }]]) await expect(chainOf("lane", async () => answer as never)).rejects.toThrow(lane);
  });

  test("a thread's own grant needs no lineage; without one, a lineage T3 cannot give in full gives no mode", async () => {
    await expect(modeOf([], [thread("lane", "gone")], "lane", "own/tools")).rejects.toThrow(noLineage("T3 does not list thread gone, which started thread lane"));
    expect((await modeOf([grant("supervised", "lane")], [thread("lane", "gone")], "lane", "own/tools")).mode).toBe("supervised");
  });

  test("a ledger row whose words do not grant its mode counts for nothing", async () => {
    const forged: ModeGrant = { ...grant("full", "lane"), words: '2026-11-27 "Run the tests for full mode."' };
    expect((await modeOf([forged], [thread("lane")], "lane")).mode).toBe("supervised");
  });
});

describe("a thread that Slack started", () => {
  const down = async (): Promise<ShellThread[]> => { throw new Error("T3 is down"); };

  test("recognizes a Slack root and its descendants on a machine without local records", async () => {
    const home = temp.make("slack-");
    const root = slackThreadId("start");
    expect(await startedFromSlack(home, root, down)).toBe(true);
    expect(await startedFromSlack(home, "lane", async () => [thread(root), thread("lane", root)])).toBe(true);
    expect(await startedFromSlack(home, undefined, down)).toBe(false);
  });

  test("a launch-shaped id alone requires a card and changes no mode", async () => {
    const home = temp.make("slack-");
    const id = slackThreadId("unrecorded");
    const read = async () => [thread(id)];
    const mode = commandModes({ HEDGE_SETTINGS: "{}", T3CODE_THREAD_ID: id }, async () => [], read, home);
    expect((await mode()).mode).toBe("supervised");
    expect(await startedFromSlack(home, id, read)).toBe(true);
  });

  test("an unrecorded launch ID cannot hide the recorded ancestor's cap at Auto", async () => {
    const home = temp.make("slack-");
    const root = slackThreadId("root");
    const child = slackThreadId("child");
    await recordSlackStart(home, root);
    const read = async () => [thread(root), thread(child, root), thread("lane", child)];
    for (const id of [child, "lane"]) {
      const everywhere: LedgerEvent = { type: "mode", mode: "full", repo: "*", words: '2026-10-25 "mode full"', thread: "other", message: "m", machine: "box", at: "2026-10-25T08:00:00.000Z" };
      const mode = commandModes({ HEDGE_SETTINGS: "{}", T3CODE_THREAD_ID: id }, async () => [everywhere], read, home);
      expect((await mode("own/tools")).mode).toBe("auto");
      expect((await commandModes({ HEDGE_SETTINGS: "{}", T3CODE_THREAD_ID: id }, async () => [], read, home)()).mode).toBe("supervised");
    }
  });

  test("is the thread Slack started, without asking T3, and each thread it started, through the lineage", async () => {
    const home = temp.make("slack-");
    await recordSlackStart(home, "env-here:conductor");
    const listed = [thread("conductor"), thread("lane", "conductor"), thread("grill", "lane"), thread("side-fix")];
    expect(await startedFromSlack(home, "conductor", down)).toBe(true);
    expect([await startedFromSlack(home, "grill", async () => listed), await startedFromSlack(home, "side-fix", async () => listed)]).toEqual([true, false]);
  });

  test("gives no answer while T3 cannot give the lineage of a thread Slack may have started", async () => {
    const home = temp.make("slack-");
    await recordSlackStart(home, "conductor");
    await expect(startedFromSlack(home, "lane", down)).rejects.toThrow(noLineage("T3 is down"));
  });
});

describe("the mode of a proof or decision command", () => {
  const modesIn = (home: string, env: Env, threads: () => Promise<ShellThread[]>) => commandModes({ ...env, T3CODE_THREAD_ID: "lane" }, () => localLedger(home).read(), threads, home);

  test("goes by the thread's grant, never by a mode the settings the environment names bring in", async () => {
    const env = settings({ "pull-requests.mode": "full", "pull-requests.repoModes": "own/tools=full", "pull-requests.autonomy": "end", "pull-requests.threadMode": "full" });
    expect((await modesIn(ledgerHome([grant("supervised", "lane")]), env, async () => [thread("lane")])()).mode).toBe("supervised");
    expect((await modesIn(ledgerHome([]), env, async () => [thread("lane")])("own/tools")).mode).toBe("supervised");
    const unreadable = ledgerHome("unreadable");
    await expect(commandModes(env, () => localLedger(unreadable).read(), async () => [], unreadable)()).rejects.toThrow("No mode: the decision ledger could not be read");
  });

  test("is read at the first call that asks, kept for the run, and needs no T3 for a thread with its own grant", async () => {
    const home = ledgerHome([]);
    const modes = modesIn(home, settings({}), async () => { throw new Error("T3 is down"); });
    writeFileSync(ledgerPath(home), `${JSON.stringify(grant("full", "lane"))}\n`);
    expect([(await modes("own/tools")).mode, (await modes("own/other")).mode]).toEqual(["full", "full"]);
    writeFileSync(ledgerPath(home), `${JSON.stringify(grant("supervised", "lane", "2026-11-27T09:00:00.000Z"))}\n`);
    expect((await modes()).mode).toBe("full");
  });

  test("is none while the decision ledger or the lineage cannot be read, and the call stops naming the source", async () => {
    const env = settings({});
    await expect(modesIn(ledgerHome("unreadable"), env, async () => [thread("lane")])()).rejects.toThrow("No mode: the decision ledger could not be read (EISDIR");
    await expect(modesIn(ledgerHome([]), env, async () => { throw new Error("T3 is down"); })()).rejects.toThrow(noLineage("T3 is down"));
  });
});

const racing = (run: ModeContext, landsFirst: LedgerEvent): ModeContext => {
  const remote = profileRemote(temp.make("mode-hub-"));
  remote.write("");
  remote.hook("read", () => { remote.hook("read", undefined); remote.append(landsFirst); });
  return { ...run, env: { ...gitEnv, ...remote.env, ...settings({ "hub.alias": "hub" }) } };
};

describe("hedge mode", () => {
  const card = (choice: string, question: string, id = choice, at = "2026-11-27T08:00:00.000Z", where = "conductor"): ThreadWord => ({ thread: where, id, text: choice, answered: question, at, source: "question" });
  const typed = (text: string, where = "conductor"): ThreadWord => ({ thread: where, id: `t-${text}`, text, answered: "", at: "2026-11-27T08:00:00.000Z", source: "typed" });
  const context = (words: ThreadWord[], threads: ShellThread[], printed: string[]): ModeContext => {
    const home = temp.make("mode-home-");
    return { home, cwd: home, env: settings({}), print: (text) => printed.push(text), threadWords: async (id) => words.filter((one) => one.thread === id), threads: async () => threads, repository: () => "own/tools" };
  };
  const threads = [thread("conductor"), thread("lane", "conductor"), thread("lane-2", "conductor"), thread("side-fix")];
  const noGrant = "Mode: Supervised\nfrom: no grant for this thread or its repository";
  const strictAuto = "Mode: Auto\nfrom: the repository grant for own/strict of 2026-11-27 in thread conductor";
  const grantStrict = (run: ModeContext) => {
    mkdirSync(dirname(ledgerPath(run.home)), { recursive: true });
    appendFileSync(ledgerPath(run.home), `${JSON.stringify({ type: "mode", mode: "auto", repo: "own/strict", words: '2026-11-27 "mode auto"', thread: "conductor", message: "strict", machine: "box", at: "2026-11-27T08:00:00.000Z" })}\n`);
    return run;
  };
  const set = (run: ModeContext, mode: string, choice: string, message: string, where = "conductor", target?: string) =>
    modeCommand(["set", mode, "--thread", where, "--message", message, "--words", `2026-11-27 "${choice}"`, ...target ? ["--for", target] : []], run);

  test("set records the user's answer once, and show prints it for the thread and the lanes it started", async () => {
    const printed: string[] = [];
    const run = context([card("mode full", "Which mode should thread conductor run in? The importer is ready to build.", "m1")], threads, printed);
    expect(await set(run, "full", "mode full", "m1")).toBe(0);
    expect(await set(run, "full", "mode full", "m1")).toBe(0);
    expect(printed.at(-1)).toContain("already recorded");
    const recorded = readFileSync(join(run.home, ".local/state/hedge/decisions.jsonl"), "utf8").trim().split("\n");
    expect(recorded).toHaveLength(1);
    expect(JSON.parse(recorded[0]!)).toEqual(expect.objectContaining({ type: "mode", mode: "full", for: "conductor", thread: "conductor", message: "m1" }));
    await modeCommand(["show", "--thread", "lane"], run);
    expect(printed.at(-1)).toBe("Mode: Full\nfrom: inherited from thread conductor, granted 2026-11-27 in thread conductor\nrepository: own/tools\nlabel: mode:full");
    await modeCommand(["show", "--thread", "side-fix"], run);
    expect(printed.at(-1)).toStartWith(noGrant);
  });

  test("typed words, an answer to another question, another option, or a missing quote switch nothing", async () => {
    const run = context([
      typed("mode full"),
      card("mode full", "Which mode should we demonstrate in the docs?", "docs"),
      card("mode full", "Which mode should thread lane run in?", "lane-card"),
      card("mode auto", "Which mode should thread conductor run in?", "auto-card"),
    ], threads, []);
    await expect(modeCommand(["set", "full", "--thread", "conductor", "--words", '2026-11-27 "mode full"', "--message", "t-mode full"], run)).rejects.toThrow("is a message the user typed that counts only as one they typed in this thread");
    await expect(set(run, "full", "mode full", "docs")).rejects.toThrow('does not start with "Which mode should thread conductor run in?"');
    await expect(set(run, "full", "mode full", "lane-card")).rejects.toThrow('does not start with "Which mode should thread conductor run in?"');
    await expect(set(run, "full", "mode auto", "auto-card")).rejects.toThrow('not "mode full"');
    await expect(modeCommand(["set", "full", "--thread", "conductor"], run)).rejects.toThrow("only the user's answer switches a mode");
  });

  test("an answer for a lane counts only on a question that names that lane, asked in a thread that started it", async () => {
    const run = context([
      card("mode full", "Which mode should thread lane run in?", "lane-card"),
      card("mode full", "Which mode should thread lane-2 run in?", "lane-2-card"),
      card("mode supervised", "Which mode should thread side-fix run in?", "side-card"),
    ], threads, []);
    await expect(set(run, "full", "mode full", "lane-card", "conductor", "lane-2")).rejects.toThrow('does not start with "Which mode should thread lane-2 run in?"');
    await expect(set(run, "supervised", "mode supervised", "side-card", "conductor", "side-fix")).rejects.toThrow("was not started by thread conductor");
    expect(await set(run, "full", "mode full", "lane-card", "conductor", "lane")).toBe(0);
    expect(await set(run, "full", "mode full", "lane-2-card", "conductor", "lane-2")).toBe(0);
  });

  test("a lane's answer newer than its own grant counts over a parent's newer grant; an older or as new and wider answer is refused", async () => {
    const printed: string[] = [];
    const run = context([
      card("mode full", "Which mode should thread lane run in?", "lane-first", "2026-11-27T01:00:00.000Z"),
      card("mode supervised", "Which mode should thread conductor run in?", "parent", "2026-11-27T03:00:00.000Z"),
      card("mode supervised", "Which mode should thread lane run in?", "lane-newer", "2026-11-27T02:00:00.000Z"),
      card("mode full", "Which mode should thread lane run in?", "lane-older", "2026-11-27T01:30:00.000Z"),
      card("mode full", "Which mode should thread lane run in?", "lane-tie", "2026-11-27T02:00:00.000Z"),
    ], threads, printed);
    expect(await set(run, "full", "mode full", "lane-first", "conductor", "lane")).toBe(0);
    expect(await set(run, "supervised", "mode supervised", "parent")).toBe(0);
    expect(await set(run, "supervised", "mode supervised", "lane-newer", "conductor", "lane")).toBe(0);
    for (const message of ["lane-older", "lane-tie"]) {
      await expect(set(run, "full", "mode full", message, "conductor", "lane")).rejects.toThrow("Thread lane runs in mode supervised on an answer of 2026-11-27 in thread conductor, newer than this one or as new and stricter");
    }
    await modeCommand(["show", "--thread", "lane"], run);
    expect(printed.at(-1)).toStartWith("Mode: Supervised\nfrom: granted");
  });

  test("an answer that a newer answer for the same lane overtakes while it is recorded prints the mode the ledger gives, not the one asked for", async () => {
    const printed: string[] = [];
    const newer: ModeGrant = { type: "mode", mode: "supervised", for: "lane", words: '2026-11-27 "mode supervised"', thread: "conductor", message: "newer", machine: "box", at: "2026-11-27T09:00:00.000Z" };
    const run = racing(context([card("mode full", "Which mode should thread lane run in?", "lane")], threads, printed), newer);
    expect(await set(run, "full", "mode full", "lane", "conductor", "lane")).toBe(0);
    expect(printed.at(-1)).toStartWith("Mode: Supervised for thread lane, as a grant recorded while this answer was written decides over the answer for mode full\nlabel: mode:supervised");
  });

  test("set prints the recorded mode from the lineage it read before the write, so T3 going down after the write fails nothing", async () => {
    const printed: string[] = [];
    const other: ModeGrant = { type: "mode", mode: "supervised", for: "side-fix", words: '2026-11-27 "mode supervised"', thread: "side-fix", message: "other", machine: "box", at: "2026-11-27T10:00:00.000Z" };
    const run = { ...context([card("mode full", "Which mode should thread lane run in?", "lane")], threads, printed), threads: async () => { if ((await localLedger(run.home).read()).length > 1) throw new Error("T3 restarted"); return threads; } };
    mkdirSync(dirname(ledgerPath(run.home)), { recursive: true });
    writeFileSync(ledgerPath(run.home), `${JSON.stringify(other)}\n`);
    expect(await set(run, "full", "mode full", "lane", "conductor", "lane")).toBe(0);
    expect(printed.at(-1)).toStartWith("Mode: Full for thread lane\nlabel: mode:full");
  });

  test("an older answer never replaces a newer grant, and an answer for one lane never blocks another", async () => {
    const printed: string[] = [];
    const run = context([
      card("mode full", "Which mode should thread conductor run in?", "early", "2026-11-27T08:00:00.000Z"),
      card("mode supervised", "Which mode should thread conductor run in?", "late", "2026-11-27T09:00:00.000Z"),
      card("mode full", "Which mode should thread lane run in?", "lane-early", "2026-11-27T07:00:00.000Z"),
      card("mode auto", "Which mode should thread lane-2 run in?", "lane-2-late", "2026-11-27T10:00:00.000Z"),
    ], threads, printed);
    expect(await set(run, "full", "mode full", "early")).toBe(0);
    expect(await set(run, "supervised", "mode supervised", "late")).toBe(0);
    expect(await set(run, "full", "mode full", "early")).toBe(0);
    expect(printed.at(-1)).toBe("Mode: Supervised for thread conductor, the answer for mode full already recorded\nlabel: mode:supervised. Put it on the thread's tracking issue in place of the other mode labels.");
    expect(await set(run, "auto", "mode auto", "lane-2-late", "conductor", "lane-2")).toBe(0);
    await expect(set(run, "full", "mode full", "lane-early", "conductor", "lane")).rejects.toThrow("newer than this one");
    await modeCommand(["show", "--thread", "lane-2"], run);
    expect(printed.at(-1)).toStartWith("Mode: Auto\nfrom: granted");
  });

  test("an answer in the thread it names records while T3 no longer lists the thread that started it, and gives that thread its mode again", async () => {
    const printed: string[] = [];
    const orphaned = [thread("lane", "gone"), thread("grill", "lane")];
    const run = context([card("mode supervised", "Which mode should thread lane run in?", "own", undefined, "lane"), card("mode full", "Which mode should thread grill run in?", "for-grill", undefined, "lane")], orphaned, printed);
    await expect(modeCommand(["show", "--thread", "lane"], run)).rejects.toThrow("No mode: the T3 lineage of thread lane could not be read");
    expect(await set(run, "supervised", "mode supervised", "own", "lane")).toBe(0);
    await modeCommand(["show", "--thread", "lane"], run);
    expect(printed.at(-1)).toStartWith("Mode: Supervised\nfrom: granted");
    await expect(set(run, "full", "mode full", "for-grill", "lane", "grill")).rejects.toThrow("No mode: the T3 lineage of thread grill could not be read");
  });

  test("without its lineage, an answer in the thread it names records only when it is newer than every grant in the ledger, also with a lost middle thread", async () => {
    const run = context([
      card("mode full", "Which mode should thread lane run in?", "stale", "2026-11-27T08:00:00.000Z", "lane"),
      card("mode supervised", "Which mode should thread root run in?", "parent", "2026-11-27T09:00:00.000Z", "root"),
      card("mode auto", "Which mode should thread lane run in?", "tie", "2026-11-27T09:00:00.000Z", "lane"),
      card("mode supervised", "Which mode should thread lane run in?", "fresh", "2026-11-27T10:00:00.000Z", "lane"),
      card("mode supervised", "Which mode should thread lane run in?", "late", "2026-11-27T10:30:00.000Z", "lane"),
      card("mode full", "Which mode should thread other run in?", "unrelated", "2026-11-27T11:00:00.000Z", "other"),
      card("mode supervised", "Which mode should thread lane run in?", "under-own", "2026-11-27T11:30:00.000Z", "lane"),
      card("mode full", "Which mode should thread lane run in?", "own", "2026-11-27T12:00:00.000Z", "lane"),
    ], [thread("root"), thread("conductor", "root"), thread("lane", "conductor"), thread("other")], []);
    const orphaned = { ...run, threads: async () => [thread("root"), thread("lane", "conductor"), thread("other")] };
    const refused = (thread: string, mode: string) => `T3 gives no lineage for thread lane, and the ledger holds a grant for thread ${thread} in mode ${mode}, as new as this answer or newer`;
    expect(await set(run, "supervised", "mode supervised", "parent", "root")).toBe(0);
    for (const [mode, message] of [["full", "stale"], ["auto", "tie"]] as const) {
      await expect(set(orphaned, mode, `mode ${mode}`, message, "lane")).rejects.toThrow(refused("root", "supervised"));
    }
    expect(await set(orphaned, "supervised", "mode supervised", "fresh", "lane")).toBe(0);
    expect(await set(orphaned, "supervised", "mode supervised", "fresh", "lane")).toBe(0);
    expect(await set(run, "full", "mode full", "unrelated", "other")).toBe(0);
    await expect(set(orphaned, "supervised", "mode supervised", "late", "lane")).rejects.toThrow(refused("other", "full"));
    expect(await set(orphaned, "full", "mode full", "own", "lane")).toBe(0);
    await expect(set(orphaned, "supervised", "mode supervised", "under-own", "lane")).rejects.toThrow(refused("lane", "full"));
  });

  test("set --repo records the answer for the exact scope its question names, so a thread's answer or a narrower card never widens to a repository", async () => {
    const printed: string[] = [];
    const run = context([
      card("mode full", `Which mode should repository \`own/*\` run in? ${disclosure}`, "owner"),
      card("mode full", "Which mode should thread conductor run in?", "thread-card"),
      card("mode full", `Which mode should repository \`own/tools\` run in? ${disclosure}`, "narrow"),
      typed("mode full"),
    ], threads, printed);
    const setRepo = (scope: string, message: string) => modeCommand(["set", "full", "--thread", "conductor", "--message", message, "--words", '2026-11-27 "mode full"', "--repo", scope], run);
    await expect(setRepo("own/*", "thread-card")).rejects.toThrow('does not start with "Which mode should repository `own/*` run in?"');
    await expect(setRepo("own/*", "narrow")).rejects.toThrow('does not start with "Which mode should repository `own/*` run in?"');
    await expect(setRepo("*", "owner")).rejects.toThrow('does not start with "Which mode should repository `*` run in?"');
    await expect(setRepo("own", "owner")).rejects.toThrow("--repo takes owner/name, owner/* or *, not own");
    await expect(setRepo("own/*", "t-mode full")).rejects.toThrow("is a typed message");
    await expect(modeCommand(["set", "full", "--thread", "conductor", "--message", "owner", "--words", '2026-11-27 "mode full"', "--repo", "own/*", "--for", "lane"], run)).rejects.toThrow("Pass --for or --repo, not both");
    expect(await setRepo("own/*", "owner")).toBe(0);
    expect(await setRepo("OWN/*", "owner")).toBe(0);
    expect(printed.at(-1)).toContain("already recorded");
    const recorded = readFileSync(join(run.home, ".local/state/hedge/decisions.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(recorded).toHaveLength(1);
    for (const thread of ["conductor", "lane"]) {
      await modeCommand(["show", "--thread", thread, "--repo", "other/tools"], run);
      expect(printed.at(-1)).toStartWith(noGrant);
    }
    for (const repository of ["own/tools", "own/strict"]) {
      await modeCommand(["show", "--thread", "side-fix", "--repo", repository], run);
      expect(printed.at(-1)).toBe(`Mode: Full\nfrom: the repository grant for own/* of 2026-11-27 in thread conductor\nrepository: ${repository}\nlabel: mode:full`);
    }
    await modeCommand(["show", "--thread", "side-fix", "--repo", "other/tools"], run);
    expect(printed.at(-1)).toStartWith(noGrant);
  });

  test("a Full repository grant needs the question that says Full merges there alone and nothing else, since T3 keeps the question and not the option descriptions", async () => {
    const printed: string[] = [];
    const run = context([
      card("mode full", "Which mode should repository `own/*` run in? Every repository of own.", "generic"),
      card("mode full", "Which mode should repository `own/*` run in? Full merges pull requests in every repository this scope covers.", "partial"),
      card("mode full", `Which mode should repository \`own/*\` run in? Hedge used to say: ${disclosure} Now this answer is for planning only.`, "retracted"),
      card("mode full", `Which mode should repository \`own/*\` run in? ${disclosure} Not yet: this answer is for planning only.`, "taken-back"),
      card("mode supervised", "Which mode should repository `own/*` run in?", "strict", "2026-11-27T11:00:00.000Z"),
      card("mode full", `Which mode should repository \`own/*\` run in?\n**${disclosure.replace("on its own", "on  its own")}**`, "disclosed", "2026-11-27T12:00:00.000Z"),
    ], threads, printed);
    const setRepo = (mode: string, message: string) => modeCommand(["set", mode, "--thread", "conductor", "--message", message, "--words", `2026-11-27 "mode ${mode}"`, "--repo", "own/*"], run);
    for (const message of ["generic", "partial", "retracted", "taken-back"]) await expect(setRepo("full", message)).rejects.toThrow(`on a question that does not say what mode full does there: "${disclosure}"`);
    await expect(setRepo("full", "generic")).rejects.toThrow(`ask them with your question tool: "Which mode should repository \`own/*\` run in? ${disclosure}"`);
    expect(existsSync(join(run.home, ".local/state/hedge/decisions.jsonl"))).toBe(false);
    expect(await setRepo("supervised", "strict")).toBe(0);
    expect(await setRepo("full", "disclosed")).toBe(0);
    expect(printed.at(-1)).toStartWith("Mode: Full for repository own/*");
  });

  test("a Full answer to a repository question that T3's reader cuts at its cap is refused, so text past the cap never limits the approval unseen", async () => {
    const limited = `Which mode should repository \`own/*\` run in? ${disclosure}${" ".repeat(1000)}Not yet: this answer is for planning only.`;
    const item = { item: { id: "q1", requestId: "r1", type: "user_input_request", startedAt: "2026-11-27T08:00:00Z", updatedAt: "2026-11-27T08:00:00Z", questionAnswer: { questionTextById: { "0": limited }, answers: { "0": "mode full" } } } };
    const client = {
      getShell: async () => ({ projects: [], threads: [{ id: "conductor" }] }),
      call: async () => ({ projects: [], threads: [] }),
      get: async () => ({ projection: { visibleTurnItems: [item] }, historyCursor: null, hasMoreHistory: false }),
    };
    const words: ThreadWord[] = [];
    const run = context(words, threads, []);
    words.push(...await readThreadWords(client as never, "conductor", writeT3EventStore(join(run.home, "statev2.sqlite"), [{ thread: "conductor", request: "r1", command: "0f38263e-3c0c-45c0-9c6c-1a73d6000001" }])));
    expect(words.map((word) => [word.id, word.text, word.answered.length])).toEqual([["q1:0", "mode full", 1000]]);
    await expect(modeCommand(["set", "full", "--thread", "conductor", "--message", "q1:0", "--words", '2026-11-27 "mode full"', "--repo", "own/*"], run)).rejects.toThrow("on a question that does not say what mode full does there");
    expect(existsSync(join(run.home, ".local/state/hedge/decisions.jsonl"))).toBe(false);
  });

  test("an older answer for a repository scope never replaces a newer one", async () => {
    const run = context([
      card("mode supervised", "Which mode should repository `own/tools` run in?", "late", "2026-11-27T09:00:00.000Z"),
      card("mode full", `Which mode should repository \`own/tools\` run in? ${disclosure}`, "early", "2026-11-27T08:00:00.000Z"),
      card("mode full", `Which mode should repository \`own/tools\` run in? ${disclosure}`, "oldest", "2026-11-27T07:00:00.000Z"),
    ], threads, []);
    const setRepo = (mode: string, message: string) => modeCommand(["set", mode, "--thread", "conductor", "--message", message, "--words", `2026-11-27 "mode ${mode}"`, "--repo", "own/tools"], run);
    expect(await setRepo("full", "early")).toBe(0);
    expect(await setRepo("supervised", "late")).toBe(0);
    await expect(setRepo("full", "oldest")).rejects.toThrow("Repository own/tools runs in mode supervised on an answer of 2026-11-27 in thread conductor, newer than this one or as new and as strict");
  });

  test("a repository answer that a newer grant overtakes while it is recorded says that the newer grant decides", async () => {
    const printed: string[] = [];
    const newer = { type: "mode", mode: "supervised", repo: "own/tools", words: '2026-11-27 "mode supervised"', thread: "conductor", message: "newer", machine: "box", at: "2026-11-27T09:00:00.000Z" } as LedgerEvent;
    const run = racing(context([card("mode full", `Which mode should repository \`own/tools\` run in? ${disclosure}`, "older")], threads, printed), newer);
    expect(await setRepoIn(run)("full", "older", "own/tools")).toBe(0);
    expect(printed.at(-1)).toStartWith("Mode: Supervised for repository own/tools, as a grant recorded while this answer was written decides over the answer for mode full.");
    const same: string[] = [];
    const sameMode = { ...newer, mode: "full", words: '2026-11-27 "mode full"' } as LedgerEvent;
    const again = racing(context([card("mode full", `Which mode should repository \`own/tools\` run in? ${disclosure}`, "older")], threads, same), sameMode);
    expect(await setRepoIn(again)("full", "older", "own/tools")).toBe(0);
    expect(same.at(-1)).toStartWith("Mode: Full for repository own/tools, as a grant recorded while this answer was written decides over the answer for mode full.");
  });

  test("two times written differently for the same instant are one time, so the wider answer after the stricter one is refused", async () => {
    const run = context([card("mode full", `Which mode should repository \`own/tools\` run in? ${disclosure}`, "wide", "2026-11-27T08:00:00.000Z")], threads, []);
    const strict = { type: "mode", mode: "supervised", repo: "own/tools", words: '2026-11-27 "mode supervised"', thread: "conductor", message: "strict", machine: "box", at: "2026-11-27T08:00:00Z" };
    mkdirSync(dirname(ledgerPath(run.home)), { recursive: true });
    writeFileSync(ledgerPath(run.home), `${JSON.stringify(strict)}\n`);
    await expect(setRepoIn(run)("full", "wide", "own/tools")).rejects.toThrow("Repository own/tools runs in mode supervised");
  });

  test("of two answers for a scope at the same time, the stricter one counts in either order of recording", async () => {
    const answers = [
      card("mode supervised", "Which mode should repository `own/tools` run in?", "strict", "2026-11-27T09:00:00.000Z"),
      card("mode full", `Which mode should repository \`own/tools\` run in? ${disclosure}`, "wide", "2026-11-27T09:00:00.000Z"),
    ];
    const strictFirst = context(answers, threads, []);
    expect(await setRepoIn(strictFirst)("supervised", "strict", "own/tools")).toBe(0);
    await expect(setRepoIn(strictFirst)("full", "wide", "own/tools")).rejects.toThrow("Repository own/tools runs in mode supervised on an answer of 2026-11-27 in thread conductor, newer than this one or as new and as strict");
    expect(await setRepoIn(strictFirst)("supervised", "strict", "own/tools")).toBe(0);
    const printed: string[] = [];
    const wideFirst = context(answers, threads, printed);
    expect(await setRepoIn(wideFirst)("full", "wide", "own/tools")).toBe(0);
    expect(await setRepoIn(wideFirst)("supervised", "strict", "own/tools")).toBe(0);
    expect(printed.at(-1)).toStartWith("Mode: Supervised for repository own/tools");
  });

  const setRepoIn = (run: ModeContext) => (mode: string, message: string, scope: string) => modeCommand(["set", mode, "--thread", "conductor", "--message", message, "--words", `2026-11-27 "mode ${mode}"`, "--repo", scope], run);

  test("a wider repository answer names the narrower grants that still come first", async () => {
    const printed: string[] = [];
    const setRepo = setRepoIn(context([
      card("mode full", `Which mode should repository \`own/tools\` run in? ${disclosure}`, "narrow"),
      card("mode supervised", "Which mode should repository `*` run in?", "every", "2026-11-27T09:00:00.000Z"),
    ], threads, printed));
    expect(await setRepo("full", "narrow", "own/tools")).toBe(0);
    expect(await setRepo("supervised", "every", "*")).toBe(0);
    expect(printed.at(-1)).toBe("Mode: Supervised for repository *. A thread's own or inherited grant still comes first, and so do the grants for own/tools (full).");
  });

  test("a repository card names its scope in inline code, so no emphasis can hide part of it", async () => {
    const printed: string[] = [];
    const setRepo = setRepoIn(context([
      card("mode full", `Which mode should repository \`own/site\` run in? ${disclosure}`, "code"),
      card("mode full", `“Which mode should repository \`own/*\` run in?” ${disclosure}`, "quoted"),
      card("mode full", `Which mode should repository \`own/_tools_\` run in? ${disclosure}`, "underscores"),
      card("mode full", `Which mode should repository own/tools run in? ${disclosure}`, "plain"),
      card("mode full", `Which mode should repository own/_tools_ run in? ${disclosure}`, "emphasis"),
      card("mode full", `**Which mode should repository \`own/tools\` run in?** ${disclosure}`, "bold-question"),
      card("mode full", `*Which mode should repository \`example/*\` run in? ${disclosure}`, "italic-star"),
      card("mode full", `Which mode should repository \`own/**\` run in? ${disclosure}`, "code-stars"),
      card("mode full", `Which mode should repository \`*****\` run in? ${disclosure}`, "five-stars"),
      card("mode full", `Which mode should repository \`own/..\` run in? ${disclosure}`, "dots"),
      card("mode full", `Which mode should repository \`\u212Aite/*\` run in? ${disclosure}`, "kelvin"),
    ], threads, printed));
    await expect(setRepo("full", "kelvin", "kite/*")).rejects.toThrow('does not start with "Which mode should repository `kite/*` run in?"');
    await expect(setRepo("full", "kelvin", "\u212Aite/*")).rejects.toThrow("--repo takes owner/name, owner/* or *, not \u212Aite/*");
    for (const [message, scope] of [["code", "own/site"], ["quoted", "own/*"], ["underscores", "own/_tools_"]]) expect(await setRepo("full", message!, scope!)).toBe(0);
    for (const [message, scope] of [["plain", "own/tools"], ["emphasis", "own/_tools_"], ["bold-question", "own/tools"], ["italic-star", "example/*"], ["code-stars", "own/*"], ["five-stars", "*"]]) {
      await expect(setRepo("full", message!, scope!)).rejects.toThrow(`does not start with "Which mode should repository \`${scope}\` run in?"`);
    }
    await expect(setRepo("full", "dots", "own/..")).rejects.toThrow("--repo takes owner/name, owner/* or *, not own/..");
  });

  test("a repository grant's source never starts with the words an earlier mode-full skill reads as the thread's own grant", async () => {
    const printed: string[] = [];
    const run = context([card("mode full", `Which mode should repository \`own/tools\` run in? ${disclosure}`, "tools")], threads, printed);
    expect(await setRepoIn(run)("full", "tools", "own/tools")).toBe(0);
    await modeCommand(["show", "--thread", "side-fix", "--repo", "own/tools"], run);
    const from = /\nfrom: (.*)\n/.exec(printed.at(-1)!)?.[1] ?? "";
    expect(from).toStartWith("the repository grant for own/tools");
    expect(from).not.toMatch(/^(?:granted|inherited from thread)/);
  });

  test("show matches a grant for * only for a named repository", async () => {
    const printed: string[] = [];
    const run = context([card("mode full", `Which mode should repository \`*\` run in? ${disclosure}`, "every")], threads, printed);
    expect(await setRepoIn(run)("full", "every", "*")).toBe(0);
    const { repository: _, ...outside } = run;
    await modeCommand(["show", "--thread", "side-fix"], outside);
    expect(printed.at(-1)).toStartWith(noGrant);
    for (const named of ["", "tools", "own/*", "*", "own/..", "../tools", "-own/tools", "_own/tools", "own.er/tools"]) await expect(modeCommand(["show", "--thread", "side-fix", "--repo", named], outside)).rejects.toThrow(`--repo takes owner/name, not ${named}`);
    await modeCommand(["show", "--thread", "side-fix", "--repo", "alex_acme/tools"], outside);
    expect(printed.at(-1)).toStartWith("Mode: Full");
  });

  test("a repository answer recorded only in a row that grants nothing is recorded again", async () => {
    const printed: string[] = [];
    const run = context([card("mode full", `Which mode should repository \`own/tools\` run in? ${disclosure}`, "answer")], threads, printed);
    const file = join(run.home, ".local/state/hedge/decisions.jsonl");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ type: "mode", mode: "auto", repo: "own/tools", words: '2026-11-27 "mode supervised"', thread: "conductor", message: "answer", machine: "box", at: "2026-11-27T08:00:00.000Z" })}\n`);
    expect(await setRepoIn(run)("full", "answer", "own/tools")).toBe(0);
    expect(printed.at(-1)).toBe("Mode: Full for repository own/tools. A thread's own or inherited grant still comes first.");
    await modeCommand(["show", "--thread", "side-fix"], run);
    expect(printed.at(-1)).toStartWith("Mode: Full\nfrom: the repository grant for own/tools");
  });

  test("the narrower grants a wider answer names are read without case, as the resolver reads them", async () => {
    const printed: string[] = [];
    const run = context([card("mode full", `Which mode should repository \`*\` run in? ${disclosure}`, "every", "2026-11-27T10:00:00.000Z")], threads, printed);
    const file = join(run.home, ".local/state/hedge/decisions.jsonl");
    mkdirSync(dirname(file), { recursive: true });
    const row = (mode: string, repo: string, at: string) => JSON.stringify({ type: "mode", mode, repo, words: `2026-11-27 "mode ${mode}"`, thread: "conductor", message: `m-${at}`, machine: "box", at });
    writeFileSync(file, `${row("full", "Own/*", "2026-11-27T08:00:00.000Z")}\n${row("supervised", "own/*", "2026-11-27T09:00:00.000Z")}\n`);
    expect(await setRepoIn(run)("full", "every", "*")).toBe(0);
    expect(printed.at(-1)).toBe("Mode: Full for repository *. A thread's own or inherited grant still comes first, and so do the grants for own/* (supervised).");
  });

  test("a ledger row that names both a thread and a repository, or a scope that is no repository, grants nothing", async () => {
    const env = settings({});
    const row = { type: "mode", mode: "full", words: '2026-11-27 "mode full"', thread: "conductor", message: "m", machine: "box", at: "2026-11-27T08:00:00.000Z" };
    for (const bad of [{ ...row, for: "lane", repo: "own/tools" }, { ...row, repo: "own" }, { ...row, repo: "own/tools/x" }, { ...row, for: "lane", repo: null }, { ...row, for: null, repo: "own/tools" }]) {
      const home = temp.make("bad-row-");
      mkdirSync(join(home, ".local/state/hedge"), { recursive: true });
      writeFileSync(join(home, ".local/state/hedge/decisions.jsonl"), `${JSON.stringify(bad)}\n`);
      expect((await commandModes({ ...env, T3CODE_THREAD_ID: "lane" }, () => localLedger(home).read(), async () => [thread("lane")], home)("own/tools")).mode).toBe("supervised");
    }
  });

  test("a card names its thread in either T3 id form", async () => {
    const run = context([card("mode full", "Which mode should thread lane run in?", "bare"), card("mode full", "Which mode should thread `t3:lane` run in?", "code")], [thread("conductor"), thread("t3:lane", "conductor")], []);
    expect(await set(run, "full", "mode full", "bare", "conductor", "t3:lane")).toBe(0);
    expect(await set(run, "full", "mode full", "code", "conductor", "lane")).toBe(0);
  });

  test("show reads the repository from the checkout's GitHub origin, with or without a trailing slash", async () => {
    for (const origin of ["https://github.com/own/strict/", "git@github.com:own/strict.git", "ssh://git@github.com/own/strict.git", "https://token@github.com/own/strict", "https://GITHUB.COM/own/strict", "https://www.github.com/own/strict.git", ["https://app", "pw@github.com/own/strict.git"].join(":")]) {
      const printed: string[] = [];
      const { repository: _, ...run } = grantStrict(context([], threads, printed));
      Bun.spawnSync(["git", "init", "-q", run.cwd]);
      Bun.spawnSync(["git", "-C", run.cwd, "remote", "add", "origin", origin]);
      await modeCommand(["show", "--thread", "side-fix"], run);
      expect(printed.at(-1)).toStartWith(strictAuto);
    }
  });

  test("show reads no repository from an origin on another host or a local path, even one whose name or path holds github.com", async () => {
    for (const origin of ["https://notgithub.com/own/strict", "https://git.example.net/github.com/own/strict.git", "git@github.com.example.net:own/strict.git", "github.com/own/strict", "evil.example:x@github.com:own/strict", "https://github.com/own/strict!", "https://github.com/own/*", "https:github.com/unused/../own/strict", "https://github.com/unused/../own/strict", "https://github.com:443/own/strict", "https://github.com/own/str%69ct", "https://evil.example?x@github.com/own/strict", "https://evil.example#x@github.com/own/strict", "https://evil.example\\x@github.com/own/strict", "https://evil.example/x@github.com/own/strict"]) {
      const printed: string[] = [];
      const { repository: _, ...run } = grantStrict(context([], threads, printed));
      Bun.spawnSync(["git", "init", "-q", run.cwd]);
      Bun.spawnSync(["git", "-C", run.cwd, "remote", "add", "origin", origin]);
      await modeCommand(["show", "--thread", "side-fix"], run);
      expect(printed.at(-1)).toStartWith(noGrant);
    }
  });

  test("show stops and names the decision ledger while it cannot be read", async () => {
    const run = context([], threads, []);
    mkdirSync(join(run.home, ".local/state/hedge/decisions.jsonl"), { recursive: true });
    await expect(modeCommand(["show", "--thread", "lane", "--repo", "own/tools"], run)).rejects.toThrow("No mode: the decision ledger could not be read (EISDIR");
  });

  test("show reads this machine's copy of the shared ledger while GitHub cannot be reached, says how old it is, and stops once it is older than a day", async () => {
    const printed: string[] = [];
    const remote = profileRemote(temp.make("mode-hub-"));
    remote.append({ type: "mode", mode: "auto", repo: "own/strict", words: '2026-11-27 "mode auto"', thread: "conductor", message: "strict", machine: "box", at: "2026-11-27T08:00:00.000Z" });
    const run = { ...context([], threads, printed), env: { ...gitEnv, ...remote.env, ...settings({ "hub.alias": "hub" }) } };
    const show = () => modeCommand(["show", "--thread", "side-fix", "--repo", "own/strict"], run);
    const fetchedAgo = (ms: number) => writeFileSync(join(run.home, ".local/state/hedge/decisions/fetched"), new Date(Date.now() - ms).toISOString());
    await show();
    expect(printed.at(-1)).toBe(`${strictAuto}\nrepository: own/strict\nlabel: mode:auto`);

    remote.marker("down", true);
    fetchedAgo(120_000);
    await show();
    expect(printed.at(-1)).toBe(`${strictAuto}\nrepository: own/strict\nlabel: mode:auto\nledger: Could not fetch the shared decision ledger, so this reads the copy fetched 2 minutes ago: could not fetch git@github.com:example/profile.git: ssh: connect to host github.com port 22: Connection refused.`);
    fetchedAgo(25 * 3600_000);
    await expect(show()).rejects.toThrow("No mode: the decision ledger could not be read (The shared decision ledger was last fetched 25 hours ago, more than a day, so Hedge does not trust it");
  });

  test("show stops on an unread decision ledger before it names the checkout's repository", async () => {
    const said: string[] = [];
    for (const unreadable of [true, false]) {
      const printed: string[] = [];
      const { repository: _, ...run } = context([], threads, printed);
      Bun.spawnSync(["git", "init", "-q", run.cwd]);
      Bun.spawnSync(["git", "-C", run.cwd, "remote", "add", "origin", "https://github.com/own/strict"]);
      if (unreadable) mkdirSync(join(run.home, ".local/state/hedge/decisions.jsonl"), { recursive: true });
      else grantStrict(run);
      const shown = await modeCommand(["show", "--thread", "side-fix"], run).then(() => printed.join("\n").split("\n").slice(0, 2).join("\n"), (error: Error) => error.message.split(" (")[0]!);
      said.push(shown);
    }
    expect(said).toEqual(["No mode: the decision ledger could not be read", strictAuto]);
  });

  test("show takes --repo over the checkout's repository", async () => {
    const printed: string[] = [];
    const run = grantStrict({ ...context([], threads, printed), repository: () => "own/tools" });
    await modeCommand(["show", "--thread", "side-fix", "--repo", "own/strict"], run);
    expect(printed.at(-1)).toStartWith(strictAuto);
  });
});

describe("a slow T3 answer", () => {
  const stubHome = (stub: { home: string }) => {
    const home = temp.make("t3-home-");
    mkdirSync(join(home, ".t3/userdata"), { recursive: true });
    copyFileSync(join(stub.home, ".t3/userdata/server-runtime.json"), join(home, ".t3/userdata/server-runtime.json"));
    return home;
  };
  // A T3 CLI that hangs on the calls `hangs` picks, until the limit Hedge gave it, and runs the stub's CLI otherwise.
  const slowCli = (hangs: (call: number) => boolean) => {
    const calls: { argv: string; ms: number }[] = [];
    let at = 0;
    const clock: T3Clock = {
      now: () => at,
      cli: (ms): RunT3Cli => (server, argv) => {
        calls.push({ argv: argv.slice(0, 3).join(" "), ms });
        if (!hangs(calls.length)) return t3CliRunner({ timeoutMs: ms })(server, argv);
        at += ms;
        return { status: null, stdout: "", error: `timed out after ${ms} ms` };
      },
      timer: realT3Clock.timer,
    };
    return { clock, calls };
  };
  const threads = { projects: [], threads: [thread("lane", "conductor"), thread("conductor")] };

  test("a command's slow first answer succeeds on the retry, and each CLI call waits 10 seconds", async () => {
    const stub = await startT3Stub({ shell: threads });
    try {
      const { clock, calls } = slowCli((call) => call === 1);
      expect(await chainOf("lane", t3Threads(stubHome(stub), commandT3, clock))).toEqual(["lane", "conductor"]);
      expect(calls).toEqual([{ argv: "auth session issue", ms: 10_000 }, { argv: "auth session issue", ms: 10_000 }, { argv: "auth session revoke", ms: 10_000 }]);
    } finally { await stub.stop(); }
  });

  test("two timeouts still give no mode", async () => {
    const stub = await startT3Stub({ shell: threads });
    try {
      for (const limits of [commandT3, hookT3]) {
        const { clock, calls } = slowCli(() => true);
        await expect(chainOf("lane", t3Threads(stubHome(stub), limits, clock))).rejects.toThrow(`No mode: the T3 lineage of thread lane could not be read (T3 auth session issue failed: timed out after ${limits.cliMs ?? limits.callMs} ms)`);
        expect(calls.map(({ argv }) => argv)).toEqual(["auth session issue", "auth session issue"]);
      }
    } finally { await stub.stop(); }
  });

  test("a refusal that is no timeout does not retry", async () => {
    const down = await startT3Stub({ shell: { projects: [], threads: [thread("lane", "conductor")] }, archived: false as never });
    try {
      const { clock, calls } = slowCli(() => false);
      await expect(chainOf("lane", t3Threads(stubHome(down), commandT3, clock))).rejects.toThrow("No mode: the T3 lineage of thread lane could not be read (T3 RPC request failed)");
      expect(calls.map(({ argv }) => argv)).toEqual(["auth session issue", "auth session revoke"]);
    } finally { await down.stop(); }
    let tries = 0;
    const refused = new Error("T3 RPC request failed; T3 auth session revoke failed: shell-session timed out after 3000 ms");
    await expect(retryT3Timeout(commandT3, async () => { tries += 1; throw refused; })).rejects.toBe(refused);
    expect(tries).toBe(1);
  });

  test("only a T3 timeout retries, whichever step timed out", async () => {
    const kinds: [string, number][] = [
      ["T3 auth session issue failed: timed out after 10000 ms", 2],
      ["T3 did not answer orchestration.getArchivedShellSnapshot within 10000 ms", 2],
      ["T3 did not answer at http://127.0.0.1:1: no answer to /api/orchestration/shell within 10000 ms", 2],
      ["T3 auth session revoke failed: shell-session timed out after 10000 ms", 2],
      ["T3 gave no list of active threads; T3 auth session revoke failed: shell-session timed out after 10000 ms", 1],
      ["T3 did not answer at http://127.0.0.1:1 within 10000 ms", 2],
      ["T3 did not answer at http://127.0.0.1:1", 1],
      ["T3 did not answer at http://127.0.0.1:1: Unable to connect", 1],
      ["T3 auth session issue failed: exit 1: not signed in", 1],
      ["T3 auth session issue failed: Hedge's 10000 ms for this T3 read ran out", 1],
    ];
    for (const [message, expected] of kinds) {
      let tries = 0;
      await expect(retryT3Timeout(commandT3, async () => { tries += 1; throw new Error(message); })).rejects.toThrow(message);
      expect([message, tries]).toEqual([message, expected]);
    }
  });

  // A T3 whose CLI calls and HTTP or socket steps take the time `took` gives them, and time out past the limit Hedge gave them.
  const timedT3 = (took: (what: string) => number) => {
    const calls: { argv: string; ms: number }[] = [];
    let at = 0;
    const clock: T3Clock = {
      now: () => at,
      cli: (ms): RunT3Cli => (server, argv) => {
        calls.push({ argv: argv.slice(0, 3).join(" "), ms });
        const spent = took(argv.slice(0, 3).join(" "));
        at += Math.min(spent, ms);
        return spent < ms ? t3CliRunner({ timeoutMs: ms })(server, argv) : { status: null, stdout: "", error: `timed out after ${ms} ms` };
      },
      timer: (what, ms, expire) => {
        const spent = took(what);
        at += Math.min(spent, ms);
        if (spent >= ms) expire();
        return () => {};
      },
    };
    return { clock, calls, at: () => at };
  };

  test("a revoke that fails keeps the threads a hook already read", async () => {
    const stub = await startT3Stub({ shell: { projects: [], threads: [thread("lane", "conductor")] }, archived: { projects: [], threads: [thread("conductor")] } });
    try {
      const slow = timedT3((what) => what.startsWith("auth session") ? 2_850 : what.startsWith("connecting") ? 0 : 2_400);
      expect(await chainOf("lane", t3Threads(stubHome(stub), hookT3, slow.clock))).toEqual(["lane", "conductor"]);
      expect(slow.calls.at(-1)).toEqual({ argv: "auth session revoke", ms: 2_350 });
      expect(slow.at()).toBe(hookT3.budgetMs);
    } finally { await stub.stop(); }
  });

  test("a socket connect that times out retries, and a refused one does not", async () => {
    const stub = await startT3Stub({ shell: { projects: [], threads: [thread("lane", "conductor")] }, archived: { projects: [], threads: [thread("conductor")] } });
    try {
      let connects = 0;
      const slow = timedT3((what) => what.startsWith("connecting") && ++connects === 1 ? Number.POSITIVE_INFINITY : 0);
      expect(await chainOf("lane", t3Threads(stubHome(stub), commandT3, slow.clock))).toEqual(["lane", "conductor"]);
      expect(slow.calls.map(({ argv }) => argv)).toEqual(["auth session issue", "auth session revoke", "auth session issue", "auth session revoke"]);
    } finally { await stub.stop(); }
  });

  test("a command's read of a thread's words retries a timeout, with 10 seconds per CLI call", async () => {
    const typed = { item: { id: "m1", type: "user_message", createdBy: "user", creationSource: "web", messageId: "m1", text: "Run it", startedAt: "2026-12-24T07:00:00Z", updatedAt: "2026-12-24T07:00:00Z" } };
    const stub = await startT3Stub({ shell: { projects: [], threads: [{ id: "lane", title: "Lane", projectId: "p", status: "idle" }] }, turnItems: { lane: [typed as never] } });
    try {
      const { clock, calls } = slowCli((call) => call === 1);
      expect((await t3ThreadWords(stubHome(stub), false, commandT3, clock)("lane")).map((word) => word.text)).toEqual(["Run it"]);
      expect(calls).toEqual([{ argv: "auth session issue", ms: 10_000 }, { argv: "auth session issue", ms: 10_000 }, { argv: "auth session revoke", ms: 10_000 }]);
    } finally { await stub.stop(); }
  });

  const typedWord = { item: { id: "m1", type: "user_message", createdBy: "user", creationSource: "web", messageId: "m1", text: "Run it", startedAt: "2026-12-24T07:00:00Z", updatedAt: "2026-12-24T07:00:00Z" } };
  const wordsStub = () => startT3Stub({ shell: { projects: [], threads: [{ id: "lane", title: "Lane", projectId: "p", status: "idle" }] }, turnItems: { lane: [typedWord as never] } });

  test("no command gets less time per step than withT3Session gave it before: a 12 second read answers in one try", async () => {
    const stub = await wordsStub();
    try {
      const slow = timedT3((what) => what.startsWith("auth session") ? 9_000 : 12_000);
      expect((await t3ThreadWords(stubHome(stub), false, commandT3, slow.clock)("lane")).map((word) => word.text)).toEqual(["Run it"]);
      expect(slow.calls).toEqual([{ argv: "auth session issue", ms: 10_000 }, { argv: "auth session revoke", ms: 10_000 }]);
    } finally { await stub.stop(); }
  });

  test("a revoke that fails keeps the words already read", async () => {
    const stub = await wordsStub();
    try {
      const slow = timedT3((what) => what === "auth session revoke" ? Number.POSITIVE_INFINITY : 0);
      expect((await t3ThreadWords(stubHome(stub), false, commandT3, slow.clock)("lane")).map((word) => word.text)).toEqual(["Run it"]);
    } finally { await stub.stop(); }
  });

  test("the merge gate reads a thread's words in one try of up to 8 seconds, the review-round card's own deadline", async () => {
    const stub = await wordsStub();
    try {
      const home = stubHome(stub);
      const slow = timedT3((what) => what.includes("/bounded") ? 4_000 : 0);
      expect((await realGateIO(home, { T3CODE_THREAD_ID: "lane" }, async () => [], async () => [], slow.clock).words!()).map((word) => word.text)).toEqual(["Run it"]);
      const hung = timedT3((what) => what.startsWith("auth session") ? 0 : Number.POSITIVE_INFINITY);
      await expect(realGateIO(home, { T3CODE_THREAD_ID: "lane" }, async () => [], async () => [], hung.clock).words!()).rejects.toThrow("within 8000 ms");
      expect(hung.calls.map(({ argv }) => argv)).toEqual(["auth session issue"]);
      expect(hung.at()).toBe(8_000);
    } finally { await stub.stop(); }
  });

  test("a hook's read, retry included, ends inside the hook's budget", async () => {
    const server = {} as T3Server;
    // Every step takes the whole limit it gets; the step at `hangAt` of each try times out, the others answer just in time.
    for (const hangAt of [0, 1, 2, 3, 4]) {
      let at = 0;
      let step = 0;
      const tries: number[] = [];
      const clock: T3Clock = {
        now: () => at,
        cli: (ms) => () => { at += ms; return step++ % 5 === hangAt ? { status: null, stdout: "", error: `timed out after ${ms} ms` } : { status: 0, stdout: "" }; },
        timer: (_what, ms, expire) => { at += ms; if (step++ % 5 === hangAt) expire(); return () => {}; },
      };
      const read = retryT3Timeout(hookT3, async ({ runCli, deadline, timeoutMs }) => {
        tries.push(at);
        step = 0;
        for (let index = 0; index < 5; index += 1) {
          let expired = false;
          const answer = index % 2 ? (deadline("a T3 read", timeoutMs, () => { expired = true; }), expired) : (await runCli(server, [])).error !== undefined;
          if (answer) throw new Error(`T3 did not answer a T3 read within ${timeoutMs} ms`);
        }
        return "threads";
      }, clock);
      await expect(read).rejects.toThrow("within 3000 ms");
      expect(at).toBeLessThanOrEqual(hookT3.budgetMs);
      expect(tries.length).toBe(hangAt <= 1 ? 2 : 1);
    }
  });
});

import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync, closeSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gitEnv } from "../../../src/testing/git.ts";
import { spawnAsync } from "../../../src/testing/spawn.ts";
import { cleanFixtures, fixture } from "./proof-testing.ts";
import { decisionCommand } from "./decision-cli.ts";
import { modeCommand } from "./mode-cli.ts";
import { ledgerPath, localLedger, type GateResult, type LedgerEvent } from "./decision-ledger.ts";
import { changedUnderGate, decisionLedger, gitLedger, LedgerUnavailable, run, unsharedNote } from "./decision-store.ts";
import { realIntentIO, sharedEvents } from "../../guards/lib/merge-gate.ts";
import { mergeGate } from "../../guards/hooks/merge-gate.ts";

afterEach(cleanFixtures);

const remote = "git@github.com:example/profile.git";
const realGit = Bun.which("git")!;
const start = Date.parse("2026-12-11T10:00:00Z");
const gate = (pr: number, machine = "node"): GateResult => ({ type: "gate", repository: "example/product", pr, commit: String(pr % 10).repeat(40), passed: true, machine, at: "2026-12-11T09:00:00.000Z" });
const line = (event: GateResult) => JSON.stringify(event);

async function world() {
  const root = fixture("hedge-decision-store-");
  const [served, bin, profile] = ["github.com", "bin", "profile"].map((name) => join(root, name));
  const bare = join(served, "git/example/profile.git");
  for (const path of [bare, bin, profile]) mkdirSync(path, { recursive: true });
  const ssh = join(root, "ssh");
  writeFileSync(ssh, `#!/bin/sh\ncase "$1" in *@github.com) ;; *) exit 255;; esac\ncd "${served}/\${1%@*}" 2>/dev/null || { echo "ssh: connect to host github.com port 22: Connection refused" >&2; exit 255; }\nexec sh -c "git \${2#git-}"\n`, { mode: 0o755 });
  const visibility = join(root, "visibility");
  writeFileSync(visibility, "PRIVATE\n");
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n[ "$1 $2 $3" = "repo view example/profile" ] || exit 1\ncat "${visibility}"\n`, { mode: 0o755 });
  const hook = join(root, "git-hook");
  writeFileSync(join(bin, "git"), `#!/bin/sh\nif [ -f "${hook}.sh" ] && [ "$3" = "$(cat "${hook}.on")" ]; then\n  mv "${hook}.sh" "${hook}.ran"\n  if [ -f "${hook}.instead" ]; then rm "${hook}.instead"; exec sh "${hook}.ran" "$@"; fi\n  "${realGit}" "$@"; code=$?\n  sh "${hook}.ran" "$@"\n  exit $code\nfi\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
  const onGit = (subcommand: string, script: string, instead = false) => {
    writeFileSync(`${hook}.on`, subcommand);
    if (instead) writeFileSync(`${hook}.instead`, "");
    writeFileSync(`${hook}.sh`, script);
  };
  writeFileSync(join(profile, "hedge.json"), JSON.stringify({ hub: "hub" }));
  const env: Record<string, string | undefined> = {
    ...gitEnv, HOME: root, PATH: `${bin}:${process.env.PATH}`, GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: "simple", GIT_ALLOW_PROTOCOL: "file:ssh",
    HEDGE_PROFILE_DIR: profile, HEDGE_SETTINGS: JSON.stringify({ "hub.alias": "hub" }),
  };
  const git = async (cwd: string, ...args: string[]) => {
    const result = await spawnAsync(["git", ...args], { cwd, env: env as Record<string, string> });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  await git(root, "init", "-q", "--bare", bare);
  await git(profile, "init", "-q");
  await git(profile, "remote", "add", "origin", remote);
  const clock = { at: start, step: 0 };
  const notices: string[] = [];
  const machine = (name: string) => {
    const home = join(root, name);
    mkdirSync(join(home, ".config/hedge"), { recursive: true });
    writeFileSync(join(home, ".config/hedge/machine.json"), JSON.stringify({ schema: 1, name }));
    const ledger = gitLedger({ home, env, remote, machine: name, now: () => new Date((clock.at += clock.step)), sleep: async () => {}, notice: (text) => notices.push(`${name}: ${text}`) });
    return { name, home, ledger, pending: () => readFileSync(join(home, ".local/state/hedge/decisions/pending.jsonl"), "utf8") };
  };
  const hub = machine("hub");
  const migrate = async (on = hub, waiting: () => void = () => {}, migrateEnv: Record<string, string | undefined> = env) => {
    const printed: string[] = [];
    const code = await decisionCommand(["migrate"], { home: on.home, cwd: root, env: migrateEnv, print: (text) => printed.push(text), now: () => new Date(clock.at), sleep: async () => waiting() });
    return { code, output: printed.join("\n") };
  };
  const branch = () => git(bare, "cat-file", "blob", "hedge-decisions:decisions.jsonl").then((text) => `${text}\n`, () => undefined);
  const unreachable = () => renameSync(served, `${served}.away`);
  const reachable = () => renameSync(`${served}.away`, served);
  return { root, bare, env, clock, notices, hub, machine, migrate, branch, git, visibility, unreachable, reachable, onGit };
}

const legacy = (home: string, text: string) => {
  mkdirSync(join(ledgerPath(home), ".."), { recursive: true });
  writeFileSync(ledgerPath(home), text);
};

test("before the hub migrates, reads fail closed and an append stays on this machine until the branch exists", async () => {
  const shared = await world();
  const node = shared.machine("node");
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);

  expect(await node.ledger.append(gate(2))).toEqual({ shared: false, why: expect.stringContaining("no hedge-decisions branch") });
  const refused = node.ledger.read();
  await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
  await expect(refused).rejects.toThrow("run hedge decision migrate on the hub");

  expect((await shared.migrate()).code).toBe(0);
  expect(await node.ledger.sync()).toEqual({ shared: true });
  expect(await node.ledger.read()).toEqual([gate(1, "hub"), gate(2)]);
  expect(await shared.branch()).toBe(`${line(gate(1, "hub"))}\n${line(gate(2))}\n`);
  expect(node.pending()).toBe("");
});

test("migrate puts the hub's ledger on the branch byte for byte and fences the old path, so an older engine on the hub fails closed", async () => {
  const shared = await world();
  const old = `${line(gate(1, "hub"))}\n{"torn": \n${line(gate(2, "hub"))}\n`;
  legacy(shared.hub.home, old);

  const migrated = await shared.migrate();
  expect(migrated.code).toBe(0);
  expect(migrated.output).toContain("3 lines of the decision ledger are on the hedge-decisions branch of example/profile");
  expect(await shared.branch()).toBe(old);
  expect(readFileSync(`${ledgerPath(shared.hub.home)}.migrated`, "utf8")).toBe(old);
  expect(statSync(ledgerPath(shared.hub.home)).isDirectory()).toBe(true);

  await expect(localLedger(shared.hub.home).read()).rejects.toThrow();
  await expect(localLedger(shared.hub.home).append(gate(3, "hub"))).rejects.toThrow();
  expect(readFileSync(`${ledgerPath(shared.hub.home)}.migrated`, "utf8")).toBe(old);
});

test("migrate run again finds the branch verified and changes nothing", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  expect((await shared.migrate()).code).toBe(0);
  const first = await shared.git(shared.bare, "rev-parse", "hedge-decisions");

  const again = await shared.migrate();
  expect(again.code).toBe(0);
  expect(again.output).toContain("1 line of the decision ledger is on the hedge-decisions branch");
  expect(await shared.git(shared.bare, "rev-parse", "hedge-decisions")).toBe(first);
});

test("migrate carries the line of an old writer that was still appending while it waited", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  const writer = openSync(ledgerPath(shared.hub.home), "a");

  const migrated = await shared.migrate(shared.hub, () => writeSync(writer, `${line(gate(2, "hub"))}\n`));
  closeSync(writer);

  expect(migrated.code).toBe(0);
  expect(await shared.branch()).toBe(`${line(gate(1, "hub"))}\n${line(gate(2, "hub"))}\n`);
});

test("migrate run again after it stopped carries the file an old writer made at the old path", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  writeFileSync(`${ledgerPath(shared.hub.home)}.migrated`, `${line(gate(1, "hub"))}\n`);
  writeFileSync(ledgerPath(shared.hub.home), `${line(gate(2, "hub"))}\n`);

  const migrated = await shared.migrate();

  expect(migrated.code).toBe(0);
  expect(await shared.branch()).toBe(`${line(gate(1, "hub"))}\n${line(gate(2, "hub"))}\n`);
  expect(statSync(ledgerPath(shared.hub.home)).isDirectory()).toBe(true);
});

test("migrate refuses a public profile repo before it moves or uploads anything", async () => {
  const shared = await world();
  const old = `${line(gate(1, "hub"))}\n`;
  legacy(shared.hub.home, old);
  writeFileSync(shared.visibility, "PUBLIC\n");

  await expect(shared.migrate()).rejects.toThrow("example/profile is not private");
  expect(readFileSync(ledgerPath(shared.hub.home), "utf8")).toBe(old);
  expect(await shared.branch()).toBeUndefined();
});

test("migrate refuses on a machine that is not the hub", async () => {
  const shared = await world();
  await expect(shared.migrate(shared.machine("node"))).rejects.toThrow("Run hedge decision migrate on the hub, hub");
  expect(await shared.branch()).toBeUndefined();
});

test("a decision one machine shares reaches another once that machine's copy is 30 seconds old", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const [one, two] = [shared.machine("one"), shared.machine("two")];

  expect(await one.ledger.append(gate(1, "one"))).toEqual({ shared: true });
  expect(await two.ledger.read()).toEqual([gate(1, "one")]);

  shared.clock.at += 10_000;
  await one.ledger.append(gate(2, "one"));
  expect(await two.ledger.read()).toEqual([gate(1, "one")]);
  shared.clock.at += 21_000;
  expect(await two.ledger.read()).toEqual([gate(1, "one"), gate(2, "one")]);
});

test("when another machine pushes first, the append fetches again and lands after it", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  await shared.migrate();
  const racer = join(shared.root, "racer.jsonl");
  writeFileSync(racer, `${line(gate(2, "two"))}\n`);
  writeFileSync(join(shared.bare, "hooks/pre-receive"), `#!/bin/sh
[ -e "$GIT_DIR/raced" ] && exit 0
touch "$GIT_DIR/raced"
unset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
old=$(git rev-parse refs/heads/hedge-decisions)
blob=$({ git cat-file blob "$old:decisions.jsonl"; cat "${racer}"; } | git hash-object -w --stdin)
tree=$(printf '100644 blob %s\\tdecisions.jsonl\\n' "$blob" | git mktree)
git update-ref refs/heads/hedge-decisions "$(git commit-tree "$tree" -p "$old" -m race)" "$old"
`, { mode: 0o755 });
  const one = shared.machine("one");

  expect(await one.ledger.append(gate(3, "one"))).toEqual({ shared: true });

  expect(existsSync(join(shared.bare, "raced"))).toBe(true);
  expect(await shared.branch()).toBe([gate(1, "hub"), gate(2, "two"), gate(3, "one")].map((event) => `${line(event)}\n`).join(""));
  expect(await one.ledger.read()).toEqual([gate(1, "hub"), gate(2, "two"), gate(3, "one")]);
});

test("when GitHub cannot be reached, a read uses the last fetched copy with its pending lines, says how old it is, and fails closed after a day", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  await shared.migrate();
  const node = shared.machine("node");
  expect(await node.ledger.read()).toEqual([gate(1, "hub")]);

  shared.unreachable();
  shared.clock.at += 5 * 60_000;
  expect(await node.ledger.append(gate(2))).toEqual({ shared: false, why: expect.stringContaining("could not fetch") });
  expect(await node.ledger.read()).toEqual([gate(1, "hub"), gate(2)]);
  expect(shared.notices.at(-1)).toBe("node: Could not fetch the shared decision ledger, so this reads the copy fetched 5 minutes ago: could not fetch git@github.com:example/profile.git: ssh: connect to host github.com port 22: Connection refused.");

  shared.clock.at += 24 * 60 * 60_000;
  await expect(node.ledger.read()).rejects.toThrow("last fetched 24 hours ago");

  shared.reachable();
  expect(await node.ledger.read()).toEqual([gate(1, "hub"), gate(2)]);
  expect(await shared.branch()).toBe(`${line(gate(1, "hub"))}\n`);
  expect(await node.ledger.sync()).toEqual({ shared: true });
  expect(await shared.branch()).toBe(`${line(gate(1, "hub"))}\n${line(gate(2))}\n`);
});

test("a pending line that another push already shared leaves the queue without a second copy on the branch", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const [one, two] = [shared.machine("one"), shared.machine("two")];
  shared.unreachable();
  await one.ledger.append(gate(1, "one"));
  shared.reachable();
  await two.ledger.append(gate(1, "one"));

  expect(await one.ledger.read()).toEqual([gate(1, "one")]);
  expect(await one.ledger.sync()).toEqual({ shared: true });
  expect(await shared.branch()).toBe(`${line(gate(1, "one"))}\n`);
  expect(one.pending()).toBe("");
});

test("the store signs its commits when the machine signs commits", async () => {
  const shared = await world();
  const keys = join(shared.root, "keys");
  mkdirSync(keys);
  const made = await spawnAsync(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", join(keys, "id")]);
  expect(made.exitCode).toBe(0);
  writeFileSync(join(keys, "allowed"), `test@example.com ${readFileSync(join(keys, "id.pub"), "utf8")}`);
  const config = join(shared.root, "gitconfig");
  writeFileSync(config, `[commit]\n\tgpgsign = true\n[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tallowedSignersFile = ${join(keys, "allowed")}\n[user]\n\tsigningkey = ${join(keys, "id.pub")}\n`);
  shared.env.GIT_CONFIG_GLOBAL = config;
  legacy(shared.hub.home, "");
  await shared.migrate();
  const node = shared.machine("node");

  await node.ledger.append(gate(1));

  expect((await spawnAsync(["git", "verify-commit", "hedge-decisions"], { cwd: shared.bare, env: shared.env as Record<string, string> })).exitCode).toBe(0);
  expect((await spawnAsync(["git", "verify-commit", "hedge-decisions~1"], { cwd: shared.bare, env: shared.env as Record<string, string> })).exitCode).toBe(0);
});

test("an append after a torn pending line keeps both lines apart", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const node = shared.machine("node");
  mkdirSync(join(node.home, ".local/state/hedge/decisions"), { recursive: true });
  appendFileSync(join(node.home, ".local/state/hedge/decisions/pending.jsonl"), '{"type":"ga');

  await node.ledger.append(gate(1));

  expect(await shared.branch()).toBe(`${line(gate(1))}\n`);
  expect(node.pending()).toBe("");
});

test("migrate refuses when the branch does not start with the lines of the hub's file", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  await shared.migrate();
  appendFileSync(`${ledgerPath(shared.hub.home)}.migrated`, `${line(gate(2, "hub"))}\n`);

  await expect(shared.migrate()).rejects.toThrow("The hedge-decisions branch of example/profile does not start with the lines of");
  expect((await command(shared.hub.home, shared.env, "migrate", "--check")).code).toBe(1);
});

const command = async (home: string, env: Record<string, string | undefined>, ...args: string[]) => {
  const printed: string[] = [];
  const code = await decisionCommand(args, { home, cwd: home, env, print: (text) => printed.push(text) });
  return { code, output: printed.join("\n") };
};

test("an append GitHub cannot take stays on this machine and says so, and hedge decision sync exits 1 until it shares the line", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const node = shared.machine("node");
  await node.ledger.read();
  shared.unreachable();

  expect(await node.ledger.append(gate(1))).toEqual({ shared: false, why: expect.stringContaining("could not fetch") });
  expect(shared.notices).toEqual([expect.stringMatching(new RegExp(`^node: ${unsharedNote.slice(0, 40)}.*\\(could not fetch`))]);
  expect(await command(node.home, shared.env, "sync")).toEqual({ code: 1, output: expect.stringContaining("The decision ledger is not shared yet: could not fetch") });
  expect(node.pending()).toBe(`${line(gate(1))}\n`);

  shared.reachable();
  expect(await command(node.home, shared.env, "sync")).toEqual({ code: 0, output: "" });
  expect(await shared.branch()).toBe(`${line(gate(1))}\n`);
  expect(node.pending()).toBe("");
});

test("migrate --check exits 1 on the hub until its file is fenced and the branch fetched, and 0 on a node", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  const node = shared.machine("node");

  expect((await command(shared.hub.home, shared.env, "migrate", "--check")).code).toBe(1);
  expect((await command(node.home, shared.env, "migrate", "--check")).code).toBe(0);
  await shared.migrate();
  expect((await command(shared.hub.home, shared.env, "migrate", "--check")).code).toBe(0);

  rmSync(ledgerPath(shared.hub.home), { recursive: true });
  legacy(shared.hub.home, "");
  expect((await command(shared.hub.home, shared.env, "migrate", "--check")).code).toBe(1);

  rmSync(ledgerPath(shared.hub.home));
  mkdirSync(ledgerPath(shared.hub.home));
  rmSync(join(ledgerPath(shared.hub.home), "..", "decisions", "repo"), { recursive: true });
  expect((await command(shared.hub.home, shared.env, "migrate", "--check")).code).toBe(1);
});

test("migrate --check exits 1 on a fenced hub whose old file is gone or unreadable, since it cannot verify the branch", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  await shared.migrate();
  const archive = `${ledgerPath(shared.hub.home)}.migrated`;
  expect((await command(shared.hub.home, shared.env, "migrate", "--check")).code).toBe(0);

  renameSync(archive, `${archive}.aside`);
  expect((await command(shared.hub.home, shared.env, "migrate", "--check")).code).toBe(1);
  renameSync(`${archive}.aside`, archive);
  mkdirSync(`${archive}.dir`);
  renameSync(archive, join(`${archive}.dir`, "file"));
  mkdirSync(archive);
  expect((await command(shared.hub.home, shared.env, "migrate", "--check")).code).toBe(1);
});

test("a gate pass is not shared when a decision lands on the branch after the gate read it, and another PR's gate result does not stop it", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const [one, two] = [shared.machine("one"), shared.machine("two")];
  await one.ledger.sync();
  const judged = (await one.ledger.view()).shared;

  await two.ledger.append(gate(7, "two"));
  expect(await one.ledger.publish(gate(1, "one"), judged)).toEqual({ shared: true });

  const later = (await one.ledger.view()).shared;
  await two.ledger.append({ type: "void", id: "d-1a2b3c4d", reason: "the user took it back", at: "2026-12-11T09:30:00.000Z" });
  expect(await one.ledger.publish(gate(2, "one"), later)).toEqual({ shared: false, why: changedUnderGate });
  expect(await shared.branch()).not.toContain(line(gate(2, "one")));
  const now = (await one.ledger.view()).shared;
  expect(await one.ledger.publish(gate(2, "one"), [line(gate(9, "gone")), ...now])).toEqual({ shared: false, why: changedUnderGate });
  expect(await one.ledger.publish(gate(2, "one"), now)).toEqual({ shared: true });

  const before = (await one.ledger.view()).shared;
  await two.ledger.append(gate(5, "two"));
  expect(await one.ledger.publish(gate(5, "one"), before)).toEqual({ shared: false, why: changedUnderGate });
});

const decide = (id: string, prs: string[]): LedgerEvent => ({ type: "decide", decision: { id, at: "2026-12-11T09:10:00.000Z", class: "review", mark: "🤖", question: "Which review level does it get?", answer: "medium", scope: { prs }, where: { thread: "t-two", machine: "two" } } });
const grant = (scope: { repo: string } | { for: string }): LedgerEvent => ({ type: "mode", mode: "full", ...scope, words: "mode full", thread: "t-two", message: "m-1", machine: "two", at: "2026-12-11T09:20:00.000Z" } as LedgerEvent);
const voided = (id: string): LedgerEvent => ({ type: "void", id, reason: "the user took it back", at: "2026-12-11T09:30:00.000Z" });
const reversed = (id: string): LedgerEvent => ({ type: "reverse", id, words: "no, low", thread: "t-two", message: "m-2", machine: "two", at: "2026-12-11T09:40:00.000Z" });

async function gating(earlier: LedgerEvent[] = []) {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const [one, two] = [shared.machine("one"), shared.machine("two")];
  if (earlier.length) await two.ledger.append(...earlier);
  await one.ledger.sync();
  const judged = (await one.ledger.view()).shared;
  const raw = async (text: string) => {
    const file = join(shared.root, "raw.jsonl");
    writeFileSync(file, `${await shared.branch() ?? ""}${text}\n`);
    const blob = await shared.git(shared.bare, "hash-object", "-w", file);
    const tree = await spawnAsync(["git", "mktree"], { cwd: shared.bare, env: shared.env, stdin: new TextEncoder().encode(`100644 blob ${blob}\tdecisions.jsonl\n`) });
    const parent = await shared.git(shared.bare, "rev-parse", "hedge-decisions");
    const made = await shared.git(shared.bare, "commit-tree", tree.stdout.trim(), "-p", parent, "-m", "raw line");
    await shared.git(shared.bare, "update-ref", "refs/heads/hedge-decisions", made);
  };
  return { shared, one, two, judged, raw };
}

test("a decision about another PR lands while the gate runs and the pass is still shared", async () => {
  const { shared, one, two, judged } = await gating();
  await two.ledger.append(decide("d-other-pr", ["example/product#7"]), decide("d-other-repo", ["example/elsewhere#1"]));

  expect(await one.ledger.publish(gate(1, "one"), judged)).toEqual({ shared: true });
  expect(await shared.branch()).toContain(line(gate(1, "one")));
});

test("a void or reversal of another PR's decision lands while the gate runs and the pass is still shared", async () => {
  const { one, two, judged } = await gating([decide("d-old", ["example/product#7"])]);
  await two.ledger.append(decide("d-new", ["example/product#8"]), voided("d-old"), reversed("d-new"));

  expect(await one.ledger.publish(gate(1, "one"), judged)).toEqual({ shared: true });
});

test("a decision that names the gated PR refuses the pass, in any case of its repository and beside other PRs", async () => {
  for (const prs of [["example/product#1"], ["Example/Product#1"], ["example/product#7", "example/product#1"]]) {
    const { shared, one, two, judged } = await gating();
    await two.ledger.append(decide("d-same", prs));
    expect(await one.ledger.publish(gate(1, "one"), judged)).toEqual({ shared: false, why: changedUnderGate });
    expect(await shared.branch()).not.toContain(line(gate(1, "one")));
  }
});

test("a void or reversal of the gated PR's decision, or of a decision the ledger does not hold, refuses the pass", async () => {
  for (const event of [voided("d-mine"), reversed("d-mine"), voided("d-unknown"), reversed("d-unknown")]) {
    const { one, two, judged } = await gating([decide("d-mine", ["example/product#1"])]);
    await two.ledger.append(event);
    expect(await one.ledger.publish(gate(1, "one"), judged)).toEqual({ shared: false, why: changedUnderGate });
  }
});

test("a mode grant for a repository, a thread or everyone refuses the pass", async () => {
  for (const scope of [{ repo: "example/elsewhere" }, { repo: "example/*" }, { repo: "*" }, { for: "t-other" }]) {
    const { one, two, judged } = await gating();
    await two.ledger.append(grant(scope));
    expect(await one.ledger.publish(gate(1, "one"), judged)).toEqual({ shared: false, why: changedUnderGate });
  }
});

test("a line the reader cannot parse refuses the pass", async () => {
  for (const text of ["{not json", JSON.stringify({ type: "decide", decision: { id: "d-bad", scope: { prs: ["example/product#7"] } } }), JSON.stringify({ ...decide("d-zero", ["example/product#01"]) })]) {
    const { one, judged, raw } = await gating();
    await raw(text);
    expect(await one.ledger.publish(gate(1, "one"), judged)).toEqual({ shared: false, why: changedUnderGate });
  }
});

test("a rewritten earlier line refuses the pass even when every new line is about another PR", async () => {
  const { one, two, judged } = await gating([decide("d-old", ["example/product#7"])]);
  await two.ledger.append(decide("d-other", ["example/product#7"]));

  expect(await one.ledger.publish(gate(1, "one"), [JSON.stringify(decide("d-old", ["example/product#9"]))])).toEqual({ shared: false, why: changedUnderGate });
  expect(await one.ledger.publish(gate(1, "one"), judged)).toEqual({ shared: true });
});

test("a gate pass GitHub took while its answer got lost counts as shared on the next try", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const one = shared.machine("one");
  await one.ledger.sync();
  const judged = (await one.ledger.view()).shared;
  shared.onGit("push", `"${realGit}" "$@"\necho "Connection to github.com closed by remote host." >&2\nexit 255\n`, true);

  expect(await one.ledger.publish(gate(1, "one"), judged)).toEqual({ shared: true });

  expect(await shared.branch()).toBe(`${line(gate(1, "one"))}\n`);
});

test("a push that fails without a word from git is not taken for a shared line", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const node = shared.machine("node");
  const hook = join(shared.root, "git-hook");
  shared.onGit("push", `cp "${hook}.ran" "${hook}.sh"\n: > "${hook}.instead"\nexit 1\n`, true);

  expect((await node.ledger.append(gate(1))).shared).toBe(false);

  expect(node.pending()).toBe(`${line(gate(1))}\n`);
});

test("hedge decision sync exits 1 and says why on a hub machine whose profile repo has no origin", async () => {
  const shared = await world();
  const node = shared.machine("node");
  const profile = fixture("hedge-decision-no-origin-");
  Bun.spawnSync(["git", "init", "-q", profile], { env: gitEnv as Record<string, string> });

  const synced = await command(node.home, { ...shared.env, HEDGE_PROFILE_DIR: profile }, "sync");

  expect(synced.code).toBe(1);
  expect(synced.output).toContain(`The decision ledger is not shared yet: This Hedge has the hub`);
  expect(synced.output).toContain(`${profile} has no origin`);
});

test("a profile that names a hub without the hub.alias setting keeps the ledger in the file on this machine, as migrate does", async () => {
  const shared = await world();
  const node = shared.machine("node");
  const noHub = { ...shared.env, HEDGE_SETTINGS: "{}" };

  await decisionLedger(node.home, noHub).append(gate(1));

  expect(readFileSync(ledgerPath(node.home), "utf8")).toBe(`${line(gate(1))}\n`);
  expect((await command(node.home, noHub, "migrate", "--check")).code).toBe(0);
});

test("inside a git hook of another repository, the ledger still shares through the profile repo's origin", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const node = shared.machine("node");
  const hooked = join(shared.root, "product");
  await shared.git(shared.root, "init", "-q", hooked);
  await shared.git(hooked, "remote", "add", "origin", "git@github.com:example/product.git");

  expect(await decisionLedger(node.home, { ...shared.env, GIT_DIR: join(hooked, ".git") }, () => {}).append(gate(1))).toEqual({ shared: true });

  expect(await shared.branch()).toBe(`${line(gate(1))}\n`);
});

test("an error names the profile repo without the credential its origin holds", async () => {
  const shared = await world();
  const secret = ["not", "a", "real", "token"].join("-");
  const node = gitLedger({ home: shared.root, env: shared.env, remote: `https://the-user:${secret}@127.0.0.1:9/example/profile.git`, machine: "node", now: () => new Date(shared.clock.at), sleep: async () => {}, notice: () => {} });

  const failure = await node.read().then(() => undefined, (error: Error) => error.message);
  const appended = await node.append(gate(1));

  expect(failure).toContain("could not fetch https://127.0.0.1:9/example/profile.git");
  expect(`${failure} ${appended.shared ? "" : appended.why}`).not.toContain(secret);
});

test.each([
  [["not", "a", "real", "token"].join("-"), ["not-a-real-token"]],
  [["fixture", "secret"].join(" "), ["secret"]],
  [["fixture", "tail-part"].join("@"), ["tail-part"]],
  [["head-part", "tail-part"].join("\n"), ["head-part", "tail-part"]],
])("an error leaves out the origin's credential %p when Git traces its commands", async (secret, fragments) => {
  const shared = await world();
  const node = gitLedger({ home: shared.root, env: { ...shared.env, GIT_TRACE: "1", GIT_CURL_VERBOSE: "1" }, remote: `https://the-user:${secret}@127.0.0.1:9/example/profile.git`, machine: "node", now: () => new Date(shared.clock.at), sleep: async () => {}, notice: () => {} });

  const failure = await node.read().then(() => undefined, (error: Error) => error.message);
  const appended = await node.append(gate(1));

  expect(failure).toContain("could not fetch https://127.0.0.1:9/example/profile.git");
  for (const fragment of fragments) expect(`${failure} ${appended.shared ? "" : appended.why}`).not.toContain(fragment);
});

async function lockedCopy(onHub = false) {
  const shared = await world();
  shared.clock.at = Date.now() - 2 * 24 * 3600_000;
  legacy(shared.hub.home, "");
  await shared.migrate();
  const node = onHub ? shared.hub : shared.machine("node");
  await node.ledger.read();
  await shared.machine("writer").ledger.append(gate(1, "hub"));
  const repo = join(node.home, ".local/state/hedge/decisions/repo");
  const ref = "refs/heads/hedge-decisions";
  const before = await shared.git(repo, "rev-parse", ref);
  const holder = Bun.spawn([realGit, "-C", repo, "update-ref", "--stdin"], { env: shared.env, stdin: "pipe", stdout: "pipe" });
  holder.stdin.write(`verify ${ref} ${before}\nprepare\n`);
  await holder.stdin.flush();
  const prepared = await holder.stdout.getReader().read();
  expect(new TextDecoder().decode(prepared.value)).toBe("prepare: ok\n");
  return { shared, node, holder, lock: join(repo, `${ref}.lock`) };
}

test("a ref lock reported during fetch recovers without waiting for another sync", async () => {
  const shared = await world();
  legacy(shared.hub.home, line(gate(1)));
  await shared.migrate();
  const node = shared.machine("node");
  shared.onGit("fetch", `cat >&2 <<'ERROR'
error: cannot lock ref 'refs/heads/hedge-decisions': Unable to create '/tmp/cache/./refs/heads/hedge-decisions.lock': File exists.

Another git process seems to be running in this repository, e.g.
an editor opened by 'git commit'. Please make sure all processes
are terminated then try again. If it still fails, a git process
may have crashed in this repository earlier:
remove the file manually to continue.
ERROR
exit 1`, true);

  expect(await sharedEvents(node.home, shared.env)).toEqual([gate(1)]);
});

test("a migration retry cannot publish an older copy while a hub sync recovers a ref lock", async () => {
  const { shared, holder } = await lockedCopy(true);
  holder.kill("SIGKILL");
  await holder.exited;
  const ready = join(shared.root, "fetch-ready");
  const resume = join(shared.root, "fetch-resume");
  expect(Bun.spawnSync(["mkfifo", ready, resume]).exitCode).toBe(0);
  shared.onGit("fetch", `echo paused > "${ready}"\nread reply < "${resume}"`);
  const sync = shared.hub.ledger.sync();
  await readFile(ready);
  try {
    await expect(shared.migrate()).rejects.toThrow("another sync");
  } finally {
    writeFileSync(resume, "go\n");
    expect(await sync).toEqual({ shared: true });
  }
  expect((await shared.migrate()).code).toBe(0);
  expect((await command(shared.hub.home, shared.env, "migrate", "--check")).code).toBe(0);
});

test("a ref lock left by a killed Git writer does not block a fresh merge check or a queued decision", async () => {
  const { shared, node, holder, lock } = await lockedCopy();
  holder.kill("SIGKILL");
  await holder.exited;
  expect(existsSync(lock)).toBe(true);

  expect(await sharedEvents(node.home, shared.env)).toEqual([gate(1, "hub")]);
  expect(await node.ledger.append(gate(2))).toEqual({ shared: true });
  expect(await shared.branch()).toBe(`${line(gate(1, "hub"))}\n${line(gate(2))}\n`);
  shared.unreachable();
  await expect(sharedEvents(node.home, shared.env)).rejects.toThrow("needs a fresh fetch");
});

test("a reader waiting on ref lock recovery sees the fresh copy before the sync finishes", async () => {
  const { shared, node, holder } = await lockedCopy();
  holder.kill("SIGKILL");
  await holder.exited;
  const [ready, resume] = ["ready", "resume"].map((name) => join(shared.root, name));
  expect(Bun.spawnSync(["mkfifo", ready, resume]).exitCode).toBe(0);
  const pause = `echo paused > "${ready}"\nread reply < "${resume}"`;
  shared.onGit("fetch", pause);
  const sync = Bun.spawn([process.execPath, join(import.meta.dir, "../commands/decision.ts"), "sync"], { env: { ...shared.env, HOME: node.home } });
  await readFile(ready);
  shared.onGit("cat-file", pause);
  let waiting = true;
  const reader = gitLedger({ home: node.home, env: shared.env, remote, machine: node.name, sleep: async () => {
    if (!waiting) return;
    waiting = false;
    writeFileSync(resume, "go\n");
    await readFile(ready);
  } });
  try {
    expect(await reader.read()).toEqual([gate(1, "hub")]);
  } finally {
    writeFileSync(resume, "go\n");
    expect(await sync.exited).toBe(0);
  }
});

test("a refresh leaves a live Git writer's ref lock in place and keeps its new copy after the writer commits", async () => {
  const { shared, node, holder, lock } = await lockedCopy();
  try {
    const original = statSync(lock);
    shared.clock.at += 31_000;
    expect(await node.ledger.read()).toEqual([gate(1, "hub")]);
    expect(statSync(lock).ino).toBe(original.ino);
    holder.stdin.write("commit\n");
    holder.stdin.end();
    expect(await holder.exited).toBe(0);
    expect(existsSync(lock)).toBe(false);
    expect(await shared.machine("node").ledger.read()).toEqual([gate(1, "hub")]);
  } finally {
    holder.kill();
  }
});

test("the merge gate reads the branch from a fresh fetch, and refuses a failed fetch and lines this machine has not shared", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const [one, two] = [shared.machine("one"), shared.machine("two")];
  expect(await sharedEvents(two.home, shared.env)).toEqual([]);

  await one.ledger.append(gate(1, "one"));
  expect(await sharedEvents(two.home, shared.env)).toEqual([gate(1, "one")]);

  shared.unreachable();
  await expect(sharedEvents(two.home, shared.env)).rejects.toThrow("the merge gate needs a fresh fetch of the shared ledger and could not get one: could not fetch");
  shared.reachable();

  const hook = join(shared.bare, "hooks/pre-receive");
  writeFileSync(hook, "#!/bin/sh\necho 'protected branch hook declined' >&2\nexit 1\n", { mode: 0o755 });
  await two.ledger.append(gate(2, "two"));
  await expect(sharedEvents(two.home, shared.env)).rejects.toThrow("GitHub refused the push");

  writeFileSync(hook, `#!/bin/sh\nprintf '%s\\n' '${line(gate(3, "two"))}' >> "${join(two.home, ".local/state/hedge/decisions/pending.jsonl")}"\n`, { mode: 0o755 });
  await expect(sharedEvents(two.home, shared.env)).rejects.toThrow("this machine holds decision ledger lines it has not shared yet");
  rmSync(hook);
  expect(await sharedEvents(two.home, shared.env)).toEqual([gate(1, "one"), gate(2, "two"), gate(3, "two")]);
});

test("the installed merge hook on a machine with a hub refuses a merge while it cannot fetch the shared ledger, even with a fresh copy", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const node = shared.machine("node");
  await node.ledger.append(gate(9));
  const where = { home: node.home, env: shared.env, github: { pull: async () => ({ head: "9".repeat(40), base: "main", defaultBranch: "main", open: true }), pullFor: async () => undefined }, intent: { ...realIntentIO, ghRepo: undefined, aliases: () => ({}) }, threads: async () => [] };
  const merge = async () => (await mergeGate({ tool_name: "Bash", tool_input: { command: `gh pr merge 9 --repo example/product --squash --match-head-commit ${"9".repeat(40)}` }, cwd: "/" }, where))?.hookSpecificOutput.permissionDecisionReason;

  shared.unreachable();

  expect(await node.ledger.read()).toEqual([gate(9)]);
  expect(await merge()).toContain("the decision ledger could not be read (the merge gate needs a fresh fetch of the shared ledger and could not get one: could not fetch");
});

test("a sync builds on the commit it read, so a fetch that moves the branch meanwhile cannot drop another machine's line", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const [a, b] = [shared.machine("a"), shared.machine("b")];
  await a.ledger.append(gate(1, "a"));
  await b.ledger.append(gate(2, "b"));
  const before = await shared.git(shared.bare, "rev-parse", "hedge-decisions");
  await b.ledger.append(gate(4, "b"));
  const later = await shared.git(shared.bare, "rev-parse", "hedge-decisions");
  await shared.git(shared.bare, "update-ref", "refs/heads/hedge-decisions", before);
  shared.onGit("cat-file", `git --git-dir "${shared.bare}" update-ref refs/heads/hedge-decisions ${later}\ngit -C "$2" fetch --quiet ${remote} +refs/heads/hedge-decisions:refs/heads/hedge-decisions\n`);

  expect(await a.ledger.append(gate(3, "a"))).toEqual({ shared: true });

  expect(await shared.branch()).toBe([gate(1, "a"), gate(2, "b"), gate(4, "b"), gate(3, "a")].map((event) => `${line(event)}\n`).join(""));
});

test("a ledger file git cannot read fails the read closed, and an append leaves the branch as it was and keeps its line", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  await shared.migrate();
  const node = shared.machine("node");
  await node.ledger.append(gate(2));
  const failRead = `echo "fatal: unable to read the blob" >&2\nexit 128\n`;

  shared.onGit("cat-file", failRead, true);
  await expect(node.ledger.read()).rejects.toBeInstanceOf(LedgerUnavailable);
  shared.onGit("rev-parse", failRead, true);
  await expect(node.ledger.read()).rejects.toBeInstanceOf(LedgerUnavailable);

  shared.onGit("cat-file", failRead, true);
  const appended = await node.ledger.append(gate(3));

  expect(appended.shared).toBe(false);
  expect(await shared.branch()).toBe(`${line(gate(1, "hub"))}\n${line(gate(2))}\n`);
  expect(node.pending()).toBe(`${line(gate(3))}\n`);
});

test("migrate finds the missing branch through git in any language", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  shared.onGit("fetch", `[ "$LC_ALL" = C ] && exec "${realGit}" "$@"\n"${realGit}" "$@" 2> "$2/fetch-error"; code=$?\nsed "s/couldn't find remote ref/Remote-Referenz nicht gefunden/" "$2/fetch-error" >&2\nexit $code\n`, true);

  expect((await shared.migrate()).code).toBe(0);

  expect(await shared.branch()).toBe(`${line(gate(1, "hub"))}\n`);
});

test("migrate refuses before it fences the old path when this machine cannot make a ledger commit", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  const config = join(shared.root, "no-identity.gitconfig");
  writeFileSync(config, "[user]\n\tuseConfigOnly = true\n");
  const { GIT_AUTHOR_NAME: _an, GIT_AUTHOR_EMAIL: _ae, GIT_COMMITTER_NAME: _cn, GIT_COMMITTER_EMAIL: _ce, EMAIL: _email, ...rest } = shared.env;

  await expect(shared.migrate(shared.hub, () => {}, { ...rest, GIT_CONFIG_GLOBAL: config })).rejects.toThrow("cannot make the decision ledger's commits");

  expect(statSync(ledgerPath(shared.hub.home)).isFile()).toBe(true);
  expect(await shared.branch()).toBeUndefined();
});

test("a ledger command that runs inside a git hook leaves the hook's repository alone", async () => {
  const shared = await world();
  legacy(shared.hub.home, "");
  await shared.migrate();
  const hooked = join(shared.root, "product");
  await shared.git(shared.root, "init", "-q", hooked);
  const inHook = { ...shared.env, GIT_DIR: join(hooked, ".git"), GIT_INDEX_FILE: join(hooked, ".git/index"), GIT_WORK_TREE: hooked };
  const node = gitLedger({ home: join(shared.root, "node"), env: inHook, remote, machine: "node", now: () => new Date(shared.clock.at), sleep: async () => {}, notice: () => {} });

  expect(await node.append(gate(1))).toEqual({ shared: true });

  expect(await node.read()).toEqual([gate(1)]);
  expect(await shared.branch()).toBe(`${line(gate(1))}\n`);
  await expect(shared.git(hooked, "rev-parse", "--verify", "--quiet", "refs/heads/hedge-decisions")).rejects.toThrow();
  expect(await shared.git(hooked, "count-objects")).toBe("0 objects, 0 kilobytes");
});

test("the help of hedge decision and hedge mode says where the shared ledger lives, how a write is shared, and how old a read can be", async () => {
  const home = fixture("hedge-decision-help-");
  const decisionHelp = (await command(home, {}, "--help")).output.replace(/\s+/g, " ");
  const modePrinted: string[] = [];
  expect(await modeCommand(["--help"], { home, cwd: home, env: {}, print: (text) => modePrinted.push(text) })).toBe(0);
  const modeHelp = modePrinted.join("\n").replace(/\s+/g, " ");

  expect(decisionHelp).toContain("hedge decision migrate [--check] hedge decision sync The decision ledger");
  expect(decisionHelp).toContain("In a Hedge with a hub, it is the file decisions.jsonl on the hedge-decisions branch of the private profile repo on GitHub, on every machine, the hub included.");
  expect(decisionHelp).toContain("when GitHub cannot take them yet, the command says so, the lines count on this machine, and Hedge shares them at the next sync, within five minutes.");
  expect(decisionHelp).toContain("A read fetches the branch when its copy is older than 30 seconds; when the fetch fails it reads that copy and says how old it is, and past a day it fails.");
  expect(decisionHelp).toContain("that lapsed on a kind that stays open. list prints");
  expect(decisionHelp).toContain("migrate runs on the hub, once. It moves the hub's decision ledger to the hedge-decisions branch of the private profile repo on GitHub, and refuses a profile repo that is not private before it moves anything.");
  expect(decisionHelp).toContain("--check exits 0 once the hub's file is fenced and the fetched branch starts with its lines, and on every machine that is not a hub.");
  expect(decisionHelp).toContain("sync shares the lines this machine has not shared yet and fetches the branch. A job runs it every five minutes. It exits 1 and says why when a line stays unshared.");
  expect(modeHelp).toContain(`While GitHub cannot be reached, show reads this machine's copy of the decision ledger, up to a day old, and says how old it is on a last line that starts with "ledger:". While that lineage cannot be read, or the decision ledger cannot be read, the thread has no mode`);
});

test("usage counts hedge decision migrate and sync as subcommands of hedge decision", () => {
  const pack = JSON.parse(readFileSync(join(import.meta.dir, "../pack.json"), "utf8")) as { subcommands: Record<string, string[]> };
  expect(pack.subcommands.decision).toEqual(expect.arrayContaining(["migrate", "sync"]));
});

test("a git call whose child keeps a pipe open ends with its process group at the deadline, without waiting for the pipe", async () => {
  const folder = fixture("hedge-decision-run-");
  const ready = join(folder, "ready");
  const held = join(folder, "held");
  Bun.spawnSync(["mkfifo", ready, held]);
  const grandchildEnded = readFile(held, "utf8");
  const deadline = new AbortController();
  const running = run(["sh", "-c", '{ sleep 1000 & } > "$1"; echo up > "$0"; wait', ready, held], { env: { PATH: process.env.PATH }, timeoutMs: 600_000, signal: deadline.signal });

  expect(await readFile(ready, "utf8")).toBe("up\n");
  deadline.abort();

  expect(await running).toEqual({ code: 124, stdout: "", stderr: "sh -c did not finish within 600 s" });
  expect(await grandchildEnded).toBe("");
});

test("a fetch time just after the clock still fails closed when the clock passes it during the failed fetch", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  await shared.migrate();
  const node = shared.machine("node");
  expect(await node.ledger.read()).toEqual([gate(1, "hub")]);

  shared.clock.at -= 2_500;
  shared.clock.step = 2_000;
  shared.unreachable();
  await expect(node.ledger.read()).rejects.toThrow("after this machine's clock");
});

test("a copy that passes one day old during the failed fetch fails closed", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  await shared.migrate();
  const node = shared.machine("node");
  expect(await node.ledger.read()).toEqual([gate(1, "hub")]);

  shared.clock.at += 24 * 3600_000 - 3_000;
  shared.clock.step = 2_000;
  shared.unreachable();
  await expect(node.ledger.read()).rejects.toThrow("more than a day");
});

test("a copy already past one day old stays untrusted when the clock moves back during the failed fetch", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  await shared.migrate();
  const node = shared.machine("node");
  expect(await node.ledger.read()).toEqual([gate(1, "hub")]);

  shared.clock.at += 24 * 3600_000 + 6_000;
  shared.clock.step = -4_000;
  shared.unreachable();
  await expect(node.ledger.read()).rejects.toThrow("more than a day");
});

test("a clock that moves back before the fetch time during the failed fetch fails closed", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  await shared.migrate();
  const node = shared.machine("node");
  expect(await node.ledger.read()).toEqual([gate(1, "hub")]);

  shared.clock.at += 63_000;
  shared.clock.step = -32_000;
  shared.unreachable();
  await expect(node.ledger.read()).rejects.toThrow("after this machine's clock");
});

test("an interrupt of Hedge during a git call ends the call's process group and still ends Hedge", async () => {
  const folder = fixture("hedge-decision-interrupt-");
  const [ready, gone] = [join(folder, "ready"), join(folder, "gone")];
  expect(Bun.spawnSync(["mkfifo", ready, gone]).exitCode).toBe(0);
  const hedge = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/interrupted-store-run.ts"), ready, gone], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
  const holderGone = readFile(gone, "utf8");
  const holder = Number((await readFile(ready, "utf8")).trim());
  try {
    hedge.kill("SIGINT");
    expect(await hedge.exited).toBe(130);
    expect(await new Response(hedge.stdout).text()).toBe("");
    expect(await holderGone).toBe("");
  } finally {
    try { process.kill(holder, "SIGKILL"); } catch {}
  }
});

test("when the push goes through but this machine's copy of the branch does not update, the line stays queued until a later sync finds it", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(9, "hub"))}\n`);
  await shared.migrate();
  const node = shared.machine("node");
  shared.onGit("update-ref", "echo \"fatal: cannot lock ref 'refs/heads/hedge-decisions': Unable to create 'refs/heads/hedge-decisions.lock': File exists.\" >&2\nexit 128\n", true);

  expect(await node.ledger.append(gate(1))).toEqual({ shared: false, why: expect.stringContaining("stay queued") });
  expect(node.pending()).toBe(`${line(gate(1))}\n`);
  expect(await node.ledger.read()).toEqual([gate(9, "hub"), gate(1)]);

  expect(await node.ledger.sync()).toEqual({ shared: true });
  expect(node.pending()).toBe("");
  expect(await shared.branch()).toBe(`${line(gate(9, "hub"))}\n${line(gate(1))}\n`);
});

test("a fetch time after this machine's clock is not fresh: a read fetches again, and fails closed when it cannot", async () => {
  const shared = await world();
  legacy(shared.hub.home, `${line(gate(1, "hub"))}\n`);
  await shared.migrate();
  const node = shared.machine("node");
  const other = shared.machine("other");
  expect(await node.ledger.read()).toEqual([gate(1, "hub")]);

  shared.clock.at -= 2 * 24 * 3600_000;
  expect(await other.ledger.append(gate(2, "other"))).toEqual({ shared: true });
  expect(await node.ledger.read()).toEqual([gate(1, "hub"), gate(2, "other")]);

  shared.clock.at -= 3600_000;
  shared.unreachable();
  const refused = node.ledger.read();
  await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
  await expect(refused).rejects.toThrow("after this machine's clock");
});

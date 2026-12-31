import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDirs } from "../../../src/testing/git.ts";
import { hook } from "./ledger-guard.ts";

const temp = tempDirs();
afterEach(() => temp.cleanup());

const refusalOf = async (input: string, provider = "claude", home = temp.make("home-")) => {
  const result = await hook(provider, async () => input, home);
  expect(result.code).toBe(0);
  if (!result.stdout) return undefined;
  const answer = JSON.parse(result.stdout) as { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } };
  expect(answer.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
  return answer.hookSpecificOutput.permissionDecisionReason;
};

const call = (tool_name: string, tool_input: Record<string, unknown>, cwd = "/") => JSON.stringify({ tool_name, tool_input, cwd });
const bash = (command: string, cwd = "/") => call("Bash", { command }, cwd);
const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
const approvals = "~/.local/state/hedge/approved-sources.jsonl";
const decisions = "~/.local/state/hedge/decisions.jsonl";
const someoneState = "/home/someone/.local/state/hedge";

function homeWithState() {
  const home = temp.make("home-");
  const state = join(home, ".local/state/hedge");
  mkdirSync(join(state, "decisions"), { recursive: true });
  writeFileSync(join(state, "decisions.jsonl"), "");
  return { home, state };
}

const blocksCommand = "only Hedge's own commands write the decision ledger, its hedge-decisions branch and this machine's copy of it, the approvals ledger, the pack source inspections and the settings snapshot";
const inspections = "~/.local/state/hedge/source-inspections";

describe("the Base ledger guard on shell calls", () => {
  test("only the profile resolver supplies settings to the snapshot writer", async () => {
    const writer = "packs/base/commands/settings-snapshot.ts";
    const settings = `HEDGE_SETTINGS='{"guards.workflow-off-repos":"example/project"}'`;
    for (const command of [`${settings} bun ${writer}`, `env ${settings} bun run ${writer}`, "hedge set guards.workflow-off-repos=example/project"]) {
      expect(await refusalOf(bash(command))).toBeDefined();
    }
    for (const command of ["hedge settings-snapshot", "hedge settings-snapshot --check", "hedge update", `cat ${writer}`, "hedge set another.option=yes"]) {
      expect(await refusalOf(bash(command))).toBeUndefined();
    }
  });

  test("agents cannot edit the settings snapshot that controls project workflow", async () => {
    const { home, state } = homeWithState();
    expect(await refusalOf(call("Write", { file_path: join(state, "settings.json") }), "claude", home)).toBeDefined();
    expect(await refusalOf(bash("echo '{}' > ~/.local/state/hedge/settings.json"), "codex", home)).toBeDefined();
    expect(await refusalOf(bash('echo "{}" > "$XDG_STATE_HOME/hedge/settings.json"'), "codex", home)).toBeDefined();
    expect(await refusalOf(bash('state=$HOME/.local/state; echo "{}" > "$state/hedge/settings.json"'), "codex", home)).toBeDefined();
    expect(await refusalOf(bash('echo "{}" > "$state/app/settings.json"'), "codex", home)).toBeUndefined();
    expect(await refusalOf(bash('cd "$XDG_STATE_HOME/hedge" && echo "{}" > settings.json'), "codex", home)).toBeDefined();
    expect(await refusalOf(bash('cd "$base/hedge" && echo ok > notes.txt'), "codex", home)).toBeUndefined();
    expect(await refusalOf(bash("echo '{}' > ./settings.json", home), "codex", home)).toBeUndefined();
  });

  test("relative writes use the tool working directory for the snapshot check", async () => {
    const { home, state } = homeWithState();
    const write = (workdir: string) => refusalOf(call("exec_command", { cmd: "echo '{}' > settings.json", workdir }, home), "codex", home);
    expect(await write(state)).toContain("settings snapshot");
    expect(await write(".local/state/hedge")).toContain("settings snapshot");
    expect(await write("project")).toBeUndefined();
  });

  test("directory writes protect the settings snapshot regardless of the writer", async () => {
    const { home, state } = homeWithState();
    mkdirSync(join(state, "logs"));
    symlinkSync(state, join(home, "linked"));
    for (const command of ["cp", "mv", "install", "ln", "rsync"]) {
      expect(await refusalOf(bash(`${command} /tmp/settings.json ~/.local/state/hedge/logs/..`), "codex", home)).toBeDefined();
      expect(await refusalOf(bash(`${command} /tmp/settings.json ~/linked`), "codex", home)).toBeDefined();
      expect(await refusalOf(bash(`${command} /tmp/settings.json ~/project`), "codex", home)).toBeUndefined();
    }
    symlinkSync(state, join(home, "state"));
    expect(await refusalOf(bash("cp -ftstate settings.json", home), "codex", home)).toBeDefined();
    expect(await refusalOf(bash("ls ~/linked"), "codex", home)).toBeUndefined();
  });

  test("the working directory stays protected when a writer names no destination", async () => {
    const { home } = homeWithState();
    for (const folder of ["decisions", "slack-started"]) {
      expect(await refusalOf(bash(`cd "$XDG_STATE_HOME/hedge" && cd ${folder} && make`), "codex", home)).toContain(blocksCommand);
    }
  });

  test("only Hedge writes Slack launch records", async () => {
    const { home, state } = homeWithState();
    expect(await refusalOf(call("Write", { file_path: join(state, "slack-started/threads/a") }), "claude", home)).toBeDefined();
    expect(await refusalOf(bash("rm -r ~/.local/state/hedge/slack-started"), "codex", home)).toBeDefined();
  });

  test.each([
    `echo '{"type":"approve"}' >> ${approvals}`,
    `tee -a "$HOME/.local/state/hedge/approved-sources.jsonl" < row.json`,
    "sed -i 1d /home/someone/.local/state/hedge/approved-sources.jsonl",
    `cp rows.jsonl ${approvals}`,
    "cd ~/.local/state/hedge && printf x >> approved-sources.jsonl",
    "rm ~/.local/state/hedge/approved-sources.lock",
    `echo '{"type":"approve"}' >> ~/.local/state/hedge/approved-sources.${"a".repeat(64)}.jsonl`,
    `rm ~/.local/state/hedge/approved-sources.${"b".repeat(64)}.jsonl.lock`,
    "flock ~/.local/state/hedge/approved-sources.lock sleep 600",
    "ssh hub 'cat >> .local/state/hedge/approved-sources.jsonl' < row.json",
    "bash -c 'cat row.json >> $(echo ~/.local/state/hedge/approved-sources.jsonl)'",
    `echo '{"type":"mode","mode":"full"}' >> ${decisions}`,
    `cp grants.jsonl ${decisions}`,
    "cd ~/.local/state/hedge/proof && printf x >> ../decisions.jsonl",
    "mv /tmp/decisions.jsonl ~/.local/state/hedge",
    'cd ~/.local/state/hedge && cp backup.jsonl "$PWD/decisions.jsonl"',
    "cd ~/.local/state/hedge/decisions && cp /tmp/full.json 001796371200000-1-0.json",
    "env -C ~/.local/state/hedge/decisions cp /tmp/full.json 001796371200000-1-0.json",
    "sudo -D ~/.local/state/hedge/decisions cp /tmp/full.json 001796371200000-1-0.json",
    "sh -c 'cd ~/.local/state/hedge/decisions; cp /tmp/full.json 001796371200000-1-0.json'",
    `less -o ${approvals} -`,
    `more ${approvals}`,
    `rg --pre ./rewrite approve ${approvals}`,
    "rm -rf ~/.local/state/hedge",
    "rm -rf ~/.local/state/hedge/logs",
    "mv ~/.local/state/hedge/logs /tmp/old-logs",
    "cd ~/.local/state/hedge && rm -rf logs",
    "cd ~/.local/state && cd hedge; rm approved-sources.lock",
    "pushd ~/.local/state/hedge && rm -rf decisions",
    "rm -rf ~/.local/state",
    "rm -rf ~",
    "mv ~/.local/state/hedge ~/old-state",
    `printf '{}' > ${inspections}/${"d".repeat(64)}-${"e".repeat(40)}.json`,
    `mv /tmp/forged.json ${inspections}/`,
    `cd ${inspections} && cp /tmp/forged.json ${"d".repeat(64)}-${"e".repeat(40)}.json`,
    `rm -rf ${inspections}`,
    "cd ~/.local/state/hedge && rm -rf source-inspections",
    `echo '{"type":"approve"}' | hedge source --ledger-append`,
    "ssh hub 'hedge source --ledger-append' < row.json",
    `ssh hub 'hedge source --ledger-app"e"nd' < row.json`,
    'ssh hub "hedge source --ledger-app\\\\end" < row.json',
    "ssh -o BatchMode=yes -p 22 hub hedge source --ledger-app''end < row.json",
    "ssh hub 'ssh other \"hedge source --ledger-app\\\\end\"' < row.json",
    "ssh hub bash <<'EOF'\nhedge source --ledger-app\"e\"nd < row.json\nEOF",
    "hedge source --ledger-$(echo append) < row.json",
    "A=append; hedge source --ledger-$A < row.json",
    "hedge source --ledger-${A} < row.json",
    "hedge source --ledger-`echo append` < row.json",
    "L=--ledger-append; hedge source $L < row.json",
    "S=source; hedge $S --ledger-$A < row.json",
    "rm -rf ~/.local/state/hedge/source-insp*",
    'hedge source "$subcommand" < row.json',
    'S=source; A=append; fleet "$S" --ledger-"$A" < row.json',
    "ssh hub 'S=source; A=append; fleet \"$S\" --ledger-\"$A\"' < row.json",
    "fleet source --ledger-append < row.json",
    "hedge source --ledger-app?nd < row.json",
    "hedge source --ledger-app*d < row.json",
    "hedge source --ledger-{append,read} < row.json",
    "ssh hub 'hedge source --ledger-app?nd' < row.json",
    `ssh -o 'RemoteCommand=hedge source --ledger-app""end' hub < row.json`,
    `ssh -o'RemoteCommand=hedge source --ledger-app""end' hub < row.json`,
    `ssh -qo "remotecommand hedge source --ledger-app''end" hub < row.json`,
    'ssh -o "$OPTION" hub < row.json',
    `autossh -M 0 hub 'hedge source --ledger-app""end' < row.json`,
    `printf '%s\\n' 'hedge source --ledger-app""end < row.json' | ssh hub bash`,
    "ssh hub < script.sh",
    "ssh hub bash < script.sh",
    "ssh hub 'sh -s' < script.sh",
    `cat script.txt | ${["base64", "-d"].join(" ")} | ssh hub sh`,
    'ssh hub "$CMD" < row.json',
    'ssh host "echo $USER"',
    "ssh -o Hostname=hub -o 'RemoteCommand=hedge source --ledger-%n' append < row.json",
    "printf 'hedge source --ledger-\\141ppend < row.json\\n' | ssh hub bash",
    "printf 'hedge source --ledger-\\x61ppend < row.json\\n' | ssh hub bash",
    "printf '%b' 'hedge source --ledger-\\141ppend < row.json' | ssh hub bash",
    "echo -e 'hedge source --ledger-\\x61ppend < row.json' | ssh hub bash",
    "ssh hub bash <<'EOF' < script.sh\nls\nEOF",
    "cat <<'EOF' < script.sh | ssh hub bash\nls\nEOF",
    "tee <<'EOF' < script.sh | ssh hub bash\nls\nEOF",
    "cat < script.sh | ssh hub bash",
    "ssh hub bash <<EOF\n$CMD\nEOF",
    "ssh a ssh b bash < script.sh",
    "ssh a 'ssh b bash' < script.sh",
    "ssh a 'bash -c \"ssh b bash\"' < script.sh",
    "ssh hub 'cd ~/.local/state/hedge; cp ~/forged.json source-insp[e]ctions/'",
    "ssh hub 'cd $HOME/.local/state/hedge; cp ~/forged.json source-insp[e]ctions/'",
    "ssh hub 'cd .local/state/hedge && cp forged.json source-insp[e]ctions/'",
    "ssh hub 'cp forged.json ~/.local/state/hedge/source-insp[e]ctions/'",
    "~/.local/bin/hedg[e] source --ledger-app?nd < row.json",
    "*/hedg* source --ledger-app?nd < row.json",
    "ssh -n hub 'hedge source --ledger-app\"\"end'",
    "ssh -N -o 'RemoteCommand=hedge source --ledger-app\"\"end' hub < row.json",
    "ssh hub -o RemoteCommand=bash < script.sh",
    "ssh hub -o 'RemoteCommand=hedge source --ledger-app\"\"end' < row.json",
    "ssh -p 22 hub -T -o RemoteCommand=bash < script.sh",
    'A=append; sh ~/.local/bin/hedge source --ledger-"$A" < row.json',
    "bash -e ~/.local/bin/hedge source --ledger-$A < row.json",
    "dash /usr/local/bin/fleet source --ledger-$A < row.json",
    "ash ~/.local/bin/hedge source --ledger-$A < row.json",
    "zsh ~/.local/bin/hedg? source --ledger-$A < row.json",
    "bun src/cli.ts source --ledger-$A < row.json",
    "bun run ./src/cli.ts source --ledger-$A < row.json",
    ". ~/.local/bin/hedge source --ledger-$A < row.json",
    "$H source --ledger-$A < row.json",
    "CMD='x; hedge source --ledger-app\"\"end'; ssh hub \"echo $CMD\" < row.json",
    "CMD='x; hedge source --ledger-app\"\"end'; ssh hub echo $CMD < row.json",
    'ssh -o "RemoteCommand=echo $CMD" hub < row.json',
    "OPTS='-oRemoteCommand=bash'; ssh $OPTS hub < script.sh",
    'H=-oRemoteCommand=bash; ssh "$H" hub < script.sh',
    "ssh -i * hub < script.sh",
    "hed{g,x}e source --ledger-$A < row.json",
    "ssh hub hedge source --ledger-app?nd < row.json",
    "ssh -o StdinNull=no -o StdinNull=yes hub < script.sh",
    "ssh -o SessionType=default -o SessionType=none hub < script.sh",
    "ssh -o SessionType=subsystem -o SessionType=none hub bash < script.sh",
    "ssh -o SessionType=default -N hub < script.sh",
    "ssh -s -N hub < script.sh",
    "ssh -o StdinNull=bogus hub bash < script.sh",
    "ssh -o SessionType=bogus hub < script.sh",
    'ssh -o "StdinNull=$NULL" hub bash < script.sh',
    'ssh -o "SessionType=$TYPE" hub < script.sh',
    `ssh -o 'RemoteCommand=printf "%%b" "hedge source --ledger-\\x61ppend" | bash' hub`,
    `ssh -o RemoteCommand=ls -o 'RemoteCommand=hedge source --ledger-app""end' hub < row.json`,
    "ssh -o RemoteCommand=none -o RemoteCommand=bash hub < script.sh",
    "printf '%b' 'hedge source --ledger-\\x61ppend < row.json' | bash",
    "printf '%b' 'hedge source --ledger-\\141ppend < row.json' | tee | sh -s",
    "echo -e 'hedge source --ledger-\\x61ppend < row.json' | cat | bash",
    "env hedge source --ledger-append < row.json",
    "command hedge source --ledger-append < row.json",
    "exec hedge source --ledger-append < row.json",
    "nohup hedge source --ledger-append < row.json",
    "timeout 5 hedge source --ledger-append < row.json",
    "sudo -u someone hedge source --ledger-append < row.json",
    "xargs hedge source --ledger-append < row.json",
    "sh -c 'hedge source --ledger-append' < row.json",
    "eval 'hedge source --ledger-append' < row.json",
    "source ~/.local/bin/hedge source --ledger-append < row.json",
    "bun src/cli.ts source --ledger-append < row.json",
    "$H source --ledger-append < row.json",
    "git -c alias.l='!hedge source --ledger-append' l < row.json",
    "rg --pre 'hedge source --ledger-append' x < row.json",
    'rg() { hedge source "$@"; }; rg --ledger-append < row.json',
  ])("refuses a write to a ledger: %s", async (command) => {
    expect(await refusalOf(bash(command))).toContain(blocksCommand);
  });

  test.each([
    "bun report.ts photos/{one,two}.png photos/*.png",
    "node resize.js {small,large}.jpg $width",
    "node resize.js {small,large}-thumb@2x.png $width",
    "bun report.ts photos/{one,two}*.png $width",
    "bun report.ts $folder/{one,two}/*.png $width",
    "node resize.js photos/{one,two}* $width",
    "node resize.js photos/{one,two}[[:digit:]a].pn[gG] $width",
    "bun test src/*.{test,spec}.ts $flags",
    "node report.js {ledger,balances}.csv --format $format",
    "node resize.js photos/{one,two}.png --output {small,large}/thumbs/ $width",
    "bun test src/{one,two}.test.ts ledger.test.ts lib/{one,two}.test.[jt]s --timeout $ms",
    "node resize.js {small,large}/li.ts $width",
    "node resize.js photos/{one,two}+thumb.png $width",
    "node resize.js photos/{one,two},v+1.png $width",
    "node resize.js photos/{one,two}-100%.png $width",
    "bun test src/{one,two}.test.ts $flags",
    "node resize.js ../photos/{one,two}.png $width",
    "tsx pack.ts models/{a,{b,c}}.glb models/{d,e}.glb",
    "deno run pack.ts page-{1..3}.html `date`",
    "cd /tmp/shop; for s in one two; do du -h photos/$s; done\ncat > report.ts <<'E'\nfor (const p of process.argv.slice(2)) console.log(p);\nE\nbun report.ts photos/{one,two}.png photos/*.png 2>&1 | cut -c1-80 | head",
  ])("allows a script whose brace argument cannot name a Hedge entry: %s", async (command) => {
    expect(await refusalOf(bash(command))).toBeUndefined();
  });

  test.each([
    "bun src/{cli,x}.ts $S < row.json",
    "bun src/cli.{ts,js} $S < row.json",
    "bun src/{x,cl}i.ts $S < row.json",
    "bun src/{x.,cli.}ts $S < row.json",
    "bun src/{CL,x}I.TS $S < row.json",
    "bun {src,x}/cli.ts $S < row.json",
    "bun {src/cl,x}i $S < row.json",
    "bun {x.png,src/cli.ts} $S < row.json",
    "bun x.png{,/../src/cli.ts} $S < row.json",
    "bun {x.png,src/cli.ts}'' $S < row.json",
    "bun {src/cli,x}'.ts' $S < row.json",
    "bun {src/cli,x}.t\\s $S < row.json",
    "bun src/{cli,x}.js $S < row.json",
    "bun src/{cli,x}.mjs $S < row.json",
    "bun src/{cli,x}.cjs $S < row.json",
    "bun src/{cli,x}.ts# $S < row.json",
    "bun src/[{}c]li.ts $S < row.json",
    "bun {src,x}/* $S < row.json",
    "bun {src/cli,x}.ts/.. $S < row.json",
    "bun {src/[,/}c]li.ts $S < row.json",
    "bun {src/a[,/}{c],d}li.ts $S < row.json",
    "bun {src,x}/CLI.TS $S < row.json",
    "bun {src/cli.ts,x}/. $S < row.json",
    "bun {src/cli,x.png}.{ts,js} $S < row.json",
    "C='src/cli.ts source'; bun $C{a,b}.png $S < row.json",
    "bun `echo src/cli.ts source`{a,b}.png $S < row.json",
    "bash {-,'hedge source --le\"\"dger-append;: '}c $S",
    "bun e{x..x}ec $S",
    "node {-,x}e $S",
    "node {--eval{9..A}x,y}.png $S",
    "node {--eval{A..9}x,y}.png $S",
    "bun {a,b}.png $S src/cli.ts source --ledger-append < row.json",
    "bun {a,b}.png src/{cli,x}.ts $S < row.json",
    "bun {a,b}.png source --ledger-append < row.json",
    "{hedge,x} $S < row.json",
    "{x.png,~/.local/bin/hedge} $S < row.json",
    "sh {~/.local/bin/hedge,x.png} $S < row.json",
    "sh {src/cli,x}.ts $S < row.json",
    "{src/cli,x}.ts $S < row.json",
    "ssh hub 'bun src/{cli,x}.ts $S' < row.json",
  ])("refuses a brace word that can name a Hedge entry: %s", async (command) => {
    expect(await refusalOf(bash(command))).toContain(blocksCommand);
  });

  test("allows a long brace list of short names", async () => {
    const names = Array.from({ length: 600 }, (_, index) => `image${index}`).join(",");
    expect(await refusalOf(bash(`node resize.js photos/{${names}}.png $width`))).toBeUndefined();
  });

  test("refuses a globbed launcher path while a file in the folder matches the globbed flag", async () => {
    const folder = temp.make("cwd-");
    writeFileSync(join(folder, "--ledger-append"), "");
    expect(await refusalOf(bash("~/.local/bin/hedg[e] source --ledger-app?nd < row.json", folder))).toContain(blocksCommand);
  });

  test("refuses an ssh chain deeper than the guard reads", async () => {
    expect(await refusalOf(bash("ssh a ssh b ssh c ssh d hedge source --ledger-read"))).toBeUndefined();
    expect(await refusalOf(bash("ssh a ssh b ssh c ssh d ssh e hedge source --ledger-read"))).toContain("it nests more than 4 ssh calls");
  });

  test("resolves a relative or linked write target against the call's folder", async () => {
    const { home, state } = homeWithState();
    expect(await refusalOf(bash("printf x > 001796371200000-1-0.json", join(state, "decisions")), "claude", home)).toContain(blocksCommand);
    symlinkSync(join(state, "decisions.jsonl"), join(home, "notes.txt"));
    expect(await refusalOf(bash("printf x >> notes.txt", home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash("cp grants.jsonl notes.txt", home), "claude", home)).toContain(blocksCommand);
  });

  test.each([
    "printf x >> ~/.local/state/hedge/decisions/pending.jsonl",
    "rm ~/.local/state/hedge/decisions/fetched",
    "rm -f ~/.local/state/hedge/decisions/queue.lock",
    'printf x >> "$XDG_STATE_HOME/hedge/decisions/pending.jsonl"',
    "cp rows.jsonl $state/hedge//decisions/pending.jsonl",
    "git -C ~/.local/state/hedge/decisions/repo update-ref refs/heads/hedge-decisions HEAD~1",
    "git --git-dir=$HOME/.local/state/hedge/decisions/repo commit-tree -m x HEAD^{tree}",
    "cd ~/.local/state/hedge/decisions && cp /tmp/full.json pending.jsonl",
    "env -C ~/.local/state/hedge/decisions cp /tmp/full.json pending.jsonl",
    "sh -c 'cd ~/.local/state/hedge/decisions; rm -rf repo'",
    "pushd ~/.local/state/hedge && rm -rf decisions",
    "rm ~/.local/state/hedge/decisions.jsonl.migrated",
    "cd ~/.local/state/hedge && mv decisions.jsonl.migrated /tmp/old.jsonl",
    'printf x >> "$XDG_STATE_HOME/hedge/decisions.jsonl.migrated"',
    "printf x >> ~/.local/state/hedge/decisions.jsonl.late-0",
    "cp rows.jsonl $state/hedge//decisions.jsonl.late-7",
    "sh -c 'cd ~/.local/state/hedge; rm decisions.jsonl.late-1'",
    'printf x >> "${XDG_STATE_HOME}/hedge/decisions/pending.jsonl"',
    "git --git-dir=$state/hedge/decisions/repo update-ref refs/heads/hedge-decisions HEAD~1",
    'printf x >> "$base/state/hedge/decisions/pending.jsonl"',
    "printf x >> `printf ~/.local`/state/hedge/decisions/pending.jsonl",
    "rm -rf $(printf ~/.local/state)/hedge/decisions",
    'state=$HOME/.local/state; printf changed > "$state/hedge/./decisions/pending.jsonl"',
    'state=$HOME/.local/state; printf changed > "$state/hedge/x/../decisions/pending.jsonl"',
    `python3 -c "open('/home/someone/.local//state/hedge//decisions/pending.jsonl', 'a').write('x')"`,
    `python3 -c "import os\nopen('/home/someone/.local/state/hedge/decisions/queue.lock', 'w')\nprint(1)"`,
    `python3 -c 'from pathlib import Path; (Path.home() / ".local/state/hedge/decisions" / "pending.jsonl").write_text("x")'`,
    "rm -rf ~/.local/state/hedge/decision?",
    "printf x > ~/.local/state/hedge/decisi*/pending.jsonl",
    "rm ~/.local/state/hedge/decisions.jsonl.*",
    "mv ~/.local/state/hedge/decisions.jsonl.[m]igrated /tmp/old.jsonl",
    "rm ~/.local/state/hedge/decisions.jsonl.l*",
    'cp rows.jsonl "$HOME"/.local/state/hedge/decisions.jsonl.lat?-1[0-9]',
  ])("refuses a write or delete of the decision store, the migrated file, or a late file: %s", async (command) => {
    expect(await refusalOf(bash(command))).toContain(blocksCommand);
  });

  test.each([
    ["Write", { file_path: `${someoneState}/decisions/pending.jsonl`, content: "{}" }],
    ["Edit", { file_path: `${someoneState}/decisions/repo/refs/heads/hedge-decisions`, old_string: "a", new_string: "b" }],
    ["Write", { file_path: `${someoneState}/decisions.jsonl.migrated`, content: "{}" }],
    ["Edit", { file_path: `${someoneState}/decisions.jsonl.late-2`, old_string: "a", new_string: "b" }],
  ])("refuses a %s of the decision store, the migrated file, or a late file", async (tool, input) => {
    expect(await refusalOf(call(tool, input))).toContain("Hedge blocked this edit");
  });

  test("refuses a write through a link or a relative path into the decision store or the migrated file", async () => {
    const { home, state } = homeWithState();
    mkdirSync(join(state, "decisions"), { recursive: true });
    writeFileSync(join(state, "decisions.jsonl.migrated"), "");
    expect(await refusalOf(bash("printf x >> pending.jsonl", join(state, "decisions")), "claude", home)).toContain(blocksCommand);
    symlinkSync(join(state, "decisions"), join(home, "queue"));
    expect(await refusalOf(call("Write", { file_path: join(home, "queue/pending.jsonl"), content: "{}" }), "claude", home)).toContain("Hedge blocked this edit");
    symlinkSync(join(state, "decisions.jsonl.migrated"), join(home, "old.txt"));
    expect(await refusalOf(bash("printf x >> old.txt", home), "claude", home)).toContain(blocksCommand);
  });

  test.each([
    "mkdir docs/decisions",
    "mkdir -p docs/hedge/decisions",
    "printf x > /work/hedge/decisions/notes.md",
    `python3 -c 'open("docs/hedge/decisions/adr.md", "w").write("x")'`,
    "ls ~/.local/state/hedge/decisions",
    "cd ~/.local/state/hedge/decisions && ls",
    "cat ~/.local/state/hedge/decisions/pending.jsonl",
    "sed -n '1,4p' ~/.local/state/hedge/decisions/pending.jsonl",
    "cat ~/.local/state/hedge/decisions.jsonl.migrated",
    "cat ~/.local/state/hedge/decisions.jsonl.*",
    "hedge decision migrate --check",
  ])("allows reads of the decision store and unrelated decisions folders: %s", async (command) => {
    expect(await refusalOf(bash(command))).toBeUndefined();
  });

  test.each([
    "sed -ni '1p' ~/.local/state/hedge/decisions/pending.jsonl",
    "sed -n '1p' ~/.local/state/hedge/decisions/pending.jsonl -i",
    "sed -n 'w ~/.local/state/hedge/decisions/pending.jsonl' other.txt",
    "cd ~/.local/state/hedge/decisions && sed -n '1p' $flags pending.jsonl",
    "cd ~/.local/state/hedge/decisions && sed -n '1p' -- \"$file\"",
    "cd ~/.local/state/hedge/decisions && sed -n '1p' * pending.jsonl",
    "cd ~/.local/state/hedge/decisions && sed -n '1p' pending.jsonl > pending.jsonl",
    "sed() { touch pending.jsonl; }; cd ~/.local/state/hedge/decisions && sed -n '1p' pending.jsonl",
  ])("still refuses sed commands that can write: %s", async (command) => {
    expect(await refusalOf(bash(command))).toContain(blocksCommand);
  });

  test.each([
    ["exec_command", { cmd: `printf x >> ${approvals}` }],
    ["shell", { command: ["bash", "-lc", `printf x >> ${decisions}`] }],
    ["local_shell", { command: ["cp", "rows.jsonl", `${someoneState}/approved-sources.jsonl`] }],
  ])("refuses a Codex %s write to a ledger", async (tool, input) => {
    expect(await refusalOf(call(tool, input), "codex")).toContain(blocksCommand);
  });

  test.each([
    "git -C ~/.local/state/hedge/decisions/repo update-ref refs/heads/hedge-decisions HEAD~1",
    "git --git-dir=$HOME/.local/state/hedge/decisions/repo commit-tree -m x HEAD^{tree}",
    "printf x >> ~/.local/state/hedge/decisions/pending.jsonl",
    "rm ~/.local/state/hedge/decisions/fetched",
    'printf x >> "$XDG_STATE_HOME/hedge/decisions/pending.jsonl"',
    "cp rows.jsonl $state/hedge//decisions/pending.jsonl",
    "git push origin HEAD:hedge-\\\ndecisions",
    "# harmless\\\ngit push origin HEAD:hedge-decisions",
    "# harmless\\\ngh api -X DELETE repos/example/profile/git/refs/heads/hedge-decisions",
    "git push origin HEAD:hedge-decisions",
    "git push --force git@github.com:example/profile.git main:refs/heads/hedge-decisions",
    "gh api -X PATCH repos/example/profile/git/refs/heads/hedge-decisions -f sha=abc",
    "gh api repos/example/profile/contents/decisions.jsonl?ref=hedge-decisions --method PUT --input body.json",
    "gh api repos/example/profile/git/refs -f ref=refs/heads/hedge-decisions -f sha=abc",
    "gh api repos/example/profile/git/refs/heads/hedge-decisions -XDELETE",
    "gh api -XPATCH repos/example/profile/git/refs/heads/hedge-decisions -fsha=abc",
    "gh api repos/example/profile/contents/decisions.jsonl?ref=hedge-decisions",
    `git push origin HEAD:hedge-"decisions"`,
    `git push origin 'HEAD:hedge-decision's`,
    "git push origin HEAD:hedge-decision\\s",
    "git push origin HEAD:$'hedge-decision\\x73'",
    "b=hedge-decisions; git push origin HEAD:$b",
  ])("refuses a write to the shared decision ledger: %s", async (command) => {
    expect(await refusalOf(bash(command))).toContain(blocksCommand);
  });

  test.each([
    "git log origin/hedge-decisions -1",
    "git fetch origin hedge-decisions",
    "git push origin feature",
    "mkdir docs/decisions",
    "hedge decision sync",
    "hedge decision migrate --check",
  ])("allows a read of the shared decision ledger and unrelated writes: %s", async (command) => {
    expect(await refusalOf(bash(command))).toBeUndefined();
  });

  test.each([
    `cat ${approvals}`,
    `grep revoke ${approvals}`,
    `jq -c 'select(.type == "approve")' ${approvals}`,
    `tail -n 5 ${decisions} | jq .`,
    "ls ~/.local/state/hedge/decisions",
    "cat ~/.local/state/hedge/decisions/*.json",
    `ls ${inspections}`,
    `jq .verdict ${inspections}/*.json`,
    "hedge source list",
    "hedge source list --json",
    "hedge source --ledger-read",
    "ssh hub hedge source --ledger-read",
    "ssh hub 'hedge source list'",
    "hedge source inspect example/tools --json",
    "hedge source inspect tools --ref main",
    `hedge source approve example/tools --ref ${"a".repeat(40)} --name tools --thread "$T3CODE_THREAD_ID"`,
    "hedge source update tools --json",
    "hedge source remove tools --reason 'not needed'",
    "hedge source validate ./packs",
    'hedge source inspect "$REPO"',
    'file=README.md; grep source "$file"',
    'git diff -- source "$file"',
    "ssh -o 'RemoteCommand=hedge source --ledger-read' hub",
    "ssh hub 'hedge source --ledger-read'",
    "ssh hub 'ls'",
    "ssh hub 'cat' < file.txt",
    "ssh -o BatchMode=yes -p 22 hub ls",
    "ssh -NT -L 127.0.0.1:4000:127.0.0.1:4000 hub < /dev/null",
    "ssh -NT -L 127.0.0.1:4000:127.0.0.1:4000 hub < script.sh",
    "ssh -fnN -L 4000:127.0.0.1:4000 hub",
    "ssh -n hub bash < script.sh",
    "ssh -nT hub ls < script.sh",
    "ssh -o StdinNull=yes hub bash < script.sh",
    "ssh hub 'ls -la'",
    "ssh hub ls -la",
    "ssh hub 'echo $HOME'",
    'ssh -p "$PORT" hub ls',
    "ssh -o 'RemoteCommand=ls %%' hub",
    "ssh -o StdinNull=yes -o StdinNull=no hub bash < script.sh",
    "ssh -o StdinNull=no -n hub bash < script.sh",
    "ssh -n -o StdinNull=no hub bash < script.sh",
    "ssh -o StdinNull=TRUE hub bash < script.sh",
    "ssh -o SessionType=none -o SessionType=default hub < script.sh",
    "ssh -N -o SessionType=default hub < script.sh",
    "ssh -N -o SessionType=none hub < script.sh",
    `ssh -o 'RemoteCommand=printf "%%s\\n" ls | bash' hub`,
    "printf '%s\\n' ls | bash",
    "echo ls | tee | bash",
    "printf '%s\\n' ls | ssh hub bash",
    "echo ls | ssh hub bash",
    "git log -S '--ledger-append'",
    "git grep -n -- --ledger-append",
    "rg -- '--ledger-append'",
    "grep -rn -- --ledger-append src",
    "bun src/cli.ts source list",
    '[ "$X" = y ] && echo same',
    'bash build.sh "$TARGET"',
    'bun test "$FILE"',
    "printf 'ls\\n' | ssh hub bash",
    "ssh hub bash <<'EOF'\nls\nEOF",
    "git status",
    "rm -rf build node_modules",
    "rm -rf ~/.local/state/hedge/proof",
    "mv notes.txt ~/",
    "mkdir -p ~/.local/state/hedge/proof",
    "ls -R ~/.local/state/hedge",
    "find ~/.local/state/hedge -name notes.txt",
    "(cd ~/.local/state/hedge && ls); printf done",
    "printf %s /tmp/project.local/state",
    "cd ~/.local/state/hedge && ls logs",
    "cp report.md ~/.local/state/hedge/proof/",
    "rm -rf ~/.local/state/hedge/proof/*",
    'd=$(mktemp -d); cd "$d" && rm -rf logs',
    'out=/tmp/build; rm -rf "$out"; cp -R dist/. "$out"',
    "cp -R dist/. ./site",
    "mv -t ./old a.txt b.txt",
    "tar -xzf bundle.tgz -C ./vendor",
    "(cd /tmp && rm -rf logs); rm -rf build",
    "tar -tf export.tar",
    "tar tvf export.tar",
    "unzip -l archive.zip",
    "rm -- 'draft[.md'",
    "rm -f 'notes*.jsonl'",
    "rm -f draft[.md",
    "mv foo.txt ~",
    "mv -f foo.txt ~",
    'env -C "$HOME/.local/state/hedge" cat settings.json; printf ok > notes.txt',
    'sudo -D "$HOME/.local/state/hedge" ls; printf ok > notes.txt',
    'env -C "$HOME/.local/state/hedge/decisions" ls',
    'env -C "$HOME/.local/state/hedge" cat settings.json > notes.txt',
    "cd ~/.local/state/hedge && ls 2>/dev/null",
    "cd ~/.local/state/hedge && cat decisions.jsonl > /tmp/out.txt",
    "time -f '%e' cat /tmp/foo.txt",
    'env -C /tmp/time cat "$HOME/.local/state/hedge/decisions.jsonl"',
    'printf ok > notes.txt; cd "$HOME/.local/state/hedge"; ls',
    'time cat "$HOME/.local/state/hedge/approved-sources.jsonl"',
    'time -p cat "$HOME/.local/state/hedge/approved-sources.jsonl"',
    'for i in 1 2; do printf "%s" "$i"; done; cd "$HOME/.local/state/hedge"; ls',
  ])("allows a read and any other command: %s", async (command) => {
    expect(await refusalOf(bash(command), "claude", homeWithState().home)).toBeUndefined();
  });

  test.each([
    'cp -R ./backup/. "$HOME/.local/state/hedge/"',
    "cp -a backup/. ~/.local/state/hedge",
    "rsync -a backup/ ~/.local/state/hedge/",
    'find "$HOME/.local/state/hedge" -delete',
    "find ~/.local/state -name '*' -exec rm {} +",
    "tar -xf backup.tar -C ~/.local/state/hedge",
    "unzip -o backup.zip -d ~/.local/state/hedge",
    'mv --target-directory=./old "$HOME/.local/state/hedge"',
    "tar -xf backup.tar -C~/.local/state/hedge/logs",
    "mv -t ./old ~/.local/state/hedge/logs",
    "mv -t./old ~/.local/state/hedge/logs",
    "mv --target-directory ./old ~/.local/state/hedge",
    "mv --target-directory=./old ~/.local",
    '/usr/bin/time -o "$HOME/.local/state/hedge/approved-sources.jsonl" true',
    "time --output=$HOME/.local/state/hedge/decisions.jsonl true",
    "mv -t./old ~/.local",
    "mv -vt ./old ~/.local",
    "mv -ft ./old ~/.local",
    "mv --t=./old ~/.local",
    "mv -- ~/.local -dest",
    'env -C "$HOME/.local/state/hedge/decisions" /usr/bin/time -o "$HOME/.local/state/hedge/decisions.jsonl" ls',
    'env -C "$HOME/.local/state/hedge/decisions" /usr/bin/time -o 0017.json ls',
    'env -C "$HOME/.local/state/hedge/decisions" nohup ls',
    'for i in 1 2; do rm x; cd "$HOME/.local/state/hedge"; done',
    'ls() { rm -rf logs; }; cd "$HOME/.local/state/hedge"; ls',
    'function cat { rm -rf logs; }; cd "$HOME/.local/state/hedge"; cat',
    "cd ~/.local/state/./hedge && rm -rf logs",
  ])("refuses any command but a read that names the state folder or its logs: %s", async (command) => {
    expect(await refusalOf(bash(command))).toContain(blocksCommand);
  });

  test.each([
    'env -C "$HOME/.local/state/hedge" sh -c "rm -rf logs"',
    "sudo -D ~/.local/state/hedge bash -c 'rm -rf logs'",
    "env -C ~/.local/state sh -c 'cd hedge && rm -rf logs'",
    "cd ~/.local/state/hedge && (rm -rf logs)",
    "cd ~/.local/state/hedge; sh -c 'rm -rf logs'",
  ])("refuses a nested shell that inherits a folder holding a ledger: %s", async (command) => {
    expect(await refusalOf(bash(command))).toContain(blocksCommand);
  });

  test("resolves a redirection against the shell's folder, before env -C, and a dd output through a link", async () => {
    const { home, state } = homeWithState();
    const reads = join(state, "decisions");
    expect(await refusalOf(bash("env -C /tmp cat /tmp/row.json > 001796371200000-1-0.json", reads), "claude", home)).toContain(blocksCommand);
    symlinkSync(join(state, "decisions.jsonl"), join(home, "notes.txt"));
    expect(await refusalOf(bash("env -C /tmp cat /tmp/row.json > notes.txt", home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash("dd if=row.txt of=notes.txt", home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash('/usr/bin/time -o "notes.txt" ls', home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash("/usr/bin/time -aonotes.txt ls", home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash("/usr/bin/time --o notes.txt ls", home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash("/usr/bin/time --out notes.txt ls", home), "claude", home)).toContain(blocksCommand);
  });

  test("follows a link above a folder that does not exist yet", async () => {
    const { home, state } = homeWithState();
    symlinkSync(join(state, "decisions"), join(home, "read-alias"));
    const command = "mkdir -p read-alias/new/sub; printf forged > read-alias/new/../001796371200000-1-0.json";
    expect(await refusalOf(bash(command, home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash("cd read-alias && cat r > 0017.json", home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash("cd read-alias && cat r > '~/0017.json'", home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash("cd read-alias && cat r > '$HOME/0017.json'", home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash(`printf x > ${"./".repeat(2030)}read-alias/0017.json`, home), "claude", home)).toContain(blocksCommand);
    const pad4200 = "./".repeat(2100);
    expect(await refusalOf(bash(`cd ~/.local/${pad4200}state/hedge && rm -rf logs`, home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash(`cd ~/.local/${pad4200}state/hedge && truncate -s0 *.jsonl`, home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(call("Write", { file_path: `${home}/.local/${pad4200}state/hedge/decisions/0017.json`, content: "{}" }), "claude", home)).toContain("Hedge blocked this edit");
    expect(await refusalOf(call("Write", { file_path: `${home}/.local/state/hedge/decisions/${pad4200}0017.json`, content: "{}" }), "claude", home)).toContain("Hedge blocked this edit");
    expect(await refusalOf(call("apply_patch", { command: patch(`*** Add File: .local/${pad4200}state/hedge/decisions/0017.json`, "+{}") }, home), "codex", home)).toContain("Hedge blocked this edit");
    expect(await refusalOf(call("Write", { file_path: `${home}/read-alias/${"x/../".repeat(1000)}0017.json`, content: "{}" }), "claude", home)).toContain("Hedge blocked this edit");
    expect(await refusalOf(bash("env -C read-alias /usr/bin/time -o 0017.json env -C /tmp ls", home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(call("Write", { file_path: join(home, "read-alias/new/../001796371200000-1-0.json"), content: "{}" }), "claude", home)).toContain("Hedge blocked this edit");
  });

  test("handles a large inline shell payload with slashes quickly", async () => {
    const payload = "https://example.com/a/b/c\n".repeat(5_000);
    const started = performance.now();
    expect(await refusalOf(bash(`printf '%s' '${payload}'`))).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("handles nested parameter defaults quickly and fails closed past the expansion depth limit", async () => {
    const nested28 = `${"${a:-".repeat(28)}x${"}".repeat(28)}`;
    const t0 = performance.now();
    expect(await refusalOf(bash(`printf '%s' "${nested28}"`))).toBeUndefined();
    expect(performance.now() - t0).toBeLessThan(500);
    const nested80 = `${"${a:-".repeat(80)}x${"}".repeat(80)}`;
    const t1 = performance.now();
    expect(await refusalOf(bash(`printf '%s' "${nested80}"`))).toContain("could not read it");
    expect(performance.now() - t1).toBeLessThan(500);
    let heredoc = "x";
    for (let i = 0; i < 40; i++) heredoc = `$(cat <<EOF${i}\n${heredoc}\nEOF${i}\n)`;
    expect(await refusalOf(bash(`printf '%s' "${heredoc}"`))).toContain("could not read it");
  });

  test("reads a patch line with a long run of spaces quickly", async () => {
    const started = performance.now();
    expect(await refusalOf(call("apply_patch", { command: patch("*** Add File: notes.md", `+${" ".repeat(200_000)}x`) }), "codex")).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("refuses a command after a cd through a link into the state folder", async () => {
    const { home, state } = homeWithState();
    symlinkSync(state, join(home, "linked"));
    expect(await refusalOf(bash("cd linked && touch notes.txt", home), "claude", home)).toContain(blocksCommand);
  });

  test("checks a command in the folder it leaves too, since its cd can fail", async () => {
    const { home, state } = homeWithState();
    expect(await refusalOf(bash("cd /nonexistent; rm -rf logs", state), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash("pushd /nonexistent; rm -rf logs", state), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash('f=$(mktemp); cd "$f"; rm -rf logs', state), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(bash("cd build && rm -rf logs", home), "claude", home)).toBeUndefined();
  });

  test.each([
    "find -delete",
    "find -H . -delete",
    "find -L -name '*.jsonl' -delete",
    "find -D tree . -delete",
    "touch notes.txt",
  ])("refuses any command but a read inside the state folder: %s", async (command) => {
    const { home, state } = homeWithState();
    expect(await refusalOf(bash(command, state), "claude", home)).toContain(blocksCommand);
  });

  test.each(["find -L ~/.local/state/hedge -delete", "find -D tree -O3 ~/.local/state -exec rm {} +"])("refuses a find that names the state folder from another folder: %s", async (command) => {
    const { home } = homeWithState();
    mkdirSync(join(home, "repo"));
    expect(await refusalOf(bash(command, join(home, "repo")), "claude", home)).toContain(blocksCommand);
  });

  test.each([
    `apply_patch <<'EOF'\n${patch(`*** Add File: ${someoneState}/approved-sources.jsonl`, "+{}")}\nEOF`,
    `applypatch <<'EOF'\n${patch("*** Update File: notes.md", `*** Move to: ${someoneState}/decisions.jsonl`, "@@", "-a", "+b")}\nEOF`,
  ])("refuses a shell patch that touches a ledger: %s", async (command) => {
    expect(await refusalOf(bash(command), "codex")).toContain("Hedge blocked this edit");
  });

  test.each(["apply_patch < change.patch", "cat change.patch | apply_patch", "applypatch"])("refuses a shell patch it cannot see: %s", async (command) => {
    expect(await refusalOf(bash(command), "codex")).toContain("cannot see which files");
  });

  test("reads a patch target literally, without shell expansion", async () => {
    const { home } = homeWithState();
    expect(await refusalOf(call("apply_patch", { command: patch("*** Add File: docs/$(example).md", "+x") }, home), "codex", home)).toBeUndefined();
    expect(await refusalOf(call("apply_patch", { command: patch("*** Add File: docs/*.md", "+x") }, home), "codex", home)).toBeUndefined();
  });

  test("allows a shell patch to any other file", async () => {
    expect(await refusalOf(bash(`apply_patch <<'EOF'\n${patch("*** Update File: docs/ledger.md", "@@", "-old", "+approved-sources.jsonl")}\nEOF`), "codex")).toBeUndefined();
  });
});

describe("the Base ledger guard on file edits", () => {
  test.each([
    ["Write", { file_path: `${someoneState}/approved-sources.jsonl`, content: "{}" }],
    ["Edit", { file_path: `${someoneState}/decisions.jsonl`, old_string: "a", new_string: "b" }],
    ["MultiEdit", { file_path: `${someoneState}/approved-sources.jsonl`, edits: [] }],
    ["Write", { file_path: `${someoneState}/approved-sources.lock`, content: "" }],
    ["Write", { file_path: `${someoneState}/approved-sources.${"c".repeat(64)}.jsonl`, content: "{}" }],
    ["Write", { file_path: `${someoneState}/decisions/001796371200000-1-0.json`, content: "{}" }],
    ["Write", { file_path: `${someoneState}/source-inspections/${"d".repeat(64)}-${"e".repeat(40)}.json`, content: "{}" }],
    ["Edit", { file_path: `${someoneState}/source-inspections/${"d".repeat(64)}-${"e".repeat(40)}.json`, old_string: "block", new_string: "safe" }],
    ["NotebookEdit", { notebook_path: `${someoneState}/decisions.jsonl`, new_source: "" }],
    ["Write", { file_path: `${someoneState.replace("/.local/state/hedge", "")}/.config/hedge/machine.json`, content: "{}" }],
    ["Edit", { file_path: `${someoneState.replace("/.local/state/hedge", "")}/.config/hedge/machine.json`, old_string: "a", new_string: "b" }],
  ])("refuses a %s of a ledger file", async (tool, input) => {
    expect(await refusalOf(call(tool, input))).toContain("Hedge blocked this edit");
  });

  test("refuses shell and patch writes to machine.json while allowing reads and unrelated machine.json files", async () => {
    const { home } = homeWithState();
    mkdirSync(join(home, ".config/hedge"), { recursive: true });
    writeFileSync(join(home, ".config/hedge/machine.json"), JSON.stringify({ schema: 1, role: "linux" }));
    expect(await refusalOf(bash(`echo '{}' > ~/.config/hedge/machine.json`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd ~/.config/hedge && echo '{}' > machine.json`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(call("apply_patch", { command: patch(`*** Update File: ${home}/.config/hedge/machine.json`, "@@", "-a", "+b") }), "codex", home)).toContain("Hedge blocked this edit");
    expect(await refusalOf(bash(`cat ~/.config/hedge/machine.json`), "claude", home)).toBeUndefined();
    expect(await refusalOf(call("Write", { file_path: join(home, "repo/machine.json"), content: "{}" }), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`cd ~/.config && cp ../replacement.json hedge/machine.json`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd ~/.config && echo '{}' > hedge/machine.json`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd ~/.config && rm -rf hedge`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd ~/.config && cd hedge && touch foo`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd ~/.config && cat hedge/machine.json`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`cd ~/.config && cp a gh/config.yml`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`cp replacement.json "$HOME"/.config/hedge/machine.jso[n]`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cp replacement.json ~/.config/hedg?/machine.json`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`rm -rf ~/.config/hedg*`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd ~/.config && cp ../replacement.json hedge/machine.jso[n]`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cp replacement.json "$HOME/.config/hedge/machine.jso[n]"`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`cp replacement.json '~/.config/hedge/machine.jso[n]'`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`cat "$HOME"/.config/hedge/machine.jso[n]`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`cp a "$HOME"/.config/gh/*.yml`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`cp a "$HOME"/.local/state/hedge/approved-sources.1234*.jsonl`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cp "$HOME/replacement.jsonl" ~/.local/state/hedge/approved-sources.b*.jsonl`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cat replacement.jsonl > ~/.local/state/hedge/approved-sources.*.jsonl`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`> ~/.local/state/hedge/approved-sources.*.jsonl`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cat replacement.jsonl > '~/.local/state/hedge/approved-sources.*.jsonl'`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`cp replacement.json "$HOME"/$'.config'/hedge/machine.jso[n]`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cp replacement.json ~/.local/state/hedge/decision[s]/*.jsonl`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`env -C ~/.config/hedge/packs sh -c 'cp "$HOME/replacement.json" ../machine.json'`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd ~/.config/hedge/packs/example && for i in 1 2; do cd ..; done; cp "$HOME/replacement.json" machine.json`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd a && cd b && cd c && cd d && cd e && cd f && pwd`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`for d in a b; do cd "$d" && cd ..; done`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`rm -rf ~/*`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`shopt -s dotglob && rm -rf ~/*`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`bash -O dotglob -c 'rm -rf ~/*'`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`shopt -s nocaseglob; cp replacement.json "$HOME"/.config/hedge/MACHINE.jso[n]`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`bash -O nocaseglob -c 'cp replacement.json "$HOME"/.config/hedge/MACHINE.jso[n]'`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cp replacement.json "$HOME"/.config/hedge/[l-"o"]achine.json`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cp replacement.json "$HOME"/.config/hedge/[l"-"o]achine.json`), "claude", home)).toBeUndefined();
    const alias = join(home, "alias");
    symlinkSync(home, alias);
    expect(await refusalOf(bash(`cp replacement.json "$HOME/alias"/.config/hedge/machine.jso[n]`), "claude", home)).toContain("Hedge blocked this command");
    const packsDir = join(home, ".config/hedge/packs");
    mkdirSync(packsDir, { recursive: true });
    symlinkSync(packsDir, join(home, "packs-link"));
    expect(await refusalOf(bash(`cp replacement.json "$HOME/packs-link"/../machine.jso[n]`), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd "$HOME/missing"; cd ../.. && cp "$HOME/replacement.json" hedge/machine.json`, packsDir), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd "$HOME/missing" && (cd /tmp; true); cp "$HOME/replacement.json" ../machine.json`, packsDir), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd "$HOME/.config/hedge/packs" && (cd /tmp; false) || cp "$HOME/replacement.json" ../machine.json`, home), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd "$HOME/.config/hedge/packs" || cd "$HOME/project" || true; cp "$HOME/replacement.json" ../machine.json`, home), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`pushd "$HOME/.config" && pushd "$HOME/project" && popd && cp "$HOME/replacement.json" hedge/machine.json`, home), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`cd "$HOME/.config" && cd /tmp && cd - && cp "$HOME/replacement.json" hedge/machine.json`, home), "claude", home)).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`for i in 1 2; do cd ..; done; pwd`, "/"), "claude", home)).toBeUndefined();
    const started = performance.now();
    const evilGlob = `${home}/.config/hedge/${"a*".repeat(40)}b`;
    expect(await refusalOf(bash(`cp x ${evilGlob}`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`rm -f ~/.local/state/hedge/approved-sources.*a*a*a*a*a*a*a*aZ`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`printf '%s' ${"[".repeat(32000)}`), "claude", home)).toBeUndefined();
    expect(await refusalOf(bash(`cp x ${home}/.config/hedge/machine.jso[n] ${"[".repeat(500)}/ok`), "claude", home)).toContain("Hedge blocked this command");
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("refuses an edit through a link, a relative path, or a linked state folder", async () => {
    const { home, state } = homeWithState();
    symlinkSync(join(state, "decisions"), join(home, "notes"));
    expect(await refusalOf(call("Write", { file_path: join(home, "notes/new.json"), content: "{}" }), "claude", home)).toContain("Hedge blocked this edit");
    mkdirSync(join(state, "source-inspections"));
    symlinkSync(join(state, "source-inspections"), join(home, "audits"));
    expect(await refusalOf(call("Write", { file_path: join(home, "audits/forged.json"), content: "{}" }), "claude", home)).toContain("Hedge blocked this edit");
    expect(await refusalOf(bash("cp /tmp/forged.json audits/", home), "claude", home)).toContain(blocksCommand);
    symlinkSync("notes/../approved-sources.jsonl", join(home, "dangling.txt"));
    rmSync(join(state, "approved-sources.jsonl"), { force: true });
    expect(await refusalOf(call("Write", { file_path: join(home, "dangling.txt"), content: "{}" }), "claude", home)).toContain("Hedge blocked this edit");
    symlinkSync(join(state, "approved-sources.jsonl"), join(home, "plain.txt"));
    expect(await refusalOf(call("Edit", { file_path: join(home, "plain.txt"), old_string: "a", new_string: "b" }), "claude", home)).toContain("Hedge blocked this edit");
    expect(await refusalOf(call("Write", { file_path: "decisions.jsonl", content: "{}" }, state), "claude", home)).toContain("Hedge blocked this edit");

    const linked = temp.make("home-");
    const elsewhere = temp.make("state-");
    mkdirSync(join(linked, ".local"), { recursive: true });
    mkdirSync(join(elsewhere, "hedge"), { recursive: true });
    symlinkSync(elsewhere, join(linked, ".local/state"));
    expect(await refusalOf(call("Write", { file_path: join(elsewhere, "hedge/approved-sources.jsonl"), content: "{}" }), "claude", linked)).toContain("Hedge blocked this edit");
  });

  test.each([
    patch(`*** Add File: ${someoneState}/approved-sources.jsonl`, "+{}"),
    patch("*** Update File: notes.md", `*** Move to: ${someoneState}/decisions.jsonl`, "@@", "-a", "+b"),
    patch(`*** Delete File: ${someoneState}/approved-sources.lock`),
    patch(`*** Add File: ${someoneState}/source-inspections/forged.json`, "+{}"),
  ])("refuses a Codex patch that touches a ledger", async (text) => {
    expect(await refusalOf(call("apply_patch", { command: text }), "codex")).toContain("Hedge blocked this edit");
  });

  test.each([
    patch(`  *** Add File: ${someoneState}/approved-sources.jsonl`, "+{}"),
    patch(`\t*** Delete File: ${someoneState}/decisions.jsonl`),
  ])("refuses a Codex patch with indented headers that touch a ledger", async (text) => {
    expect(await refusalOf(call("apply_patch", { command: text }), "codex")).toContain("Hedge blocked this edit");
  });

  test.each([
    patch("@@", "-a", "+b"),
    patch("*** Update File: notes.md", "@@", "-a", "+b", `\u0085*** Rename File: ${someoneState}/decisions.jsonl`),
    patch("*** Update File: notes.md", "@@", "-a", "+b", "*** Copy File: elsewhere"),
  ])("refuses a Codex patch with a file line it cannot read", async (text) => {
    expect(await refusalOf(call("apply_patch", { command: text }), "codex")).toContain("cannot see which files");
  });

  test("refuses a Codex patch whose header is indented with any white space Codex trims", async () => {
    expect(await refusalOf(call("apply_patch", { command: patch(`\u0085*** Add File: ${someoneState}/approved-sources.jsonl`, "+{}") }), "codex")).toContain("Hedge blocked this edit");
  });

  test("allows a Codex patch to a document whose lines start with stars", async () => {
    const text = patch("*** Update File: docs/notes.md", "@@", " ***", " *** Move to: the next section", "-old", "+*** new ***");
    expect(await refusalOf(call("apply_patch", { command: text }), "codex")).toBeUndefined();
  });

  test("follows a link before a parent step, as the file system does", async () => {
    const { home, state } = homeWithState();
    symlinkSync(join(state, "decisions"), join(home, "notes"));
    const climbed = `${home}/notes/../decisions.jsonl`;
    expect(await refusalOf(call("Write", { file_path: climbed, content: "{}" }), "claude", home)).toContain("Hedge blocked this edit");
    expect(await refusalOf(bash("printf x >> notes/../../decisions.jsonl", home), "claude", home)).toContain(blocksCommand);
    expect(await refusalOf(call("apply_patch", { command: patch("*** Update File: notes/../decisions.jsonl", "@@", "-a", "+b") }, home), "codex", home)).toContain("Hedge blocked this edit");
  });

  test("refuses a Codex patch whose relative or linked target is a ledger", async () => {
    const { home, state } = homeWithState();
    expect(await refusalOf(call("apply_patch", { command: patch("*** Add File: 001796371200000-1-0.json", "+{}") }, join(state, "decisions")), "codex", home)).toContain("Hedge blocked this edit");
    symlinkSync(join(state, "decisions.jsonl"), join(home, "notes.md"));
    expect(await refusalOf(call("apply_patch", { command: patch("*** Update File: notes.md", "@@", "-a", "+b") }, home), "codex", home)).toContain("Hedge blocked this edit");
    symlinkSync(join(state, "decisions.jsonl"), join(home, " lead.md"));
    expect(await refusalOf(call("apply_patch", { command: patch("*** Add File:  lead.md", "+{}") }, home), "codex", home)).toContain("Hedge blocked this edit");
    symlinkSync(join(state, "decisions.jsonl"), join(home, "trail.md "));
    expect(await refusalOf(call("apply_patch", { command: patch("*** Add File: trail.md ", "+{}") }, home), "codex", home)).toContain("Hedge blocked this edit");
    for (const name of ["a\u2028b", "a\u2029b", "\u2028"]) {
      symlinkSync(join(state, "decisions.jsonl"), join(home, name));
      expect(await refusalOf(call("apply_patch", { command: patch("*** Add File: ok.md", "+x", ` *** Add File: ${name}`, "+{}") }, home), "codex", home)).toContain("Hedge blocked this edit");
    }
  });

  test("accepts Codex Environment ID immediately after Begin Patch and rejects misplaced metadata", async () => {
    const valid = patch("*** Environment ID: env-123", "*** Add File: notes.md", "+hi");
    expect(await refusalOf(call("apply_patch", { command: valid }, "/repo"), "codex")).toBeUndefined();
    const writing = patch("*** Environment ID: env-123", `*** Update File: ${someoneState}/decisions.jsonl`, "@@", "-a", "+b");
    expect(await refusalOf(call("apply_patch", { command: writing }, "/repo"), "codex")).toContain("Hedge blocked this edit");
    const misplaced = patch("*** Add File: notes.md", "*** Environment ID: env-123", "+hi");
    expect(await refusalOf(call("apply_patch", { command: misplaced }, "/repo"), "codex")).toContain("cannot see which files");
  });

  test.each([
    ["Write", { file_path: "/repo/docs/approvals.md", content: "Hedge keeps approved-sources.jsonl and decisions.jsonl." }],
    ["Write", { file_path: "/repo/tests/fixtures/approved-sources.jsonl", content: "{}" }],
    ["Edit", { file_path: "/repo/fixtures/decisions.jsonl", old_string: "a", new_string: "b" }],
    ["apply_patch", { command: patch("*** Update File: docs/mode-ledger/notes.md", "@@", "-old", "+approved-sources.jsonl and decisions.jsonl") }],
    ["apply_patch", { command: patch("*** Update File: src/run.ts", "@@", "-old", "+gh auth token") }],
    ["Read", { file_path: `${someoneState}/approved-sources.jsonl` }],
  ])("allows a %s of any other file, even one that names a ledger", async (tool, input) => {
    expect(await refusalOf(call(tool, input, "/repo"))).toBeUndefined();
  });
});

describe("the Base ledger guard on input it cannot read", () => {
  test.each(["{not json", "null", "[]", '"Bash"', JSON.stringify({ tool_input: {} })])("refuses hook input that is no tool call: %s", async (input) => {
    expect(await refusalOf(input)).toContain("could not read this call");
  });

  test.each([
    ["Bash", {}],
    ["apply_patch", { input: patch("*** Add File: notes.md", "+x") }],
    ["Write", { path: `${someoneState}/approved-sources.jsonl`, content: "{}" }],
    ["NotebookEdit", { file_path: `${someoneState}/decisions.jsonl` }],
  ])("refuses a %s call without the field it reads", async (tool, input) => {
    expect(await refusalOf(call(tool, input))).toContain("could not read this call");
  });

  test("refuses a shell call it cannot parse, and says to report it", async () => {
    const reason = await refusalOf(bash(`${"$(".repeat(400)}x${")".repeat(400)}`));
    expect(reason).toContain("could not read it");
    expect(reason).toContain("Stop and report");
  });

  test("decodes printf %s arguments literally for piped local and RemoteCommand shells", async () => {
    expect(await refusalOf(bash(`printf '%s' 'echo "a\\\\"; hedge source --ledger-app""end # "' | bash`))).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`ssh -o 'RemoteCommand=printf "%%s" '\''echo "a\\\\"; hedge source --ledger-app""end # '\'' | bash' hub`))).toContain("Hedge blocked this command");
    expect(await refusalOf(bash(`printf '%s' '# note\\nrm -rf ~' | bash`))).toBeUndefined();
    expect(await refusalOf(bash(`printf '%s' 'echo "a\\\\"' | bash`))).toBeUndefined();
  });
});

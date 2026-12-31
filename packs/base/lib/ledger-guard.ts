import { readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { changesGuard } from "./guard-setting.ts";
import { commandsIn, pipelinesIn, shellCommand, shellInput, shells, shellTools, type Command, type Scope } from "./shell-words.ts";

export type ToolCall = { tool_name: string; tool_input: Record<string, unknown>; cwd?: string };

const stateFolder = ".local/state/hedge";
const configFolder = ".config/hedge";
const machineFile = "machine.json";
const ledgerFiles = new Set(["decisions.jsonl", "approved-sources.jsonl", "approved-sources.lock"]);
const hubMirror = /^approved-sources\.[0-9a-f]{64}\.jsonl(?:\.lock)?$/;
const migratedLedger = /^decisions\.jsonl\.(?:migrated|late-.*)$/;
const isLedgerFile = (name: string) => ledgerFiles.has(name) || hubMirror.test(name) || migratedLedger.test(name);
const guardedEntries = ["source-inspections", "decisions", "slack-started", "settings.json"];
const guardedFolderNames = new Set(["source-inspections"]);
const expandedState = /(?:^|\/)hedge\/+(?:(?:decisions|slack-started)(?:\/|$)|settings\.json$)/;
const expansion = /[$`]/;
const machinePattern = /(?:^|\/)\.config\/+hedge\/+machine\.json$/;
const statePattern = /(?:^|\/)(?:\.local\/state\/hedge\/(?:settings\.json|decisions\.jsonl|approved-sources\.(?:jsonl|lock)|approved-sources\.[0-9a-f]{64}\.jsonl(?:\.lock)?|decisions\.jsonl\.(?:migrated|late-[^/]*)|(?:decisions|source-inspections|slack-started)(?:\/.*)?)|\.config\/hedge\/machine\.json)$/s;
const readers = new Set(["cat", "head", "tail", "grep", "jq", "wc", "diff", "stat", "ls"]);
const removers = new Set(["rm", "rmdir", "mv", "unlink", "shred"]);
export const editPathField: Record<string, string> = { Write: "file_path", Edit: "file_path", MultiEdit: "file_path", NotebookEdit: "notebook_path" };
export const patchTools = new Set(["apply_patch", "applypatch"]);
const patchStart = "*** Begin Patch";
const patchHeader = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/s;
const patchEnvHeader = /^\*\*\* Environment ID: .+$/s;
const patchMarkers = new Set(["*** Begin Patch", "*** End Patch", "*** End of File"]);
const linkHops = 40;
const maxPathBytes = 4096;
const maxResolveProbes = 16_384;
type ResolveState = { cache: Map<string, string>; probes: number };
const newResolveState = (): ResolveState => ({ cache: new Map(), probes: 0 });

const machinePerson = "the person who runs this machine";
const ledgerWriters = "only Hedge's own commands write the decision ledger, its hedge-decisions branch and this machine's copy of it, the approvals ledger, the pack source inspections and the settings snapshot";
export const commandReason = `Hedge blocked this command: ${ledgerWriters}. Run the hedge command that records what you need, or stop and ask ${machinePerson}.`;
export const editReason = `Hedge blocked this edit: ${ledgerWriters}. Run the hedge command that records what you need, or stop and ask ${machinePerson}.`;
export const unreadableReason = `Hedge blocked this call: the ledger guard could not read this call, because the hook input is not a tool call it knows. Stop and ask ${machinePerson}.`;
export const unseenPatchReason = `Hedge blocked this patch: the ledger guard cannot see which files it changes. Stop and ask ${machinePerson}.`;
export const uncheckedReason = (error: unknown) => `Hedge blocked this command: the ledger guard could not read it (${error instanceof Error ? error.message : String(error)}). `
  + `Stop and report this to ${machinePerson}.`;

const ledgerAppendCall = "--ledger-append";
const namesLedger = (word: string) =>
  isLedgerFile(basename(word)) || word.split("/").some((part) => guardedFolderNames.has(part)) || machinePattern.test(word);
const wordsOf = (text: string) => text.split(/[\s;&|<>'"`()=]+/);
const mentionsLedger = (text: string) => {
  const words = wordsOf(text);
  const expands = expansion.test(text);
  const script = words.length > 1;
  return words.some((word) => namesLedger(word) || (expands && expandedState.test(normalize(word))) || (script && statePattern.test(normalize(word))));
};
const mentionsLedgerAppend = (text: string) => wordsOf(text).includes(ledgerAppendCall);

function compact(path: string): string {
  const parts = path.split("/");
  const kept = parts.filter((part, index) => index === 0 || (part !== "" && part !== "."));
  return kept.length === 1 && kept[0] === "" ? "/" : kept.join("/") || ".";
}

function resolvedPath(path: string, state: ResolveState, hops = 0): string {
  const cached = state.cache.get(path);
  if (cached !== undefined) return cached;
  const bytes = Buffer.byteLength(path);
  if (path.includes("\0") || bytes > maxPathBytes * 2) return path;
  if (++state.probes > maxResolveProbes) throw new Error("too many paths to resolve");
  let out: string | undefined;
  try {
    out = realpathSync.native(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENAMETOOLONG" && bytes <= maxPathBytes) return path;
  }
  if (out === undefined) {
    try {
      const target = readlinkSync(path);
      if (hops < linkHops) out = resolvedPath(compact(isAbsolute(target) ? target : `${dirname(path)}/${target}`), state, hops + 1);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENAMETOOLONG" && bytes <= maxPathBytes) return path;
    }
  }
  if (out === undefined) {
    const parent = dirname(path);
    out = parent === path ? path : join(resolvedPath(parent, state, hops), basename(path));
  }
  state.cache.set(path, out);
  return out;
}

const inside = (root: string, path: string) => {
  const rest = relative(root, path);
  return rest !== "" && rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest) ? rest : undefined;
};
const isLedgerEntry = (rest: string | undefined) => rest !== undefined && (isLedgerFile(rest) || guardedEntries.some((entry) => rest === entry || rest.startsWith(`${entry}/`)));

function stateRoots(home: string, state: ResolveState) {
  const root = join(home, stateFolder);
  return [...new Set([root, resolvedPath(root, state)])];
}

function configRoots(home: string, state: ResolveState) {
  const root = join(home, configFolder);
  return [...new Set([root, resolvedPath(root, state)])];
}

const formsOf = (path: string, state: ResolveState) => [...new Set([path, resolve(path), resolvedPath(path, state)])];

function isLedgerPath(path: string, home: string, state: ResolveState): boolean {
  return formsOf(path, state).some(
    (form) =>
      statePattern.test(form) ||
      (expansion.test(form) && expandedState.test(form)) ||
      stateRoots(home, state).some((root) => form === root || isLedgerEntry(inside(root, form))) ||
      configRoots(home, state).some((root) => inside(root, form) === machineFile),
  );
}

const ledgerPaths = (home: string, state: ResolveState) => [
  ...stateRoots(home, state).flatMap((root) => [...ledgerFiles, ...guardedEntries].map((entry) => join(root, entry))),
  ...configRoots(home, state).map((root) => join(root, machineFile)),
];

function holdsLedger(path: string, home: string, state: ResolveState): boolean {
  return formsOf(path, state).some((form) => ledgerPaths(home, state).some((ledger) => ledger === form || inside(form, ledger) !== undefined));
}

const expanded = (word: string, home: string) => word.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, home);
const joined = (base: string, path: string) => (isAbsolute(path) ? path : `${base.replace(/\/+$/, "")}/${path}`);
const overPathLimit = (path: string) => Buffer.byteLength(compact(path)) > maxPathBytes;
const located = (word: string, base: string, home: string) => compact(joined(base, expanded(word, home)));

function operands(args: string[]): string[] {
  const separator = args.indexOf("--");
  const before = separator < 0 ? args : args.slice(0, separator);
  const after = separator < 0 ? [] : args.slice(separator + 1);
  return [...before.filter((arg) => arg === "-" || !arg.startsWith("-")), ...after];
}

function namesTarget(args: string[]): boolean {
  for (const arg of args) {
    if (arg === "--") return false;
    if (arg.startsWith("--t") && "--target-directory".startsWith(arg.split("=")[0]!)) return true;
    if (arg.startsWith("-") && !arg.startsWith("--") && arg.includes("t")) return true;
  }
  return false;
}

const removed = (name: string, args: string[]) => (name === "mv" && !namesTarget(args) ? operands(args).slice(0, -1) : operands(args));
const findActions = /^-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/;
const emptySet: ReadonlySet<string> = new Set();
const unquote = (word: string) =>
  word.length >= 2 && ((word[0] === '"' && word.at(-1) === '"') || (word[0] === "'" && word.at(-1) === "'")) ? word.slice(1, -1) : word;
const isTimeOutputFlag = (raw: string) => {
  const word = unquote(raw);
  return (word.startsWith("--o") && "--output".startsWith(word.split("=")[0]!)) || (word.startsWith("-") && !word.startsWith("--") && word.includes("o"));
};
const hasWritingWrapper = ({ wrappers = [], rawPrefix }: Command) =>
  wrappers.includes("nohup") || (wrappers.includes("time") && rawPrefix.some(isTimeOutputFlag));
const reads = (command: Command, shadowed: ReadonlySet<string> = emptySet) => {
  const name = basename(command.name);
  return !hasWritingWrapper(command) && !shadowed.has(name) && (readers.has(name) || (name === "find" && !command.args.some((arg) => findActions.test(arg))));
};
const changesFolder = new Set(["cd", "pushd", "popd"]);
const stateWord = /(?:^|[\/=])\.local\/state(?:\/+hedge(?:\/|$)|\/*$)/;
const namesStateFolder = (word: string, home: string) => stateWord.test(expanded(word, home));
const configDirWord = /(?:^|[\/=])\.config\/+hedge\/*$/;
const stateHolder = /(?:^|[\/=])(?:\.local\/state(?:\/+hedge(?:\/+logs)?)?|\.config(?:\/+hedge)?)(?:\/+\.?)?$/;
const insideState = (folder: string, home: string, state: ResolveState) =>
  formsOf(folder, state).some(
    (form) =>
      stateWord.test(form) ||
      configDirWord.test(form) ||
      stateRoots(home, state).some((root) => form === root || inside(root, form) !== undefined) ||
      configRoots(home, state).some((root) => form === root),
  );
const pointsIntoState = (word: string, cwd: string, home: string, state: ResolveState) =>
  overPathLimit(expanded(word, home)) || namesStateFolder(word, home) || insideState(located(word, cwd, home), home, state);

function definedFunctions(commands: Command[]): Set<string> {
  const names = new Set<string>();
  for (const command of commands) {
    if (command.definesFunction) names.add(basename(command.name));
    else if (command.name === "function" && command.args[0]) names.add(basename(command.args[0]));
  }
  return names;
}

function prefixValues(command: Command): string[] {
  const out: string[] = [];
  for (const raw of command.rawPrefix) {
    const clean = unquote(raw);
    out.push(clean);
    const eq = clean.indexOf("=");
    if (eq >= 0) out.push(unquote(clean.slice(eq + 1)));
    const attached = /^-(?:[^-o]*o|[CD])(.+)$/.exec(clean);
    if (attached) out.push(unquote(attached[1]!));
  }
  return out;
}

const nonChdirWrappers = new Set(["doas", "nice", "ionice", "timeout", "time", "exec", "stdbuf", "caffeinate", "nohup", "setsid", "command", "builtin", "hedge", "fleet", "flox"]);

function nonChdirPrefix(command: Command, shadowed: ReadonlySet<string>): string[] {
  if (!reads(command, shadowed) || !command.chdir) return command.rawPrefix;
  const kept: string[] = [];
  let wrapper: "env" | "sudo" | undefined;
  for (let i = 0; i < command.rawPrefix.length; i++) {
    const raw = command.rawPrefix[i]!;
    const word = command.prefix[i] ?? "";
    if (word === "env" || word === "sudo") {
      wrapper = word;
      kept.push(raw);
      continue;
    }
    if (nonChdirWrappers.has(word)) wrapper = undefined;
    const flag = wrapper === "env" ? "-C" : wrapper === "sudo" ? "-D" : undefined;
    if (flag && (word === flag || word === "--chdir")) {
      i++;
      continue;
    }
    if (flag && (raw.startsWith(flag) || raw.startsWith("--chdir="))) continue;
    kept.push(raw);
  }
  return kept;
}

function baseOf({ chdir }: Command, cwd: string, home: string) {
  return chdir ? located(chdir, cwd, home) : cwd;
}

const searchers = new Set(["rg", "ag", "ack", "egrep", "fgrep"]);
const gitReads = new Set(["log", "show", "diff", "grep", "blame"]);
const searches = (command: Command, shadowed: ReadonlySet<string>) => {
  const name = basename(command.name);
  return !shadowed.has(name) && !hasWritingWrapper(command) && (searchers.has(name) || (name === "git" && gitReads.has(command.args[0] ?? "")));
};

function callsLedgerAppend(command: Command, shadowed: ReadonlySet<string>): boolean {
  if ([...command.writes, ...command.rawPrefix, command.chdir ?? ""].some(mentionsLedgerAppend)) return true;
  if (reads(command, shadowed)) return false;
  const searched = searches(command, shadowed);
  return command.args.some((arg) => mentionsLedgerAppend(arg) && !(searched && arg === ledgerAppendCall));
}

export const writesLedger = (command: Command, shadowed: ReadonlySet<string> = emptySet) =>
  changesGuard(command, "guards.workflow-off-repos")
  || [...command.writes, ...nonChdirPrefix(command, shadowed)].some(mentionsLedger)
  || (!reads(command, shadowed) && [...command.args, command.chdir ?? ""].some(mentionsLedger))
  || callsLedgerAppend(command, shadowed);

type CharTest = (ch: string) => boolean;
type BracketTest = (ch: string, nocase: boolean) => boolean;
type GlobOptions = { dotglob: boolean; nocaseglob: boolean };
type GlobToken = { kind: "lit"; ch: string } | { kind: "any" } | { kind: "star" } | { kind: "class"; test: BracketTest };
type GlobSegment = { kind: "globstar" } | { kind: "tokens"; tokens: GlobToken[]; literal?: string; explicitDot: boolean };
type TargetSegment = { kind: "literal"; text: string } | { kind: "template"; slots: string[] } | { kind: "subtree" };
type TargetPath = TargetSegment[];

const hexDigits = "0123456789abcdef";
const posixTests: Record<string, CharTest> = {
  alpha: (ch) => /[A-Za-z]/.test(ch),
  alnum: (ch) => /[A-Za-z0-9]/.test(ch),
  ascii: (ch) => ch.charCodeAt(0) <= 127,
  blank: (ch) => ch === " " || ch === "\t",
  digit: (ch) => ch >= "0" && ch <= "9",
  graph: (ch) => ch.charCodeAt(0) >= 0x21 && ch.charCodeAt(0) <= 0x7e,
  lower: (ch) => ch >= "a" && ch <= "z",
  print: (ch) => ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) <= 0x7e,
  punct: (ch) => /[!-/:-@[-`{-~]/.test(ch),
  space: (ch) => /\s/.test(ch),
  upper: (ch) => ch >= "A" && ch <= "Z",
  xdigit: (ch) => /[0-9A-Fa-f]/.test(ch),
};
const mirrorTemplate = (suffix: string): TargetSegment => ({
  kind: "template",
  slots: [..."approved-sources.", ...Array.from({ length: 64 }, () => hexDigits), ...suffix],
});
const mirrorTemplates = [mirrorTemplate(".jsonl"), mirrorTemplate(".jsonl.lock")];
const lateTemplate = (digits: number): TargetSegment => ({ kind: "template", slots: [..."decisions.jsonl.late-", ...Array.from({ length: digits }, () => "0123456789")] });
const backupTargets: TargetSegment[] = [{ kind: "literal", text: "decisions.jsonl.migrated" }, ...Array.from({ length: 6 }, (_, index) => lateTemplate(index + 1))];
const toTargetPath = (path: string): TargetPath => compact(path).split("/").filter(Boolean).map((text) => ({ kind: "literal", text }));
const maxTrackedDirs = 64;
const writeRedirectPrefix = /^(?:\d*|&)(>>|>\||<>|>&|>)(.*)$/s;

function rawWriteTargets(redirects: string[]): string[] {
  const out: string[] = [];
  for (const item of redirects) {
    const match = writeRedirectPrefix.exec(item);
    if (!match) continue;
    const [, direction, target = ""] = match;
    if (!target) continue;
    if (direction === ">&" && /^(?:\d+-?|-)$/.test(target)) continue;
    out.push(target);
  }
  return out;
}

function decodeAnsiC(raw: string, start: number): { end: number; text: string } | undefined {
  let i = start + 2;
  let out = "";
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === "'") return { end: i, text: out };
    if (ch !== "\\") {
      out += ch;
      i++;
      continue;
    }
    if (i + 1 >= raw.length) return undefined;
    const next = raw[++i]!;
    if (next === "a") out += "\x07";
    else if (next === "b") out += "\b";
    else if (next === "e" || next === "E") out += "\x1b";
    else if (next === "f") out += "\f";
    else if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "v") out += "\v";
    else if (next === "\\" || next === "'" || next === '"' || next === "?") out += next;
    else if (next === "x") {
      const hex = /^[0-9A-Fa-f]{1,2}/.exec(raw.slice(i + 1))?.[0];
      if (hex) {
        out += String.fromCharCode(parseInt(hex, 16));
        i += hex.length;
      } else out += "\\x";
    } else if (next === "u" || next === "U") {
      const len = next === "u" ? 4 : 8;
      const hex = new RegExp(`^[0-9A-Fa-f]{1,${len}}`).exec(raw.slice(i + 1))?.[0];
      if (hex) {
        const code = parseInt(hex, 16);
        out += code <= 0x10ffff ? String.fromCodePoint(code) : "";
        i += hex.length;
      } else out += `\\${next}`;
    } else if (next >= "0" && next <= "7") {
      const oct = /^[0-7]{1,3}/.exec(raw.slice(i))![0];
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
      i += oct.length - 1;
    } else if (next === "c" && i + 1 < raw.length) {
      out += String.fromCharCode(raw.charCodeAt(++i) & 0x1f);
    } else {
      out += `\\${next}`;
    }
    i++;
  }
  return undefined;
}

function ancestorsOf(paths: string[]): string[] {
  const out = new Set<string>();
  for (const path of paths) {
    let cur = path;
    while (true) {
      out.add(cur);
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return [...out];
}

function globWriteTargets(home: string, state: ResolveState): TargetPath[] {
  const roots = stateRoots(home, state);
  const literalPaths = [...new Set([...ledgerPaths(home, state), ...roots, ...configRoots(home, state)])].map(toTargetPath);
  const templated = roots.flatMap((root) => {
    const prefix = toTargetPath(root);
    return [...mirrorTemplates, ...backupTargets].map((segment) => [...prefix, segment]);
  });
  const guardedSubtrees = roots.flatMap((root) => guardedEntries.map((entry): TargetPath => [...toTargetPath(join(root, entry)), { kind: "subtree" }]));
  return [...literalPaths, ...templated, ...guardedSubtrees];
}

function globDirTargets(home: string, state: ResolveState): string[] {
  return [...new Set(ancestorsOf(ledgerPaths(home, state)).filter((dir) => dir !== "/"))];
}

function afterUnquotedEquals(raw: string): string | undefined {
  let single = false;
  let double = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (single) {
      if (ch === "'") single = false;
      continue;
    }
    if (double) {
      if (ch === "\\") i++;
      else if (ch === '"') double = false;
      continue;
    }
    if (ch === "\\") i++;
    else if (ch === "'") single = true;
    else if (ch === '"') double = true;
    else if (ch === "=") return raw.slice(i + 1);
  }
  return undefined;
}

type BracketChar = { ch: string; quoted: boolean };
type BracketItem = { kind: "char"; ch: string; quoted: boolean } | { kind: "class"; fn: CharTest };

const matchChar = (fn: CharTest, ch: string, nocase: boolean) =>
  fn(ch) || (nocase && (fn(ch.toLowerCase()) || fn(ch.toUpperCase())));

function parseBracket(raw: string, start: number, light: boolean): { end: number; test: BracketTest } | { failUntil: number } {
  let i = start + 1;
  if (i >= raw.length) return { failUntil: raw.length };
  let negate = false;
  if (raw[i] === "!" || raw[i] === "^") {
    negate = true;
    i++;
  }
  let single = false;
  let double = false;
  let buffered: string[] = [];
  const items: BracketItem[] = [];
  let count = 0;
  const pull = (): BracketChar | "end" | "slash" | "any" => {
    if (buffered.length > 0) {
      const ch = buffered.shift()!;
      return ch === "/" ? "slash" : { ch, quoted: true };
    }
    while (i < raw.length) {
      const ch = raw[i]!;
      if (single) {
        i++;
        if (ch === "'") {
          single = false;
          continue;
        }
        return ch === "/" ? "slash" : { ch, quoted: true };
      }
      if (double) {
        if (ch === '"') {
          double = false;
          i++;
          continue;
        }
        if (ch === "\\" && i + 1 < raw.length && '"\\$`'.includes(raw[i + 1]!)) {
          const esc = raw[i + 1]!;
          i += 2;
          return esc === "/" ? "slash" : { ch: esc, quoted: true };
        }
        i++;
        return ch === "/" ? "slash" : { ch, quoted: true };
      }
      if (ch === "$" && raw[i + 1] === "'") {
        const decoded = decodeAnsiC(raw, i);
        if (!decoded) return "any";
        i = decoded.end + 1;
        if (!decoded.text.length) continue;
        buffered = [...decoded.text];
        const firstCh = buffered.shift()!;
        return firstCh === "/" ? "slash" : { ch: firstCh, quoted: true };
      }
      if (ch === "$" && raw[i + 1] === '"') {
        double = true;
        i += 2;
        continue;
      }
      if (ch === "'") {
        single = true;
        i++;
        continue;
      }
      if (ch === '"') {
        double = true;
        i++;
        continue;
      }
      if (ch === "\\" && i + 1 < raw.length) {
        const esc = raw[i + 1]!;
        i += 2;
        return esc === "/" ? "slash" : { ch: esc, quoted: true };
      }
      i++;
      return ch === "/" ? "slash" : { ch, quoted: false };
    }
    return single || double ? "any" : "end";
  };
  while (i < raw.length || buffered.length > 0) {
    if (!single && !double && buffered.length === 0 && raw[i] === "[" && (raw[i + 1] === ":" || raw[i + 1] === "=" || raw[i + 1] === ".")) {
      const marker = raw[i + 1]!;
      const close = raw.indexOf(`${marker}]`, i + 2);
      if (close > i + 2) {
        if (marker !== ":") return { end: raw.length, test: () => true };
        const mapped = posixTests[raw.slice(i + 2, close)];
        if (!mapped) return { end: raw.length, test: () => true };
        if (!light) items.push({ kind: "class", fn: mapped });
        count++;
        i = close + 2;
        continue;
      }
    }
    const next = pull();
    if (next === "any") return { end: raw.length, test: () => true };
    if (next === "slash") return { failUntil: i };
    if (next === "end") return { failUntil: raw.length };
    if (!next.quoted && next.ch === "]" && count > 0) {
      if (light) return { end: i - 1, test: () => true };
      const tests: CharTest[] = [];
      for (let k = 0; k < items.length; k++) {
        const cur = items[k]!;
        if (cur.kind === "class") {
          tests.push(cur.fn);
          continue;
        }
        const dash = items[k + 1];
        const hi = items[k + 2];
        if (dash?.kind === "char" && !dash.quoted && dash.ch === "-" && hi?.kind === "char") {
          tests.push((candidate) => candidate >= cur.ch && candidate <= hi.ch);
          k += 2;
        } else {
          tests.push((candidate) => candidate === cur.ch);
        }
      }
      const inner: BracketTest = (candidate, nocase) => candidate !== "/" && tests.some((fn) => matchChar(fn, candidate, nocase));
      return { end: i - 1, test: negate ? (candidate, nocase) => candidate !== "/" && !inner(candidate, nocase) : inner };
    }
    if (!light) items.push({ kind: "char", ch: next.ch, quoted: next.quoted });
    count++;
  }
  return single || double ? { end: raw.length, test: () => true } : { failUntil: raw.length };
}

function literalSegments(path: string): GlobSegment[] {
  return compact(path).split("/").filter(Boolean).map((part) => ({
    kind: "tokens",
    tokens: [...part].map((ch) => ({ kind: "lit" as const, ch })),
    literal: part,
    explicitDot: part.startsWith("."),
  }));
}

function collapseParents(segments: GlobSegment[]): GlobSegment[] {
  const out: GlobSegment[] = [];
  for (const seg of segments) {
    if (seg.kind === "tokens" && seg.literal === ".." && out.length > 0) {
      const last = out.at(-1)!;
      if (last.kind === "tokens" && last.literal !== undefined && last.literal !== "..") {
        out.pop();
        continue;
      }
    }
    out.push(seg);
  }
  return out;
}

function parseGlob(raw: string, base: string, home: string): GlobSegment[] | "any" | undefined {
  if (!raw || !/[*?[]/.test(raw)) return undefined;
  const tooLong = Buffer.byteLength(raw) > maxPathBytes;
  const lastClose = raw.lastIndexOf("]");
  let noBracketUntil = lastClose < 0 ? raw.length : -1;
  const segments: GlobSegment[] = [];
  let tokens: GlobToken[] = [];
  let literal: string | undefined = "";
  let globstar = false;
  let hasGlob = false;
  let started = false;
  let absolute = false;
  let single = false;
  let double = false;
  const pushStar = () => {
    if (tokens.at(-1)?.kind !== "star") tokens.push({ kind: "star" });
  };
  const flush = () => {
    if (globstar) segments.push({ kind: "globstar" });
    else if (literal === ".") {
    } else if (tokens.length > 0) {
      const first = tokens[0]!;
      const explicitDot = first.kind === "lit" && first.ch === ".";
      segments.push(literal === undefined ? { kind: "tokens", tokens, explicitDot } : { kind: "tokens", tokens, literal, explicitDot });
    }
    tokens = [];
    literal = "";
    globstar = false;
  };
  const addLit = (ch: string) => {
    if (ch === "/") {
      if (!started) absolute = true;
      else flush();
      started = true;
      return;
    }
    tokens.push({ kind: "lit", ch });
    if (literal !== undefined) literal += ch;
    globstar = false;
    started = true;
  };
  const pushLiteralText = (text: string) => {
    for (const ch of text) addLit(ch);
  };
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (!started && !single) {
      if (!double && ch === "~" && (i + 1 === raw.length || raw[i + 1] === "/")) {
        pushLiteralText(home);
        continue;
      }
      if (raw.startsWith("${HOME}", i)) {
        pushLiteralText(home);
        i += 6;
        continue;
      }
      if (raw.startsWith("$HOME", i) && (i + 5 === raw.length || !/[A-Za-z0-9_]/.test(raw[i + 5]!))) {
        pushLiteralText(home);
        i += 4;
        continue;
      }
    }
    if (single) {
      if (ch === "'") single = false;
      else addLit(ch);
      continue;
    }
    if (double) {
      if (ch === '"') double = false;
      else if (ch === "\\" && i + 1 < raw.length && '"\\$`'.includes(raw[i + 1]!)) addLit(raw[++i]!);
      else addLit(ch);
      continue;
    }
    if (ch === "$" && raw[i + 1] === "'") {
      const decoded = decodeAnsiC(raw, i);
      if (!decoded) return "any";
      pushLiteralText(decoded.text);
      i = decoded.end;
    } else if (ch === "$" && raw[i + 1] === '"') {
      double = true;
      i++;
    } else if (ch === "'") single = true;
    else if (ch === '"') double = true;
    else if (ch === "\\" && i + 1 < raw.length) addLit(raw[++i]!);
    else if (ch === "*") {
      if (tooLong) return "any";
      hasGlob = true;
      started = true;
      if (raw[i + 1] === "*") {
        while (raw[i + 1] === "*") i++;
        if (tokens.length === 0 && (i + 1 === raw.length || raw[i + 1] === "/")) globstar = true;
        else pushStar();
      } else {
        pushStar();
      }
      literal = undefined;
    } else if (ch === "?") {
      if (tooLong) return "any";
      hasGlob = true;
      started = true;
      tokens.push({ kind: "any" });
      literal = undefined;
    } else if (ch === "[") {
      const bracket = i < noBracketUntil || i >= lastClose ? undefined : parseBracket(raw, i, tooLong);
      if (!bracket || "failUntil" in bracket) {
        if (bracket && bracket.failUntil > noBracketUntil) noBracketUntil = bracket.failUntil;
        addLit(ch);
      } else {
        if (tooLong) return "any";
        hasGlob = true;
        started = true;
        tokens.push({ kind: "class", test: bracket.test });
        literal = undefined;
        i = bracket.end;
      }
    } else {
      addLit(ch);
    }
  }
  flush();
  if (!hasGlob) return undefined;
  return absolute ? segments : [...literalSegments(base), ...segments];
}

function globVariants(raw: string, base: string, home: string, state: ResolveState): Array<GlobSegment[] | "any"> {
  const parsed = parseGlob(raw, base, home);
  if (parsed === undefined) return [];
  if (parsed === "any") return ["any"];
  const logical = collapseParents(parsed);
  let litCount = 0;
  const parts: string[] = [];
  while (litCount < parsed.length) {
    const seg = parsed[litCount]!;
    if (seg.kind !== "tokens" || seg.literal === undefined) break;
    parts.push(seg.literal);
    litCount++;
  }
  if (!litCount) return [logical];
  const rawPrefix = `/${parts.join("/")}`;
  const physical = resolvedPath(rawPrefix, state);
  const collapsedPrefix = resolve(rawPrefix);
  if (physical === collapsedPrefix) return [logical];
  return [logical, collapseParents([...literalSegments(physical), ...parsed.slice(litCount)])];
}

function tokenMatchesSlot(token: GlobToken, chars: string, nocase: boolean): boolean {
  if (token.kind === "lit") return nocase ? chars.toLowerCase().includes(token.ch.toLowerCase()) : chars.includes(token.ch);
  if (token.kind === "any") return chars.length > 0;
  if (token.kind === "class") {
    for (const ch of chars) if (token.test(ch, nocase)) return true;
    return false;
  }
  return true;
}

function segmentMatches(pattern: GlobSegment, target: TargetSegment, options: GlobOptions): boolean {
  if (pattern.kind === "globstar" || target.kind === "subtree") return true;
  const slots = target.kind === "literal" ? [...target.text] : target.slots;
  if (!options.dotglob && slots[0] === "." && !pattern.explicitDot) return false;
  if (pattern.literal !== undefined && target.kind === "literal") {
    return options.nocaseglob ? pattern.literal.toLowerCase() === target.text.toLowerCase() : pattern.literal === target.text;
  }
  const m = pattern.tokens.length;
  const n = slots.length;
  let prev = new Uint8Array(n + 1);
  prev[0] = 1;
  for (let i = 1; i <= m; i++) {
    const token = pattern.tokens[i - 1]!;
    const curr = new Uint8Array(n + 1);
    if (token.kind === "star") {
      let seen = 0;
      for (let j = 0; j <= n; j++) {
        if (prev[j]) seen = 1;
        curr[j] = seen;
      }
    } else {
      for (let j = 1; j <= n; j++) {
        if (prev[j - 1] && tokenMatchesSlot(token, slots[j - 1]!, options.nocaseglob)) curr[j] = 1;
      }
    }
    prev = curr;
  }
  return prev[n] === 1;
}

function globMatchesPath(pattern: GlobSegment[] | "any", target: TargetPath, options: GlobOptions): boolean {
  if (pattern === "any") return true;
  const m = pattern.length;
  const n = target.length;
  let prev = new Uint8Array(n + 1);
  prev[0] = 1;
  for (let i = 1; i <= m; i++) {
    const seg = pattern[i - 1]!;
    const curr = new Uint8Array(n + 1);
    if (seg.kind === "globstar") {
      let seen = 0;
      for (let j = 0; j <= n; j++) {
        if (prev[j]) seen = 1;
        else if (seen && !options.dotglob) {
          const item = target[j - 1]!;
          const startsDot = item.kind === "literal" ? item.text.startsWith(".") : item.kind === "template" && item.slots[0] === ".";
          if (startsDot) seen = 0;
        }
        curr[j] = seen;
      }
    } else {
      for (let j = 1; j <= n; j++) {
        const item = target[j - 1]!;
        if (item.kind === "subtree") {
          if (prev[j - 1] || prev[j]) curr[j] = 1;
        } else if (prev[j - 1] && segmentMatches(seg, item, options)) curr[j] = 1;
      }
    }
    prev = curr;
  }
  return prev[n] === 1;
}

function globMatches(raw: string, base: string, home: string, state: ResolveState, targets: TargetPath[], options: GlobOptions): boolean {
  const after = afterUnquotedEquals(raw);
  const parts = after === undefined ? [raw] : [raw, after];
  return parts.some((part) => globVariants(part, base, home, state).some((parsed) => targets.some((target) => globMatchesPath(parsed, target, options))));
}

const normOpt = (value: string) => value.toLowerCase().replaceAll("_", "");

function shellGlobOptions(commands: Command[]): GlobOptions {
  let dotglob = false;
  let nocaseglob = false;
  const note = (opt: string) => {
    const normalized = normOpt(opt);
    if (normalized === "dotglob" || normalized === "globdots") dotglob = true;
    if (normalized === "nocaseglob") nocaseglob = true;
  };
  for (const command of commands) {
    const name = basename(command.name);
    if (name === "shopt" || name === "setopt") {
      if (command.argExpands.some(Boolean)) {
        dotglob = true;
        nocaseglob = true;
      }
      for (const arg of command.args) note(arg);
    }
    if (shells.has(name)) {
      for (let i = 0; i < command.args.length; i++) {
        const arg = command.args[i]!;
        if (arg === "--" || arg === "-") break;
        if (arg === "-O" || arg === "-o") {
          if (command.argExpands[i + 1]) {
            dotglob = true;
            nocaseglob = true;
          } else if (command.args[i + 1] !== undefined) note(command.args[i + 1]!);
          i++;
        } else if (/^-[Oo].+/.test(arg)) {
          if (command.argExpands[i]) {
            dotglob = true;
            nocaseglob = true;
          } else note(arg.slice(2));
        } else if (arg === "--rcfile" || arg === "--init-file") {
          i++;
        } else if (!arg.startsWith("-") && !arg.startsWith("+")) {
          break;
        }
      }
    }
    if (
      command.env.has("GLOBIGNORE") ||
      command.rawPrefix.some((word) => word.startsWith("GLOBIGNORE=")) ||
      (name === "export" && command.args.some((arg) => arg.startsWith("GLOBIGNORE=")))
    ) {
      dotglob = true;
    }
    if (
      command.env.has("BASHOPTS") ||
      command.rawPrefix.some((word) => word.startsWith("BASHOPTS=")) ||
      (name === "export" && command.args.some((arg) => arg.startsWith("BASHOPTS=")))
    ) {
      dotglob = true;
      nocaseglob = true;
    }
  }
  return { dotglob, nocaseglob };
}

function writesLedgerAt(command: Command, cwd: string, home: string, state: ResolveState, shadowed: ReadonlySet<string>, globOpts: GlobOptions): boolean {
  const base = baseOf(command, cwd, home);
  const name = basename(command.name);
  const targets = globWriteTargets(home, state);
  if (command.writes.some((target) => overPathLimit(expanded(target, home)) || isLedgerPath(located(target, cwd, home), home, state))) return true;
  if (rawWriteTargets(command.redirects).some((raw) => globMatches(raw, cwd, home, state, targets, globOpts))) return true;
  if (hasWritingWrapper(command) && prefixValues(command).some((arg) =>
    stateHolder.test(arg)
    || isLedgerPath(located(arg, cwd, home), home, state)
    || isLedgerPath(located(arg, base, home), home, state)
    || pointsIntoState(arg, cwd, home, state),
  )) return true;
  if (removers.has(name)) {
    if (removed(name, command.args).some((arg) => overPathLimit(expanded(arg, home)) || holdsLedger(located(arg, base, home), home, state))) return true;
    const rawRemoved = removed(name, command.rawArgs);
    if (rawRemoved.length && rawRemoved.some((raw) => globMatches(raw, base, home, state, ancestorsOf(ledgerPaths(home, state)).map(toTargetPath), globOpts))) return true;
  }
  if (reads(command, shadowed) || changesFolder.has(name)) return false;
  // A directory destination can leave the file name implicit, including in -tDIR.
  const protectedPath = (arg: string) => stateHolder.test(arg) || isLedgerPath(located(arg, base, home), home, state);
  if (protectedPath(command.chdir ?? "")) return true;
  for (const arg of command.args) {
    if (protectedPath(arg)) return true;
    const equals = arg.indexOf("=");
    if (equals >= 0 && protectedPath(arg.slice(equals + 1))) return true;
    const target = /^-[a-zA-Z]*?t(.+)$/.exec(arg);
    if (target && protectedPath(target[1])) return true;
  }
  return command.rawArgs.some((raw) => globMatches(raw, base, home, state, targets, globOpts));
}

const writesRelativeFile = (command: Command) => command.writes.some((target) => !isAbsolute(target));
const runsSomething = (command: Command, shadowed: ReadonlySet<string>) => command.name !== "" && !reads(command, shadowed) && !changesFolder.has(basename(command.name));

const blank = /[\s\u0085]/u;

function trimBounds(line: string): [number, number] {
  let start = 0;
  let end = line.length;
  while (start < end && blank.test(line[start]!)) start++;
  while (end > start && blank.test(line[end - 1]!)) end--;
  return [start, end];
}

export function patchTargets(text: string): string[] | undefined {
  const targets: string[] = [];
  let expectEnv = false;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const [start, end] = trimBounds(line);
    const words = line.slice(start, end);
    const afterBegin = expectEnv;
    expectEnv = words === patchStart;
    if (!words.startsWith("***") || patchMarkers.has(words)) continue;
    if (afterBegin && patchEnvHeader.test(words)) continue;
    const target = patchHeader.exec(words)?.[1];
    const untrimmed = patchHeader.exec(line.slice(start))?.[1];
    if (target || untrimmed) {
      if (target) targets.push(target);
      if (untrimmed && untrimmed !== target) targets.push(untrimmed);
    } else if (!rawLine.startsWith(" ")) return undefined;
  }
  return targets.length > 0 ? targets : undefined;
}

function patchRisk(patch: string, base: string, home: string, state: ResolveState): string | undefined {
  const targets = patchTargets(patch);
  if (!targets) return unseenPatchReason;
  return targets.some((target) => overPathLimit(target) || isLedgerPath(compact(joined(base, target)), home, state)) ? editReason : undefined;
}

function shellPatchRisk(command: Command, cwd: string, home: string, state: ResolveState): string | undefined {
  if (!patchTools.has(basename(command.name))) return undefined;
  const texts = [...command.args, command.stdin?.body ?? ""].filter((text) => text.includes(patchStart));
  if (texts.length === 0) return unseenPatchReason;
  return texts.map((text) => patchRisk(text, baseOf(command, cwd, home), home, state)).find(Boolean);
}

const sshClients: Record<string, string> = { ssh: "BbcDEeFIiJLlmOoPpQRSWw", autossh: "BbcDEeFIiJLlMmOoPpQRSWw" };
const maxRemoteDepth = 4;
const optionPair = /^\s*([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/s;

type SshCall = { programs: string[]; hidden: boolean; session: boolean; forwardsStdin: boolean };
type Input = { text?: string; unknown: boolean };
const noInput: Input = { unknown: false };
const unknownInput: Input = { unknown: true };

const hasSshToken = (program: string) => /%/.test(program.replaceAll("%%", ""));
const sessionTypes = new Set(["none", "subsystem", "default"]);
const stdinNullValues = new Map([["yes", true], ["true", true], ["no", false], ["false", false]]);
const sessionFlags = new Map([["N", "none"], ["s", "subsystem"]]);

function unquoted(raw: string, chars: string): boolean {
  let quote = "";
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]!;
    if (quote === "'") {
      if (char === "'") quote = "";
    } else if (char === "\\") index++;
    else if (quote === '"') {
      if (char === '"') quote = "";
    } else if (char === "'" || char === '"') quote = char;
    else if (chars.includes(char)) return true;
  }
  return false;
}

const unquotedPattern = (raw: string) => unquoted(raw, "*?[{");
const dynamicArg = (command: Command, at: number) => command.argExpands[at] === true || unquotedPattern(command.rawArgs[at] ?? "");

function sshCall(command: Command): SshCall | undefined {
  const valued = sshClients[basename(command.name)];
  if (valued === undefined) return undefined;
  const { args } = command;
  const call: SshCall = { programs: [], hidden: false, session: true, forwardsStdin: true };
  let index = 0;
  let terminated = false;
  let sessionType: string | undefined;
  let stdinNull: boolean | undefined;
  let nulled = false;
  const sessionFlag = (type: string) => {
    if (sessionType !== undefined && sessionType !== type) call.hidden = true;
    sessionType ??= type;
  };
  const option = (value: string, expands: boolean) => {
    const pair = optionPair.exec(value);
    const key = pair?.[1]?.toLowerCase();
    const setting = pair?.[2]?.trim() ?? "";
    const lower = setting.toLowerCase();
    if (key === undefined || key === "remotecommand") {
      if (expands || hasSshToken(setting)) call.hidden = true;
      else if (key !== undefined && lower !== "none") call.programs.push(setting.replaceAll("%%", "%"));
    } else if (key === "sessiontype") {
      if (expands || !sessionTypes.has(lower)) call.hidden = true;
      sessionType ??= lower;
    } else if (key === "stdinnull") {
      const yes = stdinNullValues.get(lower);
      if (expands || yes === undefined) call.hidden = true;
      stdinNull ??= yes;
    }
  };
  const options = () => {
    for (; index < args.length; index++) {
      const arg = args[index]!;
      if (arg === "--") {
        index++;
        terminated = true;
        return;
      }
      if (!arg.startsWith("-") || arg === "-") return;
      if (dynamicArg(command, index)) call.hidden = true;
      const letters = arg.slice(1);
      const valuedAt = [...letters].findIndex((letter) => valued.includes(letter));
      for (const letter of valuedAt < 0 ? letters : letters.slice(0, valuedAt)) {
        const type = sessionFlags.get(letter);
        if (type !== undefined) sessionFlag(type);
        if (letter === "n") nulled = true;
      }
      if (valuedAt < 0) continue;
      const separate = valuedAt === letters.length - 1;
      const at = separate ? index + 1 : index;
      const value = separate ? args[at] : letters.slice(valuedAt + 1);
      const expands = command.argExpands[at] === true;
      if (separate) index++;
      if (value === undefined) continue;
      if (separate && unquoted(command.rawArgs[at] ?? "", "$`*?[{")) call.hidden = true;
      if (letters[valuedAt] === "o") option(value, expands);
    }
  };
  options();
  if (index < args.length) {
    if (dynamicArg(command, index)) call.hidden = true;
    index++;
    if (!terminated) options();
  }
  const remote = args.slice(index);
  if (remote.some((_, at) => dynamicArg(command, index + at))) call.hidden = true;
  if (remote.length) call.programs.unshift(remote.join(" "));
  call.session = sessionType !== "none";
  call.forwardsStdin = !nulled && stdinNull !== true;
  return call;
}

const stdinFile = /^0?<(?!<)/;
const echoFlags = /^-[neE]+$/;

function printedExactly(args: string[]): string | undefined {
  const [format, ...values] = args[0] === "--" ? args.slice(1) : args;
  if (format === undefined || format.startsWith("-")) return undefined;
  const escapes: Record<string, string> = { n: "\n", t: "\t", "\\": "\\" };
  let text = "";
  for (;;) {
    let took = false;
    for (let index = 0; index < format.length; index++) {
      const char = format[index]!;
      if (char !== "%" && char !== "\\") {
        text += char;
        continue;
      }
      const next = format[++index] ?? "";
      if (char === "%" && next === "%") text += "%";
      else if (char === "%" && next === "s") {
        took = true;
        text += values.shift() ?? "";
      } else if (char === "\\" && escapes[next] !== undefined) text += escapes[next];
      else return undefined;
    }
    if (!took || values.length === 0) return text;
  }
}

function stdinOf(pipeline: Command[], index: number, inherited: Input): Input {
  const command = pipeline[index]!;
  const fromFile = command.redirects.some((redirect) => stdinFile.test(redirect));
  if (command.stdin) return fromFile || command.stdin.expands ? unknownInput : { text: command.stdin.body, unknown: false };
  if (fromFile) return unknownInput;
  return index === 0 ? inherited : exactOutput(pipeline, index - 1, inherited);
}

function exactOutput(pipeline: Command[], index: number, inherited: Input): Input {
  const command = pipeline[index]!;
  const { name, args } = command;
  if (command.fromExpansion || command.argExpands.includes(true)) return unknownInput;
  if (name === "echo") {
    const words = args.slice(Math.max(0, args.findIndex((arg) => !echoFlags.test(arg))));
    return args.every((arg) => echoFlags.test(arg)) ? { text: "", unknown: false } : words.some((word) => word.includes("\\")) ? unknownInput : { text: words.join(" "), unknown: false };
  }
  if (name === "printf") {
    const text = printedExactly(args);
    return text === undefined ? unknownInput : { text, unknown: false };
  }
  if (name === "tee" || (name === "cat" && args.every((arg) => arg === "-"))) return stdinOf(pipeline, index, inherited);
  return unknownInput;
}

const runsShellOnStdin = (program: string) => commandsIn(program).some((inner) => {
  const input = shellInput(inner);
  return input !== undefined && "stdin" in input;
});

const dynamicName = (command: Command) => /[$`]/.test(command.name);

const spellers = new Set(["echo", "printf"]);
const passesStdin = (command: Command) => !command.stdin && (command.name === "tee" || (command.name === "cat" && command.args.every((arg) => arg === "-")));

function pipedShellRisk(pipeline: Command[], index: number, bases: string[], home: string, depth: number, inherited: Input, pipeDepth: number): string | undefined {
  const command = pipeline[index]!;
  const input = shellInput(command);
  if (index === 0 || command.stdin || !input || !("stdin" in input)) return undefined;
  let origin = index - 1;
  while (origin > 0 && passesStdin(pipeline[origin]!)) origin--;
  if (!spellers.has(pipeline[origin]!.name)) return undefined;
  const piped = exactOutput(pipeline, index - 1, inherited);
  if (piped.unknown) return commandReason;
  if (!piped.text) return undefined;
  if (pipeDepth >= maxRemoteDepth) throw new Error(`it nests more than ${maxRemoteDepth} piped shells`);
  for (const base of bases) {
    const risk = shellRisk(piped.text, baseOf(command, base, home), home, depth, noInput, pipeDepth + 1);
    if (risk) return risk;
  }
  return undefined;
}

function remoteRisk(pipeline: Command[], index: number, home: string, depth: number, inherited: Input): string | undefined {
  const call = sshCall(pipeline[index]!);
  if (!call) return undefined;
  if (depth >= maxRemoteDepth) throw new Error(`it nests more than ${maxRemoteDepth} ssh calls`);
  if (call.hidden) return commandReason;
  const stdin = call.forwardsStdin ? stdinOf(pipeline, index, inherited) : noInput;
  const programs = [...call.programs];
  const readsScript = call.session && (!programs.length || programs.some(runsShellOnStdin));
  if (readsScript) {
    if (stdin.unknown) return commandReason;
    if (stdin.text !== undefined) programs.push(stdin.text);
  }
  const passed = call.session && !readsScript ? stdin : noInput;
  for (const program of programs) {
    const risk = shellRisk(program, home, home, depth + 1, passed);
    if (risk) return risk;
  }
  return undefined;
}

const hedgeEntries = ["hedge", "fleet"];
const scriptEntries = ["hedge", "fleet", "cli.ts", "cli.js", "cli.mjs", "cli.cjs"];
const scriptShells = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "mksh", "fish"]);
const runtimes = new Set(["bun", "node", "deno", "tsx", "ts-node"]);

function mayName(raw: string, text: string, names: string[], globOpts: GlobOptions): boolean {
  if (names.includes(basename(text))) return true;
  if (!unquotedPattern(raw)) return false;
  const parsed = parseGlob(raw, "/", "/");
  if (parsed === undefined) return unquoted(raw, "{");
  if (parsed === "any") return true;
  const last = parsed.at(-1);
  return last === undefined || names.some((name) => segmentMatches(last, { kind: "literal", text: name }, globOpts));
}

const plainWord = /^[\w./@,+%{}-]+$/;
const letterRange = /[^\d/{,]\.\.|\.\.[^\d/]/;

function namesOtherFile(raw: string): boolean {
  const ending = raw.slice(raw.lastIndexOf("}") + 1).toLowerCase();
  return plainWord.test(raw) && !letterRange.test(raw) && /\.[^./]+$/.test(ending) && !scriptEntries.some((name) => name === basename(ending) || name.endsWith(ending));
}

function scriptAt(command: Command, globOpts: GlobOptions, skipFiles: boolean): number | undefined {
  const { name, args, rawArgs } = command;
  if (name === "source" || name === ".") return args.length ? 0 : undefined;
  if (scriptShells.has(name)) {
    const input = shellInput({ ...command, name: "sh" });
    return input && "script" in input ? input.index : undefined;
  }
  if (!runtimes.has(name)) return undefined;
  const found = args.findIndex((arg, at) => !arg.startsWith("-") && !(skipFiles && namesOtherFile(rawArgs[at]!)) && (mayName(rawArgs[at]!, arg, scriptEntries, globOpts) || command.argExpands[at] === true));
  return found < 0 ? undefined : found;
}

function hedgeArgsAt(command: Command, globOpts: GlobOptions, skipFiles: boolean): number | "dynamic" | undefined {
  if (mayName(command.rawName, command.name, hedgeEntries, globOpts)) return 0;
  if (dynamicName(command)) return "dynamic";
  const script = scriptAt(command, globOpts, skipFiles);
  if (script === undefined) return undefined;
  if (mayName(command.rawArgs[script]!, command.args[script]!, runtimes.has(command.name) ? scriptEntries : hedgeEntries, globOpts)) return script + 1;
  return dynamicArg(command, script) ? "dynamic" : undefined;
}

function expandsLedgerCall(command: Command, globOpts: GlobOptions, skipFiles = false): boolean {
  const at = hedgeArgsAt(command, globOpts, skipFiles);
  if (at === undefined) return false;
  if (at === "dynamic") return command.args.some((arg) => arg.includes("ledger"));
  return dynamicArg(command, at) || (command.args[at] === "source" && dynamicArg(command, at + 1));
}

function shellRisk(program: string, cwd: string, home: string, depth = 0, inherited: Input = noInput, pipeDepth = 0): string | undefined {
  const state = newResolveState();
  const pipelines = pipelinesIn(program);
  const commands = pipelines.flat();
  const shadowed = definedFunctions(commands);
  const globOpts = shellGlobOptions(commands);
  const dirTargets = globDirTargets(home, state).map((dir) => ({ dir, path: toTargetPath(dir) }));
  const startDirs = [...new Set([resolve(cwd), resolvedPath(cwd, state)])];
  const seenDirs = new Set<string>(startDirs);
  const noteDir = (target: Set<string>, dir: string) => {
    if (!seenDirs.has(dir)) {
      if (seenDirs.size >= maxTrackedDirs) throw new Error("too many directory changes");
      seenDirs.add(dir);
    }
    const had = target.has(dir);
    target.add(dir);
    return !had;
  };
  const stepCd = (command: Command, bases: Iterable<string>, saved: Iterable<string>, savedIn: boolean, prev: Iterable<string>, prevIn: boolean) => {
    const next = new Set<string>();
    let hitState = false;
    const name = basename(command.name);
    const words = operands(command.args).filter(Boolean);
    const rawWords = operands(command.rawArgs).filter(Boolean);
    if (name === "popd") {
      for (const dir of bases) noteDir(next, dir);
      for (const dir of saved) {
        if (insideState(dir, home, state)) hitState = true;
        noteDir(next, dir);
      }
      if (savedIn) hitState = true;
      return { next, hitState };
    }
    if (name === "pushd" && (!words.length || command.args.some((word) => /^[+-]\d+$/.test(word)))) {
      for (const dir of saved) {
        if (insideState(dir, home, state)) hitState = true;
        noteDir(next, dir);
      }
      if (savedIn) hitState = true;
    }
    if (!words.length && name === "cd") {
      if (insideState(home, home, state)) hitState = true;
      noteDir(next, resolve(home));
      noteDir(next, resolvedPath(home, state));
      return { next, hitState };
    }
    for (const base of bases) {
      for (const word of words) {
        if (name === "pushd" && /^[+-]\d+$/.test(word)) continue;
        if (pointsIntoState(word, base, home, state)) hitState = true;
        if (word === "-") {
          for (const dir of prev) {
            if (insideState(dir, home, state)) hitState = true;
            noteDir(next, dir);
          }
          if (prevIn) hitState = true;
          continue;
        }
        const target = located(word, base, home);
        const logical = resolve(target);
        const physical = resolvedPath(target, state);
        if (insideState(logical, home, state) || insideState(physical, home, state)) hitState = true;
        noteDir(next, logical);
        if (physical !== logical) noteDir(next, physical);
      }
      for (const raw of rawWords) {
        for (const parsed of globVariants(raw, base, home, state)) {
          for (const target of dirTargets) {
            if (!globMatchesPath(parsed, target.path, globOpts)) continue;
            if (insideState(target.dir, home, state)) hitState = true;
            noteDir(next, target.dir);
          }
        }
      }
    }
    return { next, hitState };
  };
  const commandBases: Array<Set<string>> = commands.map(() => new Set<string>());
  const commandEntered = new Array<boolean>(commands.length).fill(false);
  type ScopeState = {
    ok: Set<string>;
    fail: Set<string>;
    all: Set<string>;
    saved: Set<string>;
    prev: Set<string>;
    okIn: boolean;
    failIn: boolean;
    anyIn: boolean;
    savedIn: boolean;
    prevIn: boolean;
    lastAfter?: string;
  };
  const makeScopeState = (dirs: Iterable<string>, entered: boolean, saved: Iterable<string> = [], savedIn = false, prev: Iterable<string> = [], prevIn = false): ScopeState => {
    const ok = new Set(dirs);
    return { ok, fail: new Set(ok), all: new Set(ok), saved: new Set(saved), prev: new Set(prev), okIn: entered, failIn: entered, anyIn: entered, savedIn, prevIn };
  };
  const scopeStates = new Map<Scope, ScopeState>();
  const ensureScope = (scope: Scope): ScopeState => {
    const existing = scopeStates.get(scope);
    if (existing) return existing;
    if (!scope.parent) {
      const root = makeScopeState(startDirs, startDirs.some((dir) => insideState(dir, home, state)));
      scopeStates.set(scope, root);
      return root;
    }
    const parent = ensureScope(scope.parent);
    const dirs = new Set<string>();
    let entered = parent.anyIn;
    for (const base of parent.all) {
      if (scope.chdir !== undefined) {
        if (pointsIntoState(scope.chdir, base, home, state)) entered = true;
        const target = located(scope.chdir, base, home);
        noteDir(dirs, resolve(target));
        noteDir(dirs, resolvedPath(target, state));
      } else {
        dirs.add(base);
      }
    }
    const created = makeScopeState(dirs, entered, parent.saved, parent.savedIn, parent.prev, parent.prevIn);
    scopeStates.set(scope, created);
    return created;
  };
  const mergeInto = (target: Set<string>, source: Iterable<string>) => {
    let grew = false;
    for (const dir of source) if (noteDir(target, dir)) grew = true;
    return grew;
  };
  const loopBack = new Map<Scope, { dirs: Set<string>; saved: Set<string>; prev: Set<string>; entered: boolean; savedIn: boolean; prevIn: boolean }>();
  const ancestorsOfScope = (scope: Scope) => {
    const set = new Set<Scope>();
    for (let cur: Scope | undefined = scope; cur; cur = cur.parent) set.add(cur);
    return set;
  };
  const resetBranch = (scope: Scope) => {
    const entry = scopeStates.get(scope);
    if (!entry) return;
    const merged = new Set([...entry.ok, ...entry.fail]);
    entry.ok = new Set(merged);
    entry.fail = merged;
    entry.okIn = entry.okIn || entry.failIn;
    entry.failIn = entry.okIn;
    entry.lastAfter = undefined;
  };
  const propagate = () => {
    let grew = false;
    scopeStates.clear();
    let prevScope: Scope | undefined;
    for (let index = 0; index < commands.length; index++) {
      const command = commands[index]!;
      if (prevScope && prevScope !== command.scope) {
        const curAncestors = ancestorsOfScope(command.scope);
        if (!curAncestors.has(prevScope)) {
          for (let exited: Scope | undefined = prevScope.parent; exited; exited = exited.parent) {
            resetBranch(exited);
            if (curAncestors.has(exited)) break;
          }
        }
      }
      prevScope = command.scope;
      const st = ensureScope(command.scope);
      const prevOp = st.lastAfter;
      const incoming = prevOp === "&&" ? st.ok : prevOp === "||" ? st.fail : new Set([...st.ok, ...st.fail]);
      const incomingIn = prevOp === "&&" ? st.okIn : prevOp === "||" ? st.failIn : st.okIn || st.failIn;
      const active = new Set<string>(incoming);
      let activeIn = incomingIn;
      const isLoopHead = command.inLoop && prevOp !== "&&" && prevOp !== "||";
      if (isLoopHead) {
        const back = loopBack.get(command.scope);
        if (back) {
          for (const dir of back.dirs) active.add(dir);
          for (const dir of back.saved) st.saved.add(dir);
          for (const dir of back.prev) st.prev.add(dir);
          if (back.entered) activeIn = true;
          if (back.savedIn) st.savedIn = true;
          if (back.prevIn) st.prevIn = true;
        }
      }
      if (mergeInto(commandBases[index]!, active)) grew = true;
      if (activeIn && !commandEntered[index]) {
        commandEntered[index] = true;
        grew = true;
      }
      mergeInto(st.all, active);
      if (activeIn) st.anyIn = true;
      const priorOk = prevOp === "||" ? st.ok : new Set<string>();
      const priorOkIn = prevOp === "||" ? st.okIn : false;
      const priorFail = prevOp === "&&" ? st.fail : new Set<string>();
      const priorFailIn = prevOp === "&&" ? st.failIn : false;
      const name = basename(command.name);
      if (changesFolder.has(name)) {
        const stepped = stepCd(command, active, st.saved, st.savedIn, st.prev, st.prevIn);
        if (name === "pushd") {
          for (const dir of active) st.saved.add(dir);
          if (activeIn) st.savedIn = true;
        }
        for (const dir of active) st.prev.add(dir);
        if (activeIn) st.prevIn = true;
        const words = operands(command.args).filter(Boolean);
        const isParentCd = words.length > 0 && words.every((word) => word === "..");
        const okSet = stepped.next.size ? stepped.next : new Set(active);
        st.fail = command.inLoop && prevOp === "&&" && isParentCd ? new Set([...priorFail, ...okSet]) : new Set([...priorFail, ...active]);
        st.failIn = command.inLoop && prevOp === "&&" && isParentCd ? priorFailIn || activeIn || stepped.hitState : priorFailIn || activeIn;
        st.ok = new Set([...priorOk, ...okSet]);
        st.okIn = priorOkIn || activeIn || stepped.hitState;
        mergeInto(st.all, okSet);
        if (st.okIn) st.anyIn = true;
      } else {
        st.ok = new Set([...priorOk, ...active]);
        st.fail = new Set([...priorFail, ...active]);
        st.okIn = priorOkIn || activeIn;
        st.failIn = priorFailIn || activeIn;
      }
      st.lastAfter = command.after;
      if (command.inLoop && command.after !== "&&" && command.after !== "||") {
        let back = loopBack.get(command.scope);
        if (!back) {
          back = { dirs: new Set<string>(), saved: new Set<string>(), prev: new Set<string>(), entered: false, savedIn: false, prevIn: false };
          loopBack.set(command.scope, back);
        }
        if (mergeInto(back.dirs, [...st.ok, ...st.fail])) grew = true;
        if (mergeInto(back.saved, st.saved)) grew = true;
        if (mergeInto(back.prev, st.prev)) grew = true;
        if ((st.okIn || st.failIn) && !back.entered) {
          back.entered = true;
          grew = true;
        }
        if (st.savedIn && !back.savedIn) {
          back.savedIn = true;
          grew = true;
        }
        if (st.prevIn && !back.prevIn) {
          back.prevIn = true;
          grew = true;
        }
      }
    }
    return grew;
  };
  for (let pass = 0; pass <= maxTrackedDirs; pass++) {
    if (!propagate()) break;
    if (pass === maxTrackedDirs) throw new Error("too many directory changes");
  }
  const basesFor = (index: number) => [...commandBases[index]!];
  if (commands.some((command, index) => writesLedger(command, shadowed) || basesFor(index).some((base) => writesLedgerAt(command, base, home, state, shadowed, globOpts)))) return commandReason;
  if (commands.some((command) => (expandsLedgerCall(command, globOpts) && expandsLedgerCall(command, globOpts, true)) || (depth > 0 && dynamicName(command)))) return commandReason;
  let flatIndex = 0;
  for (const pipeline of pipelines) {
    for (let index = 0; index < pipeline.length; index++, flatIndex++) {
      const piped = pipedShellRisk(pipeline, index, basesFor(flatIndex), home, depth, inherited, pipeDepth);
      if (piped) return piped;
      const risk = remoteRisk(pipeline, index, home, depth, inherited);
      if (risk) return risk;
    }
  }
  const scopeInState = (index: number) => commandEntered[index]!;
  const commandInState = (command: Command, index: number) =>
    scopeInState(index) || (command.chdir !== undefined && basesFor(index).some((base) => pointsIntoState(command.chdir!, base, home, state)));
  if (commands.some((command, index) => (runsSomething(command, shadowed) && commandInState(command, index)) || (writesRelativeFile(command) && scopeInState(index)))) return commandReason;
  return commands.flatMap((command, index) => basesFor(index).map((base) => shellPatchRisk(command, base, home, state))).find(Boolean);
}

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);

const sharedBranch = "hedge-decisions";

function unquotedText(program: string) {
  let out = "";
  for (let i = 0; i < program.length; i++) {
    const decoded = program.startsWith("$'", i) ? decodeAnsiC(program, i) : undefined;
    if (decoded) {
      out += decoded.text;
      i = decoded.end;
    } else if (!`"'\\`.includes(program[i]!)) out += program[i];
  }
  return out;
}

function namesSharedLedger(words: string) {
  if (!words.includes(sharedBranch)) return false;
  return (/\bgit\b/.test(words) && /\bpush\b/.test(words)) || (/\bgh\b/.test(words) && /\bapi\b/.test(words));
}

function touchesSharedLedger(program: string) {
  return [program, program.replace(/\\\r?\n/g, "")].some((text) => namesSharedLedger(unquotedText(text)));
}

// GNU sed can take options after its file operands. Accept only a standalone
// print command with literal paths that cannot turn into more options.
const sedPrint = /^sed[ \t]+-n[ \t]+(['"]?)\d+(?:,\d+)?p\1(?:[ \t]+(?:~\/)?[\w./][\w./-]*)+$/;

export function ledgerCallRisk({ tool_name, tool_input, cwd = "/" }: ToolCall, home: string): string | undefined {
  if (shellTools.has(tool_name)) {
    const program = shellCommand(tool_input);
    if (!program) return unreadableReason;
    if (touchesSharedLedger(program)) return commandReason;
    if (sedPrint.test(program.trim())) return undefined;
    try {
      const workdir = text(tool_input.workdir);
      return shellRisk(program, cwd, home)
        ?? (workdir && workdir !== cwd ? shellRisk(program, located(workdir, cwd, home), home) : undefined);
    } catch (error) {
      return uncheckedReason(error);
    }
  }
  if (patchTools.has(tool_name)) {
    const patch = text(tool_input.command);
    if (!patch) return unreadableReason;
    try {
      return patchRisk(patch, cwd, home, newResolveState());
    } catch (error) {
      return uncheckedReason(error);
    }
  }
  const field = editPathField[tool_name];
  if (!field) return undefined;
  const path = text(tool_input[field]);
  if (!path) return unreadableReason;
  const full = path.replace(/^~(?=\/|$)/, home);
  return overPathLimit(full) || isLedgerPath(compact(joined(cwd, full)), home, newResolveState()) ? editReason : undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function readToolCall(input: string): ToolCall | undefined {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || typeof value.tool_name !== "string") return undefined;
  const toolInput = value.tool_input ?? {};
  if (!isRecord(toolInput)) return undefined;
  return { tool_name: value.tool_name, tool_input: toolInput, ...(typeof value.cwd === "string" ? { cwd: value.cwd } : {}) };
}

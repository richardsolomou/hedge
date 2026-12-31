import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fold, keepOpenChoice, latestHold, mergeCardChoice, overrideChoice, gateOverride, parseEvents, type DecisionState, type Env, type LedgerEvent } from "../../pull-requests/lib/decision-ledger.ts";
import { decisionLedger } from "../../pull-requests/lib/decision-store.ts";
import { roundQuestion, type GateResult } from "../../pull-requests/lib/proof.ts";
import { NoMode, t3Threads, type Mode, type ReadThreads, type T3Clock } from "../../pull-requests/lib/mode.ts";
import { normalized, t3ThreadWords } from "../../pull-requests/lib/proof-answers.ts";
import { answeredCap } from "../../base/lib/t3/index.ts";
import { isRoundCardFor, namedPrs, onePr } from "../../pull-requests/lib/pr-card.ts";
import { agentGap, cardLayers, mergeCardOf, directNeed, mergePrompt, typedMergeStep, exactQuestion, gateCommand, githubApi, githubGateIO, isExempt, heldGaps, heldName, inRepository, keptOpen, latestPassed, layersOf, overrideIn, sharedResults, tooLongLayer, type GateIO, type HeldLayer, type Layer, type Pull } from "../../pull-requests/lib/merge-card-question.ts";
import { endpointOf, fieldName, ghGroups, inOrder, parseGh, values, type Gh } from "./gh.ts";
import { aliasesIn, githubSlug, operandsOf, stackArgs } from "./git.ts";
import { commandsIn, shellRefusal, shellTools, type Command, type Scope } from "../../base/lib/shell-words.ts";

export type { GateIO, Grants, Pull } from "../../pull-requests/lib/merge-card-question.ts";
export { exemptList, isExempt } from "../../pull-requests/lib/merge-card-question.ts";

export type MergeTarget = { repository: string; pr: number; via: string; compound?: true; direct?: { head?: string; refusal?: string } };
export type MergeIntent = { targets: MergeTarget[]; exempt?: MergeTarget[]; refusal?: string; unreadOnly?: true };

const enqueueLine = /(?:^|\n)[ \t]*\/trunk[ \t]+merge\b/i;
const mentionsEnqueue = /\/trunk\s+merge\b/i;
const graphqlMerge = /\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch)\b/i;
const restMerge = /\/pulls\/[^/\s]+\/merge\b/i;

const oneShape = "`gh pr comment <number> --repo <owner>/<repo> --body '/trunk merge'`";
export const cliReason = `Hedge blocked this command: an agent enters the Trunk merge queue only with ${oneShape}, which the merge gate checks. Use that form.`;
export const graphqlReason = `Hedge blocked this call: a GraphQL merge, auto-merge, enqueue, or comment that posts \`/trunk merge\` skips the merge gate, and a query read from piped input or an unreadable file, a query built from a shell variable or substitution, or a variable built that way for a mutation that posts a comment or review, may be one. Write the query as literal text and pass run-time values as its variables, such as \`-F n="$n"\`. A mutation that posts a comment or review takes only literal variables, such as a body file by its literal path, \`-F b=@body.md\`, written in a call of its own. Enqueue with ${oneShape}, or merge with \`gh pr merge <number> --repo <owner>/<repo>\`.`;
export const encodedEndpointReason = "Hedge blocked this call: its GitHub API endpoint holds a percent-encoded `/` or `\\`, such as `%2F`, so the merge gate cannot tell which route it writes to. Write the endpoint path with plain `/`.";
export const rawReason = `Hedge blocked this command: it merges a PR or posts \`/trunk merge\` straight to the GitHub API, or sends GitHub a payload the merge gate cannot read, which skips the merge gate. Enqueue with ${oneShape}.`;
export const otherEndpointReason = `Hedge blocked this call: it writes \`/trunk merge\` somewhere other than a new PR comment, such as an edited comment or a review. Enqueue with ${oneShape}.`;
export const unreadPayloadReason = "Hedge blocked this call: the merge gate cannot read what it sends, such as a body built from a shell variable or substitution, a file that this command writes before the call, or a path it cannot open, so it cannot tell whether the call posts `/trunk merge`. Give the body as literal text or by its literal file path, and write a file in one call, then send it with a call of its own.";
export const splitStringReason = "Hedge blocked this command: `env -S` runs a command line that the merge gate cannot read. Write the gh, trunk, or curl command out as its own words.";
export const ghConfigReason = "Hedge blocked this command: the merge gate cannot read gh's config.yml with its strict reader, so it cannot tell which gh aliases run, and it refuses every gh call until it can. Write each alias as a plain `name: expansion` line under one top-level `aliases:` key, without quotes around the name.";
export const runTimeNameReason = "Hedge blocked this command: it names a gh merge or a merge endpoint and runs a command whose name is built at run time, such as from a variable, `eval`, a substitution, `\"$@\"`, a function defined in the same call or `bash -c` with `$0`, so the merge gate cannot see what it runs. Write the gh command out as its own words.";
export const shellAliasReason = "Hedge blocked this command: it runs a gh alias that the merge gate cannot read, a shell alias or one with arguments. Write the gh command out.";
const unreadVia = " (unread body)";
export const unreadBodyNote = "The merge gate could not read the body of this comment, such as a piped body, a body built from a shell variable or substitution, or a file named by a shell variable, so it checks the comment as a `/trunk merge` enqueue. If the comment does not post `/trunk merge`, give the body by its literal file path or as literal text, and it posts without this check.";
export const strictMergeReason = "Hedge blocked this merge: an agent merges only with `gh pr merge <number> --repo <owner>/<repo> --squash --match-head-commit <full head sha>`, with `--merge` or `--rebase` in place of `--squash` where the repository needs it, or the PR URL in place of the number and `--repo`, and no other flag or word but `--disable-auto`: no `--auto`, `--admin` or `--delete-branch`, so GitHub merges only the head the merge gate checked, and no `--body`, `--body-file`, `--subject` or `--author-email`, so no text the gate did not check goes into the merge commit. "
  + "The REST merge endpoint needs the full head sha as `-f sha=<full head sha>`, without `--input` and with no shell expansion in the call, and a GitHub MCP merge only as the GitHub server's `merge_pull_request` with the full head as `expectedHeadSha`. T3's merge tool merges one PR at its full `expectedHeadSha`, without `auto` or `stack`. Use one of those forms.";
export const batchReason = "Hedge blocked this command: it writes a decision with `hedge decision record`, `void` or `reverse`, or runs `hedge proof gate`, and merges or enqueues in the same call, but the merge gate reads the ledger once, before the call runs, and a pipe, `;` or `||` can hide a failed gate. Write the decision or run the gate in one call, check that it exits 0, then merge in a call of its own.";
export const stackMergeReason = "Hedge blocked this command: `gh stack merge` merges a whole stack, and the merge gate checks one PR at a time. Merge each PR on its own with `gh pr merge <number> --repo <owner>/<repo> --squash --match-head-commit <full head sha>`.";
export const heavyReason = "Hedge blocked this command: `hedge heavy --` runs builds and tests. A merge, a `/trunk merge` enqueue, or `hedge decision void` or `reverse` inside it skips the checks those calls get on their own. Run it on its own.";
const fullSha = /^[0-9a-f]{40}$/;
const strictMergeFlags = new Set(["-R", "--repo", "-m", "--merge", "-s", "--squash", "-r", "--rebase", "--match-head-commit", "--disable-auto"]);
const directMerge = (head: string | undefined, loose: boolean) => ({ ...head === undefined ? {} : { head }, ...loose || !fullSha.test(head ?? "") ? { refusal: strictMergeReason } : {} });
const unnamedReason = (what: string) => `Hedge blocked this command: it ${what} without naming the PR, so the merge gate cannot check it. Name the PR by number and repository: ${oneShape}.`;

export type IntentIO = {
  readText: (path: string) => string | undefined;
  checkoutRepo: (cwd: string) => string | undefined;
  ghRepo?: string;
  aliases?: () => Record<string, string> | undefined;
};

const ghConfig = () => join(process.env.GH_CONFIG_DIR || (process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, "gh") : join(homedir(), ".config/gh")), "config.yml");

export function ghAliases(config = ghConfig()): Record<string, string> | undefined {
  if (!isAbsolute(config)) return undefined;
  let text: string;
  try { text = readFileSync(config, "utf8"); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? {} : undefined; }
  const aliases = aliasesIn(text);
  return aliases && Object.values(aliases).every((alias) => typeof alias === "string") ? aliases as Record<string, string> : undefined;
}

/** The repository gh picks in a checkout from its remotes: the one `gh repo set-default` resolved, or the only GitHub remote. More than one without a default is no answer, so the PR must be named with its repository. */
export function ghBaseRepo(remoteConfig: string): string | undefined {
  const remotes = new Map<string, { url?: string; resolved?: string }>();
  for (const line of remoteConfig.split("\n")) {
    const entry = line.match(/^remote\.(.+)\.(url|gh-resolved) (.+)$/);
    if (!entry) continue;
    const remote = remotes.get(entry[1]!) ?? {};
    if (entry[2] === "url") remote.url = entry[3]!.trim(); else remote.resolved = entry[3]!.trim();
    remotes.set(entry[1]!, remote);
  }
  const resolved = [...remotes.values()].find((remote) => remote.resolved);
  if (resolved) return resolved.resolved === "base" ? githubSlug(resolved.url ?? "") : repoSlug.test(resolved.resolved!) ? resolved.resolved : undefined;
  const slugs = new Set([...remotes.values()].flatMap((remote) => githubSlug(remote.url ?? "") ?? []).map((slug) => slug.toLowerCase()));
  return slugs.size === 1 ? [...remotes.values()].map((remote) => githubSlug(remote.url ?? "")).find(Boolean) : undefined;
}

const maxPayload = 1 << 20;

export function readPayload(path: string, afterCheck = () => {}): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const file = fstatSync(fd);
    if (!file.isFile() || file.size > maxPayload) return undefined;
    afterCheck();
    return readFileSync(fd, "utf8");
  } catch { return undefined; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export const realIntentIO: IntentIO = {
  readText: (path) => readPayload(path),
  checkoutRepo: (cwd) => {
    const child = Bun.spawnSync(["git", "-C", cwd, "config", "--get-regexp", "^remote\\..*\\.(url|gh-resolved)$"], { stdout: "pipe", stderr: "ignore" });
    return child.exitCode === 0 ? ghBaseRepo(child.stdout.toString()) : undefined;
  },
  ghRepo: process.env.GH_REPO,
  aliases: () => ghAliases(),
};

const prUrl = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)\/?$/i;
const repoSlug = /^[\w.-]+\/[\w.-]+$/;

function namedPr(gh: Gh, found: Command, cwd: string | undefined, io: IntentIO): { repository: string; pr: number } | undefined {
  const target = gh.operands.find((operand) => !operand.startsWith("-"));
  const url = target?.match(prUrl);
  if (url) return { repository: url[1]!, pr: Number(url[2]) };
  if (!target || !/^\d+$/.test(target)) return undefined;
  const repository = repositoryOf(gh, found, cwd, io);
  return repository ? { repository, pr: Number(target) } : undefined;
}

function repositoryOf(gh: Gh, found: Command, cwd: string | undefined, io: IntentIO) {
  const flagged = values(gh, "-R", "--repo").at(-1);
  const named = flagged ?? found.env.get("GH_REPO") ?? io.ghRepo;
  if (named) return repoSlug.test(named) ? named : named.match(/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1];
  return cwd ? io.checkoutRepo(resolve(cwd, found.chdir ?? ".")) : undefined;
}

const stdinPath = /^(?:-|\/dev\/stdin|\/dev\/fd\/\d+|\/proc\/(?:self|\d+)\/fd\/\d+)$/;
const home = (path: string) => path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;

const builtAtRunTime = /[$`]/;
const runTimeMark = "\u0000";
const isRunTime = (value: string) => value.endsWith(runTimeMark);
const ghPlaceholder = /\{(?:owner|repo|branch)\}|:(?:owner|repo|branch)\b/;
const unreadByTrunk = /^repos\/[\w.-]+\/[\w.-]+\/(?:pulls\/(?:\d+\/comments(?:\/\d+\/replies)?|comments\/\d+)|stacks)$/;
const graphqlCall = /(?<!\w)(?:(?<=(?:^|\})[\s,]*)(mutation|query|subscription)[\s,]+)?([A-Za-z_]\w*)[\s,]*\(/g;
const postingField = (name: string) => (/^(?:add|update|submit)/.test(name) && /Comment|Review/.test(name)) || /^update(?:PullRequest|Issue)$/.test(name);
const lineEnd = (char: string | undefined) => char === "\n" || char === "\r";

function graphqlCode(query: string): string {
  let code = "";
  let index = 0;
  while (index < query.length) {
    if (query[index] === "#") {
      while (index < query.length && !lineEnd(query[index])) index++;
      code += " ";
    } else if (query.startsWith('"""', index)) {
      index += 3;
      while (index < query.length && !query.startsWith('"""', index)) index += query.startsWith('\\"""', index) ? 4 : 1;
      index += 3;
      code += " ";
    } else if (query[index] === '"') {
      index++;
      while (index < query.length && query[index] !== '"' && !lineEnd(query[index])) index += query[index] === "\\" && !lineEnd(query[index + 1]) ? 2 : 1;
      if (query[index] === '"') index++;
      code += " ";
    } else code += query[index++];
  }
  return code;
}

const postsText = (query: string) => [...graphqlCode(query).matchAll(graphqlCall)].some(([, keyword, name]) => !keyword && postingField(name!));
const readAt = (found: Command, cwd: string | undefined, io: IntentIO, path: string) => io.readText(resolve(cwd ?? ".", found.chdir ?? ".", home(path)));

function sentTexts(found: Command, cwd: string | undefined, io: IntentIO, inline: string[], files: string[], built: boolean) {
  const paths = files.map((path) => stdinPath.test(path) ? "-" : path);
  const piped = paths.includes("-") && !found.stdin;
  const read = paths.map((path) => path === "-" ? found.stdin?.body ?? "" : readAt(found, cwd, io, path));
  const texts = [...inline, ...read.filter((text) => text !== undefined)];
  const runTime = built || found.name === "xargs" || (paths.includes("-") && found.stdin?.expands === true);
  return { texts: [...texts, ...texts.flatMap(jsonStrings)], unread: read.includes(undefined) || runTime, missing: read.includes(undefined), built: runTime, dollar: texts.some((text) => builtAtRunTime.test(text)), piped };
}

function runTimeFields(fields: string[], typed: string[], graphql: boolean, bodyFromInput: boolean, readQuery: (path: string) => string | undefined) {
  const built = fields.filter(isRunTime);
  const key = (field: string) => field.replace(/=.*$/s, "");
  const named = (field: string, name: string) => builtAtRunTime.test(key(field)) || fieldName(key(field)).toLowerCase() === name;
  if (bodyFromInput) return false;
  if (!graphql) return built.some((field) => named(field, "body"));
  const queries = fields.filter((field) => key(field) === "query").map((field) => field.slice("query=".length)).map((query) => query.startsWith("@") ? readQuery(query.slice(1)) : query);
  const filled = typed.some((field) => key(field) === "query" && !field.startsWith("query=@") && ghPlaceholder.test(field));
  const quiet = !filled && queries.length > 0 && queries.every((query) => query !== undefined && !postsText(query));
  return built.some((field) => named(field, "query")) || (built.length > 0 && !quiet);
}

function jsonStrings(text: string): string[] {
  if (!/^\s*[{[]/.test(text)) return [];
  try { return strings(JSON.parse(text)); } catch { return []; }
}

type Sent = { texts: string[]; unread: boolean; missing: boolean; built: boolean; dollar: boolean; piped: boolean };
const readsEnqueue = ({ texts, built, dollar }: Sent, raw: string) => texts.some((text) => enqueueLine.test(text)) || ((built || dollar) && mentionsEnqueue.test(raw));
const sendsEnqueue = (sent: Sent, raw: string) => sent.unread || sent.piped || readsEnqueue(sent, raw);
const elsewhere = (sent: Sent, raw: string): MergeIntent => ({ targets: [], refusal: readsEnqueue(sent, raw) ? otherEndpointReason : unreadPayloadReason });

const readOptions = {
  curl: { flags: "sSiILfvk", valued: "HoAwm", long: ["silent", "show-error", "include", "head", "location", "fail", "verbose", "insecure", "compressed"], longValued: ["header", "output", "user-agent", "write-out", "max-time", "connect-timeout"] },
  wget: { flags: "qvNS", valued: "OoUT", long: ["quiet", "verbose", "no-verbose", "server-response"], longValued: ["header", "output-document", "output-file", "user-agent", "timeout"] },
};
const readMethod = /^(?:GET|HEAD)$/i;

function httpWrites(tool: "curl" | "wget", args: string[]): boolean {
  const { flags, valued, long, longValued } = readOptions[tool];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (!arg.startsWith("-") || arg === "-" || (tool === "wget" && arg === "-nv")) continue;
    if (arg.startsWith("--")) {
      const [name = "", value] = arg.slice(2).split(/=(.*)/s);
      if (long.includes(name) && value === undefined) continue;
      if (longValued.includes(name)) { if (value === undefined) index++; continue; }
      if (["request", "method"].includes(name) && readMethod.test(value ?? args[++index] ?? "")) continue;
      return true;
    }
    let at = 1;
    while (at < arg.length && flags.includes(arg[at]!)) at++;
    if (at === arg.length) continue;
    if (valued.includes(arg[at]!)) { if (at === arg.length - 1) index++; continue; }
    if (tool === "curl" && arg[at] === "X" && readMethod.test(arg.slice(at + 1) || args[++index] || "")) continue;
    return true;
  }
  return false;
}

const payloadFiles = (args: string[]) => args.flatMap((arg, index) => {
  const attached = arg.match(/^(?:--data(?:-\w+)?|--json|--form|-F|-d)=?(.+)$/)?.[1] ?? arg.match(/^-T(.+)$/)?.[1];
  const value = /^(?:-d|--data(?:-\w+)?|--json|-F|--form)$/.test(arg) ? args[index + 1] : attached;
  if (/^(?:-T|--upload-file)$/.test(arg)) return args[index + 1] ?? [];
  if (attached !== undefined && arg.startsWith("-T")) return attached;
  return value?.match(/^(?:[^=@]*=)?[@<](.+)$/)?.[1] ?? [];
});

function ghArguments({ name, args }: Command) {
  if (name === "gh") return args;
  return name === "xargs" && args.includes("gh") ? args.slice(args.indexOf("gh") + 1) : undefined;
}

function expandAlias(args: string[], io: IntentIO): string[] | undefined {
  const [first = "", ...rest] = args;
  const aliases = io.aliases ? io.aliases() : {};
  if (!aliases) return undefined;
  const said = `${args.join(" ")} `;
  if (Object.keys(aliases).some((name) => /\s/.test(name) && said.startsWith(`${name.trim().split(/\s+/).join(" ")} `))) return undefined;
  if (ghGroups.has(first) || first.startsWith("-")) return args;
  const alias = aliases[first];
  if (alias === undefined) return args;
  if (alias.startsWith("!") || /\$\d|\$@|['"\\]/.test(alias)) return undefined;
  return [...alias.split(/\s+/).filter(Boolean), ...rest];
}

const mergesStack = (args: string[]) => operandsOf(stackArgs("gh", args) ?? [])[1] === "merge";

function commandIntent(found: Command, raw: string, cwd: string | undefined, io: IntentIO): MergeIntent {
  const name = basename(found.name);
  if (name === "trunk" && found.args.includes("merge")) return { targets: [], refusal: cliReason };
  if (["curl", "wget", "http", "https", "xh"].includes(name)) {
    const payloads = payloadFiles(found.args).map((path) => path === "-" ? found.stdin?.body : io.readText(resolve(cwd ?? ".", found.chdir ?? ".", path)));
    const sent = [...found.args, found.stdin?.body ?? "", ...payloads.filter((text) => text !== undefined)].join("\n");
    const writes = name === "curl" || name === "wget" ? httpWrites(name, found.args) : true;
    const opaque = payloads.includes(undefined) && /github/i.test(raw);
    return writes && (opaque || mentionsEnqueue.test(sent) || graphqlMerge.test(sent) || restMerge.test(sent)) ? { targets: [], refusal: rawReason } : { targets: [] };
  }
  if (mergesStack(name === "gh-stack" ? ["stack", ...found.args] : [])) return { targets: [], refusal: stackMergeReason };
  const written = ghArguments(found);
  if (!written) return { targets: [] };
  if (io.aliases && !io.aliases()) return { targets: [], refusal: ghConfigReason };
  const args = expandAlias(written, io);
  if (!args) return { targets: [], refusal: shellAliasReason };
  if (mergesStack(args)) return { targets: [], refusal: stackMergeReason };
  const gh = parseGh(inOrder(args));
  const offset = found.args.length - written.length;
  const markedArgs = expandAlias(written.map((arg, index) => found.argExpands[offset + index] ? `${arg}${runTimeMark}` : arg), io) ?? [];
  const marked = parseGh(inOrder(markedArgs));
  const unfixed = found.args.some((_, index) => index >= offset && (found.argExpands[index] || found.argSubstitutions[index]?.length || /[*?[{]|^~|=~/.test((found.rawArgs[index] ?? "").replace(/'[^']*'|"(?:[^"\\]|\\.)*"|\\.|\{(?:owner|repo|branch)\}/gs, "x"))));
  const builtBody = () => values(marked, "-b", "--body", "-F", "--body-file").some(isRunTime);
  if ((gh.group === "pr" || gh.group === "issue") && gh.action === "comment") {
    const sent = sentTexts(found, cwd, io, values(gh, "-b", "--body"), values(gh, "-F", "--body-file"), builtBody());
    if (!sendsEnqueue(sent, raw)) return { targets: [] };
    const named = namedPr(gh, found, cwd, io);
    const reads = readsEnqueue(sent, raw);
    const unread = reads ? {} : { unreadOnly: true as const };
    const repos = values(gh, "-R", "--repo");
    const urlRepo = gh.operands.find(arg => !arg.startsWith("-"))?.match(prUrl)?.[1];
    if (urlRepo) repos.push(urlRepo);
    if (new Set(repos.map(repo => repo.toLowerCase().replace(/^github\.com\//, ""))).size > 1) return { targets: [], refusal: cliReason, ...unread };
    if (!named) return { targets: [], refusal: unnamedReason(reads ? "posts `/trunk merge`" : "posts a comment"), ...unread };
    return { targets: [{ ...named, via: `gh ${gh.group} comment${reads ? "" : unreadVia}` }], ...unread };
  }
  if (gh.group === "pr" && gh.action === "review") {
    const sent = sentTexts(found, cwd, io, values(gh, "-b", "--body"), values(gh, "-F", "--body-file"), builtBody());
    return sendsEnqueue(sent, raw) ? elsewhere(sent, raw) : { targets: [] };
  }
  if (gh.group === "pr" && gh.action === "merge") {
    const unlisted = gh.operands.length > 1 || gh.operands.some((operand) => /^\$?-/.test(operand)) || [...gh.flags.keys()].some((flag) => !strictMergeFlags.has(flag));
    if (!unfixed && !unlisted && found.name !== "xargs" && /^(?:|1|t|true)$/i.test(values(gh, "--disable-auto").at(-1) ?? "false")) return { targets: [] };
    const named = namedPr(gh, found, cwd, io);
    if (!named) return { targets: [], refusal: unnamedReason("merges a PR") };
    const byUrl = prUrl.test(gh.operands.find((operand) => !operand.startsWith("-")) ?? "");
    const strategies = parseGh(inOrder(markedArgs.map((arg) => arg.replace(/^--(merge|squash|rebase)(?==|$)/, (_, name: string) => `-${name[0]}`))));
    const methods = ["-m", "-s", "-r"].map((name) => strategies.flags.get(name)?.at(-1)).filter((last) => last !== undefined && !/^(?:false|f|0)$/i.test(last));
    const loose = unfixed || methods.length !== 1 || !(byUrl || values(gh, "-R", "--repo").length) || values(gh, "-R", "--repo").some((repo) => !repo.trim()) || new Set(values(gh, "-R", "--repo")).size > 1 || gh.operands.length !== 1 || unlisted;
    return { targets: [{ ...named, via: "gh pr merge", direct: directMerge(values(marked, "--match-head-commit").at(-1), loose || found.name === "xargs") }] };
  }
  if (gh.group !== "api") return { targets: [] };
  const fields = values(gh, "-f", "--raw-field", "-F", "--field");
  const inline = [...fields, ...fields.map((field) => field.replace(/^[^=]*=/, ""))];
  const fieldFiles = values(gh, "-F", "--field").flatMap((field) => field.match(/^[^=]*=@(.+)$/s)?.[1] ?? []);
  let endpoint = endpointOf(gh).replace(/[?#].*$/s, "").replace(/\/$/, "");
  const sent = sentTexts(found, cwd, io, inline, values(gh, "--input").length > 0 ? values(gh, "--input") : fieldFiles, values(marked, "--input").some(isRunTime) || runTimeFields(values(marked, "-f", "--raw-field", "-F", "--field"), values(marked, "-F", "--field"), endpoint === "graphql", values(gh, "--input").length > 0, (path) => stdinPath.test(path) ? found.stdin?.body : readAt(found, cwd, io, path)));
  if (endpoint === "graphql") return sent.piped || sent.unread || sent.texts.some((text) => mentionsEnqueue.test(text) || graphqlMerge.test(text)) || mentionsEnqueue.test(raw) ? { targets: [], refusal: graphqlReason } : { targets: [] };
  if (/\{owner\}|\{repo\}|:owner|:repo/.test(endpoint)) {
    const [owner, repo] = (repositoryOf(gh, found, cwd, io) ?? "/").split("/");
    endpoint = endpoint.replace(/\{owner\}|:owner/, owner ?? "").replace(/\{repo\}|:repo/, repo ?? "");
  }
  const method = values(parseGh(inOrder(args).map((arg) => arg.replace(/^--method(?==|$)/, "-X"))), "-X").at(-1)?.toUpperCase() ?? (fields.length || values(gh, "--input").length ? "POST" : "GET");
  const namesMerge = [gh.action, ...gh.operands].some((word) => /^(?:https?:\/\/[^/]+\/(?:api\/v3\/)?|\/)?repos\/.+\/pulls\/[^/]+\/merge(?:-async)?\/?$/i.test(word.replace(/[?#].*$/s, "")));
  if (namesMerge && unfixed) return { targets: [], refusal: strictMergeReason };
  if ((method === "GET" || method === "HEAD") && found.name !== "xargs") return { targets: [] };
  if (/%(?:2f|5c)/i.test(endpointOf(gh))) return { targets: [], refusal: encodedEndpointReason };
  const opaque = !unreadByTrunk.test(endpoint) || isRunTime(endpointOf(marked)) || found.name === "xargs";
  const scoped = opaque ? sent : { ...sent, unread: sent.missing, built: false, piped: false };
  const comment = endpoint.match(/^repos\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)\/comments$/);
  const posted = (reads: boolean): MergeIntent => ({ targets: [{ repository: comment![1]!, pr: Number(comment![2]), via: `gh api issues/<n>/comments${reads ? "" : unreadVia}` }], ...reads ? {} : { unreadOnly: true as const } });
  if (comment && method === "POST" && sent.piped) return posted(false);
  const merge = endpoint.match(/^repos\/([\w.-]+\/[\w.-]+)\/pulls\/(\d+)\/merge$/);
  if (!merge && /(?:^|\/)pulls\/[^/]+\/merge(?:-async)?$/i.test(endpoint)) return { targets: [], refusal: strictMergeReason };
  const shas = values(marked, "-f", "--raw-field").flatMap((field) => field.match(/^sha=(.*)$/s)?.[1] ?? []);
  const sha = shas.length === 1 ? shas[0] : undefined;
  if (merge) return { targets: [{ repository: merge[1]!, pr: Number(merge[2]), via: "gh api pulls/<n>/merge", direct: directMerge(sha, values(gh, "--input").length > 0 || found.name === "xargs" || values(gh, "-F", "--field").some((field) => /^sha(?:[=[]|$)/.test(field))) }] };
  if (!sendsEnqueue({ ...scoped, piped: false }, raw)) return { targets: [] };
  if (comment && method === "POST") return posted(readsEnqueue(scoped, raw));
  return elsewhere(scoped, raw);
}

function strings(value: unknown): string[] {
  const found: string[] = [];
  const pending = [value];
  while (pending.length) {
    const next = pending.pop();
    if (typeof next === "string") found.push(next);
    else if (next && typeof next === "object") for (const inner of Object.values(next)) pending.push(inner);
  }
  return found;
}

const reads = /(?:^|_|__)(?:get|list|search|read|fetch)(?:_|$)/i;
const repositoryKeys = ["repository_full_name", "repo_full_name", "full_name", "repository", "nameWithOwner"];
const numberKeys = ["pull_number", "pullNumber", "pr_number", "prNumber", "issue_number", "issueNumber", "number"];

function serverPr({ owner, repo, pullNumber }: Record<string, unknown>): { repository: string; pr: number } | undefined {
  if (typeof owner !== "string" || typeof repo !== "string" || !/^\d+$/.test(typeof pullNumber === "number" || typeof pullNumber === "string" ? String(pullNumber) : "")) return undefined;
  return repoSlug.test(`${owner}/${repo}`) ? { repository: `${owner}/${repo}`, pr: Number(pullNumber) } : undefined;
}

function mcpPr(input: Record<string, unknown>): { repository: string; pr: number } | undefined {
  const full = repositoryKeys.map((key) => input[key]).find((value): value is string => typeof value === "string" && repoSlug.test(value));
  const repository = full ?? (typeof input.owner === "string" && typeof input.repo === "string" ? `${input.owner}/${input.repo}` : undefined);
  const number = numberKeys.map((key) => input[key]).find((value) => /^\d+$/.test(String(value ?? "")));
  return repository && repoSlug.test(repository) && number !== undefined ? { repository, pr: Number(number) } : undefined;
}

const t3Tool = /^mcp__t3[-_]code__/;
const t3Repository = (value: unknown): value is string => typeof value === "string" && repoSlug.test(value);
const t3Number = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function t3Pr(input: Record<string, unknown>): { repository: string; pr: number } | undefined {
  const { repository, number } = input;
  return t3Repository(repository) && t3Number(number) ? { repository, pr: number } : undefined;
}

const trimmed = (value: unknown) => typeof value === "string" ? [value.trim()] : [];

function t3Posts(name: string, input: Record<string, unknown>): string[] {
  if (name === "pull_request_respond") return trimmed(input.body);
  if (name !== "pull_request_review") return [];
  const comments = Array.isArray(input.comments) ? input.comments as unknown[] : [];
  return [...typeof input.body === "string" ? [input.body] : [], ...comments.flatMap((comment) => trimmed((comment as { body?: unknown } | null)?.body))];
}

function mcpIntent(tool: string, input: Record<string, unknown>): MergeIntent {
  const name = tool.replace(/^mcp__.*?__/, "");
  if (reads.test(name)) return { targets: [] };
  const merges = /merge/i.test(name) && !/disable|update_pull_request_branch/i.test(name);
  const t3 = t3Tool.test(tool);
  const writesComment = t3 || /comment|review/i.test(name);
  const sent = () => t3 ? t3Posts(name, input) : strings(input);
  if (!merges && !(writesComment && sent().some((text) => enqueueLine.test(text)))) return { targets: [] };
  if (!merges && (/review/i.test(name) || input.reviewThreadId != null)) return { targets: [], refusal: otherEndpointReason };
  const named = t3 ? t3Pr(input) : name === "merge_pull_request" ? serverPr(input) : mcpPr(input);
  if (!named && t3 && name === "pull_request_merge") {
    const fields = [
      ...t3Repository(input.repository) ? [] : ["`repository` (owner/repo)"],
      ...t3Number(input.number) ? [] : ["`number` (positive integer)"],
    ].join(" and ");
    return { targets: [], refusal: `Hedge blocked this merge: missing or invalid T3 target fields ${fields}.` };
  }
  if (!named) return { targets: [], refusal: unnamedReason(merges ? "merges a PR" : "posts `/trunk merge`") };
  if (!merges) return { targets: [{ ...named, via: `${tool} comment` }] };
  const head = t3 || name === "merge_pull_request" ? input.expectedHeadSha : undefined;
  return { targets: [{ ...named, via: tool, direct: directMerge(typeof head === "string" ? head : undefined, t3 && ["auto", "stack"].some((key) => key in input && input[key] !== false)) }] };
}

const hedgeCommand = (name: string) => new RegExp(`(?:^|/)${name}(?:\\.[cm]?[jt]s)?$`);
const runsHedge = (command: RegExp, verbs: RegExp) => (found: Command) => [found.name, ...found.args].some((word, index, words) => {
  const next = words[index + 1] ?? "";
  return (command.test(word) && (verbs.test(next) || /[$`*?[{~]/.test(next))) || (/[$`*?[{~]/.test(word) && verbs.test(next));
});
const decides = (verbs: RegExp) => runsHedge(hedgeCommand("decision"), verbs);
const writesDecision = decides(/^(?:record|void|reverse)$/);
const runsGate = runsHedge(hedgeCommand("proof"), /^gate$/);
const runsAround = (found: Command) => decides(/^(?:void|reverse)$/)(found) || [found.name, ...found.args].some((word) => /[$`]/.test(found.name) && /^(?:merge|void|reverse)$/.test(word));

const namesMergeIn = (command: string) => (/\bgh\b/.test(command) && /\bmerge\b/i.test(command)) || /pulls\/[^/\s]+\/merge/i.test(command) || graphqlMerge.test(command) || restMerge.test(command);
const builtName = (found: Command) => /[$`]/.test(found.name) || (["eval", "source", "."].includes(basename(found.name)) && found.rawArgs.some((arg) => /[$`]/.test(arg)))
  || (/^(?:ba|da|k|z)?sh$/.test(basename(found.name)) && found.args.some((arg) => /\$(?:0|@|\{0|\{@)/.test(arg)));
const wordsOf = (found: Command) => [found.name, ...found.rawPrefix, ...found.rawArgs, ...found.args, ...found.env.values(), ...found.substitutions];
const definesFunction = /(?:^|[\s;&|(){}])(?:function\s+[\w.:-]+|[\w.:-]+\s*\(\s*\))/;
const startsBuilt = /(?:^|[;&|(){}\n])\s*(?:\w+=\S*\s+)*(?:\$|`|"\$)/;

export type ToolCall = { tool_name?: string; tool_input?: Record<string, unknown>; cwd?: string };

/** What a tool call would enqueue in the Trunk merge queue or merge; targets in exempt repositories skip the gate pass and keep only the hold on gaps an agent accepted. */
export function mergeIntent(call: ToolCall, command: string, exempt: string[], io: IntentIO = realIntentIO): MergeIntent {
  const tool = call.tool_name ?? "";
  let intent: MergeIntent = { targets: [] };
  if (shellTools.has(tool)) {
    if (!command) return intent;
    const refused = shellRefusal(command);
    if (refused) return { targets: [], refusal: refused };
    if (/(?:^|[\s;&|(/])env\b[^\n;&|]*\s(?:-[a-zA-Z]*S|--split-string)/.test(command) && /\b(?:gh|trunk|curl|wget)\b/.test(command)) return { targets: [], refusal: splitStringReason };
    let commands: Command[];
    try { commands = commandsIn(command); }
    catch { return mentionsEnqueue.test(command) || graphqlMerge.test(command) || restMerge.test(command) ? { targets: [], refusal: rawReason } : intent; }
    const compound = commands.length > 1;
    const mayEdit = commands.slice(0, -1).some((step) => step.writes.length || !["printf", "echo", "cd"].includes(step.name));
    const payload = mayEdit ? { ...io, readText: () => undefined } : io;
    const dirs = new Map<Scope, string[]>();
    const cwdIn = (scope: Scope | undefined): string | undefined => scope === undefined ? call.cwd : dirs.get(scope)?.at(-1) ?? cwdIn(scope.parent);
    let parts = 0;
    let unreadParts = 0;
    for (const found of commands) {
      const name = basename(found.name);
      if (name === "cd" || name === "pushd" || name === "popd") {
        const stack = dirs.get(found.scope) ?? [cwdIn(found.scope) ?? "."];
        const to = found.args.find((arg) => !arg.startsWith("-") && !arg.startsWith("+"));
        if (name === "popd") { if (stack.length > 1) stack.pop(); }
        else if (name === "pushd") stack.push(resolve(stack.at(-1)!, home(to ?? "~")));
        else stack.splice(-1, 1, resolve(stack.at(-1)!, home(to ?? "~")));
        dirs.set(found.scope, stack);
        continue;
      }
      const read = commandIntent(found, command, cwdIn(found.scope), payload);
      const one = found.heavy && (read.targets.length || read.refusal || runsAround(found)) ? { targets: [], refusal: heavyReason } : read;
      if (one.targets.length || one.refusal) { parts++; if (one.unreadOnly) unreadParts++; }
      intent = { targets: [...intent.targets, ...one.targets], refusal: intent.refusal ?? one.refusal };
    }
    if (compound) for (const target of intent.targets) if (!target.direct) target.compound = true;
    if (parts > 0 && parts === unreadParts) intent.unreadOnly = true;
    if ((intent.targets.some((target) => target.direct) && commands.some(writesDecision)) || (intent.targets.length > 0 && commands.some(runsGate))) return { targets: [], refusal: batchReason, ...intent.unreadOnly ? { unreadOnly: true } : {} };
    if (!intent.refusal && (commands.some(builtName) || definesFunction.test(command) || startsBuilt.test(command)) && namesMergeIn([...new Set(commands.flatMap(wordsOf))].join(" "))) return { targets: [], refusal: runTimeNameReason };
  } else if (/github/i.test(tool) || t3Tool.test(tool)) intent = mcpIntent(tool, call.tool_input ?? {});
  const skipping = intent.targets.filter((target) => isExempt(target.repository, exempt));
  return { ...intent, targets: intent.targets.filter((target) => !skipping.includes(target)), ...skipping.length ? { exempt: skipping } : {} };
}

export async function consentRisk(targets: MergeTarget[], gate: GateIO, person: string, slack: boolean, known?: LedgerEvent[]): Promise<string | undefined> {
  const io = { ...gate, pull: once(gate.pull), fromSlack: async () => slack };
  const events = known ?? await io.ledger();
  const decisions = fold(events);
  for (const target of targets) {
    if (target.compound) return "Hedge blocked this enqueue. Submit the queue command on its own so the head and the comment cannot change within the call.";
    if (target.direct?.refusal) return target.direct.refusal;
    const pull = await io.pull(target.repository, target.pr);
    if (!pull && !target.direct && await io.isIssue(target.repository, target.pr)) continue;
    if (!pull?.open) return `Hedge blocked this merge: cannot confirm an open PR for ${target.repository}#${target.pr}.`;
    const layers = target.direct ? [target] : (await layersOf(target, io)).reverse();
    for (const layer of layers) {
      const current = await io.pull(layer.repository, layer.pr);
      const refusal = await directRisk({ ...target, pr: layer.pr }, current!, io, events, decisions, person, false, !slack);
      if (refusal) return refusal;
    }
  }
}

async function directRisk(target: MergeTarget, pull: Pull, io: GateIO, events: LedgerEvent[], decisions: DecisionState[], person: string, gated: boolean, holdsOnly = false): Promise<string | undefined> {
  const layer = { repository: target.repository, pr: target.pr, head: pull.head, base: pull.base };
  const ref = `${target.repository}#${target.pr}`;
  const record = `\`hedge decision record --mark 👤 --class merge --pr ${ref} --condition '${pull.head}: merge card'\``;
  const card = `If ${person} already answered the merge card for ${ref} at ${pull.head} in this thread, record that answer with ${record} and merge again; never ask them twice. Otherwise ask them on a merge card with the question "${mergePrompt(layer, pull.head)}", with the PR as owner/repo#n, a Markdown link or its URL, and the options "${mergeCardChoice}" and "${keepOpenChoice}", and record their answer, either one, with ${record}.`;
  if (target.direct?.head !== undefined && target.direct.head !== pull.head) return `Hedge blocked this merge: the merge names the head ${target.direct.head}, but ${ref} is at ${pull.head} on GitHub, the head the merge gate checked. Check that head, then name it.`;
  if (holdsOnly && !latestHold(decisions, layer)) return undefined;
  if (!io.thread) return `Hedge blocked this merge: T3CODE_THREAD_ID is not set, so the merge gate cannot tell which thread merges, or which grant or merge card counts. Merge from a T3 thread, or ask ${person} to merge.`;
  const need = await directNeed(layer, pull, io, events, decisions, gated);
  if (!need.card) return undefined;
  if (need.why === "unread-hold") return `Hedge blocked this merge: ${person}'s "${keepOpenChoice}" for ${ref} (${need.hold}) has a time the hook cannot read, so no merge card counts as newer. Fix its time in the decision ledger, then ask again. ${card}`;
  if (need.why === "kept") return `Hedge blocked this merge: ${person} chose "${keepOpenChoice}" for ${ref} (${need.hold}). Only their newer "${mergeCardChoice}" on a merge card at its head, asked in this thread, or a newer merge command they typed here lifts that. ${typedMergeStep(person, layer)} ${card}`;
  if (need.why === "slack") return `Hedge blocked this merge: Slack started this thread or an ancestor. Even in mode full, a Slack message cannot approve a merge or enqueue. ${card}`;
  if (need.why === "dream") return `Hedge blocked this merge: ${ref} is a dream PR, with a dream/ or deep/ branch or a dream or deep-dream label. It merges only on ${person}'s "${mergeCardChoice}" at its head or their typed merge command in this thread, or in a thread ${person} granted mode full itself, not by inheritance or a default. ${typedMergeStep(person, layer)} ${card}`;
  return `Hedge blocked this merge: ${ref} needs ${person}'s word. This thread runs in mode ${need.mode}${need.grants.granted ? "" : ` (${need.grants.repository.from})`}. An agent merges on its own only in a thread granted mode full, or in mode auto or full in a repository with its own grant at mode full, not the grant for *, when the GitHub login of this machine opened the PR and it is no dream PR. ${typedMergeStep(person, layer)} ${card}`;
}

const heldLayer = (decisions: DecisionState[], layer: Layer, gaps: string[]) => gaps.length ? [`${layer.repository}#${layer.pr} at ${layer.head.slice(0, 12)} (🤖 ${gaps.map((id) => heldName(decisions, id)).join(", ")})`] : [];

const overrideHint = (person: string) => `For an incident fix that cannot wait for the gate, ask ${person} with the question tool, naming the PR and its full head sha, with the options "${overrideChoice}" and "Keep the gate closed", and record the answer `
  + `with \`hedge decision record --mark 👤 --class merge --kind ${gateOverride} --pr <owner/repo#n> --condition '<full head sha>: <incident and why>'\`.`;

const heldReason = (held: string[], person: string) => `Hedge blocked this merge: an agent accepted proof gaps of ${held.join("; ")} itself, so it merges only on ${person}'s word for that head, whatever else lets it merge: own tooling or a standing merge grant. Only a thread that runs in mode full, which ${person} granted with \`hedge mode set full\`, merges it on its own decision. `
  + `Show it on a merge card: ask ${person} with the question tool, with exactly the question \`Merge [<owner/repo>#<n>](https://github.com/<owner/repo>/pull/<n>) at <full head sha>? An agent accepted <each held decision as this message names it, such as d-1a2b3c4d for live-run/prod-shape, joined by commas>.\`, with the options "${mergeCardChoice}" and "${keepOpenChoice}". Record their answer, either one, in this thread with \`hedge decision record --mark 👤 --class merge --pr <owner/repo#n> --condition '<full 40-character head sha>: merge card'\`, and merge again only after "${mergeCardChoice}". The answer lifts only the decisions its question named that way, only in the T3 thread that asked it, and a push leaves it behind; a gate pass at the new head that saw no such gap lifts the hold.`;

const unreadReason = (repositories: string[], why: string) => `Hedge blocked this merge: the decision ledger could not be read (${why}), so no gate pass counts, and the merge gate cannot tell whether an agent accepted a proof gap in ${repositories.join(", ")} itself, and such a gap holds a merge until the person's word. Try again when the ledger can be read.`;

/** Why the call may not go out, or undefined when every open layer of every target passed the gate at its head and none holds a gap an agent accepted without the person's merge word. */
export async function mergeGateRisk(intent: MergeIntent, given: GateIO, person: string): Promise<string | undefined> {
  const direct = [...intent.targets, ...intent.exempt ?? []].filter((target) => target.direct);
  const loose = intent.refusal ?? direct.find((target) => target.direct?.refusal)?.direct?.refusal;
  if (loose) return loose;
  const io = { ...given, pull: once(given.pull), pullFor: once(given.pullFor) };
  let events: LedgerEvent[] | undefined;
  let decisions: DecisionState[] = [];
  let hubError: string | undefined;
  const missing: string[] = [];
  const held: string[] = [];
  const modeOf = async (repository: string): Promise<Mode> => io.mode ? io.mode(repository, events ?? []) : "supervised";
  const hold = (results: GateResult[], layer: Layer, mode: Mode) => {
    if (mode !== "full") held.push(...heldLayer(decisions, layer, heldGaps(results, decisions, layer, io.thread)));
  };
  const readLedger = async () => {
    if (events !== undefined || hubError !== undefined) return;
    try { events = await io.ledger(); decisions = fold(events); } catch (error) { hubError = (error as Error).message; }
  };
  const resultsAt = (layer: Layer) => events ? sharedResults(events, layer) : [];
  try {
    for (const target of intent.targets) {
      for (const layer of await layersOf(target, io)) {
        await readLedger();
        if (hubError !== undefined) return unreadReason([...new Set(intent.targets.map((one) => one.repository))], hubError);
        const results = resultsAt(layer);
        const mode = await modeOf(layer.repository);
        if (overrideIn(decisions, layer) || latestPassed(results, mode !== "supervised")) { hold(results, layer, mode); continue; }
        const top = layer.pr === target.pr ? "" : ` (a lower layer of ${target.repository}#${target.pr})`;
        missing.push(`${layer.repository}#${layer.pr}${top} at ${layer.head.slice(0, 12)}: run \`${gateCommand(layer)}\``);
      }
    }
    for (const target of intent.exempt ?? []) {
      await readLedger();
      if (hubError !== undefined) return unreadReason([...new Set((intent.exempt ?? []).map((one) => one.repository))], hubError);
      if (!decisions.some((decision) => agentGap(decision) && inRepository(decision, target.repository))) continue;
      for (const layer of await layersOf(target, io)) hold(resultsAt(layer), layer, await modeOf(layer.repository));
    }
    if (!missing.length && !held.length) {
      const queued = [...intent.targets, ...intent.exempt ?? []].filter((target) => !target.direct);
      if (queued.length && await io.fromSlack?.()) {
        const refusal = await consentRisk(queued, io, person, true, events);
        if (refusal) return refusal;
      }
    }
    if (!missing.length && !held.length) for (const target of direct) {
      await readLedger();
      if (hubError !== undefined) return unreadReason([target.repository], hubError);
      const pull = await io.pull(target.repository, target.pr);
      if (!pull?.open) return `Hedge blocked this merge: ${target.repository}#${target.pr} is not an open PR on GitHub.`;
      const refusal = await directRisk(target, pull, io, events ?? [], decisions, person, !intent.exempt?.includes(target));
      if (refusal) return refusal;
    }
  } catch (error) {
    if (error instanceof NoMode) return `Hedge blocked this merge: ${error.message}.`;
    return `Hedge blocked this merge: the merge gate could not check it (${(error as Error).message}). A merge needs a \`hedge proof gate\` pass at each PR's head on GitHub; try again when GitHub answers.`;
  }
  if (hubError !== undefined) return unreadReason([...new Set(intent.targets.map((target) => target.repository))], hubError);
  if (!missing.length) return held.length ? heldReason(held, person) : undefined;
  return `Hedge blocked this merge: \`hedge proof gate\` has not passed at the head of ${missing.join("; ")}. A missing proof store, a pass at an older head, a pass recorded against another base, such as before a stacked PR retargeted, or a pass that a later failed run at the same head replaced does not count, nor a pass from while the mode let the agent decide alone, auto or full, once it is supervised again. `
    + `Run the gate on each head until it exits 0, then enqueue again. ${overrideHint(person)}`;
}

export type CardAsk = { question: string; options: string[]; multiSelect: boolean };
export type CardCheck = { refusal?: string; unchecked?: string };

const recorded = (choice: string) => [choice, `${choice} (Recommended)`].map(normalized);
const offers = (ask: CardAsk, choice: string) => ask.options.some((label) => recorded(choice).includes(normalized(label)));
export const isCardAsk = (ask: CardAsk) => offers(ask, mergeCardChoice) && offers(ask, keepOpenChoice);
const choicesFit = (ask: CardAsk) => !ask.multiSelect && ask.options.length === 2;

const cardTemplate = `Merge [<owner/repo>#<n>](https://github.com/<owner/repo>/pull/<n>) at <full head sha>?`;
const choicesText = `two single-select options, "${mergeCardChoice}" and "${keepOpenChoice}"`;

async function checkCard(ask: CardAsk, io: GateIO, exempt: string[], person: string, off?: string): Promise<CardCheck> {
  const ref = onePr(ask.question);
  if (!ref) return { refusal: `Hedge blocked this merge card: its question ${namedPrs(ask.question).length ? "names more than one PR" : "names no PR"}, and a merge card names exactly one, as owner/repo#n, a Markdown link or its URL. Run \`hedge proof gate\` at the PR's head; the merge hook's refusal names the question. A merge card asks \`${cardTemplate}\`, followed by " An agent accepted <each held decision>." when the hook names held decisions, with ${choicesText}.` };
  const pull = await io.pull(ref.repository, ref.pr);
  if (!pull) return { unchecked: `GitHub shows this machine no PR ${ref.repository}#${ref.pr}` };
  if (!pull.open) return { refusal: `Hedge blocked this merge card: ${ref.repository}#${ref.pr} is not an open PR on GitHub, so the merge hook would refuse its merge. Name the open PR to merge.` };
  const events = await io.ledger();
  const decisions = fold(events);
  const layered = ref.repository.toLowerCase() === off
    ? { top: { ...ref, head: pull.head, base: pull.base }, gaps: [], lower: [], ungated: [] }
    : await cardLayers(ref, io, events, decisions, (repository) => isExempt(repository, exempt));
  const { top, gaps, lower } = layered;
  const ungated = layered.ungated.map((layer) => `\`${gateCommand(layer)}\``);
  const name = `${top.repository}#${top.pr}`;
  const card = mergeCardOf(ask.question, top, top.head);
  const sameGaps = (a: string[] | undefined, b: string[]) => a !== undefined && a.toSorted().join() === b.toSorted().join();
  const onlyItsGapsHold = card !== undefined && card.gapKinds.length > 0 && layered.ungated.length === 1 && layered.ungated[0]!.pr === top.pr && sameGaps(layered.gapCard, card.gapRefs);
  if (ungated.length && !onlyItsGapsHold && (card?.gapRefs.length || layered.gapCard?.length)) return { refusal: "Hedge blocked this merge card: the latest gate does not confirm these gap records or a lower layer is still blocked. Run hedge proof gate again and copy the full question it prints, including any gap record IDs." };
  if (ungated.length && !onlyItsGapsHold) return { refusal: `Hedge blocked this merge card: \`hedge proof gate\` has not passed at the head of ${name} or a layer below it, so the hook cannot tell yet which held decisions the card must name. Run ${ungated.join(", ")} until it exits 0, then ask the card the merge hook names.` };
  const exactFor = (held: HeldLayer) => exactQuestion(decisions, held);
  const exact = exactQuestion(decisions, { layer: top, gaps }, onlyItsGapsHold ? layered.gapCard : undefined);
  const long = tooLongLayer(decisions, layered, io.thread);
  const tooLong = long && exactFor(long);
  if (tooLong) return { refusal: `Hedge blocked this merge card: the exact question "${tooLong.slice(0, 80)}…" is ${tooLong.length} characters, and T3 keeps ${answeredCap}, so the recorded answer would not name every held decision. Clear some held decisions with a gate pass that does not rely on them, then ask again.` };
  const recordFor = ({ repository, pr, head }: Layer) => `\`hedge decision record --mark 👤 --class merge --pr ${repository}#${pr} --condition '${head}: merge card'\``;
  const lowerCard = (held: HeldLayer) => {
    const kept = keptOpen(decisions, held.layer, io.thread);
    const ref = `${held.layer.repository}#${held.layer.pr}`;
    return kept ? `${ref} is held by ${person}'s "${keepOpenChoice}" (${kept}): ask ${person} what should change before you ask its card again` : `ask "${exactFor(held)}" and record it with ${recordFor(held.layer)}`;
  };
  const stack = lower.length ? ` Each lower layer that holds a gap needs its own card, asked alone and recorded before this one: ${lower.toReversed().map(lowerCard).join("; ")}.` : "";
  const named = gaps.map((id) => heldName(decisions, id).toLowerCase()).sort();
  const why = !choicesFit(ask) ? `it does not offer ${choicesText}`
    : !card ? `its question is not the merge question for ${name} at its head ${top.head}`
    : card.gapKinds.length && !onlyItsGapsHold ? `it accepts gaps, and only the card with the gaps that \`hedge proof gate\` prints for ${name} may`
    : card.held.toSorted().join() !== named.join() ? (named.length ? `it must name each held decision as the hook names it, and only those: ${named.join(", ")}` : `it names held decisions, and ${name} holds none`)
    : undefined;
  if (why) {
    return { refusal: `Hedge blocked this merge card, so ${person} sees no card that the merge hook would not count: ${why}. Ask exactly the question "${exact}" with ${choicesText}, and put any context in your message before the card; the PR may also be its URL. Record ${person}'s answer, either one, in this thread with ${recordFor(top)}.${stack}` };
  }
  if (lower.length) return { refusal: `Hedge blocked this merge card: the card for ${name} is right, but the merge hook also holds a lower layer of its stack, so ${person} would be asked again.${stack}` };
  return {};
}

export const isRoundCard = (ask: CardAsk) => normalized(ask.question).startsWith(normalized(roundQuestion));
function roundRepository(ask: CardAsk): string | undefined {
  const ref = onePr(ask.question);
  return ref && isRoundCardFor(ask.question, ref) ? ref.repository : undefined;
}
const roundCardReason = (repository: string, mode: Mode, person: string) => `Hedge blocked this card: this thread runs ${repository} in mode ${mode}, where you decide each review round within the caps that hedge proof review --help prints, and ${person} sees no round card. `
  + "Run the read yourself while the cap allows one. A refusal at the cap is a stop, not a card: revert the unread commit, list its finding under Known issues, and report it. "
  + `Ask this card only right after ${person} asks for another round in a message they type in this thread.`;

const roundCardForm = `Hedge blocked this card: a review-round card names its PR as owner/repo#number, as hedge proof printed it, such as "${roundQuestion} PostHog/hedge#12: <why>", or as a Markdown link with that label, so hedge proof review --override can read the answer. Copy any backticks around the label. Keep the reason in plain ASCII without other issue or PR numbers.`;

async function roundCardCheck(asks: CardAsk[], io: GateIO, person: string): Promise<CardCheck> {
  const rounds = asks.filter(isRoundCard);
  if (!rounds.length) return {};
  if (rounds.some((ask) => !roundRepository(ask))) return { refusal: roundCardForm };
  const events = await io.ledger();
  for (const ask of rounds) {
    const repository = roundRepository(ask)!;
    const mode = io.mode ? await io.mode(repository, events) : "supervised";
    if (mode === "supervised") continue;
    const latest = (await io.words?.() ?? []).at(-1);
    if (latest?.source !== "typed") return { refusal: roundCardReason(repository, mode, person) };
  }
  return {};
}

export async function roundCardRisk(asks: CardAsk[], io: GateIO, person: string, deadline: Promise<void> = cardDeadline()): Promise<CardCheck> {
  const unchecked = { unchecked: "the review-round card could not be checked" };
  const checked = roundCardCheck(asks, io, person).catch(() => unchecked);
  return await Promise.race([checked, deadline.then(() => unchecked)]);
}

const cardDeadlineMs = 8_000;
export const cardDeadline = () => after(cardDeadlineMs);

export async function mergeCardRisk(asks: CardAsk[], given: GateIO, exempt: string[], person: string, deadline: Promise<void> = cardDeadline(), off?: string): Promise<CardCheck> {
  let events: Promise<LedgerEvent[]> | undefined;
  const io = { ...given, pull: once(given.pull), ledger: () => events ??= given.ledger() };
  const refusals: string[] = [];
  const unchecked: string[] = [];
  const cards = asks.filter(isCardAsk);
  const check = async (ask: CardAsk) => {
    try {
      const found = await checkCard(ask, io, exempt, person, off);
      if (found.refusal) refusals.push(found.refusal);
      if (found.unchecked) unchecked.push(found.unchecked);
    } catch { unchecked.push("a read of the hub, GitHub or T3 failed"); }
  };
  if (!await Promise.race([Promise.all(cards.map(check)).then(() => true), deadline.then(() => false)])) unchecked.push("the check did not finish in time");
  return { ...refusals.length ? { refusal: refusals.join(" ") } : {}, ...unchecked.length ? { unchecked: unchecked.join("; ") } : {} };
}

function once<K extends number | string, R>(read: (repository: string, pr: K) => Promise<R>) {
  const reads = new Map<string, Promise<R>>();
  return (repository: string, pr: K) => {
    const key = `${repository.toLowerCase()}#${pr}`;
    if (!reads.has(key)) reads.set(key, read(repository, pr));
    return reads.get(key)!;
  };
}

export const unreadBody = (intent: MergeIntent) => intent.unreadOnly === true;

export const mergeGateDeadlineMs = 15_000;
const after = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms).unref(); });
const deadlineReason = "Hedge blocked this merge: the merge gate could not read GitHub and the decision ledger in time. Try again; a merge needs a `hedge proof gate` pass at each PR's head.";

/** The check's answer, or a refusal when it fails or runs past the deadline: the hook must answer before its host's timeout lets the call through. */
export async function beforeDeadline(check: () => Promise<string | undefined>, deadline: Promise<void> = after(mergeGateDeadlineMs), now = Date.now, endsAt = now() + mergeGateDeadlineMs): Promise<string | undefined> {
  try {
    const answer = await Promise.race([check(), deadline.then(() => deadlineReason)]);
    return now() > endsAt ? deadlineReason : answer;
  }
  catch (error) { return `Hedge blocked this merge: the merge gate failed (${(error as Error).message}).`; }
}

const mergeSyncMs = 8_000;

export async function sharedEvents(home: string, env: Env): Promise<LedgerEvent[]> {
  const ledger = decisionLedger(home, env, () => {});
  if (!ledger.sync || !ledger.view) return ledger.read();
  const synced = await ledger.sync(mergeSyncMs);
  if (!synced.shared) throw new Error(`the merge gate needs a fresh fetch of the shared ledger and could not get one: ${synced.why}`);
  const { shared, pending } = await ledger.view();
  if (pending.length) throw new Error(`this machine holds decision ledger lines it has not shared yet. Share them first with hedge decision sync, which also runs every five minutes`);
  return parseEvents(shared.join("\n"));
}

export function realGateIO(home: string, env: Env, threads: ReadThreads = t3Threads(home), ledger: () => Promise<LedgerEvent[]> = () => decisionLedger(home, env).read(), clock?: T3Clock): GateIO {
  const thread = env.T3CODE_THREAD_ID;
  // The review-round card reads the words inside its own deadline: one try that may use all of it.
  const oneTry = { callMs: cardDeadlineMs, budgetMs: cardDeadlineMs };
  return { ...githubGateIO(env, threads, githubApi(env), ledger, home), words: async () => thread ? t3ThreadWords(home, true, oneTry, clock)(thread) : [] };
}

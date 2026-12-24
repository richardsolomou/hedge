import { expect } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitEnv, template } from "../../../src/testing/git.ts";
import { spawnAsync } from "../../../src/testing/spawn.ts";
import { proofCommand, type ProofContext } from "./proof-cli.ts";
import type { ThreadWord, ThreadWords } from "./proof-answers.ts";
import type { Mode, ReadThreads } from "./mode.ts";
import { decisionCommand } from "./decision-cli.ts";
import { ledgerPath, type ModeGrant, type RepoGrant, type Ssh } from "./decision-ledger.ts";
import { storeDir } from "./decision-store.ts";

const fixtures: string[] = [];
export const cleanFixtures = () => {
  servers.splice(0).forEach((server) => server.stop(true));
  fixtures.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }));
};

export function fixture(prefix: string) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  fixtures.push(directory);
  return directory;
}

export const settings = { "pull-requests.receiptHeading": "Testing", "pull-requests.reviewCeiling": 6, "pull-requests.reviewTimeoutMinutes": 20, "pull-requests.panelSlots": 3 };
export const lookup = { role: "lookup", work: "Find files", provider: "claude", model: "lookup-model", effort: "medium" };
export const models = [lookup, { role: "review", work: "Review Claude's code", provider: "codex", model: "review-model", effort: "high" }, { role: "review-codex", work: "Review Codex's code", provider: "claude", model: "review-codex-model", effort: "high" }];

export const rubric = "# Coding standards\n\n- Keep things simple.";

const seedRepository = template(async (repository) => {
  const git = (...args: string[]) => spawnAsync(["git", ...args], { cwd: repository, env: gitEnv });
  writeFileSync(join(repository, "shared.txt"), "one\n");
  for (const args of [["init", "-q", "-b", "main"], ["remote", "add", "origin", "https://github.com/example/product.git"], ["add", "shared.txt"], ["commit", "-q", "-m", "Change shared.txt"], ["update-ref", "refs/remotes/origin/main", "HEAD"], ["checkout", "-q", "-b", "feature"]]) {
    const result = await git(...args);
    if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
});

const attachScript = `const fs = require("fs"), path = require("path"), crypto = require("crypto");
const [github, , , pr, ...args] = process.argv.slice(2);
const fault = (name) => fs.existsSync(path.join(github, name)) ? fs.readFileSync(path.join(github, name), "utf8") : undefined;
const refused = fault("attach-error");
if (refused) { process.stderr.write(refused); process.exit(1); }
const failAt = Number(fault("attach-drop") ?? 0);
const files = args.filter((_, index) => args[index - 1] === "--attach").map((value) => value.slice(0, value.lastIndexOf("#")));
if (files.length > 50 || files.some((file) => !/\\.(png|jpe?g|gif|webp)$/i.test(file) || !fs.existsSync(file) || fs.statSync(file).size > 10 * 1024 * 1024)) { process.stderr.write("gh: up to 50 existing image files per command\\n"); process.exit(1); }
let body = "", failed = false;
const assets = [];
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--body") body = args[++index];
  if (args[index] !== "--attach") continue;
  const value = args[++index], cut = value.lastIndexOf("#");
  const [file, alt] = cut < 0 ? [value, path.basename(value)] : [value.slice(0, cut), value.slice(cut + 1)];
  if (assets.length + 1 === failAt) { failed = true; process.stderr.write("upload failed for " + file + "\\n"); break; }
  assets.push("![" + alt + "](https://github.com/user-attachments/assets/" + crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 32) + ")");
}
if (!assets.length) process.exit(1);
const id = 9001 + fs.readdirSync(github).filter((name) => /^comment-\\d+$/.test(name)).length;
fs.writeFileSync(path.join(github, "comment-" + id), JSON.stringify({ user: { login: "the-user" }, body: [body, ...assets].join("\\n\\n"), created_at: "2026-10-25T12:00:00Z", issue_url: "https://api.github.com/repos/example/product/issues/" + pr }));
console.log("https://github.com/example/product/pull/" + pr + "#issuecomment-" + id);
process.exit(failed ? 1 : 0);
`;

export async function checkout(prefix = "hedge-proof-checkout-") {
  const directory = fixture(prefix);
  const [home, repository, bin, github] = ["home", "repository", "bin", "github"].map((name) => join(directory, name));
  for (const path of [home, bin, github]) mkdirSync(path);
  writeFileSync(join(bin, "gh"), `#!/bin/sh
if [ "$1 $2" = "api -i" ]; then
  shift 2; all="$*"; n=\${all##*/pulls/}; n=\${n%%[!0-9]*}
  [ -p "${github}/pull-hang-$n" ] && { echo "api -i $*" >> "${github}/calls"; exec 3> "${github}/pull-hang-$n"; echo stalled >&3; exec sleep 30; }
  out=$("${bin}/gh" api "$@" 2>"${github}/stderr-$$"); code=$?
  status=200; [ $code -eq 0 ] || status=$(sed -n 's/.*(HTTP \\([0-9][0-9][0-9]\\)).*/\\1/p' "${github}/stderr-$$" | head -n 1)
  cat "${github}/stderr-$$" >&2; rm -f "${github}/stderr-$$"
  [ -n "$out" ] || out='{}'
  printf 'HTTP/2.0 %s\\r\\nContent-Type: application/json\\r\\n\\r\\n%s\\n' "\${status:-500}" "$out"; exit $code
fi
echo "$*" >> "${github}/calls"
if [ -f "${github}/head" ]; then read -r head < "${github}/head"
else
  read -r head < "${repository}/.git/HEAD"
  case "$head" in "ref: "*) ref="${repository}/.git/\${head#ref: }"; if [ -f "$ref" ]; then read -r head < "$ref"; else head=$(git -C "${repository}" rev-parse HEAD); fi;; esac
fi
base=main; [ -f "${github}/base" ] && read -r base < "${github}/base"
if [ -f "${github}/base-sha" ]; then read -r basesha < "${github}/base-sha"; else basesha=\\"$(git -C "${repository}" rev-parse refs/remotes/origin/main 2>/dev/null)\\"; fi
body='${JSON.stringify(`Adds the greeting.\n\n${graded("non-critical", "medium")}`)}'; [ -f "${github}/body" ] && body=$(cat "${github}/body")
case "$*" in
  "api user --jq .id") echo "\${HEDGE_TEST_ACTOR:-17}"; exit 0;;
  "api repos/example/product/pulls/42/artifacts?commit_oid=all&per_page=100 --paginate --slurp")
    [ -f "${github}/artifacts-error" ] && exit 1
    if [ -f "${github}/artifacts" ]; then jq -s '[group_by(.name,.creator.id) | map(last)]' "${github}/artifacts"; else echo '[[]]'; fi
    exit 0;;
  "api repos/example/product/pulls/42/artifacts/"*" --method PUT --silent --input "*)
    artifact=\${2##*/}
    if [ "$artifact" = "Walkthrough" ] && [ -f "${github}/tour-error" ]; then cat "${github}/tour-error" >&2; exit 1; fi
    if [ "$artifact" = "Walkthrough" ] && [ "$HEDGE_TEST_EDIT" = yes ]; then
      jq -c 'select(.type=="generic") | .body="edited" | .updated_by_actor.id=18' "${github}/artifacts" > "${github}/edit"
      cat "${github}/edit" >> "${github}/artifacts"
    fi
    jq -c --arg name "$artifact" '. + {name: ($name | gsub("%20";" ")), number: (if .type == "generic" then 4 else 5 end), id: 299977, creator: {id:17}, updated_by_actor: {id:17}, created_at: "2026-12-14T19:42:00Z", updated_at: "2026-12-14T19:42:00Z"}' "$7" >> "${github}/artifacts"
    if [ "$artifact" = "Proof%20ledger" ]; then
      [ "$HEDGE_TEST_MERGE" = yes ] && touch "${github}/merged-42"
      if [ "$HEDGE_TEST_OTHER" = yes ]; then
        jq -c 'select(.creator.id==17) | .creator.id=19 | .number=9' "${github}/artifacts" > "${github}/other"
        cat "${github}/other" >> "${github}/artifacts"
      fi
    fi
    exit 0;;
  "api graphql "*)
    case "$*" in *"reviewThreads(first: 50, after: "*"-f owner="[Ee]xample" -f repo="[Pp]roduct" -F number="[0-9]*) ;; *) echo "gh: the fake serves the review threads of example/product only" >&2; exit 1;; esac
    all="$*"; n=\${all##*-F number=}; n=\${n%%[!0-9]*}
    [ -f "${github}/threads-error" ] && { cat "${github}/threads-error" >&2; exit 1; }
    cat "${github}/threads-$n" 2>/dev/null || printf '{"data":{"viewer":{"login":"%s"},"repository":{"pullRequest":{"reviewThreads":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[]}}}}}\\n' "$(cat "${github}/user" 2>/dev/null || echo the-user)"; exit 0;;
  "api "*"/pulls/"[0-9]*" --method PATCH --input "*)
    [ -f "${github}/patch-error" ] && { cat "${github}/patch-error" >&2; exit 1; }
    all="$*"; n=\${all##*/pulls/}; n=\${n%%[!0-9]*}; target="${github}/body"; [ -f "${github}/body-$n" ] && target="${github}/body-$n"
    "${process.execPath}" -e 'const [input, target, mangle] = process.argv.slice(1); const fs = require("fs"); const body = JSON.parse(fs.readFileSync(input, "utf8")).body; fs.writeFileSync(target, JSON.stringify(fs.existsSync(mangle) ? body + fs.readFileSync(mangle, "utf8") : body));' "\${all##* }" "$target" "${github}/patch-mangle"
    echo '{}'; exit 0;;
  "api "*"/pulls?state=open&"*)
    [ -f "${github}/stacked-error" ] && { cat "${github}/stacked-error" >&2; exit 1; }
    all="$*"; branch=\${all##*:}; cat "${github}/stacked-$branch" 2>/dev/null || echo '[]'; exit 0;;
  "api "*"/pulls?state=closed&"*)
    echo '[]'; exit 0;;
  "api "*"/pulls/"[0-9]*)
    [ -f "${github}/next-head" ] && mv "${github}/next-head" "${github}/head"
    if [ -f "${github}/while-reading" ]; then
      mv "${github}/while-reading" "${github}/while-reading.sh"; sh "${github}/while-reading.sh"
      [ -f "${github}/head" ] && read -r head < "${github}/head"
      [ -f "${github}/base" ] && read -r base < "${github}/base"
    fi
    defaultbranch=main; [ -f "${github}/default-branch" ] && read -r defaultbranch < "${github}/default-branch"
    draft=false; [ -f "${github}/draft" ] && draft=true
    all="$*"; n=\${all##*/pulls/}; n=\${n%%[!0-9]*}
    [ -f "${github}/head-$n" ] && read -r head < "${github}/head-$n"
    [ -f "${github}/base-$n" ] && read -r base < "${github}/base-$n"
    [ -f "${github}/pull-error-$n" ] && { cat "${github}/pull-error-$n" >&2; exit 1; }
    [ -f "${github}/body-$n" ] && body=$(cat "${github}/body-$n")
    state=open; merged=null; [ -f "${github}/merged-$n" ] && { state=closed; merged='"2026-10-25T09:00:00Z"'; }; [ -f "${github}/closed-$n" ] && state=closed
    created=null; [ -f "${github}/created" ] && created=$(cat "${github}/created")
    headref=feature; [ -f "${github}/head-ref" ] && headref=$(cat "${github}/head-ref"); headrepo='{"full_name":"example/product"}'; [ -f "${github}/head-repo" ] && headrepo=$(cat "${github}/head-repo")
    labels='[]'; [ -f "${github}/labels-$n" ] && labels=$(cat "${github}/labels-$n")
    user=; [ -f "${github}/author-$n" ] && user=$(printf ',"user":{"login":"%s"}' "$(cat "${github}/author-$n")")
    printf '{"number":%s,"title":"Greet new members","body":%s,"draft":%s,"state":"%s","created_at":%s,"merged_at":%s,"labels":%s,"head":{"sha":"%s","ref":"%s","repo":%s},"base":{"ref":"%s","sha":%s,"repo":{"default_branch":"%s"}}%s}\\n' "$n" "$body" "$draft" "$state" "$created" "$merged" "$labels" "$head" "$headref" "$headrepo" "$base" "$basesha" "$defaultbranch" "$user"; exit 0;;
  "api --paginate "*"/issues/"[0-9]*"/events "*)
    filter=; previous=
    for arg in "$@"; do [ "$previous" = "--jq" ] && filter=$arg; previous=$arg; done
    [ -f "${github}/events-error" ] && { cat "${github}/events-error" >&2; exit 1; }
    [ -f "${github}/events" ] || exit 0
    jq -r "$filter" "${github}/events"; exit $?;;
  "api "*"/rules/branches/"*)
    all="$*"; branch=\${all##*/rules/branches/}; page=\${all##*page=}; branch=\${branch%%\\?*}
    [ -f "${github}/rules-error-$branch" ] && { cat "${github}/rules-error-$branch" >&2; exit 1; }
    cat "${github}/rules-$branch-$page" 2>/dev/null || echo '[]'; exit 0;;
  "api "*"/rulesets/"*)
    all="$*"; id=\${all##*/rulesets/}
    cat "${github}/ruleset-$id" 2>/dev/null || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }; exit 0;;
  "api rate_limit")
    [ -f "${github}/rate-limit-error" ] && { cat "${github}/rate-limit-error" >&2; exit 1; }
    cat "${github}/rate-limit" 2>/dev/null || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }; exit 0;;
  "api user")
    [ -f "${github}/user-error" ] && { cat "${github}/user-error" >&2; exit 1; }
    printf '{"login":"%s"}\\n' "$(cat "${github}/user" 2>/dev/null || echo the-user)"; exit 0;;
  "pr comment "*)
    exec "${process.execPath}" "${github}/attach.js" "${github}" "$@";;
  "api "*"/issues/comments/"*)
    all="$*"; id=\${all##*/issues/comments/}
    [ -f "${github}/comment-read-error" ] && { cat "${github}/comment-read-error" >&2; exit 1; }
    [ -f "${github}/comment-$id" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
    cat "${github}/comment-$id"; exit 0;;
  "api "*"/branches/"*)
    all="$*"; branch=\${all##*/branches/}; branch=\${branch%% *}
    cat "${github}/branch-$branch" 2>/dev/null || echo '{"protected":false}'; exit 0;;
  "api apps/"*)
    all="$*"; slug=\${all#api apps/}; slug=\${slug%% *}
    [ -f "${github}/app-error-$slug" ] && { cat "${github}/app-error-$slug" >&2; exit 1; }
    cat "${github}/app-$slug" 2>/dev/null || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }; exit 0;;
  "api "*"/statuses"*)
    [ -f "${github}/statuses-error" ] && { cat "${github}/statuses-error" >&2; exit 1; }
    all="$*"; sha=\${all#*/commits/}; sha=\${sha%%/*}; filter=; previous=
    for arg in "$@"; do [ "$previous" = "--jq" ] && filter=$arg; previous=$arg; done
    file="${github}/statuses-$sha"; [ -f "$file" ] || file="${github}/statuses-any"
    [ -f "$file" ] || exit 0
    jq -c "\${filter:-.}" "$file"; exit $?;;
  "api "*)
    all="$*"; sha=; case "$all" in */commits/*/*) sha=\${all#*/commits/}; sha=\${sha%%/*};; esac
    case "$*" in *"/check-runs"*) kind=check-runs;; *) kind=statuses;; esac
    [ -f "${github}/$kind-error" ] && { cat "${github}/$kind-error" >&2; exit 1; }
    file="${github}/$kind-$sha"; [ -f "$file" ] || file="${github}/$kind-any"
    cat "$file" 2>/dev/null; exit 0;;
esac
printf '{"number":42,"url":"https://github.com/example/product/pull/42","baseRefName":"%s","headRefOid":"%s","title":"Greet new members","body":%s}\\n' "$base" "$head" "$body"
`, { mode: 0o755 });
  writeFileSync(join(github, "attach.js"), attachScript);
  for (const model of ["claude", "codex"]) writeFileSync(join(bin, model), `#!/bin/sh\necho "the test ran the real ${model}" >&2\nexit 97\n`, { mode: 0o755 });
  const runs: Record<string, { status: string; conclusion: string | null }> = { pass: { status: "completed", conclusion: "success" }, fail: { status: "completed", conclusion: "failure" }, cancel: { status: "completed", conclusion: "cancelled" }, pending: { status: "in_progress", conclusion: null } };
  const lines = (items: object[]) => items.map((item) => JSON.stringify(item) + "\n").join("");
  const ci = (checks: { name: string; bucket: string; app?: number }[] | "none", commit = "any") => writeFileSync(join(github, `check-runs-${commit}`), checks === "none" ? "" : lines(checks.map(({ name, bucket, app = 1 }, index) => ({ id: index + 1, name, ...runs[bucket], app }))));
  const required = (branch: string, rules: { context: string; integration_id?: number }[] | { error: string }, { classic, page = 1, others = 0, ruleset }: { classic?: (string | { context: string; app: number })[]; page?: number; others?: number; ruleset?: { id: number; updatedAt: string } } = {}) => {
    rmSync(join(github, `rules-error-${branch}`), { force: true });
    if ("error" in rules) writeFileSync(join(github, `rules-error-${branch}`), rules.error);
    else writeFileSync(join(github, `rules-${branch}-${page}`), JSON.stringify([...Array.from({ length: others }, () => ({ type: "deletion" })), ...(rules.length ? [{ type: "required_status_checks", ...ruleset ? { ruleset_id: ruleset.id } : {}, parameters: { required_status_checks: rules } }] : [])]));
    if (ruleset) writeFileSync(join(github, `ruleset-${ruleset.id}`), JSON.stringify({ id: ruleset.id, updated_at: ruleset.updatedAt }));
    if (classic) writeFileSync(join(github, `branch-${branch}`), JSON.stringify({ protected: true, protection: { required_status_checks: { enforcement_level: "everyone", contexts: classic.map((check) => typeof check === "string" ? check : check.context), checks: classic.map((check) => typeof check === "string" ? { context: check, app_id: null } : { context: check.context, app_id: check.app }) } } }));
  };
  const pullRequestState = ({ draft, base, baseSha, body, number, merged, closed, unreadable, headRef, headRepository, labels, author, hangs }: { draft?: boolean; base?: string; baseSha?: string | number; body?: string; number?: number; merged?: boolean; closed?: boolean; unreadable?: string; headRef?: string; headRepository?: string | null; labels?: string[]; author?: string; hangs?: boolean }) => {
    if (author !== undefined) writeFileSync(join(github, `author-${number ?? 42}`), author);
    if (hangs) Bun.spawnSync(["mkfifo", join(github, `pull-hang-${number ?? 42}`)]);
    if (headRef !== undefined) writeFileSync(join(github, "head-ref"), headRef);
    if (headRepository !== undefined) writeFileSync(join(github, "head-repo"), JSON.stringify(headRepository === null ? null : { full_name: headRepository }));
    if (labels !== undefined) writeFileSync(join(github, `labels-${number ?? 42}`), JSON.stringify(labels.map((name, index) => ({ id: 1000 + index, name, color: "ededed", default: false }))));
    if (unreadable !== undefined) writeFileSync(join(github, `pull-error-${number ?? 42}`), unreadable);
    if (body !== undefined) writeFileSync(join(github, number === undefined ? "body" : `body-${number}`), JSON.stringify(body));
    if (merged) writeFileSync(join(github, `merged-${number ?? 42}`), "");
    if (closed) writeFileSync(join(github, `closed-${number ?? 42}`), "");
    if (draft !== undefined) { if (draft) writeFileSync(join(github, "draft"), ""); else rmSync(join(github, "draft"), { force: true }); }
    if (base !== undefined) writeFileSync(join(github, "base"), base);
    if (baseSha !== undefined) writeFileSync(join(github, "base-sha"), JSON.stringify(baseSha));
  };
  const statuses = (list: { context: string; state: string; by?: string }[], commit = "any") => writeFileSync(join(github, `statuses-${commit}`), JSON.stringify(list.map(({ context, state, by = "the-user" }) => ({ context, state, creator: { login: by, type: by.endsWith("[bot]") ? "Bot" : "User" } }))));
  const githubApp = (slug: string, app: number | { error: string } | { answer: string }) => typeof app === "number" ? writeFileSync(join(github, `app-${slug}`), JSON.stringify({ id: app, slug, name: slug })) : "answer" in app ? writeFileSync(join(github, `app-${slug}`), app.answer) : writeFileSync(join(github, `app-error-${slug}`), app.error);
  const githubHead = (commit: string | undefined, next?: string) => {
    if (commit) writeFileSync(join(github, "head"), commit); else rmSync(join(github, "head"), { force: true });
    if (next) writeFileSync(join(github, "next-head"), next);
  };
  const stackedOn = (number: number, branch: string, head: string) => {
    writeFileSync(join(github, `stacked-${branch}`), JSON.stringify([{ number }]));
    writeFileSync(join(github, `head-${number}`), head);
    writeFileSync(join(github, `base-${number}`), "main");
  };
  const whileGithubReadsPull = (script: string) => writeFileSync(join(github, "while-reading"), script);
  const githubComment = (id: number, author: string, body: string, createdAt = "2026-10-25T11:00:00Z", on = 42) => writeFileSync(join(github, `comment-${id}`), JSON.stringify({ user: { login: author }, body, created_at: createdAt, issue_url: `https://api.github.com/repos/example/product/issues/${on}` }));
  const timeline = (opened: string, ready: string[] = []) => {
    writeFileSync(join(github, "created"), JSON.stringify(opened));
    writeFileSync(join(github, "events"), JSON.stringify([{ event: "labeled", created_at: opened }, ...ready.map((at) => ({ event: "ready_for_review", created_at: at }))]));
  };
  const githubBody = (number = 42) => JSON.parse(readFileSync(join(github, existsSync(join(github, `body-${number}`)) ? `body-${number}` : "body"), "utf8")) as string;
  const githubFault = (fault: "patch-error" | "patch-mangle" | "attach-error" | "attach-drop" | "comment-read-error" | "artifacts-error" | "tour-error", text: string | undefined) => text === undefined ? rmSync(join(github, fault), { force: true }) : writeFileSync(join(github, fault), text);
  const reviewThreads = (threads: ReviewThread[] | { error: string }, number = 42) => {
    rmSync(join(github, "threads-error"), { force: true });
    if ("error" in threads) return writeFileSync(join(github, "threads-error"), threads.error);
    const viewer = existsSync(join(github, "user")) ? readFileSync(join(github, "user"), "utf8").trim() : "the-user";
    writeFileSync(join(github, `threads-${number}`), JSON.stringify({ data: { viewer: { login: viewer }, repository: { pullRequest: { reviewThreads: page(threads.map((thread, index) => threadNode(thread, index, viewer))) } } } }));
  };
  const githubComments = (number = 42) => readdirSync(github).filter((name) => /^comment-\d+$/.test(name)).sort()
    .map((name) => JSON.parse(readFileSync(join(github, name), "utf8")) as { body: string; issue_url: string })
    .filter((comment) => comment.issue_url.endsWith(`/issues/${number}`)).map((comment) => comment.body);
  const rateLimit = (limit: { reset: number; remaining?: number } | { error: string }) => {
    if ("error" in limit) return writeFileSync(join(github, "rate-limit-error"), limit.error);
    const remaining = limit.remaining ?? 0;
    const spent = { limit: 5000, used: 5000 - remaining, remaining, reset: limit.reset };
    writeFileSync(join(github, "rate-limit"), JSON.stringify({ resources: { core: spent, graphql: { limit: 5000, used: 0, remaining: 5000, reset: limit.reset } }, rate: spent }));
  };
  const checksError = (kind: "check-runs" | "statuses", error: string) => writeFileSync(join(github, `${kind}-error`), error);
  const githubCalls = () => readFileSync(join(github, "calls"), "utf8").trim().split("\n");
  const artifacts = () => existsSync(join(github, "artifacts")) ? readFileSync(join(github, "artifacts"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { name: string; type: string; commit_oid: string; body: string }) : [];
  ci([{ name: "test", bucket: "pass" }]);
  mkdirSync(join(home, ".agents/guides"), { recursive: true });
  writeFileSync(join(home, ".agents/guides/coding-standards.md"), rubric);
  mkdirSync(join(home, ".agents/skills"), { recursive: true });
  const clock = { now: new Date("2026-10-25T12:00:00Z") };
  const env: Record<string, string | undefined> = {
    ...gitEnv, GIT_ALLOW_PROTOCOL: "file", PATH: `${bin}:${process.env.PATH}`,
    CLAUDE_CODE_SESSION_ID: "session-under-test", CODEX_THREAD_ID: undefined, HEDGE_SETTINGS: JSON.stringify(settings), HEDGE_MODELS: JSON.stringify(models),
    HEDGE_PROOF_JUDGE: `cat >/dev/null; echo '${verdict()}'`, HEDGE_PROOF_JUDGE_MODEL: "judge-under-test", T3CODE_THREAD_ID: "thread-1", HEDGE_PROOF_RETRY_DELAY_MS: "0",
  };
  const git = async (...args: string[]) => {
    const result = await spawnAsync(["git", ...args], { cwd: repository, env });
    if (result.exitCode !== 0 && args[0] !== "merge") throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const commit = async (file: string, content: string) => {
    writeFileSync(join(repository, file), content);
    await git("add", file);
    await git("commit", "-q", "-m", `Change ${file}`);
    return git("rev-parse", "HEAD");
  };
  const advanceBase = async (file: string, content: string) => {
    await git("checkout", "-q", "main");
    await commit(file, content);
    await git("update-ref", "refs/remotes/origin/main", "HEAD");
    await git("checkout", "-q", "feature");
  };
  const words: ThreadWord[] = [];
  const thread = "mcp:thread-1";
  // As the local reader gives a message typed in this thread with nothing attached: answered and turn hold the agent's turn.
  const say = (text: string, answered = "Shall I run one more round?", id = `message-${words.length + 1}`, origin: ThreadWord["origin"] | null = "turn") => words.push({ thread, id, text, answered, at: clock.now.toISOString(), source: "typed", ...origin ? { origin, turn: answered } : {} });
  const choose = (option: string, question = "Run one more review round? example/product#42: the review budget is spent.") => words.push({ thread, id: `request-${words.length + 1}:0`, text: option, answered: question, at: clock.now.toISOString(), source: "question" });
  const chooseGap = (kind: string, reason: string, option = "Accept the gap", number = 42) => choose(option, `Accept the ${kind} gap? example/product#${number}: ${reason}`);
  const threadWords = async (name: string) => {
    if (name !== "thread-1" && name !== thread) throw new Error(`No thread ${name}`);
    return words;
  };
  const reader: { words?: ThreadWords } = { words: threadWords };
  const t3: { threads: ReadThreads } = { threads: async () => [{ id: "thread-1", title: "thread-1", projectId: "product", status: "idle" }] };
  const hub: { ssh?: Ssh } = {};
  const pendingCards = new Set<string>();
  const panel: { lostWorkers: boolean; onPause?: (ms?: number) => Promise<void>; beforeWorker?: () => Promise<void> } = { lostWorkers: false };
  const startTimes = new Map<number, string>();
  const deadlines: { mergeQuestion?: (ms: number, signal: AbortSignal) => Promise<void> } = {};
  const hedgeAt = async (cwd: string, pid: number, args: string[]) => {
    const lines: string[] = [];
    const context: ProofContext = {
      home, cwd, env, pid, print: (line) => lines.push(line), now: () => clock.now, threadWords: reader.words, threads: () => t3.threads(),
      startTime: async (holder) => startTimes.get(holder) ?? "Sun Oct 25 11:00:00 2026",
      ...deadlines.mergeQuestion ? { mergeQuestionDeadline: deadlines.mergeQuestion } : {},
      detach: async (worker) => {
        if (panel.lostWorkers) return exitedPid();
        await panel.beforeWorker?.();
        await proofCommand([...worker], { ...context, print: () => {} });
        return process.pid;
      },
      pause: async (ms) => {
        if (!panel.onPause) throw new Error("The test did not expect a wait");
        await panel.onPause(ms);
      },
    };
    const code = await proofCommand(args, context);
    return { code, output: lines.join("\n") };
  };
  const hedgeIn = (cwd: string, ...args: string[]) => hedgeAt(cwd, process.pid, args);
  const hedge = (...args: string[]) => hedgeIn(repository, ...args);
  const hedgeAs = (pid: number, ...args: string[]) => hedgeAt(repository, pid, args);
  const decideIn = async (cwd: string, ...args: string[]) => {
    const lines: string[] = [];
    const code = await decisionCommand(args, { home, cwd, env, print: (line) => lines.push(line), now: () => clock.now, threadWords: reader.words, ssh: hub.ssh, pendingCard: async (thread) => pendingCards.has(thread), threads: () => t3.threads() });
    return { code, output: lines.join("\n") };
  };
  const decide = (...args: string[]) => decideIn(repository, ...args);
  const pullRequest = join(home, ".local/state/hedge/proof/example/product/42");
  await seedRepository(repository);
  return { home, repository, pullRequest, env, git, commit, advanceBase, hedge, hedgeIn, hedgeAs, ci, statuses, githubApp, required, pullRequestState, stackedOn, timeline, githubHead, githubCalls, artifacts, rateLimit, checksError, githubBody, githubFault, githubComment, githubComments, reviewThreads, whileGithubReadsPull, clock, say, choose, chooseGap, reader, t3, panel, hub, pendingCards, decide, decideIn, startTimes, deadlines };
}

export type Checkout = Awaited<ReturnType<typeof checkout>>;

export type ThreadComment = { by: string; app?: boolean; url: string; thumbsUp?: string[] };
export type ReviewThread = { path: string; line: number; comments: ThreadComment[]; resolved?: boolean };

const page = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
const threadNode = ({ path, line, comments, resolved = false }: ReviewThread, index: number, viewer: string) => ({
  id: `thread-${index + 1}`, isResolved: resolved, path, line, originalLine: line,
  comments: page(comments.map(({ by, app = by !== "the-user", url, thumbsUp = [] }) => ({ url, author: { __typename: app ? "Bot" : "User", login: by }, reactionGroups: [{ content: "THUMBS_UP", viewerHasReacted: thumbsUp.includes(viewer) }] }))),
});

export async function githubRepository(pr: Checkout, user = "git") {
  const served = join(pr.repository, "../github.com");
  const ssh = join(pr.repository, "../ssh");
  writeFileSync(ssh, `#!/bin/sh\ncase "$1" in *@github.com) ;; *) exit 255;; esac\ncd "${served}/\${1%@*}" || exit 128\nexec sh -c "git \${2#git-}"\n`, { mode: 0o755 });
  Object.assign(pr.env, { GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: "simple", GIT_ALLOW_PROTOCOL: "file:ssh" });
  const bare = join(served, user, "example/product.git");
  mkdirSync(bare, { recursive: true });
  await pr.git("init", "-q", "--bare", bare);
  return { bare, url: `${user}@github.com:example/product.git` };
}

export const exitedPid = async () => (await spawnAsync(["true"])).pid;

const panelModule = JSON.stringify(join(import.meta.dir, "proof-panel.ts"));

const lockHolderScript = `import { roundLock, withRoundLock } from ${panelModule};
const owner = { pid: process.pid, now: () => new Date(), startTime: async () => "Sun Oct 25 11:00:00 2026" };
await withRoundLock(process.argv[2]!, await roundLock(owner), async () => { console.log("held"); await Bun.stdin.text(); });
`;

const reviewerSlotScript = `import { withSlot } from ${panelModule};
const io = { pid: process.pid, now: () => new Date(), startTime: async () => "Sun Oct 25 11:00:00 2026", env: {}, pause: async () => {}, slots: process.argv[2]!, slotCount: 1, limit: 1 };
await withSlot(io, async ({ recordReviewer }) => { await recordReviewer(Number(process.argv[3])); console.log("held"); await Bun.stdin.text(); });
`;

const takeoverScript = `import { roundLock, withRoundLock } from ${panelModule};
const owner = { pid: process.pid, now: () => new Date(), startTime: async (pid: number) => {
  if (pid === process.pid) return "Sun Oct 25 11:00:00 2026";
  console.log("held");
  await Bun.stdin.text();
  return undefined;
} };
await withRoundLock(process.argv[2]!, await roundLock(owner), async () => {});
`;

async function holding(name: string, source: string, args: string[]) {
  const script = join(fixture(`hedge-${name}-`), "hold.ts");
  writeFileSync(script, source);
  const child = Bun.spawn([process.execPath, script, ...args], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const reader = child.stdout.getReader();
  let said = "";
  while (!said.includes("held")) {
    const { done, value } = await reader.read();
    if (done) throw new Error(`The ${name} exited with ${await child.exited} before it held ${args[0]}`);
    said += new TextDecoder().decode(value);
  }
  return {
    pid: child.pid,
    release: async () => { child.stdin.end(); return child.exited; },
    crash: async () => { child.kill("SIGKILL"); await child.exited; },
  };
}

export const lockHolder = (directory: string) => holding("lock-holder", lockHolderScript, [directory]);

/** Leaves the round lock of the directory stuck: a crashed holder that recorded a reviewer, and takeovers of it that crashed while they stopped that reviewer. */
export async function stuckRoundLock(directory: string, takeovers: number) {
  const slots = fixture("hedge-reviewer-slots-");
  await (await holding("reviewer slot holder", reviewerSlotScript, [slots, String(await exitedPid())])).crash();
  renameSync(join(slots, readdirSync(slots)[0]!), join(directory, "round.lock"));
  for (let takeover = 0; takeover < takeovers; takeover++) await (await holding("takeover", takeoverScript, [directory])).crash();
}

export const clean = "FINDINGS:\n(none)\nCOVERED: feature.txt\n";

export type Question = { verdict: "pass" | "fail"; reason: string; citations: string[] };
export type Quality = { reason: string; citations: string[]; findings: { rating: "high" | "medium" | "low"; problem: string; citation: string }[] };

export function verdict(changes: { proof?: Question; owed?: Question; review?: Question; risk?: Question; quality?: Quality } = {}) {
  const pass = (reason: string): Question => ({ verdict: "pass", reason, citations: [] });
  return JSON.stringify({
    proof: pass("The evidence shows HEAD working"), owed: pass("The owed kinds fit the diff"), review: pass("Every finding is answered"),
    quality: { reason: "The code follows the rubric", citations: [], findings: [] }, ...changes,
  });
}

const verifyingReviewer = `prompt="$1/$(date +%s%N).txt"; cat > "$prompt"
if ! grep -qx '<fixes>' "$prompt" || ! grep -q '[^[:space:]]' "$2" || grep -qE '^(VERIFY|BLOCKERS|NOTES):' "$2" || { grep -qx '(none)' "$prompt" && grep -qx 'No findings.' "$2"; }; then cat "$2"; exit 0; fi
echo VERIFY:
sed -n '/^<fixes>$/,/^<\\/fixes>$/p' "$prompt" | sed -n 's/^\\([^ <(][^ ]*\\): .*/- closed \\1/p'
items=$(awk '/^[[:space:]]*(#+[[:space:]]*)?[*]*TESTS/ { exit } /^[[:space:]]*([-*]|[0-9]+[.)])[[:space:]]+[^[:space:]]/ { print; item = 1; next } item && /^[[:space:]]+[^[:space:]]/ { print; next } { item = 0 }' "$2")
[ -z "$items" ] || printf 'BLOCKERS:\\n%s\\n' "$items"
`;

export function fakeModel(pr: Checkout, role: "REVIEWER" | "JUDGE", answer: string) {
  const prompts = join(pr.home, `${role.toLowerCase()}-prompts`);
  mkdirSync(prompts, { recursive: true });
  const reply = join(pr.home, `${role.toLowerCase()}-answer`);
  writeFileSync(reply, answer);
  const script = join(pr.home, "verifying-reviewer.sh");
  if (role === "REVIEWER") writeFileSync(script, verifyingReviewer);
  pr.env[`HEDGE_PROOF_${role}`] = role === "REVIEWER" ? `sh "${script}" "${prompts}" "${reply}"` : `cat > "${prompts}/$(date +%s%N).txt"; cat "${reply}"`;
  return {
    answer: (text: string) => writeFileSync(reply, text),
    prompts: () => readdirSync(prompts).sort().map((name) => readFileSync(join(prompts, name), "utf8")),
  };
}

export async function reviewHead(pr: Checkout, findings = "No findings.\n") {
  expect((await pr.hedge("review-start", "--scope", "full")).code).toBe(0);
  writeFileSync(join(pr.repository, "findings.md"), findings);
  expect((await pr.hedge("review-finish", "--round", "1", "--reviewer", "gpt-6.1-sol", "findings.md")).code).toBe(0);
  markPanel(pr, "1");
  return pr.git("rev-parse", "HEAD");
}

export const productionMajor = (location: string, anchor: string) => `- major | ${location} | the change drops a case | anchor: ${anchor}\n`;

export async function answerFixed(pr: Checkout, round: string, findings = 1) {
  writeFileSync(join(pr.repository, "responses.md"), Array.from({ length: findings }, (_, index) => `${index + 1}. fixed: the change keeps the case\n`).join(""));
  expect((await pr.hedge("respond", "--round", round, "responses.md")).code).toBe(0);
}

export function overrideRound(pr: Checkout) {
  pr.choose("Run one more round");
  return ["--override", `2026-10-25 "Run one more round"`];
}

export async function reviewHeadFixed(pr: Checkout, location: string, anchor: string) {
  const head = await reviewHead(pr, productionMajor(location, anchor));
  await answerFixed(pr, "1");
  return head;
}

export function markPanel(pr: Checkout, round: string) {
  const directory = join(pr.pullRequest, "reviews", round);
  mkdirSync(join(directory, "lenses"), { recursive: true });
  writeFileSync(join(directory, "lenses/correctness.json"), JSON.stringify({ state: "done", attempts: 1 }));
  writeFileSync(join(directory, "panel.json"), JSON.stringify({ lenses: [{ name: "correctness", title: "Correctness", family: "gpt", model: "gpt-6.1-sol" }], changedFiles: [], cwd: pr.repository, readable: [] }));
  const reservation = join(directory, "round.json");
  writeFileSync(reservation, JSON.stringify({ ...JSON.parse(readFileSync(reservation, "utf8")), capturedBy: "hedge" }));
}

export const ledgerDecisions = (pr: Checkout) => {
  const path = join(pr.home, ".local/state/hedge/decisions.jsonl");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line).decision).filter(Boolean) : [];
};

type Hub = "up" | "down" | "refuses pushes";
type Hook = (() => unknown) | undefined;
type Kind = "read" | "append";
const servers: { stop: (closeActiveConnections?: boolean) => unknown }[] = [];
const hubs = new WeakMap<Checkout, ReturnType<typeof profileRemote>>();
const sshUser = "git";
export const sharedRemote = `${sshUser}@github.com:example/profile.git`;

const plumbing = (bare: string, args: string[], input?: string) => {
  const result = Bun.spawnSync(["git", "--git-dir", bare, ...args], { env: gitEnv as Record<string, string>, stdin: input === undefined ? "ignore" : new Blob([input]) });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
};

export function profileRemote(root: string) {
  const served = join(root, "github.com");
  const bare = join(served, "git/example/profile.git");
  const profile = join(root, "profile");
  const socket = join(root, "hub.sock");
  for (const path of [bare, profile]) mkdirSync(path, { recursive: true });
  plumbing(bare, ["init", "-q", "--bare"]);
  Bun.spawnSync(["git", "init", "-q", profile], { env: gitEnv as Record<string, string> });
  Bun.spawnSync(["git", "-C", profile, "remote", "add", "origin", sharedRemote], { env: gitEnv as Record<string, string> });
  const ssh = join(root, "ssh");
  writeFileSync(ssh, `#!/bin/sh
case "$1" in *@github.com) ;; *) exit 255;; esac
[ -e "${root}/down" ] && { echo "ssh: connect to host github.com port 22: Connection refused" >&2; exit 255; }
case "$2" in git-receive-pack*) kind=append; [ -e "${root}/refuses-pushes" ] && { echo "ERROR: Permission to example/profile.git denied to the-user." >&2; exit 1; };; *) kind=read;; esac
cd "${served}/\${1%@*}" || exit 128
sh -c "git \${2#git-}"; code=$?
[ -e "${root}/hook-$kind" ] || exit $code
answer=$("${process.execPath}" -e 'const [kind, socket] = process.argv.slice(-2); console.log(await (await fetch(\`http://hub/\${kind}\`, { unix: socket })).text());' "$kind" "${socket}")
[ "$answer" = lose ] && { echo "Connection to github.com closed by remote host." >&2; exit 255; }
exit $code
`, { mode: 0o755 });
  const hooks: Partial<Record<Kind, Hook>> = {};
  let serving = false;
  const hook = (kind: Kind, run: Hook) => {
    hooks[kind] = run;
    if (!run) return rmSync(join(root, `hook-${kind}`), { force: true });
    writeFileSync(join(root, `hook-${kind}`), "");
    if (serving) return;
    serving = true;
    servers.push(Bun.serve({ unix: socket, fetch: async (request) => new Response(String(await hooks[new URL(request.url).pathname.slice(1) as Kind]?.() ?? "")) }));
  };
  const marker = (name: string, on: boolean) => on ? writeFileSync(join(root, name), "") : rmSync(join(root, name), { force: true });
  const text = () => { try { return plumbing(bare, ["cat-file", "blob", "refs/heads/hedge-decisions:decisions.jsonl"]); } catch { return undefined; } };
  const lines = () => (text() ?? "").split("\n").filter(Boolean);
  const write = (content: string) => {
    const blob = plumbing(bare, ["hash-object", "-w", "--stdin"], content);
    const tree = plumbing(bare, ["mktree"], `100644 blob ${blob}\tdecisions.jsonl\n`);
    const parent = text() === undefined ? [] : ["-p", "refs/heads/hedge-decisions"];
    plumbing(bare, ["update-ref", "refs/heads/hedge-decisions", plumbing(bare, ["commit-tree", tree, ...parent, "-m", "Share decision ledger lines"])]);
  };
  const append = (...events: object[]) => write([...lines(), ...events.map((event) => JSON.stringify(event))].map((entry) => `${entry}\n`).join(""));
  const env = { GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: "simple", GIT_ALLOW_PROTOCOL: "file:ssh", HEDGE_PROFILE_DIR: profile };
  const stall = (kind: Kind) => {
    let reached = () => {};
    let release: (outcome?: "lose") => void = () => {};
    const stalled = new Promise<void>((resolve) => { reached = resolve; });
    const released = new Promise<"lose" | undefined>((resolve) => { release = resolve; });
    hook(kind, () => { hook(kind, undefined); reached(); return released; });
    return { stalled, release };
  };
  return { bare, profile, env, hook, stall, marker, lines, write, append };
}

export function hubAt(pr: Checkout, hub: Hub | boolean = "up") {
  const remote = profileRemote(join(pr.home, "..", "hub"));
  remote.write("");
  hubs.set(pr, remote);
  Object.assign(pr.env, remote.env, { HEDGE_SETTINGS: JSON.stringify({ ...JSON.parse(pr.env.HEDGE_SETTINGS!), "hub.alias": "hedge-hub" }) });
  const forget = () => rmSync(join(storeDir(pr.home), "fetched"), { force: true });
  let at: Hub = "up";
  const state = {
    get hub() { return at; },
    set hub(value: Hub) { at = value; remote.marker("down", value === "down"); remote.marker("refuses-pushes", value === "refuses pushes"); },
    set afterRead(run: Hook) { remote.hook("read", run); },
    set afterAppend(run: Hook) { remote.hook("append", run); },
  };
  state.hub = hub === true ? "up" : hub === false ? "down" : hub;
  const lines = () => remote.lines();
  const append = (...events: object[]) => { remote.append(...events); forget(); };
  const rewrite = (text: string) => { remote.write(text); forget(); };
  return { state, lines, append, rewrite, forget, stall: remote.stall };
}

let grantsMade = 0;
const modeGrant = (mode: Mode, target: { for: string } | { repo: string }, thread: string) => {
  grantsMade += 1;
  return { type: "mode", mode, ...target, words: `2026-01-01 "mode ${mode}"`, thread, message: `m-in-mode-${grantsMade}`, machine: "box", at: new Date(Date.UTC(2026, 0, 1) + grantsMade * 1000).toISOString() } as ModeGrant | RepoGrant;
};
const appendLocal = (home: string, grant: ModeGrant | RepoGrant) => {
  mkdirSync(join(ledgerPath(home), ".."), { recursive: true });
  appendFileSync(ledgerPath(home), `${JSON.stringify(grant)}\n`);
};

export const inMode = (pr: Checkout, mode: Mode) => {
  const thread = pr.env.T3CODE_THREAD_ID ?? "thread-1";
  const grant = modeGrant(mode, { for: thread }, thread);
  const hub = hubs.get(pr);
  if (!hub) return appendLocal(pr.home, grant);
  hub.append(grant);
  rmSync(join(storeDir(pr.home), "fetched"), { force: true });
};

export function strand(pr: Checkout, round = "1", { hub, keep = false }: { hub?: ReturnType<typeof hubAt>; keep?: boolean } = {}) {
  const path = join(pr.pullRequest, "reviews", round, "round.json");
  const reservation = JSON.parse(readFileSync(path, "utf8"));
  const lines = hub ? hub.lines() : readFileSync(ledgerPath(pr.home), "utf8").split("\n").filter(Boolean);
  const named = (line: string) => JSON.parse(line).decision?.id === reservation.decision.id;
  writeFileSync(path, JSON.stringify({ ...reservation, decision: JSON.parse(lines.find(named)!).decision, recorded: false }));
  if (keep) return reservation.decision.id as string;
  const kept = lines.filter((line) => !named(line)).map((line) => `${line}\n`).join("");
  if (hub) hub.rewrite(kept);
  else writeFileSync(ledgerPath(pr.home), kept);
  return reservation.decision.id as string;
}

export function blockAppends(pr: Checkout) {
  const pending = join(storeDir(pr.home), "pending.jsonl");
  mkdirSync(storeDir(pr.home), { recursive: true });
  if (!existsSync(pending)) writeFileSync(pending, "");
  chmodSync(pending, 0o400);
  return () => chmodSync(pending, 0o600);
}

export const inRepoMode = (home: string, mode: Mode) => appendLocal(home, modeGrant(mode, { repo: "example/product" }, "conductor"));

export const acceptGap = (pr: Checkout, kind: string, ...more: string[]) => pr.decide("record", "--mark", "👤", "--class", "proof-gap", "--kind", kind, "--pr", "example/product#42", ...more);

export const noDecisions = "\nNo load-bearing decisions.\n";
export const reviewJson = (output: string) => JSON.parse(output.split("\n").find((line) => line.startsWith("{"))!);
export const ungradedBody = `Adds the greeting. Merge risk: medium.\n${noDecisions}`;
export const graded = (tier: string, grade = "low") => `## Merge risk\n\n<!-- merge-risk -->\n**Merge risk: ${grade}**\n\n**Rollback cost:** low ✅\n\n**Tier:** ${tier}\n<!-- /merge-risk -->\n${noDecisions}`;

export type Target = { repository: string; pr: number };
const person = "the person who runs this machine";
const short = (sha: string) => sha.slice(0, 12);
export const layer = ({ repository, pr }: Target, head: string) => `${repository}#${pr} at ${short(head)}`;
export const heldText = (held: string) => `Hedge blocked this merge: an agent accepted proof gaps of ${held} itself, so it merges only on ${person}'s word for that head, whatever else lets it merge: own tooling or a standing merge grant. Only a thread that runs in mode full, which ${person} granted with \`hedge mode set full\`, merges it on its own decision. Show it on a merge card: ask ${person} with the question tool, with exactly the question \`Merge [<owner/repo>#<n>](https://github.com/<owner/repo>/pull/<n>) at <full head sha>? An agent accepted <each held decision as this message names it, such as d-1a2b3c4d for live-run/prod-shape, joined by commas>.\`, with the options "Merge" and "Keep it open". Record their answer, either one, in this thread with \`hedge decision record --mark 👤 --class merge --pr <owner/repo#n> --condition '<full 40-character head sha>: merge card'\`, and merge again only after "Merge". The answer lifts only the decisions its question named that way, only in the T3 thread that asked it, and a push leaves it behind; a gate pass at the new head that saw no such gap lifts the hold.`;
export const missingText = (missing: string) => `Hedge blocked this merge: \`hedge proof gate\` has not passed at the head of ${missing}. A missing proof store, a pass at an older head, a pass recorded against another base, such as before a stacked PR retargeted, or a pass that a later failed run at the same head replaced does not count, nor a pass from while the mode let the agent decide alone, auto or full, once it is supervised again. Run the gate on each head until it exits 0, then enqueue again. For an incident fix that cannot wait for the gate, ask ${person} with the question tool, naming the PR and its full head sha, with the options "Override the gate" and "Keep the gate closed", and record the answer with \`hedge decision record --mark 👤 --class merge --kind gate-override --pr <owner/repo#n> --condition '<full head sha>: <incident and why>'\`.`;
export const missingAt = (target: Target, head: string) => missingText(`${layer(target, head)}: run \`hedge proof gate --repo ${target.repository} --pr ${target.pr} --commit ${head}\``);

export async function finishRound(pr: Checkout, round: string) {
  writeFileSync(join(pr.repository, "findings.md"), `- major | Findings of ${round}.\n`);
  await pr.hedge("review-finish", "--round", round, "--reviewer", "gpt-6.1-sol", "findings.md");
}

export function recordingModel(pr: Checkout, provider: "claude" | "codex", answer: string) {
  const calls = join(pr.home, `${provider}-calls`);
  const reply = provider === "claude" ? `echo '${answer}'` : `for arg in "$@"; do [ "$previous" = "-o" ] && echo '${answer}' > "$arg"; previous="$arg"; done`;
  writeFileSync(join(pr.env.PATH!.split(":")[0]!, provider), `#!/bin/sh\necho "$*" >> "${calls}"\ncat > "${calls}-prompt"\n${reply}\n`, { mode: 0o755 });
  return { calls: () => readFileSync(calls, "utf8").trim().split("\n"), prompt: () => readFileSync(`${calls}-prompt`, "utf8") };
}

const reconnectAfter429 = "ERROR: Reconnecting... 1/5 (stream disconnected before completion: 429 Too Many Requests)";

export const stalledOnQuota = (first = reconnectAfter429, second = first === reconnectAfter429 ? "ERROR: Reconnecting... 2/5" : first) =>
  `cat >/dev/null; printf 'codex\\nreading the diff\\n%s\\n%s\\n' '${first}' '${second}' >&2; exec tail -f /dev/null`;

export const blanks = (stream: 1 | 2) => `head -c 200000 /dev/zero | tr '\\0' ' ' >&${stream}`;

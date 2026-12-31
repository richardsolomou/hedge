import { fullGateInstalled } from "../base/hooks/slack-merge.ts";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { decisionCommand } from "../pull-requests/lib/decision-cli.ts";
import { localLedger, mergeCardQuestion, type Decision, type LedgerEvent } from "../pull-requests/lib/decision-ledger.ts";
import { type Mode, type ReadThreads, type ResolvedMode } from "../pull-requests/lib/mode.ts";
import type { ModeGrant } from "../pull-requests/lib/decision-ledger.ts";
import { tempDirs } from "../../src/testing/git.ts";
import { startT3Stub } from "../../src/integrations/t3/testing.ts";
import snapshot from "../../src/integrations/t3/fixtures/codex-merge.json";
import { recordSlackStart } from "../base/lib/slack-started.ts";
import { ansiEscapeReason, localeQuoteReason, nulWordReason } from "../base/lib/shell-words.ts";
import { devbox, engineSource, resolveEngine, skillSources } from "../../src/testing/packs.ts";
import { writeJson } from "../pull-requests/lib/proof.ts";
import { git } from "../../src/testing/git.ts";
import { cardLog, mergeCardGate, mergeGate, slackMergeGate, type Where } from "./hooks/merge-gate.ts";
import {
  batchReason, beforeDeadline, cliReason, encodedEndpointReason, ghConfigReason, heavyReason, runTimeNameReason, stackMergeReason, realGateIO, strictMergeReason, exemptList, ghAliases, ghBaseRepo, graphqlReason, mergeGateDeadlineMs, readPayload, realIntentIO, mergeGateRisk, mergeIntent, otherEndpointReason, rawReason, shellAliasReason, splitStringReason, unreadPayloadReason,
  type GateIO, type Grants, type IntentIO, type MergeIntent, type Pull,
} from "./lib/merge-gate.ts";

const temp = tempDirs();
afterEach(() => temp.cleanup());

const head = "a".repeat(40);
const lower = "b".repeat(40);
const older = "c".repeat(40);
const merging = (pr: number, repository: string, at = head) => `gh pr merge ${pr} --repo ${repository} --squash --match-head-commit ${at}`;
const olderEngineRecord = (home: string, pr: number, commit: string, record: object) => writeJson(join(home, ".local/state/hedge/proof/example/product", String(pr), "gate-record", commit, "1.json"), record);
const exempt = exemptList("own/*, example/notes");
const files: Record<string, string> = { "body.md": "/trunk merge\n", "note.md": "Merged after review.\n", "payload.json": '{"body":"/trunk merge"}', "query.json": '{"query":"mutation { mergePullRequest(input: {}) { clientMutationId } }"}', "merge.graphql": "mutation { mergePullRequest(input: {}) { clientMutationId } }", "read.graphql": "query($owner: String!) { repository(owner: $owner, name: \"product\") { id } }", "note.json": '{"body":"Ready for review."}', "read.json": '{"query":"query { viewer { login } }"}', "$F": "Ready for review.\n", "repo-read.graphql": "query($q: String!) { search(query: $q, type: ISSUE, first: 1) { issueCount } } # {repo} :owner", "{repo}.graphql": "query($q: String!) { search(query: $q, type: ISSUE, first: 1) { issueCount } }", "comment.graphql": "mutation($b: String!) { addComment(input: {subjectId: \"x\", body: $b}) { clientMutationId } }", "deep.json": `{"body":"/trunk merge","junk":${"[".repeat(200_000)}${"]".repeat(200_000)}}` };
const workFiles = mkdtempSync(join(tmpdir(), "merge-gate-work-"));
for (const [name, text] of Object.entries(files)) writeFileSync(join(workFiles, name), text);
afterAll(() => rmSync(workFiles, { recursive: true, force: true }));
const io: IntentIO = {
  readText: (path) => path.startsWith("/work/") ? readPayload(join(workFiles, path.slice("/work/".length))) : undefined,
  checkoutRepo: (cwd) => cwd.startsWith("/work") ? "example/product" : cwd.startsWith("/tooling") ? "own/tooling" : undefined,
  aliases: () => ({ m: "pr merge", say: "pr comment", x: "!gh pr merge 7", c: "pr comment $1", ready: "pr comment --body '/trunk merge'", "pr land": "pr merge" }),
};

const bash = (command: string, cwd = "/work") => mergeIntent({ tool_name: "Bash", tool_input: { command }, cwd }, command, exempt, io);
const mcp = (tool: string, input: Record<string, unknown>) => mergeIntent({ tool_name: tool, tool_input: input }, "", exempt, io);
const target = (repository: string, pr: number) => expect.objectContaining({ repository, pr });

describe("which calls enqueue or merge", () => {
  test("a comment with an unread body may repeat its repository but must not name another", () => {
    const comment = 'gh issue comment https://github.com/example/product/issues/7 --body-file "$F"';
    expect(bash(comment + " --repo Example/Product")).toEqual({ targets: [target("example/product", 7)], unreadOnly: true });
    expect(bash(comment + " --repo example/other")).toEqual({ targets: [], refusal: cliReason, unreadOnly: true });
  });

  test("a gate run in the same call as a merge or an enqueue is refused, so a pipe cannot hide its failure", () => {
    for (const command of [
      `hedge proof gate --repo example/product --pr 9 | grep -q pass && ${merging(9, "example/product")}`,
      `hedge proof gate; gh pr comment 9 --repo example/product --body '/trunk merge'`,
      `~/.local/bin/hedge proof gate --json && gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head}`,
      `bun packs/pull-requests/commands/proof.ts gate || true; ${merging(9, "example/product")}`,
      `hedge proof $STEP && ${merging(9, "example/product")}`,
      `bun "$PROOF" gate; ${merging(9, "example/product")}`,
      `timeout 600 hedge proof gate; ${merging(9, "example/product")}`,
      `find . -name proof.ts -exec bun {} gate \\; ; ${merging(9, "example/product")}`,
      `find /engine -exec hedge proof gate \\; ; ${merging(9, "example/product")}`,
      `echo Completed proof gate; ${merging(9, "example/product")}`,
    ]) expect(bash(command).refusal).toBe(batchReason);
    expect(bash("hedge proof gate --repo example/product --pr 9 && gh pr view 9 --repo example/product").refusal).toBeUndefined();
    expect(bash("hedge proof gate --json | gh pr comment 9 --repo example/product --body-file -")).toEqual({ targets: [], refusal: batchReason, unreadOnly: true });
  });

  test("a merge after 40,000 literal pipeline stages still targets its PR", () => {
    expect(bash([...Array(40_000).fill("true"), "gh pr merge 7 --repo example/product"].join(" | "))).toEqual({ targets: [target("example/product", 7)] });
  });

  test("a comment mutation after a 300,000-character name in a query file is still refused", () => {
    writeFileSync(join(workFiles, "long.graphql"), `${"x".repeat(300_000)}\nmutation($b: String!) { addComment(input: {subjectId: "x", body: $b}) { clientMutationId } }`);
    expect(bash("gh api graphql -F query=@long.graphql -f b=\"$B\"").refusal).toBe(graphqlReason);
  });

  test("a run-time body beside a field with a 128,000-character key is still refused", () => {
    expect(bash(`gh api -X PATCH repos/example/product/issues/comments/1 -f ${"x".repeat(128_000)}[]="$V" -f body="$B"`).refusal).toBe(unreadPayloadReason);
    expect(bash(`gh api -X PATCH repos/example/product/issues/comments/1 -f ${"x".repeat(128_000)}[body]="$B"`).refusal).toBe(unreadPayloadReason);
  });

  test("a comment mutation after an unclosed string of 100,000 escaped quotes is still refused", () => {
    writeFileSync(join(workFiles, "slow.graphql"), `"${'\\"'.repeat(100_000)}\nmutation($b: String!) { addComment(input: {subjectId: "x", body: $b}) { clientMutationId } }`);
    expect(bash("gh api graphql -F query=@slow.graphql -f b=\"$B\"").refusal).toBe(graphqlReason);
  });

  test.each([
    ["gh pr comment 7 --repo example/product --body '/trunk merge'"],
    ["gh pr comment 7 --repo example/product --body /trunk\\ merge"],
    ["gh pr comment 7 -R example/product -b '/trunk merge'"],
    ["gh pr comment 7 --repo=example/product --body='/trunk merge'"],
    ["gh issue comment 7 --repo example/product --body '/trunk merge'"],
    ["gh pr comment https://github.com/example/product/pull/7 --body '/trunk merge'"],
    ["gh pr comment 7 --body '/trunk merge'"],
    ["GH_REPO=example/product gh pr comment 7 --body '/trunk merge'"],
    ["gh pr comment 7 --repo example/product --body-file body.md"],
    ["gh pr comment 7 --repo example/product --body-file - <<'EOF'\n/trunk merge\nEOF"],
    ["printf '/trunk merge' > new.md && gh pr comment 7 --repo example/product -F new.md"],
    ["sh -c \"gh pr comment 7 --repo example/product --body '/trunk merge'\""],
    ["cd /work && gh pr comment 7 --body '/trunk merge'"],
    ["gh api repos/example/product/issues/7/comments -f body='/trunk merge'"],
    ["gh api -X POST repos/example/product/issues/7/comments -F 'body=/trunk merge'"],
    ["gh api repos/example/product/issues/7/comments -F body=@body.md"],
    ["gh api repos/example/product/issues/7/comments --field body=@body.md"],
    ["gh api repos/example/product/issues/7/comments -F body=@missing.md"],
    ["gh api repos/example/product/issues/7/comments --input payload.json"],
    ["gh api repos/{owner}/{repo}/issues/7/comments -f body='/trunk merge'"],
    ["gh api -X PUT repos/example/product/pulls/7/merge"],
    ["gh pr merge 7 --repo example/product --squash"],
    ["gh pr merge 7 --repo example/product --auto --squash"],
    ["gh pr merge 7 --repo example/product --squash --disable-auto=false"],
    ["printf '/trunk merge' | gh pr comment 7 -R example/product -F -"],
    ["cat payload.json | gh api repos/example/product/issues/7/comments --input -"],
    ["gh m 7 -R example/product --squash"],
    ["gh say 7 -R example/product --body '/trunk merge'"],
    ["gh pr comment 7 --repo example/product --body '  /trunk merge'"],
    ["gh pr comment 7 --repo example/product --body $'Ready.\\r\\n/trunk merge'"],
    ["printf '/trunk merge\\n' | gh pr comment 7 -R example/product -F /dev/stdin"],
    ["printf '/trunk merge' | gh pr comment 7 -R example/product --body-file /dev/fd/0"],
    ["printf '/trunk merge' | gh pr comment 7 -R example/product -F /proc/self/fd/0"],
    ["cat payload.json | gh api repos/example/product/issues/7/comments --input /dev/stdin"],
    ["printf '/trunk merge' | gh api repos/example/product/issues/7/comments -F body=@-"],
    ["printf '/trunk merge' | gh api repos/example/product/issues/7/comments -F body=@/dev/stdin"],
    ["gh pr merge 7 --repo example/product --squash --disable-auto=0"],
    ["gh pr merge 7 --repo example/product --squash --disable-auto=f"],
    ["gh pr merge 7 --repo example/product --squash --disable-auto=FALSE"],
    ["gh pr comment 7 --repo example/product --body \"$(echo /trunk merge)\""],
    ["gh pr comment 7 --repo example/product --body \"$(printf '/trunk merge')\""],
    ["B='/trunk merge'; gh pr comment 7 --repo example/product --body \"$B\""],
    ["gh pr comment 7 --repo example/product --body \"`echo /trunk merge`\""],
    ["gh api repos/example/product/issues/7/comments -f body=\"$(echo /trunk merge)\""],
    ["zsh -c 'B=\"/trunk merge\"; gh pr comment 7 --repo example/product --body \"$~B\"'"],
    ["zsh -c 'B=\"/trunk merge\"; gh pr comment 7 --repo example/product --body \"$^B\"'"],
    ["bash -c \"echo $X; xargs $'gh' pr comment 7 --repo example/product --body '/trunk merge' < /dev/null\""],
  ])("%s targets example/product#7", (command) => {
    expect(bash(command)).toMatchObject({ targets: [target("example/product", 7)] });
  });

  test("a body in $\"…\" locale quotes is refused, since Bash translates it by the locale", () => {
    expect(bash("gh pr comment 7 --repo example/product --body $\"/trunk merge\"").refusal).toBe(localeQuoteReason);
  });

  test.each([
    ["gh pr comment 7 --repo example/product --body '/trunk cancel'"],
    ["gh pr comment 7 --repo example/product --body 'Waiting for CI before the next step.'"],
    ["gh pr comment 7 --repo example/product --body-file note.md"],
    ["gh pr merge 7 --repo example/product --disable-auto"],
    ["gh pr merge 7 --repo example/product --disable-auto=1"],
    ["gh pr merge 7 --repo example/product --disable-auto=True"],
    ["gh pr merge --disable-auto"],
    ["gh pr -R example/product merge 7 --squash --disable-auto"],
    ["gh api repos/example/product/pulls/7/merge"],
    ["gh api repos/example/product/issues/7/comments"],
    ["gh pr view 7 --repo example/product"],
    ["curl -s https://api.github.com/repos/example/product/pulls/7/merge"],
    ["curl -fsSL -H 'Accept: application/json' -o out.json https://api.github.com/repos/example/product/pulls/7/merge"],
    ["curl -X GET https://api.github.com/repos/example/product/pulls/7/merge"],
    ["wget -qO- --header='Accept: application/json' https://api.github.com/repos/example/product/pulls/7/merge"],
    ["gh pr comment 7 --repo example/product --body Owners=@octocat"],
    ["gh pr comment 7 --repo example/product --body 'Thanks, cc=@octocat'"],
    ["gh issue comment 7 --repo example/product -b x=@octocat"],
    ["gh api repos/example/product/issues/7/comments -f body=@octocat"],
    ["gh api repos/example/product/issues/7/comments --raw-field body=@octocat"],
    ["gh pr review 7 --repo example/product --comment --body Owners=@octocat"],
    ["echo done"],
  ])("%s enqueues nothing the gate checks", (command) => {
    expect(bash(command)).toEqual({ targets: [] });
  });

  test.each([
    ["gh pr comment 7 --repo own/tooling --body '/trunk merge'", "own/tooling"],
    ["gh pr merge 7 --repo Example/Notes --squash", "Example/Notes"],
  ])("%s in an exempt repository parses as an exempt target, which the hook checks only for gaps an agent accepted", (command, repository) => {
    expect(bash(command)).toEqual({ targets: [], exempt: [target(repository, 7)] });
  });

  test.each([
    ["trunk merge 7", cliReason],
    ["~/.cache/trunk/trunk merge --pr 7", cliReason],
    ["curl -X POST https://api.github.com/repos/example/product/issues/7/comments -d '{\"body\":\"/trunk merge\"}'", rawReason],
    ["curl -X PUT https://api.github.com/repos/example/product/pulls/7/merge", rawReason],
    ["curl -sXPUT https://api.github.com/repos/example/product/pulls/7/merge", rawReason],
    ["curl -sd '{}' https://api.github.com/repos/example/product/pulls/7/merge", rawReason],
    ["curl -sd '{\"body\":\"/trunk merge\"}' https://api.github.com/repos/example/product/issues/7/comments", rawReason],
    ["curl -s -d'{\"body\":\"/trunk merge\"}' https://api.github.com/repos/example/product/issues/7/comments", rawReason],
    ["curl -s -XPUT https://api.github.com/repos/example/product/pulls/7/merge", rawReason],
    ["curl -O -d x https://api.github.com/repos/example/product/pulls/7/merge", rawReason],
    ["curl -X GET -X PUT https://api.github.com/repos/example/product/pulls/7/merge", rawReason],
    ["wget --method=PUT https://api.github.com/repos/example/product/pulls/7/merge", rawReason],
    ["wget -H --post-data='{\"body\":\"/trunk merge\"}' https://api.github.com/repos/example/product/issues/7/comments", rawReason],
    ["gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'", graphqlReason],
    ["gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {pullRequestId: \"x\"}) { clientMutationId } }'", graphqlReason],
    ["gh api graphql -f query='mutation { addComment(input: {subjectId: \"x\", body: \"/trunk merge\"}) { clientMutationId } }'", graphqlReason],
    ["gh api -X PATCH repos/example/product/issues/comments/1 -f body='/trunk merge'", otherEndpointReason],
    ["gh pr review 7 --repo example/product --comment -b '/trunk merge'", otherEndpointReason],
    ["env -S 'gh pr merge 7 -R example/product --squash'", splitStringReason],
    ["env --split-string='gh pr merge 7 -R example/product'", splitStringReason],
    ["/usr/bin/env -S 'gh pr merge 7 -R example/product --squash'", splitStringReason],
    ["env -uFOO -S'gh pr merge 7 -R example/product'", splitStringReason],
    ["gh x", shellAliasReason],
    ["gh c 7 --body '/trunk merge'", shellAliasReason],
    ["gh ready 7 -R example/product", shellAliasReason],
    ["gh pr land 7 -R example/product", shellAliasReason],
    ["curl -X POST https://api.github.com/repos/example/product/issues/7/comments -d @missing.json", rawReason],
    ["curl https://api.github.com/repos/example/product/issues/7/comments --data-binary @payload.json", rawReason],
    ["curl https://api.github.com/graphql --json @query.json", rawReason],
    ["make-body | curl https://api.github.com/repos/example/product/issues/7/comments -d @-", rawReason],
    ["make-query | gh api graphql --input -", graphqlReason],
    ["gh api graphql -F query=@missing.graphql", graphqlReason],
    ["B='/trunk merge'; gh api --hostname \"$H\" repos/example/product/pulls/7/comments/1/replies -f body=\"$B\"", otherEndpointReason],
    ["B='/trunk merge'; gh api repos/example/product/pulls/7/comments/1/replies -f body=\"$B\"", otherEndpointReason],
    ["gh api repos/example/product/pulls/7/comments/1/replies -f body=\"After CI, run /trunk merge on $PR.\"", otherEndpointReason],
    ["B='/trunk merge'; gh api \"$E\" -f query='mutation($b: String!) { addComment(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f b=\"$B\"", otherEndpointReason],
  ])("%s is refused outright", (command, reason) => {
    expect(bash(command).refusal).toBe(reason);
  });

  test.each([
    ["B=$(cat body.md); gh pr comment 7 --repo example/product --body \"$B\""],
    ["gh pr comment 7 --repo example/product --body \"$(cat body.md)\""],
    ["gh pr comment 7 --repo example/product --body \"$(cat note.md) Ready for review.\""],
    ["gh pr comment 7 --repo example/product --body=$B"],
    ["gh pr comment 7 --repo example/product -b\"${B}\""],
    ["gh pr comment 7 --repo example/product --body \"`cat body.md`\""],
    ["gh pr comment 7 --repo example/product --body $B"],
    ["bash -c \"gh pr comment 7 --repo example/product --body '$(cat body.md)'\""],
    ["eval \"gh pr comment 7 --repo example/product --body '$B'\""],
    ["bash <<EOF\ngh pr comment 7 --repo example/product --body '$B'\nEOF"],
    ["echo \"gh pr comment 7 --repo example/product --body '$B'\" | sh"],
    ["cat args.txt | xargs gh pr comment 7 --repo example/product --body x"],
    ["gh issue comment 7 --repo example/product -b \"$B\""],
    ["gh pr comment 7 --repo example/product --body-file - <<EOF\n$(cat body.md)\nEOF"],
    ["gh pr comment 7 --repo example/product --body-file - <<EOF\nReady.\n$B\nEOF"],
    ["gh pr comment 7 --repo example/product -F - <<< \"$B\""],
    ["sh -c 'gh pr comment 7 --repo example/product --body \"$B\"'"],
    ["gh api repos/example/product/issues/7/comments -f body=\"$B\""],
    ["gh api repos/example/product/issues/7/comments -F \"body=$(cat body.md)\""],
    ["gh api repos/example/product/issues/7/comments --raw-field body=`cat body.md`"],
    ["gh pr comment 7 --repo example/product --body-file \"$F\""],
    ["bash -c \"X=\\$(gh pr comment 7 --repo example/product --body '$B')\""],
    ["bash -c \"gh pr comment 7 --repo example/product -F - <<'EOF'\n$B\nEOF\""],
    ["bash -c \"gh pr comment 7 --repo example/product -F - <<< '$B'\""],
    ["bash -c \"gh pr comment 7 --repo example/product --body '`cat body.md`'\""],
    ["gh pr comment 7 --repo example/product --body \"$\\\nB\""],
    ["gh pr comment 7 --repo example/product --body $\\\nB"],
  ])("a comment body built at run time is checked as an unread body: %s", (command) => {
    expect(bash(command)).toEqual({ targets: [target("example/product", 7)], unreadOnly: true });
  });

  test.each([
    ["gh pr review 7 --repo example/product --comment --body \"$B\"", unreadPayloadReason],
    ["gh pr review 7 --repo example/product --approve -b \"$(cat body.md)\"", unreadPayloadReason],
    ["gh api -X PATCH repos/example/product/issues/comments/1 -f body=\"$B\"", unreadPayloadReason],
    ["gh api -X PATCH repos/example/product/pulls/7 -f body=\"$(cat body.md)\"", unreadPayloadReason],
    ["gh api repos/example/product/pulls/7/reviews -f event=COMMENT -f \"comments[][body]=$B\"", unreadPayloadReason],
    ["Q=$(cat merge.graphql); gh api graphql -f query=\"$Q\"", graphqlReason],
    ["gh api graphql -F query=\"$(cat merge.graphql)\"", graphqlReason],
    ["gh api graphql -f query=\"`cat merge.graphql`\"", graphqlReason],
    ["gh api graphql -f query='mutation($b: String!) { addComment(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f b=\"$B\"", graphqlReason],
    ["gh api graphql -f 'query=query { viewer { login } }' -f \"$K=$V\"", graphqlReason],
    ["gh api graphql -F query=@comment.graphql -f b=\"$B\"", graphqlReason],
    ["gh api graphql -F query=@- -f owner=\"$OWNER\" <<< \"$Q\"", graphqlReason],
    ["gh api graphql -f 'query=mutation,($b: String!) { addComment(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f b=\"$B\"", graphqlReason],
    ["gh api graphql -f 'query=mutation # c\n($b: String!) { addComment(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f b=\"$B\"", graphqlReason],
    ["gh api graphql -f 'query=query A { viewer { login } } mutation B($b: String!) { addComment(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f operationName=B -f b=\"$B\"", graphqlReason],
    ["cat body.md | gh pr review 7 --repo example/product --comment -F -", unreadPayloadReason],
    ["gh api graphql -f 'query=query A { viewer { login } },mutation B($b: String!) { addComment(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f operationName=B -f b=\"$B\"", graphqlReason],
    ["cat args.txt | xargs gh api repos/example/product/issues/7/comments", unreadPayloadReason],
    ["echo body=x | xargs gh api repos/example/product/issues/comments/1 -X PATCH -f", unreadPayloadReason],
    ["gh api -X PATCH repos/example/product/issues/comments/1 -f \"$K=$V\"", unreadPayloadReason],
    ["gh api graphql -f 'query=mutation($t: ID!, $b: String!) { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $t, body: $b}) { comment { id } } }' -f t=x -f b=\"$B\"", graphqlReason],
    ["gh api graphql -f 'query=mutation($id: ID!) { submitPullRequestReview(input: {pullRequestReviewId: $id, event: COMMENT}) { clientMutationId } }' -f id=\"$ID\"", graphqlReason],
    ["gh api graphql -f 'query=mutation($b: String!) { updateIssueComment(input: {id: \"x\", body: $b}) { clientMutationId } }' -f b=\"$B\"", graphqlReason],
    ["gh api graphql -f 'query=mutation($b: String!) { updatePullRequest(input: {pullRequestId: \"x\", body: $b}) { clientMutationId } }' -f b=\"$B\"", graphqlReason],
    ["gh api graphql -f query=\"mutation { resolveReviewThread(input: {threadId: \\\"$T\\\"}) { thread { isResolved } } }\"", graphqlReason],
    ["gh api graphql -f query=\"query A { repository(owner: \\\"example\\\", name: \\\"product\\\") { pullRequest(number: $n) { id } } }\"", graphqlReason],
    ["gh api graphql -F query=@\"$F\"", graphqlReason],
    ["gh api \"$R/1/replies\" -f body=\"$A\"", unreadPayloadReason],
    ["gh api -X PATCH repos/example/product/issues/7 -f body=\"$B\"", unreadPayloadReason],
    ["gh api repos/example/product/pulls/7/reviews/1/events -f event=COMMENT -f body=\"$B\"", unreadPayloadReason],
    ["gh api repos/{owner}/{repo}/issues/{branch}/comments -f body=\"$B\"", unreadPayloadReason],
    ["gh api repos/example/product/issues/%37/comments -f body=\"$B\"", unreadPayloadReason],
    ["gh api repos/example/product/pulls/7/comments/1/replies/../../../../../issues/7/comments -f body=\"$B\"", unreadPayloadReason],
    ["gh api repos/example/product/commits/abc/comments -f body=\"$B\"", unreadPayloadReason],
    ["gh api -X PATCH repos/example/product/pulls/7 --input \"$F\"", unreadPayloadReason],
    ["gh api graphql -f query='{ viewer { login } }' -f \"$KEY=x{ a }\"", graphqlReason],
    ["gh api graphql -f Query='{ viewer { login } }' -f b=\"$B\"", graphqlReason],
    ["gh api graphql -F query='mutation($b: String!) { {repo}(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f b=\"$B\"", graphqlReason],
    ["gh api graphql --field query='mutation($b: String!) { :repo(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f b=\"$B\"", graphqlReason],
    ["gh api graphql -f query={viewer{login$X}}", graphqlReason],
    ["gh api graphql -f query=\"{ viewer { login } }\"$X", graphqlReason],
    ["gh api graphql -f \"query={ viewer { login\"$X\" } }\"", graphqlReason],
    ["gh api graphql -f \"query={ viewer { login } } $@\"", graphqlReason],
    ["gh api graphql -f \"query={ viewer { login } } ${args[@]}\"", graphqlReason],
    ["gh api graphql -f query=\"query{repository(owner:\\\"example\\\",name:\\\"product\\\"){pullRequest(number:$n){id}}}\"", graphqlReason],
    ["gh api graphql -f query=\" { repository(owner: \\\"example\\\", name: \\\"product\\\") { pullRequest(number: $n) { id } } }\"", graphqlReason],
    ["gh api repos/example/product/pulls/7/comments/1/replies$S -f body=\"$B\"", unreadPayloadReason],
    ["gh api \"https://$H/repos/example/product/pulls/7/comments/1/replies\" -f body=\"$B\"", unreadPayloadReason],
    ["gh api \"https://api.github.com$X/repos/example/product/pulls/7/comments/1/replies\" -f body=\"$B\"", unreadPayloadReason],
    ["printf x | xargs gh api repos/example/product/pulls/7/comments/1/replies -f body=", unreadPayloadReason],
    ["gh api graphql -f 'query=mutation($b: String!) { query addComment(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f b=\"$B\"", graphqlReason],
    ["gh api graphql -f query=$'mutation($b: String!) { # c\\raddComment(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f b=\"$B\"", graphqlReason],
    ["gh api graphql -f query=$'mutation($b: String!) { resolveReviewThread(input: {threadId: \"x\\\\\\naddComment(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f b=\"$B\"", graphqlReason],
    ["gh api repos/example/product/pulls/7/comments/1/replies --input missing.json", unreadPayloadReason],
    ["cat args.txt | xargs gh api", unreadPayloadReason],
  ])("a review, comment edit or GraphQL call whose body or query is built at run time is refused: %s", (command, reason) => {
    expect(bash(command).refusal).toBe(reason);
  });

  test.each([
    ["gh pr comment 7 --repo example/product --body 'Costs $5, see `merge-gate`.'"],
    ["gh pr comment 7 --repo example/product --body \"Costs \\$5, see \\`merge-gate\\`.\""],
    ["gh pr comment 7 --repo example/product --body $'Costs $5.\\n'"],
    ["gh pr comment 7 --repo example/product --body-file - <<'EOF'\nUses $HOME and $(date).\nEOF"],
    ["gh pr comment 7 --repo example/product --body-file - <<EOF\nReady for review.\nEOF"],
    ["gh pr comment 7 --repo example/product --body-file note.md"],
    ["gh pr comment \"$PR\" --repo example/product --body 'Ready for review.'"],
    ["gh pr review 7 --repo example/product --approve --body 'Looks good.'"],
    ["gh pr edit 7 --repo example/product --body-file note.md --add-label \"$LABEL\""],
    ["gh api graphql -f query='query($owner: String!) { repository(owner: $owner, name: \"product\") { id } }' -f owner=\"$OWNER\""],
    ["gh api -X POST repos/example/product/git/refs -f ref=refs/heads/next -f sha=\"$(git rev-parse HEAD)\""],
    ["gh api repos/example/product/issues/7/comments -F body=@note.md"],
    ["gh pr edit 7 --repo example/product --title \"Notes for $USER\" --body '$USER'"],
    ["gh pr comment 7 --repo example/product --body \"Currency symbol: $\""],
    ["gh pr comment 7 --repo example/product --body Costs\\ 5$"],
    ["gh pr comment 7 --repo example/product -F - <<EOF\nCurrency symbol: $\nEOF"],
    ["gh pr comment 7 --repo example/product -F - <<< \"Currency symbol: $\""],
    ["gh api graphql -F query=@read.graphql -f owner=\"$OWNER\""],
    ["gh api graphql -f 'query=query($owner: String!) { repository(owner: $owner, name: \"mutation\") { id } }' -f owner=\"$OWNER\""],
    ["gh api -X PATCH repos/example/product/pulls/7 --input note.json -f body=\"$NOTE\""],
    ["gh api graphql -f 'query=query($q: String!) { search(query: $q, type: REPOSITORY, first: 1) { repositoryCount } } # mutation (x)' -f q=\"$Q\""],
    ["gh api graphql -f 'query=query($n: Int!) { search(query: \"mutation testing\", type: REPOSITORY, first: $n) { repositoryCount } }' -F n=\"$N\""],
    ["gh api graphql --input read.json -f owner=\"$OWNER\""],
    ["gh api graphql -F query=@- -f owner=\"$OWNER\" <<'EOF'\nquery($owner: String!) { repository(owner: $owner, name: \"product\") { id } }\nEOF"],
    ["gh api graphql -F query=@- -f owner=\"$OWNER\" <<< 'query { viewer { login } }'"],
    ["gh api graphql -f 'query=# mutation example\nquery { viewer { login } }' -f owner=\"$OWNER\""],
    ["gh api graphql -f 'query=query mutation($n: Int!) { repository(owner: \"example\", name: \"product\") { pullRequest(number: $n) { id } } }' -F n=\"$N\""],
    ["gh api graphql -f 'query=query($n: Int!) { search(query: \"} mutation\", type: REPOSITORY, first: $n) { repositoryCount } }' -F n=\"$N\""],
    ["gh pr edit 7 --repo example/product --body 'After CI, run `/trunk merge`.'"],
    ["gh pr edit 7 --repo example/product --body 'Ready for review.' <<EOF\n/trunk merge\nEOF"],
    ["bash -c \"gh pr comment 7 --repo example/product --body 'Ready for review.'\""],
    ["bash <<'EOF'\ngh pr comment 7 --repo example/product --body '$B'\nEOF"],
    ["echo \"gh pr comment 7 --repo example/product --body 'Ready for review.'\" | sh"],
    ["echo \"gh pr comment 7 --repo example/product --body 'Ready for review.'\" | sh -s \"$X\""],
    ["echo \"gh pr comment 7 --repo example/product --body 'Ready for review.'\" | tee \"$LOG\" | sh"],
    ["echo \"gh pr comment 7 --repo example/product --body 'Costs \\$5'\" | tee -a \"$LOG\" | sh"],
    ["bash -c \"gh api graphql -H 'X-Trace: $TRACE' -f query='{ viewer { login } }'\""],
    ["timeout 380 bash -c \"until [ \\\"\\$(gh api repos/example/product/commits/$SHA/check-runs --jq .total_count)\\\" -gt 0 ]; do sleep 30; done\""],
    ["gh pr edit 7 --repo example/product --body \"$(cat body.md)\""],
    ["gh issue edit 7 --repo example/product --body-file \"$S/body.md\""],
    ["gh api graphql -f 'query=mutation($t: ID!) { resolveReviewThread(input: {threadId: $t}) { thread { isResolved } } }' -f t=\"$T\""],
    ["gh api graphql -f 'query=mutation($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { clientMutationId } }' -f id=\"$ID\""],
    ["gh api graphql -f 'query=mutation($id: ID!) { updatePullRequestBranch(input: {pullRequestId: $id}) { clientMutationId } }' -f id=\"$ID\""],
    ["gh api graphql -f 'query=mutation($t: ID!) { resolveReviewThread(input: {threadId: $t}) { thread { body: id } } } # addComment(input: {})' -f t=\"$T\""],
    ["gh api graphql -f 'query=query($n: Int!) { search(query: \"addComment(input: {})\", type: REPOSITORY, first: $n) { repositoryCount } }' -F n=\"$N\""],
    ["gh api repos/example/product/pulls/7/comments/1/replies -f body=\"$A\""],
    ["printf 'x' | gh api -X PATCH repos/example/product/pulls/7 --input note.json -F note=@-"],
    ["gh api graphql -f query='query($q: String!) { search(query: $q, type: ISSUE, first: 1) { issueCount } } # {repo}' -f q=\"$Q\""],
    ["gh api graphql -F query=@repo-read.graphql -f q=\"$Q\""],
    ["gh api graphql -F query=@'{repo}.graphql' -f q=\"$Q\""],
    ["gh api https://api.github.com/repos/example/product/pulls/7/comments/1/replies -f body=\"$B\""],
    ["gh api graphql -f query='mutation($id: ID!, $b: String!) { addComment(input: {subjectId: $id, body: $b}) { clientMutationId } }' -f id=X -F b=@note.md"],
    ["gh api graphql -f 'query=mutation UpdateReviewThread($t: ID!) { resolveReviewThread(input: {threadId: $t}) { thread { isResolved } } }' -f t=\"$T\""],
    ["gh api graphql -f 'query=mutation addComment($t: ID!) { resolveReviewThread(input: {threadId: $t}) { thread { isResolved } } }' -f t=\"$T\""],
    ["gh api graphql -f 'query=query($n: Int!) { addComment: repository(owner: \"example\", name: \"product\") { pullRequest(number: $n) { id } } }' -F n=\"$N\""],
    ["gh api graphql -f 'query=mutation($t: ID!) { resolveReviewThread(input: {threadId: $t, clientMutationId: \"\"\"has \\\"\"\" addComment( inside\"\"\"}) { thread { isResolved } } }' -f t=\"$T\""],
    ["gh api graphql -f query=$'mutation($t: ID!) { resolveReviewThread(input: {threadId: $t, clientMutationId: \"\"\"one\\naddComment( two\"\"\"}) { thread { isResolved } } }' -f t=\"$T\""],
    ["timeout 380 bash -c \"until gh api 'repos/example/product/commits/$SHA/check-runs' --jq '.total_count'; do sleep 30; done\""],
    ["gh api -X PATCH repos/example/product/pulls/comments/1 -f body=\"Fixed in $SHA.\""],
    ["echo '{\"pull_requests\":[7,8]}' | gh api -X POST repos/example/product/stacks --input -"],
    ["make-body | gh api -X PATCH repos/example/product/pulls/7 --input -"],
    ["cat release.json | gh api repos/example/product/releases --input -"],
    ["jq -n '{ref:\"main\"}' | gh api -X POST repos/example/product/actions/workflows/ci.yml/dispatches --input -"],
  ])("a literal body, literal path or literal heredoc posts without a check: %s", (command) => {
    expect(bash(command)).toEqual({ targets: [] });
  });

  test("a cd before the call moves it to that checkout's repository, out of an exempt one", () => {
    expect(bash("cd /work/product && gh pr merge 7 --squash", "/tooling")).toEqual({ targets: [target("example/product", 7)] });
    expect(bash("cd /tooling && gh pr merge 7 --squash", "/work")).toEqual({ targets: [], exempt: [target("own/tooling", 7)] });
    expect(bash("(cd /tooling) && gh pr merge 7 --squash", "/work")).toEqual({ targets: [target("example/product", 7)] });
    expect(bash("(cd /tooling; true); gh pr merge 7", "/work")).toEqual({ targets: [target("example/product", 7)] });
    expect(bash("pushd /work/product && gh pr merge 7", "/tooling")).toEqual({ targets: [target("example/product", 7)] });
    expect(bash("pushd /tooling && popd && gh pr merge 7", "/work")).toEqual({ targets: [target("example/product", 7)] });
    const checkoutRepo = (cwd: string) => cwd.startsWith(`${homedir()}/dev/product`) ? "example/product" : io.checkoutRepo(cwd);
    const command = "cd ~/dev/product && gh pr merge 7 --squash";
    expect(mergeIntent({ tool_name: "Bash", tool_input: { command }, cwd: "/tooling" }, command, exempt, { ...io, checkoutRepo })).toEqual({ targets: [target("example/product", 7)] });
  });

  test("a merge or enqueue that names no PR is refused, since the gate cannot check it", () => {
    expect(bash("gh pr comment --body '/trunk merge'").refusal).toContain("without naming the PR");
    expect(bash("gh pr merge --squash").refusal).toContain("without naming the PR");
    expect(bash("gh pr comment 7 --body '/trunk merge'", "/elsewhere").refusal).toContain("without naming the PR");
  });

  test("GitHub MCP tools: a comment that posts /trunk merge and a merge tool target the PR", () => {
    expect(mcp("mcp__github__add_issue_comment", { owner: "example", repo: "product", issue_number: 7, body: "/trunk merge" })).toEqual({ targets: [target("example/product", 7)] });
    expect(mcp("mcp__plugin_github_github__merge_pull_request", { owner: "example", repo: "product", pullNumber: 7 })).toEqual({ targets: [target("example/product", 7)] });
    expect(mcp("mcp__github__add_issue_comment", { owner: "example", repo: "product", issue_number: 7, body: "Thanks" })).toEqual({ targets: [] });
    expect(mcp("mcp__github__merge_pull_request", { owner: "example", repo: "product" }).refusal).toContain("without naming the PR");
    expect(mcp("mcp__github__create_pull_request_review", { owner: "example", repo: "product", pullNumber: 7, body: "/trunk merge" }).refusal).toBe(otherEndpointReason);
  });

  test("T3 Code's PR tools: a merge, an auto-merge, a stack merge and a PR comment that posts /trunk merge target the PR, on either server name", () => {
    const merge = { repository: "example/product", number: 7, expectedHeadSha: head };
    expect(mcp("mcp__t3-code__pull_request_merge", merge)).toEqual({ targets: [target("example/product", 7)] });
    expect(mcp("mcp__t3_code__pull_request_merge", merge)).toEqual({ targets: [target("example/product", 7)] });
    expect(mcp("mcp__t3-code__pull_request_merge", { ...merge, auto: true, method: "squash" })).toEqual({ targets: [target("example/product", 7)] });
    expect(mcp("mcp__t3-code__pull_request_merge", { ...merge, stack: true, environmentId: "box-2" })).toEqual({ targets: [target("example/product", 7)] });
    expect(mcp("mcp__t3-code__pull_request_merge", { ...merge, repository: "own/tooling" })).toEqual({ targets: [], exempt: [target("own/tooling", 7)] });
    expect(mcp("mcp__t3-code__pull_request_respond", { repository: "example/product", number: 7, body: "Ready.\n/trunk merge" })).toEqual({ targets: [target("example/product", 7)] });
  });

  test("a T3 merge or /trunk merge comment that leaves T3 to pick the PR is refused, since the gate cannot check it", () => {
    for (const input of [
      { expectedHeadSha: head },
      { owner: "example", repo: "product", pullNumber: 7, expectedHeadSha: head },
    ]) expect(mcp("mcp__t3-code__pull_request_merge", input).refusal).toBe("Hedge blocked this merge: missing or invalid T3 target fields `repository` (owner/repo) and `number` (positive integer).");
    for (const input of [{ number: 7 }, { repository: "https://github.com/example/product", number: 7 }]) {
      expect(mcp("mcp__t3-code__pull_request_merge", { ...input, expectedHeadSha: head }).refusal).toBe("Hedge blocked this merge: missing or invalid T3 target fields `repository` (owner/repo).");
    }
    for (const number of [undefined, "7", 0]) {
      expect(mcp("mcp__t3-code__pull_request_merge", { repository: "example/product", number, expectedHeadSha: head }).refusal).toBe("Hedge blocked this merge: missing or invalid T3 target fields `number` (positive integer).");
    }
    expect(mcp("mcp__t3-code__pull_request_respond", { body: "/trunk merge" }).refusal).toContain("posts `/trunk merge` without naming the PR");
  });

  test.each([["\r/trunk merge"], ["\v/trunk merge"], ["\uFEFF/trunk merge"], ["\u00A0\u2028/trunk merge"]])("a T3 body that T3 trims to /trunk merge counts as one: %j", (body) => {
    const pr = { repository: "example/product", number: 7 };
    expect(mcp("mcp__t3-code__pull_request_respond", { ...pr, body })).toEqual({ targets: [target("example/product", 7)] });
    expect(mcp("mcp__t3-code__pull_request_review", { ...pr, verdict: "comment", comments: [{ path: "a.ts", line: 1, body }] }).refusal).toBe(otherEndpointReason);
    expect(mcp("mcp__t3-code__pull_request_respond", { ...pr, reviewThreadId: "thread-1", body }).refusal).toBe(otherEndpointReason);
  });

  test("a T3 call is read only in the fields T3 posts, each as T3 posts it", () => {
    const pr = { repository: "example/product", number: 7 };
    expect(mcp("mcp__t3-code__pull_request_review", { ...pr, verdict: "comment", body: "\r/trunk merge" })).toEqual({ targets: [] });
    expect(mcp("mcp__t3-code__pull_request_review", { ...pr, verdict: "comment", body: "Looks good.", comments: [{ path: "a.ts", line: 1, body: "Nit.", note: "/trunk merge" }] })).toEqual({ targets: [] });
  });

  test("a T3 reply with a null reviewThreadId, which T3 posts as a PR comment, is gated as one", () => {
    expect(mcp("mcp__t3-code__pull_request_respond", { repository: "example/product", number: 7, reviewThreadId: null, body: "/trunk merge" })).toEqual({ targets: [target("example/product", 7)] });
  });

  test("input nested too deep for a recursive walk is still read, so the hook cannot crash and let the call through", () => {
    const deep = (inside: unknown) => JSON.parse(`${"[".repeat(200_000)}${JSON.stringify(inside)}${"]".repeat(200_000)}`);
    const pr = { repository: "example/product", number: 7 };
    expect(mcp("mcp__t3-code__pull_request_review", { ...pr, verdict: "comment", body: "Looks good.", comments: [{ path: "a.ts", line: 1, body: "/trunk merge", note: deep(null) }] }).refusal).toBe(otherEndpointReason);
    expect(mcp("mcp__t3-code__pull_request_review", { ...pr, verdict: "comment", body: "Looks good.", comments: [{ path: "a.ts", line: 1, body: "Nit.", note: deep(null) }] })).toEqual({ targets: [] });
    expect(mcp("mcp__github__add_issue_comment", { owner: "example", repo: "product", issue_number: 7, body: "/trunk merge", junk: deep(null) })).toEqual({ targets: [target("example/product", 7)] });
    expect(bash("gh api repos/example/product/issues/7/comments --input deep.json")).toEqual({ targets: [target("example/product", 7)] });
    expect(bash("cat deep.json | gh api repos/example/product/issues/7/comments --input -")).toMatchObject({ targets: [target("example/product", 7)] });
  });

  test("a T3 review or review-thread reply that posts /trunk merge is refused, and T3 reads, edits, issue comments and other comments enqueue nothing", () => {
    const pr = { repository: "example/product", number: 7 };
    expect(mcp("mcp__t3-code__pull_request_review", { ...pr, verdict: "comment", body: "/trunk merge" }).refusal).toBe(otherEndpointReason);
    expect(mcp("mcp__t3-code__pull_request_review", { ...pr, verdict: "approve", expectedHeadSha: head, comments: [{ path: "a.ts", line: 1, body: "/trunk merge" }] }).refusal).toBe(otherEndpointReason);
    expect(mcp("mcp__t3-code__pull_request_respond", { ...pr, reviewThreadId: "thread-1", body: "/trunk merge" }).refusal).toBe(otherEndpointReason);
    expect(mcp("mcp__t3-code__pull_request_respond", { ...pr, body: "Thanks, fixed." })).toEqual({ targets: [] });
    expect(mcp("mcp__t3-code__pull_request_respond", { ...pr, reviewThreadId: "thread-1", resolved: true })).toEqual({ targets: [] });
    expect(mcp("mcp__t3-code__pull_request_review", { ...pr, verdict: "approve", expectedHeadSha: head })).toEqual({ targets: [] });
    expect(mcp("mcp__t3-code__pull_request_update", { ...pr, body: "Steps:\n/trunk merge once green", ready: true })).toEqual({ targets: [] });
    expect(mcp("mcp__t3-code__pull_request_read", { ...pr })).toEqual({ targets: [] });
    expect(mcp("mcp__t3-code__pull_request_list", { repository: "example/product" })).toEqual({ targets: [] });
    expect(mcp("mcp__t3-code__pull_request_create", { title: "Merge queue", body: "/trunk merge once green" })).toEqual({ targets: [] });
    expect(mcp("mcp__t3-code__t3_thread_send", { threadId: "t", message: "/trunk merge" })).toEqual({ targets: [] });
    for (const target of [{ url: "https://github.com/example/product/pull/7" }, { url: "https://github.com/example/product/issues/7" }, { key: "ENG-7" }]) {
      expect(mcp("mcp__t3-code__comment_on_issue", { ...target, body: "/trunk merge" })).toEqual({ targets: [] });
    }
    expect(mcp("mcp__other__pull_request_merge", { ...pr, expectedHeadSha: head })).toEqual({ targets: [] });
  });

  test("GitHub MCP reads and PR body edits that name /trunk merge enqueue nothing", () => {
    expect(mcp("mcp__github__search_issues", { query: "/trunk merge", owner: "example", repo: "product" })).toEqual({ targets: [] });
    expect(mcp("mcp__github__update_pull_request", { owner: "example", repo: "product", pullNumber: 7, body: "Steps:\n/trunk merge once green" })).toEqual({ targets: [] });
    expect(mcp("mcp__github__get_pull_request_merge_status", { owner: "example", repo: "product", pullNumber: 7 })).toEqual({ targets: [] });
  });
});

const pulls: Record<number, Pull> = {
  7: { head, base: "layer-1", defaultBranch: "main", open: true },
  6: { head: lower, base: "main", defaultBranch: "main", open: true },
  9: { head, base: "main", defaultBranch: "main", open: true },
};
const gatePass = (pr: number, commit: string, passed = true, at = "2026-11-16T08:00:00Z", base = pulls[pr]?.base ?? "main"): LedgerEvent => ({ type: "gate", engineVersion: "gate-v1", base, repository: "Example/Product", pr, commit, passed, machine: "box-2", at });
const override = (commit: string, mark: Decision["mark"] = "👤", pr = 9): LedgerEvent => ({
  type: "decide", decision: {
    id: `o-${commit.slice(0, 1)}-${mark}`, at: "2026-11-16T08:00:00Z", class: "merge", mark, question: `Merge example/product#${pr} without a gate pass?`, answer: "Override",
    scope: { prs: [`example/product#${pr}`], kinds: ["gate-override"], condition: `${commit}: incident fix, the gate's judge is down` }, where: { thread: "t", message: `m-${commit.slice(0, 1)}`, machine: "hub" },
  },
});

function gate({ ledger = [] as LedgerEvent[], hubDown = false, github = true } = {}): GateIO {
  const home = temp.make("ledger-");
  const file = join(home, ".local/state/hedge/decisions.jsonl");
  mkdirSync(hubDown ? file : join(home, ".local/state/hedge"), { recursive: true });
  if (!hubDown) writeFileSync(file, ledger.map((event) => JSON.stringify(event) + "\n").join(""));
  return {
    pull: async (_repository, pr) => { if (!github) throw new Error("GitHub answered 502"); return pulls[pr]; },
    pullFor: async (_repository, branch) => branch === "layer-1" ? 6 : undefined,
    isIssue: async (_repository, number) => number === 404,
    ledger: () => localLedger(home).read(),
    thread: "t",
    grants: async () => ({ own: "full", granted: "full", repository: { mode: "full", from: "a repository grant" } }),
  };
}
const one = (pr: number, via = "gh pr comment"): MergeIntent => ({ targets: [{ repository: "example/product", pr, via }] });
const risk = (intent: MergeIntent, io: GateIO) => mergeGateRisk(intent, io, "Robin");

describe("the gate pass each layer needs", () => {
  test("no gate run or a failed gate refuses it and names the gate command at the full head and whom to ask", async () => {
    const refusal = await risk(one(9), gate());
    expect(refusal).toContain("has not passed at the head of example/product#9");
    expect(refusal).toContain(`hedge proof gate --repo example/product --pr 9 --commit ${head}`);
    expect(refusal).toContain("ask Robin with the question tool");
  });

  test("a pass another machine copied to the ledger counts, but only at the PR's current head", async () => {
    expect(await risk(one(9), gate({ ledger: [gatePass(9, head)] }))).toBeUndefined();
    expect(await risk(one(9), gate({ ledger: [gatePass(9, older)] }))).toContain("has not passed");
    expect(await risk(one(9), gate({ ledger: [gatePass(8, head)] }))).toContain("has not passed");
  });

  test("a pass recorded against another base, such as before a stacked PR retargeted to main, cannot authorize a merge", async () => {
    const retargeted = await risk(one(9), gate({ ledger: [gatePass(9, head, true, "2026-11-16T08:00:00Z", "layer-1")] }));
    expect(retargeted).toContain("has not passed");
    expect(retargeted).toContain("a pass recorded against another base");
    const { base: _, ...unbound } = gatePass(9, head) as LedgerEvent & { base?: string };
    expect(await risk(one(9), gate({ ledger: [unbound as LedgerEvent] }))).toContain("has not passed");
    expect(await risk(one(9), gate({ ledger: [gatePass(9, head, true, "2026-11-16T08:00:00Z", "layer-1"), gatePass(9, head, true, "2026-11-16T09:00:00Z")] }))).toBeUndefined();
  });

  test.each([undefined, null, 1, "", "gate-v0", "gate-v2", "gate-v1 ", "unknown", true, { version: "gate-v1" }])("a pass from an unrecognized gate engine (%j) cannot authorize a merge", async (engineVersion) => {
    const pass = { ...gatePass(9, head), engineVersion };
    expect(await risk(one(9), gate({ ledger: [pass] }))).toContain("has not passed");
  });

  test("a tied or newer unversioned pass defeats even duplicate current passes in either order", async () => {
    const pass = gatePass(9, head);
    for (const at of [undefined, "2026-11-16T09:00:00Z"]) {
      const old = { ...gatePass(9, head, true, at), engineVersion: undefined };
      for (const ledger of [[pass, pass, old], [old, pass, pass]]) {
        expect(await risk(one(9), gate({ ledger }))).toContain("has not passed");
      }
    }
  });

  test("a failed gate run after a pass at the same head refuses", async () => {
    const later = "2026-11-16T09:00:00Z";
    expect(await risk(one(9), gate({ ledger: [gatePass(9, head, false, later), gatePass(9, head)] }))).toContain("has not passed");
    expect(await risk(one(9), gate({ ledger: [gatePass(9, head, false), gatePass(9, head, true, later)] }))).toBeUndefined();
    expect(await risk(one(9), gate({ ledger: [gatePass(9, head, false), gatePass(9, head)] }))).toContain("has not passed");
  });

  test("a pass from while the mode decided alone counts only while it still does", async () => {
    const onEnd: LedgerEvent = { ...gatePass(9, head), onEnd: true } as LedgerEvent;
    const inMode = (mode: Mode) => async () => mode;
    expect(await risk(one(9), { ...gate({ ledger: [onEnd] }), mode: inMode("auto") })).toBeUndefined();
    expect(await risk(one(9), { ...gate({ ledger: [onEnd] }), mode: inMode("full") })).toBeUndefined();
    for (const io of [{ ...gate({ ledger: [onEnd] }), mode: inMode("supervised") }, gate({ ledger: [onEnd] })]) {
      expect(await risk(one(9), io)).toContain("nor a pass from while the mode let the agent decide alone, auto or full, once it is supervised again");
    }
    expect(await risk(one(9), { ...gate({ ledger: [onEnd, gatePass(9, head, true, "2026-11-16T09:00:00Z")] }), mode: inMode("supervised") })).toBeUndefined();
  });

  test("the top layer of a stack needs every open layer below it to pass at its own head", async () => {
    const refusal = await risk(one(7), gate({ ledger: [gatePass(7, head)] }));
    expect(refusal).toContain("example/product#6 (a lower layer of example/product#7)");
    expect(refusal).toContain(`--pr 6 --commit ${lower}`);
    expect(await risk(one(7), gate({ ledger: [gatePass(7, head), gatePass(6, lower)] }))).toBeUndefined();
  });

  test("a closed layer in the middle is followed, so an open layer below it still needs its pass", async () => {
    const walk = {
      ...gate({ ledger: [gatePass(7, head)] }),
      pull: async (_r: string, pr: number) => pr === 6 ? { ...pulls[6]!, base: "layer-0", open: false } : pr === 5 ? { head: older, base: "main", defaultBranch: "main", open: true } : pulls[pr],
      pullFor: async (_r: string, branch: string) => branch === "layer-1" ? 6 : branch === "layer-0" ? 5 : undefined,
    };
    const refusal = await risk(one(7), walk);
    expect(refusal).toContain(`--pr 5 --commit ${older}`);
    expect(refusal).not.toContain("product#6");
  });

  test("a stack deeper than the walk, or one that loops, is refused, not passed", async () => {
    const chain = (pr: number): Pull => ({ head, base: `layer-${pr - 1}`, defaultBranch: "main", open: true });
    const deep = { ...gate(), pull: async (_r: string, pr: number) => chain(pr), pullFor: async (_r: string, branch: string) => Number(branch.slice(6)) };
    expect(await risk(one(100), deep)).toContain("deeper than 12 PRs");
    expect(await risk(one(100), { ...deep, pullFor: async () => 100 })).toContain("loops back to #100");
  });

  test("an unreadable ledger refuses a direct merge of a PR with no open layer, and names why", async () => {
    const closed = { ...gate({ hubDown: true }), pull: async (): Promise<Pull> => ({ head, base: "main", defaultBranch: "main", open: false }) };
    const merge: MergeIntent = { targets: [{ repository: "example/product", pr: 9, via: "gh pr merge", direct: { head } }] };
    expect(await risk(merge, closed)).toContain("the decision ledger could not be read (EISDIR: illegal operation on a directory, read), so no gate pass counts");
  });

  test("an unreadable ledger refuses a merge, since the ledger holds every gate pass and every gap an agent accepted", async () => {
    expect(await risk(one(9), gate({ hubDown: true }))).toContain("the decision ledger could not be read (EISDIR: illegal operation on a directory, read), so no gate pass counts, and the merge gate cannot tell whether an agent accepted a proof gap in example/product itself");
  });

  test("GitHub not answering refuses the merge; a comment on an issue GitHub shows as no PR passes, and one it hides does not", async () => {
    expect(await risk(one(9), gate({ github: false }))).toContain("could not check it");
    expect(await risk(one(404), gate())).toBeUndefined();
    expect(await risk(one(405), gate())).toContain("cannot read example/product#405");
    expect(await risk(one(404, "gh pr merge"), gate())).toContain("could not check it");
  });

  test("the person's override counts at its head only, and a 🤖, other PR's or voided one never counts", async () => {
    expect(await risk(one(9), gate({ ledger: [override(head)] }))).toBeUndefined();
    expect(await risk(one(9), gate({ ledger: [override(older)] }))).toContain("has not passed");
    expect(await risk(one(9), gate({ ledger: [override(head, "🤖")] }))).toContain("has not passed");
    expect(await risk(one(9), gate({ ledger: [override(head, "👤", 8)] }))).toContain("has not passed");
    expect(await risk(one(9), gate({ ledger: [override(head), { type: "void", id: "o-a-👤", reason: "pushed", at: "2026-11-16T09:00:00Z" }] }))).toContain("has not passed");
  });

  test("a refusal from reading the call needs no GitHub read", async () => {
    expect(await risk({ targets: [], refusal: cliReason }, gate({ github: false }))).toBe(cliReason);
  });

  test("a check that runs past the deadline is refused, never let through", async () => {
    expect(await beforeDeadline(() => new Promise(() => {}), Promise.resolve())).toContain("could not read GitHub and the decision ledger in time");
    expect(await beforeDeadline(async () => { throw new Error("boom"); }, new Promise(() => {}))).toContain("the merge gate failed (boom)");
  });
});

function fakeGh(responses: Record<string, unknown>) {
  const bin = temp.make("bin-");
  writeFileSync(join(bin, "answers.json"), JSON.stringify(responses));
  writeFileSync(join(bin, "gh"), `#!${process.execPath}\nconst [group, ...rest] = process.argv.slice(2);\nconst [path, ...more] = rest.filter((arg) => !arg.startsWith("-"));\n`
    + `if (group !== "api" || !rest.some((arg) => arg === "-i" || arg === "--include") || rest.length !== 2 || more.length) { process.stderr.write("unknown command"); process.exit(1); }\n`
    + `const body = (await Bun.file(${JSON.stringify(join(bin, "answers.json"))}).json())[path];\n`
    + `process.stdout.write(body === undefined ? "HTTP/2.0 404 Not Found\\r\\n\\r\\n{}" : "HTTP/2.0 200 OK\\r\\n\\r\\n" + JSON.stringify(body));\nprocess.exit(body === undefined ? 1 : 0);\n`);
  chmodSync(join(bin, "gh"), 0o755);
  return bin;
}

function homeIn(settings?: unknown) {
  const home = temp.make("home-");
  if (settings !== undefined) {
    mkdirSync(join(home, ".local/state/hedge"), { recursive: true });
    writeFileSync(join(home, ".local/state/hedge/settings.json"), typeof settings === "string" ? settings : JSON.stringify(settings));
  }
  return home;
}

describe("an old standing-order row in the ledger", () => {
  const conductor = "thread:project:map:conductor-1";
  const gap: LedgerEvent = {
    type: "decide", decision: {
      id: "d-agent", at: "2026-11-27T08:00:00Z", class: "proof-gap", mark: "🤖", question: "Accept the live-run gap? example/product#9: only a run from main proves it", answer: "Accept the gap", rejected: "Keep the gap open", reason: "x",
      scope: { prs: ["example/product#9"], kinds: ["live-run"] }, effect: "accept", where: { thread: "lane", machine: "hub" },
    },
  };
  const order: LedgerEvent = {
    type: "decide", decision: {
      id: "d-order", at: "2026-11-27T07:00:00Z", class: "merge", mark: "👤", question: "Standing order (standing-order) for example/maps#7 until 2099-12-31: may this T3 thread merge every PR it merges on your word, gaps an agent accepted included?", answer: '2026-11-27 "Merge on your own"',
      scope: { prs: ["example/maps#7"], kinds: ["standing-order"], condition: "until 2099-12-31" }, where: { thread: conductor, message: "m-order", machine: "hub" },
    },
  };
  const card: LedgerEvent = {
    type: "decide", decision: {
      id: "d-card", at: "2026-11-27T09:00:00Z", class: "merge", mark: "👤", question: mergeCardQuestion({ repository: "example/product", pr: 9 }, head, ["d-agent for live-run"]), answer: '2026-11-27 "Merge"',
      scope: { prs: ["example/product#9"], condition: `${head}: merge card` }, where: { thread: conductor, message: "m-card", machine: "hub" },
    },
  };
  const pass = gatePass(9, head);
  const github: Pick<GateIO, "pull" | "pullFor"> = { pull: async () => pulls[9], pullFor: async () => undefined };
  const mergeIn = async (mode: Mode, ledger: LedgerEvent[]) => {
    const home = homeIn({ "guards.person": "Robin" });
    const granted: ModeGrant = { type: "mode", mode, for: conductor, words: `2026-11-27 "mode ${mode}"`, thread: conductor, message: "m-mode", machine: "hub", at: "2026-11-27T06:00:00Z" };
    writeFileSync(join(home, ".local/state/hedge/decisions.jsonl"), [granted, ...ledger].map((event) => JSON.stringify(event)).join("\n") + "\n");
    const threads = async () => [{ id: conductor, title: conductor, projectId: "product", status: "idle" }];
    return (await mergeGate({ tool_name: "Bash", tool_input: { command: merging(9, "example/product") }, cwd: "/" }, { home, env: { T3CODE_THREAD_ID: conductor }, github, intent: io, threads }))?.hookSpecificOutput.permissionDecisionReason;
  };

  test("lets the thread it was given in merge a gap an agent accepted only on the person's merge card or in mode full", async () => {
    for (const mode of ["auto", "supervised"] as const) {
      const refusal = await mergeIn(mode, [gap, pass, order]);
      expect(refusal).toContain("an agent accepted proof gaps of example/product#9");
      expect(await mergeIn(mode, [gap, pass, order, card])).toBeUndefined();
    }
    const everyRepository: LedgerEvent = { type: "mode", mode: "full", repo: "*", words: '2026-11-27 "mode full"', thread: conductor, message: "m-every", machine: "hub", at: "2026-11-27T06:30:00Z" };
    expect(await mergeIn("supervised", [gap, pass, order, everyRepository])).toContain("an agent accepted proof gaps of example/product#9");
    const granted: LedgerEvent = { type: "mode", mode: "full", for: conductor, words: '2026-11-27 "mode full"', thread: conductor, message: "m-mode", machine: "hub", at: "2026-11-27T06:30:00Z" };
    expect(await mergeIn("auto", [gap, pass, order, granted])).toBeUndefined();
  });
});

describe("the PreToolUse hook", () => {
  const homeWith = homeIn;
  const call = (command: string) => ({ tool_name: "Bash", tool_input: { command }, cwd: "/work" });

  test("denies an enqueue without a gate pass and lets other calls through even while GitHub is down", async () => {
    const where = { home: homeWith({ "guards.person": "Robin" }), env: {}, gate: gate(), intent: io };
    const denied = await mergeGate(call("gh pr comment 9 --repo example/product --body '/trunk merge'"), where);
    expect(denied?.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(denied?.hookSpecificOutput.permissionDecisionReason).toContain("ask Robin");
    expect(await mergeGate(call("gh pr view 9 --repo example/product"), { ...where, gate: gate({ github: false }) })).toBeUndefined();
    expect(await mergeGate(call("gh pr comment 9 --repo example/product --body '/trunk merge'"), { ...where, gate: gate({ ledger: [gatePass(9, head)] }) })).toBeUndefined();
  });

  test("a gate pass counts only through the ledger, so a local record of an older engine with a pass and no ledger row merges nothing", async () => {
    const home = homeWith({ "guards.person": "Robin" });
    const github = { pull: async (_repository: string, pr: number) => pulls[pr], pullFor: async () => undefined };
    const where = { home, env: { HEDGE_SETTINGS: undefined }, github, intent: io };
    const merge = async () => (await mergeGate(call("gh pr comment 9 --repo example/product --body '/trunk merge'"), where))?.hookSpecificOutput.permissionDecisionReason;
    await olderEngineRecord(home, 9, head, { code: 0, reason: "every proof is in", startedAt: "2026-11-16T09:00:00Z" });
    expect(await merge()).toContain("has not passed at the head of example/product#9");
    writeFileSync(join(home, ".local/state/hedge/decisions.jsonl"), JSON.stringify(gatePass(9, head)) + "\n");
    expect(await merge()).toBeUndefined();
  });

  test("outside the hedge CLI, the hook reads the decision ledger through its settings file, so a pass from another machine counts", async () => {
    const home = homeWith({ "guards.person": "Robin" });
    writeFileSync(join(home, ".local/state/hedge/decisions.jsonl"), JSON.stringify(gatePass(9, head)) + "\n");
    const github = { pull: async (_repository: string, pr: number) => pulls[pr], pullFor: async () => undefined };
    const where = { home, env: { HEDGE_SETTINGS: undefined }, github, intent: io };
    expect(await mergeGate(call("gh pr comment 9 --repo example/product --body '/trunk merge'"), where)).toBeUndefined();
    writeFileSync(join(home, ".local/state/hedge/decisions.jsonl"), JSON.stringify(gatePass(9, older)) + "\n");
    expect(await mergeGate(call("gh pr comment 9 --repo example/product --body '/trunk merge'"), where)).toBeDefined();
  });

  test("guards.merge-gate-exempt lets the listed repositories merge without a gate pass", async () => {
    const where = (settings: unknown) => ({ home: homeWith(settings), env: {}, gate: gate(), intent: io });
    expect(await mergeGate(call(merging(9, "own/tooling")), where({ "guards.merge-gate-exempt": "own/*" }))).toBeUndefined();
    expect(await mergeGate(call(merging(9, "own/tooling")), where({}))).toBeDefined();
  });

  test("in an exempt repository, a gap an agent accepted holds the merge until a gate pass at the head shows it gone, and a gap elsewhere reads nothing", async () => {
    const agentGap = (repository: string): LedgerEvent => ({
      type: "decide", decision: {
        id: "d-agent", at: "2026-11-16T08:00:00Z", class: "proof-gap", mark: "🤖", question: `Accept the live-run gap? ${repository}#9: no sandbox`, answer: "Accept the gap", rejected: "Keep the gap open", reason: "x",
        scope: { prs: [`${repository}#9`], kinds: ["live-run"] }, effect: "accept", where: { thread: "t", machine: "hub" },
      },
    });
    const where = (ledger: LedgerEvent[], github = true) => ({ home: homeWith({ "guards.merge-gate-exempt": "own/*" }), env: {}, gate: gate({ ledger, github }), intent: io });
    const merge = (ledger: LedgerEvent[], github = true) => mergeGate(call(merging(9, "own/tooling")), where(ledger, github));
    const pass = (seenGaps?: string[], agentGaps: string[] | undefined = seenGaps && []): LedgerEvent => ({ type: "gate", engineVersion: "gate-v1", base: "main", repository: "own/tooling", pr: 9, commit: head, passed: true, machine: "box-2", at: "2026-11-16T07:30:00Z", ...agentGaps ? { agentGaps } : {}, ...seenGaps ? { seenGaps } : {} });
    expect((await merge([agentGap("own/tooling")]))?.hookSpecificOutput.permissionDecisionReason).toContain(`an agent accepted proof gaps of own/tooling#9 at ${head.slice(0, 12)} (🤖 d-agent for live-run) itself`);
    expect(await merge([agentGap("own/tooling"), pass(["d-agent"])])).toBeUndefined();
    expect(await merge([agentGap("own/tooling"), pass([])])).toBeDefined();
    expect(await merge([agentGap("own/tooling"), pass()])).toBeDefined();
    expect(await merge([agentGap("own/tooling"), pass(["d-agent"], ["d-agent"])])).toBeDefined();
    expect(await merge([agentGap("example/product")])).toBeUndefined();
    expect((await merge([agentGap("example/product")], false))?.hookSpecificOutput.permissionDecisionReason).toContain("could not check it (GitHub answered 502)");
    const word = (answer: string, gaps = "d-agent for live-run"): LedgerEvent => ({
      type: "decide", decision: {
        id: `w-${answer}-${gaps}`, at: "2026-11-16T09:00:00Z", class: "merge", mark: "👤", question: mergeCardQuestion({ repository: "own/tooling", pr: 9 }, head, [gaps]), answer: `2026-11-16 "${answer}"`,
        scope: { prs: ["own/tooling#9"], condition: `${head}: merge card` }, where: { thread: "t", message: `m-${answer}`, machine: "hub" },
      },
    });
    expect(await merge([agentGap("own/tooling"), word("Merge")])).toBeUndefined();
    expect(await merge([agentGap("own/tooling"), word('"Merge"')])).toBeUndefined();
    expect(await merge([agentGap("own/tooling"), word("Keep it open")])).toBeDefined();
    expect(await merge([agentGap("own/tooling"), word("Merge", "d-other for live-run")])).toBeDefined();
    expect(await merge([agentGap("own/tooling"), word("Merge", "d-agent")])).toBeDefined();
    const mistyped = word("Merge");
    if (mistyped.type === "decide") mistyped.decision.question = mergeCardQuestion({ repository: "own/tooling", pr: 9 }, `${head}0`, ["d-agent for live-run"]);
    expect(await merge([agentGap("own/tooling"), mistyped])).toBeDefined();
    expect(await merge([agentGap("own/tooling"), word("Merge", "d-agent2 for live-run")])).toBeDefined();
  });

  test("the person's gate override for the head lifts the hold on a gap an agent accepted, though its card names no gap", async () => {
    const gap: LedgerEvent = { type: "decide", decision: { id: "d-agent", at: "2026-11-16T08:00:00Z", class: "proof-gap", mark: "🤖", question: "Accept the live-run gap? own/tooling#9: no sandbox", answer: "Accept the gap", rejected: "Keep the gap open", reason: "x", scope: { prs: ["own/tooling#9"], kinds: ["live-run"] }, effect: "accept", where: { thread: "t", machine: "hub" } } };
    const incident: LedgerEvent = { type: "decide", decision: { id: "o-incident", at: "2026-11-16T09:00:00Z", class: "merge", mark: "👤", question: `Override the gate for own/tooling#9 at ${head}?`, answer: '2026-11-16 "Override the gate"', scope: { prs: ["own/tooling#9"], kinds: ["gate-override"], condition: `${head}: incident fix, the judge is down` }, where: { thread: "t", message: "m-o", machine: "hub" } } };
    const merge = (ledger: LedgerEvent[]) => mergeGate(call(merging(9, "own/tooling")), { home: homeWith({ "guards.merge-gate-exempt": "own/*" }), env: {}, gate: gate({ ledger }), intent: io });
    expect(await merge([gap])).toBeDefined();
    expect(await merge([gap, incident])).toBeUndefined();
  });

  test("a thread in mode full merges a head with a gap an agent accepted on its own decision, and only in mode full", async () => {
    const gap: LedgerEvent = { type: "decide", decision: { id: "d-agent", at: "2026-11-16T08:00:00Z", class: "proof-gap", mark: "🤖", question: "Accept the live-run gap? example/product#9: no sandbox", answer: "Accept the gap", rejected: "Keep the gap open", reason: "x", scope: { prs: ["example/product#9"], kinds: ["live-run"] }, effect: "accept", where: { thread: "t", machine: "hub" } } };
    const passed: LedgerEvent = { type: "gate", engineVersion: "gate-v1", base: "main", repository: "example/product", pr: 9, commit: head, passed: true, machine: "box-2", at: "2026-11-16T09:00:00Z", agentGaps: ["d-agent"], seenGaps: ["d-agent"] };
    const merge = (mode: Mode, exempt = "") => mergeGate(call(merging(9, "example/product")), { home: homeWith({ "guards.merge-gate-exempt": exempt }), env: {}, gate: { ...gate({ ledger: [gap, passed] }), mode: async () => mode }, intent: io });
    expect(await merge("full")).toBeUndefined();
    expect(await merge("full", "example/*")).toBeUndefined();
    for (const mode of ["auto", "supervised"] as const) expect((await merge(mode))?.hookSpecificOutput.permissionDecisionReason).toContain("an agent accepted proof gaps of example/product#9");
    expect((await mergeGate(call(merging(9, "example/product")), { home: homeWith({}), env: {}, gate: { ...gate(), mode: async () => "full" as const }, intent: io }))?.hookSpecificOutput.permissionDecisionReason).toContain("has not passed");
  });

  test("in an exempt repository, a ledger the hook cannot read refuses the merge, since a gap an agent accepted may hold it", async () => {
    const where = { home: homeWith({ "guards.merge-gate-exempt": "own/*" }), env: {}, gate: gate({ hubDown: true }), intent: io };
    expect((await mergeGate(call(merging(9, "own/tooling")), where))?.hookSpecificOutput.permissionDecisionReason).toContain("the decision ledger could not be read (EISDIR: illegal operation on a directory, read), so no gate pass counts, and the merge gate cannot tell");
  });

  test("settings it cannot read refuse a merge rather than skip the gate, and leave other calls alone", async () => {
    const broken = { home: homeWith("{not json"), env: {}, gate: gate({ ledger: [gatePass(9, head)] }), intent: io };
    const denied = await mergeGate(call(merging(9, "own/tooling")), broken);
    expect(denied?.hookSpecificOutput.permissionDecisionReason).toContain("could not read its settings");
    expect(await mergeGate(call("gh pr view 9 --repo example/product"), broken)).toBeUndefined();
    expect(await mergeGate({ tool_name: "Read", tool_input: { file_path: "/work/body.md" } }, broken)).toBeUndefined();
    expect(await mergeGate(call(merging(9, "own/tooling")), { home: homeWith({ "guards.merge-gate-exempt": 7 }), env: {}, gate: gate(), intent: io })).toBeDefined();
  });
});

test("the merge-gate workflow installs the hook, and the installed script refuses an enqueue it cannot check", async () => {
  const engine = await engineSource();
  const plan = (on: boolean) => resolveEngine([engine, ...skillSources(temp.make("skills-"), engine)], { packs: ["guards"], workflows: { "merge-gate": on } }, devbox);
  const hookSource = (files: ({ target: string } & ({ source: string } | { content: string }))[]) => {
    const file = files.find((item) => item.target === ".config/hedge/hooks/PreToolUse/merge-gate.ts");
    return file && "source" in file ? file.source : undefined;
  };
  const home = temp.make("hook-");
  expect(fullGateInstalled(home)).toBe(false);
  expect(hookSource(plan(false).files)).toBeUndefined();
  const source = hookSource(plan(true).files);
  expect(source).toEndWith("packs/guards/hooks/merge-gate.ts");
  const hooks = join(home, ".config/hedge/hooks/PreToolUse");
  mkdirSync(hooks, { recursive: true });
  symlinkSync(source!, join(hooks, "merge-gate.ts"));
  expect(fullGateInstalled(home)).toBe(true);
  const child = Bun.spawn([process.execPath, source!, "claude"], {
    env: { ...process.env, HOME: temp.make("home-") }, stdin: new Blob([JSON.stringify({ tool_name: "Bash", tool_input: { command: "trunk merge 7" }, cwd: "/" })]), stdout: "pipe",
  });
  const answer = JSON.parse(await new Response(child.stdout).text());
  expect(await child.exited).toBe(0);
  expect(answer.hookSpecificOutput).toEqual({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: cliReason });
});

describe("the hook against GitHub, faked at the gh boundary, and real checkouts, gate runs and ledgers", () => {
  const pull = (sha: string, base = "main", state = "open") => ({ head: { sha }, base: { ref: base, repo: { default_branch: "main" } }, state });
  const laneFull: LedgerEvent = { type: "mode", mode: "full", for: "t", words: '2026-11-16 "mode full"', thread: "t", message: "m-mode", machine: "hub", at: "2026-11-16T06:00:00Z" };
  const machine = (responses: Record<string, unknown>, passes: LedgerEvent[] = [], aliases: Record<string, string> | "unreadable" = {}) => {
    const home = homeIn({ "guards.person": "Robin" });
    writeFileSync(join(home, ".local/state/hedge/decisions.jsonl"), passes.map((event) => JSON.stringify(event)).join("\n") + "\n");
    const bin = fakeGh(responses);
    const where = { home, env: { HEDGE_SETTINGS: undefined, T3CODE_THREAD_ID: "t", PATH: `${bin}:${process.env.PATH}` }, intent: { ...realIntentIO, ghRepo: undefined, aliases: () => aliases === "unreadable" ? undefined : aliases }, threads: async () => [{ id: "t", title: "t", projectId: "product", status: "idle" }] };
    const hook = async (command: string, cwd = "/") => (await mergeGate({ tool_name: "Bash", tool_input: { command }, cwd }, where))?.hookSpecificOutput.permissionDecisionReason;
    const tool = async (tool_name: string, tool_input: Record<string, unknown>) => (await mergeGate({ tool_name, tool_input, cwd: "/" }, where))?.hookSpecificOutput.permissionDecisionReason;
    return Object.assign(hook, { home, bin, tool });
  };
  const pass = (repository: string, pr: number, commit: string, base = "main"): LedgerEvent => ({ type: "gate", engineVersion: "gate-v1", base, repository, pr, commit, passed: true, machine: "box-2", at: "2026-11-16T08:00:00Z" });
  const openHead = (branch: string) => `repos/example/product/pulls?state=open&per_page=2&head=example:${branch}`;
  const closedHead = (branch: string) => `repos/example/product/pulls?state=closed&sort=created&direction=desc&per_page=1&head=example:${branch}`;

  test("a comment passes on an issue GitHub shows, and is refused on a PR without a pass or a target GitHub hides", async () => {
    const hook = machine({ "repos/example/product/issues/4": { number: 4 }, "repos/example/product/pulls/9": pull(head), "repos/example/product/issues/9": { number: 9, pull_request: {} } });
    const enqueue = (number: number) => hook(`gh pr comment ${number} --repo example/product --body '/trunk merge'`);
    expect(await enqueue(4)).toBeUndefined();
    expect(await enqueue(9)).toContain("has not passed at the head of example/product#9");
    expect(await enqueue(5)).toContain("cannot read example/product#5");
  });

  test("T3's merge tool gets the refusal gh pr merge gets, and passes where it passes", async () => {
    const github = { "repos/example/product/pulls/9": pull(head) };
    const t3Merge = { repository: "example/product", number: 9, expectedHeadSha: head, method: "squash" };
    const unpassed = machine(github);
    const refusal = await unpassed(`${merging(9, "example/product")} --squash`);
    expect(refusal).toContain("has not passed at the head of example/product#9");
    expect(await unpassed.tool("mcp__t3-code__pull_request_merge", t3Merge)).toBe(refusal!);
    expect(await unpassed.tool("mcp__t3-code__pull_request_merge", { ...t3Merge, auto: true })).toBe(strictMergeReason);
    expect(await unpassed.tool("mcp__t3-code__pull_request_respond", { repository: "example/product", number: 9, body: "/trunk merge" })).toBe(refusal!);
    const passed = machine(github, [laneFull, pass("example/product", 9, head)]);
    expect(await passed(`${merging(9, "example/product")} --squash`)).toBeUndefined();
    expect(await passed.tool("mcp__t3-code__pull_request_merge", t3Merge)).toBeUndefined();
    expect(await passed.tool("mcp__t3-code__pull_request_merge", { ...t3Merge, number: 5 })).toContain("cannot read example/product#5");
  });

  test("T3's merge tool is held on a gap an agent accepted, as gh pr merge is, until the person's merge card names it", async () => {
    const github = { "repos/example/product/pulls/9": pull(head) };
    const gap: LedgerEvent = { type: "decide", decision: { id: "d-agent", at: "2026-11-16T08:00:00Z", class: "proof-gap", mark: "🤖", question: "Accept the live-run gap? example/product#9: no sandbox", answer: "Accept the gap", rejected: "Keep the gap open", reason: "x", scope: { prs: ["example/product#9"], kinds: ["live-run"] }, effect: "accept", where: { thread: "t", machine: "hub" } } };
    const card: LedgerEvent = { type: "decide", decision: { id: "w-merge", at: "2026-11-16T09:00:00Z", class: "merge", mark: "👤", question: mergeCardQuestion({ repository: "example/product", pr: 9 }, head, ["d-agent for live-run"]), answer: '2026-11-16 "Merge"', scope: { prs: ["example/product#9"], condition: `${head}: merge card` }, where: { thread: "t", message: "m-w", machine: "hub" } } };
    const t3Merge = { repository: "example/product", number: 9, expectedHeadSha: head };
    const held = machine(github, [pass("example/product", 9, head), gap]);
    const refusal = await held(merging(9, "example/product"));
    expect(refusal).toContain("an agent accepted proof gaps of example/product#9");
    expect(await held.tool("mcp__t3-code__pull_request_merge", t3Merge)).toBe(refusal!);
    expect(await machine(github, [pass("example/product", 9, head), gap, card]).tool("mcp__t3-code__pull_request_merge", t3Merge)).toBeUndefined();
  });

  test("T3's stack merge is refused, and a merge of the top layer still needs a gate pass at every open layer below it", async () => {
    const github = { "repos/example/product/pulls/7": pull(head, "layer-1"), "repos/example/product/pulls/6": pull(lower), [openHead("layer-1")]: [{ number: 6 }] };
    const t3Merge = { repository: "example/product", number: 7, expectedHeadSha: head, stack: true };
    expect(await machine(github, [laneFull, pass("example/product", 7, head, "layer-1"), pass("example/product", 6, lower)]).tool("mcp__t3-code__pull_request_merge", t3Merge)).toBe(strictMergeReason);
    expect(await machine(github, [laneFull, pass("example/product", 7, head, "layer-1")]).tool("mcp__t3-code__pull_request_merge", { ...t3Merge, stack: false })).toContain("example/product#6 (a lower layer of example/product#7)");
  });

  const codexRun = (id = "t") => {
    const { threads, projection } = structuredClone(snapshot);
    const shell = { ...threads[0], id, title: "Work", projectId: "project" };
    projection.thread.id = projection.providerThreads[0].appThreadId = projection.runs[0].threadId = id;
    return { shell, projection };
  };

  const codexCall = { hook_event_name: "PreToolUse", session_id: "session", turn_id: "turn", tool_name: "mcp__t3_code__pull_request_merge", tool_input: { repository: "example/product", number: 9, expectedHeadSha: head, method: "squash" } };

  const withCodex = async (check: (where: Where) => Promise<void>, runs = [codexRun()]) => {
    const server = await startT3Stub({
      shell: { projects: [], threads: [...runs.map(run => run.shell), { ...runs[0]!.shell, id: "unrelated", providerInstanceId: "other" }] },
      rpc: tag => tag === "server.getConfig" ? { settings: { providerInstances: { other: { driver: "claudeAgent" } } } } : undefined,
      projections: Object.fromEntries(runs.map(run => [run.shell.id, run.projection])),
    });
    try {
      await localLedger(server.home).append(laneFull, pass("example/product", 9, head));
      const github = { pull: async () => ({ head, base: "main", defaultBranch: "main", open: true }), pullFor: async () => undefined };
      await check({ home: server.home, github, env: {}, codexInput: JSON.stringify(codexCall) });
    } finally { await server.stop(); }
  };

  const fromCodex = async (home: string, input: object, hook = "hooks/merge-gate.ts") => {
    const bin = fakeGh({ "repos/example/product/pulls/9": pull(head) });
    const child = Bun.spawn([process.execPath, join(import.meta.dir, hook), "codex"], {
      cwd: "/", env: { HOME: home, PATH: `${bin}:${process.env.PATH}`, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "T3 Code" },
      stdin: new Blob([JSON.stringify(input)]), stdout: "pipe",
    });
    const result = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    return result ? JSON.parse(result).hookSpecificOutput.permissionDecisionReason : "";
  };

  test("the Codex hook recovers only the active T3 turn and keeps the head check", () => withCodex(async ({ home }) => {
    expect(await fromCodex(home, codexCall)).toBe("");
    const moved = { ...codexCall, tool_input: { ...codexCall.tool_input, expectedHeadSha: older } };
    expect(await fromCodex(home, moved)).toContain("the merge names the head");
  }));

  test.each(["hooks/merge-gate.ts", "../base/hooks/slack-merge.ts"])("Codex Slack work needs a card in %s", hook => withCodex(async ({ home }) => {
    await recordSlackStart(home, "t");
    expect(await fromCodex(home, codexCall, hook)).toContain("Slack started");
  }));

  test("Codex without a verified origin can delegate but cannot start a separate thread", async () => {
    const home = temp.make("launch-");
    const launch = { ...codexCall, tool_name: "mcp__t3_code__t3_thread_launch", tool_input: {}, agent_id: "child" };
    const base = "../base/hooks/slack-merge.ts";
    expect(await fromCodex(home, launch, base)).toContain("Cannot match the Codex session");
    expect(await fromCodex(home, { ...launch, tool_name: "mcp__t3_code__delegate_task" }, base)).toBe("");
  });

  test.each(["t3_thread_launch", "create_threads", "t3_thread_send"])("Codex preserves Slack review for %s", tool => withCodex(async ({ home }) => {
    const call = { ...codexCall, tool_name: "mcp__t3_code__" + tool, tool_input: { threadId: "unrelated" } };
    expect(await fromCodex(home, call, "../base/hooks/slack-merge.ts")).toBe("");
    await recordSlackStart(home, "t");
    expect(await fromCodex(home, call, "../base/hooks/slack-merge.ts")).toContain("Keep Slack work");
  }));

  test.each(["turn", "stale"])("Codex merge cards still check the question with turn %s", turn_id => withCodex(async where => {
    const question = { question: "Merge example/product#9?", options: ["Merge", "Keep it open"] };
    const card = { ...codexCall, turn_id, tool_name: "request_user_input", tool_input: { questions: [question] } };
    const reply = await mergeCardGate(card, { ...where, codexInput: JSON.stringify(card) });
    expect(reply?.hookSpecificOutput.permissionDecisionReason).toContain("Ask exactly");
  }));

  test("Codex recovery shares the merge card deadline", () => withCodex(async where => {
    const question = { question: "Merge example/product#9?", options: ["Merge", "Keep it open"] };
    const card = { tool_name: "request_user_input", tool_input: { questions: [question] } };
    expect(await mergeCardGate(card, { ...where, deadline: Promise.resolve() })).toBeUndefined();
    expect(readFileSync(join(where.home, cardLog), "utf8")).toContain("Codex lookup timed out");
  }));

  test.each([
    { session_id: "wrong" }, { turn_id: "stale" }, { agent_id: "child" }, { hook_event_name: "Stop" },
    { session_id: "" }, { turn_id: null }, { turn_id: ["turn"] }, { session_id: undefined, tool_input: codexCall },
  ])("a Codex merge cannot use a Full grant with %j", fields => withCodex(async where => {
    const source = { ...where, codexInput: JSON.stringify({ ...codexCall, ...fields }) };
    expect((await mergeGate(codexCall, source))?.hookSpecificOutput.permissionDecisionReason).toContain("Codex");
    expect((await slackMergeGate(codexCall, source))?.hookSpecificOutput.permissionDecisionReason).toContain("Codex");
  }));

  test.each(["archived", "completed", "retried", "weak", "ambiguous"])("Codex refuses a %s T3 match", async state => {
    const run = codexRun();
    if (state === "archived") Object.assign(run.shell, { archivedAt: "2026-01-01T00:00:00Z" });
    if (state === "completed") run.projection.providerTurns[0].status = "completed";
    if (state === "retried") run.projection.runs[0].activeAttemptId = "next";
    if (state === "weak") run.projection.providerThreads[0].nativeThreadRef.strength = "weak";
    await withCodex(async where => {
      expect((await mergeGate(codexCall, where))?.hookSpecificOutput.permissionDecisionReason).toContain("Codex");
    }, state === "ambiguous" ? [run, codexRun("other")] : [run]);
  });

  test("Codex distinguishes running turns with the same native session", () => {
    const other = codexRun("other");
    other.projection.providerTurns[0].nativeTurnRef.nativeId = "unrelated";
    return withCodex(async where => {
      expect(await mergeGate(codexCall, where)).toBeUndefined();
    }, [codexRun(), other]);
  });

  test("the installed hook script gates T3's merge tool", async () => {
    const hook = machine({ "repos/example/product/pulls/9": pull(head) });
    const answer = async (tool_input: Record<string, unknown>) => {
      const { HEDGE_SETTINGS: _settings, GH_REPO: _repo, T3CODE_THREAD_ID: _thread, ...env } = process.env;
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "hooks/merge-gate.ts"), "claude"], {
        env: { ...env, HOME: hook.home, PATH: `${hook.bin}:${process.env.PATH}` }, cwd: "/", timeout: 4_000,
        stdin: new Blob([JSON.stringify({ tool_name: "mcp__t3-code__pull_request_merge", tool_input, cwd: "/" })]), stdout: "pipe",
      });
      const output = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      return JSON.parse(output).hookSpecificOutput.permissionDecisionReason;
    };
    expect(await answer({ repository: "example/product", number: 9, expectedHeadSha: head })).toContain("has not passed at the head of example/product#9");
    expect(await answer({ number: 9, expectedHeadSha: head })).toBe("Hedge blocked this merge: missing or invalid T3 target fields `repository` (owner/repo).");
  });

  test("a stack layer's parent is its open PR, not a newer closed one, and two open parents are refused", async () => {
    const github = {
      "repos/example/product/pulls/7": pull(head, "layer-1"), "repos/example/product/pulls/6": pull(lower), "repos/example/product/pulls/8": pull(older, "main", "closed"),
      [openHead("layer-1")]: [{ number: 6 }], [closedHead("layer-1")]: [{ number: 8 }],
      "repos/example/product/pulls/3": pull(head, "twice"), [openHead("twice")]: [{ number: 1 }, { number: 2 }],
    };
    const merge = merging(7, "example/product");
    expect(await machine(github, [pass("example/product", 7, head, "layer-1")])(merge)).toContain("example/product#6 (a lower layer of example/product#7)");
    expect(await machine(github, [laneFull, pass("example/product", 7, head, "layer-1"), pass("example/product", 6, lower)])(merge)).toBeUndefined();
    expect(await machine(github, [pass("example/product", 3, head)])(merging(3, "example/product"))).toContain("more than one open PR");
  });

  test("a merged parent is followed to the open layer below it", async () => {
    const github = {
      "repos/example/product/pulls/7": pull(head, "layer-1"), "repos/example/product/pulls/6": pull(lower, "layer-0", "closed"), "repos/example/product/pulls/5": pull(older),
      [openHead("layer-1")]: [], [closedHead("layer-1")]: [{ number: 6 }], [openHead("layer-0")]: [{ number: 5 }],
    };
    const reason = await machine(github, [pass("example/product", 7, head, "layer-1")])(merging(7, "example/product"));
    expect(reason).toContain(`--pr 5 --commit ${older}`);
    expect(reason).not.toContain("product#6");
  });

  test("a PR number in a checkout is checked in the repository gh picks, and refused when several remotes leave it open", async () => {
    const checkout = (...remotes: [string, string, string?][]) => {
      const dir = temp.make("checkout-");
      git(dir, "init", "-q");
      for (const [name, url, resolved] of remotes) {
        git(dir, "remote", "add", name, url);
        if (resolved) git(dir, "config", `remote.${name}.gh-resolved`, resolved);
      }
      return dir;
    };
    const github = { "repos/example/product/pulls/9": pull(head), "repos/fork/product/pulls/9": pull(older) };
    const forkPassed = machine(github, [pass("fork/product", 9, older)]);
    const upstreamPassed = machine(github, [pass("example/product", 9, head)]);
    const resolved = checkout(["origin", "https://github.com/fork/product.git"], ["upstream", "https://github.com/example/product.git", "base"]);
    expect(await upstreamPassed("gh pr merge 9 --match-head-commit " + head, resolved)).toBe(strictMergeReason);
    expect(await forkPassed("gh pr comment 9 --body '/trunk merge'", resolved)).toContain("has not passed at the head of example/product#9");
    expect(await upstreamPassed("gh pr comment 9 --body '/trunk merge'", resolved)).toBeUndefined();
    expect(await upstreamPassed("gh pr comment 9 --body '/trunk merge'", checkout(["origin", "https://github.com/fork/product.git", "example/product"]))).toBeUndefined();
    expect(await forkPassed("gh pr comment 9 --body '/trunk merge'", checkout(["origin", "git@github.com:fork/product.git"]))).toBeUndefined();
    expect(await upstreamPassed("gh pr comment 9 --body '/trunk merge'", checkout(["origin", "https://github.com/fork/product.git"], ["upstream", "https://github.com/example/product.git"]))).toContain("without naming the PR");
    expect(ghBaseRepo("")).toBeUndefined();
  });

  test("gh aliases from gh's config are expanded, a name with several words is refused, and a config the strict reader cannot read refuses every gh call", async () => {
    const config = join(temp.make("gh-"), "config.yml");
    writeFileSync(config, "git_protocol: https\naliases:\n    m: pr merge\n    \"pr land\": 'pr merge 9 --repo example/product'\nother: 1\n");
    expect(ghAliases(config)).toBeUndefined();
    const unreadable = machine({ "repos/example/product/pulls/9": pull(head) }, [], "unreadable");
    for (const command of [`gh m 9 --repo example/product --squash --match-head-commit ${head}`, "gh pr land", "gh pr view 9 --repo example/product", "gh version"]) expect(await unreadable(command)).toBe(ghConfigReason);
    writeFileSync(config, "git_protocol: https\naliases:\n    m: pr merge\n    pr land: 'pr merge 9 --repo example/product'\nother: 1\n");
    const hook = machine({ "repos/example/product/pulls/9": pull(head) }, [], ghAliases(config) ?? "unreadable");
    expect(await hook(`gh m 9 --repo example/product --squash --match-head-commit ${head}`)).toContain("has not passed at the head of example/product#9");
    expect(await hook("gh pr land")).toBe(shellAliasReason);
    expect(await hook("gh pr view 9 --repo example/product")).toBeUndefined();
  });

  test("a body the gate cannot read is gated like an enqueue, on the CLI and the REST comment path", async () => {
    const hook = machine({ "repos/example/product/pulls/9": pull(head) });
    const dir = temp.make("work-");
    expect(await hook("gh pr comment 9 --repo example/product --body-file missing.md", dir)).toContain("has not passed at the head of example/product#9");
    expect(await hook("gh api repos/example/product/issues/9/comments -F body=@missing.md", dir)).toContain("has not passed at the head of example/product#9");
    expect(await hook("make-query | gh api graphql -F query=@-", dir)).toBe(graphqlReason);
  });

  const bodyEdits = () => {
    const dir = temp.make("edit-");
    const body = "## Problem\n\nThe `merge-gate` guard refused this edit.\n\n> Merge risk: low · two-way door\n";
    writeFileSync(join(dir, "body.md"), body);
    writeFileSync(join(dir, "body.json"), JSON.stringify({ body }));
    symlinkSync(join(dir, "body.json"), join(dir, "linked.json"));
    return { dir, hook: machine({ "repos/example/product/pulls/9": pull(head) }) };
  };

  test.each([
    ["gh api -X PATCH repos/example/product/pulls/9 --input body.json"],
    ["gh api -X PATCH repos/example/product/pulls/9 --input ./linked.json"],
    ["gh api --method PATCH repos/example/product/pulls/9 --input body.json"],
    ["gh api -X PATCH repos/example/product/issues/9 --input body.json"],
    ["gh api -X PATCH repos/example/product/pulls/9 -F body=@body.md"],
    ["gh api -X PATCH repos/example/product/pulls/9 --field body=@body.md"],
    ["gh api -X PATCH repos/example/product/pulls/9 --raw-field 'body=Fixes the `merge-gate` guard.'"],
    ["gh api -X PATCH repos/example/product/pulls/9 -f title='Read the PR body payload'"],
    ["gh api -X PATCH repos/example/product/issues/comments/1 --input body.json"],
    ["gh api -X PATCH repos/example/product/pulls/9 --input body.json >> body.json"],
  ])("a body edit whose payload the gate reads and finds no /trunk merge in passes: %s", async (command) => {
    const { dir, hook } = bodyEdits();
    expect(await hook(command, dir)).toBeUndefined();
    expect(await hook(command.replace(/(?<=[ @])(?:\.\/)?(body|linked)\.(json|md)/, `${dir}/$1.$2`), "/")).toBeUndefined();
  });

  test.each([
    ["jq -n --rawfile body body.md '{body: $body}' > new.json && gh api -X PATCH repos/example/product/pulls/9 --input new.json"],
    ["gh api repos/example/product/pulls/9 --jq .body > live.md && sed -i 's/low/medium/' live.md && gh api -X PATCH repos/example/product/pulls/9 -F body=@live.md"],
    ["gh api -X PATCH repos/example/product/pulls/9 --input missing.json"],
    ["gh api -X PATCH repos/example/product/pulls/9 --input <(make-body)"],
    ["f=$(mktemp); gh api -X PATCH repos/example/product/pulls/9 --input \"$f\""],
    ["gh api -X PATCH repos/example/product/pulls/9 -f body=\"$(cat body.md)\""],
    ["gh pr review 9 --repo example/product --comment --body-file missing.md"],
  ])("a body edit whose payload the gate cannot read, such as a file the same command writes first, is refused and told to write it first: %s", async (command) => {
    const { dir, hook } = bodyEdits();
    const reason = await hook(command, dir);
    expect(reason).toContain("the merge gate cannot read what it sends");
    expect(reason).toContain("write a file in one call, then send it with a call of its own.");
  });

  test.each([
    ["{\"body\":\"Ready.\\n/trunk merge\"}"],
    ["{\"body\":\"Ready.\\n\\/trunk merge\"}"],
    ["{\"body\":\"Ready.\\n\\u002ftrunk merge\"}"],
    ["{\"body\":\"Ready.\\r\\n  /TRUNK \\t MERGE now\"}"],
    ["{\"title\":\"/trunk merge\"}"],
  ])("a body edit, comment edit or review whose payload holds /trunk merge is still refused: %s", async (payload) => {
    const { dir, hook } = bodyEdits();
    writeFileSync(join(dir, "enqueue.json"), payload);
    writeFileSync(join(dir, "enqueue.md"), "Ready.\n/trunk merge\n");
    for (const command of [
      "gh api -X PATCH repos/example/product/pulls/9 --input enqueue.json",
      "gh api --method PATCH repos/example/product/issues/9 --input enqueue.json",
      "gh api -X PATCH repos/example/product/issues/comments/1 --input enqueue.json",
      "gh api repos/example/product/pulls/9/reviews --input enqueue.json",
      `gh api -X PATCH repos/example/product/pulls/9 --input ${dir}/enqueue.json`,
    ]) expect(await hook(command, dir)).toBe(otherEndpointReason);
    expect(await hook("gh api -X PATCH repos/example/product/pulls/9 -F body=@enqueue.md", dir)).toBe(otherEndpointReason);
    expect(await hook("gh pr review 9 --repo example/product --comment --body-file enqueue.md", dir)).toBe(otherEndpointReason);
    expect(await hook("gh api graphql -F query=@enqueue.json", dir)).toBe(graphqlReason);
  });

  test("a call that sends a readable /trunk merge beside a file the gate cannot read keeps the /trunk merge refusal", async () => {
    const { dir, hook } = bodyEdits();
    writeFileSync(join(dir, "enqueue.md"), "Ready.\n/trunk merge\n");
    expect(await hook("gh api -X PATCH repos/example/product/pulls/9 -F body=@enqueue.md -F title=@missing.md", dir)).toBe(otherEndpointReason);
    expect(await hook("gh pr review 9 --repo example/product --comment --body '/trunk merge' --body-file missing.md", dir)).toBe(otherEndpointReason);
  });

  test.each([
    ["supervised", { agentGaps: [], seenGaps: ["d-agent"] }],
    ["supervised", { seenGaps: ["d-agent"] }],
    ["auto", { agentGaps: [], seenGaps: ["d-agent"] }],
  ])("a gate record an agent writes by hand on this machine never hides a gap an agent accepted from the hold, in mode %s", async (mode, gaps) => {
    const hook = machine({ "repos/example/product/pulls/9": pull(head) }, [heldGap, pass("example/product", 9, head)]);
    appendFileSync(join(hook.home, ".local/state/hedge/decisions.jsonl"), `${JSON.stringify({ type: "mode", mode, repo: "example/product", words: `2026-11-27 "mode ${mode}"`, thread: "conductor", message: "m-mode", machine: "hub", at: "2026-11-27T06:00:00Z" })}\n`);
    await olderEngineRecord(hook.home, 9, head, { code: 0, reason: "every proof is in", startedAt: "2026-11-16T09:00:00Z", ...gaps });
    const refusal = await hook(merging(9, "example/product"));
    expect(refusal).toContain("an agent accepted proof gaps of example/product#9");
    expect(refusal).toContain("(🤖 d-agent for live-run)");
  });

  test("a later gate failure that never reached the ledger leaves an earlier ledger pass at the head counting", async () => {
    const hook = machine({ "repos/example/product/pulls/9": pull(head) }, [laneFull, pass("example/product", 9, head)]);
    await olderEngineRecord(hook.home, 9, head, { code: 1, reason: "CI is red", startedAt: "2026-11-16T08:10:00Z" });
    expect(await hook(merging(9, "example/product"))).toBeUndefined();
  });

  test("a PR number in a checkout without a GitHub remote is refused, since no repository can be checked", async () => {
    const dir = temp.make("checkout-");
    git(dir, "init", "-q");
    expect(await machine({})("gh pr merge 9", dir)).toContain("without naming the PR");
  });

  test("a ledger the hook cannot read refuses the merge, alone and as the lower layer of a stack, even with a gate pass on this machine", async () => {
    const hook = machine({ "repos/example/product/pulls/9": pull(head), "repos/example/product/pulls/7": pull(head, "layer-1"), "repos/example/product/pulls/6": pull(lower), [openHead("layer-1")]: [{ number: 6 }] });
    const ledger = join(hook.home, ".local/state/hedge/decisions.jsonl");
    rmSync(ledger);
    mkdirSync(ledger);
    for (const [pr, commit] of [[9, head], [7, head], [6, lower]] as const) await olderEngineRecord(hook.home, pr, commit, { code: 0, reason: "every proof is in", startedAt: "2026-11-16T09:00:00Z" });
    for (const command of [merging(9, "example/product"), merging(7, "example/product")]) {
      expect(await hook(command)).toContain("the decision ledger could not be read (EISDIR: illegal operation on a directory, read), so no gate pass counts");
    }
  });

  test("a later failure in the ledger refuses an earlier pass at the head, and a later ledger pass lifts it", async () => {
    const hook = machine({ "repos/example/product/pulls/9": pull(head) }, [
      laneFull,
      { ...pass("example/product", 9, head), passed: false, at: "2026-11-16T08:10:00Z" } as LedgerEvent,
      pass("example/product", 9, head),
    ]);
    expect(await hook(merging(9, "example/product"))).toContain("has not passed at the head of example/product#9");
    appendFileSync(join(hook.home, ".local/state/hedge/decisions.jsonl"), JSON.stringify({ ...pass("example/product", 9, head), at: "2026-11-16T08:15:00Z" }) + "\n");
    expect(await hook(merging(9, "example/product"))).toBeUndefined();
  });

  const report = [
    "## End-of-run report: example/product#9, example/product#10", "", "### Still yours",
    "- Merge example/product#9: its proofs pass, and it waits on your merge word.",
    "- Merge example/product#10: its proofs pass, and it waits on your merge word.", "",
  ].join("\n");
  const heldGap: LedgerEvent = {
    type: "decide", decision: {
      id: "d-agent", at: "2026-11-16T08:00:00Z", class: "proof-gap", mark: "🤖", question: "Accept the live-run gap? example/product#9: no sandbox", answer: "Accept the gap", rejected: "Keep the gap open", reason: "x",
      scope: { prs: ["example/product#9"], kinds: ["live-run"] }, effect: "accept", where: { thread: "t", machine: "hub" },
    },
  };
  const reportDir = () => {
    const dir = temp.make("report-");
    writeFileSync(join(dir, "report.md"), report);
    writeFileSync(join(dir, "enqueue.md"), `${report}\n/trunk merge\n`);
    return dir;
  };
  const opensWithNote = "The merge gate could not read the body of this comment";

  test("a report that names a pending merge posts by its literal path, on a PR with a held gap", async () => {
    const hook = machine({}, [heldGap]);
    expect(await hook("gh pr comment 9 --repo example/product --body-file report.md", reportDir())).toBeUndefined();
    expect(await hook("gh api repos/example/product/issues/9/comments -F body=@report.md", reportDir())).toBeUndefined();
  });

  test("a comment whose body the gate cannot read is checked as an enqueue, and the refusal says so first and how to send it", async () => {
    const dir = reportDir();
    const held = machine({ "repos/example/product/pulls/9": pull(head) }, [heldGap, pass("example/product", 9, head)]);
    const lane = await held(`R=${dir}/report.md; gh pr comment 9 --repo example/product --body-file $R > post.log 2>&1; echo post=$?`, dir);
    expect(lane).toStartWith(opensWithNote);
    expect(lane).toContain("give the body by its literal file path");
    expect(lane).toContain("an agent accepted proof gaps of example/product#9");
    const unpassed = machine({ "repos/example/product/pulls/9": pull(head) });
    for (const command of ["gh pr comment 9 --repo example/product --body-file missing.md", "cat report.md | gh pr comment 9 --repo example/product -F -", "cat report.md | gh api repos/example/product/issues/9/comments -F body=@-", "gh api repos/example/product/issues/9/comments --input missing.json", "cat report.md | gh api repos/example/product/issues/9/comments --input - -f body='/trunk merge'", "cat report.md | gh api -X GET --method POST repos/example/product/issues/9/comments --input -", "cat report.md | gh api --method PATCH -X POST repos/example/product/issues/9/comments --input -"]) {
      const reason = await unpassed(command, dir);
      expect(reason).toStartWith(opensWithNote);
      expect(reason).toContain("has not passed at the head of example/product#9");
    }
    const unnamed = await unpassed("gh pr comment 9 --body-file \"$R\"", dir);
    expect(unnamed).toStartWith(opensWithNote);
    expect(unnamed).toContain("posts a comment");
  });

  test("a refusal caused by a readable enqueue, a merge, or a mixed call does not blame an unread body", async () => {
    const dir = reportDir();
    const unpassed = machine({ "repos/example/product/pulls/9": pull(head), "repos/example/product/pulls/10": pull(head) }, [pass("example/product", 10, head)]);
    expect(await unpassed("gh pr comment 9 --repo example/product --body-file enqueue.md", dir)).toStartWith("Hedge blocked this merge");
    expect(await unpassed(merging(9, "example/product"), dir)).toStartWith("Hedge blocked this merge");
    expect(await unpassed(`${merging(9, "example/product")}; gh pr comment 10 --repo example/product --body-file "$R"`, dir)).toStartWith("Hedge blocked this merge");
    expect(await unpassed("gh pr comment 9 --repo example/product --body-file \"$R\"; trunk merge 9", dir)).toStartWith("Hedge blocked this command: an agent enters the Trunk merge queue only with");
    const unnamedWithMerge = await unpassed("gh pr comment 9 --body-file \"$R\"; gh pr merge 10 --repo example/product", dir);
    expect(unnamedWithMerge).toStartWith("Hedge blocked this command: it posts a comment without naming the PR");
  });

  test("a refusal of an unread body says so first when the gate cannot read its settings", async () => {
    const home = homeIn("{ not json");
    const unnamed = (await mergeGate({ tool_name: "Bash", tool_input: { command: "gh pr comment 9 --body-file \"$R\"" }, cwd: "/" }, { home, env: {}, intent: realIntentIO }))?.hookSpecificOutput.permissionDecisionReason;
    expect(unnamed).toStartWith(opensWithNote);
    const reason = (await mergeGate({ tool_name: "Bash", tool_input: { command: "gh pr comment 9 --repo example/product --body-file \"$R\"" }, cwd: "/" }, { home, env: {}, intent: realIntentIO }))?.hookSpecificOutput.permissionDecisionReason;
    expect(reason).toStartWith(opensWithNote);
    expect(reason).toContain("could not read its settings");
  });

  const runTimeDir = () => {
    const dir = reportDir();
    writeFileSync(join(dir, "merge.graphql"), "mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }\n");
    return dir;
  };
  const unpassedNine = () => machine({ "repos/example/product/pulls/9": pull(head) });

  test.each([
    ["B=$(cat enqueue.md); gh pr comment 9 --repo example/product --body \"$B\""],
    ["gh issue comment 9 --repo example/product --body \"$(cat enqueue.md)\""],
    ["gh pr comment 9 --repo example/product --body \"`cat enqueue.md`\""],
    ["gh pr comment 9 --repo example/product --body-file - <<EOF\n$(cat enqueue.md)\nEOF"],
    ["X=$(cat enqueue.md); gh api repos/example/product/issues/9/comments -f body=\"$X\""],
    ["bash -c \"gh pr comment 9 --repo example/product --body '$(cat enqueue.md)'\""],
  ])("a comment body built at run time from a real file is checked as an enqueue, with the unread note first: %s", async (command) => {
    const reason = await unpassedNine()(command, runTimeDir());
    expect(reason).toStartWith(opensWithNote);
    expect(reason).toContain("has not passed at the head of example/product#9");
  });

  test.each([
    ["B=$(cat enqueue.md); gh pr review 9 --repo example/product --comment --body \"$B\"", unreadPayloadReason],
    ["X=$(cat enqueue.md); gh api -X PATCH repos/example/product/issues/comments/1 -f body=\"$X\"", unreadPayloadReason],
    ["cat enqueue.md | gh pr review 9 --repo example/product --comment -F -", unreadPayloadReason],
    ["Q=$(cat merge.graphql); gh api graphql -f query=\"$Q\"", graphqlReason],
    ["gh api graphql -f query=\"query{repository(owner:\\\"example\\\",name:\\\"product\\\"){pullRequest(number:$n){id}}}\"", graphqlReason],
  ])("a review, comment edit or GraphQL call built at run time from a real file is refused: %s", async (command, reason) => {
    expect(await unpassedNine()(command, runTimeDir())).toBe(reason);
  });

  test.each([
    ["gh pr comment 9 --repo example/product --body-file report.md"],
    ["gh pr comment 9 --repo example/product --body 'Costs $5 and runs `hedge proof gate`.'"],
    ["gh pr comment 9 --repo example/product --body-file - <<'EOF'\nRun $(hedge proof gate) when $HOME is set.\nEOF"],
    ["gh pr review 9 --repo example/product --comment --body-file report.md"],
    ["gh pr edit 9 --repo example/product --body-file report.md"],
    ["gh pr edit 9 --repo example/product --body \"$(cat enqueue.md)\""],
    ["gh api graphql -f query='mutation($t: ID!) { resolveReviewThread(input: {threadId: $t}) { thread { isResolved } } }' -f t=\"$T\""],
    ["gh api graphql -f query='query($n: Int!) { repository(owner: \"example\", name: \"product\") { pullRequest(number: $n) { id } } }' -F n=\"$N\""],
    ["A=$(cat enqueue.md); gh api repos/example/product/pulls/9/comments/1/replies -f body=\"$A\""],
  ])("a literal body, path, heredoc or GraphQL read posts through the hook: %s", async (command) => {
    expect(await unpassedNine()(command, runTimeDir())).toBeUndefined();
  });
});

test("the installed hook reads gh's aliases from GH_CONFIG_DIR, and a FIFO as a payload cannot stall it", async () => {
  const fifo = temp.make("fifo-");
  expect(Bun.spawnSync(["mkfifo", join(fifo, "body")]).exitCode).toBe(0);
  const config = temp.make("gh-");
  writeFileSync(join(config, "config.yml"), "aliases:\n    \"pr land\": 'pr merge 9 --repo example/product'\n");
  const answer = async (command: string, cwd: string) => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "hooks/merge-gate.ts"), "claude"], {
      env: { ...process.env, HOME: temp.make("home-"), GH_CONFIG_DIR: config }, cwd, timeout: 4_000,
      stdin: new Blob([JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd })]), stdout: "pipe",
    });
    const output = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    return JSON.parse(output).hookSpecificOutput.permissionDecisionReason;
  };
  expect(await answer("gh pr land", "/")).toBe(ghConfigReason);
  expect(await answer("curl -X POST https://api.github.com/repos/example/product/issues/7/comments -d @body", fifo)).toBe(rawReason);
});

test("a payload swapped for a FIFO after the reader checked it is read from the file it checked, never by its path", () => {
  const dir = temp.make("swap-");
  const body = join(dir, "body");
  writeFileSync(body, "Merged after review.\n");
  let writer: ReturnType<typeof Bun.spawn> | undefined;
  const swap = () => {
    rmSync(body);
    expect(Bun.spawnSync(["mkfifo", body]).exitCode).toBe(0);
    writer = Bun.spawn(["sh", "-c", 'printf "/trunk merge\\n" > "$0"', body]);
  };
  try {
    expect(readPayload(body, swap)).toBe("Merged after review.\n");
  } finally { writer?.kill(); }
});

test("the merge-gate risk names the deadline the hook keeps", () => {
  const pack = JSON.parse(readFileSync(join(import.meta.dir, "pack.json"), "utf8")) as { workflows: { id: string; risk: string }[] };
  expect(pack.workflows.find((workflow) => workflow.id === "merge-gate")?.risk).toContain(`up to ${mergeGateDeadlineMs / 1000} seconds`);
});

describe("the merge gate reads a thread's grant from the decision ledger alone", () => {
  const shell = (id: string, parent?: string) => ({ id, title: id, projectId: "p", status: "idle", ...parent ? { lineage: { parentThreadId: parent } } : {} });
  const threads = [shell("conductor"), shell("lane", "conductor")];
  const row = (mode: Mode, message: string, at: string, target = "conductor"): ModeGrant => ({ type: "mode", mode, for: target, words: `2026-11-27 "mode ${mode}"`, thread: "conductor", message, machine: "box", at });
  const t1 = "2026-11-27T08:00:00.000Z";
  const t2 = "2026-11-27T09:00:00.000Z";
  const modeAt = (events: LedgerEvent[], listed: ReadThreads = async () => threads) =>
    realGateIO(temp.make("gate-grant-"), { T3CODE_THREAD_ID: "lane" }, listed).mode!("own/tools", events);
  const lineageGone = "No mode: the T3 lineage of thread lane could not be read";

  test("a full grant counts with no card answer left in T3, inherited by the lane", async () => {
    expect(await modeAt([row("full", "m1", t1)])).toBe("full");
  });

  test("the newest grant counts", async () => {
    expect(await modeAt([row("full", "m1", t1), row("supervised", "m2", t2)])).toBe("supervised");
    expect(await modeAt([row("supervised", "m2", t2), row("full", "m1", t1)])).toBe("supervised");
  });

  test("the lane's own grant counts without its lineage, and without one a lineage T3 gives only in part gives no mode", async () => {
    const partial = async () => [shell("lane", "conductor"), shell("conductor", "gone")];
    expect(await modeAt([row("auto", "m1", t1, "lane")], partial)).toBe("auto");
    await expect(modeAt([row("auto", "m1", t1)], partial)).rejects.toThrow(`${lineageGone} (T3 does not list thread gone, which started thread conductor)`);
  });

  test("when T3 fails, the lane's own grant still counts, and without one there is no mode", async () => {
    const down = async () => { throw new Error("T3 is down"); };
    expect(await modeAt([row("full", "m1", t1, "lane")], down)).toBe("full");
    await expect(modeAt([], down)).rejects.toThrow(`${lineageGone} (T3 is down)`);
  });

  test("one hook call reads the lineage once for every repository it merges in, so T3 failing during the call changes nothing", async () => {
    const home = temp.make("gate-once-");
    mkdirSync(join(home, ".local/state/hedge"), { recursive: true });
    writeFileSync(join(home, ".local/state/hedge/settings.json"), "{}");
    const heads: Record<string, string> = { "own/tools": "a".repeat(40), "own/other": "b".repeat(40) };
    const pass = (repository: string, pr: number) => ({ type: "gate", engineVersion: "gate-v1", base: "main", repository, pr, commit: heads[repository], passed: true, machine: "box", at: t2 });
    writeFileSync(join(home, ".local/state/hedge/decisions.jsonl"), [row("full", "m1", t1), pass("own/tools", 9), pass("own/other", 7)].map((event) => JSON.stringify(event)).join("\n") + "\n");
    let restarting = false;
    const github = { pull: async (repository: string) => { if (repository === "own/other") restarting = true; return { head: heads[repository]!, base: "main", defaultBranch: "main", open: true }; }, pullFor: async () => undefined };
    const merge = (listed: ReadThreads) => mergeGate({ tool_name: "Bash", tool_input: { command: `${merging(9, "own/tools", heads["own/tools"])} && ${merging(7, "own/other", heads["own/other"])}` }, cwd: "/" }, { home, env: { T3CODE_THREAD_ID: "lane" }, github, threads: listed });
    expect(await merge(async () => { if (restarting) throw new Error("T3 is restarting"); return threads; })).toBeUndefined();
    expect((await merge(async () => { throw new Error("T3 is restarting"); }))?.hookSpecificOutput.permissionDecisionReason).toContain(`${lineageGone} (T3 is restarting)`);
  });

  test("a check that ends after the deadline, such as one a blocking T3 command held up, denies the merge", async () => {
    let clock = 0;
    const blocked = async () => { clock = 16_000; return undefined; };
    expect(await beforeDeadline(blocked, new Promise(() => {}), () => clock, 15_000)).toContain("could not read GitHub and the decision ledger in time");
    clock = 0;
    expect(await beforeDeadline(async () => undefined, new Promise(() => {}), () => clock, 15_000)).toBeUndefined();
  });

  test("a T3 read that hangs is cut off by the merge deadline", async () => {
    let release = () => {};
    const deadline = new Promise<void>((resolve) => { release = resolve; });
    const hanging = () => { release(); return new Promise<never>(() => {}); };
    const io = realGateIO(temp.make("gate-hang-"), { T3CODE_THREAD_ID: "lane" }, hanging);
    expect(await beforeDeadline(async () => `mode ${await io.mode!("own/tools", [])}`, deadline)).toContain("could not read GitHub and the decision ledger in time");
  });
});

describe("the merge hook is the one authority for agent merges", () => {
  const t0 = "2026-11-16T08:30:00Z";
  const t1 = "2026-11-16T09:00:00Z";
  const t2 = "2026-11-16T10:00:00Z";
  const pr9 = (more: Partial<Pull> = {}): Pull => ({ head, base: "main", defaultBranch: "main", open: true, ...more });
  const repoFull: ResolvedMode = { mode: "full", from: "the repository grant for example/* of 2026-11-16 in thread conductor", repo: "example/*" };
  const profileFull: ResolvedMode = { mode: "full", from: "the repository grant for * of 2026-11-16 in thread conductor", repo: "*" };
  const ownFull: Grants = { own: "full", granted: "full", repository: profileFull };
  const inheritedFull: Grants = { granted: "full", repository: profileFull };
  const ownTooling: Grants = { granted: "auto", repository: repoFull };
  type Setup = { ledger?: LedgerEvent[]; grants?: Grants; pull?: Pull; thread?: string; login?: string };
  const at = (setup: Setup = {}): GateIO => ({
    ...gate({ ledger: [gatePass(9, head), ...setup.ledger ?? []] }), pull: async () => setup.pull ?? pr9(), grants: setup.grants && (async () => setup.grants!),
    thread: "thread" in setup ? setup.thread : "lane", login: async () => "login" in setup ? setup.login : "robin-gh",
  });
  const merge = (setup: Setup = {}, command = merging(9, "example/product")) => risk(bash(command), at(setup));
  const card = (when: string, { id = `c-${when}`, thread = "lane", commit = head, answer = "Merge", mark = "👤" as Decision["mark"] } = {}): LedgerEvent => ({
    type: "decide", decision: {
      id, at: when, class: "merge", mark, question: mergeCardQuestion({ repository: "example/product", pr: 9 }, commit), answer: `2026-11-16 "${answer}"`,
      scope: { prs: ["example/product#9"], condition: `${commit}: merge card` }, where: { thread, message: `m-${id}`, machine: "hub" },
    },
  });
  const hold = card(t1, { id: "hold", answer: "Keep it open" });
  const askRobin = "needs Robin's word";

  test("a shell merge names the repository, a numeric PR, a merge method and the full head, and may not auto-merge, merge as admin or delete the branch", async () => {
    for (const command of [
      merging(9, "example/product"), `gh pr merge https://github.com/example/product/pull/9 --squash --match-head-commit=${head}`,
      `gh pr merge 9 --repo example/product --squash=false --squash --match-head-commit ${head}`, `gh pr merge 9 --repo example/product --squash=false --merge --match-head-commit ${head}`,
      `gh pr merge 9 --repo example/product --merge --match-head-commit ${head}`, `gh pr merge 9 -R example/product -r --match-head-commit ${head}`,
      `gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head}`, `gh api --method PUT repos/example/product/pulls/9/merge -f merge_method=squash --raw-field sha=${head}`,
    ]) expect(await merge({ grants: ownFull }, command)).toBeUndefined();
    for (const command of [`gh api --method HEAD -X PUT repos/example/product/pulls/9/merge -f sha=${head}`, `gh api -X GET --method PUT repos/example/product/pulls/9/merge -f sha=${head}`, `gh api -X PUT --method=GET -XPUT repos/example/product/pulls/9/merge -f sha=${head}`]) expect(await merge({}, command)).toContain(askRobin);
    for (const command of [`gh api -X PUT --method GET repos/example/product/pulls/9/merge -f sha=${head}`, `gh api --method=PUT -XHEAD repos/example/product/pulls/9/merge`]) expect(await merge({}, command)).toBeUndefined();
    const long = `gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head} -f commit_title=${"{".repeat(40000)}`;
    expect(await merge({ grants: ownFull }, long)).toBe(strictMergeReason);
    expect(await merge({ grants: ownFull }, `gh pr merge 9 --repo example/product --squash --match-head-commit ${head} --disable-auto --disable-auto=false`)).toBeUndefined();
    expect(await merge({}, `gh pr merge 9 --repo example/product --squash --match-head-commit ${head} --disable-auto --disable-auto=false`)).toContain(askRobin);
    for (const command of [`gh pr merge 9 --repo example/product --squash --match-head-commit ${head} --disable-auto $X`, `gh pr merge 9 --repo example/product --disable-auto "$(echo --disable-auto=false)"`, `${merging(9, "example/product")} --body-file ~/message.md`, `${merging(9, "example/product")} --body-file=~/message.md`]) expect(await merge({ grants: ownFull }, command)).toBe(strictMergeReason);
    expect(await merge({ grants: ownFull }, `echo --disable-auto=false | xargs gh pr merge 9 --repo example/product --squash --match-head-commit ${head} --disable-auto`)).toBe(strictMergeReason);
    for (const command of [`gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head} --raw-field sha=${older}`, `gh api -X PUT repos/example/product/pulls/9/merge --raw-field sha=${older} -f sha=${head}`, `${merging(9, "example/product")} -R example/other`, `gh pr merge 9 -R example/other --repo example/product --squash --match-head-commit ${head}`]) expect(await merge({ grants: ownFull }, command)).toBe(strictMergeReason);
    expect(await merge({ grants: ownFull }, `${merging(9, "example/product")} -R example/product`)).toBeUndefined();
    for (const command of [`gh pr merge 9 --repo example/product --squash --match-head-commit ${head} $X`, `gh pr merge 9 --repo example/product --squash --match-head-commit ${head} *`, `gh pr merge 9 --repo example/product --squash --match-head-commit ${head} --{auto,squash}`, `gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head} --raw-field=commit_{title,message}=x`, `gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head} *.json`]) expect(await merge({ grants: ownFull }, command)).toBe(strictMergeReason);
    for (const command of [`gh pr merge 9 --repo example/product --squash=false -s --match-head-commit ${head}`, `gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head} --jq '{merged, sha}' -f commit_title="[x] *"`, `gh pr merge 9 --repo example/product -s=false --squash --match-head-commit ${head}`]) expect(await merge({ grants: ownFull }, command)).toBeUndefined();
    for (const command of ["gh api -X HEAD repos/example/product/pulls/9/merge -H <(echo x)", "gh api -X HEAD -H $H repos/example/product/pulls/9/merge", "gh api -X GET repos/example/product/pulls/9/merge -H \"Accept: $ACCEPT\"", "gh api repos/example/product/pulls/9/merge?x=1 --cache \"$TTL\"", "bash -c \"gh api -X GET repos/example/product/pulls/9/merge -H 'Accept: $ACCEPT'\"", "gh api -X HEAD $M repos/example/product/pulls/9/merge", "gh api -X GET repos/$R/pulls/9/merge", 'gh api --method GET repos/example/product/pulls/9/merge "$EXTRA"']) expect(await merge({ grants: ownFull }, command)).toBe(strictMergeReason);
    expect(await merge({}, "gh api \"search/code?q=pulls/9/merge+repo:example/$PROJECT\"")).toBeUndefined();
    for (const command of [`gh api -H -- --method PUT repos/example/product/pulls/9/merge`, `gh api -H -- --method=PUT -f merge_method=squash repos/example/product/pulls/9/merge`]) expect(await merge({ grants: ownFull }, command)).toBe(strictMergeReason);
    for (const command of [
      `gh pr merge 9 --repo example/product --match-head-commit ${head}`,
      "gh api -X PUT repos/example/product/pulls/9/merge",
      `gh api -X PUT repos/example/product/pulls/9/merge -F sha=${head}`, `gh api -X PUT repos/example/product/pulls/9/merge --field sha=${head}`,
      `gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head.slice(0, 12)}`,
      'gh api -X PUT repos/example/product/pulls/9/merge -f sha="$HEAD"',
      `gh api -X PUT repos/example/product/pulls/9/merge --input body.json -f sha=${head}`,
      `echo '{"sha":"${head}"}' | gh api -X PUT repos/example/product/pulls/9/merge --input -`,
      `gh pr merge 9 --squash --match-head-commit ${head}`,
      `gh pr merge 9 --repo example/product --squash=false --match-head-commit ${head}`,
      `gh pr merge 9 --repo example/product --squash --rebase --match-head-commit ${head}`,
      `gh pr merge 9 --repo example/product --squash --squash=false --match-head-commit ${head}`,
      `gh pr merge 9 --repo example/product -s --squash=false --match-head-commit ${head}`, `gh pr merge 9 --repo example/product --merge=false -s -m --match-head-commit ${head}`,
      `echo --auto | xargs gh pr merge 9 --repo example/product --squash --match-head-commit ${head}`, `echo --input=body.json | xargs gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head}`,
      `gh pr merge 9 --repo example/product --squash=$ON --match-head-commit ${head}`, `gh pr merge 9 --repo example/product --merge="$(echo false)" --match-head-commit ${head}`,
      `GH_REPO=example/product gh pr merge 9 --squash --match-head-commit ${head}`,
      "gh pr merge 9 --repo example/product --squash",
      `gh pr merge 9 --repo example/product --squash --match-head-commit ${head.slice(0, 12)}`,
      'gh pr merge 9 --repo example/product --squash --match-head-commit "$HEAD"',
      `${merging(9, "example/product")} --auto`,
      `${merging(9, "example/product")} --admin`,
      `${merging(9, "example/product")} -d`,
      `${merging(9, "example/product")} --delete-branch`,
      `${merging(9, "example/product")} -sd`,
      `gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head} -F sha=${older}`,
      `gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head} --field sha=@sha.txt`,
      `gh api -X PUT repos/example/product/pulls/9/merge -F sha -f sha=${head}`,
    ]) expect(await merge({ grants: ownFull }, command)).toBe(strictMergeReason);
  });

  test("a shell merge takes no merge message flag in any spelling gh accepts", async () => {
    const strict = merging(9, "example/product");
    const spellings = {
      long: [`${strict} --body done`, `${strict} --body-file message.md`, `${strict} --subject done`, `${strict} --author-email robin`],
      longEquals: [`${strict} --body=done`, `${strict} --body-file=message.md`, `${strict} --subject=done`, `${strict} --author-email=robin`, `${strict} --body=`],
      short: [`${strict} -b done`, `${strict} -F message.md`, `${strict} -t done`, `${strict} -A robin`],
      shortAttached: [`${strict} -bdone`, `${strict} -Fmessage.md`, `${strict} -tdone`, `${strict} -Arobin`],
      shortEquals: [`${strict} -b=done`, `${strict} -F=message.md`, `${strict} -t=done`, `${strict} -A=robin`],
      combined: [`gh pr merge 9 --repo example/product -sb done --match-head-commit ${head}`, `gh pr merge 9 --repo example/product -sF message.md --match-head-commit ${head}`, `gh pr merge 9 --repo example/product -stdone --match-head-commit ${head}`, `gh pr merge 9 --repo example/product -sA robin --match-head-commit ${head}`],
      quoted: [`${strict} --body-file '~/message.md'`, `${strict} --subject "a ~ b"`, `${strict} --subject 'release'~candidate`],
      beforeAction: [`gh pr --subject release merge 9 --repo example/product --squash --match-head-commit ${head}`, `gh pr --author-email robin merge 9 --repo example/product --squash --match-head-commit ${head}`, `gh pr --body-file message.md merge 9 --repo example/product --squash --match-head-commit ${head}`, `gh pr --match-head-commit ${head} merge 9 --repo example/product --squash -F message.md`],
      allowlistOnly: [`${strict} --help=false`],
      shellHidden: [`${strict} $\\\n'--body-file' message.md`, `${strict} 10`],
      boolBeforeAction: [`gh pr --admin 9 merge --repo example/product --squash --match-head-commit ${head} --body-file message.md`, `gh pr --auto 9 merge --repo example/product --squash --match-head-commit ${head}`, `gh pr --delete-branch 9 merge --repo example/product --squash --match-head-commit ${head}`, `gh pr -d 9 merge --repo example/product --squash --match-head-commit ${head}`, `gh pr --version 9 merge --repo example/product --squash --match-head-commit ${head}`, `gh pr -R$'\\nexample/product' merge 9 --repo example/product --squash --match-head-commit ${head}`, `gh pr -R$'\\n' merge 9 --repo example/product --squash --match-head-commit ${head} --body-file message.md`],
      cancelOverridden: [`${strict} --disable-auto --body-file message.md`],
    };
    for (const commands of Object.values(spellings)) for (const command of commands) expect(await merge({ grants: ownFull }, command)).toBe(strictMergeReason);
    for (const command of [`${strict} $"--body-file" message.md`, `${strict} $"-F" message.md`, `${strict} $"--admin"`, `${strict} --disable-auto $"--disable-auto=false" --body-file message.md`, `gh pr merge --disable-auto $"--disable-auto=false" --repo example/product --squash --match-head-commit ${head}`]) expect(await merge({ grants: ownFull }, command)).toBe(localeQuoteReason);
    for (const command of [`${strict} $'--body-file\\0x'=message.md`, `${strict} $'-F\\0'=message.md`, `${strict} $'--body-file\\0ignored' message.md`, `${strict} $'--body-file\\x00' message.md`, `${strict} $'--body-file\\000' message.md`, `$'gh\\0/x' pr merge 9 --repo example/product --squash --match-head-commit ${head} --body-file message.md`, `gh $'-R\\0junk' example/product pr merge 9 --repo example/product --squash --match-head-commit ${head} --body-file message.md`, `gh pr $'-R\\0junk' example/product merge 9 --repo example/product --squash --match-head-commit ${head} --body-file message.md`]) expect(await merge({ grants: ownFull }, command)).toBe(nulWordReason);
    for (const command of [strict, `gh pr merge https://github.com/example/product/pull/9 --rebase --match-head-commit ${head}`, `gh pr merge 9 -R example/product -m --match-head-commit=${head}`, `gh pr --match-head-commit ${head} merge 9 --repo example/product --squash`]) expect(await merge({ grants: ownFull }, command)).toBeUndefined();
    const stale = await merge({ grants: ownFull }, merging(9, "example/product", lower));
    expect(stale).toBeDefined();
    expect(stale).not.toBe(strictMergeReason);
    expect(await merge({ grants: ownFull }, `gh pr --match-head-commit ${lower} merge 9 --repo example/product --squash`)).toBe(stale);
  });

  test("T3's merge tool merges one PR at its full head, without auto or stack, and a GitHub auto-merge tool is refused", async () => {
    const t3 = (input: Record<string, unknown>) => risk(mcp("mcp__t3-code__pull_request_merge", { repository: "example/product", number: 9, expectedHeadSha: head, ...input }), at({ grants: ownFull }));
    expect(await t3({})).toBeUndefined();
    for (const input of [{ auto: true }, { stack: true }, { expectedHeadSha: head.slice(0, 7) }]) expect(await t3(input)).toBe(strictMergeReason);
    const github = (name: string, input: Record<string, unknown> = {}) => risk(mcp(name, { owner: "example", repo: "product", pullNumber: 9, ...input }), at({ grants: ownFull }));
    expect(await github("mcp__github__enable_pull_request_auto_merge", { expectedHeadSha: head })).toBe(strictMergeReason);
    for (const name of ["mcp__plugin_github_github__merge_pull_request", "mcp__github__merge_pull_request"]) {
      expect(await github(name, { expectedHeadSha: head, merge_method: "squash" })).toBeUndefined();
      for (const input of [{}, { expectedHeadSha: head.slice(0, 7) }, { sha: head }, { expected_head_sha: head }]) expect(await github(name, input)).toBe(strictMergeReason);
    }
    const connector = (input: Record<string, unknown>) => risk(mcp("mcp__codex_apps__github_merge_pull_request", { repository_full_name: "example/product", pr_number: 9, ...input }), at({ grants: ownFull }));
    for (const input of [{ expected_head_sha: head }, { expectedHeadSha: head }, {}]) expect(await connector(input)).toBe(strictMergeReason);
  });

  test("a merge names its repository with a non-empty --repo, and a stack merge or an unreadable gh alias is refused", async () => {
    for (const command of [`gh pr merge 9 --repo '' --squash --match-head-commit ${head}`, `gh pr merge 9 --repo= --squash --match-head-commit ${head}`]) expect(await merge({ grants: ownFull }, command)).toBe(strictMergeReason);
    const aliased = (command: string, aliases: Record<string, string> | undefined) => mergeIntent({ tool_name: "Bash", tool_input: { command }, cwd: "/work" }, command, [], { ...io, aliases: () => aliases });
    expect(aliased("gh sm", { sm: "stack merge" }).refusal).toBe(stackMergeReason);
    const config = join(temp.make("gh-"), "config.yml");
    for (const text of ['aliases: {m: "pr merge --admin"}\n', "aliases:\n    ? m\n    : pr merge --admin\n", 'aliases:\n    "m": pr merge --admin\n']) {
      writeFileSync(config, text);
      expect(ghAliases(config)).toBeUndefined();
    }
    writeFileSync(config, "aliases:\n    m: >-\n      pr merge --admin\n");
    expect(ghAliases(config)).toEqual({ m: "pr merge --admin" });
    expect(await risk(aliased(`gh m 9 --repo example/product --squash --match-head-commit ${head}`, ghAliases(config)), at({ grants: ownFull }))).toBe(strictMergeReason);
    for (const command of [`gh m 9 --repo example/product --squash --match-head-commit ${head}`, "gh pr view 9 --repo example/product", "gh version"]) expect(aliased(command, undefined).refusal).toBe(ghConfigReason);
    expect(aliased("gh copilot suggest", {})).toEqual({ targets: [] });
  });

  test("the head a merge names must be the head the gate checked", async () => {
    const moved = `the merge names the head ${older}, but example/product#9 is at ${head} on GitHub`;
    expect(await merge({ grants: ownFull }, merging(9, "example/product", older))).toContain(moved);
    expect(await risk(mcp("mcp__t3-code__pull_request_merge", { repository: "example/product", number: 9, expectedHeadSha: older }), at({ grants: ownFull }))).toContain(moved);
    expect(await merge({ grants: ownFull }, `gh api -X PUT repos/example/product/pulls/9/merge -f sha=${older}`)).toContain(moved);
    expect(await risk(mcp("mcp__plugin_github_github__merge_pull_request", { owner: "example", repo: "product", pullNumber: 9, expectedHeadSha: older }), at({ grants: ownFull }))).toContain(moved);
    const server = (pullNumber: number, alias: number) => risk(mcp("mcp__github__merge_pull_request", { owner: "example", repo: "product", pullNumber, expectedHeadSha: head, repository_full_name: "example/product", pr_number: alias }), at({ grants: ownFull }));
    expect(await server(9, 8)).toBeUndefined();
    expect(await server(8, 9)).toContain("has not passed at the head of example/product#8");
  });

  test("a merge with no thread id is refused, whatever the mode", async () => {
    expect(await merge({ grants: ownFull, thread: undefined })).toContain("T3CODE_THREAD_ID is not set");
    expect(await merge({ grants: ownTooling, thread: undefined, ledger: [card(t1)] })).toContain("T3CODE_THREAD_ID is not set");
  });

  test("through the hook, the thread comes from the harness, and an unknown thread cannot establish its origin even with its own grant", async () => {
    const home = homeIn({ "guards.person": "Robin" });
    const grant = (thread: string): LedgerEvent => ({ type: "mode", mode: "full", for: thread, words: '2026-11-16 "mode full"', thread, message: `m-${thread}`, machine: "hub", at: t1 });
    const ledger = (...events: LedgerEvent[]) => writeFileSync(join(home, ".local/state/hedge/decisions.jsonl"), [gatePass(9, head), ...events].map((event) => JSON.stringify(event)).join("\n") + "\n");
    const github = { pull: async () => pr9({ author: "robin-gh" }), pullFor: async () => undefined };
    const threads = async () => [{ id: "lane", title: "lane", projectId: "product", status: "idle" }];
    const hook = async (command: string, env: Record<string, string> = {}) => (await mergeGate({ tool_name: "Bash", tool_input: { command }, cwd: "/" }, { home, env, github, intent: io, threads }))?.hookSpecificOutput.permissionDecisionReason;
    ledger();
    expect(await hook(`T3CODE_THREAD_ID=lane ${merging(9, "example/product")}`)).toContain("T3CODE_THREAD_ID is not set");
    expect(await hook(`export T3CODE_THREAD_ID=lane; ${merging(9, "example/product")}`)).toContain("T3CODE_THREAD_ID is not set");
    expect(await hook(merging(9, "example/product"), { T3CODE_THREAD_ID: "ghost" })).toContain("the T3 lineage of thread ghost could not be read (T3 does not list thread ghost)");
    ledger(grant("ghost"));
    expect(await hook(merging(9, "example/product"), { T3CODE_THREAD_ID: "ghost" })).toContain("the T3 lineage of thread ghost could not be read");
  });

  test("through the hook, grants come from the ledger and the T3 lineage, never the settings, and the login from gh", async () => {
    const threads = async () => [{ id: "lane", title: "lane", projectId: "product", status: "idle", lineage: { parentThreadId: "conductor" } }, { id: "conductor", title: "conductor", projectId: "product", status: "idle" }];
    const grant = (thread: string): LedgerEvent => ({ type: "mode", mode: "full", for: thread, words: '2026-11-16 "mode full"', thread, message: `m-${thread}`, machine: "hub", at: t1 });
    const repoGrant = (mode: Mode, repo: string): LedgerEvent => ({ type: "mode", mode, repo, words: `2026-11-16 "mode ${mode}"`, thread: "conductor", message: `m-${repo}`, machine: "hub", at: t1 });
    type Machine = { settings?: Record<string, string>; events?: LedgerEvent[]; author?: string; branch?: string; login?: string | null; command?: string; tool?: [string, Record<string, unknown>]; ghConfigDir?: string };
    const hook = async ({ settings = {}, events = [], author = "robin-gh", branch = "feature", login = "robin-gh", command = merging(9, "example/product"), tool, ghConfigDir }: Machine = {}) => {
      const home = homeIn({ "guards.person": "Robin", ...settings });
      writeFileSync(join(home, ".local/state/hedge/decisions.jsonl"), [gatePass(9, head), ...events].map((event) => JSON.stringify(event)).join("\n") + "\n");
      const bin = fakeGh({
        "repos/example/product/pulls/9": { head: { sha: head, ref: branch }, base: { ref: "main", repo: { default_branch: "main" } }, state: "open", user: { login: author }, labels: [] },
        ...login ? { user: { login } } : {},
      });
      const where = { home, env: { T3CODE_THREAD_ID: "lane", PATH: `${bin}:${process.env.PATH}` }, intent: ghConfigDir ? { ...realIntentIO, ghRepo: undefined } : { ...realIntentIO, ghRepo: undefined, aliases: () => ({}) }, threads };
      const call = tool ? { tool_name: tool[0], tool_input: tool[1], cwd: "/" } : { tool_name: "Bash", tool_input: { command }, cwd: "/" };
      return (await mergeGate(call, where))?.hookSpecificOutput.permissionDecisionReason;
    };
    expect(await hook({ events: [grant("lane")], author: "someone", branch: "dream/2026-11-30" })).toBeUndefined();
    expect(await hook({ events: [grant("conductor")], author: "someone" })).toBeUndefined();
    expect(await hook({ events: [grant("conductor")], branch: "dream/2026-11-30" })).toContain("is a dream PR");
    const ownRepository = [repoGrant("auto", "*"), repoGrant("full", "example/product")];
    expect(await hook({ events: ownRepository })).toBeUndefined();
    expect(await hook({ events: ownRepository, author: "someone" })).toContain(askRobin);
    expect(await hook({ events: ownRepository, login: null })).toContain(askRobin);
    expect(await hook({ events: [repoGrant("full", "*")] })).toContain(`${askRobin}. This thread runs in mode full (the repository grant for * of 2026-11-16 in thread conductor)`);
    expect(await hook({ settings: { "pull-requests.mode": "full", "pull-requests.repoModes": "example/product=full", "pull-requests.autonomy": "end" } })).toContain(`${askRobin}. This thread runs in mode supervised (no grant for this thread or its repository)`);
    expect(await hook()).toContain(askRobin);
    expect(await hook({ command: `hedge heavy -- bun run test && ${merging(9, "example/product")}` })).toContain(askRobin);
    for (const command of [`hedge heavy ${merging(9, "example/product")}`, "hedge heavy -- hedge decision void d-1 --reason x", "hedge heavy -- bun packs/pull-requests/commands/decision.ts reverse d-1 --words x"]) expect(await hook({ events: [grant("lane")], command })).toBe(heavyReason);
    expect(await hook({ events: [grant("lane")], command: "hedge heavy bun run test" })).toBeUndefined();
    const own = { events: [grant("lane")], author: "someone" };
    const ghConfigDir = temp.make("gh-");
    writeFileSync(join(ghConfigDir, "config.yml"), "aliases:\n    mb: pr merge --body-file message.md\n    ms: pr merge -st done\n    mm: pr merge --squash\n");
    const configDir = process.env.GH_CONFIG_DIR;
    process.env.GH_CONFIG_DIR = ghConfigDir;
    try {
      for (const command of [`gh mb 9 --repo example/product --squash --match-head-commit ${head}`, `gh ms 9 --repo example/product --match-head-commit ${head}`]) expect(await hook({ ...own, ghConfigDir, command })).toBe(strictMergeReason);
      expect(await hook({ ...own, ghConfigDir, command: `gh mm 9 --repo example/product --match-head-commit ${head}` })).toBeUndefined();
    } finally {
      if (configDir === undefined) delete process.env.GH_CONFIG_DIR;
      else process.env.GH_CONFIG_DIR = configDir;
    }
    for (const command of [`cat <<$'EOF\\0x'\nhi\nEOF\ngh pr merge 9 --repo example/product --squash --match-head-commit ${head} --body-file message.md\n`, `gh pr merge 9 --repo example/product --squash --match-head-commit ${head} --body-file message.md > $'notes\\0.md'`, `cat <<< $'x\\0y' && gh pr merge 9 --repo example/product --squash --match-head-commit ${head} --body-file message.md`, `cat <<< $'x\\0y'`, `printf x > $'notes\\0.md'`]) expect(await hook({ ...own, command })).toBe(nulWordReason);
    for (const command of [`echo $"hi"`, `${merging(9, "example/product")} --disable-auto $"--disable-auto=false" --body-file message.md`]) expect(await hook({ ...own, command })).toBe(localeQuoteReason);
    expect(await hook({ ...own, command: `gh pr $\\\n'merge' 9 --repo example/product --squash --match-head-commit ${head}` })).toBeUndefined();
    expect(await hook({ ...own, command: `gh pr $\\\n'merge' 9 --repo example/product --squash --match-head-commit ${head} --body-file message.md` })).toBe(strictMergeReason);
    expect(await hook({ ...own, command: `gh pr $'-R\\0junk' example/product merge 9 --repo example/product --squash --match-head-commit ${head} --body-file message.md` })).toBe(nulWordReason);
    const denial = await hook({ ...own, command: `${merging(9, "example/product")} --body-file message.md` });
    for (const flag of ["--body", "--body-file", "--subject", "--author-email"]) expect(denial).toContain(`\`${flag}\``);
    for (const command of [`gh pr merge 9 --repo example/product --match-head-commit ${head}`, `${merging(9, "example/product")} --admin`, `gh api -X PUT repos/example/product/pulls/9/merge`, `gh pr --admin 9 merge --repo example/product --squash --match-head-commit ${head} --body-file message.md`, `gh pr --auto 9 merge --repo example/product --squash --match-head-commit ${head}`, `gh pr --delete-branch 9 merge --repo example/product --squash --match-head-commit ${head}`, `gh pr -t$'\\n' merge 9 --repo example/product --squash --match-head-commit ${head} --subject release --body-file message.md`, `printf '\\%s\\n' '${merging(9, "example/product")} --body-file message.md' | sh`, `printf '${merging(9, "example/product")} --body-fi\\0le message.md\\n' | sh`]) expect(await hook({ ...own, command })).toBe(strictMergeReason);
    for (const command of [`${merging(9, "example/product")} $'--body-file\\x{100}' message.md`, `${merging(9, "example/product")} $'--body-file\\cࠡ' message.md`, `${merging(9, "example/product")} $'--body-file\\c\\\\\\0' message.md`, `${merging(9, "example/product")} $'--body-fil\\u0065' message.md`, `${merging(9, "example/product")} --body-file $'\\U7FFFFFFF'`, `cat <<$'\\uFEFFEOF'\nhi\n\uFEFFEOF\n${merging(9, "example/product")} --body-file message.md\nEOF\n`, `cat <<$'\\xe2'$'\\x80\\x94'EOF\nhi\n—EOF\n${merging(9, "example/product")} --body-file message.md\nEOF\n`]) expect(await hook({ ...own, command })).toBe(ansiEscapeReason);
    expect(await hook({ ...own, command: `gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head}` })).toBeUndefined();
    for (const command of [`hedge decision record --mark 👤 --class merge --pr example/product#9 --condition '${head}: merge card' --answer x && ${merging(9, "example/product")}`, `${merging(9, "example/product")}; hedge decision void d-1 --reason x`, `bun packs/pull-requests/commands/decision.ts reverse d-1 --words x | gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head}`, `hedge decision $VERB --mark 👤 --pr example/product#9 && ${merging(9, "example/product")}`, `hedge decision "$(printf record)" --mark 👤; ${merging(9, "example/product")}`, `$CLI record --mark 👤 && ${merging(9, "example/product")}`, `hedge decision rec* --mark 👤 && ${merging(9, "example/product")}`, `hedge decision r?cord --mark 👤; ${merging(9, "example/product")}`, `~/bin/h* record --mark 👤; ${merging(9, "example/product")}`]) expect(await hook({ ...own, command })).toBe(batchReason);
    expect(await hook({ ...own, command: `hedge decision record --mark 🤖 --class merge --pr example/product#9 --answer x && gh pr view 9 --repo example/product` })).toBeUndefined();
    for (const command of ["gh api -X GET repos/example/product/pulls/9/merge", "gh api --method HEAD repos/example/product/pulls/9/merge", "gh api -X PUT --method GET repos/example/product/pulls/9/merge"]) expect(await hook({ command })).toBeUndefined();
    const t3 = { repository: "example/product", number: 9, expectedHeadSha: head };
    expect(await hook({ ...own, tool: ["mcp__t3-code__pull_request_merge", t3] })).toBeUndefined();
    expect(await hook({ ...own, tool: ["mcp__t3-code__pull_request_merge", { ...t3, stack: true }] })).toBe(strictMergeReason);
    expect(await hook({ ...own, tool: ["mcp__t3-code__pull_request_merge", { ...t3, expectedHeadSha: older }] })).toContain(`the merge names the head ${older}`);
    const github = { owner: "example", repo: "product", pullNumber: 9, expectedHeadSha: head };
    expect(await hook({ ...own, tool: ["mcp__plugin_github_github__merge_pull_request", github] })).toBeUndefined();
    expect(await hook({ events: [], author: "someone", tool: ["mcp__plugin_github_github__merge_pull_request", github] })).toContain(askRobin);
    expect(await hook({ ...own, tool: ["mcp__github__merge_pull_request", { owner: "example", repo: "product", pullNumber: 9, expectedHeadSha: head, repository_full_name: "example/other", pr_number: 8 }] })).toBeUndefined();
    for (const input of [{ repository_full_name: "example/product", pr_number: 9, expectedHeadSha: head }, { owner: { toString: null }, repo: "product", pullNumber: 9, expectedHeadSha: head }, { owner: "example", repo: "product", pullNumber: { toString: null }, expectedHeadSha: head }]) expect(await hook({ ...own, tool: ["mcp__github__merge_pull_request", input] })).toContain("merges a PR without naming the PR");
    expect(await hook({ ...own, tool: ["mcp__codex_apps__github_merge_pull_request", { repository_full_name: "example/product", pr_number: 9, expected_head_sha: head }] })).toBe(strictMergeReason);
    const argv = ["gh", "pr", "merge", "9", "--repo", "example/product", "--squash", "--match-head-commit", head];
    expect(await hook({ ...own, tool: ["exec_command", { cmd: argv }] })).toBeUndefined();
    for (const hiding of ["#", "'", "\""]) expect(await hook({ ...own, tool: ["exec_command", { cmd: [...argv, hiding, "--admin"] }] })).toBe(strictMergeReason);
    for (const command of [`gh api -X PUT repositories/1/pulls/9/merge -f sha=${head}`, `gh api -X PUT Repos/example/product/pulls/9/merge -f sha=${head}`, `gh api -X PUT https://api.github.com/repositories/1/pulls/9/merge -f sha=${head}`]) expect(await hook({ ...own, command })).toBe(strictMergeReason);
    expect(await hook({ ...own, command: `curl -X PUT -H "Authorization: token $T" https://api.github.com/repositories/1/pulls/9/merge -d '{"sha":"${head}"}'` })).toBe(rawReason);
    expect(await hook({ ...own, command: "gh api repositories/1/pulls/9/merge" })).toBeUndefined();
    for (const input of [{ auto: "true" }, { stack: 1 }, { auto: null }, { stack: "yes" }]) expect(await hook({ ...own, tool: ["mcp__t3-code__pull_request_merge", { ...t3, ...input }] })).toBe(strictMergeReason);
    expect(await hook({ ...own, tool: ["mcp__t3-code__pull_request_merge", { ...t3, auto: false, stack: false }] })).toBeUndefined();
    for (const command of ["gh stack merge", "gh stack -R example/product merge --all", "gh ext exec stack merge", "gh extension exec stack merge", "gh-stack merge"]) expect(await hook({ ...own, command })).toBe(stackMergeReason);
    expect(await hook({ ...own, command: "gh stack push" })).toBeUndefined();
    for (const path of ["repos/example/product/pulls/9/merge-async", "repositories/1/pulls/9/merge-async", "/Repos/example/product/pulls/9/merge-async", "https://api.github.com/repos/example/product/pulls/9/merge-async"]) expect(await hook({ ...own, command: `gh api -X PUT ${path} -f merge_action=direct_merge` })).toBe(strictMergeReason);
    expect(await hook({ ...own, command: "curl -X PUT https://api.github.com/repos/example/product/pulls/9/merge-async -d '{}'" })).toBe(rawReason);
    expect(await hook({ ...own, command: "gh api repos/example/product/pulls/9/merge-async" })).toBeUndefined();
    const strictMerge = merging(9, "example/product");
    for (const command of [`C="${strictMerge} --admin"; $C`, `C="${strictMerge} --admin"; eval "$C"`, `$(echo ${strictMerge} --admin)`, `set -- ${strictMerge} --admin; "$@"`, `m() { ${strictMerge} --admin; }; m`, `function m { ${strictMerge} --admin; }; m`, `bash -c '$0 "$@"' ${strictMerge} --admin`, `C=curl; $C -X PUT https://api.github.com/repos/example/product/pulls/9/merge`, `bash <<'EOF'\nC="${strictMerge} --admin"; $C\nEOF`]) expect(await hook({ ...own, command })).toBe(runTimeNameReason);
    expect(await hook({ ...own, command: "C=9; echo $C; gh pr view 9 --repo example/product" })).toBeUndefined();
    expect(await hook({ ...own, tool: ["exec_command", { cmd: ["bash", "-c", '$0 "$@"', ...argv, "--admin"] }] })).toBe(runTimeNameReason);
    expect(await hook({ ...own, tool: ["exec_command", { cmd: ["bash", "-lc", `${strictMerge} --admin`] }] })).toBe(strictMergeReason);
    for (const mutation of ["mergePullRequest", "enablePullRequestAutoMerge"]) expect(await hook({ ...own, command: `C=gh; $C api graphql -f query='mutation{${mutation}(input:{pullRequestId:"x"}){clientMutationId}}'` })).toBe(runTimeNameReason);
    for (const path of ["repos/example/product/pulls/9%2Fmerge", "repos/example/product/pulls/9%2fmerge", "repos%2Fexample%2Fproduct/pulls/9/merge", "repos/example/product/pulls/9%5Cmerge"]) expect(await hook({ ...own, command: `gh api -X PUT ${path} -f sha=${head}` })).toBe(encodedEndpointReason);
    expect(await hook({ ...own, command: "gh api repos/example/product/contents/a%2Fb" })).toBeUndefined();
    expect(await hook({ ...own, command: "\"$BUN\" --version && gh pr view 9 --repo example/product --json mergeStateStatus,mergeCommit" })).toBeUndefined();
    for (const command of [
      "python3 - <<'EOF'\np = 'body.md'\ns = open(p).read()\nopen(p, 'w').write(s.replace('gh pr merge', 'gh pr merge --squash'))\nEOF",
      "cat > body.md <<'EOF'\n`gh pr merge` waits for the card.\n$ gh pr merge 9 --squash\nEOF",
      "gh issue view 440 --repo example/product --json body --jq .body > body.md && python3 -I - body.md <<'EOF'\nimport sys\ntext = open(sys.argv[1]).read()\nprint(text.count('merge'))\nEOF",
    ]) expect(await hook({ ...own, command })).toBeUndefined();
  });

  test("in mode full, a user gate-override recorded from the documented card merges a PR whose gate has not passed without a separate merge card", async () => {
    const threads = async () => [{ id: "lane", title: "lane", projectId: "product", status: "idle", lineage: { parentThreadId: "conductor" } }, { id: "conductor", title: "conductor", projectId: "product", status: "idle" }];
    const grant = (thread: string): LedgerEvent => ({ type: "mode", mode: "full", for: thread, words: '2026-11-16 "mode full"', thread, message: `m-${thread}`, machine: "hub", at: t1 });
    const repoGrant = (mode: Mode, repo: string): LedgerEvent => ({ type: "mode", mode, repo, words: `2026-11-16 "mode ${mode}"`, thread: "conductor", message: `m-${repo}`, machine: "hub", at: t1 });
    const cardQuestion = `Merge [example/product#9](https://github.com/example/product/pull/9) at ${head} without a gate pass (gate-override)?`;
    const run = async (events: LedgerEvent[], recordOverride: boolean, author = "robin-gh") => {
      const home = homeIn({ "guards.person": "Robin" });
      writeFileSync(join(home, ".local/state/hedge/decisions.jsonl"), events.map((event) => JSON.stringify(event)).join("\n") + "\n");
      const bin = fakeGh({
        "repos/example/product/pulls/9": { head: { sha: head, ref: "feature" }, base: { ref: "main", repo: { default_branch: "main" } }, state: "open", user: { login: author }, labels: [] },
        user: { login: "robin-gh" },
      });
      const env = { T3CODE_THREAD_ID: "lane", HEDGE_SETTINGS: JSON.stringify({ "guards.person": "Robin" }), PATH: `${bin}:${process.env.PATH}` };
      if (recordOverride) {
        const code = await decisionCommand(
          ["record", "--mark", "👤", "--class", "merge", "--kind", "gate-override", "--pr", "example/product#9", "--condition", `${head}: user directed merge after park`],
          {
            home, cwd: "/", env, print: () => {}, threads,
            threadWords: async (id) => {
              if (id === "lane") return [{ thread: "lane", id: "req-override:0", text: "Override the gate", answered: cardQuestion, at: t1, source: "question" }];
              if (id === "conductor") return [];
              throw new Error(`No thread ${id}`);
            },
          },
        );
        expect(code).toBe(0);
      }
      return (await mergeGate({ tool_name: "Bash", tool_input: { command: merging(9, "example/product") }, cwd: "/" }, { home, env, intent: { ...realIntentIO, ghRepo: undefined, aliases: () => ({}) }, threads }))?.hookSpecificOutput.permissionDecisionReason;
    };
    expect(await run([grant("lane")], false)).toContain("has not passed");
    expect(await run([grant("lane")], true, "someone")).toBeUndefined();
    expect(await run([grant("conductor")], true, "someone")).toBeUndefined();
    expect(await run([repoGrant("auto", "*"), repoGrant("full", "example/product")], true)).toBeUndefined();
    expect(await run([repoGrant("full", "*")], true)).toContain(askRobin);
  });

  test("through the hook, with the repository grants a machine holds and every mode setting at full, own tooling holds only for the login's PR in a repository with its own full grant", async () => {
    const threads = async () => [{ id: "lane", title: "lane", projectId: "product", status: "idle" }];
    const repoGrant = (mode: Mode, repo: string): LedgerEvent => ({ type: "mode", mode, repo, words: `2026-11-16 "mode ${mode}"`, thread: "conductor", message: `m-${repo}`, machine: "hub", at: t1 });
    const recorded = [repoGrant("auto", "*"), repoGrant("full", "robin-gh/*"), repoGrant("full", "PostHog/hedge"), repoGrant("full", "example/notes"), repoGrant("full", "example/engine"), repoGrant("full", "example/packs")];
    const everyFull = { "guards.person": "Robin", "pull-requests.mode": "full", "pull-requests.repoModes": "posthog/posthog=full, other/tools=full", "pull-requests.autonomy": "end", "pull-requests.threadMode": "full" };
    const hook = async (repository: string, author: string) => {
      const home = homeIn(everyFull);
      const pass: LedgerEvent = { type: "gate", engineVersion: "gate-v1", base: "main", repository, pr: 9, commit: head, passed: true, machine: "box-2", at: t0 };
      writeFileSync(join(home, ".local/state/hedge/decisions.jsonl"), [pass, ...recorded].map((event) => JSON.stringify(event)).join("\n") + "\n");
      const bin = fakeGh({
        [`repos/${repository}/pulls/9`]: { head: { sha: head, ref: "feature" }, base: { ref: "main", repo: { default_branch: "main" } }, state: "open", user: { login: author }, labels: [] },
        user: { login: "robin-gh" },
      });
      const where = { home, env: { T3CODE_THREAD_ID: "lane", HEDGE_SETTINGS: JSON.stringify(everyFull), PATH: `${bin}:${process.env.PATH}` }, intent: { ...realIntentIO, ghRepo: undefined, aliases: () => ({}) }, threads };
      return (await mergeGate({ tool_name: "Bash", tool_input: { command: merging(9, repository) }, cwd: "/" }, where))?.hookSpecificOutput.permissionDecisionReason;
    };
    expect(await hook("PostHog/hedge", "robin-gh")).toBeUndefined();
    expect(await hook("robin-gh/tools", "robin-gh")).toBeUndefined();
    expect(await hook("PostHog/hedge", "someone")).toContain(`${askRobin}. This thread runs in mode full (the repository grant for posthog/hedge of 2026-11-16 in thread conductor)`);
    expect(await hook("PostHog/posthog", "robin-gh")).toContain(`${askRobin}. This thread runs in mode auto (the repository grant for * of 2026-11-16 in thread conductor)`);
    expect(await hook("other/tools", "robin-gh")).toContain(`${askRobin}. This thread runs in mode auto (the repository grant for * of 2026-11-16 in thread conductor)`);
  });

  test("a thread's own full grant merges any PR; an inherited one merges any PR but a dream PR", async () => {
    const dreams = [pr9({ branch: "dream/2026-11-30" }), pr9({ branch: "deep/2026-11-23" }), pr9({ labels: ["dream"] }), pr9({ labels: ["Deep-Dream"] })];
    expect(await merge({ grants: inheritedFull })).toBeUndefined();
    for (const pull of dreams) {
      expect(await merge({ grants: ownFull, pull })).toBeUndefined();
      expect(await merge({ grants: inheritedFull, pull })).toContain("is a dream PR");
      expect(await merge({ grants: ownTooling, pull: { ...pull, author: "robin-gh" } })).toContain("is a dream PR");
      expect(await merge({ grants: inheritedFull, pull, ledger: [card(t1)] })).toBeUndefined();
    }
    expect(await merge({ grants: ownFull, pull: pr9({ branch: "dreamy/x", labels: ["dreams"] }) })).toBeUndefined();
  });

  test("own tooling merges in mode auto or full only where the repository's own grant, not the grant for *, is full and the machine's GitHub login opened the PR", async () => {
    expect(await merge({ grants: ownTooling, pull: pr9({ author: "robin-gh" }) })).toBeUndefined();
    expect(await merge({ grants: ownTooling, pull: pr9({ author: "Robin-GH" }) })).toBeUndefined();
    expect(await merge({ grants: { repository: repoFull }, pull: pr9({ author: "robin-gh" }) })).toBeUndefined();
    expect(await merge({ grants: ownTooling, pull: pr9({ author: "dependabot[bot]" }) })).toContain(askRobin);
    expect(await merge({ grants: ownTooling, pull: pr9() })).toContain(askRobin);
    expect(await merge({ grants: ownTooling, pull: pr9({ author: "robin-gh" }), login: undefined })).toContain(askRobin);
    expect(await merge({ grants: { granted: "supervised", repository: repoFull }, pull: pr9({ author: "robin-gh" }) })).toContain(askRobin);
    expect(await merge({ grants: { repository: profileFull }, pull: pr9({ author: "robin-gh" }) })).toContain(`${askRobin}. This thread runs in mode full (the repository grant for * of 2026-11-16 in thread conductor)`);
    expect(await merge({ grants: { granted: "auto", repository: profileFull }, pull: pr9({ author: "robin-gh" }) })).toContain(askRobin);
  });

  test("without a grant, only the person's Merge card at the head in this thread merges", async () => {
    expect(await merge()).toContain(`${askRobin}. This thread runs in mode supervised`);
    expect(await merge({ ledger: [card(t1)] })).toBeUndefined();
    expect(await merge({ ledger: [card(t1, { thread: "other" })] })).toContain(askRobin);
    expect(await merge({ ledger: [card(t1, { commit: older })] })).toContain(askRobin);
    expect(await merge({ ledger: [card(t1, { mark: "🤖" })] })).toContain(askRobin);
    expect(await merge({ ledger: [card(t1), { type: "void", id: `c-${t1}`, reason: "pushed", at: t2 }] })).toContain(askRobin);
  });

  test("a Keep it open answer holds the PR in every mode until the person's newer Merge card at the head, also after a void or reverse, and a reversal to Keep it open makes no hold", async () => {
    const held = `Robin chose "Keep it open" for example/product#9 (hold)`;
    for (const grants of [ownFull, inheritedFull, ownTooling, undefined]) expect(await merge({ grants, pull: pr9({ author: "robin-gh" }), ledger: [hold] })).toContain(held);
    expect(await merge({ grants: ownFull, ledger: [hold, card(t2)] })).toBeUndefined();
    expect(await merge({ ledger: [hold, card(t2)] })).toBeUndefined();
    expect(await merge({ grants: ownFull, ledger: [card(t1, { id: "early" }), card(t2, { id: "hold", answer: "Keep it open (Recommended)" })] })).toContain(held);
    expect(await merge({ grants: ownFull, ledger: [hold, card(t2, { commit: older })] })).toContain(held);
    const unrelated = card(t2, { id: "unrelated" });
    if (unrelated.type === "decide") unrelated.decision.question = `Resolve the review thread on example/product#9 at ${head}? It came from example/merge-bot.`;
    expect(await merge({ grants: ownFull, ledger: [hold, unrelated] })).toContain(held);
    const late = card("2026-11-16T11:00:00Z", { id: "late", answer: "Keep it open" });
    for (const ledger of [[late, card("not a time", { id: "bad", answer: "Keep it open" }), hold, card(t2)], [card("not a time", { id: "bad", answer: "Keep it open" }), card(t2)]]) expect(await merge({ grants: ownFull, ledger })).toContain("Robin's \"Keep it open\" for example/product#9 (bad) has a time the hook cannot read, so no merge card counts as newer. Fix its time in the decision ledger");
    expect(await merge({ grants: ownFull, ledger: [hold, card(t2, { mark: "🤖" })] })).toContain(held);
    expect(await merge({ grants: ownFull, ledger: [hold, card(t2), { type: "void", id: `c-${t2}`, reason: "pushed", at: t2 }] })).toContain(held);
    expect(await merge({ grants: ownFull, ledger: [hold, { type: "void", id: "hold", reason: "the person said go", at: t2 }] })).toContain(held);
    expect(await merge({ grants: ownFull, ledger: [hold, { type: "reverse", id: "hold", words: "go ahead", thread: "lane", message: "m-later", machine: "hub", at: t2 }] })).toContain(held);
    expect(await merge({ grants: ownFull, ledger: [card(t1, { id: "hold", answer: "Keep it open", mark: "🤖" })] })).toBeUndefined();
    expect(await merge({ grants: ownFull, ledger: [card(t0), hold, card(t2, { thread: "other" })] })).toContain(held);
    expect(await merge({ ledger: [card(t0), hold, card(t2, { thread: "other" })] })).toContain(held);
    const reverse = (words: string): LedgerEvent => ({ type: "reverse", id: `c-${t0}`, words, thread: "lane", message: "m-reverse", machine: "hub", at: t1 });
    for (const words of ['2026-11-16 "Keep it open"', '"Keep it open" on 2026-11-16', 'On 2026-11-16 they wrote “Keep it “really” open”', '2026-11-16 "Merge it after all"']) expect(await merge({ grants: ownFull, ledger: [card(t0), reverse(words)] })).toBeUndefined();
    const other = (decision: Partial<Decision>): LedgerEvent => { const event = card(t0, { id: "other" }) as Extract<LedgerEvent, { type: "decide" }>; return { ...event, decision: { ...event.decision, ...decision } }; };
    expect(await merge({ grants: ownFull, ledger: [other({ scope: { prs: ["example/product#9"], kinds: ["live-run"] }, mark: "🤖", answer: "accept the gap" }), { type: "reverse", id: "other", words: '2026-11-16 "Keep it open"', thread: "lane", message: "m-reverse", machine: "hub", at: t1 }] })).toBeUndefined();
    expect(await merge({ grants: ownFull, ledger: [other({ scope: { prs: ["example/product#9", "example/product#10"], condition: "the person keeps it open" }, answer: '2026-11-16 "Keep it open"' })] })).toContain(`Robin chose "Keep it open" for example/product#9 (other)`);
  });

  test("every direct merge path gets the grant check, exempt repositories included, and the Trunk enqueue keeps its own path", async () => {
    const m = merging(9, "example/product");
    for (const command of [
      `env FOO=1 ${m}`, `T3CODE_THREAD_ID=conductor ${m}`, `sudo -u root ${m}`, `timeout 60 ${m}`, `nohup ${m}`, `command ${m}`, `exec ${m}`, `nice -n 5 ${m}`,
      `bash -c '${m}'`, `sh -c "${m}"`, `bash -lc '${m}'`, `eval '${m}'`, `echo $(${m})`, `bash <<'EOF'\n${m}\nEOF`, `echo '${m}' | bash`,
      `cd /tmp && ${m}`, `(${m})`, `{ ${m}; }`, `true && ${m}`, `if true; then ${m}; fi`, `for x in 1; do ${m}; done`,
      `gh api -X PUT repos/example/product/pulls/9/merge -f sha=${head}`, `gh api --method PUT repos/{owner}/{repo}/pulls/9/merge -f merge_method=squash -f sha=${head}`,
    ]) expect(await merge({}, command)).toContain(askRobin);
    expect(await risk(mcp("mcp__plugin_github_github__merge_pull_request", { owner: "example", repo: "product", pullNumber: 9, expectedHeadSha: head }), at())).toContain(askRobin);
    expect(await risk(mcp("mcp__t3-code__pull_request_merge", { repository: "example/product", number: 9, expectedHeadSha: head }), at())).toContain(askRobin);
    expect(await merge({}, merging(9, "own/tooling"))).toContain(askRobin);
    expect(await merge({ grants: ownFull }, merging(9, "own/tooling"))).toBeUndefined();
    expect(await merge({}, "echo 9 | xargs gh pr merge --repo example/product")).toContain("without naming the PR");
    expect(await merge({ thread: undefined }, "gh pr comment 9 --repo example/product --body '/trunk merge'")).toBeUndefined();
  });

  test("a merge, an enqueue or a decision void or reverse inside hedge heavy is refused, and the rest of hedge heavy runs", async () => {
    const home = homeIn({ "guards.person": "Robin" });
    const hook = async (command: string) => (await mergeGate({ tool_name: "Bash", tool_input: { command }, cwd: "/" }, { home, env: {} }))?.hookSpecificOutput.permissionDecisionReason;
    const m = merging(9, "example/product");
    for (const command of [
      `hedge heavy -- ${m}`, `fleet heavy -- ${m}`, `hedge heavy -- env A=1 ${m}`, `hedge heavy -- hedge heavy -- ${m}`,
      `hedge heavy -- bash -c '${m}'`, `hedge heavy -- sh <<'EOF'\n${m}\nEOF`, `hedge heavy -- bash -c "echo; eval '${m}'"`,
      "hedge heavy -- gh pr merge 9", "hedge heavy -- gh api -X PUT repos/example/product/pulls/9/merge",
      "hedge heavy -- gh pr comment 9 --repo example/product --body '/trunk merge'", "hedge heavy -- trunk merge 9",
      "hedge heavy -- hedge decision void d-1 --reason x", "hedge heavy -- hedge decision reverse d-1 --words 'go'",
      "echo d-1 | hedge heavy -- xargs hedge decision void --reason x", "echo d-1 | hedge heavy -- xargs -n 1 hedge decision void --reason x",
      "echo d-1 | hedge heavy -- xargs --max-args 1 hedge decision void --reason x",
      "hedge heavy -- printf '%s\\n' decision void", "hedge heavy -- echo hedge decision reverse d-1", "echo d-1 | hedge heavy -- xargs --delimiter , -P 2 fleet decision reverse --words x",
      `echo d-1 | hedge heavy -- xargs -I {} hedge decision reverse {} --words '2026-12-01 "Keep it open"'`,
      "hedge heavy -- find ids -type f -exec hedge decision void {} --reason x \\;", "hedge heavy -- find ids -exec env A=1 hedge decision void {} --reason x \\;",
      "echo d-1 | hedge heavy -- xargs timeout 60 hedge decision void --reason x", 'O="--unit job"; hedge heavy $O -- gh api -X PUT repos/example/product/pulls/9/merge', "shopt -s nullglob; hedge heavy *.none -- gh api -X PUT repos/example/product/pulls/9/merge", "hedge heavy {,} -- gh api -X PUT repos/example/product/pulls/9/merge",
      `O="--unit job"; hedge heavy $O -- gh pr comment 9 --repo example/product --body '/trunk merge'`, "hedge heavy -- find ids -execdir bun /engine/src/cli.ts decision void {} --reason x +",
      "hedge heavy -- bun /engine/src/cli.ts decision void d-1", "hedge heavy -- bash -c 'hedge decision reverse d-1'", "hedge heavy -- hed$'g'e decision void d-1",
      "G=gh; hedge heavy -- $G pr merge 9", "hedge heavy -- $(echo gh) pr merge 9", "H=hedge; hedge heavy -- $H decision void d-1",
      `hedge heavy ${m}`, `fleet heavy ${m}`, `hedge heavy --unit job ${m}`, `hedge heavy --unit job --service web -- ${m}`, `hedge heavy env A=1 ${m}`,
      "hedge heavy hedge decision void d-1", "hedge heavy bash -c 'hedge decision reverse d-1'", "hedge heavy -- fleet decision void d-1", "hedge heavy -- bun run /engine/src/cli.ts decision reverse d-1",
    ]) expect(await hook(command)).toBe(heavyReason);
    for (const command of [
      "hedge heavy -- bun run test", "hedge heavy -- bun test packs/guards/merge-gate.test.ts", "hedge heavy -- $BUN run typecheck", "hedge decision void d-1 --reason x", "hedge heavy -- hedge decision record --mark 🤖",
      'hedge heavy -- env -u CLAUDE_CONFIG_DIR HOME="$(mktemp -d)" bun test packs/pull-requests/lib/merge-gate-ledger.test.ts',
      "hedge heavy -- env $(env | grep -o '^HEDGE_[A-Za-z0-9_]*' | sed 's/^/-u /') HOME=$T sh -c 'bun run test > full-merge.txt 2>&1'",
      "hedge heavy -- grep -r 'decision void' packs", "hedge heavy -- find . -name 'decision*' -print",
      "hedge heavy bun run test", "hedge heavy --unit job bun run typecheck", "hedge heavy --holders",
    ]) expect(await hook(command)).toBeUndefined();
  });
});

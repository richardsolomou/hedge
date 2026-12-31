import { closeSync, existsSync, openSync, statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { askGap, allFinishedReviews, gapCardRef, levelLockDirectory, pinnedLevel, pullRequestDirectory, savedFindings, summaryGaps, authorOf, ciRunningCode, readDecisions, finishReview, requireClosingMode, listStanding, panelCommit, proofDirectory, readJson, readOwed, recordGap, recordGapCommand, recordStanding, requireRoundChoice, requireNone, requireProofs, requireReservation, respondToReview, reuseProof, reviewDirectory, reviewLabel, reviewNames, reviewRecords, reviewRoots, roundId, saveProof, startReview, storeCapturedFindings, unfinishedReview, writeJson, markRecorded, readReservation, recordReceipt, roundDirectories, unrecordedElsewhere, recordFailure, recordMalformed, dropFinalRead, droppedFinalReads, type Reservation, type CapturedBy, type ProofIdentity, type GapProof, type ProofSummary } from "./proof.ts";
import { answerNumbers, earlierAnswers, triageRule, type FinishedRead } from "./proof-findings.ts";
import { ledgerRoot, type PullHead } from "./proof-store.ts";
import { AnswerTaken, appendHeard, appendOnce, decideAlone, hearUser, ledgerHolds, ledgerOf, modesOf } from "./decision-cli.ts";
import { fold, gateEngineVersion, keptOwed, refText, tierOf, usersAcceptance, thisMachine, type Decision, type LedgerEvent } from "./decision-ledger.ts";
import { LedgerUnavailable } from "./decision-store.ts";
import { autonomyOf, gradeOf, type Grade } from "./proof-autonomy.ts";
import { commandT3, NoMode, rememberingThreads, t3Threads, type Mode, type Modes, type ReadThreads } from "./mode.ts";
import { checkoutRepository } from "./mode-cli.ts";
import { ciOf, pullSnapshot, readComment, readPullRequest, restJson, runIn, type PullRequest } from "./pr-ci.ts";
import { isCommitSha } from "./proof-end-table.ts";
import { askModelOrClaude, family, isQuotaExhausted, otherFamily, modelLabel, quotaExitCode, readRubric, reviewerRow, sessionFamily, skillReferences, verifyRow, type Family, type Usage } from "./proof-models.ts";
import { runProof, type RunIO } from "./proof-run.ts";
import { mutationSweepReason, requireMutationSweep } from "./proof-mutation-sweep.ts";
import { combinedLens, lensBrief, lensIdle, lensLog, panelLenses, panelLines, publishPanel, readPlan, recordWorker, requeueFailed, resolveLens, runLens, stagedPlan, stagePanel, waitForPanel, withRoundLock, lockNewRound, processStart, roundLock, RoundBusy, RoundGone, type Lens, type LockOwner, type PanelIO, type Plan, type RoundLock, type StartTime } from "./proof-panel.ts";
import { attachProofs, githubRequest, publishProof, type GitHub } from "./proof-publish.ts";
import { displayLine, recordCaption, recordLines } from "./proof-display.ts";
import { prodShapeResult, receiptClose, receiptOpen } from "./proof-receipt.ts";
import { runReceipt } from "./proof-receipt-command.ts";
import { receiptBudget } from "./proof-receipt-page.ts";
import { publisherSeam } from "./proof-receipt-publisher.ts";
import { historyCap, plainDiff, reviewPrompt } from "./proof-review.ts";
import { addedLines, isLockfile } from "./pr-size.ts";
import { parseVerify, submittedFixes, unreadableFindings, verifiedFindings, verifyPrompt, type SubmittedFix, type VerifyInput } from "./proof-verify.ts";
import { secretKinds } from "../../base/hooks/secret-guard.ts";
import { leftOutNote, rangeIsEmpty, reviewRange } from "./proof-range.ts";
import { gitCommitReader, quietCommitIn, sameTreeIn } from "./proof-delta.ts";
import { baseDrift, baseRefs, baseTip, cleanBaseMerge, mergeBase, pullRequestDetails, topLevel } from "./proof-checkout.ts";
import { readCriticalPaths } from "./proof-judge.ts";
import { previewJudge, finalGate, reviewLimit, type FinalGate } from "./proof-gate.ts";
import { githubApi, githubGateIO, mergeQuestionLines, type OpenGap, type GateIO, type Pull } from "./merge-card-question.ts";
import { candidateMarks, candidateSetting, checkMarksRef, gatesOnCandidate, isCandidate, markCandidate, refusal } from "./proof-candidate.ts";
import { ghThrough } from "./gh.ts";
import { closingFindings } from "./pr-threads.ts";
import { checkClosingFix, closingReviewers, needsFiles } from "./closing-review.ts";
import { anchorCheck } from "./finding-anchors.ts";
import { answeredLevel, antiOverengineeringLens, dangerOf, levelCardChoice, levelDecisionOf, lensesOf, levelLine, levelName, levelPrompt, levelQuestion, levelValue, effectiveLevel, rebloatWarning, splitHintLines, type Level, type ReviewLevel } from "./review-level.ts";
import { reviewRules } from "./review-rules.ts";
import type { ThreadWords } from "./proof-answers.ts";
import { numberSetting } from "../../base/lib/settings.ts";
import { bunScript } from "../../../src/runner/bun.ts";

export type { RunIO };

export type ProofContext = {
  home: string; cwd: string; env: Record<string, string | undefined>; print: (text: string) => void; now?: () => Date; threadWords?: ThreadWords;
  detach?: (args: string[], log: string) => Promise<number>; pause?: (ms?: number) => Promise<void>; github?: GitHub; runIO?: RunIO;
  pid?: number; startTime?: StartTime; threads?: ReadThreads; modes?: Modes; mergeQuestionDeadline?: (ms: number, signal: AbortSignal) => Promise<void>;
};
type Result = { code: number; stdout: string; stderr: string };
type Run = (command: string[]) => Result;
type Parsed = { options: Map<string, string>; lists: Map<string, string[]>; flags: Set<string>; files: string[]; command?: string[] };
type CommandContext = ProofContext & { run: Run; lock: () => Promise<RoundLock>; modes: Modes; knownThreads: ReadThreads };
type Subcommand = {
  usage: string; summary: string; examples: string[]; options?: string[]; repeatable?: string[]; flags?: string[]; hidden?: boolean; takesCommand?: boolean;
  run: (parsed: Parsed, identity: () => ProofIdentity, context: CommandContext) => Promise<number>;
};

const dangerHelp = `A danger PR gets one more read than its level and the high panel, and its level line says "with a danger
read". A PR is a danger PR when the Tier is critical, a changed production file has a path segment with guard, scrub,
redact, sanit, pars, auth, permission, secret, token, send, delete or purge in it, or a changed file matches a glob in a
code block of the critical-path file that pull-requests.criticalPathFiles names. The first read pins the danger read
with the level; a later commit neither adds nor drops it.`;

const overrideHelp = `The PR's review level, which hedge proof level prints, sets its review cap: 2 reads at low, 3 at medium and 4 at
high, round 1 included, whoever set the level. ${dangerHelp} Every read counts, clean reads included, in every phase and every mode,
and the cap is checked on every new reservation; a retry of a reserved read reuses its slot. Every spelling of the
repository reads and writes the PR's one set of review records; a dropped read and a final read of a merge of the base
that resolved a conflict count for nothing. That merge gets its free read once a read, or the gate's carry of one, covers
every PR commit below it, such as after exact reverts. When unread commits below it end that carry, the refusal names
where it stops.
Reads that a Hedge engine without the cap left on a PR count for nothing: the PR's first read under the cap frees them
once, and every read after it counts. At the cap, first check whether the closing read applies. Otherwise revert unread
production commits and list eligible non-blocking majors under "## Known issues". An open blocker holds the merge.
Before the last read under the cap, hedge fetches the base and refuses the read while the base has commits since the PR's
merge base that change files the PR changes, so that a merge of the base happens while a read is left to cover it. Merge
the base into the PR first, or pass --allow-base-drift to spend the read without the merge.
Auto and Full share one closing read per PR, including existing PRs. Answer each blocker from the last read with
hedge proof respond (fixed or rejected, at least one fixed). After a clean read, an unresolved review bot finding
on that exact GitHub head can also qualify. Commit the fix and regression test locally. Before pushing, run
hedge proof review --scope final --base <last-reviewed-sha>. Both independent reviewers must verify the blocker,
test and entire patch. Only Hedge captures the verdicts. A dropped read or another repository spelling still
spends the attempt. Retry a missing answer only on the same commit with the original evidence. A malformed
approval or a HOLD spends the attempt, whatever its reason says. Only the first reviewer's structured CORRECTABLE
decision, which Hedge records as it votes, allows one correction. Commit it on top of the rejected patch in the
same mode. Rerun the same command with the original base. Both reviewers must verify the full patch against the
original evidence and the objection. Any other verdict on the correction ends the read.
A new thread still needs its own answer at the gate. If a blocker remains, both modes leave the PR open and report
it. In Full, ask the user how to proceed.
Only the user's --override runs another ordinary read past the cap, or a later round with --scope full: in mode supervised, when hedge
proof asks for it, ask the question it prints with your question tool, with the options "Run one more round" and
"Stop here"; in mode auto and mode full, never solicit that card, and confirm it with your question tool only when the
user asks for another round, without switching modes. Use the question hedge proof prints when it prints one; otherwise
start the question with "Run one more review round? <owner/repo>#<n>:", with the PR as owner/repo#n, a Markdown link or
its URL, and the same two options. Only their choice of "Run one more round" there counts, quoted with the date they
gave it (quote the full label when it ends with " (Recommended)"), for example
--override '2026-10-24 "Run one more round"'. --thread names the T3 thread where they answered and defaults to this
one (T3CODE_THREAD_ID). The user's own message counts too, in every mode, when it is only a request such as "run one
more round for owner/repo#12", "please run another review round on #12" or the PR's URL, with an optional full stop:
typed by them in this thread on this machine, with nothing attached, after the PR's last finished round, once. #12
alone counts only for the repository of this checkout, as Git reads it, never as --repo names it. When this thread or
the one --thread names runs mode auto or mode full, it does not count when any of your messages since the user's
previous message typed here asks the round question, however long they are. When the user typed such a request, run
this command with it at once and ask no card. Any other typed message, a refusal, or a general rule, such as "ship
everything autonomously", does not answer a round. The question names the PR, and an answer to the question of
another PR does not count. The
answer lands in the decision ledger as a 👤 review decision; one answer records one decision and starts one round.
The round keeps the decision. List decisions with hedge decision list.
A round starts only once its decision is in the ledger. A round that holds a decision stays reserved until the
ledger holds another decision for the same answer. A round of another commit whose decision is still not in the
ledger is dropped when the next round starts: its decision never counted. It stays reserved while the decision ledger
cannot be read or another command works on it, and the next round starts anyway. When the ledger cannot be read or the command stops
before the decision is recorded, run the same command again: it records the same decision, appends it only when the
ledger does not hold it yet, asks for no new answer, and goes on with that round. A panel whose lenses never started
starts them on the same command or on --wait, with or without --round, and each lens starts once. A single-reviewer
round whose findings are saved prints them and runs no reviewer again. review-finish records the round's decision
first when its review-start ended before it did. Commands on one round take turns, and a new round is reserved with
its lock already held. A command that finds another hedge proof command at work on the round stops and names its
process and lock file; wait for it to end, then run the command again, or, on a panel, run hedge proof review --wait,
which waits for it. A round is taken over when its command is gone, when its process id now names a process that
started later, or when its lock file stays empty for a minute. A new review reads the reviews and reserves its round
under the lock of the PR's reviews directory, which is taken over by the same rule, and runs its git and GitHub reads
outside it; when another review starts or ends meanwhile, it stops and asks you to run it again.
High: the loop also ends at the first round that finds no blocker or major the PR introduced. At any read, a
non-blocking major may be listed under "## Known issues" and answered "<n>. known: <why>" (an open blocker still holds the merge).
Never close and recreate a PR or split a small fix into a stack to reset a spent read budget.`;

const earlierHelp = `Every full read by one reviewer gets the earlier findings with their answers, each named
<round>.<n>, such as final-2.1, and the oldest left out past ${historyCap.toLocaleString("en")} characters. The reviewer marks a finding that repeats one answered
rejected or known minor, with [answered <round>.<n>], while the answer still holds; such a finding needs no answer, and
the read can count as clean. A tagged TESTS item needs an answer only in round 1. A repeat of a fixed finding keeps its severity.
Each finding and answer is cut at 2,000 characters. When any of them carries a secret, the read gets none of them.`;

const subcommands: Record<string, Subcommand> = {
  path: {
    usage: "path", summary: "Print the proof directory of the commit.", examples: ["hedge proof path"],
    run: async (_, identity, { print, home }) => { print(proofDirectory(home, identity())); return 0; },
  },
  save: {
    usage: "save [--kind <kind> [--ran <what ran> --result <what it showed>]] <file>... | save --kind <kind> --ran <what ran> --result <what it showed> | save --kind ui-walk --caption <caption> <screenshot> | save --kind <kind> --reuse-from <sha> --reason <why>",
    summary: `Save evidence files for the commit. With --kind, the files prove that owed kind. Evidence counts for HEAD,
for clean merges of the base on top of it, and for commits on top of it that change only test files no production
file names. When the evidence of an earlier commit still proves HEAD, record
that with --reuse-from and the reason; the gate prints it.
--ran and --result give one line each of what ran and what it showed, for the proof receipt. Without files they
record only the lines, such as for evidence that hedge proof run saved. A later save of the kind at the commit with
them replaces both, and a save without them keeps them. --caption names what one ui-walk screenshot shows; the
receipt lists screenshots in the order of their first caption, and a new caption keeps that place. The lines and
captions live in the PR's display/ directory, outside the evidence: the gate and the judge never read them.`,
    examples: [
      "hedge proof save --kind live-run --ran 'Sent a test email to the sandbox inbox' --result 'Delivered in one attempt' run.log",
      "hedge proof save --kind ui-walk --caption 'Settings page after the save' after.png",
      "hedge proof save --kind live-run --reuse-from 1a2b3c4 --reason 'The fix only renames a variable'",
    ],
    options: ["--kind", "--reuse-from", "--reason", "--ran", "--result", "--caption"],
    run: async ({ options, files }, identity, { print, home, cwd, run, now }) => {
      const kind = options.get("--kind");
      const lines = options.has("--ran") || options.has("--result");
      const caption = options.get("--caption");
      if (lines && !(options.has("--ran") && options.has("--result"))) throw usageError("save", "Pass --ran and --result together");
      if ((lines || caption !== undefined) && options.has("--reuse-from")) throw usageError("save", "A reused kind shows the lines of the commit it reuses. Drop --ran, --result, and --caption");
      if (lines && kind === undefined) throw usageError("save", "--ran and --result need --kind");
      if (caption !== undefined && kind !== "ui-walk") throw usageError("save", "--caption needs --kind ui-walk");
      if (caption !== undefined && files.length !== 1) throw usageError("save", "--caption names one screenshot. Save each screenshot with its own caption");
      if (options.has("--reuse-from")) {
        if (files.length) throw usageError("save", "Pass files or --reuse-from, not both");
        const from = resolveCommit(options.get("--reuse-from")!, run);
        print(JSON.stringify(await reuseProof(home, identity(), required(options, "--kind", "save"), from, required(options, "--reason", "save"))));
        return 0;
      }
      for (const option of ["--ran", "--result", "--caption"]) if (options.has(option)) displayLine(options.get(option)!, option);
      if (!lines) requireFiles(files, "save");
      const saved: string[] = [];
      for (const file of files) { saved.push(await saveProof(home, identity(), resolve(cwd, file), kind)); print(saved.at(-1)!); }
      if (lines) await recordLines(home, identity(), kind!, options.get("--ran")!, options.get("--result")!);
      if (caption !== undefined) await recordCaption(home, identity(), saved[0]!, caption, now?.() ?? new Date());
      return 0;
    },
  },
  run: {
    usage: "run --kind <kind> -- <command> [argument...]",
    summary: `Run a proof command on a clean commit and save its output as evidence of the kind. Everything after the first
-- is the command, unchanged, run without a shell and with stdin closed; run a pipeline as sh -c '<pipeline>'. The
output passes through to the terminal, and stdout and stderr go together into one private spool. hedge reads HEAD
and the status before and after the run: a tree with modified or untracked files refuses with exit 2, so commit
first. Only a run that exits 0 with text output, with HEAD unchanged and the tree clean at both checks, saves: the
output, with known secrets redacted, as <kind> evidence of the HEAD read before the run, and a run record in
runs/<commit>/<kind>/: the redacted command, the commit, exit 0, when the run started and finished, and the directory
it ran in. Every other run saves nothing, says why, and exits with the command's status: 128 + n when signal n
stopped it, 127 when it cannot start, and 1 when it printed nothing, printed a null byte, or HEAD or the tree
changed. The judge marks runner files as captured by the Hedge runner. When every file of a kind has a run record of
the commit the gate counts, the gate prints that capture and tells the judge its provenance is verified by code, so
the judge asks only whether the evidence shows the changed behavior. --commit is not taken; ui-walk takes
screenshots, so save them with hedge proof save. A mutation-sweep run prints one line per killed mutant, "killed
<path>:<line> by <test>", and "equivalent <path>:<line> because <why>" for a hunk that no mutant can change; the first
final read of a critical or one-way-door PR reads these lines.`,
    examples: ["hedge proof run --kind live-run -- bun test src/send.test.ts", "hedge proof run --kind mutation-sweep -- sh scripts/mutation-sweep.sh", "hedge proof run --kind live-run -- sh -c 'curl -s localhost:8000/health | jq .status'"],
    options: ["--kind"], takesCommand: true,
    run: async ({ options, command }, _, context) => {
      if (options.has("--commit")) throw usageError("run", "--commit is not taken: the runner reads HEAD from Git. After --, --commit belongs to the command");
      if (!command?.length) throw usageError("run", "Pass the command after --");
      const kind = required(options, "--kind", "run");
      const pr = resolvePullRequest(options.get("--repo"), options.get("--pr"), context.run);
      return runProof({ home: context.home, pr, kind, command, cwd: context.cwd, env: context.env, print: context.print, io: context.runIO, now: context.now });
    },
  },
  publish: {
    usage: "publish [--asset-repo <owner/name> [--recheck]] <file>...",
    summary: `Give screenshots a link that the full receipt shows, and print each link. Without --asset-repo, hedge
attaches them to the PR with gh, which needs gh 2.100.0 or newer and write access to the PR's repository: it posts one
PR comment that holds them, at most 50 at once, reads the comment back, and records the link of each. The PR body stays as
it is. A screenshot that has a link from either route is not attached again, so after a partial failure run the same command again.
GitHub keeps an attached file for good, so publish only screenshots with invented test data. When gh cannot attach,
as for a PR from a fork into a repository you cannot write, --asset-repo names a public repository of your own
GitHub account; hedge has no default. It refuses a private repository and one your account does not own, and it
publishes each screenshot under proof/ on the hedge-proof branch, named by the hash of its bytes, with no name of
the PR or its repository. --recheck asks GitHub again after you change the repository's access.`,
    examples: ["hedge proof publish after.png", "hedge proof publish --asset-repo octocat/assets after.png"], options: ["--asset-repo"], flags: ["--recheck"],
    run: async ({ options, flags, files }, identity, { print, home, cwd, github, run }) => {
      requireFiles(files, "publish");
      const sources = files.map((file) => resolve(cwd, file));
      const assets = options.get("--asset-repo");
      if (assets === undefined) {
        if (flags.has("--recheck")) throw usageError("publish", "--recheck needs --asset-repo");
        for (const url of await attachProofs(home, identity(), sources, run)) print(url);
        return 0;
      }
      for (const source of sources) print(await publishProof(home, identity(), source, assets, github ?? githubRequest, flags.has("--recheck")));
      return 0;
    },
  },
  receipt: {
    usage: "receipt [--github | --walkthrough | --body-only] [--not-checked <item>]... | receipt --comment <url>",
    summary: `Write the PR's public-safe proof receipt into its body. --github also publishes a Markdown Proof ledger
in the PR's Artifacts tab. --walkthrough includes the ledger and adds an interactive HTML Walkthrough. Both use
the tested commit and skip the pack publisher. The choice stays with this PR in this proof store. After merge,
run gate --landed and receipt again on the same head to compare review with deployment evidence. Until that gate
passes, the receipt of a merged PR refuses with exit 2 and leaves the body as it is. Without a
GitHub selection, a pack can publish the full receipt. --body-only writes the receipt into the PR body too; it only
skips the upload to any publisher. It stays in effect for this PR in this store until --github or --walkthrough is selected.
Upgrade all receipt writers first. Older clients ignore this choice and may still publish the full receipt.
Run one writer at a time. A format change cannot cancel a publication already in progress.
The block sits at the end of the section under the heading the setting pull-requests.receiptHeading names,
or with that heading at the end of the body. Only a # heading that GitHub shows at the top level of the body starts
or ends that section, never an underlined one. When the setting changes, the next run moves the block,
unless taking it out would join the lists or code blocks around it: then it stays and takes the new heading. Once the gate passed at HEAD, it starts with a **Merge card** line: the
merge-risk grade and door, review level, gap kinds and whether the PR lists known issues. The command prints
the detailed merge card in the terminal. The public receipt leaves out reviewer names, counts, decision IDs
and timings. It holds a row per owed proof (what ran, the result, the commit or the commit it was reused from),
a review row, a judge row, what was not checked, and each gap with who accepted it. It reads the
proof summary the gate saved at HEAD and the decision ledger, never a proof's pass or fail itself. The block sits
between ${receiptOpen} head=<sha> hash=<hex> --> and ${receiptClose}; the rest of the body stays as it is, and the
judge never reads the block. A run does nothing when the body already holds the receipt of HEAD with the same
content. --not-checked replaces the list of what was not checked; without it the last list stays. Run it after each
hedge proof gate on a new head. The body is public: hedge reads each field as GitHub renders it and refuses one with
a number of four or more digits, a percentage, a thousands separator, an email address or an HTML entity, and names
it; move such detail into an evidence note. The prod-shape result always reads "${prodShapeResult}". A pack's
${publisherSeam} handler publishes the full receipt: it reads {repository, pr, title, page, previous: {id, url}} as
JSON on stdin and prints {id, url}, or {failed}, as its last line; the block then links the URL, and the next run
on this machine passes it back as previous. A machine that did not publish it sends no previous, so the handler
publishes a new page. Without a handler, hedge writes the page to display/receipt.md in the PR's proof store,
prints its path, links nothing in the block, and records the PR itself as the receipt unless one is recorded. The
page shows the proof of each commit in the order it was proved or reviewed, each review round with its lenses and
findings, the judge verdicts, the gaps with their decisions, the screenshots, the lines and notes of each owed proof,
the decisions, and what was not checked. A note shows its prose up to its first command, a \$ that starts
its line, table cell or text run, followed by a space, whatever markup or inline HTML tags wrap it, and leaves out
everything after it. Fenced and indented code
and HTML blocks are left out wherever they sit, and headings show as bold lines. When the handler's request is over ${receiptBudget}
bytes, the page leaves out the raw lens answers, then the judge reasons, then note lines past the 40th, and says so.
hedge refuses an empty body read, a body that changed between its read and the write,
broken markers, a write that would change the merge-risk callout, and a body that reads back different. It warns about each proof without a line and each screenshot
without a caption or a published URL, which hedge proof publish gives it. Exit 0 when the receipt is current or written; 1 when publishing or GitHub
fails, or the page is still over the budget; 2 when the guard refuses a field; 3 when the decision ledger cannot be read. --comment records a comment you
posted on the PR as its receipt instead: GitHub must show the comment on this PR. hedge proof gate --json and hedge
decision report link the receipt.`,
    examples: ["hedge proof receipt --github --not-checked 'Safari' --not-checked 'the mobile layout'", "hedge proof receipt --walkthrough", "hedge proof receipt", "hedge proof receipt --comment https://github.com/owner/name/pull/7#issuecomment-1"],
    options: ["--comment"], flags: ["--github", "--walkthrough", "--body-only"], repeatable: ["--not-checked"],
    run: async ({ options, lists, flags }, identity, context) => {
      if (flags.size > 1) throw usageError("receipt", "Choose one receipt format");
      if (!options.has("--comment")) return runReceipt(identity(), lists.get("--not-checked"), context, flags);
      if (flags.size) throw usageError("receipt", "Pass --comment or a GitHub artifact option, not both");
      if (lists.has("--not-checked")) throw usageError("receipt", "Pass --comment or --not-checked, not both");
      const url = required(options, "--comment", "receipt");
      const comment = readComment(url, context.run);
      const { repository, pr } = identity();
      if (`${comment.repository}#${comment.pr}`.toLowerCase() !== refText({ repository, pr }).toLowerCase()) throw new Error(`The comment ${url} is on ${comment.repository}#${comment.pr}, not on ${refText({ repository, pr })}`);
      await recordReceipt(context.home, { repository, pr }, url);
      context.print(`receipt: ${url}`);
      return 0;
    },
  },
  require: {
    usage: "require (--kinds <kind,kind> | --none --reason <why>) [--author claude|gpt]",
    summary: `Record the proof kinds the PR owes. Repeated calls add kinds. A PR that owes none records --none with the
reason. The gate fails until one of them is recorded. The first call also records the model family that wrote the
PR, from the Claude Code or Codex session that runs it; pass --author only outside such a session. hedge proof review
and the judge pick their model from it: the review row of the model table for a PR that Claude wrote, and the
review-codex row for one that Codex wrote when the table has one. The recorded family does not change.`,
    examples: ["hedge proof require --kinds live-run,ui-walk", "hedge proof require --none --reason 'Docs only'"],
    options: ["--kinds", "--reason", "--author"], flags: ["--none"],
    run: async ({ options, flags }, identity, { print, home, env }) => {
      if (flags.has("--none") === options.has("--kinds")) throw usageError("require", "Pass --kinds or --none");
      const author = resolveAuthor(options.get("--author"), env);
      if (flags.has("--none")) { print(`none: ${(await requireNone(home, identity(), required(options, "--reason", "require"), author)).none!.reason}`); return 0; }
      const kinds = (options.get("--kinds") ?? "").split(",").map((value) => value.trim()).filter(Boolean);
      print((await requireProofs(home, identity(), kinds, author)).join(","));
      return 0;
    },
  },
  review: {
    usage: "review [--lens <name>[:same|:other]]... [--knowledge <lens>=<file>]... [--scope full|fixes|final] [--base <reviewed-sha>] [--phase review|babysit] [--single] [--override <dated quote> [--thread <id>]] | review --wait [--round <number|final>]",
    summary: `First prints the PR's review level, as hedge proof level does, and refuses an ungraded PR. Without --lens,
--scope full runs the panel of the level. Low: one combined Correctness and Risk lens on the other family. Medium: the
lenses correctness:other, risk:other, and fresh-eyes:same. High: the lenses fresh-eyes, correctness, risk, and security.
When pull-requests.antiOverengineering is not off, a full panel adds the anti-overengineering lens once per PR when the
diff adds 400 or more non-lockfile lines, using the anti-overengineering model row when present, else the review row;
passing --lens anti-overengineering runs it on a smaller diff, still at most once per PR. --lens adds lenses to the
level's set, such as design, ui, systems, or a Team perspective;
it never removes one. The output and hedge proof show name the level. An unfinished panel
runs again with the lenses it started with when you pass no --lens.
--single, --scope fixes, and --scope final reserve a review round and run one reviewer yourself from the model table of your AI plan: the verify
row when verifying submitted fixes if the table has one matching the cross-family rule, else the review
row for a PR that Claude wrote, and the review-codex row for a PR that Codex wrote when the table has one, else the
review row. On the both plan that reviewer is the family that did not write the PR; on a single plan it is a fresh
session of that provider. A Claude reviewer gets only the Read, Grep, and Glob tools. A closing read keeps Codex
read-only and supplies both sides of the patch. Larger patches need a working sandbox. Other Codex reviews run without
the Codex sandbox, which cannot start where Linux refuses user namespaces. Their prompts require read-only work. hedge builds the prompt of a full read from the diff, the PR title and description, and the coding
standards in ~/.agents/guides/coding-standards.md, and saves the reviewer's answer as the findings. hedge checks each
finding's anchor against the diff and prints the result after the findings; it keeps it apart, in anchors.md. Answer them with hedge proof respond. Scope and --base work as for
review-start. When the reviewer gives no answer, the round stays reserved and the next hedge proof review on the same
commit retries it. When HEAD moved since, a new final read, from review or review-start, drops a final read that hedge
reserved at an older commit and that holds no answer: no findings, and, for a panel, every lens failed without an
answer. It drops the read only once every other check of the new read passed. It moves the read to reviews/dropped/
with its cause, and the read no longer counts against the review budget. The gate names it, and hedge proof show
prints its cause too. A read with an answer, a panel with a lens that has not failed, a review round, a read reserved
with review-start, or a read that another command works on still blocks a final read until it is finished. The setting
pull-requests.reviewTimeoutMinutes limits the reviewer. HEDGE_PROOF_REVIEWER replaces
its command, and HEDGE_PROOF_REVIEWER_MODEL its model.
Spent quota stops a reviewer or judge early. When its CLI prints two quota lines in a row, such as
"exceeded retry limit, last status: 429", "All credentials for model <model> are cooling down", or "Reconnecting...
2/5" after one of those, and then prints nothing else for 5 minutes, hedge stops it. A lone "Reconnecting... 1/5" is
no quota line: Codex reconnects on any dropped stream, such as a proxy restart. A run that fails right after a quota
line counts too. The cause starts with "quota exhausted", and hedge proof review exits 4.
HEDGE_PROOF_QUOTA_GRACE_MS changes the 5 minutes; 0 stops the run at once. Any other failed exit keeps the last lines
of its stderr and runs once more after 30 seconds, so a restarted proxy can load its credentials;
HEDGE_PROOF_RETRY_DELAY_MS changes the wait.
With the setting pull-requests.quotaFallback on, a Codex reviewer or judge runs once more at once on Claude, without
the retry, when it stops on spent quota or its last error is a spent-quota message, such as "You've hit your usage
limit", "Quota exceeded" or "exceeded retry limit, last status: 429". It runs on the Claude row that same-family reads
use: a Claude fresh-eyes row if the table has one, else the Claude review row. The call stops at most 15 seconds
after "exceeded retry limit" or a second quota line with no model output since the first; log lines on stderr are no
output. HEDGE_PROOF_QUOTA_GRACE_MS=0 stops it at its first quota line. One quota line, such as "Reconnecting... 1/5 (unexpected status
429 Too Many Requests)", stops it after the 5 minutes, because Codex may have recovered and think in silence. A lone
"Reconnecting... 1/5" is no quota line and runs until the time limit. The evidence names the model with "after Codex
quota on <Codex model>". HEDGE_PROOF_REVIEWER or HEDGE_PROOF_JUDGE, or an unpinned _MODEL override, keeps the call
where it is. A Claude failure fails the call, and a panel lens ends there. A stored judge verdict from Claude stays
for the same input after Codex is back.

A new --scope fixes or --scope final read ignores --lens and --knowledge and verifies the fixes. Only a user's
--override with --lens requests another panel on that delta. Retrying a reserved panel keeps its lenses.
A qa-swarm panel runs one reviewer per lens, each with the brief in packs/pull-requests/lib/panel
of the Hedge engine, filled by hedge, and the lens's hunting grounds from the file of the same name. A lens runs on the
family of its lane: the fresh-eyes lane and any :same lens use a fresh-eyes row of the author's family when the model
table has one, else the author's reviewer row; the others run on the reviewer above. A Security lane lens runs on the
security row of the model table, at its effort, whoever wrote the PR; HEDGE_PROOF_SECURITY_MODEL replaces its model,
and without either it runs on the reviewer above. :same or :other picks the family, and moves a Security lane lens
off the security row to that family's lane.
--knowledge adds the repo's review material for a lens, and gives the text of a Team perspective that hedge does
not list. hedge starts the lenses in the background and returns at once; at most pull-requests.panelSlots reviewers
run at once on this machine, and the rest wait. Each raw answer is kept in lenses/<name>.md. A lens that ends without
a FINDINGS block or a COVERED list of every changed file runs once more, and a lens stopped by spent quota does not;
when it fails again, the round stays unfinished with the cause, and the same review --lens command reruns the failed
lenses; :same or :other moves a failed lens to the family that is up when the other has an outage. When every lens
is done, hedge joins the answers under one heading per lens as the round's findings. At review level low the
lenses run as one combined lens. Each reviewer runs without the user's settings, hooks, memory, and MCP servers, and
hedge keeps its token use as usage in lenses/<name>.json, or in round.json for one reviewer.
A final read, --scope final, is a verify read: it reads the delta from --base to HEAD and the findings answered
fixed since, gives a verdict on each fix, and lists blockers on changed lines only, without a lens, rubric, PR body or
earlier answers.
When the merge-risk callout marks the PR critical in its Tier line or a one-way door, its first final read needs
mutation-sweep evidence at HEAD. Each changed production hunk from the merge base to HEAD, without the hunks that only
delete lines, needs a line "killed <path>:<line> by <test>" whose line is in that hunk, or "equivalent <path>:<line>
because <why>" for a hunk that no mutant can change. Only output that hedge proof run --kind mutation-sweep captured
counts; a file saved with hedge proof save does not. Until then the read refuses, lists each hunk that nothing
covers, and reserves nothing. Later final reads, and a PR that is neither critical nor a one-way door, need no sweep.
The setting pull-requests.sweepExcludedPaths, as owner/name=glob pairs, leaves the hunks of a matching path to the
live-run while the PR owes one: the refusal lists them as "Hunks covered by live-run (excluded path)", and the gate's
live-run line and both receipts name them. While the PR owes no live-run, such a hunk needs the sweep like any other.
mutation-sweep is no kind that hedge proof require owes.
--wait waits up to 9 minutes for the panel of the unfinished round, the latest round, or --round, and prints each
lens. Exit 0 when the round is finished, with its findings; 1 when a lens failed; 2 when lenses still run, so run
--wait again; 4 when a lens stopped on spent quota. It restarts a lens whose worker died, and waits while another
hedge proof command works on the round.
${overrideHelp}
${earlierHelp}`,
    examples: ["hedge proof review", "hedge proof review --lens security", "hedge proof review --scope final --base 1a2b3c4", "hedge proof review --lens team-billing --knowledge team-billing=perspective.md", "hedge proof review --wait"],
    options: ["--scope", "--base", "--phase", "--override", "--thread", "--round"], repeatable: ["--lens", "--knowledge"], flags: ["--wait", "--single", "--allow-base-drift"],
    run: async (given, identity, context) => {
      const parsed = { ...given, options: driftOption(given) };
      if (parsed.flags.has("--wait")) return waitForReview(parsed.options, identity(), context);
      const level = await gradedLevel(identity(), context);
      context.print(levelLine(level));
      if (await panelRequested(parsed, identity(), context)) return runPanel(parsed, identity(), context, level);
      return runReview(parsed, identity(), context, level);
    },
  },
  level: {
    usage: "level [--prerequisites] | level set <low|medium|high> (--reason <why> | --message <id> [--thread <id>])",
    summary: `Print the PR's review level: "Review level: <level> (<source>)". hedge derives it from the merge-risk callout of
the PR body: high when the grade is high or the Tier is critical, low when the grade is low or none and the Tier is
non-critical, and medium otherwise. A callout without a grade or a Tier line leaves the PR ungraded, and no review runs
until it is graded; exit 1. Before the first read, --prerequisites also lists the recorded proof kinds, the risk
callout status, and whether the first final read needs a mutation sweep. It does not start a review or judge.
level set records the level as a review decision in the decision ledger, in mode auto or
full with your reason as a 🤖 decision, and the set level wins until another is set. In mode supervised only the user
changes the derived level: ask "Which review level does <owner/repo>#<n> get?" with your question tool once the draft PR exists, then pass the id
of their answer with --message, and --thread when they answered in another thread. Use owner/repo#n in plain text or as
the label of its GitHub link. For names with two or more underscores, put the label in backticks. You can also ask "What review level should <owner/repo>#<n> get?". The level applies
to the whole PR. To show the head, end the question with "get for the whole PR (current head <full SHA>)?".
Hedge checks the head on GitHub and records the level as a 👤 decision. A level the user set uses the same
budget rules and exceptions as hedge proof review --help describes. It never grades an ungraded PR.
${dangerHelp}
Before the first read, while the decision ledger cannot be read, hedge cannot read a set level, so no review runs. The first read
pins the level: after it, a level set, a regrade or a voided level decision changes nothing on the PR, and level set
refuses. A PR whose callout loses its grade or Tier line is still refused until it is graded again. Setting a level voids the gate pass of the head and of the pushed head
before and after it records the level; run hedge proof gate and hedge proof receipt again.`,
    examples: ["hedge proof level --prerequisites", "hedge proof level set low --reason 'one typo in the docs'"],
    options: ["--reason", "--message", "--thread"], flags: ["--prerequisites"],
    run: async ({ options, files, flags }, identity, context) => {
      const head = identity();
      const prerequisites = flags.has("--prerequisites");
      if (files.length) {
        if (prerequisites) throw usageError("level", "Use --prerequisites without set");
        return setLevel(head, files, options, context);
      }
      const read = pullSnapshot(head, context.run);
      const level = await levelAt(head, context, read);
      context.print(levelLine(level));
      if (prerequisites) await printPrerequisites(head, context, level, "ungraded" in level ? undefined : read().body);
      return "ungraded" in level ? 1 : 0;
    },
  },
  show: {
    usage: "show [--round <number|final|final-n>]",
    summary: `Print the latest review round, or --round: who reviewed it and where its findings are. --round final is the
latest final read. For a panel, print each lens: its state, family and model, how long it ran, and its raw answer, or
its log while it runs. Then print the round's findings by the numbers hedge proof respond pairs answers with, and each
final read that hedge dropped unanswered, with its cause.`,
    examples: ["hedge proof show", "hedge proof show --round 2", "hedge proof show --round final-1"],
    options: ["--round"],
    run: async ({ options }, identity, context) => {
      const directory = await reviewDirectory(context.home, identity(), roundOption(options));
      const dropped = (await droppedFinalReads(context.home, identity())).map(({ line, cause }) => cause ? `${line}; cause: ${cause}` : line);
      const { lines, findings } = await roundLines(directory, context);
      for (const line of lines) context.print(line);
      if (typeof findings === "string") printAnswerNumbers(findings, context.print);
      for (const line of dropped) context.print(line);
      if (!(findings instanceof Error)) return 0;
      context.print(`hedge cannot read the findings of this round: ${findings.message}`);
      return 1;
    },
  },
  "panel-lens": {
    usage: "panel-lens --directory <round directory> --lens <name>", summary: "Run one lens of a panel. hedge proof review starts it.", examples: [], hidden: true,
    options: ["--directory", "--lens"],
    run: async ({ options }, _, context) => {
      await runLens(required(options, "--directory", "panel-lens"), required(options, "--lens", "panel-lens"), panelIO(context));
      return 0;
    },
  },
  respond: {
    usage: "respond --round <number|final-n> <responses.md>",
    summary: `Save your answer to each finding of a finished review: fixed in which commit, or rejected and why. Number the
answers by the list that hedge proof review and hedge proof show print under "Answer each finding by these numbers",
never by counting findings.md yourself. One line each, such as "1. fixed in 1a2b3c4: <how>" or "2. rejected: <why>". At
any read, "3. known: <why>" answers a finding that the PR body lists by its file:line under Known issues; a blocker is
never known, and a known blocker holds the merge. In a review with a FINDINGS block, the block runs to the next TESTS line or
unindented COVERED line, and prose outside FINDINGS and TESTS is no finding. An answer numbered past the last finding is refused, and so is a code fence, also one that
opens a list item: quote an earlier answer with > and write code in single
backticks. The gate fails while a finding that needs an answer has none. A new call replaces the earlier answer. A final read takes the id that review-start printed. The judge in hedge proof gate checks
each answer against HEAD.
${triageRule}`,
    examples: ["hedge proof respond --round 1 responses.md", "hedge proof respond --round final-1 responses.md"],
    options: ["--round"],
    run: async ({ options, files }, identity, context) => {
      const { print, home, cwd } = context;
      if (files.length !== 1) throw usageError("respond", "Pass one responses file");
      const head = identity();
      print(await respondToReview(home, head, roundId(required(options, "--round", "respond")), resolve(cwd, files[0]!), (reviews, step) => withLevelLock(reviews, head, context, step)));
      return 0;
    },
  },
  standing: {
    usage: "standing [--kind <kind,kind> --until <date> [--repositories <owner/name,owner/name>] --rule <rule>]",
    summary: `Record a standing rule: the user's rule in ~/.agents/guides/standing-rules.md that decides for them until a
date. For a gap kind, it accepts every gap of that kind. With --repositories, it accepts only the gaps of PRs in those
repositories, and the judge reads the rule as the condition of each gap it accepts. Kinds review, judge and post-deploy-watch are retired: a review
round past the cap needs the user's --override, and those gaps take hedge decision record. The user's instructions,
~/.agents/AGENTS.md or a file in ~/.agents/guides, must hold the whole command word for word, in this option order, so
only the user sets the rule, its kinds, its repositories, and its date. The rule lapses on the date or when it leaves their instructions. Without options,
list the standing rules.`,
    examples: ["hedge proof standing --kind prod-shape --until 2026-11-02 --rule '<the rule, word for word>'", "hedge proof standing --kind live-run --until 2026-11-26 --repositories owner/name --rule '<the rule, word for word>'", "hedge proof standing"],
    options: ["--kind", "--until", "--repositories", "--rule"],
    run: async ({ options }, _, { print, home }) => {
      if (!options.size) { for (const standing of await listStanding(home)) print(JSON.stringify(standing)); return 0; }
      for (const standing of await recordStanding(home, required(options, "--kind", "standing"), required(options, "--until", "standing"), required(options, "--rule", "standing"), options.get("--repositories"))) print(JSON.stringify(standing));
      return 0;
    },
  },
  gap: {
    usage: "gap --kind <kind> --reason <why it could not run>",
    summary: `Record why an owed proof could not run. It prints a question that names the gap kind and the PR, with the
options "Accept the gap" and "Keep the gap open". Ask it with your question tool. When the user chooses "Accept the
gap", record their answer with hedge decision record --mark 👤 --class proof-gap --kind <kind> --pr <owner/repo#n>:
it lands in the decision ledger and the gate counts it. A gap recorded again, such as with another reason, keeps
its acceptance. An agent's own 🤖 decision covers every kind on a graded PR in mode auto or
full, and none in mode supervised. A standing
rule (hedge proof standing) covers the kinds it still takes. The user's acceptance settles the kind: the gate then
ignores that kind's evidence, and the judge does not see it. Kind ci records that CI cannot run on HEAD, such as on
a fork PR. Kind panel records that the PR runs no qa-swarm panel under an exception in the user's rules; once
accepted, any finished review at HEAD covers it. A judge gap counts only decisions made after it was recorded on
HEAD. In mode auto or full, it prints the hedge decision record --mark 🤖
command instead, unless the PR is ungraded or the user keeps the gap owed.`,
    examples: ["hedge proof gap --kind prod-shape --reason 'No production read access'"],
    options: ["--kind", "--reason", "--accept", "--thread"],
    run: async ({ options }, identity, context) => {
      const kind = required(options, "--kind", "gap");
      if (options.has("--accept")) throw usageError("gap", `--accept is gone. Record the user's answer with ${recordGapCommand(identity(), kind)}`);
      const reason = required(options, "--reason", "gap");
      const { mode } = await context.modes(identity().repository);
      const gap = await recordGap(context.home, identity(), kind, reason, context.now?.());
      context.print(JSON.stringify(gap));
      const autonomy = autonomyOf(mode, () => gradeAt(identity(), context));
      const decisions = autonomy === "end" ? await readDecisions(ledgerOf(context)) : [];
      const afterGap = Array.isArray(decisions) ? decisions.filter((decision) => kind !== "judge" || decision.at >= gap.recordedAt) : undefined;
      const owed = afterGap && keptOwed(afterGap, identity(), kind) && !usersAcceptance(afterGap, identity(), kind);
      context.print(askGap(identity(), kind, reason, afterGap && !owed ? autonomy : "ask"));
      return 0;
    },
  },
  gate: {
    usage: "gate [--landed] [--json] [--wait <minutes>] | gate --preview-judge",
    summary: `Check the owed proofs, the review and the answers to its findings, and the CI of the commit on GitHub, then let
the judge weigh them. With --preview-judge, it asks the judge now, whatever the other checks show, such as after review round 1,
and prints their lines, the judge's lines, and a last line "judge preview: <pass|fail|stale|unavailable>". It is
unavailable until hedge proof require records the owed proofs, while HEAD is not the PR's head on GitHub (push it
first), while GitHub cannot show the head or the decision ledger cannot be read, when the judge cannot run here, and
when the judge gives no verdict. It is stale when the PR's head moved while the judge ran, unless it is unavailable
too. Preview again after either. When the command cannot find the PR at all, it prints the usual "gate: fail" line
instead. It takes no other gate option. It saves no gate result and shares nothing to the decision ledger. Its
verdicts live apart from the gate's, so a failed preview spends no judge budget, and the gate asks the judge again.
It exits 0 when the judge passes, or when an accepted judge gap covers its failing verdict, and 1 otherwise. Without it, exit 0 only on a pass: 1 means the owed proofs are not recorded, a proof is missing, the commit
is not reviewed, a blocker or major finding has no answer, a "## Known issues" section of the PR body lists a blocker
or misses a finding answered known, the PR body has neither a Decisions table (Question | Answer | Who | Where) nor
the line "No load-bearing decisions." where the body renders as GitHub Markdown, not in code or a comment,
a review bot's thread on the PR is unresolved with no reply or 👍 of yours after its last comment,
the commit is not the PR's head on GitHub, its checks are red,
or the judge failed or was unavailable, or the decision ledger may not have taken its pass; 3 means only unaccepted gaps remain; 75 means only CI that is still running
holds the gate. In mode supervised, when only the user's gaps hold it, lines before the verdict show each gap with its reason,
"merge question with the gaps (thread <id>): Merge <PR> at <head>? It accepts the <kind> (<record>) gap." and how to record it. Show
the reasons in your message and copy the record IDs into the card. "Merge" accepts only the listed records at that head
and is the merge word for it. No gap waives the head check. The last line is the verdict: on a pass it names what it covered, and
on any other exit it names the check that held the gate, also when the gate itself fails with an error. On a pass, the line before the verdict, or after a ledger
line, starts "merge card:": the merge-risk grade and door, "Review level <level> · reads <n> · <m> min" with the reads
reserved and the minutes since the PR opened, each gap with who accepted it and why, after "held:" each 🤖 decision as the merge-gate hook names it (in the gate's line only), each item under Known issues, and the minutes from opened to
ready and from ready to now; --json carries it as mergeCard. When the merge needs the user's word, the next line,
"merge question (thread <id>): ...", is a question the merge-card hook takes for its card: for a gap an agent accepted,
in mode supervised or auto, for a dream PR, and for the user's "Keep it open", in mode full too, with a "merge hold:" line
after it. A thread granted mode full itself gets none. A lower layer of the stack that holds a gap gets a line before it, and
a question longer than T3 keeps gets a line that says why it waits; once this thread answered "Merge" on the top card, only
the lower line prints. A "Keep it open" whose time the hook cannot read gets a line that says to fix that time first. The
question reads the ledger the gate judged plus the pass it just shared, with no hub read after the pass, and it does not read
settings.json, so a lower layer needs a gate pass even in a repository guards.merge-gate-exempt lists; the merge hook still
reads the live ledger and honors that setting at merge time. A failed GitHub read, or none within 8 seconds, which stops
the read, prints "merge question: unavailable (<why>)" and leaves the pass as it is; --json leaves the question out. A pass records the gaps that 🤖 decisions accepted, here
and in the ledger, and the merge-gate hook then holds that head until the user chooses "Merge" on a merge card that
asks "Merge [<owner/repo>#<n>](https://github.com/<owner/repo>/pull/<n>) at <full head sha>? An agent accepted <each held
decision as the hook names it, such as d-1a2b3c4d for live-run/prod-shape, joined by commas>.". See hedge decision --help for other wording. Record it with
hedge decision record --mark 👤 --class merge --pr <owner/repo#n> --condition '<full head sha>: merge card'. The answer lifts the hold only in
the T3 thread that asked it, so that thread merges or enqueues the PR. Own tooling
and repositories that skip the gate are held too. --wait
<minutes>, at most 120, waits up to that long for running CI to finish, reading CI every 30 seconds, and stops early
when a read of GitHub fails, with a "ci: --wait stopped early" line that names the error. Then it runs the gate
again, and still exits 75 when CI runs past the limit; then the verdict says to open the checks it waits on, since a
required check that has not reported may never start. An error of that second run names the failed read that ended
the wait. The limit bounds the waiting; a read of GitHub that has started
still finishes. While it waits, the decision ledger holds a failure at the head, dated
when the gate read CI as running, so no merge gate counts a pass shared before that read. When that failure cannot be shared, the gate does not wait:
it exits 1 and its verdict names the ledger error to fix; the result after the wait is shared with the time the wait ended. A run longer than your shell's limit belongs in the background. hedge reads the PR and its CI over GitHub's REST API. Finding the PR of the
checkout without --repo and --pr uses gh pr view; pass both when GraphQL is out. The review threads are read over
GraphQL, and while GraphQL is out the gate fails and names the cause. A check that ran more than once
counts with its newest run from each app, as GitHub's required checks do. The
required checks of the base branch, from its rulesets and branch protection, decide CI; other checks print as not
required. A required check that has not reported counts as still running, since GitHub can start it after other
checks finished; the CI line then names the checks that failed, required or not. A stacked PR whose base requires nothing is held to the default branch's required checks. When no branch
requires any, every check counts. On a draft, a required check named "<workflow> / <job>" that never reported counts
as withheld from drafts when its workflow reported other checks on the commit and all of them passed. For a check
pinned to an app, those are the app's own checks, with at least one check run. On a draft, a required check that
pull-requests.draftSkippedChecks lists for the repository, as owner/name=check pairs, counts as withheld while no
check of its name reported; once its own app posts it, it counts. A ready PR needs it. A required check that
pull-requests.personChecks lists for the repository, such as a visual review that a person accepts, never holds the
gate and needs no ci gap: the CI line names it, without its result, and GitHub holds the merge until the person passes
it. This holds only when the PR's own base requires the check pinned to an app, requires its context once, requires no
other check of its workflow, and no other app runs a check of its name; otherwise the check counts as any required
check. CI is unknown
when GitHub does not answer for the rulesets or branch protection. A clean merge of the PR's base carries the review and the evidence of
its other parent forward. The review needs a finished --lens panel round on the PR, and HEAD read by a panel round or
by a review that finished after one, such as a final read; single-reviewer rounds alone never count. The first round
at review level low, its combined lens, counts as the panel. Only blocker and major findings, findings without a severity, and the items of
a TESTS block of round 1 need an answer: minor and nit findings, and TESTS items of later reads, are noted. An accepted
panel gap (gap --kind panel) stands in for the panel. The review also carries across quiet commits: a git revert of
an earlier commit of the PR, and single-parent commits that only change, add, or delete test files, named *.test.*, *.spec.*, *_test.go, *_test.py or test_*.py, or snapshots in __snapshots__, as regular
files with an unchanged mode. A mode change, a symlink, a comment, a file in a test folder, or a test
file whose name other code holds, such as an import of limits.test.ts, needs a review. The gate then prints "final read carried from <sha>: test-only delta" or "revert of a PR commit", and the receipt in
carried/<HEAD>.json names the quiet commits and the reason. Evidence carries across the same quiet commits and clean
base merges, and the gate line names them; the judge reads that carry as checked by code. When every file of this diff
is such a test file, the judge learns the diff is test-only, so a critical path that only test files match does not
make the Tier critical. A judge answer that fails a question without a reason shows "the judge gave no reason", and
every failing gate names a reason on its last line.
When those checks pass, the judge runs on the reviewer's row of the model table, with that reviewer's tools, as hedge proof review
picks it. hedge hands it the diff from the merge base, CI, the owed kinds, the counted evidence, every review's
findings and responses, and the coding standards in ~/.agents/guides/coding-standards.md. It answers four questions:
does the evidence prove HEAD, do the owed kinds fit the diff, does the review hold, and how good is the code. A finding
holds when it is fixed, rejected for a sound reason, or parked with a reach read for a problem the diff did not
introduce. When the merge-risk skill (~/.agents/skills/merge-risk/SKILL.md) and the merge-risk rules of pr-description
are installed, the judge also gets the PR body and both files, and answers a fifth question: do
the callout's grade, category verdicts, door and Tier follow from what the diff measurably changes. A body without a
callout passes it. A failed question or a high quality finding fails the
gate; medium and low findings are listed. The verdict is cached per set of inputs, and a later run asks an unavailable
judge again. Each run saves its proof summary for its commit, with the PR's head, base and base SHA on GitHub, the tier,
--landed, and a fingerprint of the PR's proof files, the standing rules and the ledger decisions that cover the PR.
hedge decision report prints that summary only while all of them still match. Once the judge failed as often
as pull-requests.reviewCeiling allows on a PR, the gate runs it no more and says the judge budget is spent. A failed run that leaves one judge run says so. Then no judge checks the
condition of an accepted gap, so while one rests on a condition the gate names it, passes no judge gap, and says
how to end it: void a decision and decide it again without a condition, or have the user raise the ceiling for a
standing rule. A gate holds
the lock of the PR's judge directory while it asks the judge, and a second gate of that PR that finds no saved verdict for its
inputs stops, names the process that holds it, and shares nothing to the decision ledger. A gate run with --wait keeps the failure it shared when it read CI as running; run the gate again once the first ends. A gate whose process ended leaves its lock to the next gate. A judge gap on HEAD (gap
--kind judge) lets the gate pass once a decision in the ledger accepts it: the user's answer, recorded with hedge
decision record --mark 👤, or your own 🤖 decision in mode auto or full. A refusal or a typed message never
accepts it. The judge reads the condition of each accepted gap and fails one that HEAD breaks; the setting
pull-requests.criticalPathFiles gives it the repository's critical-path list. The gate reads the decision ledger from
a fresh fetch and the Tier from the merge-risk callout at HEAD; without a fresh fetch, no ledger decision counts and the
gate fails closed. It prints each 🤖 acceptance that lapsed. The setting
pull-requests.reviewTimeoutMinutes limits the judge, and spent quota stops it early, as for hedge proof review.
HEDGE_PROOF_JUDGE replaces its command, and HEDGE_PROOF_JUDGE_MODEL its model.
With the setting pull-requests.gateOnCandidate on, the gate and its judge run only on a head marked with hedge proof
candidate; every other head is refused with exit 1, and --json prints the code and the reason. A --landed run is
outside the trial and never refused.
--json prints the proof summary instead of the lines, with the gate's exit code: each owed kind as pending, ran,
reused, carried, gap (with the decision that accepts it, or the 🤖 decision that lapsed and why), or missing; the
review and its unanswered findings; the head; CI; the tier; the judge at HEAD as pass, fail, unavailable, or skipped
when the gate's own checks fail first, with its lines and its judge gap; the lapsed and voided decision ids; and the
receipt link once one is recorded; reason, the check that held the gate, or "pass"; wait, when a failed read ended
--wait; and ledger, how the result was shared in the decision ledger. An error prints only the
code and the reason. The gate's lines and hedge decision report come from the same summary.`,
    examples: ["hedge proof gate", "hedge proof gate --landed", "hedge proof gate --json", "hedge proof gate --wait 10", "hedge proof gate --preview-judge"], flags: ["--landed", "--json", "--preview-judge"], options: ["--wait"],
    run: async ({ flags, options }, identity, context) => {
      const { print } = context;
      if (flags.has("--preview-judge")) {
        if (flags.size > 1 || options.has("--wait")) throw new Error("--preview-judge takes no other gate option, such as --landed, --json or --wait");
        const preview = await previewJudge(identity(), context);
        preview.lines.forEach((line) => print(line));
        return preview.code;
      }
      const wait = waitMinutes(options.get("--wait"));
      const head = identity();
      const landed = flags.has("--landed");
      let onEnd: { onEnd?: true } = {};
      const clock = () => context.now?.() ?? new Date();
      const startedAt = clock();
      if (!landed && gatesOnCandidate(context.env)) {
        checkMarksRef(context.home, head);
        if (!await isCandidate(context.home, head)) {
          print(flags.has("--json") ? JSON.stringify({ code: 1, reason: `refused: ${refusal(head)}` }) : `gate: refused (${refusal(head)})`);
          return 1;
        }
      }
      const thread = context.env.T3CODE_THREAD_ID;
      if (thread && !landed && !flags.has("--json")) void context.threads?.(thread).catch(() => {});
      let gate: FinalGate;
      let gatedAt = startedAt;
      let waited: Waited | undefined;
      let unshared: Shared | undefined;
      try {
        const gateHead = () => finalGate(head, context, { landed });
        gate = await gateHead();
        if (gate.code === ciRunningCode && wait) unshared = await shareGateResult(head, false, clock(), context, landed);
        if (gate.code === ciRunningCode && wait && !unshared?.failed) {
          waited = await untilCiFinishes(head, context, wait);
          gatedAt = clock();
          gate = await gateHead();
          if (gate.code === ciRunningCode && waited.ranOut) gate = { ...gate, reason: `${gate.reason}. CI still ran after --wait ${wait}`, verdict: `gate: pending (exit ${gate.code}): ${gate.reason}. CI still ran after --wait ${wait}. Open the checks it waits on: a required check that has not reported may never start, such as when a check it needs failed. Wait again only while they run` };
        }
        if (gate.code === 0) onEnd = await ranOnEnd(context, head.repository);
      } catch (error) {
        const message = `${String((error as Error).message ?? error)}${waited?.failedRead ? ` (--wait stopped early at a failed read of GitHub: ${waited.failedRead})` : ""}`;
        const failure = error instanceof RoundBusy || error instanceof NoMode ? undefined : await shareGateResult(head, false, gatedAt, context, landed);
        if (failure?.failed) throw new Error(`${message}. ${failure.line}`);
        throw waited?.failedRead ? new Error(message) : error;
      }
      if (unshared?.failed) gate = unsharedGate(gate, `${gate.reason}. --wait did not wait: the decision ledger may not have taken the failure (${unshared.error})`);
      const open = gate.code === 0 || landed ? undefined : await cardGaps(head, gate.summary, context);
      const sharing = unshared?.failed ? unshared : await shareGateResult(head, gate.code === 0, gatedAt, context, landed, { ...onEnd, ...heldGaps(gate), ...open ? { gapCard: open.map(({ ref }) => ref) } : {} }, gate.judged, gate.pull);
      if (gate.code === 0 && sharing?.failed) gate = unsharedGate(gate, `the gate passed, but its pass is not shared (${sharing.error}), and the merge gate counts only shared passes`);
      const shared = sharing?.line;
      const waitLine = waited?.failedRead ? `ci: --wait stopped early at a failed read of GitHub: ${waited.failedRead}` : undefined;
      const card = gate.code === 0 ? gate.cardOf?.() : undefined;
      const withGaps = !open || sharing?.failed || flags.has("--json") ? [] : await mergeQuestion(head, gate, sharing, context, open);
      if (flags.has("--json")) print(JSON.stringify({ ...gate.summary, reason: gate.reason, ...waitLine ? { wait: waitLine } : {}, ...shared ? { ledger: shared } : {}, ...card ? { mergeCard: card } : {} }));
      else for (const line of [...gate.lines, ...waitLine ? [waitLine] : [], ...shared ? [shared] : [], ...card ? [card, ...await mergeQuestion(head, gate, sharing, context)] : [], ...withGaps, gate.verdict]) print(line);
      return gate.code;
    },
  },
  candidate: {
    usage: "candidate",
    summary: `Mark HEAD as a candidate: the head you pushed once after you fixed every finding of a review round. With the
setting ${candidateSetting} on, hedge proof gate and its judge run only on a head marked candidate, and refuse every
other head with exit 1 and a line that names this command, the first gate of a PR too. hedge proof gate --landed is
outside the trial and never refused. HEAD must be the PR's head on GitHub. Wait for the final CI and ask the approval
bot only on a candidate. Each mark is one file, ${candidateMarks}, holding the time of the mark; it is written to a
temporary name and renamed into place. To count the heads that a gate checked after the first review, print the gate rows
of the decision ledger that every gate run shares with hedge decision gates --since <start> --json, which reads them from the decision ledger. Read them by repository, pr, commit, passed, at (when the gate checked the head; --wait checks at pending CI and again at the end) and landed, join at with the PR's review rounds, count only the rows with landed false, as a --landed gate
writes true and older builds write none, and count each commit once: a gate that waits with --wait can share two rows
for one head. Compare repository in lower case, start from every reviewed PR, so one with no counted head counts as
zero, and start both samples once every machine that gates writes landed. A refused gate writes no row.
With the setting off, the default, this command records nothing and the gate runs on every head.`,
    examples: ["hedge proof candidate"],
    run: async ({ files }, identity, context) => {
      if (files.length) throw usageError("candidate", `Unexpected argument ${files[0]}. hedge proof candidate marks HEAD; mark another pushed commit with --commit <sha>`);
      if (!gatesOnCandidate(context.env)) { context.print(`${candidateSetting} is off: the gate runs on every head, so there is nothing to mark`); return 0; }
      const head = identity();
      checkMarksRef(context.home, head);
      for (const line of await markCandidate(context.home, head, readPullRequest(head, context.run).head, context.now?.() ?? new Date())) context.print(line);
      return 0;
    },
  },
  "review-start": {
    usage: "review-start [--scope full|fixes|final] [--base <reviewed-sha>] [--phase review|babysit] [--override <dated quote> [--thread <id>]]",
    summary: `Reserve a review round before you dispatch its reviewers. Round 1 is --scope full and takes no --base. A later
round is --scope fixes, and a final read is --scope final; both take --base with the commit of the latest finished
review. The printed id names the round for review-finish and respond. A final read of a HEAD that the gate carries
across quiet commits is refused, unless the user's --override asks for it.
A later round with the user's --override may be --scope full: it reviews
the whole PR diff at HEAD again, such as after a restack.
When the latest finished review read a commit that is not on HEAD's history, such as a final read run from another
PR's checkout, a final read may also take --base with exactly the latest reviewed commit on HEAD's history, unless the first
panel read a commit off that history. The gate still
holds the findings of the read off that history until you answer them with respond. Without --commit, review and
review-start refuse a checkout whose HEAD is neither the PR's head on GitHub nor a commit on top of it.
${overrideHelp}`,
    examples: ["hedge proof review-start --scope full", "hedge proof review-start --scope fixes --base 1a2b3c4", "hedge proof review-start --scope final --base 1a2b3c4"],
    options: ["--scope", "--base", "--phase", "--override", "--thread"], flags: ["--allow-base-drift"],
    run: async (parsed, identity, context) => {
      const options = driftOption(parsed);
      const head = identity();
      requireCheckoutOfPull(options, head, context.run);
      const { round, id, directory } = await unrecordedRound(options, head, context) ?? await reserveRound(options, head, context, "author", () => gradedLevel(head, context));
      await roundStep(directory, context, async () => {
        await recordRound(directory, context);
      });
      context.print(JSON.stringify({ round, id, directory }));
      return 0;
    },
  },
  "review-finish": {
    usage: "review-finish --round <number|final-n> --reviewer <model> <findings.md>",
    summary: `Save the findings of a reserved round after its reviewers finish. --round takes the id that review-start
printed. --reviewer names the model that wrote them; the gate prints it. The findings file must not be empty; write
"No findings." when the reviewer found none. A panel round of hedge proof review --lens takes no findings here: Hedge
saves them once every lens is done. When the round's decision is not recorded yet, review-finish records it first and
needs the decision ledger; a round whose decision is recorded finishes without it.`,
    examples: ["hedge proof review-finish --round 1 --reviewer gpt-6.2-sol findings.md", "hedge proof review-finish --round final-1 --reviewer claude-opus-5-6 findings.md"],
    options: ["--round", "--findings", "--reviewer"],
    run: async ({ options, files }, identity, context) => {
      const findings = options.has("--findings") ? [options.get("--findings")!, ...files] : files;
      if (findings.length !== 1) throw usageError("review-finish", "Pass one findings file");
      const round = roundId(required(options, "--round", "review-finish"));
      const reviewer = required(options, "--reviewer", "review-finish");
      const head = identity();
      const directory = await reviewDirectory(context.home, head, round);
      await requireReservation(directory);
      await roundStep(directory, context, async () => {
        await recordRound(directory, context);
        context.print(await finishReview(context.home, head, round, resolve(context.cwd, findings[0]!), reviewer));
      });
      return 0;
    },
  },
};

type SingleRound = { round: number | "final"; id: string; directory: string; scope: string; base?: string; from?: string; phase?: string };

async function runReview({ options, lists }: Parsed, head: ProofIdentity, context: CommandContext, level: GradedLevel) {
  const { home, run } = context;
  const author = await authorOf(home, head);
  requireCheckoutOfPull(options, head, run);
  const pending = await unfinishedReview(home, head, "hedge");
  if (pending) requireSameRequest(pending, options, run);
  if (pending) await requireClosingMode(pending.reservation, async () => (await context.modes(head.repository)).mode);
  const prAdded = pending ? pending.reservation.prAdded : prAddedLines(head, run);
  const reserved: SingleRound = pending
    ? { round: pending.reservation.round, id: basename(pending.directory), directory: pending.directory, scope: pending.reservation.scope, base: pending.reservation.base, from: pending.reservation.from ?? rangeStart(pending.reservation.scope, pending.reservation.base, head, run), phase: (pending.reservation as { phase?: string }).phase }
    : await reserveHedgeReview(options, head, context, level, { prAdded });
  return roundStep(reserved.directory, context, async () => {
    if (await readPlan(reserved.directory) || await stagedPlan(reserved.directory)) throw new Error(`${reserved.directory} is an unfinished panel. Rerun it with the same hedge proof review --lens command, or wait for it with --wait`);
    if (pending?.reservation.panel) throw new Error(`${reserved.directory} is reserved for a panel but has no saved plan. Report the interrupted panel before retrying.`);
    if (reserved.scope !== "full" && (lists.has("--lens") || lists.has("--knowledge"))) context.print("Verify read: --lens and --knowledge do not apply. This command prints the verdict directly.");
    const saved = () => existsSync(join(reserved.directory, "findings.md"));
    await recordRound(reserved.directory, context);
    if (saved()) return printSavedReview(reserved, context);
    const prior = priorAddedOf(await reviewRecords(home, head));
    const code = await askReviewer(reserved, head, author, context);
    const measured = code === 0 ? prAdded ?? prAddedLines(head, run) : undefined;
    const rebloat = measured === undefined ? undefined : rebloatWarning(prior, measured);
    if (rebloat) context.print(rebloat);
    return code;
  });
}

function printAnswerNumbers(findings: string, print: CommandContext["print"]) {
  const numbers = answerNumbers(findings);
  if (numbers) print(`\n${numbers}`);
}

async function printSavedReview({ round, id, directory }: SingleRound, { print }: CommandContext) {
  const reservation = await readReservation(directory);
  const findings = await readFile(join(directory, "findings.md"), "utf8");
  const anchors = await readFile(join(directory, "anchors.md"), "utf8").catch(() => "");
  return printReview({ round, id, directory, reviewer: reservation?.reviewer }, findings, anchors, print);
}

function printReview(header: object, findings: string, anchors: string, print: CommandContext["print"]) {
  print(JSON.stringify(header));
  print(findings.trim());
  if (anchors) print(`\n${anchors.trim()}`);
  printAnswerNumbers(findings, print);
  return 0;
}

function historyOf(records: Awaited<ReturnType<typeof reviewRecords>>) {
  const reads: FinishedRead[] = records.map(({ directory, findings, responses }) => ({ name: basename(directory), findings, responses }));
  const history = earlierAnswers(reads, historyCap);
  const secret = [...reads.map(({ findings, responses }) => `${findings}\n${responses ?? ""}`), history].map((text) => secretKinds(text)[0]).find(Boolean);
  return secret ? `[left out: an earlier finding or answer carries a ${secret}]` : history;
}

async function reviewerFailure(directory: string, answer: { cause: string; model: string }, label: string, print: CommandContext["print"]) {
  const unsaved = await recordFailure(directory, answer.cause).then(() => "", (error: Error) => ` hedge could not save this cause: ${error.message}`);
  if (isQuotaExhausted(answer.cause)) {
    print(`The reviewer ${answer.model} stopped: ${answer.cause}. ${label} stays reserved; run hedge proof review again once the quota is back.${unsaved}`);
    return quotaExitCode;
  }
  throw new Error(`The reviewer ${answer.model} gave no findings (${answer.cause}). ${label} stays reserved; run hedge proof review again to retry it.${unsaved}`);
}

async function askReviewer(reserved: SingleRound, head: ProofIdentity, author: Family, context: CommandContext) {
  const { print, home, cwd, env, run } = context;
  const limit = numberSetting("pull-requests.reviewTimeoutMinutes", env) * 60_000;
  const from = reserved.from!;
  const reservation = await requireReservation(reserved.directory);
  if (reservation.closing === true && !reservation.council) {
    const failure = "This older closing read is spent and has no independent verdicts. Hold the unverified fix.";
    await writeJson(join(reserved.directory, "round.json"), { ...reservation, unreadable: true, lastFailure: failure });
    await storeCapturedFindings(reserved.directory, head, roundId(reserved.id), failure, "No verdict");
    throw new Error(failure);
  }
  if (reservation.council) {
    const { diff, files } = reviewRange(run, from, head.commit, from);
    const changes = gitCommitReader(run, () => baseRefs(head, run)).changes(from, head.commit);
    if (!changes) throw new Error("Cannot check the changed test files. Retry the closing read on this commit.");
    const failure = await checkClosingFix({ directory: reserved.directory, id: reserved.id, head, author, home, env, cwd: topLevel(run) ?? cwd, limit, diff, changes, reviewRules: reviewRules(files, baseTip(head, run), run), mode: async () => (await context.modes(head.repository)).mode, external: (base) => closingFindings(head, base, ghThrough(run)) }, reservation.council);
    if (failure) return reviewerFailure(reserved.directory, failure, "The closing read on this commit", print);
    return printSavedReview(reserved, context);
  }
  const { files, leftOut, diff } = reviewRange(run, from, head.commit, mergeBase(head, run));
  const diffFile = join(reserved.directory, "diff.patch");
  const records = await reviewRecords(home, head);
  const fixes = reserved.scope === "full" ? undefined : fixesSince(records, from);
  const row = fixes ? verifyRow(author, env) : reviewerRow(author, env);
  const read = { from, commit: head.commit, diff, diffFile, note: leftOutNote(leftOut), crossFamily: otherFamily(row, author) };
  const prompt = fixes ? verifyPrompt({ ...read, fixes }) : await fullPrompt(reserved.scope, read, files, records, head, context);
  await writeFile(diffFile, diff, { mode: 0o600 });
  const answer = await askModelOrClaude("reviewer", row, { prompt, cwd: topLevel(run) ?? cwd, readable: [join(home, ".agents/skills"), reserved.directory] }, env, limit, false, author);
  const label = reserved.round === "final" ? "The final read" : `Round ${reserved.round}`;
  if (!answer.ok) return reviewerFailure(reserved.directory, answer, label, print);
  if (fixes) return saveVerifyRead(reserved, head, { ...answer, label }, fixes, diff, print);
  const anchors = anchorCheck(answer.text, diff, records);
  await storeCapturedFindings(reserved.directory, head, roundId(reserved.id), answer.text, answer.model, answer.usage);
  if (anchors) await writeFile(join(reserved.directory, "anchors.md"), anchors + "\n", { mode: 0o600 });
  return printReview({ round: reserved.round, id: reserved.id, directory: reserved.directory, reviewer: answer.model }, answer.text, anchors, print);
}

async function fullPrompt(scope: string, read: Omit<VerifyInput, "fixes">, files: string[], records: Awaited<ReturnType<typeof reviewRecords>>, head: ProofIdentity, { home, run }: CommandContext) {
  const pr = pullRequestDetails(head, run);
  return reviewPrompt({ ...read, scope, title: pr.title, body: pr.body, rubric: await readRubric(home), references: skillReferences(home), reviewRules: reviewRules(files, baseTip(head, run), run), answered: historyOf(records) });
}

function fixesSince(records: Awaited<ReturnType<typeof reviewRecords>>, from: string) {
  const at = records.some(({ commit }) => commit === from) ? from : records.at(-1)?.commit;
  return submittedFixes(records.filter(({ commit }) => commit === at).map(({ directory, findings, responses }) => ({ name: basename(directory), findings, responses })));
}

type VerifyAnswerText = { text: string; model: string; usage?: Usage; label: string };

async function saveVerifyRead(reserved: SingleRound, head: ProofIdentity, answer: VerifyAnswerText, fixes: SubmittedFix[], diff: string, print: CommandContext["print"]) {
  const parsed = parseVerify(answer.text, fixes.map(({ id }) => id));
  const readable = !("malformed" in parsed);
  if (!readable && !await recordMalformed(reserved.directory, parsed.malformed)) throw new Error(`The reviewer ${answer.model} gave no readable verdict (${parsed.malformed}). ${answer.label} stays reserved; run hedge proof review again to retry it.`);
  const findings = readable ? verifiedFindings(parsed, fixes, diff) : unreadableFindings(parsed.malformed, fixes);
  await storeCapturedFindings(reserved.directory, head, roundId(reserved.id), findings, answer.model, answer.usage);
  return printReview({ round: reserved.round, id: reserved.id, directory: reserved.directory, reviewer: answer.model }, findings, "", print);
}

type ReserveMeta = { panel?: boolean; prAdded?: number; antiOverengineering?: true; beforeReserve?: () => Promise<void> };

async function reserveHedgeReview(options: Map<string, string>, head: ProofIdentity, context: CommandContext, level: GradedLevel, meta: ReserveMeta = {}) {
  const scope = options.get("--scope") ?? "full";
  if (["fixes", "final"].includes(scope) && !options.has("--base")) throw usageError("review", "--scope fixes and --scope final need --base with the commit of the latest finished review");
  return reserveRound(options, head, context, "hedge", async () => level, meta);
}

const onHistoryOf = (head: ProofIdentity, run: Run) => (commit: string) => commit === head.commit || run(["git", "merge-base", "--is-ancestor", commit, head.commit]).code === 0;

function requireCheckoutOfPull(options: Map<string, string>, head: ProofIdentity, run: Run) {
  if (options.has("--commit")) return;
  const pull = pullOf(head, run);
  if (!pull || !isCommitSha(pull.head) || onHistoryOf(head, run)(pull.head)) return;
  throw new Error(`HEAD ${short(head.commit)} is not on ${head.repository}#${head.pr}, whose head on GitHub is ${short(pull.head)}. Run the review in that PR's checkout, push HEAD to the PR first, or pass --commit with the commit to review`);
}

async function reserveRound(options: Map<string, string>, head: ProofIdentity, context: CommandContext, capturedBy: CapturedBy, levelNow: () => Promise<GradedLevel>, { panel = false, prAdded, antiOverengineering, beforeReserve }: ReserveMeta = {}) {
  const pull = pullWithHeadOf(head, context.run);
  await settleStrandedRounds(head, context);
  const scope = options.get("--scope") ?? "full";
  const base = options.has("--base") ? resolveCommit(options.get("--base")!, context.run) : undefined;
  const from = rangeStart(scope, base, head, context.run);
  const { decision, ...permit } = await decisionOf(options, head, context);
  const level = await levelNow();
  if (level.level === "low" && capturedBy === "hedge" && !panel && !decision && !await panelCommit(context.home, head)) throw new Error("A PR at review level low starts with its panel read: run hedge proof review, which runs its combined lens");
  const limits = limitsOf(level);
  const now = context.now ?? (() => new Date());
  const dropUnanswered = (directory: string) => roundStep(directory, context, () => dropFinalRead(directory, head, now()));
  const emptyRange = (start: string) => rangeIsEmpty(context.run, start, head.commit, mergeBase(head, context.run));
  const checkCouncil = async (evidence: string) => {
    closingReviewers(await authorOf(context.home, head), context.env);
    if (!from) throw new Error("A closing read needs a reviewed base commit.");
    const { diff } = reviewRange(context.run, from, head.commit, from);
    if (needsFiles(diff, evidence) && context.run(["codex", "sandbox", "--", "true"]).code !== 0) {
      throw new Error("The closing patch needs file access but the Codex sandbox cannot start. Reduce the patch or use a supported host. No attempt was reserved.");
    }
  };
  const reserved = await startReview(context.home, head, { pullHead: pullHeadOf(pull, head), panel, ...prAdded !== undefined ? { prAdded } : {}, ...antiOverengineering ? { antiOverengineering } : {}, ...beforeReserve ? { beforeReserve } : {}, dropUnanswered, emptyRange, onHistory: onHistoryOf(head, context.run), opening: async () => panel && !await panelCommit(context.home, head), scope, base, from, ...isCommitSha(pull?.baseSha) ? { forkBase: pull.baseSha } : {}, ...permit, checkCouncil, external: (base) => closingFindings(head, base, ghThrough(context.run)), limits, pin: { level: level.level, source: level.source, ...level.user ? { user: level.user } : {}, ...level.danger ? { danger: level.danger } : {} }, pinNow: () => gradedLevel(head, context), decision, phase: options.get("--phase"), cleanBaseMerge: cleanBaseMerge(head, context.run), baseMerge: cleanBaseMerge(head, context.run, true), firstFinalRead: () => requireMutationSweep(context.home, head, context.run, context.env, pull?.body), lastRead: async () => { if (!options.has(allowBaseDrift)) requireSettledBase(head, context.run); }, quietCommit: quietCommitIn(context.run, () => baseRefs(head, context.run)), sameTree: sameTreeIn(context.run), capturedBy, lock: async (directory) => lockNewRound(directory, await context.lock()), lockBudget: (reviews, step) => withLevelLock(reviews, head, context, step), now });
  return { ...reserved, scope, base, from: reserved.from ?? from, phase: options.get("--phase") };
}

const allowBaseDrift = "--allow-base-drift";
const driftOption = ({ options, flags }: { options: Map<string, string>; flags: Set<string> }) => flags.has(allowBaseDrift) ? new Map([...options, [allowBaseDrift, ""]]) : options;

function requireSettledBase(head: ProofIdentity, run: Run) {
  const { base, files, commits } = baseDrift(head, run);
  if (!files.length) return;
  const named = files.length > 5 ? `${files.slice(0, 5).join(", ")} and ${files.length - 5} more` : files.join(", ");
  throw new Error(`${refText(head)}: this read is the last of the review budget, and ${base} has ${commits} ${commits === 1 ? "commit" : "commits"} since this PR's merge base that ${commits === 1 ? "changes" : "change"} files this PR changes: ${named}. Merge the base into the PR first, so that a read is left to cover the merge, then run this command again. To spend the last read without the merge, pass ${allowBaseDrift}`);
}

type GradedLevel = Exclude<ReviewLevel, { ungraded: string }>;

async function isDanger(body: string, head: ProofIdentity, context: CommandContext) {
  if (tierOf(body) === "critical") return true;
  const list = await readCriticalPaths(context.home, head.repository, context.env);
  const changed = context.run(["git", "diff", "--name-only", "-z", "--no-renames", "--no-relative", mergeBase(head, context.run), head.commit]);
  if (changed.code !== 0) throw new Error(`hedge cannot list the files ${refText(head)} changes (${changed.stderr.trim()}), so it cannot tell whether it is a danger PR. Run this command again in the PR's checkout`);
  return dangerOf(changed.stdout.split("\0").filter(Boolean), list);
}

const limitsOf = ({ level, danger }: GradedLevel) => ({ level, ...danger ? { danger } : {} });

async function levelAt(head: ProofIdentity, context: CommandContext, read = () => readPullRequest(head, context.run)): Promise<ReviewLevel> {
  let body: string | Error;
  try { body = read().body; } catch (error) { body = error as Error; }
  if (body instanceof Error) return { ungraded: `the PR body cannot be read (${body.message})` };
  const pin = await pinnedLevel(context.home, head);
  const decisions = pin ? [] : await readDecisions(ledgerOf(context));
  const level = effectiveLevel(body, Array.isArray(decisions) ? decisions : undefined, head, pin);
  if (level && !pin && !("ungraded" in level) && await isDanger(body, head, context)) return { ...level, danger: true };
  if (level) return level;
  throw new Error(`hedge cannot read the decision ledger (${(decisions as { unreachable: string }).unreachable}), so it cannot tell whether a level is set for ${refText(head)}. Run this command again once the ledger can be read`);
}

async function printPrerequisites(head: ProofIdentity, { home, print }: CommandContext, level: ReviewLevel, body: string | undefined) {
  const owed = await readOwed(home, head);
  const sweep = mutationSweepReason(gradeOf(body));
  print("Review prerequisites");
  print(`- Owed proofs: ${owed?.none ? "declared none" : owed?.kinds.join(", ") || "run hedge proof require"}`);
  print(`- Merge-risk callout: ${"ungraded" in level ? level.ungraded : "grade and Tier recorded"}`);
  print(`- Mutation sweep: ${body === undefined ? "grade the PR to check" : sweep ? `required before the first final read for production hunks outside live-run coverage (${sweep})` : "not required"}`);
}

async function gradedLevel(head: ProofIdentity, context: CommandContext): Promise<GradedLevel> {
  const level = await levelAt(head, context);
  if (!("ungraded" in level)) return level;
  const next = level.ungraded.startsWith("the PR body cannot be read") ? "Run this command again once gh reads the PR" : "Reviews run once the PR is graded: add the merge-risk callout with its grade and Tier line, then run this command again";
  throw new Error(`${levelLine(level)}. ${next}`);
}

async function withLevelLock<T>(reviews: string, head: ProofIdentity, context: CommandContext, step: () => Promise<T>) {
  const lock = await context.lock();
  const level = levelLockDirectory(context.home, head);
  await mkdir(level, { recursive: true, mode: 0o700 });
  return withRoundLock(reviews, lock, () => withRoundLock(level, lock, step));
}

async function setLevel(head: ProofIdentity, words: string[], options: Map<string, string>, context: CommandContext) {
  if (words.length !== 2 || words[0] !== "set") throw usageError("level", "Pass set and one level: hedge proof level set <low|medium|high> --reason '<why>'");
  if (options.has("--message") && options.has("--reason")) throw usageError("level", "Pass --message with the user's answer or --reason with your own, not both");
  const level = levelName(words[1]);
  const reviews = join(pullRequestDirectory(context.home, head), "reviews");
  await mkdir(reviews, { recursive: true, mode: 0o700 });
  await withLevelLock(reviews, head, context, async () => {
    const before = await gradedLevel(head, context);
    if (before.pinned) throw new Error(`The review level of ${refText(head)} is pinned at ${before.level} by its first read. A level set, a regrade or a voided level decision changes nothing on this PR; a level is set before the first read`);
    const ledger = ledgerOf(context);
    const decided = await levelDecision(head, level, before.level, options, context, ledger);
    const voidPasses = () => {
      const pushed = readPullRequest(head, context.run).head;
      const at = (context.now?.() ?? new Date()).toISOString();
      return appendHeard(ledger, ...[...new Set([head.commit, ...isCommitSha(pushed) ? [pushed] : []])].map((commit) => ({ type: "gate" as const, repository: head.repository, pr: head.pr, commit, passed: false, machine: thisMachine(context.env), at })));
    };
    await voidPasses();
    if (decided) await appendOnce(ledger, decided);
    await voidPasses();
  });
  context.print(levelLine(await levelAt(head, context)));
  context.print(`gate: a level set at ${short(head.commit)} voids its gate pass. Run hedge proof gate and hedge proof receipt again`);
  return 0;
}

async function setByThisAnswer(error: unknown, head: ProofIdentity, level: Level, ledger: ReturnType<typeof ledgerOf>) {
  const id = error instanceof AnswerTaken ? error.recorded : undefined;
  if (!id) return false;
  const current = levelDecisionOf(fold(await ledger.read()), head);
  return current?.id === id && answeredLevel(current.answer) === level;
}

async function levelDecision(head: ProofIdentity, level: Level, before: Level, options: Map<string, string>, context: CommandContext, ledger: ReturnType<typeof ledgerOf>) {
  const message = options.get("--message");
  if (message !== undefined) {
    let namedHead: string | undefined;
    const heard = await hearUser({ class: "review", prs: [head], mark: "👤", message, thread: options.get("--thread"), fits: (answer) => {
      if (answer.source !== "question") throw new Error(`"${answer.words}" is a message the user typed. Only their answer to the level card counts: ask "${levelPrompt(head)}" with your question tool, with the options low, medium and high`);
      const chosen = levelCardChoice(answer.answered, answer.words, head);
      namedHead = chosen.head;
      if (chosen.level !== level) throw new Error(`The user chose "${answer.words}", not "${level}". Run level set with the level they chose`);
    } }, context, ledger).catch(async (error: unknown) => { if (await setByThisAnswer(error, head, level, ledger)) return undefined; throw error; });
    if (!heard) return undefined;
    if (namedHead && namedHead !== readPullRequest(head, context.run).head) throw new Error(`The head changed since the level card named ${namedHead}. Ask "${levelPrompt(head)}" again`);
    return { ...heard, question: levelQuestion(head), answer: `${heard.at.slice(0, 10)} "${level}"` };
  }
  if ((await context.modes(head.repository)).mode === "supervised") throw new Error(`${refText(head)}: the thread runs in mode supervised (hedge mode show), where the user sets the level. Ask "${levelPrompt(head)}" with your question tool, with the options low, medium and high, then run hedge proof level set <their level> --message <id> with the id of their answer`);
  return decideAlone({ class: "review", prs: [head], question: levelQuestion(head), answer: level, rejected: `Keep ${before}`, reason: required(options, "--reason", "level") }, context, ledger);
}

async function unrecordedRound(options: Map<string, string>, head: ProofIdentity, context: CommandContext) {
  const pending = await unfinishedReview(context.home, head, "author");
  if (!pending?.reservation.decision || pending.reservation.recorded) return undefined;
  requireSameRequest(pending, options, context.run);
  return { round: pending.reservation.round, id: basename(pending.directory), directory: pending.directory };
}

function requireSameRequest({ reservation, directory }: { reservation: Reservation; directory: string }, options: Map<string, string>, run: Run) {
  if (!reservation.closing && (!reservation.decision || reservation.recorded)) return;
  const reserved = reservedOptions(reservation);
  if (reserved === requestedOptions(options, reservation, run)) return;
  if (reservation.closing) throw new Error(`Retry the closing read with ${reserved} on the same commit.`);
  throw new Error(`Review round ${basename(directory)} at this HEAD is reserved with ${reserved}, and its decision is not recorded yet. Run its command again with ${reserved} to record it, or remove ${directory} to drop it`);
}

const reservedOptions = ({ scope, base, phase }: Reservation & { phase?: string }) =>
  [`--scope ${scope}`, base && `--base ${base}`, scope === "final" && `--phase ${phase ?? "review"}`].filter(Boolean).join(" ");

function requestedOptions(options: Map<string, string>, reservation: Reservation, run: Run) {
  const scope = options.get("--scope") ?? "full";
  const base = options.has("--base") ? resolveCommit(options.get("--base")!, run) : undefined;
  return reservedOptions({ ...reservation, scope, base, phase: options.get("--phase") });
}

async function settleStrandedRounds(head: ProofIdentity, context: CommandContext) {
  for (const directory of await roundDirectories(context.home, head)) {
    if (!await unrecordedElsewhere(directory, head.commit)) continue;
    await roundStep(directory, context, async () => {
      const decision = await unrecordedElsewhere(directory, head.commit);
      if (!decision) return;
      if (await ledgerHolds(ledgerOf(context), decision.id)) await markRecorded(directory);
      else await rm(directory, { recursive: true, force: true });
    }).catch(unless(RoundBusy, LedgerUnavailable, RoundGone));
  }
}

const unless = (...kinds: (new (...args: never[]) => Error)[]) => (error: unknown) => { if (!kinds.some((kind) => error instanceof kind)) throw error; };

const lockOwner = (context: ProofContext): LockOwner => ({ pid: context.pid ?? process.pid, now: context.now ?? (() => new Date()), startTime: context.startTime ?? processStart });

const roundStep = async <T>(directory: string, context: CommandContext, step: () => Promise<T>) => withRoundLock(directory, await context.lock(), step);

async function recordRound(directory: string, context: CommandContext) {
  const reservation = await readReservation(directory);
  if (!reservation?.decision || reservation.recorded) return;
  try { await appendOnce(ledgerOf(context), reservation.decision); }
  catch (error) { if (error instanceof AnswerTaken) await rm(directory, { recursive: true, force: true }); throw error; }
  await markRecorded(directory);
}

const rangeStart = (scope: string, base: string | undefined, head: ProofIdentity, run: Run) => scope === "full" ? mergeBase(head, run) : base;

function gradeAt(head: ProofIdentity, { run }: CommandContext): Grade {
  return gradeOf(pullOf(head, run)?.body);
}

function pullOf(head: ProofIdentity, run: Run) {
  try { return readPullRequest(head, run); } catch { return undefined; }
}

function pullHeadOf(pull: { pullHead?: PullHead } | undefined, head: ProofIdentity) {
  if (!pull || pull.pullHead) return pull?.pullHead;
  throw new Error(`GitHub did not name the head branch of ${head.repository}#${head.pr}, which the shell guards hold while the round is open. Run the review again`);
}

function pullWithHeadOf(head: ProofIdentity, run: Run) {
  type Raw = { body?: string | null; base?: { sha?: string; ref?: string }; head?: { ref?: string; repo?: { full_name?: string } | null } };
  try {
    const raw = restJson<Raw>(`repos/${head.repository}/pulls/${head.pr}`, run);
    const repository = raw.head?.repo === null ? null : raw.head?.repo?.full_name || undefined;
    const pullHead = raw.head?.ref && repository !== undefined ? { repository, branch: raw.head.ref, ...raw.base?.ref ? { baseRef: raw.base.ref } : {} } : undefined;
    return { body: raw.body ?? "", baseSha: raw.base?.sha ?? "", ...pullHead ? { pullHead } : {} };
  } catch { return undefined; }
}

async function panelRequested({ lists, options, flags }: Parsed, head: ProofIdentity, context: CommandContext) {
  if (flags.has("--single") && lists.has("--lens")) throw usageError("review", "--single runs one reviewer; leave out --lens");
  const pending = await unfinishedReview(context.home, head, "hedge");
  if (pending) return Boolean(await readPlan(pending.directory) ?? await stagedPlan(pending.directory));
  if (lists.has("--lens") && options.has("--override")) return true;
  return !flags.has("--single") && (options.get("--scope") ?? "full") === "full";
}

const lensName = (argument: string) => argument.split(":")[0]!;

function withLenses(base: string[], added: string[]) {
  const chosen = new Map(added.map((argument) => [lensName(argument), argument]));
  for (const argument of base) if (!chosen.has(lensName(argument))) chosen.set(lensName(argument), argument);
  const lenses = [...chosen.values()];
  return [...lenses.filter((argument) => lensName(argument) !== "sweep"), ...lenses.filter((argument) => lensName(argument) === "sweep")];
}

const waitPolls = 108;
const pollInterval = 5_000;
const proofEntry = resolve(import.meta.dir, "../commands/proof.ts");

const panelIO = (context: CommandContext): PanelIO => ({
  ...lockOwner(context), pid: process.pid, env: context.env, pause: pausing(context), slots: join(ledgerRoot(context.home), ".panel-slots"),
  slotCount: numberSetting("pull-requests.panelSlots", context.env), limit: reviewLimit(context.env), cwd: topLevel(context.run) ?? context.cwd,
});

const pausing = ({ pause }: ProofContext) => pause ?? (() => Bun.sleep(pollInterval));

async function startLens(directory: string, name: string, context: CommandContext) {
  const detach = context.detach ?? detachHedge(context);
  await recordWorker(directory, name, await detach(["panel-lens", "--directory", directory, "--lens", name], lensLog(directory, name)));
}

const detachHedge = ({ cwd, env }: CommandContext) => async (args: string[], log: string) => {
  const output = openSync(log, "a", 0o600);
  try {
    const child = Bun.spawn(bunScript(proofEntry, ...args), { cwd, env: env as Record<string, string>, stdin: "ignore", stdout: output, stderr: output, detached: true });
    child.unref();
    return child.pid;
  } finally { closeSync(output); }
};

function prAddedLines(head: ProofIdentity, run: Run) {
  const result = run(["git", "diff", ...plainDiff, "--find-renames", "--numstat", "-z", mergeBase(head, run), head.commit]);
  return result.code === 0 ? addedLines(result.stdout, (path) => !isLockfile(path)) : undefined;
}

const priorAddedOf = (records: Awaited<ReturnType<typeof reviewRecords>>) =>
  records.map((record) => record.prAdded).filter((value): value is number => typeof value === "number");

const hasAntiOverengineering = (plan: Plan | undefined) =>
  Boolean(plan && (plan.lenses.some(({ name }) => name === antiOverengineeringLens) || plan.arguments?.some((argument) => lensName(argument) === antiOverengineeringLens)));

const fileKey = (path: string) => {
  try {
    const info = statSync(path);
    return `${info.dev}:${info.ino}`;
  } catch {
    return path;
  }
};

async function priorAntiOverengineeringRound(roots: string[], exclude?: string) {
  const excluded = exclude ? fileKey(exclude) : undefined;
  for (const reviews of roots) {
    for (const name of await reviewNames(reviews)) {
      const directory = join(reviews, name);
      if (excluded && fileKey(directory) === excluded) continue;
      const finished = existsSync(join(directory, "findings.md"));
      const plan = await readPlan(directory) ?? await stagedPlan(directory);
      if (hasAntiOverengineering(plan) || (!finished && (await readReservation(directory))?.antiOverengineering)) return reviewLabel(name);
    }
  }
  return undefined;
}

const antiOverengineeringRepeatError = (prior: string, head: ProofIdentity, automatic = false) =>
  new Error(automatic
    ? `The ${antiOverengineeringLens} lens is already claimed by ${prior} for ${refText(head)}; run this command again to omit it`
    : `The ${antiOverengineeringLens} lens already ran in ${prior} for ${refText(head)}; run it at most once per PR`);

async function runPanel({ options, lists }: Parsed, head: ProofIdentity, context: CommandContext, level: GradedLevel) {
  const { home, print, env } = context;
  const author = await authorOf(home, head);
  const knowledge = await knowledgeOf(lists.get("--knowledge") ?? [], context.cwd);
  requireCheckoutOfPull(options, head, context.run);
  const pending = await unfinishedReview(context.home, head, "hedge");
  const planned = pending && (await readPlan(pending.directory) ?? await stagedPlan(pending.directory));
  const planLevel = planned ? planned.level : level;
  const scope = options.get("--scope") ?? "full";
  const addedList = lists.get("--lens") ?? [];
  const requestedExplicitly = addedList.some((argument) => lensName(argument) === antiOverengineeringLens);
  const combined = planned ? planned.lenses.some(({ name }) => name === "combined") : level.level === "low" && !level.danger;
  if (planned && combined && requestedExplicitly && !hasAntiOverengineering(planned)) {
    throw usageError("review", `Cannot add --lens ${antiOverengineeringLens} when retrying a combined panel; rerun without it`);
  }
  if (!pending) await settleStrandedRounds(head, context);
  const finishedRecords = await reviewRecords(home, head);
  const priorAntiOverengineering = await priorAntiOverengineeringRound(await reviewRoots(home, head), pending?.directory);
  if (priorAntiOverengineering && requestedExplicitly) {
    throw antiOverengineeringRepeatError(priorAntiOverengineering, head);
  }
  const prAdded = pending ? undefined : prAddedLines(head, context.run);
  const chosen = planned
    ? planned.arguments ?? (planned.lenses.some(({ name }) => name === "combined") ? [] : planned.lenses.map(({ name }) => name))
    : (scope === "full" ? lensesOf(level.danger ? "high" : level.level, env, priorAntiOverengineering ? undefined : prAdded) : []);
  const lensArguments = withLenses(chosen, addedList);
  const requested = lensArguments.map((argument) => resolveLens(argument, author, knowledge, env));
  const separate = combined && (!planned || planned.lenses.some(({ name }) => name === antiOverengineeringLens)) ? requested.filter((lens) => lens.name === antiOverengineeringLens) : [];
  const merged = separate.length ? requested.filter((lens) => lens.name !== antiOverengineeringLens) : requested;
  const lenses = combined ? [...merged.length ? [combinedLens(merged, author)] : [], ...separate] : requested;
  if (pending) requireSameRequest(pending, options, context.run);
  const directory = pending ? await rerunPanel(pending, options, head, lenses, context) : await reservePanel(options, head, lenses, context, { level, arguments: lensArguments }, prAdded, !requestedExplicitly);
  const round = (await readJson<{ round: number | "final" }>(join(directory, "round.json"), { round: 0 })).round;
  print(JSON.stringify({ round, directory, ...planLevel ? { level: levelValue(planLevel) } : {}, lenses: lenses.map(({ name, family }) => ({ name, family })) }));
  print("The lenses run in the background. Run hedge proof review --wait for the findings, and hedge proof show to see each lens.");
  if (!pending && !finishedRecords.length && prAdded !== undefined && prAdded >= splitHintLines) {
    print(`note: this diff adds ${prAdded} lines; consider splitting it if it covers more than one change.`);
  }
  const rebloat = prAdded === undefined ? undefined : rebloatWarning(priorAddedOf(finishedRecords), prAdded);
  if (rebloat) print(rebloat);
  return 0;
}

const castOf = ({ family, row, security, pinned }: Lens, env: Record<string, string | undefined>) => ({ family, row, model: modelLabel("reviewer", row, env, pinned), ...(security ? { security: true as const } : {}), ...(pinned ? { pinned: true as const } : {}) });

async function reservePanel(options: Map<string, string>, head: ProofIdentity, lenses: Lens[], context: CommandContext, chosen: Required<Pick<Plan, "level" | "arguments">>, prAdded?: number, automatic = false) {
  const rubric = await readRubric(context.home);
  const antiOverengineering = lenses.some(({ name }) => name === antiOverengineeringLens) ? true : undefined;
  const beforeReserve = antiOverengineering ? async () => {
    const prior = await priorAntiOverengineeringRound(await reviewRoots(context.home, head));
    if (prior) throw antiOverengineeringRepeatError(prior, head, automatic);
  } : undefined;
  const reserved = await reserveHedgeReview(options, head, context, chosen.level as GradedLevel, { panel: true, prAdded, antiOverengineering, beforeReserve });
  return roundStep(reserved.directory, context, async () => {
    try {
      const { plan, briefs } = await panelBriefs(reserved, head, lenses, rubric, context);
      await stagePanel(reserved.directory, { ...plan, ...chosen }, briefs);
    } catch (error) {
      await rm(reserved.directory, { recursive: true, force: true });
      throw error;
    }
    return recordAndStart(reserved.directory, context);
  });
}

async function recordAndStart(directory: string, context: CommandContext) {
  await recordRound(directory, context);
  return startIdleLenses(directory, context);
}

async function startIdleLenses(directory: string, context: CommandContext) {
  await publishPanel(directory);
  for (const lens of (await readPlan(directory))!.lenses) if (await lensIdle(directory, lens.name)) await startLens(directory, lens.name, context);
  return directory;
}

async function panelBriefs(reserved: { directory: string; from?: string }, head: ProofIdentity, lenses: Lens[], rubric: string, context: CommandContext) {
  const { home, cwd, env, run } = context;
  const from = reserved.from!;
  const pr = pullRequestDetails(head, run);
  const owed = await readOwed(home, head);
  const settled = (await reviewRecords(home, head)).filter((review) => review.responses).map((review) => `${review.label}:\n${review.responses!.trim()}`).join("\n\n");
  const { files: changedFiles, leftOut, diff } = reviewRange(run, from, head.commit, mergeBase(head, run));
  const diffFile = join(reserved.directory, "diff.patch");
  await writeFile(diffFile, diff, { mode: 0o600 });
  const input = {
    title: pr.title, body: pr.body, base: pr.baseRefName, from, commit: head.commit, diff, diffFile, note: leftOutNote(leftOut), settled,
    owed: owed?.none ? `none (${owed.none.reason})` : owed?.kinds.join(", ") || "none recorded", rubric,
  };
  const rules = reviewRules(changedFiles, baseTip(head, run), run);
  const briefed = lenses.map((lens) => ({ ...lens, knowledge: [rules, lens.knowledge].filter(Boolean).join("\n\n") }));
  const plan: Plan = {
    lenses: lenses.map((lens) => ({ name: lens.name, title: lens.title, ...castOf(lens, env) })),
    changedFiles, from, cwd: topLevel(run) ?? cwd, readable: [join(home, ".agents/skills"), reserved.directory],
  };
  return { plan, briefs: new Map(briefed.map((lens) => [lens.name, lensBrief(lens, input)])) };
}

async function rerunPanel(pending: { directory: string; reservation: { scope: string; base?: string; from?: string } }, options: Map<string, string>, head: ProofIdentity, lenses: Lens[], context: CommandContext) {
  const { directory, reservation } = pending;
  const plan = await readPlan(directory) ?? await stagedPlan(directory);
  if (!plan) throw new Error(`${directory} is reserved for one reviewer. Run hedge proof review without --lens to retry it`);
  const planned = plan.lenses.map((lens) => lens.name);
  if (lenses.map((lens) => lens.name).sort().join() !== [...planned].sort().join()) throw new Error(`The unfinished round runs the lenses ${planned.join(", ")}. Run hedge proof review without --lens to rerun its failed lenses; --lens <name>:same or :other moves one of them to that family`);
  return roundStep(directory, context, async () => {
    await recordRound(directory, context);
    if (await readPlan(directory)) {
      const casts = new Map(lenses.map((lens) => [lens.name, castOf(lens, context.env)]));
      const from = reservation.from ?? rangeStart(reservation.scope, reservation.base, head, context.run);
      const planOrder = planned.map((name) => lenses.find((lens) => lens.name === name)!);
      await requeueFailed(directory, casts, await panelBriefs({ directory, from }, head, planOrder, await readRubric(context.home), context));
    }
    return startIdleLenses(directory, context);
  });
}

async function knowledgeOf(values: string[], cwd: string) {
  const knowledge = new Map<string, string[]>();
  for (const value of values) {
    const match = /^([a-z0-9-]+)=(.+)$/.exec(value);
    if (!match) throw usageError("review", `--knowledge takes <lens>=<file>, not ${value}`);
    const [, lens = "", file = ""] = match;
    knowledge.set(lens, [...knowledge.get(lens) ?? [], (await readFile(resolve(cwd, file), "utf8")).trim()]);
  }
  return knowledge;
}

async function waitForReview(options: Map<string, string>, head: ProofIdentity, context: CommandContext) {
  const pending = options.has("--round") ? undefined : await unfinishedReview(context.home, head, "hedge");
  const directory = pending?.directory ?? await reviewDirectory(context.home, head, roundOption(options));
  await requireReservation(directory);
  await startStaged(directory, context);
  const restart = (name: string) => roundStep(directory, context, async () => { if (await lensIdle(directory, name)) await startLens(directory, name, context); }).catch(unless(RoundBusy));
  const code = await waitForPanel(directory, panelIO(context), restart, waitPolls);
  const round = await roundLines(directory, context);
  for (const line of round.lines) context.print(line);
  if (code === 0) {
    const findings = typeof round.findings === "string" ? round.findings : await readFile(join(directory, "findings.md"), "utf8");
    context.print(findings);
    printAnswerNumbers(findings, context.print);
  }
  if (code === 1) context.print("A lens failed, and the round stays unfinished. Run the same hedge proof review --lens command to rerun the failed lenses.");
  if (code === 2) context.print("Lenses still run. Run hedge proof review --wait again.");
  if (code === quotaExitCode) context.print("A lens stopped on spent quota, and the round stays unfinished. Run the same hedge proof review --lens command once the quota is back, or move the lens to the family that is up with :same or :other.");
  return code;
}

async function startStaged(directory: string, context: CommandContext) {
  for (let poll = 0; !await readPlan(directory); poll++) {
    try { await roundStep(directory, context, async () => { if (await stagedPlan(directory)) await recordAndStart(directory, context); }); return; }
    catch (error) { if (!(error instanceof RoundBusy) || poll >= waitPolls) throw error; }
    await pausing(context)();
  }
}

async function roundLines(directory: string, { now }: CommandContext) {
  const round = await readJson<{ round: number | "final"; commit: string; reviewer?: string; capturedBy?: string; standing?: { reason: string; until: string }; decision?: { mark: string; id: string } } | undefined>(join(directory, "round.json"), undefined);
  if (!round) throw new Error(`${directory} has no reservation`);
  const findings = await savedFindings(directory).catch((error: unknown) => error instanceof Error ? error : new Error(String(error)));
  const finished = round.reviewer ? `finished by ${round.reviewer}, ${round.capturedBy === "hedge" ? "captured by hedge" : "saved by the author"}: ${join(directory, "findings.md")}` : typeof findings === "string" ? `findings saved, no reviewer recorded yet: ${join(directory, "findings.md")}` : "reserved, no findings yet";
  const header = `${round.round === "final" ? "final read" : `round ${round.round}`} on ${short(round.commit)}: ${finished}`;
  const anchors = join(directory, "anchors.md");
  const standing = round.standing ? [`accepted by the standing rule until ${round.standing.until}: ${round.standing.reason}`] : [];
  if (round.decision) standing.push(`decided by ${round.decision.mark} decision ${round.decision.id}`);
  const plan = await readPlan(directory);
  const panel = plan ? [...plan.level ? [levelLine(plan.level)] : [], ...await panelLines(directory, now?.() ?? new Date())] : [];
  return { lines: [header, ...(existsSync(anchors) ? [`anchor check by hedge: ${anchors}`] : []), ...standing, ...panel], findings };
}

function roundOption(options: Map<string, string>) {
  const round = options.get("--round");
  return round === undefined ? undefined : round === "final" ? "final" : roundId(round);
}

async function decisionOf(options: Map<string, string>, head: ProofIdentity, context: CommandContext): Promise<{ mode: () => Promise<Mode>; decision?: Decision }> {
  let read: Promise<Mode> | undefined;
  const mode = () => read ??= context.modes(head.repository).then(({ mode }) => mode);
  const words = options.get("--override");
  if (words === undefined) return { mode };
  // A typed request may name the PR by number only for the checkout's own repository: read it from Git, never from --repo.
  // Its last finished round spans every store the read cap counts, so a round recorded under another spelling counts too.
  const finished = (await allFinishedReviews(context.home, head)).at(-1)?.finishedAt;
  // The check for the agent's round question applies when either thread, this one or the one --thread names, runs auto or full.
  // An unreadable mode of the named thread refuses only a typed request; a card answer is checked as before.
  const named = options.get("--thread");
  const here = await mode();
  const there = named ? await modesOf({ ...context, modes: undefined, env: { ...context.env, T3CODE_THREAD_ID: named } })(head.repository).then(({ mode }) => mode, (error: Error) => error) : here;
  const facts = { mode: there instanceof Error ? there : here === "supervised" ? there : here, checkout: checkoutRepository({ cwd: context.cwd, env: context.env }), lastRound: finished === undefined ? undefined : Number(finished / 1_000_000n) };
  const decision = await hearUser({ class: "review", prs: [head], mark: "👤", words, thread: named, fits: (heard) => requireRoundChoice(heard, head, facts) }, context, ledgerOf(context));
  return { mode, decision };
}

function resolveAuthor(requested: string | undefined, env: Record<string, string | undefined>): Family | undefined {
  const session = sessionFamily(env);
  const author = requested === undefined ? undefined : family(requested);
  if (author && session && author !== session) throw new Error(`--author ${author} contradicts the session: this session is ${session}`);
  return author ?? session;
}

const identityHelp = `Every command works on the PR of the current branch and its HEAD. Pass --repo owner/name, --pr number,
or --commit to choose others. --commit and --base take any commit Git resolves here, such as a short SHA.`;
const runIdentityHelp = `run works on the PR of the current branch. Pass --repo owner/name and --pr number to choose another. It
reads HEAD from Git and takes no --commit.`;
const kindsHelp = "Kinds: live-run, ui-walk, prod-shape, cross-version, shadow-diff, post-deploy-watch. A gap also takes ci, judge, and panel. A standing rule takes none of review, judge and post-deploy-watch.";

function overview() {
  const lines = Object.values(subcommands).filter((command) => !command.hidden).map((command) => `  hedge proof ${command.usage}`);
  return [`Usage: hedge proof <command> [--repo owner/name] [--pr number] [--commit sha]`, ...lines, "", identityHelp, kindsHelp,
    "Run hedge proof <command> --help for its details and an example."].join("\n");
}

function help(name: string, command: Subcommand) {
  const identity = command.takesCommand ? "[--repo owner/name] [--pr number]" : "[--repo owner/name] [--pr number] [--commit sha]";
  return [`Usage: hedge proof ${command.usage} ${identity}`, "", command.summary, "", command.takesCommand ? runIdentityHelp : identityHelp,
    ...(["save", "run", "require", "gap", "standing"].includes(name) ? [kindsHelp] : []), "", "Examples:", ...command.examples.map((example) => `  ${example}`)].join("\n");
}

const usageError = (name: string, problem: string) => new Error(`${problem}. Run hedge proof ${name} --help.`);

function required(options: Map<string, string>, option: string, name: string) {
  const value = options.get(option);
  if (value === undefined) throw usageError(name, `${option} is required`);
  return value;
}

function requireFiles(files: string[], name: string) {
  if (!files.length) throw usageError(name, "Pass at least one file");
}

function parse(name: string, command: Subcommand, args: string[]): Parsed {
  const valued = ["--repo", "--pr", "--commit", ...(command.options ?? [])];
  const parsed: Parsed = { options: new Map(), lists: new Map(), flags: new Set(), files: [] };
  while (args.length) {
    const arg = args.shift()!;
    if (command.flags?.includes(arg)) parsed.flags.add(arg);
    else if (valued.includes(arg) || command.repeatable?.includes(arg)) {
      const value = args.shift();
      if (value === undefined || value.startsWith("--")) throw usageError(name, `${arg} needs a value`);
      if (valued.includes(arg)) parsed.options.set(arg, value);
      else parsed.lists.set(arg, [...parsed.lists.get(arg) ?? [], value]);
    } else if (arg.startsWith("-")) throw usageError(name, `Unknown option ${arg}`);
    else parsed.files.push(arg);
  }
  return parsed;
}

const firstLine = (text: string) => text.trim().split("\n")[0] ?? "";

function resolveCommit(revision: string, run: Run) {
  if (/^[0-9a-f]{40}$/.test(revision)) return revision;
  const resolved = run(["git", "rev-parse", "--verify", "--quiet", `${revision}^{commit}`]);
  if (resolved.code !== 0) throw new Error(`Cannot resolve commit ${revision} here. Run in the PR checkout or pass the full SHA`);
  return resolved.stdout.trim();
}

function resolvePullRequest(repository: string | undefined, pr: string | undefined, run: Run) {
  if (repository !== undefined && pr !== undefined) return { repository, pr: Number(pr) };
  const branch = pr ?? (repository ? firstLine(run(["git", "branch", "--show-current"]).stdout) : "");
  const view = run(["gh", "pr", "view", ...(branch ? [branch] : []), ...(repository ? ["--repo", repository] : []), "--json", "number,url"]);
  const found = view.code === 0 ? JSON.parse(view.stdout) as { number?: number; url?: string } : {};
  const url = /github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(found.url ?? "");
  if (!url || !found.number) throw new Error(`Cannot find the PR of this checkout with gh (${firstLine(view.stderr) || "no PR"}). Pass --repo owner/name --pr number`);
  return { repository: url[1]!, pr: found.number };
}

function resolveIdentity(options: Map<string, string>, run: Run): ProofIdentity {
  const commit = resolveCommit(options.get("--commit") ?? "HEAD", run);
  return { ...resolvePullRequest(options.get("--repo"), options.get("--pr"), run), commit };
}

const short = (commit: string) => commit.slice(0, 7);

export async function proofCommand(args: string[], context: ProofContext): Promise<number> {
  const name = args.shift();
  if (name === undefined || ["help", "--help", "-h"].includes(name)) {
    if (name === undefined) throw new Error("Name a command. Run hedge proof --help");
    context.print(overview());
    return 0;
  }
  const command = subcommands[name];
  if (!command) throw new Error(`Unknown command ${name}. Run hedge proof --help`);
  const split = args.indexOf("--");
  const own = split < 0 ? args : args.slice(0, split);
  if (own.includes("--help") || own.includes("-h")) { context.print(help(name, command)); return 0; }
  const json = own.includes("--json");
  const threads = rememberingThreads(context.threads ?? t3Threads(context.home, commandT3));
  const modes = modesOf({ ...context, threads });
  const execute = () => {
    if (split >= 0 && !command.takesCommand) throw usageError(name, "Unknown option --");
    const run = runIn(context.cwd, context.env);
    const parsed = { ...parse(name, command, own), ...split >= 0 ? { command: args.slice(split + 1) } : {} };
    let identity: ProofIdentity | undefined;
    let lock: Promise<RoundLock> | undefined;
    return command.run(parsed, () => identity ??= resolveIdentity(parsed.options, run), { ...context, threads, run, lock: () => lock ??= roundLock(lockOwner(context)), modes, knownThreads: threads });
  };
  return name === "gate" ? gateReporting(json, context, execute) : execute();
}

async function gateReporting(json: boolean, { print }: ProofContext, gate: () => Promise<number>) {
  try { return await gate(); } catch (error) {
    const reason = String((error as Error)?.message ?? error).replace(/\s*[\r\n]+\s*/g, " ").trim() || `the gate stopped on ${(error as Error)?.name ?? "an error"} without a message`;
    print(json ? JSON.stringify({ code: 1, reason }) : `gate: fail (exit 1): ${reason}`);
    return 1;
  }
}

const longestWait = 120;

function waitMinutes(value: string | undefined) {
  if (value === undefined) return undefined;
  const minutes = Number(value);
  if (!(minutes > 0 && minutes <= longestWait)) throw usageError("gate", `--wait takes a number of minutes up to ${longestWait}, such as --wait 10, not ${value}`);
  return minutes;
}

const ciPollInterval = 30_000;

type Waited = { ranOut: boolean; failedRead?: string };

async function untilCiFinishes(head: ProofIdentity, context: CommandContext, minutes: number): Promise<Waited> {
  const now = () => (context.now?.() ?? new Date()).getTime();
  const deadline = now() + minutes * 60_000;
  const sleep = context.pause ?? Bun.sleep;
  while (now() < deadline) {
    await sleep(Math.min(ciPollInterval, deadline - now()));
    if (now() >= deadline) break;
    const ci = ciOf(context.home, head, context.run, new Date(now()), context.env);
    if (ci.state === "unknown") return { ranOut: false, failedRead: ci.detail };
    if (ci.state !== "pending") return { ranOut: false };
  }
  return { ranOut: true };
}

type Shared = { line?: string; failed: boolean; error?: string; event?: LedgerEvent };

const ranOnEnd = async ({ modes }: CommandContext, repository: string): Promise<{ onEnd?: true }> => (await modes(repository)).mode !== "supervised" ? { onEnd: true } : {};

function heldGaps({ code, summary, seenGaps }: FinalGate): { agentGaps?: string[]; seenGaps?: string[] } {
  return code === 0 ? { agentGaps: summaryGaps(summary).flatMap(({ kind, gap }) => gap.accepted?.mark === "🤖" ? [gap.accepted.id ?? kind] : []), seenGaps: seenGaps ?? [] } : {};
}

const mergeQuestionMs = 8_000;

const timeLimit = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms);
  timer.unref();
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
});

function gateIOOf(context: CommandContext, signal: AbortSignal, events: LedgerEvent[]): GateIO {
  const read = githubApi(context.env, signal);
  const api = async (path: string, ...args: string[]) => {
    const found = await read(path, ...args);
    if (found === undefined) throw new Error(`GitHub answered 404 for ${path}`);
    return found;
  };
  return githubGateIO(context.env, context.knownThreads, api, () => Promise.resolve(events), context.home);
}

const seedOf = (pull: PullRequest): Pull => ({ head: pull.head, base: pull.base, defaultBranch: pull.defaultBranch ?? "", open: pull.state === "open", labels: pull.labels, ...pull.branch ? { branch: pull.branch } : {}, ...pull.author ? { author: pull.author } : {}, ...pull.createdAt ? { createdAt: pull.createdAt } : {} });

async function cardGaps(head: ProofIdentity, summary: ProofSummary, context: CommandContext): Promise<OpenGap[] | undefined> {
  const open = summary.kinds.flatMap((kind) => kind.state === "gap" && !kind.accepted && kind.gap.reason && kind.gap[gapCardRef] ? [{ kind: kind.kind as string, ref: kind.gap[gapCardRef], reason: kind.gap.reason }] : []);
  const settled = (gap: GapProof | undefined) => !gap || gap.accepted !== undefined;
  const onlyGaps = open.length > 0 && summary.code === 3 && summary.owed.state === "owed"
    && summary.kinds.every((kind) => kind.state !== "missing" && (kind.state !== "gap" || kind.accepted || open.some((gap) => gap.kind === kind.kind)))
    && summary.review.state === "covered" && !summary.review.unanswered.length && settled(summary.review.panelGap)
    && summary.head.state === "pushed" && (summary.ci.state === "green" || summary.ci.gap?.accepted !== undefined)
    && !summary.lapsed.length && !summary.held && !summary.decisions && !summary.botFindings;
  return onlyGaps && (await context.modes(head.repository).catch(() => undefined))?.mode === "supervised" ? open : undefined;
}

async function mergeQuestion(head: ProofIdentity, { pull, events }: FinalGate, sharing: Shared | undefined, context: CommandContext, open?: OpenGap[]): Promise<string[]> {
  if (!pull) return [];
  if (!events || !sharing?.event) return ["merge question: unavailable (the gate kept no ledger read with its pass)"];
  const done = new AbortController();
  const late = (context.mergeQuestionDeadline ?? timeLimit)(mergeQuestionMs, done.signal).then(() => {
    done.abort();
    throw new Error(`no answer within ${mergeQuestionMs / 1000} seconds`);
  });
  try { return await Promise.race([mergeQuestionLines(head, seedOf(pull), gateIOOf(context, done.signal, [...events, sharing.event]), open), late]); }
  catch (error) { return [`merge question: unavailable (${String((error as Error)?.message ?? error).split(/[\r\n]/)[0]})`]; }
  finally { done.abort(); }
}

function unsharedGate(gate: FinalGate, reason: string): FinalGate {
  return { ...gate, code: 1, reason, summary: { ...gate.summary, code: 1 }, verdict: `gate: fail (exit 1): ${reason}. Fix the ledger's reach, such as the fetch of the profile repo, then run the gate again` };
}

async function shareGateResult(head: ProofIdentity, passed: boolean, startedAt: Date, context: ProofContext, landed: boolean, held: { onEnd?: true; agentGaps?: string[]; seenGaps?: string[]; gapCard?: string[] } = {}, judged?: string[], pull?: PullRequest): Promise<Shared | undefined> {
  try {
    const event: LedgerEvent = { type: "gate", repository: head.repository, pr: head.pr, commit: head.commit, passed, machine: thisMachine(context.env), at: startedAt.toISOString(), landed, ...pull?.base ? { base: pull.base } : {}, ...passed ? { engineVersion: gateEngineVersion, ...held } : held.gapCard ? { gapCard: held.gapCard } : {} };
    const ledger = ledgerOf(context);
    if (passed && ledger.publish) {
      const published = await ledger.publish(event, judged ?? []);
      if (!published.shared) return { line: `merge gate: the pass is not shared (${published.why})`, failed: true, error: published.why };
    } else {
      const appended = await ledger.append(event);
      if (appended && !appended.shared) throw new Error(appended.why);
    }
    return { failed: false, event, ...passed ? { line: "merge gate: pass recorded in the decision ledger" } : {} };
  } catch (failure) {
    const error = String((failure as Error).message ?? failure).split(/[\r\n]/)[0]!;
    const line = passed ? `merge gate: the decision ledger may not have taken the pass (${error}); no merge counts this pass unless the ledger kept it` : `merge gate: the decision ledger may not have taken the failure (${error}); a merge may still count an earlier pass at this head`;
    return { line, failed: true, error };
  }
}

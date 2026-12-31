# PR workflow

The workflow that the mode skills and the delivery path in `ship-it` follow.

## Mode selection

Only the user switches modes. When the user typed the switch as a whole message, such as `mode full` or `$mode-full`, record it at once with `hedge mode set <mode> --thread <id> --words '<date> "<their message>"'` and ask no card. When that refuses, or for a switch in other words, for another thread or for a repository, ask "Which mode should thread <id> run in?" with the question tool and record the choice as `hedge mode --help` says. Skip the switch when the requested mode already comes from a grant of this thread or its parent. Follow the mode that `hedge mode set` prints. On refusal, follow the printed instructions. If it says `Not recorded`, ask again once the hub answers. Never reuse that answer. If no next step is given, stop and report the unconfirmed mode.

In each destination thread, run `hedge mode show --repo <owner/name>` for its target repository. Use the mode and tracking issue label it prints. Children inherit a thread grant. Independent threads and side fixes take the most specific repository grant, otherwise Supervised.

## Shaping in Auto and Supervised

When `build` is installed, follow its **Brief** and **Shape**. Use the question cards from the T3 guide for grilling rounds. The user's choice to proceed with the settled scope confirms the brief. Skip a separate confirmation.

**Trivial fixes** include typos, reverts, version bumps, review fixes and single-cause bugs whose cause and fix the request names. Skip product questions if these leave scope and behavior settled.

### Without Build

Ask the user before you plan a new capability or a substantial product or architecture change, unless the request or an approved brief settles the outcome, scope and major trade-offs. For other changes, bring back an open scope, architecture, contract or user-visible choice.

Check facts yourself. If the goal changes the options, ask about it first. For example, learn what someone needs a CSV for before asking which rows to export. Offer the smallest useful scope, group independent choices with a recommendation for each, and settle the brief before editing. A request to explore ends with the agreed direction.

## Steps

1. Build it. Cover each behavior change with a test that fails without it, written as `coding-standards.md` says. When you write the test is your choice. When you use `tdd`, pick the test seams yourself. Before the draft, follow **Design pass** in `PANEL.md` of `qa-swarm`. Use its **Combined design check** when all its conditions hold.
2. Open the pull request as a draft, with a description per `pr-description`. Declare every proof it owes with `hedge proof require --kinds`, per `PROOF.md` of `qa-swarm`, and capture each on HEAD. Run `hedge proof gate --preview-judge` until it passes before the first counted `hedge proof gate`: each failed counted gate spends one judge run of the `pull-requests.reviewCeiling` budget.
3. Review it at the pull request's **review level**. Before the first read, run `hedge proof level --prerequisites` to see the review level, owed proofs, risk callout and whether to plan a mutation sweep. The first read pins the level. If I approve a level, record it and check the printed level before you start that read. Set another level only to raise it: to the one the ticket's `## Intake` names, or to high when I asked for a QA swarm or a hunk in a danger area needs more review than the level gives. Only my answer sets a level below the derived one. Run the reads as the **Rounds** of `qa-swarm` say. `hedge proof review --help` has each level's lenses, limits and stop rules. For a pull request my rules exempt from the swarm, record an accepted panel gap instead: `hedge decision record --class proof-gap --kind panel --pr <owner/repo#n>`, with the mark the thread's mode allows.
4. Check every finding and every comment, bot or person, against the code. Fix what holds. When a finding is wrong, answer with the evidence and leave the code alone. Resolve each bot thread you answered. When `hedge proof` ends the loop or refuses a read, do what it prints. List each finding the base has too under "## Known issues" with its base lines.

Push once per round, not once per fix. `hedge proof review` reads local commits on top of the pull request's head, so fix the whole round locally, answer each finding with `hedge proof respond`, then push. With the shell guards on, Hedge refuses a push while the round has no findings yet, or a blocker or major has no answer. After the pull request is ready, handle each pass of bot comments the same way.

With `pull-requests.gateOnCandidate` on, mark the pushed head of a finished round with `hedge proof candidate`. Gate it, wait for the final CI, ask the approval bot and mark the pull request ready only on a candidate: `hedge proof gate` refuses every other head. `hedge proof candidate --help` says how to count the heads a gate checked.

Decide or ask me about each proof gap, as the thread's mode says; `hedge decision record --mark 🤖` refuses where the mode asks me. The mode's skill says what else comes to me. When the work is done, send me the Decisions list and the end table of `hedge decision report`, or in mode full the short report its skill describes.

Show me a comment before you post it as `pull-requests.commentApproval` says: `people` for comments that a person reads, `all` for every comment, `none` for no comment. This setting replaces the approval rule of `leaving-pr-comments`.

## Review decisions

Follow `hedge proof respond --help` for triage and `hedge proof review --help` for the current limits. Follow refusals. Never recreate a PR or split a small fix into a stack to reset the budget.

- **Supervised** asks only the override questions the refusal names, under the conditions it gives. Ask before cutting scope.
- **A typed round request, in every mode.** When the user typed a full request such as "run one more round for <owner/repo>#<n>", run `hedge proof review --override` with it at once and ask no card.
- **Auto and Full** set a higher level when step 3 requires it with `hedge proof level set <level> --reason '<why>'`. Do not solicit overrides. At the cap, cut scope, revert unread work or record eligible non-blocking issues.
- **Closing read in Auto and Full.** For a blocker fix and its test, run `hedge proof review --scope final --base <last-reviewed-sha>` on the original branch before pushing. This also works on existing PRs after an upgrade. Leave a late review bot finding open until you push the verified fix. A HOLD ends the read. When the refusal asks for one correction, commit it on top of the rejected patch. Run the same command in the same mode with the original base. Both reviewers must verify the full patch against the original evidence and the objection. See `hedge proof review --help` for eligibility and retries. If a blocker remains, hold the PR open and report the reason. In Full, ask the user how to proceed.

## Who reviews

Cast the reviewer from the review rows of the model table in `~/.agents/AGENTS.md`. The reviewer is always a session that did not write the code.

## Done

The work is done when the **lane gate** is green locally, the repo's **full gate** is green on the pull request's head, and every finding and review comment is fixed or rejected with a reason, and `hedge proof gate` passes on the head.

- The **lane gate** is the typecheck, lint, the repo's guard tests, and the tests of every module the diff changes. A repo's own lane gate command replaces this list.
- The **full gate** is the required checks, or every check when the repo marks none required. Push and keep working while it runs. With `pull-requests.gateOnCandidate` on, wait for it only on a candidate. In a repo without CI, it is the full test suite, run locally once on the final head.

## Merging

A thread started from Slack runs in mode auto at most until the user
changes it by card. A Slack start never raises a mode. That thread and its descendants need a T3 merge card for each
pull request, even in mode full, in exempt repositories, and for an
enqueue. A message in Slack never approves a merge. Ask the exact question
from `hedge decision --help` in the thread that will merge. Record the answer
there. Merge only on "Merge" for the current head. Ask again after a push.
For a queue, ask for each open layer, starting with the lowest one.
Submit the queue command on its own. A delegation from another machine
also needs a card when Hedge cannot check the remote parent.
Keep Slack work in this thread or a child with a T3 parent link.

When the user typed a merge command as a whole message, such as `merge`, `ship it`, `merge when happy`, `ship em` or `merge #12`, record it at once with `hedge decision record --mark 👤 --class merge --pr <owner/repo#n> --words '<date> "<their message>"'` and ask no merge card. End each message that waits for that word with a last line that names the pull request, so that a bare `merge` has one meaning. Merge once the gate passes, also after later pushes. When the record or the merge hook refuses it, do what the refusal says. When the user takes it back, end it with `hedge decision void`.

Merge as the `rollout` skill says. When `pull-requests.mergeCommand` is set, use it in repos that name no other method.

## Plans and ready pull requests

- Before you publish a spec, and before the shape round of an issue or a map, run the plan pass in `SPEC.md` of `qa-swarm` on the draft while `pull-requests.antiOverengineering` is on.
- When I say a pull request is ready, start with the **First pass** of `babysit-pr`: answer and resolve every review-bot thread before anything else.

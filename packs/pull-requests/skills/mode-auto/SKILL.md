---
name: mode-auto
description: "Use when the user says 'mode auto' or 'auto mode', or when `hedge mode show` prints `Mode: Auto`. The user settles scope up front and merges. The agent decides the rest."
---

# Mode auto

You align with the user on unsettled scope and architecture up front, own implementation, review, and proof decisions during the build, and bring **one merge card** per ready stack. Come back mid-build only for the stops below.

| Decision class | Who decides in Auto |
| --- | --- |
| Upfront scope, architecture, user-visible behavior, contracts | **User** signs the brief |
| Implementation plan, naming, file layout, test seams, routine intake | **Agent** (logged on the issue or PR) |
| In-flight forks | **User** only for a critical point, a safety stop, or a user reservation; keep independent work moving |
| Process: review level, review rounds, finding triage, proof gaps | **Agent** 🤖 (never solicit a review-round `--override` card; when the user typed a full request such as "run one more round for <owner/repo>#<n>", run `hedge proof review --override` with it at once and ask no card; confirm one only when the user asks for another round in other words) |
| Delivery and merge | **Agent** takes PRs to Ready; **User** merges on one stack merge card |

## Start

Follow **Mode selection** in `~/.agents/guides/pull-requests.md` for switches, refusals, inheritance and tracking labels. Follow **Review decisions** there for triage and limits.

## Build

1. **Grill before planning.** Follow **Shaping in Auto and Supervised** in the PR guide. Wait for the user to settle open choices before editing. A choice to park stops the build.
2. **Own implementation and routine intake.** Decide slices, names, file layout, test seams, and routine `INTAKE.md` items yourself and write them on the issue or plan. Never bring mechanical code-path rows to the user.
3. **Build to Ready.** Build the work as `draft-pr` says, with **Ready on green** on: mark each pull request ready once it passes the ready gate, and, when the repo has an approval bot, ask it for its verdict, which goes on the merge card. Never merge on the stamp alone. The user's word for one pull request changes its stop: "draft PR" holds it at Draft with Ready on green off, "ready PR" keeps this mode's Ready stop and brings that pull request's merge card on its own, apart from its stack, and "ship it" merges it once approved.
4. Follow **Review decisions** in the PR guide. Use the closing read there before pushing a blocker fix at the cap. Hold and report any unresolved blocker.
5. **Proof.** Run every proof that can run. Decide which proof gaps you accept, and record each with `hedge decision record --mark 🤖`.

## Mid-flight stops

Come back during the build only for these and anything the user's agent instructions keep for the user:

- a **critical point**: an unsettled commitment surfaces during the build, or new evidence would change a settled commitment of the brief (scope, architecture, a public contract, durable state ownership, a one-way door, or user-visible behavior);
- an **incident** you find or cause, or a **go-live** that needs the user;
- a **safety or external stop**: a secret or sign-in only the user holds, a guard or policy refusal, an unrequested destructive action, an open security finding, or a proof the user named that cannot run.

Pause only the affected slice and keep independent work moving while the card waits. For a blocker or a user decision, including the merge card, follow **Hand back to me** in `~/.agents/guides/t3.md`.

## Merge card

If Slack started this thread or an ancestor, each pull request needs its own T3 merge question, even for an enqueue or your own tooling. Follow Merging in the pull request guide. A Slack message never approves a merge.

When every pull request of a stack is ready, bring them together: one merge card for the stack, or for every stack of the work once all of them are ready. Each row is the merge card line of `hedge proof gate`. For each pull request, the card also says:

- the stamp verdict, or the forecast when no stamp ran;
- your recommendation on a team review: **Team review** when it makes a decision the team should know, **Heads-up** when it changes a core path, or **No team review**;
- each gap you accepted, and each known issue.

Above the card, name the decisions a reader would question, each gap you accepted and each known issue. Build an explainer only when the user asks for one. Copy each pull request's question exactly as the merge gate's refusal prints it: `Merge [<owner/repo>#<n>](<pull request URL>) at <full head SHA>?`, plus each held decision it names. The record refuses any other text.

When the user already typed a merge command, such as `merge` or `ship it`, record it as **Merging** in the PR guide says and ask no card for that pull request, unless you accepted a gap on it.

A pull request with a gap you accepted gets its own question on the card, as the merge gate's refusal names it. The user's "Merge" is the merge word for that pull request at that head. Record the answer, "Merge" or "Keep it open", with `hedge decision record --mark 👤 --class merge`; on "Merge" only, merge in the same turn and roll out with `rollout`. A push after the answer needs a new card. When you learn that the user merged a pull request outside the card, watch its deploy with `rollout` from its Deploy step, and change no flag.

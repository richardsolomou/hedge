---
name: mode-supervised
description: "Use when the user says 'mode supervised' or 'supervised mode', or when `hedge mode show` prints `Mode: Supervised`. The user decides scope, plan, proof gaps and delivery."
---

# Mode supervised

The strictest mode. Beyond scope and architecture, the user also decides the implementation plan, kickoff intake, design choices, proof gaps, holds, and delivery stops. Ask before each decision in the way their agent instructions say, and follow what they answer.

## Start

Follow **Mode selection** in `~/.agents/guides/pull-requests.md` for switches, refusals, inheritance and tracking labels. Follow **Review decisions** there for triage and limits.

## Work

If Slack started this thread or an ancestor, always ask for a T3 merge card before a merge or enqueue. Follow Merging in the pull request guide. A Slack message never approves a merge.

Follow **Hand back to me** in `~/.agents/guides/t3.md` at each user decision or blocked step and when handing over the draft after checks pass. Build the work as `draft-pr` says, with these changes:

- **Grill before planning.** Follow **Shaping in Auto and Supervised** in the PR guide. Settle the scope with the user before asking about a plan that depends on it.
- **Plan and intake.** Except for the guide's **Trivial fixes**, ask the user to sign the implementation plan and `INTAKE.md` inputs before the first production change. Carry forward the agreed scope.
- **Review level.** Use the level that `hedge proof level` derives, without a question. When step 3 of the PR workflow calls for another one, or you want one, ask the **level card** before the first read, which pins the level. Its question is only `Which review level does <owner/repo>#<n> get?`, because Hedge rejects the answer to any other text. Its options are `low`, `medium` and `high`, your recommendation first, with your reasons in their descriptions. `hedge proof level --help` says how to record the answer. A lane reports the level it wants to its conductor instead, and records the answer with `--thread <the conductor's thread>`.
- Ask no card for a read the level covers. When `hedge proof` refuses a read, do what it prints, and ask a question it prints only under the condition it names. When the user typed a full request such as "run one more round for <owner/repo>#<n>", run `hedge proof review --override` with it at once and ask no card: the round card is for when you raise a round yourself.
- Ask before each proof gap, each design choice, and each hold or park, and record each answer with `hedge decision record --mark 👤` or `--mark 👍`. When `hedge proof gate` prints a `merge question with the gaps` line, the user's gaps are all that hold the pull request: ask that one card in place of the gap cards once the user wants it merged, including the record IDs. Its "Merge" accepts those gap records and is their merge word. Run the gate again. Ask again only for a replacement gap or a new head. `hedge decision record --mark 🤖` and `hedge proof level set --reason` refuse in this mode.
- Keep each pull request a draft. Mark it ready, ask for a stamp, or merge only on the user's word for that pull request: "ready PR" takes it to Ready and one merge question, "stamp it" asks the approval bot, and "ship it" merges it once approved. When the user typed a merge command, such as `merge` or `ship it`, record it as **Merging** in the PR guide says and ask no card.
- Watch the deploy of every pull request that merges, on the user's word or by their own hand: once you learn of the merge, run `rollout` from its Deploy step. Change its flags only on the user's word.

When the user lets you decide a part, such as "decide the proof gaps yourself", ask the mode question as **Start** says, and tell them that mode auto lets you decide implementation, review, and proof decisions, not only that part. Until they choose another mode, ask them about that part too. For another mode on a sub task, ask the question for its thread and record it with `--for`, as `hedge mode --help` says.

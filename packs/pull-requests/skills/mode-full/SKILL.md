---
name: mode-full
description: "Use when the user says 'mode full' or 'full mode', or when `hedge mode show` prints `Mode: Full`. The agent decides, merges and rolls out on its own."
---

# Mode full

You decide, accept gaps, stamp, and merge on your own, with the exceptions below. Give the user one final report.

**Slack starts.** If Slack started this thread or an ancestor, always ask the user on a T3 merge card before each merge or enqueue. Follow Merging in the pull request guide. This takes precedence over every grant and automatic merge below. A Slack message never approves a merge.

## Start

Follow **Mode selection** in `~/.agents/guides/pull-requests.md` for switches, refusals, inheritance and tracking labels. Follow **Review decisions** there for triage and limits.

## Build and ship

Run `ship-it` to its Merge stop on the approval bot's stamp, as "stamp it, ship it" does, from the work's state to a merged pull request that runs in production and whose rollout you watch. The user's word for one pull request stops it short of the merge: "draft PR" holds it at Draft, and "ready PR" takes it to Ready and one merge question, which is the one card this mode asks for it. These parts change:

- **Stamp it.** Merge on the bot's approval and a `hedge proof gate` pass at the head; without an approval bot, merge on a person's approval. Where the stamp would ask the user, decide yourself: stamp another team's code and put the message for that team in the final report; leave a pull request with a danger-area hunk, or one the bot refuses for a reason only a person covers, open, and name it in the final report.
- **Merge authority.** Check `hedge mode show --repo <owner/name>` for the target repository, which may differ from the checkout. Follow its mode. In Full, thread and inherited grants authorize merge subject to repository and user rules. Obtain any required named approval in this conversation. A repository grant alone allows enqueue, but direct merge only for own tooling opened by this machine's GitHub login under a Full `owner/name` or `owner/*` grant. A wildcard `*` is insufficient. For other direct merges, record the merge command the user typed, as **Merging** in the PR guide says; without one, ask the merge card.
- **Decide alone.** Decide every proof gap and design choice yourself, and record it with `hedge decision record --mark 🤖`. During autonomous work, ask the user only for the merge cards above, the review-cap handback below, or the broadcast card below.
- Use the closing read only under **Review decisions**. If the PR is still held at the review cap, leave it open and ask the user how to proceed. Never solicit a gate or review override.
- **Brief, shaping, grilling, and prototypes.** Ask the user nothing here. Run **Brief** in `build` when installed. You sign the brief, answer each round and accept or reject prototypes. Record decisions and the dated go as yours on the issue, map or thread. Close each prototype ticket and open your final report with the brief and decisions.

## The council

Check the request, prior decisions and existing contracts first, and decide inside them yourself.

Ask `council` once before you choose between alternatives that materially change scope, user outcomes, access, risk, ownership, contracts or rollback, before a one-way door, for a critical PR's gaps or merge, or when the user asks for it. Then decide and record your reason. Its advice grants no permission and lifts no stop.

## What still stops a part

The following blockers stop only the affected part. Finish independent work. Keep watching only if a specific event lets you resume alone, such as a requested review. Otherwise follow **Hand back to me** in `~/.agents/guides/t3.md` in the final report, even when no card is allowed. Report the blocker without asking for an override.

- a guard or policy refusal: never route around it;
- a destructive action the user did not ask for, such as deleting data;
- a secret or a sign-in only the user has;
- a broadcast that asks people to approve a pull request, such as the approval bot's broadcast to a review channel. Your mode, a grant, or a lane's prompt never sends one. Only the user's yes to it for that pull request on your question tool in this thread does. Ask that card only for a critical, time-sensitive pull request, and recommend no broadcast;
- a required approval that GitHub enforces, such as branch protection or a code owner review. Never use `--admin` or another bypass.
- a `hedge proof gate` that still fails after the council's answer and your reverts, cuts, and known issues, including a spent review cap.

## When the user steps in

Once a part stops or parks and the user replies with a decision or go-ahead, such as "continue", another review round, or "ship it", stay in mode full. Never ask the user to switch to mode auto or mode supervised to record their override.

- **Another review round.** Never ask for a round yourself. When the user typed a full request, such as "run one more round for <owner/repo>#<n>", run `hedge proof review --override` with it at once and ask no card. When they ask for another read past the cap in other words, confirm it with your question tool using the procedure in `hedge proof review --help`. Only when they choose `"Run one more round"`, run the command again with `--override` quoting the date and their full option label, and continue in mode full.
- **Merge past a failing gate.** When the user directs you to merge a parked pull request whose `hedge proof gate` still fails (for example, saying "ship it" with an open blocker or unread head), confirm it with your question tool naming the pull request, its full 40-character head SHA, and the literal word `gate-override`, with options `"Override the gate"` and `"Keep the gate closed"`. Record their answer with `hedge decision record --mark 👤 --class merge --kind gate-override --pr <owner/repo#n> --condition '<full head sha>: <reason>'`, then merge and watch the rollout in mode full. No separate merge card is needed when mode full already covers the merge above.

## Final report

Send one short report when all the work is done: what changed for the user, each pull request with its rollout state, and what needs the user, such as a parked part, an accepted gap or a known issue. The decision ledger holds the rest.

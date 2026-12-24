# Waits

How a T3 thread waits, and who owns a pull request. **Questions** and **Hand back to me** are in `~/.agents/guides/t3.md`.

## Thread states

- **Working**: a turn runs, or the thread waits on something that wakes it without me, such as a pull request watch, a child task, a thread wait, or a background command.
- **My move**: a card needs my answer, T3 shows **Needs you** for a task, or the turn ended with no active wait. It is in my inbox.
- **Settled**: the thread owns no open pull request and asks nothing. It may wait on its own scheduled check.
- **Snoozed**: hidden until a date, with its pull requests and questions. Snooze a thread only when I ask for it, never to hide a wait.

## Waiting on an event

Keep the thread Working only when the event you await can wake you and let you continue without me. Otherwise follow **Waiting on me**: an unrelated watch can hide even a reply marked ❓.

Before an owning thread waits, read every page of `list_thread_pull_requests`. Check each open PR you own within this turn's scope, starting at the bottom of each stack. Respect explicit holds. A scheduled check for one PR covers only that PR.

1. Do the work you can now on each independent PR. Check GitHub approval at the current head, the PR's review budget and the proof judge's verdict separately.
2. For each blocked PR, name the next step and the event that lets you take that step. Verify that it wakes this thread. When another PR must land first, watching the dependent PR alone misses that merge.
3. Before waiting for review, verify a running review or a review request on the current head. If neither exists, follow the repository's review route. Check any team message separately from GitHub: who owns it, and whether it went out. Report a missing one to its owner instead of asking the team again.

If one PR needs me or no event can unblock it, follow **Waiting on me** even when another PR has a working watch. A refused card leaves no pending question for that action. Report the refusal and keep that action blocked.

- **A pull request**: call `watch_pull_request`.
  - With `until: "merged"`, T3 wakes the thread on failed checks, passed required checks, new comments or reviews, conflicts, and once on the merge or close, but not for a merge or close the thread made itself through the CLI. Use it when you act on the pull request yourself, such as a merge after approval.
  - Use `until: "checks"` only for a handoff after checks, when this is the last wait.
  - T3 announces passed checks once per commit. A rerun at the same commit, such as after a description edit, passes in silence. Wait for that rerun as for **A command**.
- **A child task**: its completion wakes you. Do not poll it.
- **Another thread**: call `t3_thread_wait`. When it returns a finished run, act on it in the same turn. When it times out with `next`, end the turn. Without `next`, read its status, and call it again while the thread runs. When the thread needs input, answer it or follow **Waiting on me**.
- **A command**, such as a deploy or CI run: wait in one call that blocks until it ends. When it outlasts the shell's foreground limit, run it in the background and pass its task id to `t3_background_wait`. Without that tool, as on Codex, wait on one shell session in blocking calls that each end within the limit.

## Waiting on its own schedule

For a post-deploy check or a timed re-check in a thread that owns no open pull request and needs nothing from me now, bind a `schedule_task` to the thread and check that it has a next run. Then settle the thread with `t3_thread_organize`. A clean check settles it again; a problem or a question keeps it in my inbox. After a merge, the `rollout` skill's **Settle between checks** says what each check reads.

## On each wake

Read the live state first: a wake can name an old head. Then do what you can alone, such as fixing CI, answering review-bot threads, or running the gate. When the next move is mine, follow **Waiting on me**.

## Waiting on me

When you need me, or T3 cannot detect the event, such as a reply by email, follow **Hand back to me** in `~/.agents/guides/t3.md` in the same turn, including for a blocker without a question. Keep one pending question card per thread. A new card reaches me even if I snoozed the thread; a card already open when I snoozed it stays hidden until the snooze ends.

A thread whose title starts with a mark in `orchestration.proseTitles` asks in prose: write the questions, numbered, in your last message.

## Owning thread

Each pull request you open for me, including each stack layer, has one **owning thread**. It keeps the link until merge, close or transfer. It handles comments, CI and conflicts as `babysit-pr` says and starts the merge once it is ready and I gave the merge word.

- In a map or loop whose lanes run as `delegate_task` subthreads, the conductor or coordinator owns the pull requests.
- Ask Hedge's question as it prints it, with the PR as `owner/repo#n`, a Markdown link or its URL, and put context before it, never in it. Record my answer with the command the card names, and never ask me again. When I type the option's words right after a message whose last line is Hedge's question, with no other question mark in your turn, that is my answer too: record it the same way. A typed reply counts nowhere else, so ask the card when you are unsure.
- My "Merge" answer on a merge card is my merge word in the thread that asked it, for that pull request at that head. That thread merges or enqueues it in the same turn, as soon as `hedge proof gate` passes at that head, except in a repository that skips the gate. It never hands the word to another thread. A new head voids it.
- Hand each open pull request over before the thread settles, archives, or moves, to a thread on the same machine: `hedge pr handover` finds the new thread only in this machine's T3. Keep your watch until the transfer is done.
  1. Ask the thread that takes it over to link it with `link_pull_request` and watch it with `watch_pull_request`.
  2. Check with `list_thread_pull_requests` that the new thread links and watches it.
  3. Run `hedge pr handover --pr <url> --to <thread id>`, then settle the old thread.

## What Hedge checks

These hooks are a safety net: follow this guide whether or not one fires. Each refusal says what to do next.

- When a turn ends, Hedge sends it back once for a decision asked in prose in a thread hidden from my inbox, for a background command that nothing waits on, and for a last line with ⏳ or 🔕 when nothing wakes the thread.
- Hedge denies the question tool in a thread that asks in prose.
- Hedge refuses to settle or archive a thread that owns an open pull request no other open thread links, and to settle or snooze a thread I pinned.

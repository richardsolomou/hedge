# Changelog

Every notable change to Hedge. The [curated changelog](https://posthog.github.io/hedge/changelog/) shows the biggest ones.
Entries follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), newest first: a `## [YYYY-MM-DD]` window for each curated release, and `## [vX.Y.Z] - YYYY-MM-DD` for each release tag.
Under each `### ` heading of a release, a line gives the date, the pull request, and the commit that brought the heading to `main`.

## [Unreleased]

### Clearer review and shell guard refusals

- Before the first read, run `hedge proof level --prerequisites` to see owed
  proofs, the risk callout, and when production hunks need a mutation sweep.
  The sweep refusal counts verdict lines that did not parse for one swept path.
- Full mode leaves a pull request open when review cannot continue at the
  cap. The user can decide how to proceed from the existing pull request.
- A denied shell call says that no part ran, and T3 merge refusals name missing
  or invalid target fields.

### A typed `mode full` or `merge` counts without a card

- `hedge mode set` now takes the user's own message when it is only the
  switch, such as "mode full", "switch to full mode", "switch mode to full" or
  `$mode-full`, the same for auto and supervised. It covers that thread and
  the lanes it starts. `--for`, `--repo` and a thread that Slack started still
  need the card.
- `hedge decision record --class merge` now takes the user's own message when
  it is only a merge command: "merge", "ship it", "ship em", or "merge" or
  "ship" with PRs. "ok," or "looks good," may open it and "when happy" or
  "once green" may end it.
- Without a PR it means the PRs that the agent's last message names and that
  were open when the user typed. "merge" needs one, or one on the last line;
  "ship em" covers all of them. The merge hook then lets that thread merge
  them, also at a later head once the gate passes there, and dream PRs too.
- The merge card stays for a proof gap the agent accepted, a newer "Keep it
  open", a thread that Slack started, and a PR that this machine's GitHub
  login did not open, unless the message names it. In a repository that skips
  the gate, such a PR counts only at the head it was recorded at.
- A command ends when the PR closes, and before it is recorded also when the
  user says something else, typed or on a card. A queued message counts from
  the time the user typed it.
- The guides, the mode skills, the merge hook and the gate now tell agents to
  record a typed command and ask no card.

### A typed request runs one more review round

- `hedge proof review --override` now also takes the user's own message when it
  is only a request such as "run one more round for owner/repo#12", "please run
  another review round on #12" or the PR's URL. Before, only an answer on the
  round card counted. It works in every mode, needs no question before it, and
  counts once, typed after the PR's last finished round.
- It counts only when the user typed it in this thread on this machine, with
  nothing attached, in a thread that Slack did not start. `#12` alone counts
  only for the checkout's own repository as Git reads it, never as `--repo`
  names it. When this thread or the one `--thread` names runs mode auto or
  mode full, it does not count after the agent's round question anywhere in
  its messages since the user's previous message typed there. It never
  answers a merge, a gap, a level or a mode.
- The mode skills, the pull request guide and the cap refusals now say: when
  the user typed such a request, run `hedge proof review --override` with it at
  once and ask no card.

### A gate pass survives decisions about other pull requests

- `hedge proof gate` now shares its pass when another thread records a
  decision, a void or a reversal about another pull request while the gate
  runs. Before, any such line threw the pass away with "the decision ledger
  changed while the gate ran". A line about the same pull request, a mode
  grant, or a line Hedge cannot read still makes you run the gate again.

### A merged PR keeps its proof receipt

- `hedge proof receipt`, with or without `--body-only`, `--github` or
  `--walkthrough`, exits 2 and writes nothing on a merged pull request until
  `hedge proof gate --landed` passes at that commit. Before, a run on a machine
  without the proof replaced the receipt with one that said no gate had run.
- To read the proof, `hedge proof path` prints the directory of the evidence.

### `hedge lessons` finds pull requests in every ticket comment

- `hedge lessons` reads `PR:` lines from every comment on a map's tickets, not
  only lane records, and accepts text after the URL and a space. It still warns
  about a `PR:` line it cannot read.
- When a closed `implement` ticket names no pull request, the report says
  `partly checked` instead of `none`, and lists the tickets it did not check.

### T3 shows when a task needs you

- When a sign-in needs you, agents with T3's action flag can mark the
  running task **Needs you**. Finish signing in and the thread resumes.
  On the local machine, Hedge shows the action in open activity and
  skips the extra question reminder. Agents without the flag ask you to
  reply when done.

### Codex can hear audio with GPT-6.3 Astra

- The hub now pins CLIProxyAPI 8.1.24. The older 8.1.11 removed `audio` from
  the model list it gives Codex, so Codex replaced each sound with a note that
  the model has no audio input.
- After `hedge update` on the hub, start a new Codex thread on GPT-6.3 Astra
  to use sounds.
- Codex 0.144 and older cannot read the new model list and show only their
  built-in models. `codex --version` prints yours. Hedge keeps the Codex it
  installed up to date.

### Signed releases, one machine at a time

- `hedge update --channel stable` moves a machine to signed releases. It checks
  the signature, the tag and the commit before it moves the engine. `--channel
  nightly` follows signed nightlies. Without the option, nothing changes.
- A `v*` tag starts a stable release, which waits for an approval in Slack.
  Releases stay turned off until the first one is ready.

### Coding standards leave more to the agent

- Agents may write a short comment for a reason the code cannot show.
- Tests through the entry point a caller uses are a preference. Reviewers no
  longer list tests to rewrite in a `TESTS:` block. They note a test that
  cannot catch a real bug as a minor, which needs no answer. Hedge still reads
  the block in reviews that already have one.
- Panel reviewers count style only when it breaks a rule of the repository.
- `hedge decisions` prints only the decisions table, without the
  "Involvement" line.
- The pull request guide no longer asks for test-first work. Each behavior
  change still needs a test that fails without it.

### Anti-Overengineering context, `fresh-eyes` routing, and `gpt-6.3-astra` pricing

- The Anti-Overengineering review lens now receives the pull request context
  (description, approach, owed proofs, and evidence) and grades substantial
  cuts (a new layer, a duplicate subsystem, an unused contract, or 25 or more
  lines of speculative code) as `major` so the gate requires an answer without
  unlocking a numbered review round.
- Panel briefs now strip the `<!-- merge-risk -->` callout from the pull
  request description before sending it to lenses.
- Same-family panel lenses (`fresh-eyes` and `:same`) now prefer an optional
  `fresh-eyes` model row matching the author's family before falling back to
  the review rows.
- `hedge cost report` now includes list-price weights for `gpt-6.3-astra`.

### A conflict merge after a revert gets its free read

- A final read of a base merge that resolved a conflict spends no review
  budget. Hedge now also grants it when you reverted unread or reviewed
  commits before the merge, as long as the gate carries a finished read to the
  commit below it. Past the gate's carry limits the read counts. The gate still
  fails until that read is done.
- When that carry stops before it reaches a finished read, the refusal at the
  cap now names the commit where it stops.

### A wait on CI that T3 will not announce

- T3 tells a thread about passed checks once per commit. A rerun at the same
  commit, such as after an edit of the pull request description, passes in
  silence. A thread that ended its turn to wait on that rerun stayed idle,
  though its checks were green.
- With the question guard on, Hedge now sends such a turn back once and names
  the command that waits for the checks. A wait on a review, a merge or a
  first run of the checks ends the turn as before.

### Hedge counts the user's answer once

- A merge, gap, round or level card counts when its question is the question
  Hedge printed. The PR can be `owner/repo#n`, a Markdown link or its URL.
  Case, spaces and the last punctuation mark do not matter. Put context in
  the message before the card or in the option descriptions, not in the
  question. The merge hook's check before the card and the recorder use the
  same rule.
- A merge answer recorded without `--condition '<head>: merge card'` now
  takes the head from the card. Before, it saved a plain merge decision that
  the merge hook never counted, and the hook asked the user again. The
  hook still requires the saved condition, including for older decisions.
- When only the user's gaps hold the gate, `hedge proof gate` prints one
  card, "Merge <PR> at <head>? It accepts the <kind> (<record>) gap.",
  and the gap reasons for the message before it. "Merge" approves that
  head and the listed gap records. If a gap changes while the card is open,
  Hedge asks again for the replacement. If the ledger write fails, Hedge
  withholds the card until the gate can share the records.
  When an agent's accepted gap still holds the merge, the card also
  names it, as the merge hook does. The gate records the card's gaps, and
  the merge hook takes the card only while those gaps alone hold the gate.
  A "Keep it open" answered later by time withdraws the card's gaps, as it
  holds the merge.
- Without gitleaks, the local test run skips the privacy scan tests and
  prints why. CI installs gitleaks and runs them.
- After a gate pass, the merge hook refuses a merge card that accepts a gap.
  A `--landed` gate prints no card with the gaps. The recorder reads the
  newest gate at the head by its time, not the last row written.

### Worktrees that Rust builds kept on disk

- A Rust build can rewrite `Cargo.lock`. Hedge counted that as uncommitted
  work, so it kept the worktree of a settled thread for good, and a full disk
  then refused new scheduled runs.
- The automatic clean-up now treats a changed `Cargo.lock` like a changed
  pnpm or Bun lockfile. A worktree with any other change stays.
- Before it removes a worktree with a changed lockfile, Hedge keeps a copy in
  Git. The clean-up log names the refs for `git stash apply`.

### A review round finishes after its worktree is gone

- `hedge proof review --wait` finished no round whose worktree was removed
  after the round started: Git failed with `ENOENT` in the gone directory.
  When the recorded checkout is gone and every lens is done, the panel now
  runs its anchor check in the checkout of the command that waits. A
  lens that `--wait` restarts still runs only in the recorded checkout.

### The mutation sweep can leave dev-only paths to the live-run

- The new setting `pull-requests.sweepExcludedPaths` takes `owner/name=glob`
  pairs, such as `example/app=scripts/**`. For a critical or one-way-door
  pull request in that repository, a changed hunk in a matching path needs no
  killed mutant before the first final read, while the pull request owes a
  live-run.
- The refusal lists such hunks as "Hunks covered by live-run (excluded path)",
  and the gate, the judge and both receipts name them on the live-run. Where
  the changed hunks cannot be read, the live-run says so instead.
- While the pull request owes no live-run, such a hunk needs the sweep like
  any other. With no entry for a repository, nothing changes.

### A one-time check that found no room still runs

- A one-time scheduled task whose checkout setup stops with exit code 75, as
  `hedge disk --start` does below its floor, no longer goes missing. T3 marks
  such a task as failed and never runs it again. With provider recovery on,
  `hedge recover` starts it once the machine has room for new threads.
- Hedge starts one check per sweep, tries each at most four times, and starts
  none more than 24 hours after its planned time. It never starts a paused or
  deleted task, a repeating task, a task that ran again since, or a thread
  that is settled, snoozed, archived or stopped.
- After an hour without a start, one alert thread names the check, its
  planned time and the disk space.
- Hedge looks again right before each start and before that alert, so it
  neither starts nor reports a check that you ran, paused or settled meanwhile.

### Base turns on Guards

- A new setup turns on Guards with the rest of Base: the shell guards and
  three-day minimum age for versions Bun and pnpm select. A lockfile can
  still install a newer version it already pins. The merge gate and the other guards stay off until you turn them on. Add
  `--remove guards` to leave the pack off.
- `--preset starter` and `--preset everyday` turn on Guards too.
- A profile that answered the pack question before gets one more question,
  about Guards alone. It is not asked about Memory or another part again.
  Declining keeps Guards off.

### The decision ledger moves from the hub to the profile repo

- With a hub, the decision ledger is now `decisions.jsonl` on the
  `hedge-decisions` branch of the private profile repo. A machine reads and
  writes it through GitHub, not over SSH to the hub, so a node that cannot
  reach the hub still records decisions and runs proof reviews.
- A read fetches the branch when this machine's copy is more than 30 seconds
  old. When GitHub cannot be reached, it reads the last copy and says how old
  it is. It fails closed when there was never a fetch or the copy is more
  than a day old.
- A write goes to a queue on the machine first, then Hedge pushes it. When
  the push fails, Hedge says the line is saved here but not shared.
  `hedge decision sync` shares the queue, and a job runs it every five
  minutes on each machine.
- The merge hook fetches the branch and shares this machine's queue before
  each merge. It refuses the merge when the fetch or the push fails.
- `hedge proof gate` judges on a fresh fetch and shares its pass before it
  exits 0. It does not share the pass when the ledger changed while it ran.
- On the hub, `hedge apply` runs `hedge decision migrate`. It copies the
  hub's file to the branch and fences the old path, so an older engine fails
  closed and does not write to the old file.

### An older profile gets one question about the new packs

- A profile from before the pack groups gets one question: turn on the
  Base parts it lacks, and, as its own answer, Memory with its two sync
  timers and the repo they sync. `hedge update` in a terminal asks at once.
  Otherwise the next agent session says it waits, and the agent asks in a
  thread you write in.
- Answer with `hedge packs --upgrade accept --memory yes|no`, or
  `hedge packs --upgrade decline`, which keeps every pack, Security
  included. Hedge asks again only when the pack catalog changes.
- No upgrade turns on a scheduled agent run.

### Packs come in groups

- Setup, the site, and `hedge packs` offer packs in groups from one
  catalog, `src/catalog.json`: Base, PostHog, Hub, and Compute. Setup asks
  "Recommended" or "One by one". Recommended turns on Quality gates,
  Orchestration, Communication, and Memory.
- `hedge packs --add compute` takes a group by its name.
- The Starter, Everyday, and Everything presets and `presets.json` are gone
  from setup, the guide, and the site. `hedge setup --preset` still takes
  the three names, so a command copied before keeps working.
- The Security pack is hidden. A profile that lists it keeps it.
- A new profile records the catalog revision it started from.

### `hedge page` runs on every machine

- `hedge page` and `hedge page setup` run on the machine where you type
  them, so a page goes out also when the hub is down or SSH cannot reach it.
- A node, or a Mac on a profile with a hub, that holds no valid alert source
  copies the hub's at its next `hedge apply`. It saves the copy only when the
  whole source is valid. A failed copy keeps what the machine has, and its
  finding names only why.
- The copy runs the new internal `hedge hub-secret` on the hub. It refuses to
  print to a terminal, and the secret guard refuses an agent call of it.
- A pack names such a secret with `hedge.hubSecret({ name, when, check })`.

### Steering from Slack repeats less text

- A follow-up from Slack to a T3 thread now carries your message, its new
  reply token, and the files to write. It no longer repeats the Slack rules:
  the thread has them from its first prompt and from the `slack-reply`
  skill.
- Send to Hedge thread sends a Slack thread to a T3 thread once. A later
  send from the same Slack thread to the same T3 thread carries only the
  replies after the last reply it sent in full.
- Send to Hedge thread now sends an unedited message that you wrote yourself
  as your words, not as fenced data. An edited message stays data, because
  Slack does not say who edited it. So does a message that an app or a bot
  posted under your member ID, and every message that someone else wrote.

### Hedge asks once whether to share anonymous usage with the Hedge team

- `hedge setup` on a hub or a single machine asks whether to share anonymous
  usage with the Hedge team. Pressing ↵ skips it, and Hedge shares nothing.
  `--share-usage on` or `--share-usage off` answers it in a chat or a run
  without a person. A node beside the hub never asks and never sends.
- With sharing on, Hedge sends `hedge setup started`, `hedge setup finished`,
  `hedge setup failed`, and one `hedge heartbeat` a day under a random
  install ID. [docs/usage-data.md](docs/usage-data.md) lists every event and
  field.
- `hedge share-usage on` and `hedge share-usage off` change the answer. Off
  deletes the events that wait. `DO_NOT_TRACK` turns sharing off.
- A profile set up before this release asks once, in the first new agent
  session, and the agent runs the command the person picks.
- The new Usage heartbeat workflow of the Base pack, on by default, sends the
  heartbeat at night. It sends nothing until the person says yes.
- Job launchers now set `HEDGE_JOB=1`, so a scheduled `hedge` command does
  not count as someone using Hedge. Services restart once to pick it up.

### Auto and Full check a blocker fix at the review cap

- Auto and Full share one closing read per PR. It can check a blocker from
  the last read or an unresolved review bot finding on the last clean head.
  Commit the fix and regression test on the original branch, then run
  `hedge proof review --scope final --base <last-reviewed-sha>` before pushing.
- Two independent reviewers must verify the blocker, test and whole patch.
  A missing answer can retry on the same commit with unchanged evidence.
  A refusal spends the attempt. Auto holds the PR and reports the blocker.
  Full closes the PR and files a follow-up to reopen it. Supervised keeps
  its current rules.

### `scripts/proof-eval.ts` grades each blocking item with a model

- A grader model, named by `HEDGE_EVAL_GRADER_MODEL`, now scores each read.
  It gets the case's labels and the read's blocking items. It grades each
  item `hit <must-find id>`, `false <must-not-raise id>`, `false clean`, or
  `other <defect>`. A must-find item is found when an item is graded a hit on
  it, whatever line the item cites. Each false grade is a false block, and
  each `other` grade is listed under the case's `other`.
- The grader is blind. Each item reaches it in one form, with no severity,
  anchor, prompt name, or verify answer format. A reopened fix reads "An
  earlier fix does not hold". It runs with the reader's isolation, and its
  tokens count apart, as `graderTokens`.
- Only blocking items are graded, as the verify flow stores them: a reopened
  minor or test fix and a minor, nit or `TESTS:` item are never graded. A
  read with no blocking item asks no grader.
- A grade that skips an item, grades one twice, names an item or label that
  does not exist, names more than one label on one line, or grades
  `false clean` on a case that should block is asked once more, then fails
  the read. The case keeps the grader's raw answer under `grade`. A reader
  command in `HEDGE_PROOF_REVIEWER` never replaces the grader.
- `--rescore <report>` grades the answers of a saved report again, with no
  new read. It keeps the saved report's failed reads, `promptHash`, and
  `checkout`.
- Two labels with no `id` at the same place get their own names, such as
  `src/parse.ts:11#1` and `src/parse.ts:11#2`, so one hit finds only one of
  them. A case where two labels still share a name is refused when it loads.
- The file and line window scorer is gone. To score an old report again, run
  `--rescore` on it.

### `scripts/proof-eval.ts` scores a label at any of its places

- A `mustFind` or `mustNotRaise` label may list `places`, each a `file:line`.
  The grader sees each of them. The report names such a label by its `id`.
- A test pins the storage rule for both prompts: a final read's minor or
  `TESTS` item, and a verify read's reopened minor fix or test fix, never
  block.

### `scripts/proof-eval.ts` reads each case with no host state

- Each read runs with a throwaway `HOME`, an empty Git global config, and
  its own `CODEX_HOME`. That `config.toml` keeps only the host's model
  provider, with `$HOME` set to the real home. It has no hooks, no MCP
  servers, and no `notify`. The reader gets no `HEDGE_` variable except the
  proof read's own retry and reviewer settings, and no `XDG_` or `GIT_`
  variable. A Claude reader gets a throwaway `.claude/settings.json` with
  only the host's `apiKeyHelper` and `env`, with `$HOME` set to the real
  home and the same variables left out. A Claude reader that signs in by
  login, with no key helper, cannot sign in.
- When the case's commit has a Bun lockfile, the runner runs
  `bun install --frozen-lockfile` in the worktree before the read. It uses
  the host's Bun cache. A failed install fails the read and gives its cause.
- With `--checkout`, the runner refuses to run (exit 2) when a case's earlier
  reads name a commit that was made after the case's commit: a commit that
  is not its ancestor and has a later commit date. An older commit that a
  rebase left behind passes. The refusal names each case and commit.

### `scripts/proof-eval.ts --checkout` reads each case in a checkout at its commit

- `--checkout <folder>` names a Git checkout of the cases' repository. For
  each case the runner adds a throwaway worktree at the case's commit, runs
  the reader there, as a real read runs in the pull request's checkout, and
  removes the worktree after the read.
- A case whose commit the checkout lacks fails its read and names the commit.
  Without `--checkout` the reader gets the diff only, as before.

### `scripts/proof-eval.ts` scores the verify read, and fails more refusals

- `bun scripts/proof-eval.ts --prompt verify` builds the real verify prompt
  from the fixes answered in each case's last read. It scores what the
  verify read would store: a reopened fix blocks at the line of its finding,
  an anchored blocker blocks, and notes and unanchored blockers do not.
- A verify answer that the real parser cannot read fails the read with the
  parser's cause.
- An answer reads as a review only when each finding has a severity and
  each `TESTS:` item has a location, or when it lists nothing and says "No
  findings". A refusal under a heading, a listed refusal, and a `TESTS:` item
  with no location now fail the read, so they do not count as a clean case.

### Every read after round 1 is a verify read

- A read after round 1 gets the delta since the latest reviewed commit and the
  findings answered `fixed` since, with no lens, rubric or history. It closes
  or reopens each fix, and hunts for a bug that the delta's own added lines
  bring in.
- Its answer has three blocks: `VERIFY`, with one `closed` or `open` line per
  fix, `BLOCKERS`, and `NOTES`, which need no answer. A malformed answer is
  asked again once, then saved as `unreadable` with every fix open.
- A blocker needs an answer when its anchor quotes a line the delta adds or
  removes, however it cites its file. hedge reads every diff with `a/` and
  `b/` prefixes and no color, so `diff.noprefix` and `color.ui` in a
  checkout change nothing it reads.

### A team plan serves plain models until you add a personal subscription

- The proxy balancer reserves a Claude or Codex subscription on a team plan
  for `security/` models only while a personal subscription of the same
  provider works. Without one, the team plan stays in the shared pool, so
  plain models such as `gpt-*` keep a subscription. While the plan of
  another signed-in subscription of that provider is unknown, the team plan
  keeps its pool.
- Before, a hub whose only Codex subscription was a team plan served no plain
  Codex model, and Codex stopped on every machine that used the proxy.

### A change to the root CHANGELOG.md keeps the review

- A commit that changes only test files or the root `CHANGELOG.md` carries
  the last review, and the gate names it `changelog-only delta`. An exact
  revert of such a commit carries too, also when the last read covered it.
- A revert of a covered commit that changed any other file still breaks the
  carry. Other Markdown, such as a pack's skills, is not quiet.

### The Slack bridge refuses a canvas write that holds a hub secret

- `slack_create_canvas` and `slack_update_canvas` are refused when the
  call holds a value of the hub's Slack pairing, plain or encoded. On a hub
  with the Slack bridge, the MCP gateway's container reads only salted
  digests of those values, from `~/.local/share/hedge/secret-digests/`,
  read-only. No secret value enters the container.

### The proof judge fails only what holds a merge, and risk is a report on the merge card

- The judge's risk answer no longer fails the gate. The gate prints it as
  `judge risk: report: agrees` or `disagrees`, and the merge card shows it.
- The review question fails only on an open blocker, a `fixed` answer that
  the code at HEAD does not hold, or saved findings that read as the
  author's own notes. The quality question rates high only a bug, data loss
  or a security hole on a changed line that a user's input reaches.
- A stored judge run is scored again under this rule, so a run that failed
  only on risk passes and spends no judge budget.
- `hedge proof respond` takes a `known` answer at any read. A blocker is
  never known: answered known, it stays open.
- The judge is told each exact revert of a PR commit as a fact.

### The Slack router tells a person about each new pairing

- After each new pairing, the first one too, the bot sends the person a
  direct message that names the hub's label in quotes, as a name Hedge did
  not choose, and says how to undo a pairing they did not make. The sign-in
  page shows the label the same way. The router refuses a label with a
  quote, a control or format character, or a line or paragraph separator.
- When two hubs keep taking turns on one person's pairing, the bot tells the
  person once a day that a copy of their pairing may be in use, and to remove
  the app's authorization before they pair their trusted hub again.
- An operator revokes one person with `bun main.ts revoke <member ID>`: their
  hubs stop within a minute while the router's database answers, and everyone
  else's stay connected. Finish a
  rolling deploy before you rely on it.
- The router holds at most 3 registrations from one source, never ends a
  registration younger than 2 minutes to make room, and ends a person's
  other signed-in registrations when they finish a sign-in. It refuses a
  registration from a source that is no IP address.
- Deploy the router. Hubs need no update.

### The Slack router takes each signed Slack request once

- The router takes each Slack signature once while its 5 minutes last, on
  `/slack/events` and `/slack/interactions` alike. A signed request sent
  again to its own path gets 401 and changes nothing. Each path first checks
  that the body is its own kind and answers 400 to the other kind without
  taking the signature, so a copy sent to the wrong path cannot use up a
  real request. When the router
  answers 500 to an event on `/slack/events`, it forgets the signature, so
  Slack's retry is taken. A thread search whose signature the router already
  took gets an empty list of options instead of 401.
- `/slack/interactions` reads the body only as a form with exactly one field,
  `payload`, and answers 400 to any other body, such as a Slack event.
- Deploy the router. Hubs need no update.

### `scripts/proof-eval.ts` scores a review prompt on frozen cases

- `bun scripts/proof-eval.ts --prompt final` builds the real final-read
  prompt for each case in the folder `HEDGE_EVAL_FIXTURES` names, asks the
  reviewer that `HEDGE_PROOF_REVIEWER_MODEL` names, and parses its answer
  with the real findings parser.
- It scores by file and line, with no grader model: the share of must-find
  items a blocker or major finding hits, false blocks, the share of cases
  meant to come back clean that do, and tokens, under one prompt hash.
- It exits 1 when a read fails or misses a must-find item marked critical,
  so a prompt change that drops a known critical catch does not pass. The
  repository holds one synthetic case; real cases stay private.

### Slack prompts name you by member ID, and Send to Hedge thread refuses a changed message

- The prompt of a thread that a mark starts, and of a thread that Send to
  Hedge thread targets, names your Slack member ID. Only a message from that
  ID is yours, also when another person shows the same name.
- Another person's message sits in a fence of backticks or tildes that is
  longer than any run, within one line of the message, of characters other
  than letters and digits. Only the other fence mark also ends a run. When
  the fence would make a mark's prompt too long for T3, Hedge cuts the
  message and says to read the rest with `slack_read_thread`.
- A reaction on another person's message gives the new thread the first
  title `Slack: reaction in <channel ID>`, never that person's words. The
  thread link under a reply drops format characters, such as a
  right-to-left override.
- Send to Hedge thread sends nothing when the message changed after you
  chose it, also while the hub reads its thread, and tells you so. It sends
  nothing for a message it cannot check: one longer than the router keeps,
  or one an older Hedge saved without a digest. The prompt no longer calls the router trusted,
  and the message and its thread are only material for your instructions.

### The push guard says when a push past the review budget will not carry the last read

- Once a PR has spent its review budget, the shell guards run the gate's
  carry walk on the commit a push sends to the PR's branch. When the walk
  does not carry the last read, they refuse the push before CI runs, and
  name each commit that breaks the carry and why: a non-test file, a test
  that code imports and its importer, or a revert that is not exact.
- The refusal names the ways out: drop the commit, revert it exactly, or
  push anyway with `HEDGE_PUSH_UNREAD='<why>' git push …` on the push
  itself. A push within the budget, and a push that the walk carries, pass
  as before.
- A push in the same command as any other Git command, such as
  `git commit … && git push`, is refused while any PR of that repository is
  past its budget and its last read has not landed: run the push in a
  command of its own.
- A push with a merge since the last read goes unchecked, and the gate
  judges it, so the guard never remerges and runs no merge driver. It also
  runs no signature verifier. The guard lets the push go when Git fails.
- Each review round now records the PR's base branch. Rounds from an older
  Hedge name no base branch, and the guard skips their PRs.

### The first final read of a critical PR needs a mutation sweep

- On a PR whose merge-risk callout marks it critical in its Tier line or a
  one-way door, `hedge proof review --scope final` refuses the first final
  read until the PR has `mutation-sweep` evidence at HEAD. The refusal lists
  each changed production hunk that no killed mutant covers, and the command
  that saves the sweep.
- Save the sweep with `hedge proof run --kind mutation-sweep -- <command>`.
  The command prints one line per killed mutant:
  `killed <path>:<line> by <test>`, or `equivalent <path>:<line> because <why>`
  for a hunk that no mutant can change. A line covers the hunk of the diff
  from the merge base to HEAD that holds it. Only output that
  `hedge proof run` captured counts.
- Later final reads, and PRs that are neither critical nor a one-way door,
  need no sweep. `mutation-sweep` is no kind that `hedge proof require` owes,
  so the gate and its judge never ask for it.

### `hedge proof gate --preview-judge` reads the judge early

- `hedge proof gate --preview-judge` asks the gate's judge about the PR's
  head before the gate's other checks pass, such as right after review
  round 1, and prints its verdict and findings. The PR must record its
  owed proofs first, since the judge weighs them.
- The preview reads only a commit that is the PR's head on GitHub, and
  weighs accepted judge gaps and their conditions, as the gate does. It is
  unavailable while the decision ledger cannot be read, and its last line
  says `stale` when the PR's head moved while the judge ran.
- A preview never passes the gate, records nothing in the decision ledger,
  and spends none of the judge budget. It keeps its verdicts in
  `proof-preview/`, beside the proof tree, so no Hedge version reads them as
  proof. `hedge proof gate` runs the judge again once its other checks pass.

### Review-round cards stay with `hedge proof review`

- In modes auto and full, the question hook refuses a
  `Run one more review round?` card, since the agent decides each round
  within the caps of `hedge proof review --help`. The card goes out once
  the user's latest word in the thread is a message they typed, which is
  when they ask for another round. Mode supervised is unchanged. The hook
  reads the thread back only to the user's latest word.
- In every mode, the hook refuses a round card that does not start
  `Run one more review round? owner/repo#number:`, the form
  `hedge proof review --override` reads, before it reads the ledger.
- `hedge decision record` refuses the user's answer to a review-round
  card. For "Run one more round", it prints the
  `hedge proof review --override` command that takes the answer. For
  "Stop here", it says to run no read and to do what the refusal that led
  to the card says. Other words go back to the agent to act on.

### The gh guard sends issue body edits over REST

- `gh issue edit` with `--body` or `--body-file` changes the body over
  GitHub's GraphQL API, whose quota every agent on the account shares. The
  gh guard now refuses it and prints, as a template, the two REST calls
  that make the same edit: a `jq` call that writes the payload to a file of
  its own, and
  `gh api -X PATCH repos/<owner>/<repo>/issues/<number> --hostname <host> --input <payload file>`,
  once for each issue, with the issue's own host. A body given on the
  command line or from stdin goes to a body file first.
- Title, label, and assignee edits with `gh issue edit` pass as before, and
  so does a body edit with `--attach`, whose upload REST cannot make.

### `hedge decision gates` prints the gate rows of the decision ledger

_2026-12-08 · [#654](https://github.com/PostHog/hedge/pull/654) · [60da64a](https://github.com/PostHog/hedge/commit/60da64a850bc6a00460cc6ea71f18c770c580657)_

- `hedge decision gates [--since <ISO time>] [--json]` prints each gate row
  of the decision ledger on one line: `at`, `repository#pr`, `commit`,
  passed or failed, `landed`, and `machine`. It reads the ledger on the hub,
  or on the machine without one, the same way `hedge decision list` does,
  and writes nothing.
- `--since` keeps the rows whose `at` is at or after that UTC time, and
  refuses a time it cannot compare exactly, without repeating it. `--json`
  prints each row as one JSON line with every field it holds. A row without `landed` still prints, as `landed=unset`:
  rows from older builds, and the failed rows that `hedge proof level set`
  writes to end a gate pass.
- Count the `pull-requests.gateOnCandidate` trial with this command. The
  ledger guard still refuses an agent's own read of the ledger file over SSH.

### Shorter agent rules

- The rules every session loads are about a fifth shorter. Agents decide
  routine matters themselves and ask you only when a rule or the mode
  reserves the decision, or when your answer changes the outcome.
- A final reply ends with one line that names your next action. The fixed
  sentences, the summary block and the mode suffix are gone.
- In mode supervised, agents use the review level Hedge derives and ask
  only when they want another one.
- When you type "ship it" for a pull request, agents do not ask you again,
  unless it has turned critical, a person objects, or a proof gap came up
  that you have not seen. A pull request that a bot or another person
  opened needs your word by name, in every mode.
  The merge hook cannot read a typed "ship it" yet, so it can still make the
  agent ask you on a card.
- In mode auto, agents no longer build an explainer before every merge card.
  In mode full, the council gives one round of advice without scores, and the
  final report is short.
- Commands and procedures live in the guides, which agents open when the
  work needs them.

## [2026-12-08]

Visual highlights: [posthog.github.io/hedge/changelog/#2026-12-08](https://posthog.github.io/hedge/changelog/#2026-12-08).

### Slack pairing takes a pairing code to copy and paste

_2026-12-08 · [#648](https://github.com/PostHog/hedge/pull/648) · [6ff7f6b](https://github.com/PostHog/hedge/commit/6ff7f6bfc4d44a8ba4bbd5d90ba40b295ee5395c)_

- The Slack sign-in page shows one pairing code in place of six words:
  `hsp_` and 32 base64url characters with 192 random bits. Copy it and paste
  it into the secret card or the `hedge slack-trigger pair` prompt. The code
  keeps its case, and Hedge removes spaces and line breaks around it.
- The router compares the code in constant time. The hub sends the router
  only text that has the shape of a pairing code, so a pasted key or token
  without `hsp_` never leaves the hub.
- Deploy the updated router first, then run `hedge update` on each hub. A
  hub that is already paired stays connected. When a new hub gets six words
  from an older router's page, it says to ask the router's operator to
  update the router.
- A hub with an older Hedge asks for six words and refuses the new code. Run
  `hedge update` on the hub, then pair again. The pair prompt of the Home tab
  and the `/slack/` page now asks the agent to do this first.

### Mode full accepts user-confirmed overrides without switching modes

_2026-12-08 · [#647](https://github.com/PostHog/hedge/pull/647) · [d9138af](https://github.com/PostHog/hedge/commit/d9138af860345c1143c842ee438ddf307fa3982e)_

- Mode full now accepts the user's confirmed review-round `--override` and
  `gate-override` decisions once the user steps in on a stopped or parked
  part, without switching modes or consuming a confirmation read. Autonomous
  mode-full work still never solicits either override.

### Every member of the router's Slack workspace may pair with the shared Slack app

_2026-12-08 · [#645](https://github.com/PostHog/hedge/pull/645) · [42c88d0](https://github.com/PostHog/hedge/commit/42c88d086d8d0b5858306413c829f833d0d7a6ff)_

- The Slack router no longer keeps a list of Slack users. Every member of
  `HEDGE_ROUTER_ALLOWED_TEAM` may pair, see the Home tab, and get the intro
  when they mention the app. The router ignores `HEDGE_ROUTER_ALLOWED_USERS`,
  so remove it from the deployment when you like.
- The router still refuses a Slack account of another workspace, and a hub
  whose credential names another workspace gets `re-pair`.
- A mention in a Slack Connect channel, or one Slack did not flag, that does
  not name the router's workspace as the sender's team gets no intro, and the
  router reads no settings for it.
- Upgrade and offboarding note: removing `HEDGE_ROUTER_ALLOWED_USERS` removes
  per-user reconnect revocation. Rotate `HEDGE_ROUTER_CREDENTIAL_KEY` before
  upgrading any deployment that used the old list to revoke access, or when
  offboarding someone whose hub must stop immediately.

### `hedge proof gate` prints the exact merge question

_2026-12-07 · [#621](https://github.com/PostHog/hedge/pull/621) · [0e32a4c](https://github.com/PostHog/hedge/commit/0e32a4cd349227b989bb87af7106aafd7c84958a)_

- On a pass, `hedge proof gate` prints a `merge question (thread <id>):`
  line after the `merge card:` line. It holds the exact question that the
  merge card hook takes, with each held decision named, so an agent copies
  it and does not write its own.
- It prints the question when the merge needs the person's word: for a gap
  an agent accepted, in mode supervised or auto, for a dream PR, and for the
  person's "Keep it open", in mode full too. A thread granted mode full
  itself gets no question.
- A stacked PR whose lower layer holds a gap gets a line that says to ask
  and record that card first. A question longer than T3 keeps gets a line
  that says why it waits.
- A "Keep it open" whose time the merge hook cannot read gets a line that
  says to fix that time in the ledger first, since no answer lifts it.
- The question reads the ledger that the gate judged plus the pass it just
  recorded. It makes no hub read after the pass and does not read
  `settings.json`, so a lower layer needs a gate pass even in a repository
  that `guards.merge-gate-exempt` lists. The merge hook still reads the live
  ledger and honors that setting at merge time.
- A failed GitHub read, or no answer within 8 seconds, prints
  `merge question: unavailable (<why>)` and stops the read. The pass and
  exit 0 stay as they are.

### `hedge proof gate` reads the PR once and says when GitHub's quota resets

_2026-12-07 · [#620](https://github.com/PostHog/hedge/pull/620) · [42776c9](https://github.com/PostHog/hedge/commit/42776c9d75e5027d1da3cfc0c5554e780b7a5c50)_

- A gate run reads the PR from GitHub once up front and shares that read
  with its carry checks, CI, and the judge. It still reads the PR again
  after CI and after the judge.
- The gate fails, with exit 1, when the head, base branch, draft state,
  state, merge time, default branch, or `no-ci` label changes on GitHub
  while it reads CI or while the judge runs. Run the gate again.
- When a GitHub REST read fails on a spent rate limit, the error says when
  the limit resets, or that requests are available again. The exit stays 1.
- A gate that cannot read the PR forgets an earlier saved outcome at the
  same head, and a run that started earlier never replaces the saved
  outcome of a run that started later.

### The judge keeps its verdict when an optional check finishes passing

_2026-12-07 · [#619](https://github.com/PostHog/hedge/pull/619) · [ed05595](https://github.com/PostHog/hedge/commit/ed0559506b1373b288d490b8acb80948c3df292b)_

- The judge now reads CI without the count of optional checks that still
  run, and lists only the required checks, the optional checks that fail,
  and on a draft the passing checks that withhold a required check.
  An optional check that finishes passing no longer changes the judge's
  input, so `hedge proof gate` reuses the judge's verdict on the same head. A
  failing optional check still reaches the judge. The gate prints CI as
  before.
- The risk question fails a grade lower than the judge's, a two-way door
  where the judge finds a one-way door, a wrong Tier, a block without
  Verification or Rollback cost, or a worse verdict for either that the PR
  does not disclose. When the
  repository keeps a critical-path list, a risk block without a critical Tier
  still fails on a path on that list. Another category graded differently or
  left out of the block no longer fails the question on its own: the judge
  names it in its reason.

### A tripwire stops plain agent writes to Hedge's ledgers, also without the guards pack

_2026-12-07 · [#605](https://github.com/PostHog/hedge/pull/605) · [e3ff56a](https://github.com/PostHog/hedge/commit/e3ff56a73652daf1d418656e0b7e964c192e9d3b)_

- The Base pack refuses an agent's shell command or file edit that plainly
  writes the decision ledger, the saved mode reads, or the new approvals
  ledger of outside pack sources, also when the guards pack is off. Agents
  still read them with `cat`, `grep`, or `jq`. A call the guard cannot read
  is refused. It is a tripwire, as ADR 0002 names it: a wildcard, a shell
  variable, a script, or an archive can still get past it.
- The guards pack keeps only its own rule: an agent does not change a
  `guards.` setting.
- Claude Code and Codex now start Hedge's `PreToolUse` hooks for file edits
  too: `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, and Codex's
  `apply_patch`.
- The engine keeps the approvals ledger in
  `~/.local/state/hedge/approved-sources.jsonl`, on the hub when the profile
  has one. No command writes it yet.

### An agent pairs your hub with the shared Slack app

_2026-12-06 · [#584](https://github.com/PostHog/hedge/pull/584) · [10bf18a](https://github.com/PostHog/hedge/commit/10bf18a5c2a8417f86e2171fdd676c6195db3ece)_

- `hedge slack-trigger pair --agent` pairs the hub without a terminal. It
  writes one JSON line for each step, and reads the pairing code from a file
  it names, so it never goes into a command line, a log, or the chat. The
  Slack pack's new `slack-pair` skill tells an agent how to run it with a T3
  secret card.
- When the pairing fails, Hedge says the cause and the one next step. When
  the Slack sign-in fails, the router now names the cause to the hub as well,
  such as a Slack account that may not use the shared app.
- The router's sign-in page looks like Hedge, and says where to paste the
  pairing code: into the card your agent opened, or at the terminal prompt.
- A `pack.ts` pack can ship skills, like a `pack.json` pack.

### The hub reports cost per thread and per pull request

_2026-12-06 · [#535](https://github.com/PostHog/hedge/pull/535) · [1c60fc1](https://github.com/PostHog/hedge/commit/1c60fc1233a1f902129bdb7314954427f60c542d)_

- `hedge cost report [--day <UTC day>] [--json]` on the hub joins the day's
  request rows with the session rows of the hub and its devboxes, and saves
  `cost/daily/<day>.json`: tokens and pp per thread with its repository,
  skills, parent and pull requests; the requests it could not join; join
  coverage; drain gaps; and each subscription's rise, split by tokens weighted
  at list prices (a heuristic). `--last <days>` does the same for each of the
  days before today. A rebuild that gives a saved thread fewer tokens, or that
  lacks a saved thread's parent and pull requests because a T3 did not answer,
  keeps the saved report. A saved day is rebuilt only up to 2 days after it
  ends.
- `hedge cost prs [--since <UTC day>] [--json]` sums the daily thread rows per
  pull request, with the newest thread-to-pull-request links.
- With Own-account balancing on, the hub builds the day before each night.

### A profile save stops when another machine changed what the command read

_2026-12-06 · [#574](https://github.com/PostHog/hedge/pull/574) · [c58e7ae](https://github.com/PostHog/hedge/commit/c58e7ae856479efca341431c5f8b570d6ef3b8dd)_

- A command that saves the profile pulls first, and stops when the pull
  changed a key it saves. A command can now also name the profile it read
  and the keys and settings it decided on. The save then stops when the
  pulled profile differs from that profile in one of them, also when another
  pull on this machine took the change first. It saves nothing and says to
  run the command again. The save also stops when the pulled profile does
  not load, or when another machine removed it.
- `hedge packs --add memory` decides on the settings `memory.repo` and
  `context.repo` that it read to pick the memory repo, and on none that the
  command line sets. `hedge devbox remove` decides on `hub`. When its save
  fails after T3 Code here unlinked the host, it says so.
- `hedge devbox add` reads the hub from the profile after its save, so it
  tells the hub that another machine named while it ran. It saves nothing
  when the pulled profile does not load.
- A save finds the profile file again after its pull. When another machine
  renamed `fleet.json` to `hedge.json`, the save writes `hedge.json`, keeps
  what the other machine changed, such as `systems`, and does not make
  `fleet.json` again.

### A Mac beside a hub uses the hub's model proxy, with no fallback

_2026-12-06 · [#570](https://github.com/PostHog/hedge/pull/570) · [422ffe3](https://github.com/PostHog/hedge/commit/422ffe3d84e6e18b82ddfc96075686f35d85b7e7)_

- While own-account balancing is on, Claude Code and Codex on a Mac member
  go through the hub's model proxy. A Mac member is a Mac that the profile
  lists beside the hub it names, with `darwin` in `systems`. `hedge apply`
  writes the route whether or not the proxy answers, and never falls back
  to the Mac's own sign-in. With balancing off, no hub named, or a Mac the
  profile does not list that way, the Mac gets no proxy settings, and the
  next `hedge apply` removes Hedge's.
- The Mac's hub tunnel forwards port 8317 beside the gateway and the relay,
  over plain SSH and over a Coder tunnel it keeps, and stays while only the
  proxy needs it. The tunnel belongs to Hub links: while Hub links is off,
  the Mac has none, its agents stop, and the check `hub-tunnel-proxy` says
  to turn Hub links on.
- On the Mac, the key command is `hedge cli-proxy key claude` for Claude
  Code and `hedge cli-proxy key codex` for Codex. While the proxy does
  not answer, refuses the key, or the Mac has no key, it exits 1 with one
  line that says so and how to fix it, without the key, and the agent stops
  with that line. `hedge doctor` names the same through the checks
  `cli-proxy-mac` and `cli-proxy-mac-codex`.
- `hedge cli-proxy key` reads only the engine's packs, so it answers at once
  while another Hedge run holds a pack source's lock.
- The Claude check `cli-proxy-mac` fails while a provider switch that
  Claude Code reads as on sends Claude Code to another provider, and names
  each switch and where it is set: `CLAUDE_CODE_USE_BEDROCK`,
  `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`,
  `CLAUDE_CODE_USE_ANTHROPIC_AWS`, `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`,
  `CLAUDE_CODE_USE_MANTLE`, or `CLAUDE_CODE_USE_GATEWAY`, in the `env` of
  `~/.claude/settings.json` or in the environment Hedge runs in. A switch is
  on when its value, as text, is `1`, `true`, `yes`, or `on`, in any case.
  A switch in the settings outweighs the same switch in the environment.
- The checks `cli-proxy-mac` and `cli-proxy-mac-codex` fail while
  `CLAUDE_CONFIG_DIR` or `CODEX_HOME` is set in the environment Hedge runs
  in, with any value, since the agent can then read settings other than
  `~/.claude` or `~/.codex`, where Hedge sets the route.
- The Claude check also fails while `ANTHROPIC_API_KEY`,
  `ANTHROPIC_AUTH_TOKEN`, or `ANTHROPIC_UNIX_SOCKET` is set, since Claude
  Code uses it ahead of the key command. Both checks fail while
  `HTTP_PROXY`, `ALL_PROXY`, or their lowercase forms send 127.0.0.1 through
  another proxy, and the Claude checks also while `HTTPS_PROXY` or
  `https_proxy` does, since Claude Code sends its `http` requests through it:
  each of `NO_PROXY` and `no_proxy` that is set must name `127.0.0.1`. A `*` does not count, since Codex does not read it. The
  checks name each setting, never its value.
- The key command checks the agent that calls it. It refuses, without the
  key, while that agent's settings cannot be read, while the agent's
  settings folder is moved, while Claude Code's base URL, in its user
  settings or as Claude Code hands it to the key command, is not the proxy,
  while
  `ANTHROPIC_UNIX_SOCKET` is set for Claude Code, and while the agent's
  environment sends 127.0.0.1 through another proxy. In either agent it also
  refuses while a Claude setting or a Codex provider holds a copy of Hedge's
  key command with a base URL other than the proxy. The checks name the same
  refusal. The checks wait for the
  proxy as long as the key command does.
- The proxy checks and the key command read the proxy settings that the
  agent started with, not the loopback exception that Hedge adds for its
  own commands.
- `hedge hub-tunnel doctor` checks the tunnel, not the hub's model proxy.
  `hedge cli-proxy check` reports whether the proxy answers.
- A Mac fetches its key from the hub over SSH itself:
  `ssh -x -o ForwardAgent=no -o ClearAllForwardings=yes <hub> 'cat "$HOME/.config/hedge/cli-proxy.key"' | hedge cli-proxy connect`.
  The hub's `hedge cli-proxy doctor` prints it for each Mac member.
  `hedge cli-proxy disconnect` refuses on such a Mac.
- A pack item can say `"besideHub": true`: it lands only on a member that
  the profile lists beside the hub it names, a Mac only once recorded
  `darwin`, and never on the hub itself.
- While a pack source cannot be fetched, `hedge apply` still removes a part
  of Hedge's proxy route that left the plan, on every machine, unless the
  Hub pack itself is missing. Only the Hub pack may bring that route. Before,
  the outage kept it.
- The hub, the devboxes, and boxes keep their routes, checks, and fallback
  as before.

### A pack command with an engine command's name no longer stops Hedge

_2026-12-05 · [#561](https://github.com/PostHog/hedge/pull/561) · [52ef3f8](https://github.com/PostHog/hedge/commit/52ef3f806b56109a25ef71bf3516e573cc8ce901)_

- When a pack ships a command with the name of an engine command, such as
  `doctor` or `machine`, Hedge leaves out only that command. This is true for
  a file in `commands/` and for a command in `pack.ts`.
- `triage`, `refresh`, `import-fleet`, `retire-fleet`, `help` and `--help`
  are engine commands too. Before, a pack command with one of these names
  loaded but never ran.
- `hedge doctor` and `hedge apply` show a note that names the command and the
  pack. `hedge <name>` runs the engine's command.
- The other commands and items of the pack stay on. Your profile resolves
  again, so `hedge packs --remove <pack>` takes the pack out.

### A Mac beside a hub dials the hub over plain SSH

_2026-12-05 · [#555](https://github.com/PostHog/hedge/pull/555) · [a916833](https://github.com/PostHog/hedge/commit/a916833031a607a84ff2e700fd4c84f2430073bf)_

- The profile's `systems` records the system of each member, not only of
  the hub. A member without a record is Linux, so profiles from before
  work as they did.
- A Mac that the profile lists beside its hub, and records as `darwin`,
  reaches the MCP gateway and the hub HTTPS relay through a launchd agent
  that runs plain `ssh -L` to the hub. It needs no Coder CLI.
- A Mac that already has a Coder tunnel keeps it. To move it, run
  `hedge hub-tunnel remove`, then `hedge hub-tunnel install`.
- The hub's SSH tunnels, peer links, disk watch, Coder grants, cost and
  dream reads, and once-per-Hedge items leave out each Mac member.

### Mode full confirms its last fixes with up to 2 more reads

_2026-12-05 · [#548](https://github.com/PostHog/hedge/pull/548) · [eb0f531](https://github.com/PostHog/hedge/commit/eb0f531548f2769e436db541cd369ae74211c977)_

- At the agent ceiling, a thread in mode full may run up to 2 confirmation
  reads in all: `hedge proof review --scope final --agent` of a new HEAD that
  descends from the latest reviewed commit, each of the fixes since that read.
  They run only while `hedge proof gate` fails on nothing but "HEAD not
  reviewed", with pending CI allowed.
- A dropped confirmation read still counts, so a new HEAD does not refill
  them. The three-failing-reads cut still applies, and no full or fixes
  panel runs past the ceiling.
- A retry of a confirmation read with no findings checks mode full and the
  gate again before its reviewer starts. When HEAD no longer qualifies,
  Hedge refuses the retry, and the read still counts.
- The push guard names only a retry, with its scope, base, and phase, for
  an unfinished confirmation read, and lets a push through once its
  reviewer failed or a retry was refused, so the next HEAD can drop it.
- Only `hedge proof review` runs one: `review-start` and `review-finish`
  refuse it, and the gate counts no author's findings for one. With
  candidate gating on, HEAD needs its candidate mark.
- After them, revert or cut the unread commit, and list a finding a
  finished read left open under Known issues. Modes auto and supervised,
  the review levels, the merge gate, and the decision ledger do not change.

### Agents check plans and pull requests for overengineering

_2026-12-05 · [#543](https://github.com/PostHog/hedge/pull/543) · [7f12a4a](https://github.com/PostHog/hedge/commit/7f12a4a1630bf10d79c0b6f5d7b35de69c2e6084)_

- The new setting `pull-requests.antiOverengineering`, on by default, runs
  the Anti-Overengineering lens at more points. The `build` skill runs the
  plan pass on an issue or a map before the shape round. The plan pass is
  the spec pass of `qa-swarm`, which now takes a spec, an issue, or a map.
- `qa-swarm` runs a prune pass after the fixes of the last planned panel
  round. It cuts the guards, fallbacks, and edge-case checks that review
  fixes added without need, and a final read reviews the cuts.
- Triage rejects a finding whose trigger no caller produces under intended
  use. Guard, redaction, secret, untrusted-input, and send code are the
  exception, and loss of data never counts as such a case.
- With the setting `off`, `hedge proof review` leaves the
  `anti-overengineering` lens out of a level-high panel, and the skills skip
  the plan pass, the prune pass, the Edge cases rule, and the lens in the
  design pass. `hedge pr size` still exits 1 above 1.5 times the estimate,
  but no longer tells the agent to run the delete pass: the Size contract
  decides that.

### get.sh installs Hedge on every Mac

_2026-12-05 · [#532](https://github.com/PostHog/hedge/pull/532) · [9e440fb](https://github.com/PostHog/hedge/commit/9e440fb2c0220db253f2769e0a9bce482f79a4de)_

- The macOS stop and its preview switch are gone. On a Mac,
  `curl -fsSL https://raw.githubusercontent.com/PostHog/hedge/main/get.sh | sh`
  installs Hedge and runs `hedge setup`, as on Linux. `-- --dry-run` and
  every other flag for `hedge` after `--` work as on Linux.
- On a Mac that ran Fleet, `get.sh` keeps its stop: it stops and turns off
  Fleet's launchd jobs, installs nothing, and says that Hedge does not move
  an earlier Fleet on a Mac yet. It still leaves Hedge's own `dev.hedge.*`
  jobs alone. `fleet` on a Mac says the same. When it cannot list the
  launchd jobs or read `~/Library/LaunchAgents`, it cannot rule out Fleet,
  so it stops and installs nothing.
- On a Mac, `get.sh` never copies Fleet's setup, never stops Fleet's other
  pieces, never relinks Fleet's `~/.local/bin/fleet`, and never applies a
  Fleet copy that an earlier run left pending.
- On a Mac, `hedge update`, `hedge apply`, and `hedge refresh` name plain
  `get.sh` in their messages and no longer call Hedge on a Mac a preview. For
  a profile in a Fleet path, they say that Hedge does not move an earlier
  Fleet on a Mac yet, and name no `get.sh`.
- The setup guide's Mac path is no longer marked as a preview. Its Coder path
  no longer stops an earlier Fleet on the Mac: it leaves Fleet as it is.

### Skills point at `hedge` help instead of copying its rules

_2026-12-05 · [#536](https://github.com/PostHog/hedge/pull/536) · [1f0185a](https://github.com/PostHog/hedge/commit/1f0185a1f755d4159e4f3aafd6c451612a1863f6)_

- `qa-swarm`, `pr-description`, the mode skills and the PR guide no longer
  copy the review levels, read budgets, lane casting or gate checks. They
  point at `hedge proof review --help`, `hedge proof level` and
  `hedge proof gate --help`, which own those rules.
- The steps for machines without the `hedge` CLI are gone.
- A Live run or a UI walk drives the product with the repository's verify
  skill when it has one. Each proof's Done line still holds.
- The default `agent-skills` pin moves to `f6e69de`, where the design pass
  falls back to the strongest model with a gap when the Review lane is out,
  and the plan pass, the prune pass, and the edge-case triage rule arrive.

### Each machine maps its agent sessions to threads

_2026-12-04 · [#531](https://github.com/PostHog/hedge/pull/531) · [0920d2e](https://github.com/PostHog/hedge/commit/0920d2e00b1f15b72e266c96e1286107cd0d7e3a)_

- With Own-account balancing on, the hub and each devbox write one row for
  each Claude Code or Codex session start and prompt, and each skill
  Claude's Skill tool loads: the session
  id, its T3 thread, its repository as `owner/name`, and its branch. No path
  or prompt text is kept.
- `claude -p` helpers that Hedge starts get their own session id and row,
  and helpers keep the thread that started them.
- Dream's Codex analyst and checker write their own row with the session id
  Codex prints. On a machine with Hedge's unedited Codex proxy route they now
  use the proxy too, unless `CODEX_HOME` is set; before, they skipped your Codex
  config and reached the OpenAI API with no sign-in.
- `hedge cost sessions --since <time>` prints the rows with each thread's
  parent and linked pull requests from T3.

### The hub records what each request costs

_2026-12-04 · [#528](https://github.com/PostHog/hedge/pull/528) · [e9b5cc6](https://github.com/PostHog/hedge/commit/e9b5cc62d593138d2dbe4cc37c07583641843131)_

- With Own-account balancing on, the hub runs `hedge cost collect` every 5
  minutes. It keeps one row per usage record of a Claude or Codex request
  that went through the proxy: session, model, subscription, tokens, and
  the subscription's weekly used percent. A later release ties these rows to threads, repos,
  skills and pull requests.
- The proxy now keeps its usage records for one hour instead of one minute.

### Review budgets raise to 3, 4, and 5 reads with post-stage delta reads, the cut brake, and Known-issues judge rules

_2026-12-04 · [#525](https://github.com/PostHog/hedge/pull/525) · [1be217c](https://github.com/PostHog/hedge/commit/1be217cfd1d28810b1e9a27d646eae5532ace231)_

- Each review level's base read budget rises by one read: 3 at `low`, 4 at
  `medium`, and 5 at `high`.
- Past the base budget, `--agent` in mode auto or full may run up to 2 narrow
  `--scope final` reads (hard agent ceiling of 5, 6, and 7) for post-stage
  fixes, while never running another `--scope full` or `--scope fixes` panel.
- Human `--override` works past the base budget and agent ceiling in mode
  supervised and mode auto, and budget refusals warn against closing and
  recreating a PR to reset a spent budget.
- Restores the non-convergence scope-cut brake: after three final reads in a
  row that each find a blocker or major the PR introduced, non-override reads
  wait for a recorded scope cut.
- `hedge proof gate`'s judge no longer fails `review` or `quality` on a
  non-blocking major that an earlier review raised, the author answered `known`
  after the base budget was spent, and the PR lists under `## Known issues` at
  its `file:line`. Open blockers, unlisted defects, data loss, and security
  holes still fail.
- Updates `mode-supervised`, `mode-auto`, `mode-full`, and the default
  `agent-skills` pin (`1dc9c8e`) to match.

### Ready PR: one phrase for each stop

_2026-12-04 · [#521](https://github.com/PostHog/hedge/pull/521) · [fd2a6d6](https://github.com/PostHog/hedge/commit/fd2a6d63a2dba319dc4930320711d41b49e97307)_

- Say "ready PR" to take one pull request to its Ready stop in any mode:
  the agent marks it ready, clears its checks, bots and gate, and asks you
  once to merge it. Mode full stops there too. "stamp it, ready PR" also
  asks the approval bot and still stops at Ready.
- "draft PR" now holds a pull request at Draft in mode auto and mode full
  too, where the agent used to mark it ready once it passed the gate.
- "draft PR, stamp it" goes to Ready only in a repository with an approval
  bot; without one, the pull request stays a draft.

### `hedge proof` drops `dev-observed` and the judge's shape question

_2026-12-04 · [#503](https://github.com/PostHog/hedge/pull/503) · [0a3ab49](https://github.com/PostHog/hedge/commit/0a3ab49c75b2a36ba621e152ec1e60be2757d71f)_

- The proof kind `dev-observed` and `hedge proof require --after-dev` are
  gone. A PR whose owed proofs still name `dev-observed` records them again
  with `hedge proof require --kinds <kind>`.
- The judge no longer asks the shape question about the PR description. The
  `pr-description` skill keeps the body's shape. A gate pass saved by the
  last engine counts as no gate until the gate runs again.

### `hedge proof` drops `miss` and `eval`

_2026-12-04 · [#502](https://github.com/PostHog/hedge/pull/502) · [6e6ede4](https://github.com/PostHog/hedge/commit/6e6ede459514cfad4994dc1406a19c43e59f70be)_

- `hedge proof miss` and `hedge proof eval` are gone, and `hedge lessons` no
  longer reads `misses.jsonl`. An old `misses.jsonl` file stays where it is.

### The review bot says which commit it reviewed

_2026-12-04 · [#518](https://github.com/PostHog/hedge/pull/518) · [28c5f69](https://github.com/PostHog/hedge/commit/28c5f69f9b24a0230ebbf6daa70bf2245ca25cd5)_

- `hedge pr review` reads the PR's head commit before it asks the review
  bot, and asks nothing when GitHub names none. The review-bot handler
  writes a result to the file `HEDGE_REVIEW_RESULT` names: the commit it
  reviewed, a failed request, or no answer. Hedge reads it as a typed round,
  so a later change can count a review of the head and nothing else.
- When the bot reviewed another commit than the head, such as after a
  push, `hedge pr review` says so and exits 1. A handler that writes no
  result keeps its exit code, and Hedge says no review of the head is known.

### Each review level has a hard cap on reads

_2026-12-04 · [#514](https://github.com/PostHog/hedge/pull/514) · [95df236](https://github.com/PostHog/hedge/commit/95df236bb3a087d922700c3d48aca8b4ca79bd95)_

- A pull request gets 2 reads at review level low, 3 at medium, and 4 at
  high. Medium no longer reads `pull-requests.reviewCeiling`; that setting
  now limits only the judge.
- No read runs past the cap: `hedge proof review` refuses it with
  `--agent` and with the user's `--override`, in every mode, and also when
  the user set the level. The refusal names the way out: revert the
  production fixes no read checked, then list each open blocker or major
  under `## Known issues`.
- Every spelling of the repository, such as `--repo Owner/Name` and
  `--repo owner/name`, reads and writes the same review records of a PR,
  so reads under each spelling count in one budget. Reads that an older
  engine kept under another spelling count in that budget too.
- Past the cap, only these reads run: at review level low the PR's first
  panel, a final read of a merge of the base that resolved a conflict, and
  a final read of a HEAD whose commits since the last read are only clean
  base merges and quiet commits.

### Ship it, draft PR and stamp it: one delivery path

_2026-12-04 · [#504](https://github.com/PostHog/hedge/pull/504) · [078a6d4](https://github.com/PostHog/hedge/commit/078a6d4440df690e4df3fdd3e4924a5c97c55b6f)_

- "ship it" is the one merge word, and "draft PR" the stop word. "full
  send", "ship it to production" and "full stop" no longer start a skill:
  the pinned agent-skills rename `full-send` to `ship-it` and `full-stop` to
  `draft-pr`, and `hedge update` removes the old skill links.
- "stamp it" only asks the approval bot for its stamp. Your mode, or "ship
  it" said with it, decides the merge: "stamp it, ship it" stamps and
  merges, and "stamp it" alone in mode supervised or auto leaves the pull
  request open.
- `ship-it` holds the one path, with three stops: Draft, Ready and Merge.
  Your word for a pull request picks its stop in any mode, else the
  thread's mode does, else Draft.
- The agent watches the deploy and rollout of every merge it learns of, in
  every mode, also when you merge a pull request yourself.
- Mode auto and mode full drop their copies of the stamp steps. In mode
  full, the questions a stamp would ask you are the agent's: it stamps
  another team's code and puts the message for that team in its final
  report, leaves a pull request with a danger-area hunk open, and merges on
  a person's approval in a repository without an approval bot.
- The quality-loop and signal-loop prompts keep each lane at the Draft stop
  with Ready on green off, whatever its mode.

### A thread knows its mode while the hub is down

_2026-12-04 · [#501](https://github.com/PostHog/hedge/pull/501) · [aeb89d7](https://github.com/PostHog/hedge/commit/aeb89d7fba6c1b2e45e76e8059d13e9b9b254c58)_

- When the decision ledger cannot be read, such as while the hub is down,
  `hedge mode show` now prints the mode from the last read of the ledger on
  this machine, up to 24 hours old, when that read was of the same ledger:
  after a switch to another hub, it gives no mode. A last line that starts
  with `ledger:` says that the ledger could not be read and how old the
  read is.
- Each read of the ledger by `hedge mode show` or `hedge mode set`, the
  read back after a write included, keeps its mode rows in a file of its own
  in `~/.local/state/hedge/logs/mode-ledger/`, named by the time the read
  started. The ledger only grows, so the read that saw the most rows counts,
  whichever command wrote it last; its age counts from the newest read of
  that size. Each write removes the reads of its ledger that saw less, and
  keeps the reads of another ledger. A broken read
  gives no mode until a person removes it. The ledger guard refuses an agent's write to these reads,
  as it does for the ledger.
- The proof and decision commands and the merge hook do not use that read.
  They still stop, and the merge hook still refuses every merge, until the
  ledger can be read, because only the ledger shows a proof gap that an
  agent accepted.

### Hedge tells you what changed after an update

_2026-12-04 · [#495](https://github.com/PostHog/hedge/pull/495) · [e57bddc](https://github.com/PostHog/hedge/commit/e57bddcb9cbc51f4f8833770351eeacb7d768da5)_

- When `hedge update` moves the engine, it prints the heading of each
  changelog entry that the new engine adds, under "What changed in Hedge".
  An entry that a release only moves under its version, or that grows, is
  not new.
- The nightly update runs while nobody reads its output, so the next new
  Claude or Codex session on the machine gets these headings too, and its
  agent names them in a reply to you. Each new session keeps the changelog
  it told you about in `~/.local/state/hedge/announced-changelog.md`, and
  the next one names every heading added since, so updates between sessions
  add up. The first new session on a machine starts that list and names
  nothing. A resumed or compacted session, and a reviewer or judge that
  `hedge proof` starts, leaves them for the next new one.

### A review level sets how far the review loop goes

_2026-12-04 · [#488](https://github.com/PostHog/hedge/pull/488) · [8196f4d](https://github.com/PostHog/hedge/commit/8196f4d79671765710a0ca59414222ecbc639780)_

- `hedge proof level` prints the review level of a pull request: low,
  medium or high, and where it comes from. Hedge derives it from the
  merge-risk callout: high when the grade is high or the Tier is critical,
  low when the grade is low or none and the Tier is non-critical, and medium
  otherwise. A callout without a grade or a Tier line leaves the pull
  request ungraded, and no review runs until it is graded.
- `hedge proof level set <level> --reason '<why>'` records the level as a 🤖
  review decision in mode auto or full. The set level wins over the derived
  one, and it voids the gate pass of the head.
- `hedge proof review` and `hedge proof gate` print the level line first, and
  `hedge proof gate --json` carries `reviewLevel`. The merge card and the
  receipt carry `Review level <level> · reads <n> · <m> min`.
- Every read counts against the level's cap, clean reads included, in every
  phase. A read of a merge of the base that resolves a conflict gets its own
  read and counts for nothing. Low: the combined panel and one final read,
  then no read runs, `--agent` and `--override` alike. Medium: the
  `pull-requests.reviewCeiling` reads, then at most 3 `--agent` reads. High:
  the panel adds the security lens, no cap ends the reads, and the loop ends
  at the first read that finds no blocker or major the pull request
  introduced. The scope-cut brake after 3 failing final reads now runs before
  every budget check.
- The review tiers by authored lines and the `pull-requests.triage` setting
  are gone.
- The pinned agent-skills follow the review level: `qa-swarm`, `full-stop`,
  `babysit-pr` and `build` size the review by `hedge proof level` instead of
  the Read, Pair and Panel tiers. A profile still pinned to the previous
  default of agent-skills follows the new pin.

### A merge card asks once

_2026-12-03 · [#492](https://github.com/PostHog/hedge/pull/492) · [37ec890](https://github.com/PostHog/hedge/commit/37ec890e57d4e6bdc0aef92f070aa6dd9c158527)_

- The merge hook now checks a merge card before the user sees it. When a
  question offers the choices "Merge" and "Keep it open", and the merge hook
  would not count the answer, Hedge refuses the question and gives the agent
  the exact question and choices to ask. The user answers one
  card per merge instead of a second card after a refused record.
- The check uses the merge hook's own test and held decisions at the PR's
  head on GitHub, so a card it lets through lifts the hold when the user
  chooses "Merge". Before a gate pass at the head, it says to run
  `hedge proof gate` first. On a stack, the card goes out only once each
  lower layer that holds a gap has its own card asked and recorded, and a
  lower layer the user kept open is named instead of asked again. A card names exactly one PR. A card for a closed PR is refused,
  and an incident override card is not checked.
- The merge hook and `hedge decision record` still check the exact card, as
  before. When the hub or GitHub does not answer in time, or GitHub shows no
  such PR to this machine, the card goes out unchecked, the merge hook still
  holds the merge, and a line in `~/.local/state/hedge/logs/merge-card.log`
  says so.
- A card can still need a second ask when the head moves or a new gap is
  held between the question and the record.

### A push waits for its review round

_2026-12-02 · [#483](https://github.com/PostHog/hedge/pull/483) · [590b351](https://github.com/PostHog/hedge/commit/590b351313625ce8f546df114d934700e145d4bf)_

- With the shell guards on, Hedge refuses a `git push` of a branch while its
  pull request's `hedge proof` review round has no findings yet, or leaves a
  finding unanswered that is not minor or nit, such as a blocker, a major, a
  TESTS item or a finding without a severity. The refusal names the round and how to
  finish it. Fix and answer the whole round in local commits, then push once.
  The guard holds only the pull request's head branch on GitHub, in the
  repository it lives in, and only for rounds started after this update. A
  push to a remote URL it cannot place, such as a remote helper, and a
  round's findings or answers file it cannot read, hold that branch too.
  When the pull request's head fork was deleted, its round holds a push of
  that branch name to any GitHub repository.

### An unread PR body names why

_2026-12-02 · [#479](https://github.com/PostHog/hedge/pull/479) · [ae33663](https://github.com/PostHog/hedge/commit/ae336633f831084f59e4ebae82cb8bbe761533d8)_

- When GitHub does not return the PR body, such as at a rate limit, the
  refusal of `hedge proof review --agent` and of
  `hedge decision record --mark 🤖`, and the gate's lapsed 🤖 acceptance,
  name gh's error. Before, the last two read it as an ungraded PR.

### A lost decision write says maybe

_2026-12-02 · [#480](https://github.com/PostHog/hedge/pull/480) · [1f3a2db](https://github.com/PostHog/hedge/commit/1f3a2dbfae76a2567f1920817b5d0e41318c77fe)_

- When the hub cannot be reached to read a decision back after a write,
  `hedge decision record` says "Maybe recorded" with the decision's id, not
  "Not recorded", and asks you to look for that id before you record it
  again.

### Three failing reads ask for a cut

_2026-12-02 · [#478](https://github.com/PostHog/hedge/pull/478) · [280842b](https://github.com/PostHog/hedge/commit/280842b28eb647d1721bb195b6f2a15c8cf38451)_

- After three final reads in a row that each find a blocker or major the PR
  introduced, `hedge proof review --agent` refuses the next read past the
  ceiling until a scope decision cuts the mechanism that keeps drawing them.
  Its question ends with the last of those reads and a digest of its
  commit and findings, as the refusal prints, so no cut can be written
  before them.

### A revoked Codex sign-in is the sign-in step, not a Fix

_2026-12-02 · [#477](https://github.com/PostHog/hedge/pull/477) · [bf47141](https://github.com/PostHog/hedge/commit/bf471417b696cba2eb9ff9c7753059833f445c6a)_

- When ChatGPT has revoked Codex's sign-in, `codex login status` still says
  signed in, and the remote plugin catalog answers 401 `token_revoked`.
  `hedge doctor` and
  `hedge apply` now show the Codex plugins that wait on it as the "Sign Codex
  in to ChatGPT" To do, as for a Codex that is signed out, so `hedge doctor`
  no longer exits 1 for it.

### `hedge lessons` reads every ❌ line

_2026-12-02 · [#476](https://github.com/PostHog/hedge/pull/476) · [f3a9b05](https://github.com/PostHog/hedge/commit/f3a9b0509c7345995073ca96e0e924b889987136)_

- `hedge lessons` also collects a bare `❌ text` line and a `- ❌ text`
  bullet without a bold attempt, whole, as what was tried.
  `- ❌ **attempt** outcome` reads as before.

### Settings give no mode

_2026-12-02 · [#465](https://github.com/PostHog/hedge/pull/465) · [d8207ca](https://github.com/PostHog/hedge/commit/d8207cad8000d4c9f0fd77b1c5a0fe136daa3947)_

- `pull-requests.mode`, `pull-requests.repoModes` and `pull-requests.autonomy`
  are gone. A thread runs in the mode of its own grant, else the grant of the
  nearest thread that started it, else the most specific repository grant,
  else in mode supervised. `hedge set` refuses the three keys, and a value
  that a profile still holds counts for nothing.
- `hedge mode show`, the proof and decision commands, and the merge hook read
  the same grants, so `hedge set`, `hedge settings-snapshot` or a settings
  file that `HEDGE_SETTINGS` names can no longer set a mode through a mode
  key. Such a file still chooses which decision ledger they read, through
  `hub.alias`, and so which grants count.
- Own tooling needs a Full grant for the repository or its owner, such as
  `owner/name` or `owner/*`; a Full grant for `*` gives none. The merge hook
  lets an agent merge on its own there only in mode auto or full, for a PR
  that this machine's GitHub login opened and that is no dream PR.
- Record the repository grants you want with
  `hedge mode set <mode> --repo <scope>` before this engine reaches your
  machines. Without one, a thread without a grant runs in mode supervised.

### `hedge triage` opens a public issue only when it can prove the report is safe

_2026-12-02 · [#466](https://github.com/PostHog/hedge/pull/466) · [6ef5a73](https://github.com/PostHog/hedge/commit/6ef5a731e944529b5102017ad01ef38a27945983)_

- `hedge triage` offers the public issue, with option 1 or `--send`, only
  when it proves that the report names no private pack source. The profile,
  the setup draft and the apply ledger must use only Hedge's default sources
  and the engine's packs. The whole setup transcript, the setup timings and
  the failure record must name no `--team` value and no repository outside
  the defaults. A `teams.json` file in the Hedge config folder must hold no
  team, and the profile's engine ref must name no repository outside the
  defaults.
  `HEDGE_PROFILE_DIR` must be unset or name the same profile.
- In every other case, and when one of these files does not read or parse,
  it says that it cannot prove the report holds no private names and saves
  the report to a file. `--send` then exits 1. A newcomer whose first setup
  failed before its transcript named the profile repo still gets the public
  issue. Once the transcript names that repo, triage always saves the report
  to a file.
- Each report file is written for its owner only. A report that triage
  names itself never takes the place of an earlier one; `--save <file>`
  replaces the file it names.

### The proof gate needs the Decisions table

_2026-12-01 · [#462](https://github.com/PostHog/hedge/pull/462) · [4d132f5](https://github.com/PostHog/hedge/commit/4d132f5df1417589568b13110be9f0c05bf7bd3b)_

- `hedge proof gate` fails a PR whose body has neither a Decisions table
  (`| Question | Answer | Who | Where |`) nor the line
  `No load-bearing decisions.`, as the body renders in GitHub Markdown. A
  table or line in code, an HTML comment, or a blockquote does not count.
  The failure names `hedge decision list --pr <owner/repo#n>` and the
  `pr-description` skill, which writes the table. On a Bun older than
  1.3.8 the gate holds and says to run `bun upgrade`.

### Batch the fixes, then gate a candidate

_2026-12-01 · [#458](https://github.com/PostHog/hedge/pull/458) · [55fcd74](https://github.com/PostHog/hedge/commit/55fcd74e6ee672e18afc79957fd5d6b656fd83c3)_

- The setting `pull-requests.gateOnCandidate`, off by default, turns on the
  batch-then-gate trial. After a review round, the author fixes every finding,
  pushes once, and marks that head with `hedge proof candidate`.
- With the setting on, `hedge proof gate` and its judge run only on a
  candidate. Every other head is refused with a line that names the command,
  the first gate of a pull request too. `hedge proof gate --landed` is
  outside the trial and never refused.
- Each mark is one file,
  `~/.local/state/hedge/candidates/<owner>/<repo>/<pr>/<commit>`, that holds
  the time of the mark. It is written to a temporary name and renamed into
  place, so there is no shared ledger to race on. The gate admits a head when
  its file exists. The path uses the repository name in lower case, so every
  spelling of one pull request shares a mark, and it sits outside the proof
  directory, so the gate's proof fingerprint never reads it.
- To check the trial, count the heads that a gate checked after the first
  review and recorded a result for, from the decision ledger that every gate
  already shares, on the hub, or on the machine without one. Print its gate
  rows with `hedge decision gates --since <start> --json` and read them by `repository`,
  `pr`, `commit`, `passed`, `at`, and `landed`, joined with the review rounds;
  `at` is the time the gate checked the head, and a gate that waits with
  `--wait` checks it when it sees CI pending and again when the wait ends.
  Every gate row now says `landed`: `true` for a `--landed` gate. Count only
  the rows with `landed` `false`, and each `commit` once, since a gate that
  waits with `--wait` can share two rows for one head. Compare `repository` in
  lower case on both sides of the join. Start from every PR reviewed in the
  sample, so a PR with no counted head counts as zero. A refused gate writes
  no row there, so refusals are not counted. Older builds write no `landed`,
  so start both samples only once every machine that gates runs a build that
  writes it.
- The PR workflow guide waits for the final CI, asks the approval bot, and
  marks a pull request ready only on a candidate while the setting is on.

### `hedge hub here` names only a first hub

_2026-12-01 · [#455](https://github.com/PostHog/hedge/pull/455) · [a4e92ff](https://github.com/PostHog/hedge/commit/a4e92ff304ce7cffa884e0dbf61b8f5071211ca4)_

- `hedge hub here` names only a first hub. While the profile names a hub,
  or the Hub pack's `hub.alias` names one and the profile names none, it
  refuses and changes nothing else: moving an existing hub is not supported
  yet. It runs again only on the machine whose own name the profile names
  and whose machine file holds the hub role; when the role is missing, it
  says to run `hedge apply` if this is that machine.
- It refuses a profile branch without an upstream and names how to set
  one, and it refuses while a profile file is untracked or not committed.
  It pulls the profile first, checks the hub on what it pulled, and
  refuses while the checkout holds commits its remote lacks, naming only
  how to check and drop them. The hub is saved through the same pull,
  commit and push as every profile change, and the machine takes the hub
  role only after that push. When that push fails, it says the remote does
  not name the hub yet, shows how to see the commit the remote lacks, and
  says to run `hedge hub here` again.
- `hedge machine remove` of the hub says that moving an existing hub is not
  supported yet, instead of pointing at `hedge hub here`.

### A grant for a repository

_2026-12-01 · [#451](https://github.com/PostHog/hedge/pull/451) · [88da25d](https://github.com/PostHog/hedge/commit/88da25d755ba4ce252b9779947a94a1bacb2649c)_

- `hedge mode set <mode> --repo <scope>` records the user's answer to
  "Which mode should repository `<scope>` run in?" as a repository grant.
  The scope is `owner/name`, `owner/*` or `*`, and the command reads it
  from the question, so an answer never reaches a wider scope.
- The question also says that Full merges pull requests in every repository
  of the scope on its own, also where a repository wants the user's
  approval for each one. A Full grant for a repository is that approval,
  so `hedge mode set full --repo` refuses an answer to a question without
  that sentence.
- A thread without a grant of its own or from a thread that started it
  takes the most specific repository grant, the newest one of that scope,
  before the settings. `hedge mode show` names the repository it read.
- An engine without this change skips a repository grant row. Update
  every machine before the first repository card.

### A thread's grant sticks

_2026-12-01 · [#446](https://github.com/PostHog/hedge/pull/446) · [bc76232](https://github.com/PostHog/hedge/commit/bc76232f80519465fe625c2b1cddcb9a3b441742)_

- A grant is the decision ledger row that `hedge mode set` writes right after
  the user's card answer. Nothing reads the card answer from T3 again, so a
  Full grant holds after T3 drops the answer's event.
- While the decision ledger, or the T3 lineage of a thread without a grant of
  its own, cannot be read, the thread has no mode. `hedge mode show`, the
  proof and decision commands, and the merge hook stop and name the source,
  in place of a lower mode.
- The proof and decision commands read the mode at the first call that needs
  one, and keep it for the run. `--help` and the commands that need no mode
  run without it.
- An agent decision runs only in the thread it decides for: without
  `T3CODE_THREAD_ID`, or with a `--thread` that names another thread,
  `hedge decision record --mark 🤖` and `hedge proof review --agent` refuse.
- The shell guards refuse an agent's shell command that names a file called
  `decisions.jsonl` as a write target or argument, and an agent's `hedge set`
  of a `guards.` setting. The rule stops mistakes, not a hostile agent: a file
  tool or a program that writes the file is not checked.
- Without a thread's lineage, `hedge mode set` records an answer in that
  thread only when it is newer than every grant in the ledger.

### Add any Linux machine

_2026-12-01 · [#448](https://github.com/PostHog/hedge/pull/448) · [b8a5205](https://github.com/PostHog/hedge/commit/b8a5205e34abc5474fb06eddebb0db21f41b7fec)_

- `hedge machine add <ssh host>` adds a Linux machine as a node: a Coder
  workspace, or a plain Linux machine that the hub reaches over SSH.
  `hedge machine remove <ssh host>` takes one out, and `hedge machine` lists
  them. `hedge devbox add`, `hedge devbox remove`, and `hedge devbox` are the
  same commands and keep working.
- Hedge's advice to run an add or a removal again names `hedge machine`.

### Setup asks where a team profile goes

_2026-12-01 · [#438](https://github.com/PostHog/hedge/pull/438) · [3dd1fed](https://github.com/PostHog/hedge/commit/3dd1fed86129c709a932a060017f39635ec3d3fc)_

- When a team pack keeps profiles in its GitHub org and no profile exists
  yet, setup asks where the profile goes: in the org, recommended, or in
  your own account. `hedge setup --chat` and `--non-interactive` list it as
  `--set base.profileOwner=<org|own>` and create nothing until it is
  answered. A name you type for a profile in your account now wins.
- The note on how to move a personal profile to the org prints until you set
  `base.profileOwner=own`, and it says so.
- Setup creates no profile repo while this machine's profile clone points at
  another repo. It names both repos and asks you to move the clone away or
  point its origin at the new repo.
- Setup writes nothing when the profile repo it finds is not where
  `base.profileOwner` puts it, and names both. When the org refuses a repo you
  chose to keep there, setup stops instead of making one in your account.
- Setup acknowledges an owner answer without a claim about who can read the
  repo, and an optional setting such as a Slack member ID by its name only.
- `hedge setup --chat` lists an optional setting that setup asks, such as a
  Slack member ID, as a question. `--set <pack.key>=` skips it.

### An add redoes every step on the machine

_2026-12-01 · [#430](https://github.com/PostHog/hedge/pull/430) · [8c31eaf](https://github.com/PostHog/hedge/commit/8c31eaf6613cb300fdd8cce7058a1044f7eef7a3)_

- `hedge devbox add` now redoes every step on the machine on each run, and
  registers the machine only after its checks pass.

### On a Mac, the T3 Code app updates itself

_2026-12-01 · [#416](https://github.com/PostHog/hedge/pull/416) · [8fae2e7](https://github.com/PostHog/hedge/commit/8fae2e7309c2737f88f7422ba577d2d596f99324)_

- On a Mac, Hedge no longer sets the T3 Code app's update channel. The app
  keeps the channel it has: a Mac that Hedge set to nightly stays on
  nightly until you change it in the app.
- The nightly update job skips `t3 update` on a Mac. On Linux it still
  updates T3 Code every night.
- `hedge apply --adopt .t3/userdata/desktop-settings.json` now says there
  is nothing to adopt.

### Setup explains a secret Git name and email

_2026-12-01 · [#453](https://github.com/PostHog/hedge/pull/453) · [bbef6cb](https://github.com/PostHog/hedge/commit/bbef6cb872829340f3eccb276b383c4fe84a427c)_

- Step 5 of `SETUP.md` tells the person why the template parameter script
  marks a `git_name` or `git_email` secret: the word "author" in a Git
  author name or email. When the Coder web form describes it as only their
  Git commit name or email, they keep its default or type their own. The
  agent never asks for it.

### The shell guards refuse encoded code

_2026-12-01 · [#442](https://github.com/PostHog/hedge/pull/442) · [0e24469](https://github.com/PostHog/hedge/commit/0e24469ea3e4e77b457248ec1c18e919c032a0e8)_

- The `shell-guards` workflow refuses a command that decodes base64, hex, or
  a similar encoding and runs the result with Python or a shell. Examples are
  `python -c "exec(base64.b64decode('…'))"`, `manage.py shell -c` with the
  same code, and `base64 -d | sh`. Security scanners report such a run as an
  attack. The refusal tells the agent to write the script to a named file and
  run it by path, or to write a committed test.
- Decoding that runs nothing still works, such as `base64 -d > image.png`.
- The shell guards read the command after `flox activate --`, as they read
  the command after `hedge heavy --`.

### Antigravity in T3 Code on a Linux machine

_2026-11-30 · [#439](https://github.com/PostHog/hedge/pull/439) · [02b4e0a](https://github.com/PostHog/hedge/commit/02b4e0a92898f443d8050b147b62da02f07f910f)_

- The new workflow `antigravity` of the Integrations pack turns on T3 Code's
  `antigravity` provider instance on a Linux machine. It is off by default.
  It sets no binary path, so T3 Code installs Google's Antigravity runtime,
  checks it, and keeps it up to date. Hedge downloads nothing.
- `hedge doctor` shows a To do until T3 Code shows Antigravity turned on,
  installed and signed in: under Settings → Providers → Antigravity, turn
  it on, install it, and sign in with a Google account that has
  Antigravity access. The new command `hedge antigravity status` asks the
  running T3 Code and prints why the To do shows. After T3 Code restarts,
  it shows the sign-in as unchecked until you start an Antigravity
  session, and the To do stays until then.
- An `antigravity` instance you set up yourself, such as one with a binary
  path, stays as it is. Remove it in T3 Code's settings, then run
  `hedge apply`. `hedge apply --adopt .t3/userdata/settings.json` also
  works, but it hands Hedge every key it manages in that file.
- Antigravity cannot use the hub's model proxy. It uses the quota of the
  Google account it signs in with.
- A Mac is left alone: the T3 Code app offers Antigravity there already.

### The setup guide covers what a Coder setup needs

_2026-11-30 · [#435](https://github.com/PostHog/hedge/pull/435) · [08cdaec](https://github.com/PostHog/hedge/commit/08cdaecaf96bf9e689a53a6c0e43d6e7858f4494)_

- Step 7 of `SETUP.md` makes a Coder token for the hub only when the hub
  has `coder` and gets a `200` from Coder's health check over HTTPS.
  Otherwise it stops. It runs `coder config-ssh` from a copy in
  `~/.local/bin`, so the SSH config does not point at the workspace
  agent's copy in `/tmp`.
- The Hub note shows the provider terms before the Provider recovery
  question, and says how the proxy's Codex sign-in works.
- A new Integrations note asks about GitHub's plugin and Context7, and says
  why Codex needs `codex login` for its plugins, also behind the proxy. The
  `To do:` line says it too.
- The MCP gateway note says how a repo gets its own MCP account, and the
  glossary names T3 Connect.

### See your subscription usage without the proxy panel

_2026-11-30 · [#437](https://github.com/PostHog/hedge/pull/437) · [27d3933](https://github.com/PostHog/hedge/commit/27d39335465bd797dfbdd96d286a144056ad2af9)_

- `hedge cli-proxy usage` on the hub prints each enabled subscription in the
  own-account proxy, and each one the balancer paused, with its weekly and
  five-hour windows, when they reset, and its priority. It leaves out a
  subscription you turned off by hand. It changes nothing on the proxy, and
  it needs no panel.

### The sanity pass and the bloat judge are gone

_2026-11-30 · [#423](https://github.com/PostHog/hedge/pull/423) · [b6ae35c](https://github.com/PostHog/hedge/commit/b6ae35cad911b6ac88fadc71c4aca9fc9545423b)_

- A review round no longer waits for a sanity pass when the production
  lines grow past 1.5 times those of the first review, and no bloat judge
  scores the growth. `hedge proof sanity` is gone.
- The end table drops its Sanity pass column. Its Production lines column
  still shows the lines at the first review and at HEAD, with the growth.
- A sanity pass or a bloat verdict stored by an older engine stays on disk.
  Nothing reads what it holds, and the gate and the end table show what
  they would without it.

### The review ceiling alone ends the review loop

_2026-11-30 · [#422](https://github.com/PostHog/hedge/pull/422) · [015f2b4](https://github.com/PostHog/hedge/commit/015f2b4546e1a57d8d2906dcc72f57e82b071f4a)_

- No model weighs a review round anymore. The review arbiter, the judge's
  retry arbiter, the three extra agent reads and the `--council` flag are
  gone, and so is the `pull-requests.freeReviews` setting.
- Below `pull-requests.reviewCeiling` every review runs. At the ceiling, a
  thread in mode auto or mode full runs each further read on its own reason
  with `--agent`, and mode supervised prints the round question for the
  user. In mode auto or full, a PR with no Tier line in its merge-risk
  callout is told to add one first, and the user is not asked.
- A proof record from an older engine with an arbiter's read or a judge
  escalation still loads, prints and passes the gate. `hedge lessons` no
  longer lists an arbiter's escalation from an old round record; the receipt
  page still prints a judge escalation.

### get.sh installs Hedge on a Mac, as a preview

_2026-11-30 · [#414](https://github.com/PostHog/hedge/pull/414) · [e0e40ba](https://github.com/PostHog/hedge/commit/e0e40ba492589d5ee8dbcb8cde12bcbddfaa7823)_

- On a Mac, `get.sh` goes past its stop only with a preview switch, an
  environment variable set on the shell side of the pipe. It then installs Bun and the engine, puts `hedge` on the login shell's
  `PATH`, and runs `hedge setup`. It needs the T3 Code app's `t3` on the
  Mac already.
- Behind the switch, `get.sh` checks Apple's Command Line Tools through
  `xcode-select -p` and the `git` in that folder. When they are missing, it
  asks macOS to install them and stops: finish the window, then run the same
  command again. When macOS refuses, it shows why and says to repair the tools
  or choose another folder. It stops when `~/.local/bin/gh` is in the way. It
  installs `gh` 2.106.0 into `~/.local/bin` from the pinned
  release zip when `gh` is missing, with no Homebrew and no `sudo`. It picks
  the `gh` and Bun builds for the chip, also in a Rosetta shell on Apple
  silicon. With `SHELL` empty, the `PATH` line goes into `~/.zprofile`. Without the switch a Mac gets the stop it got before,
  and on Linux the switch changes nothing.
- `get.sh` on a Mac no longer stops or turns off the current Hedge's
  launchd jobs (`dev.hedge.*`), with or without the switch. It still stops
  and turns off the jobs of Fleet from before the rename.
- The Mac messages of `get.sh` and `hedge` say what is true. Without the
  switch, `get.sh` keeps the stop it had. On a Mac, several Fleet migration
  errors say to run the same command again, and `hedge update`, `hedge apply` and
  `hedge refresh` with no profile name `hedge setup`. A failed `hedge update`
  on a Mac says that Hedge there is a preview and points at the hub page.
- The new CI job `install-smoke-macos` runs `proof/fresh-mac.sh` on GitHub's
  `macos-26` runner for each pull request: a newcomer's one-liner from that
  commit, signed out and then signed in with a sandbox account, a rerun,
  a fresh login shell, and a real launchd job.

### A machine knows its system

_2026-11-30 · [#429](https://github.com/PostHog/hedge/pull/429) · [8177ea0](https://github.com/PostHog/hedge/commit/8177ea078ded40261b32155893b6c6579c8e15c3)_

- The machine file records the system Hedge runs on, `darwin` or `linux`,
  and `hedge apply` saves it. An old machine file gets it at its next apply.
- The plan follows the system, not the role. A Mac that the profile names as
  the hub gets a macOS plan, and a Mac that stops being the hub is a Mac
  again. Before, both got a Linux plan.
- A hub that the profile also lists in `devboxes` gets the items of the hub
  and the items of a member of its system. It plans nothing that reaches
  itself: a pack item with `"notOnHub": true` stays off the hub, as the Mac's
  `hub-tunnel` step does now.
- A machine that stops being the hub becomes a devbox when the profile lists
  it or it is a Coder workspace, a Mac on macOS, and a Linux machine
  otherwise. Before, a listed Linux machine without Coder became a Linux
  machine.
- Commands that reach the hub, such as `hedge secret` and the decision
  ledger, find the hub by the profile's `hub` and this machine's name. An
  old hub reaches the new hub as soon as the profile names it, before its
  next apply.
- `hedge hub here` records the hub's system in the profile's `systems`,
  beside its name. Every node builds the list of services the hub serves for
  that system, and the hub for its own. A Mac hub serves no gateway, so its
  `hedge-hub` client entries drop on every machine. A profile that records
  no system for its hub still takes Linux. A hub that reuses a name the
  profile records for another system must run this version of
  `hedge hub here` before the nodes take the profile: an older engine writes
  only `hub` and keeps the old record.
- T3 Code's load balancing on a Mac treats a hub that the profile lists in
  `devboxes` as a node: it starts at the normal weight, and a weight already
  set stays. A Mac that is the hub balances too. A hub that is no member
  starts at Manual only, and a weight a person gave it stays.

### Page you for an urgent Slack mention

_2026-11-30 · [#410](https://github.com/PostHog/hedge/pull/410) · [93d4c58](https://github.com/PostHog/hedge/commit/93d4c5870a20e3a8daf06eba637b4394855ef8e1)_

- The new workflow `mention-pager` of the Slack pack pages you through
  `hedge page` when a person @-mentions you about something urgent and you
  do not answer. Haiku judges the conversation at 5, 15, and 30 minutes, and
  2 of its 3 answers must say page. It pages each channel at most once in
  3 hours, only on weekdays within your paging hours, and withdraws the page
  when you answer in Slack. It is off by default.
- The pager tries a failed Haiku call once more. When too few calls answer in
  an alert channel, it pages that it could not judge the mention.
- In an `inc-` channel, Haiku also sees how the channel started. With
  `slack.pagerGithubLogin` and `slack.pagerGithubRepo` set, it learns which
  named pull requests you wrote and merged.
- A pack's service reads whether a workflow of its pack is on with
  `ctx.isOn(workflow)`.
- The Slack app manifest asks for `channels:read` and `groups:read`, so the
  pager can name channels.

### `impact` starts your request when you set no goals

_2026-11-30 · [#412](https://github.com/PostHog/hedge/pull/412) · [181fd9a](https://github.com/PostHog/hedge/commit/181fd9aea4181d598c9955e1a66cfa739edbeb54)_

- The pinned `impact` skill starts work you asked for when your
  instructions name no goals source. It says once that no goals are set
  and how to turn the checks on, and it parks or asks nothing for that
  reason. Work the agent thought of still runs **Worth** and **Start**,
  and work on your focus list still starts on a report or a count.
- A profile still pinned to the previous default of agent-skills follows
  the new pin.

### The thread you write in conducts a map

_2026-11-29 · [#397](https://github.com/PostHog/hedge/pull/397) · [04393f8](https://github.com/PostHog/hedge/commit/04393f817a47d483e5c155eb274197c58ce36bc8)_

- The pinned `build` skill conducts a map itself, in the thread you wrote
  in. It prepares research and a prototype without asking, shapes the work
  with you in one conversation about the important questions, builds with
  one subthread per ticket, and comes back with the decisions it took, the
  shape as built, and the proof. A ticket holds the problem, the scope, and
  a contract where two workers share a seam. It holds no spec.
- The `architecture` skill is gone, and the Orchestration pack no longer
  installs it. `orchestration-wayfinder` is now a short hand-over for a map
  that was charted before this change.
- Research, prototypes, and reviews run as subthreads of the thread you
  write in. A sidebar thread starts only for a side fix or when you ask for
  a new thread.
- In mode full, the thread decides the important questions of a shape round
  with the council, gives the go itself, and opens its final report with
  them. In mode auto and mode supervised, a shape round asks you.
- The scheduled sweep of a map from before this change finds a hand-over
  in place of the old flow.
- The pinned skills call `hedge`, not the `fleet` command line that is
  gone.
- A profile still pinned to the previous default of agent-skills follows
  the new pin.
- The pinned `build` skill writes a `PR:` line with the URL of each pull
  request into the lane record of its ticket.
- `hedge decisions` ends with a count of the human's decision lines.
- `hedge lessons` reads a map's pull requests from the `PR:` lines of the
  lane records on its tickets, and from a Stacks board. It warns about each
  other line that starts with `PR:`. On a map with lane records, it names
  each closed `implement` ticket with no usable `PR:` line.

### Merge risk grades with Warp's five categories

_2026-11-28 · [#395](https://github.com/PostHog/hedge/pull/395) · [a5fc288](https://github.com/PostHog/hedge/commit/a5fc288be85124f59bcda8d9a43fb2f38d474450)_

- The pinned `merge-risk` skill is now a verbatim copy of the one in
  warpdotdev/common-skills: Alignment, Impact, Verification, Rollback cost
  and Error detection, weighted into low, medium or high.
  `pr-description` adds its merge-risk rules, from blast-radius and the old
  skill: the safety fact proved to a step, grade floors, the door by the
  cost to undo, the Tier criteria, and the danger areas. It puts the output
  between the merge-risk markers, with the Tier line and the Rollout
  section.
- A PR is a one-way door when its Rollback cost verdict is high or a bullet
  starts with `one-way door:`. The merge card, the gate and
  `hedge decision` read the door from either. A callout of the old shape
  that says "one-way door" on its grade line still counts.
- The proof judge grades with the merge-risk skill and the merge-risk rules
  together. Its risk question fails a grade, door or Tier more optimistic
  than its own, and names the category it derives differently. Its shape
  question checks the five categories, the Tier line, and at most two gap
  bullets per category. Without either file, the gate says which one is
  missing and asks no risk question.
- An open PR with a callout of the old shape fails the shape question at
  its next gate: grade it again with `merge-risk`.
- A profile still pinned to the previous default of agent-skills follows
  the new pin.

### Three autonomy modes replace the autonomy setting

_2026-11-28 · [#389](https://github.com/PostHog/hedge/pull/389) · [8326d1b](https://github.com/PostHog/hedge/commit/8326d1b9ed11f961f430e9360f0f8fee8084f35b)_

- A thread now runs in one of three modes: `supervised`, `auto`, or `full`.
  Each is a skill of the Pull requests pack: `mode-supervised`, `mode-auto`,
  and `mode-full`. Supervised asks the user before every decision. Auto
  decides review rounds, proof gaps, and routine asks alone, and brings
  each pull request to the user's merge card with an explainer. Full also
  accepts gaps, stamps, and merges alone, with the council for hard calls,
  and reports once at the end.
- `hedge mode set <mode> --thread <id> --words '<date> "mode <mode>"'`
  records the user's grant: their choice on the question "Which mode should
  thread <id> run in?", read in the T3 thread. Typed words switch nothing.
  `--for` gives it to a thread that thread started, and the question must
  name that thread. `hedge mode show` prints a thread's mode and
  where it comes from.
- A thread takes its mode from its own grant, else from the thread that
  started it, else from the new `pull-requests.repoModes` for its
  repository, else from the new `pull-requests.mode`. A side fix starts on
  its own, so it takes the defaults. When `pull-requests.mode` is not set,
  `pull-requests.autonomy` still decides: `ask` is supervised and `end` is
  auto.
- `hedge proof` and `hedge decision` follow the mode where they followed
  `pull-requests.autonomy`: auto and full decide alone where `end` did.
- The merge gate lets a thread in mode full merge a head with a gap an
  agent accepted, on the agent's own decision. In every other mode, such a
  head still waits for the user's merge card answer. A gate pass from while
  the mode decided alone counts only while it still does.

### The judge checks the PR description, and a sanity pass comes sooner

_2026-11-27 · [#379](https://github.com/PostHog/hedge/pull/379) · [97b7768](https://github.com/PostHog/hedge/commit/97b77680419b588ed9b65c403a793b99a1a89836)_

- The judge asks a new shape question about every PR description that
  holds a merge-risk callout, with or without the merge-risk skill. It
  fails a description with no picture where GitHub renders it (a Mermaid
  diagram, an image, a video, an uploaded attachment, or a `No picture:`
  line with a reason), more than 800 written words, or a callout with more
  than 6 top-level bullets, Switch-off and Tier included. Rollout lines are
  not callout bullets. The judge reads the body whole. A body without a
  callout, or a PR that GitHub reports merged, gets no shape question.
- A judge run that fails only the shape question spends no judge budget
  and never goes to the arbiter, so a corrected description is always
  read. A gate that fails only on it says to edit the body. An accepted
  judge gap waives the shape question as it waives the other questions.
- The risk question leaves the body rules to the shape question.
- The decision report and the receipt reuse no gate pass saved before
  this release, so each open PR gets one gate run with the shape
  question. The merge guard still takes a gate pass by commit.
- A shape failure never counts as breaking an accepted gap's condition,
  and a gate with a pending judge gap still says to edit the body.
- The judge's risk question accepts a changed row with an incident, or an
  uncovered row, that the Known issues section names, so the callout can
  stay within its 6 bullets.
- The judge reads the same body snapshot that the gate saves its pass for.
  As before, a saved pass is keyed on the merge-risk callout, so a later
  edit elsewhere in the body is checked at the next gate run.
- A sanity pass is due once the production lines at HEAD pass 1.5 times the
  lines at round 1, down from twice.

### A proxy that does not answer no longer takes Claude Code and Codex off it

_2026-11-27 · [#378](https://github.com/PostHog/hedge/pull/378) · [39fb4ae](https://github.com/PostHog/hedge/commit/39fb4ae119341462d0e9dfb65a450fbce5cc1c85)_

- While the hub's proxy does not answer, such as while the hub's tunnel to a
  devbox reconnects, `hedge cli-proxy check` passes for an agent whose
  settings hold Hedge's whole proxy route, and says so. `hedge apply` then
  keeps that route as it is. Without the whole route the check fails as
  before, so `hedge apply` adds no route while the proxy is silent. The check
  still fails when the proxy refuses the key or serves no model.
- Before, one silent answer during the hourly apply took the route out, so
  open sessions kept the proxy address without its key and failed with
  "Invalid API key".

### The merge gate says when it could not read a comment

_2026-11-27 · [#377](https://github.com/PostHog/hedge/pull/377) · [a09d963](https://github.com/PostHog/hedge/commit/a09d9635c8eccef4a6fb1b621528d6cbdf2bdd5f)_

- A comment whose body the merge-gate hook cannot read, such as a piped body
  or a file named by a shell variable (`--body-file $R`), still counts as a
  `/trunk merge` enqueue. Its refusal now starts by saying so, and tells the
  agent to give the body by its literal file path or as literal text.
  Before, it read like a refusal of a merge: an end-of-run report that names
  a pending merge looked like the cause, and the comment was not posted.

### An override refused for an older answer also says why the newer one failed

_2026-11-26 · [#376](https://github.com/PostHog/hedge/pull/376) · [a392acc](https://github.com/PostHog/hedge/commit/a392acc71088258426174d1cb3ab887a5149a7be)_

- When `hedge proof review --override '<date> "<words>"'` finds that an older
  answer with those words is already used, the error now also gives the
  reason it refused the newer answer.
- When the user answered a card that names the PR as a Markdown link, the
  error says to name the PR as plain owner/repo#n.

### A check that a person passes no longer turns into a ci gap

_2026-11-25 · [#363](https://github.com/PostHog/hedge/pull/363) · [888043a](https://github.com/PostHog/hedge/commit/888043ab2898b16bb3d451a91048067552682b91)_

- A new setting, `pull-requests.personChecks`, lists the required checks that
  a person passes on GitHub, as owner/name=check pairs, such as
  `PostHog/posthog=Visual Review gate / storybook`. No CI produces their
  result: someone accepts the visual change.
- `hedge proof gate` does not wait on such a check, does not count it red,
  and does not ask for a ci gap on it. This holds only when the PR's own
  base requires the check pinned to an app, requires its context once and
  no other check of its workflow, and no other app runs a check of its name.
- The CI line names such a check without its result, so a person passing it
  later leaves the gate as it was. GitHub still holds the merge until the
  person passes it.

### The merge card line names what the hold needs

_2026-11-25 · [#364](https://github.com/PostHog/hedge/pull/364) · [d5b2205](https://github.com/PostHog/hedge/commit/d5b22058aa05bc16ea35fb38c2bf8c66f4d40911)_

- When an agent accepted a gap, the `merge card:` line of `hedge proof gate`
  adds `held:` with each 🤖 decision as the merge-gate hook names it, such as `d-1a2b3c4d for live-run/prod-shape`.
  Copy those names into the merge card question: before, only the hook's
  refusal on a merge showed them. The line that `hedge proof receipt` prints
  has no `held:`, so copy the merge card from the gate's line.

### The merge card line, and a hold on gaps the agent accepted

_2026-11-25 · [#358](https://github.com/PostHog/hedge/pull/358) · [b7b7230](https://github.com/PostHog/hedge/commit/b7b72306ab139c49b43a05e3e2b7281aefc248e5)_

- A passing `hedge proof gate` prints one `merge card:` line, and
  `hedge proof receipt` prints it too: the merge-risk grade and door, with
  "one-way door" spelled out, the review rounds and final reads and how many
  ran past the review budget, each gap with who accepted it and why, each item
  under Known issues, and the minutes from opened to ready and from ready to
  this line. Copy it onto the merge card.
- The receipt writes the same summary at the top of its section of the PR
  body, as a **Merge card** line without the minutes to the card.
- A read past the budget now counts on the user's `--override` too. It does
  not take one of the agent's 3 reads.
- A gate pass records the gaps that an agent accepted with 🤖 decisions. The
  merge-gate hook refuses an enqueue or merge of that head until the person
  chooses "Merge" on a merge card that names the PR, its full head sha, and
  each held decision as the refusal names it, its id with every proof kind
  it accepts, such as `d-1a2b3c4d for live-run/prod-shape`:
  `hedge decision record --mark 👤 --class merge --pr <owner/repo#n> --condition '<full head sha>: merge card'`.
  The recorder refuses any other choice, and a question without that head.
  The answer lifts only the decisions its question named that way,
  so a gap that a decision accepts later still shows on a card. A push leaves
  it behind. A gate override for the head lifts the hold too.
- The hold covers repositories in `guards.merge-gate-exempt` too, which still
  need no gate pass. There, the hook reads the decision ledger on every merge,
  and refuses it when the ledger cannot be read. A 🤖 gap decision of the PR
  holds it until a gate pass at its head that read that decision shows no
  such gap.
- While the decision ledger cannot be read, the hook now refuses every
  enqueue and merge, since it cannot tell whether a gap an agent accepted
  holds the head. Before, a gate pass on this machine let it through.
- `hedge proof gate` saves its run and shares its pass before it reads the
  PR's timeline for the card line, so a slow GitHub read cannot keep a pass
  from counting.

### The landed gate survives a renamed required check, and the thread query costs less

_2026-11-25 · [#361](https://github.com/PostHog/hedge/pull/361) · [a5ec2ee](https://github.com/PostHog/hedge/commit/a5ec2eeca7507bd7fd2013693182e1ac2e0f8102)_

- `hedge proof gate --landed` no longer waits on a required check that never
  reported on a merged pull request when every ruleset that requires it
  changed after the merge. A renamed or new check in a ruleset opened a gap on
  every merged pull request before. The CI line names each such check as not
  judged. A check that reported still counts, and a check that classic branch
  protection also requires still waits.
- The review-thread query that `hedge proof gate` and `hedge pr bot-threads`
  send reads the viewer's 👍 from `reactionGroups` instead of a page of
  reactions, and asks for smaller pages. It costs 1 GraphQL point instead of
  about 100 on a pull request with few threads.

### Proof provenance is checked in code, and the judge asks less

_2026-11-25 · [#360](https://github.com/PostHog/hedge/pull/360) · [324c5f1](https://github.com/PostHog/hedge/commit/324c5f10a35a6203c63758f77b9ae91b04adc4b1)_

- `hedge proof run` now records the commit, exit 0, when the run started and
  finished, and the directory it ran in, beside the command. Records from
  before keep their runner mark.
- The gate prints that capture on each kind whose files all came from the
  runner at the commit it counts. The judge then learns that the kind's
  provenance is verified by code, and no longer fails it as typed by hand, as
  evidence of an earlier commit, or for how it was captured.
- Evidence now carries to HEAD across commits that change only test files no
  production file names, as the review already did, dev-observed evidence
  included. The gate line names the quiet commits. A changed snapshot that a
  production file names is not such a test file.
- When every file of the diff is such a test file, the judge learns the diff
  is test-only, so a critical path that only test files match does not make
  the Tier critical.
- A judge answer that fails a question without a reason, a high quality
  finding without a problem, and an error without a message still give the
  gate's last line a reason.

### A Waits guide, and a to-do for repeated guide headings

_2026-11-24 · [#357](https://github.com/PostHog/hedge/pull/357) · [b637bbf](https://github.com/PostHog/hedge/commit/b637bbfcc054b376688113669e2432b17d4af8c0)_

- The Orchestration pack writes a new guide, `~/.agents/guides/waits.md`. It
  says how a T3 thread waits on a pull request, a child task, another thread,
  a command, or its own schedule; who owns each open pull request and how to
  hand one over; and what Hedge's hooks check before a turn ends.
  If one of your own packs owns a guide named `waits`, rename it before you
  update, together with every section and reference that names it: two packs
  cannot own one guide, and a section that still names `waits` lands in the
  new guide.
- `hedge apply` and `hedge doctor` now report a pack section that repeats a
  heading of the guide it adds to, such as a second `Tests` in
  `coding-standards.md`, as a to-do. Hedge still writes the section. A
  section adds what the guide does not say, under a heading of its own, and a
  setting changes a rule.
- The Pull requests pack's rules no longer contradict **Ready on green**: when
  your agent instructions turn it on, the agent marks a pull request ready
  once it passes your gate.

### A wait needs something that wakes it

_2026-11-24 · [#350](https://github.com/PostHog/hedge/pull/350) · [8a1900c](https://github.com/PostHog/hedge/commit/8a1900c712f7743ded76b401bd806f33883930d9)_

- The question guard's Stop hook stops a top-level T3 thread once when its
  last line starts with ⏳ or 🔕 and nothing can wake it: no PR watch held
  until merge or on running checks, no running child task or thread wait, and
  no scheduled task bound to the thread. It tells the agent to call
  `watch_pull_request` with `until: "merged"`, keep the lane's child, or
  schedule the check. It runs after the proof check, and it never snoozes or
  settles the thread.

### A revoked app sign-in on the MCP gateway asks for a re-auth

_2026-11-24 · [#343](https://github.com/PostHog/hedge/pull/343) · [caad152](https://github.com/PostHog/hedge/commit/caad152361e31f89b0d1ea069022603944c21517)_

- When ChatGPT revokes the sign-in of a Codex app on the MCP gateway, such as
  the Slack bridge, a call that fails with `token_revoked`, `invalid_auth` or a
  like auth error now answers the agent with one line, such as `Slack needs
  re-auth: on the hub, run: hedge mcp-gateway sign-in slack`, in place of a
  bare 401. A tool list that fails this way gets the same line. MCPHub can
  still answer with its own error instead: when a JSON 401 stays after its
  retry, or when no tools were ever listed.

### A message steers a thread that waits on a question card

_2026-11-24 · [#353](https://github.com/PostHog/hedge/pull/353) · [5b76436](https://github.com/PostHog/hedge/commit/5b7643661fb6b52805a1177a36da690d150ff07a)_

- `hedge thread send` no longer turns `auto` into `queue` when the target
  thread waits on a question card or an approval, on this machine or a linked
  one, when the thread runs on Claude or Codex: T3 steers the turn, the card
  stays open, and the agent reads the message once the person answers. A
  slash command, such as `/goal`, and a message to a card thread on any other
  provider still go out as `queue`.
- The `question-guard` workflow no longer turns back a `t3_thread_send` to a
  thread that waits on a card. The prose-title card check stays.
- Hedge's own jobs that message threads, such as mail watch, review wait and
  library shares, follow the same rule.
- The base rule tells agents to omit `mode`, to leave a message that T3
  queued as it is, to queue a slash command and a card thread on another
  provider, and never to send `restart` to a thread that waits on a card.

### On `end`, the agent decides every round and gap

_2026-11-24 · [#352](https://github.com/PostHog/hedge/pull/352) · [017b9bd](https://github.com/PostHog/hedge/commit/017b9bdd7714036b4e7f2d7f3dd0ac9f593e4b08)_

- With `pull-requests.autonomy` set to `end`, `hedge proof` tells the agent to
  decide every review round and every proof gap alone, as a 🤖 decision: panel
  gaps, every gap kind on a critical pull request, and one-way doors included.
  `hedge decision record --mark 🤖` takes them, and the gate counts them. Only
  an ungraded pull request and a gap the user keeps owed stay with the user.
- A one-way door no longer stops the review loop at an escalation: it goes to
  the agent like any other round. This replaces the stop from the previous
  release. A saved `one-way-stop.json` is ignored on `ask` too, so on `ask` an
  escalation on a one-way door goes to the user again, as before that release.
- At the review budget, a treated budget included, `--agent` runs up to 3 more
  reads past it, one 🤖 review decision each, even when a read finds nothing.
  After them, hedge stops the loop and tells the agent to ask the user nothing
  about another read. Only review and proof-gap asks go to the agent: on a
  critical pull request, design, scope, deploy, secret and merge asks stay
  with the user.
- When the judge's arbiter stops the retries, the gate tells the agent to
  record a judge gap and decide it alone.
- A gate pass saved on `end` marks itself, in the local run and in the shared
  ledger. Once the profile is back on `ask`, the merge-gate hook does not count
  it: run `hedge proof gate` again.
- Otherwise, on `ask`, the default, nothing changes.

### The gate holds on an unanswered bot finding

_2026-11-24 · [#351](https://github.com/PostHog/hedge/pull/351) · [9cb444a](https://github.com/PostHog/hedge/commit/9cb444a5847430be79b80dab5f780729a53aaa3b)_

- `hedge proof gate` now reads the pull request's review threads on GitHub
  and fails while a review bot's thread is unresolved and has no answer from
  you: no reply of yours after the bot's last comment, and no 👍 of yours on
  it. This covers PostHog Review, the security review bot, ParameterAI, Veria,
  CodeQL and every other GitHub App. The refusal names each open thread by its
  URL. Fix it and resolve it with
  `hedge pr bot-threads --repo <owner/repo> --pr <number> --fixed <URL>`, or
  reply with why it does not hold.
- A person's thread does not hold the gate. `--landed` checks it too, so it
  cannot pass an open pull request past a finding.
- When GitHub cannot list the threads, the gate fails and says why.
- `hedge pr bot-threads` and the gate share one reader, and both now know the
  logins of these bots.

### A hard read budget for treated pull requests

_2026-11-23 · [#348](https://github.com/PostHog/hedge/pull/348) · [8e3fb5a](https://github.com/PostHog/hedge/commit/8e3fb5ad4de5ba748927c4e6a4fafeb68abfb9a3)_

- With `pull-requests.triage` on or `split`, a treated pull request gets a
  hard read budget: two reads on the standard path, on every tier, and three
  reads on the strict path. As with today's ceiling, a read that finds
  nothing to fix spends none of it. A control or excluded pull request keeps
  the profile's `pull-requests.reviewCeiling`. The profile's ceiling can lower a
  treated budget, never raise it.
- At the budget the usual stop holds: on `ask`, `--agent` cannot pass it, and only the
  user's `--override` runs another read. A finding listed under Known issues
  takes a `known` answer once the same budget is spent; `hedge proof respond`
  works the budget out at the current head, as the review does.
- `hedge proof review` prints the budget that applies as `budget` and stores
  it in `round.json` beside `triage`.
- With the setting `off`, the default, nothing changes.

### Conductor-managed lanes default to T3 subthreads

_2026-11-23 · [#341](https://github.com/PostHog/hedge/pull/341) · [2767a8f](https://github.com/PostHog/hedge/commit/2767a8fc7bf9472fa9c86eb8ab8ad45d890a4f77)_

- The `base` T3 guide, `orchestration` pack rules and docs, and the pinned
  `agent-skills` ref now default conductor- and coordinator-managed lanes
  (including Wayfinder `spec`, `task`, and `implement` stacks and critical
  loop lanes) to T3 `delegate_task` subthreads under the conductor's lineage,
  reserving top-level sidebar threads (`t3_thread_launch`) for side fixes,
  prototypes, grilling, and isolated dedicated threads. Conductors hold
  `watch_pull_request` on their subthreads' pull requests and wake the same
  subthread via `t3_thread_send` on CI, review, conflict, answer, or merge
  events.
- `hedge recover` now resumes failed T3 delegated subthreads whose owning
  ancestor is open (even when snoozed), while continuing to skip
  provider-native subagents and subthreads under archived, deleted, or settled
  parents.
- `hedge prune` now keeps a subthread's worktree (and protects it from early
  disk-pressure eviction) while an open ancestor holds an active PR watch on a
  pull request the subthread links.
- The `ask-guard` Stop proof check no longer blocks a conductor for pull
  requests linked by an open subagent in its own separate worktree, while still
  checking the conductor's own pull requests and shared-checkout subagents.

### Antigravity rules, skills, and Markdown link formatting

_2026-11-22 · [#335](https://github.com/PostHog/hedge/pull/335) · [7d0a15d](https://github.com/PostHog/hedge/commit/7d0a15dba3eee84795a884952ae72cd8eed2a0da)_

- `hedge apply` and `hedge refresh` now write the global rules file to
  `~/.gemini/AGENTS.md` (alongside `.agents/AGENTS.md`, `.codex/AGENTS.md`, and
  `.claude/rules/hedge.md`) and link every pack skill under
  `~/.gemini/config/skills/<name>` (alongside `.agents/skills/` and
  `.claude/skills/`), so Antigravity CLI and T3 Code Antigravity sessions load
  your global rules and skills automatically.
- The `communication` and `pull-requests` packs now state that Markdown links
  are never wrapped in backticks and that inline code is reserved for commands,
  flags, code symbols, and file paths.

## [v1.0.0] - 2026-11-22

### Final reads and the judge stop at the review budget

_2026-11-21 · [#322](https://github.com/PostHog/hedge/pull/322) · [c67800f](https://github.com/PostHog/hedge/commit/c67800f173a1238d7872108d678278da27773ca0)_

- At the review ceiling, `hedge proof review --scope final` no longer reads
  a production fix that came after the last read. It says the budget is
  spent and what to do: revert each commit of the PR since the last read
  that changes production code, never a merge of the base, and list the
  finding under `## Known issues`. The gate carries the revert. Only the
  user's `--override` runs one more read. A
  HEAD whose commits since the last read are only clean base merges and
  quiet commits, past what the gate carries, still gets its final read
  when those commits change files of the pull request.
- The judge in `hedge proof gate` fails at most
  `pull-requests.reviewCeiling` times on a pull request. After that the gate
  runs it no more and says the judge budget is spent. A judge gap on HEAD
  that a decision accepts ends it, as before. While an accepted gap rests
  on a condition, which no judge checks now, the gate names it and passes no
  judge gap: void the decision and decide it again without a condition, or,
  for a standing rule, have the user raise the ceiling. A cached verdict
  still shows.
  A gate holds the lock of the pull request's judge directory while it asks
  the judge, so a second gate at the same moment that finds no saved
  verdict for its inputs stops and names the process that holds it, and
  gates at once never pass the cap. That second gate keeps no run record
  and shares nothing to the decision ledger, so the merge gate counts the
  pass of the first gate on every machine. A gate run with `--wait` keeps
  the failure it shared when it read CI as running, and its failing run
  record. A gate whose
  process ended leaves its lock to the next gate.

### Closing-line auto-snooze removed

_2026-11-21 · [#329](https://github.com/PostHog/hedge/pull/329) · [1738d7e](https://github.com/PostHog/hedge/commit/1738d7e1efc9c874069f4fed48e8949deebb29c2)_

- Removed the `parking` workflow of the Orchestration pack, its six settings
  (`orchestration.waitMark`, `orchestration.snoozeMark`, `orchestration.checkMark`,
  `orchestration.doneMark`, `orchestration.waitSnoozeDays`, and
  `orchestration.timeZone`), the Stop hook's auto-snooze and detached
  `settle-after` process, and the closing-mark exemptions in the question,
  background-task, and proof stop checks. The Stop hook reads T3 only.
- Removed the 3-day re-snooze instruction and self-snooze (`snoozedAt`)
  heuristic from `review-wait`, and removed the wait-snooze advice from
  `settle-guard`. Any active snooze now counts as the person's own snooze.
- Pin protection and remote `hedge pr settle-check` stay in `settle-guard`:
  when the guard can read the target thread, agents still cannot settle or
  snooze a pinned thread, and may snooze an unpinned one when asked.

### A model row takes any T3 provider

_2026-11-21 · [#325](https://github.com/PostHog/hedge/pull/325) · [1b00316](https://github.com/PostHog/hedge/commit/1b00316a24d60d387e10e052b11617e608598547)_

- The `provider` of a model table row is the id of a T3 provider instance,
  such as `antigravity`. `claude` and `codex` still mean T3's `claudeAgent`
  and `codex` instances, and a row names Claude as `claude`, never as
  `claudeAgent`. T3 threads and tasks start on the instance as it is
  named, with no effort option, because Hedge knows the effort option of
  Claude and Codex only.
- `hedge proof` and `hedge dream` run their models with the claude or codex
  CLI. A row of another provider fails there with a sentence that names the
  row, and counts as neither the Claude nor the GPT family.

### Packs and profiles turn on T3 provider instances

_2026-11-21 · [#325](https://github.com/PostHog/hedge/pull/325) · [1b00316](https://github.com/PostHog/hedge/commit/1b00316a24d60d387e10e052b11617e608598547)_

- A `t3` config entry whose key is `providerInstances.<id>` turns on one T3
  provider instance, such as `antigravity` or `muse`. Its value holds the
  `driver`, `enabled`, and an optional `config` with a `binaryPath`. A
  `binaryPath` that starts with `~/` is under the user's home. T3 Code does
  the install and the sign-in of the provider, or a human step of the pack
  does.
- Hedge sends each instance to T3 Code as one upsert when T3 does not hold
  the declared value: a new instance, a changed declaration of an instance
  Hedge set, or an instance the user hands over with `--adopt`. It never
  touches an instance the profile does not
  declare, such as the `claudeAgent` instance that recovery binds, or one it
  declared before. Removing an entry leaves the instance as it is in T3; turn
  it off in T3 Code's settings.
- A pack that declared the whole `providerInstances` key must move to one
  `providerInstances.<id>` entry per instance: Hedge refuses the whole key,
  and never removes the map that an older engine recorded. After the move,
  Hedge keeps each instance of that map as the user's until
  `hedge apply --adopt .t3/userdata/settings.json`.
- An instance id, its driver, and a model row's provider follow T3's slug
  rule: a letter, then letters, digits, `-` or `_`, 64 at most. The names
  `constructor`, `prototype` and `__proto__` are refused. The ids
  `claudeAgent`, `claude` and `codex` and the driver `claudeAgent` are
  refused: model rows and Claude recovery own them.
- An instance holds only `driver`, `enabled` and `config`, and its `config`
  only a filled `binaryPath`, because T3 rewrites or redacts the other fields
  when it stores or serves the instance.
- Hedge compares the whole instance. A field the pack drops leaves the
  instance, and a field the user adds is kept and reported as drift.
- When T3 refuses an upsert, `hedge apply` fails, reads T3's settings again,
  and reports and saves as Hedge's only what that read shows. When that read
  fails too, Hedge keeps each upsert T3 acknowledged as its own, and says it
  could not read them back.
- Claude recovery binds T3's implicit `claudeAgent` instance also when the
  settings list only other instances.

### A final read never reads nothing

_2026-11-21 · [#321](https://github.com/PostHog/hedge/pull/321) · [4e409a8](https://github.com/PostHog/hedge/commit/4e409a8e4488e7aeb38774a366be0a0b52b051ee)_

- `hedge proof review --scope final` refuses a final read when the commits
  since the last read change no file of the pull request, as after a clean
  merge of the base. It says whether `hedge proof gate` carries the review
  to HEAD. Before, the read ran on an empty diff, and the judge could count
  that read against a gap's condition.
- It also refuses a final read when `hedge proof gate` carries the review to
  HEAD across clean merges of the base, as it did for test-only commits and
  reverts. `--agent` or the user's `--override` still reads it, unless the
  range is empty.
- The diff of a fixes round or a final read keeps a file that a commit puts
  back to the base's text. Before, it left such a file out as if a merge of
  the base had brought it in.
- When the judge finds the condition of a standing rule broken, the gate
  names the standing rule and asks to meet its condition. Before, it called
  the rule a decision and asked to void it with `hedge decision void`, which
  takes only decision ids. When a decision breaks too, the gate names both
  steps.

### Threads that ask in prose

_2026-11-21 · [#308](https://github.com/PostHog/hedge/pull/308) · [e809185](https://github.com/PostHog/hedge/commit/e809185d91958e96306a3cc6a4c0a1f86e82491d)_

- The setting `orchestration.proseTitles` names title starts, such as `⚠️, 🚨`,
  of threads that a job queues messages into. Such a thread may end its turn
  with a decision in prose, and the question guard denies its question cards,
  so a pending card does not hold the queued messages. When T3 cannot be read
  or the guard's kill switch is on, cards pass as before.

### A fresh judge scores the growth

_2026-11-20 · [#303](https://github.com/PostHog/hedge/pull/303) · [305b7f2](https://github.com/PostHog/hedge/commit/305b7f25215d4a72924954aeaf98067dfa67db99)_

- When the production lines at HEAD pass twice the lines at round 1, a fresh
  bloat judge reads the Problem section of the pull request, the round-1 diff
  and the HEAD diff. It has no part in the review loop. It returns the share
  of HEAD's production lines that the problem does not need, and the hunks it
  would cut. `hedge proof review` prints both with the sanity pass it asks
  for: cut those hunks or justify each. The judge runs once per HEAD, with the
  model of the model table's reviewer row, and `HEDGE_PROOF_BLOAT_JUDGE`
  replaces it.
- The Sanity pass cell of the end table shows the growth ratio and the
  cuttable share, such as `×2.4, 30% cuttable`, before the latest pass.

### Decide alone, and show one table at the end

_2026-11-20 · [#296](https://github.com/PostHog/hedge/pull/296) · [16e700a](https://github.com/PostHog/hedge/commit/16e700aa492e9fa42720936c170bdc04b8ca7cd6)_

- The setting `pull-requests.autonomy` sets how often an agent asks about a
  review round or a proof gap. `ask`, the default, keeps the question. With
  `end`, `hedge proof` tells the agent to decide alone as a 🤖 decision, and
  the user reads each one under Decisions in `hedge decision report`.
- A one-way door, an ungraded pull request, a panel gap, and a product gap on
  a critical pull request still go to the user.

### The review loop stops on its own

_2026-11-20 · [#295](https://github.com/PostHog/hedge/pull/295) · [26ff15a](https://github.com/PostHog/hedge/commit/26ff15a9a86c36a1d654df9f47788788f3ac5ea1)_

- A review round runs after another review only when the latest review found
  a blocker or major in production code that the pull request introduced.
  Otherwise `hedge proof review` refuses the round, and only the user's
  `--override` runs it. Give the fixes a final read instead. The first panel
  of a pull request still runs.
- The reviewer reads that behaviour the base has too is not a blocker or a
  major. Such a finding is a minor that starts with `[base]` and cites the
  base line.
- When the production lines at HEAD are more than twice the lines at round 1,
  the next round waits for a sanity pass: cut the pull request back to base
  behaviour, or justify the growth with
  `hedge proof sanity --verdict cut|justified --reason '<why>'`. The end
  table shows the latest pass.

### One end table for the review and the skipped proofs

_2026-11-20 · [#294](https://github.com/PostHog/hedge/pull/294) · [211283c](https://github.com/PostHog/hedge/commit/211283cb05931ab971099334342fa4980908f87a)_

- The proof receipt and `hedge decision report` print one table: the review
  rounds and final reads, the production lines at round 1 and at HEAD with
  tests and docs apart, and each skipped proof with its reason and who
  accepted it. `hedge proof gate` measures the lines and saves them, so the
  table holds a pull request once a gate ran at its HEAD. A gate saved by an
  older Hedge no longer counts, so run `hedge proof gate` again once.

### The Security pack reads Wiz

_2026-11-20 · [#297](https://github.com/PostHog/hedge/pull/297) · [349a97e](https://github.com/PostHog/hedge/commit/349a97e8908064748bd57ca18c0fbf92af03836a)_

- The new **Security** pack has one workflow, `wiz`, off by default. Agents
  on every box read Wiz issues, threats, vulnerabilities and cloud inventory
  through the hub's MCP gateway. The hub signs in to Wiz once, with
  `hedge mcp-gateway sign-in wiz`, and asks for read access only.

### Setup never waits for proxy subscriptions

_2026-11-20 · [#284](https://github.com/PostHog/hedge/pull/284) · [8ca58db](https://github.com/PostHog/hedge/commit/8ca58db9ddefd0bbddf36a17014cd8080749c84c)_

- On a hub with own-account balancing, `hedge apply` and `hedge setup` no
  longer fail while the proxy holds fewer of your own Claude or Codex
  subscriptions than `hub.proxyAccounts`, none included. The proxy installs
  and runs, and `hedge apply` and `hedge doctor` show a `To do:` line with
  the login command. `hedge cli-proxy accounts` counts the subscriptions
  that work. A subscription whose login expired still does not count, and
  `hedge cli-proxy doctor` still warns about it.
- Each machine keeps Claude Code and Codex on their own sign-ins until the
  proxy serves them. While the proxy answers but holds none of an agent's
  subscriptions, its route check is a `To do:` line, not a failure.
  A node that holds no proxy key from the hub yet, such as one that
  `hedge devbox add` set up, also shows one `To do:` line, not a `Fix:`.
  It names the hub step that adds a subscription, and says that
  `hedge cli-proxy doctor` on the hub prints the command that hands the
  node its key. The route stays out of the node's provider files until
  then. On the hub, a missing key is still a failure.
  `hedge cli-proxy connect` saves the key on a node in that case, so the
  first `hedge apply` after the proxy serves an agent sends it there.
  When the hub hands a box over while the proxy serves none of its agents,
  the hub says, after it runs `hedge apply` on the box, that the box keeps
  its own sign-in until the proxy serves it. On the both plan, `hedge doctor` fails while a
  Codex subscription works but the proxy serves no Codex model. A proxy
  that is down, refuses the key, answers without a model list, or runs a
  plugin Hedge did not install still fails `hedge doctor`.
- A pack check can name a `todo`: when its command exits 4, Hedge prints
  it as a `To do:` line, keeps the config that waits for the check out, and
  fails neither apply nor doctor.
- Apply now writes the provider settings, Claude plugins and MCP servers
  once, after the steps. Just before, it runs each check with a `todo`
  and each check that config waits for, and decides that config from
  those results. So a hub whose proxy was stopped routes Claude Code in
  one apply, and a route never stays at the end of an apply whose check
  found the proxy unsafe. A route that an earlier apply wrote stays while
  the steps run. When an adapter that runs before the steps fails, such
  as Jobs on a job id it refuses, apply still decides and writes the
  provider settings, then fails with that adapter's error. When the
  provider settings fail as well, apply names both errors, that adapter's
  first.
- On the hub, `hedge cli-proxy check` and `hedge cli-proxy check codex`,
  the checks that Hedge's routes wait for, fail while
  `hedge cli-proxy doctor` finds the proxy unsafe: a plugin Hedge did not
  install, panel files that do not match their pins, or, with the Proxy
  panel off, a panel page or plugin that is still there. A link at either
  panel path fails them too, and the check says to remove the link, then
  run `hedge cli-proxy install`. Apply then leaves the route out, or takes
  Hedge's route out. So a hub whose proxy has such a plugin never routes
  Claude Code or Codex to it, and a route that an earlier apply wrote
  leaves at the next apply. A route to a safe proxy stays in place, and a
  `hedge-proxy` Codex table of your own stays.
- `hedge cli-proxy connect` no longer writes Claude Code or Codex
  settings, and runs nothing. It saves the proxy key and says to run
  `hedge apply`, which writes the route and records it. So every route
  that Hedge writes has a record, and turning balancing off takes it off
  at the next apply. When the hub hands a box over, it runs `hedge apply`
  on the box after connect, as one more SSH step with the same time limit
  as the others. When that apply exits nonzero, a timeout included, the
  hub says only the exit code and `hedge box run <box> -- hedge apply`,
  and nothing about the box's sign-in. Only after the apply exits 0 does
  the hub read its proxy lines: when they show that the proxy lists no
  model for an agent, or that the agent cannot reach the proxy, the hub
  says the agent there keeps its own sign-in.
- Hedge removes a Claude Code or Codex setting only when its own record
  says Hedge wrote it. It no longer removes a setting because it points
  at the proxy port 8317. So a Codex provider table of your own, of any
  name, stays with its selector.
- The route to the proxy is one unit: the Claude proxy address and key
  helper, or the Codex `hedge-proxy` selector and table. Apply writes all
  of it or none of it, so it selects no `hedge-proxy` table of your own.
  It removes it together too. When your profile or another pack sets a
  key over any part of the unit, or the route check drops a part, the
  whole unit leaves the plan, for `hedge apply` and `hedge doctor` alike.
  So a profile that sets only its own `env.ANTHROPIC_BASE_URL` gets no
  Hedge key helper beside its gateway, and the gateway never receives
  the hub's proxy key.
- Hedge's route leaves with the settings that only work through it. Each
  time apply removes it, because balancing is off, its check fails, or
  the pool is empty, it also removes a Claude credential beside Hedge's
  proxy address, such as your own `ANTHROPIC_AUTH_TOKEN`, and a Codex
  `model_provider = "hedge-proxy"` beside Hedge's table. So no key goes
  to Anthropic, and Codex selects no table that is gone. A `To do:` line
  names each removed setting, never its value, and says only what apply
  removed. The backup in `~/.local/state/hedge/backups`
  holds the file as it was. Only Hedge's own proxy values form the
  route. The route leaves when a file holds Hedge's proxy value before
  apply and another value or none after it, so a gateway from your
  profile in place of Hedge's proxy address also takes a proxy token
  beside it out, with its `To do:` line. A credential beside the route stays only while its value equals
  the value a pack sets for it now. So a key helper your profile sets in
  the same apply stays and is recorded. A value that differs, such as a
  helper you edited or a proxy token you set by hand, leaves with the
  route even when your profile sets that key, and the `To do:` names it.
  The next apply sets your profile's value. A gateway and key helper from
  your profile are set and removed one by one, as before.
- Only the Hub pack may set Hedge's proxy values:
  `model_provider = "hedge-proxy"`, the `hedge-proxy` Codex provider
  table, `http://127.0.0.1:8317` as the Claude
  `env.ANTHROPIC_BASE_URL`, and `cat "$HOME/.config/hedge/cli-proxy.key"`
  as the Claude `apiKeyHelper`. When your profile or another pack sets one of
  them, Hedge refuses the profile when it loads, and the error names the
  pack and the setting. So no selector of yours can point at Hedge's
  table after the table leaves, and no helper of yours sends the hub's
  proxy key to Anthropic. T3 keys hold no proxy value, so Hedge does not
  check them.
- When an adapter that runs before the steps fails, or a later part of
  the provider config step fails after the settings write, such as a
  malformed `provider-plugins.json`, the error that apply throws holds
  the `To do:` lines from the provider settings it wrote.
  `hedge doctor` reads one result of each check for both the config and
  its line.
- When `hedge cli-proxy connect` fails on a box, the hub names the box and
  the exit code, and the commands that hand over the same key again and
  apply it:
  `hedge box run <box> -- hedge cli-proxy connect < ~/.config/hedge/cli-proxy.key, then hedge box run <box> -- hedge apply`.
  It never prints the box's output. When `hedge apply` on the box exits
  nonzero, the hub names only the exit code and the command to see why,
  as for a failed connect.
- The `Connect <node>:` command that `hedge cli-proxy doctor` prints now
  runs `hedge apply` on the node after connect, and the Provider recovery
  note of the Hub pack says so.
- The notice that a Codex plugin is yours now no longer fails
  `hedge doctor`, as for a Claude plugin.

### A smaller pack set

_2026-11-20 · [#284](https://github.com/PostHog/hedge/pull/284) · [8ca58db](https://github.com/PostHog/hedge/commit/8ca58db9ddefd0bbddf36a17014cd8080749c84c)_

- Base and Hub are in every Hedge. The site shows them first, without a
  switch, and then groups the picks: how your agents work, what they know,
  and what they reach.
- The Pull requests pack is now titled Quality gates. It also holds the QA
  swarm, the quality loop, the signal loop, the PR digest, `impact`, and
  `codebase-design`. Orchestration keeps maps, side threads, and parking.
- The Context library pack is now part of Memory, and Dream moved from Hub
  to Memory. Memory is in the Everyday preset. The library waits until you
  set `context-library.repo`, and setup no longer asks for it.
- The Recovery pack is now the `provider-recovery` workflow of the Hub pack.
  It needs own-account balancing.
- A profile that still lists `context-library` or `recovery` keeps working.
  Hedge reads the old name as the new pack, turns on only the old pack's
  workflows, moves the step ledger to the new name, and leaves the profile
  as it is. `hedge packs --add` and `--remove` take the old names too.
- Picking Slack, Paging, Memory, or Guards turns on its main workflow. A
  profile from before keeps those workflows off: the next save writes
  `false` for each one it never set, once.
- The Integrations pack stays, but the site no longer shows it.
  The Everything preset still has it.

### Hedge is cloud only

_2026-11-20 · [#284](https://github.com/PostHog/hedge/pull/284) · [8ca58db](https://github.com/PostHog/hedge/commit/8ca58db9ddefd0bbddf36a17014cd8080749c84c)_

- Hedge runs your agents on a hub and one or more nodes in the cloud. The
  Mac and the phone run only the T3 Code app. The "Mac only" setup is gone
  from the site, `SETUP.md`, the presets, and the docs.
- On a Mac, `get.sh` installs nothing. It only stops and turns off the
  launchd jobs of an earlier Fleet or Hedge there, checks that launchd keeps
  them off at the next login, keeps their files, and points at the setup
  page. The Fleet notice and a failed `hedge update` on a
  Mac point there too.
- The setup agent creates the hub and the nodes with one `coder create`
  each, with every template parameter given and the profile repo as
  dotfiles. `scripts/check-workspace.sh` then checks that each workspace
  runs with no stop time, and the disk size, region, instance type, and
  dotfiles repo of its build. It takes no private value and prints no value
  and no token. The person changes a parameter in the workspace's
  **Settings → Parameters** in the Coder web app, never with the Coder CLI. The agent sets Hedge up on
  the hub over SSH, names the hub right after `hedge setup`, and adds the
  nodes from the hub.
- On a box without a browser, ChatGPT signs in with a device code, and
  Claude in a terminal. When device code sign-in is off, setup says how to
  turn it on, or how to sign in over an SSH port forward.
- Setup starts a new ChatGPT sign-in only when Codex says the old one is
  gone. When Codex cannot tell, setup keeps the sign-in and says why. It
  reads the Codex credentials store from `config.toml` as TOML.
- Setup takes the profile's new commits when it starts, before it reads
  your answers, so a rerun keeps what another machine pushed before it. When
  it cannot reach the profile's origin, it says so and goes on with the copy
  on the machine, as it did before this fetch. The Git error that it prints
  leaves out a user name and password in the origin's address. When
  another machine pushes first, setup stops and keeps its commit. It says to
  commit or discard the changes in the checkout that are not committed, to
  bring it up to date with `git -C <profile> pull --rebase`, or to drop its
  commit when it made one, and then to run the same command again. Two machines that
  save the same profile at the same time can overwrite each other's
  answers, as before.
- Setup takes and saves the profile only on `origin`. When the checkout's
  branch tracks a local branch or another remote, setup stops before it
  commits and says to point the branch at `origin`.
- `scripts/template-parameters.sh` prints a default only for a number, a
  `bool`, or a parameter with a fixed list of values, so no free-text
  default, such as a key, reaches the agent's output.
- Each page of the site carries its own script and styles, so a cached page
  always runs its own script.
- `hedge devbox add` signs a node in to Coder only at the hub's own Coder
  address, and only over HTTPS, checked with no redirect followed. The
  node's own Coder CLI signs in with `coder login --use-token-as-session`:
  the new token goes over SSH on standard input into the environment of
  that one command, never into an argument. It installs a missing Coder CLI
  only from that address over HTTPS, only from an HTTP 200 answer with no
  redirect, and only after the downloaded CLI runs. When the node does not
  reach that address over HTTPS, it makes no token and names the sign-in
  the person does there.
  Before it runs any Coder command on the node, it checks the node's Coder
  `url` and `session` paths and its environment with the shell alone. When
  a path is not a plain file, `CODER_URL` or `CODER_SESSION_TOKEN` is set,
  or the node is signed in at another address as another user, it leaves
  that sign-in alone, makes no token, installs a missing Coder CLI as
  above, and lists the sign-in among the steps for the person. That step
  names the paths to move aside and the variables to remove first. It
  prints no command when the hub's Coder address is plain HTTP, and says so
  when the Coder CLI could not be fetched from the hub's Coder address. It
  runs `coder login` and `coder config-ssh` on the node under
  `timeout -s KILL`. 2 minutes after the command starts on the node, it
  kills them there, with the processes they started that are still in
  their process group. For a connection that stops answering, the hub
  stops its SSH call 150 seconds after it starts that call, and that time
  includes the SSH setup. It removes the token when they fail or time out,
  under `timeout` too: the removal gets TERM after 1 minute, and KILL 10
  seconds after that. When the removal fails or times out, it names the
  token and the command that removes it.
  After the node applies the profile, it asks the node's
  `hedge doctor --to-do` which steps are left. When the apply passed and
  the node finds nothing but those steps, it goes on with the sign-ins,
  T3 Connect and the link, and ends with a list of them, each with its
  command, and a line to run `hedge apply` on the node after them. It runs
  none of them itself. When the apply failed, or the node finds anything
  else, it stops at the profile step, with what `hedge doctor` there
  found. A node with an older Hedge, which has
  no `--to-do`, finishes the step and points to `hedge doctor` there. A
  rerun keeps a node engine that runs the hub's engine commit, when its
  `hedge` command runs. When T3 Code on the hub reaches the node, it says
  so, and does not ask for `hedge peers link`.
- `hedge doctor --to-do` prints the steps left for the person as JSON, and
  before it the other findings. It exits 1 when there are other findings.
  A step that Hedge repairs itself is a finding, never a step for the
  person.

### The review budget

_2026-11-20 · [#287](https://github.com/PostHog/hedge/pull/287) · [97ed670](https://github.com/PostHog/hedge/commit/97ed6707e8119799c16437a990059b6d02bcc19d)_

- Only a review that leads to fixes spends the review budget. The budget
  reads findings with the parser of `hedge proof gate` and
  `hedge proof respond`, so a finished review spends exactly when the gate
  asks for an answer to one of its findings. A review with only minor and nit
  findings spends nothing. A blocker, a major, a finding without a severity,
  and a `TESTS` item count, and an unfinished review counts. An item reads as
  minor or nit in the form `- file:line | minor | ...` and in the forms
  `1. minor, file:line: ...` and `1. nit: file:line ...`.
- Every item under the `TESTS:` heading of a review or a panel lens needs an
  answer and spends the review budget, even when it starts with `nit` or
  `minor`. Only a finding above that heading can read as minor or nit. A line
  that starts with `TESTS` opens the block, as before, so a nit below a prose
  line such as `TESTS pass under Bun.` needs an answer too.
- A prose finding that a review writes beside only the notes of its Anchor
  check is a finding. It gets the number after all other items, so an answer
  that an older hedge took still answers the same item.
- The ceiling never refuses a final read of a HEAD that `hedge proof gate`
  does not carry. It asks the gate's own question, from the same reviews,
  whatever `--base` names. A blocker or major that the read finds still
  counts, so the fixes rounds after it stop at the ceiling.
- A final read without `--agent` stops with "HEAD needs no final read" only
  when the gate carries HEAD across quiet commits, whatever `--base` names.
  Its advice names only the retries that can run: `--agent` only while the
  budget is left, and no retry while a review is unfinished.
- `hedge proof respond` takes a "known" answer only when the finished reviews
  that count reach the ceiling. A review counts when the gate asks for an
  answer to one of its items: a blocker, a major, a finding without a
  severity, or a TESTS item. An unfinished review does not count here, so a
  review that later finishes clean never leaves a "known" answer below the
  ceiling.
- A new review reads the PR's reviews and reserves its round while it holds
  a lock on the PR's reviews directory, and holds the lock only for these
  file reads and writes. Git, GitHub, and the arbiter run outside the lock.
  When another review started or ended meanwhile, it reserves nothing and
  asks you to run it again. This holds also when a dropped review comes back
  under the same name and phase: each reservation has its own id in
  `round.json`. A reservation or findings file that hedge cannot read for
  any reason other than a missing file stops the command with the read
  error, so the budget is never counted short. A review that
  finds the lock held stops and names the holder. This lock, a round lock,
  and a panel slot follow one rule: hedge takes over the lock when the
  process that holds it is gone. When ten takeovers of the budget lock or
  a round lock in a row stopped before they ended, the command stops, names
  the lock files, and gives the `rm` command that clears them. A stuck
  panel slot counts as taken. A
  final read takes the next free name in the reviews directory, so a
  leftover directory without `round.json` never blocks it.

### Fleet is now Hedge

_2026-11-20 · [#276](https://github.com/PostHog/hedge/pull/276) · [3f9855c](https://github.com/PostHog/hedge/commit/3f9855c0e0a127d61f7ebc699f873b2ad4f8baa5)_

- The product and its command are now Hedge and `hedge`. `get.sh` points
  `fleet` at the same command, so the habit from before the rename keeps
  working.
- To upgrade, run
  `curl -fsSL https://raw.githubusercontent.com/PostHog/hedge/main/get.sh | sh`
  once. It makes a fresh checkout of the engine in
  `~/.local/share/hedge/engine`. It never reuses the old checkout. It ignores
  a `FLEET_ENGINE_DIR` or `HEDGE_ENGINE_DIR` that leads into a Fleet path, by
  its real path, or that is the Fleet checkout: its launcher is `fleet`, or
  its remote is `fleet-engine`. It stops when a Hedge folder is a link into a
  Fleet path.
- Hedge moves only a Fleet engine in `~/.local/share/fleet/engine`. When
  Fleet's `~/.local/bin/fleet` command, the one with the installer's
  `# Fleet` line, runs an engine in another folder, or names a folder that
  Hedge cannot read, such as one with an escaped apostrophe, `get.sh` stops
  before it changes anything and names the folder. `hedge retire-fleet`, its
  dry run, and `hedge apply` refuse on such a machine too. Stop Fleet's
  services, cron jobs and `fleet:` tasks by hand and delete
  `~/.local/bin/fleet`, or move the engine to `~/.local/share/fleet/engine`
  and change the path in `~/.local/bin/fleet` to match, then run `get.sh`
  again. A `~/.local/bin/fleet` without the `# Fleet` line is not Fleet's,
  and Hedge ignores it. When `~/.local/share/fleet/engine` itself is a link,
  `get.sh`, `hedge retire-fleet`, its dry run, and `hedge apply` refuse the
  same way and name the link.
  Stop Fleet by hand and delete the link, or move the engine into its place.
- On the first run, `get.sh` first runs `hedge retire-fleet`, also with
  `--install-only`. When it cannot show that each piece of Fleet stopped, it
  copies and applies nothing and exits 1. Stop what it names by hand, or
  start T3 Code for a task, then run `get.sh` again.
- Once Fleet is stopped, `get.sh` copies the setup from before the rename: the
  profile checkout, the machine file, `~/.config/fleet` with the secret store
  and its event log, Slack's queued launches and the events it handled, the
  SSH key, the step ledger, and the credential folders of the hub proxy,
  the MCP hub, and the hub's HTTPS share. It points the machine file at the
  profile copy only when the copy is the same repository at the same commit
  and loads as a profile. Else it drops the profile and the setup progress
  from the machine file, and setup starts again. It never copies the engine, locks, logs, run state,
  caches, or `node_modules`. It copies each file on its own with its mode,
  skips links, and stops when a link is on the way to a new path. It never
  replaces a file. It copies each missing file into a `~/.config/hedge` that
  was there before, such as the one `hedge devbox add` makes, and leaves any
  other new folder that was there before as it is.
  An import that stopped part way copies the rest on the next run.
- Then `get.sh` runs `hedge apply`.
  `hedge retire-fleet` finds the launchd agents `dev.fleet.*` and
  `com.fleet.*`, the systemd user units `fleet-*`, the `fleet-mcphub`
  container, the `# fleet:` crontab entries, the T3 tasks `fleet:*`, and the
  commands of Fleet's jobs that still run, such as one that cron started. It
  leaves the `fleet-heavy.slice` and any other slice alone, because a slice
  runs nothing by itself. It stops and turns off each one, keeps its files, and checks each one again:
  a launchd agent must be unloaded and disabled, the container stopped with
  the restart policy `no`, and each `# fleet:` entry gone from the crontab.
  It keeps the other crontab entries. It stops a running job command with
  `SIGTERM` and waits up to 10 seconds for it to end. When systemd cannot
  list its unit files, retire fails. While T3 Code is stopped, it reads the
  tasks T3 Code saved, and a `fleet:` task that is on there fails it. A T3
  Code store without a task table holds no tasks. When it cannot show that a
  piece is stopped, it names it and exits 1.
- `get.sh` with `-- --dry-run` is a preview: it neither copies nor stops the
  setup from before the rename, and it names each piece of Fleet that still
  runs. With `--profile`, it also previews the apply. Without `--profile`, it
  runs no setup. `hedge retire-fleet --dry-run` names the same pieces. An
  engine from before `retire-fleet` took `--dry-run` is never asked to list
  them, so a preview at such a `--ref` stops nothing.
- `hedge retire-fleet`, its dry run, and both checks in `hedge apply`, for
  Fleet's jobs and for its `fleet:` T3 tasks, act only on a machine with a
  Fleet engine install in `~/.local/share/fleet/engine`. `get.sh` points
  `fleet` at Hedge only after retire, never in a preview. On any other
  machine, such as
  one that runs a private Fleet copy, retire stops nothing and says that the
  machine has no Fleet engine install, and apply does not wait for that
  copy's `fleet-*` units or `fleet:` tasks. They do not look up the
  account's home folder there.
- To go back to Fleet, follow "Go back to Fleet" in `SETUP.md`.
- `hedge apply` starts nothing while a piece of Fleet still runs, or while it
  cannot tell. It checks before it fetches a source or writes the machine
  file. It names each piece and says to run `hedge retire-fleet`.
  Right before it adds the `hedge:` T3 tasks, it checks T3 Code again, so a
  `fleet:` task that T3 Code turned on as it started during this apply stops
  it. There is no handoff and no rollback: Fleet stops first, then Hedge
  starts.
- `hedge apply` exits 1 when a service, timer, cron job or T3 task it starts
  does not start, when a pack step fails in any pack, and when a check that
  Hedge repairs still fails after the repair. It still runs the other parts.
  `get.sh` keeps its retry marker until apply exits 0, so an identical retry
  after a failed apply runs apply again.
- `hedge doctor` names each piece of Fleet that still runs and fails.
- `hedge devbox add` refuses a profile that pins an engine from before the
  rename, and a box whose `~/.config/hedge` or its `machine.json` is a link.
  Set `engine.ref` in the profile to a Hedge release, or move the link away.
- `hedge update` keeps the engine's origin when the profile still names
  `PostHog/fleet-engine`, so a Hedge checkout never looks like Fleet's.
- `hedge update` refuses an engine ref whose commit has no `hedge` launcher
  file before the checkout moves, and records nothing. Only a regular file
  named `hedge` counts, not a folder or a link. It writes or removes its
  update notice only after the new engine's packages installed, so a refused
  or rolled-back update leaves the notice as it was. It writes the notice
  only to a regular file in a real folder. Before the checkout moves, it
  checks `~/.local/state/hedge`, where `hedge apply` keeps its state. When
  that folder or a folder above it is a link, a file or anything else that is
  not a real folder, `hedge update` names the path, moves nothing and exits 1.
  It checks those folders again just before it writes the notice. When a
  folder changed into a link in between, or only `update.json` is a link,
  leads into Fleet's state folder or cannot be written, it skips the notice
  with a warning and the update goes on. It never writes Fleet's state.
- `hedge update` runs apply with the profile it pulled.
- `hedge update` and `hedge refresh` use the Hedge copy of a profile that the
  machine file still names in a Fleet path, or refuse, before they pull.
- Hedge operations that change the machine take an `flock` lock on
  `~/.local/state/hedge/hedge.lock`. The system lets go of it when the
  process ends, so an import or apply stopped with Ctrl-C does not block the
  next run.
- An engine that runs from a Fleet path, such as `~/.local/share/fleet/engine`
  after the old updater pulled this release, changes nothing. It prints
  `Fleet is now Hedge. Run: curl -fsSL https://raw.githubusercontent.com/PostHog/hedge/main/get.sh | sh`.
  Its scheduled jobs exit 0, so they raise no alert. Its hook runner blocks
  each `PreToolUse`, `PostToolUse` and `UserPromptSubmit` event with exit 2
  and the notice, because the guard hooks behind it do not run, and lets
  other events pass. Every other command exits 1. It checks the path as
  written and with its links resolved.
- Hedge never writes, owns, or removes a file under an old name. It never
  uses or writes a profile in a Fleet path: `hedge apply --profile` uses the
  Hedge copy or refuses, and `hedge set` writes only to the copy. `hedge
  prune` never touches a worktree in a Fleet path, or one whose Git folder is
  in a Fleet path. A Hedge copy of a profile counts only when it is a
  checkout of the same repository, with the commit the old profile is at.
  The profile and machine writers also refuse a file that links into a Fleet
  path. Delete the old paths when you no longer need them.
- Hedge still takes what Fleet wrote: the `fleet-management` key of MCPHub, the Claude key helper and the
  `fleet-proxy` Codex provider of `fleet cli-proxy connect`, a T3 Claude
  instance bound to `~/.config/fleet/recovery/claude`, a gateway upstream
  marked "Added by Fleet", Node links in `~/.local/bin` that point into
  `~/.local/share/fleet/node`, which Base's `node-runtime` step links to
  Hedge's package, since its check `hedge install-node --check` fails while
  they are there, a Codex
  install under
  `~/.local/share/fleet/codex` that Base and the nightly update move to
  Hedge's own, a `fleet-proof-receipt`
  block in a PR, and Git allowlist helpers that say "Fleet blocked Git
  access". The exit-status guard also checks `fleet proof` and
  `fleet heavy --`.
- Crontab lines and T3 worktree scripts from before the rename are replaced
  by the new ones.
- Hedge never edits or removes a `# fleet-hub-tunnel` line in `/etc/hosts`.
  Hedge's own line is `127.0.0.1 <host> # hedge-hub-tunnel <home>`, where
  `<home>` is the `HOME` that installed it. `hedge ssh-tunnels install`,
  `remove`, `left` and `doctor` act only on the line that ends with this
  `HOME`. So a run with another `HOME` does not change the hosts file or call
  `sudo`. Install keeps a Fleet line, or a line of another home, that maps the
  host to `127.0.0.1`. When such a line maps the host to another address,
  install stops, as it does for a line the person wrote.
- A profile with `fleet.json` and no `hedge.json` still works. Each `FLEET_`
  variable still works while its `HEDGE_` variable is unset. A `HEDGE_`
  variable that is set, even to an empty string, wins. Setup reuses a
  `fleet-profile` or `fleet-memory` repo.
- The repository is now `PostHog/hedge`, and the site is
  https://posthog.github.io/hedge/. GitHub sends the old repository address
  to the new one, so git, `get.sh` links and profiles that name
  `PostHog/fleet-engine` keep working. The old site address no longer works.

## [v0.1.0] - 2026-11-04

The first public release. Fleet sets up T3 Code, Claude Code, Codex, and a set
of agent workflows on a Mac and on Linux devboxes. You pick the workflows as
packs, and your answers live in your own private profile repo.

### The command

- `get.sh` installs what Fleet needs, fetches the engine (`main`, or the tag
  or commit you give with `--ref`), puts `fleet` on the login PATH, and starts
  `fleet setup`. Running it again picks up where it stopped. It tries each
  download up to three times, and stops a download that cannot connect in 20
  seconds or stalls for a minute. It finds the newest T3 Code nightly in the
  releases feed, so the T3 Code installer does not use the GitHub API quota
  that shared networks run out of.
- `fleet setup` asks plain-language questions and offers a default wherever a
  pack has one. A devbox it sets up is listed in your profile, taken by
  your hub and linked from it, as `fleet devbox add` does; it refuses the
  same names. `--preset` starts from a preset's packs.
  `--non-interactive` asks nothing and lists what it still needs, such as
  sign-ins.
- `fleet apply` puts your profile's packs onto the machine. `fleet doctor`
  checks the machine against the same plan without changing it. `fleet update`
  moves the engine and your profile forward, then applies.
  When `fleet apply` installs T3 Code on Linux, it finds the nightly the same
  way `get.sh` does and runs the installer up to three times.
- `fleet packs`, `fleet settings`, and `fleet set` turn packs and workflows on
  and off and change their settings. `fleet devbox add` makes an SSH host one
  of your devboxes.

### Packs

- **Base** (always on): safety rules, the model table, T3 Code defaults written
  before its first start, linked machines, worktree cleanup, a disk guard, and
  nightly updates. A Claude Agent call that names no model is sent back with
  the model table. A prompt that asks to review a pull request, commit, or
  diff gets the table and a reminder that the reviewer is a worker that did
  not write the code. With Codex, a rules file lets Codex run these commands
  outside its sandbox without asking: Git fetches, pulls, and pushes; `gh`
  commands that read pull requests, runs, issues, and repos, and
  `gh pr create`, `edit`, and `ready`, which change pull requests; `bun` and
  `pnpm` installs, which run package scripts; `fleet heavy` and `fleet proof`,
  which run any command they are given; and `fleet doctor`,
  `fleet apply --dry-run`, and other `fleet` commands that read. A pack ships
  its own Codex rules with `codexRules`;
  Fleet writes them as `~/.codex/rules/fleet-<pack>.rules` and keeps a rules
  file you changed.
- **Pull requests** (on): every fix or feature ends as a proven, reviewed draft
  pull request. Ship words take it to merged.
- **Orchestration** (on): big work becomes a map of tickets that a conductor
  thread works through, and side work gets its own thread. The quality loop,
  the signal loop, and the PR digest are opt-in.
- **Communication** (on): agents write in your voice, give short updates, and
  share plans and previews as links.
- **Integrations** (off): Claude Code and Codex get the official GitHub,
  Context7, and Convex plugins, and with both AI plans Claude hands work to
  Codex through OpenAI's Codex plugin. Convex is opt-in. Fleet installs and
  removes only the plugins it installed, through each provider's own CLI, and
  `fleet doctor` lists each sign-in the plugins still need.
- **Memory** (off): agents on all your machines share what they learn through
  your own private memory repo.
- **Context library** (off): a prompt about a topic of your private notes repo
  gets links to its documents. `fleet context` searches the notes, saves a link
  as a condensed note, and keeps a catalog and topic hubs. Every machine pulls
  the repo every five minutes, keeps local changes, and fails the sync while
  they block it. With the MCP gateway, the hub serves a read-only
  `context_search` tool over the same notes.
- **Hub** (off): one always-on devbox manages the others. It signs in to your
  MCP servers once, keeps your devboxes linked, and watches their disks. The
  Slack bridge and the Google apps turn off the native Codex app they replace. A
  pack can run its own small MCP server in the gateway, with folders mounted
  read-only. The nightly Dream task and own-account balancing are opt-in.
  Own-account balancing routes Claude Code across several of your own
  subscriptions. It is off by default, and the page shows the Anthropic terms
  it touches.
- **Slack** (off): your own message, reaction, or mention in Slack starts a T3
  thread about it. With the Context library on, your `:brain:` reaction saves
  the thread and its canvases to your notes.
- **incident.io** (off): an agent that watches a risky change pages you, and
  only you, through your own incident.io alert source with `fleet page`. With
  a hub, the token lives on the hub and every other machine pages through it.

Team packs plug in as pack sources. The presets are Starter, Everyday, and
Everything.

### The site

[The Fleet site](https://posthog.github.io/hedge/) says what Fleet is
and offers two setups side by side: Mac only, and Mac plus a hub and a node.
Each setup has a switch for Pull requests, Orchestration, and Communication.
The Getting started prompt sits under the two setups and changes with each
choice. Copy it, or open it in T3 Code.

[The Packs page](https://posthog.github.io/hedge/packs/) shows every
pack, and each pack has its own page with its workflows, its cost, and its
settings. For a Fleet that already runs, select packs, and the page builds an
install prompt that adds them with `fleet packs --add`.

### Known gaps

CI proves the Linux first-run path on every pull request: a new Linux user
runs `get.sh` from the pull request's tree, then `fleet setup --non-interactive
--preset everyday` and `fleet doctor`, with a sandbox GitHub account. A second
user installs from the profile repo that setup made, the way a devbox does.
Setup leaves only the real sign-ins open, and `fleet doctor` finds nothing
open for either user.

These paths are built but not yet proved end to end, because each needs a
person's sign-in or machine: a run on a clean Mac user, real GitHub, Claude,
and ChatGPT sign-ins, `t3 up --connect`, and a live Coder devbox.

[Unreleased]: https://github.com/PostHog/hedge/compare/6e0377cf95b0f90717261643af54da817b9770ff...HEAD
[2026-12-08]: https://github.com/PostHog/hedge/compare/v1.0.0...6e0377cf95b0f90717261643af54da817b9770ff
[v1.0.0]: https://github.com/PostHog/hedge/compare/v0.1.0-engine-core...v1.0.0
[v0.1.0]: https://github.com/PostHog/hedge/tree/v0.1.0-engine-core

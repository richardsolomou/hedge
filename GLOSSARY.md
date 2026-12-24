# Hedge glossary

The words the engine, its packs, and its docs use.

## Setup layers

**Hedge**:
The product: the engine, its packs, and the site. Say "PostHog Hedge" once where a reader meets it first, such as a page title or a README heading, so search tells it apart from other projects named Hedge. The command is `hedge`; `fleet` runs the same command, so the habit from before the rename keeps working.
_Avoid_: Fleet, the tool, the framework

**Engine**:
The public Hedge installer and CLI that puts packs and a profile onto a machine.
_Avoid_: Core, framework, starter

**Release channel**:
Stable delivers engine releases that a maintainer approves. Nightly delivers scheduled builds to machines that opt in. Each release has a signed release manifest that names the channel, tag and full commit ID.

**Pack**:
One of the groups that setup, the site, and `hedge packs` offer: Base, PostHog, Hub, and Compute. `src/catalog.json` names the parts of each pack: the parts that come with it, and the parts that are switches inside it. A part that the catalog hides, such as Security, is in no pack, and a profile that lists it keeps it.
_Avoid_: Module, plugin, add-on, extension, group

**Part**:
One opt-in bundle of instruction fragments, guides, skills, skill settings, provider config, jobs, and steps that adds one way of working: a `pack.json` or `pack.ts` plus files. A profile lists parts by name in `packs`, so a profile keeps working when the catalog moves a part to another pack. Code and older docs call a part a pack, such as "the Slack pack".
_Avoid_: Module, component, sub-pack

**Base pack**:
The one pack every user gets.
_Avoid_: Core, default pack

**In every Hedge**:
The packs every setup gets: Base, and Hub on the hub. The site shows them without a switch.
_Avoid_: Required packs, core packs

**Old pack name**:
The name a pack had before it moved into another pack, such as `context-library` for Memory and `recovery` for Hub. A profile that still lists it keeps working: Hedge reads it as the new pack, with only the old pack's workflows on, and keeps the profile as it is.
_Avoid_: Legacy pack, deprecated pack

**Seed**:
A verb only: to bring an outside pack or plugin into Hedge, such as a Claude plugin marketplace. Hedge has no seed command yet. Never call a pack a seed.
_Avoid_: Import, install (for an outside pack), seeds (for packs)

**Pack source**:
A Git repo that holds packs, fetched at a pinned ref. The engine repo is one, and a profile can list more, such as a private team repo.
_Avoid_: Registry, marketplace, tap

**Skills-only repo**:
A pack source with no `packs/` folder that holds only skills, as `skills/<name>/SKILL.md` or `skills/<group>/<name>/SKILL.md`. It offers no pack to turn on. A profile links its skills through `overrides.skills`, or a linked skill names them in `metadata.requires`. The source gate checks, audits, and writes only its `skills/` folder and a top-level `SETUP.md`, and its approval records the digest of those files. It ignores every other file.
_Avoid_: Skill pack, skill repo (for a pack source)

**Source gate**:
The check that stops an outside pack source before Hedge loads or links anything from it. Hedge fetches the source at one commit without running its code, builds its capability card, has an AI audit read it, and asks the person on a question card. Hedge uses the source at that commit only when the approvals ledger holds the person's approval of it. Only the installed engine, its default sources at the commits it knows, the person's own profile repo, and their team's sources skip the gate. Planned in ADR 0002: Hedge does not check outside sources yet.
_Avoid_: Trust check, allowlist, sandbox

**Capability card**:
What the source gate reads from a pack source at one commit, built from its files alone without a model: whether the source is `content-only` or `executable`, and every hook, command, job, step, provider setting, file target, skill, and outside URL it brings. A source is `content-only` only when it brings instructions, guides, skills, and settings and nothing that runs. The question card shows it to the person.
_Avoid_: Manifest summary, permissions list

**Required skill**:
A skill that a linked skill names in `metadata.requires` in its `SKILL.md`, as a space-separated string of skill names of lowercase letters, digits and hyphens. Hedge links it from `skills/<name>` or `skills/<group>/<name>` in the fetched skill sources at their pinned refs, even when no pack names it, and never from a `deprecated` or `in-progress` folder. A skill that a pack or the profile already links counts. Hedge reads `metadata.requires` only from a `SKILL.md` that is a plain file, and links a required skill only when its `SKILL.md` is one. `hedge doctor` names a required skill that no source has, or that the sources have more than one copy of.
_Avoid_: Dependency, transitive skill

**Profile**:
One person's private repo of answers and files: `hedge.json`, an optional `about-me.md`, `install.sh`, and `overrides/`. It is also their dotfiles repo, and when Memory is on it holds their memory and context too unless they pick a separate repo.
_Avoid_: Personal layer, config, dotfiles

**Context repo**:
The private repo that holds what a person's agents learn and record: memory, dreams, notes, to-dos, ideas, research, maps, and logs such as the lessons log and the rollout log. By default it is the same repo as the profile, and it may live in the team's GitHub org so teammates can read it, but it is never public. `context.repo` names it, and the memory, library, map, and log settings take it as their default.
_Avoid_: Personal repo, notes repo, knowledge base

**Workflow**:
One way of working a pack offers, described in one plain sentence. It is on when its pack is on, the profile does not turn it off, everything it needs holds, and every setting it waits for is set.
_Avoid_: Feature, capability

**Preset**:
A named choice of parts from before the catalog: Starter, Everyday, or Everything. Setup and the site no longer offer one. `hedge setup --preset` still takes the three, so a command copied before keeps working.
_Avoid_: Template, bundle

**Model table**:
The model and effort agents use for each kind of work, one table for each AI plan. The Base pack declares it, and a profile can replace any row. Each row names its provider: `claude` and `codex` stand for T3's `claudeAgent` and `codex` instances, and any other value is the id of a T3 provider instance, such as `antigravity`.
_Avoid_: Model policy, casting

**T3 provider instance**:
One agent provider that T3 Code runs, such as `claudeAgent`, `codex`, or `antigravity`: an id, a driver, on or off, and its config. A pack or a profile turns one on with a `t3` config entry whose key is `providerInstances.<id>`. Hedge changes only the instances the profile declares now: removing an entry leaves the instance as it is in T3, and the user turns it off there.
_Avoid_: Agent, backend

## Applying

**Plan**:
Everything one machine should have, computed from the profile, the machine file, and the fetched pack sources.
_Avoid_: Manifest, desired state

**Reconciler**:
The module that resolves a plan, applies it, and checks it.
_Avoid_: Installer, sync

**Machine file**:
`~/.config/hedge/machine.json`: this machine's role, its system (`darwin` or `linux`), whether it is a Coder workspace, its profile directory, and setup progress. It never enters the profile.
_Avoid_: Local config, state file

## Machines

**Mac**:
A macOS machine that Hedge sets up, such as a MacBook. It is a full machine: Hedge installs there, and agents and T3 threads run there, as on a cloud box. It can sleep, such as when its lid closes, and its agents stop while it sleeps.
_Avoid_: Client, laptop setup, local setup

**Cloud box**:
A Linux machine in the cloud, such as a Coder workspace: the hub or a node. It stays on while the person's Mac sleeps.
_Avoid_: Server, remote box

**Devbox**:
A Linux machine that Hedge set up, where agents and T3 threads run: a cloud box, or a plain Linux machine that `hedge machine add` reached over SSH. A Coder workspace is a devbox from its first `hedge apply`, and signs Git commits with its Coder key.
_Avoid_: Coding box, agent box

**Node**:
A devbox that stays on, where T3 threads do the work. The hub links the nodes and watches their disks.
_Avoid_: Worker box

**Member**:
A machine whose name the profile lists in `devboxes`. The hub can be a member too: it then gets the items of the hub and of a member of its system, except the items a pack marks `"notOnHub": true`. The profile's `systems` records each member's system, `darwin` or `linux`. A member without a record is Linux. A Mac member gets no work that needs a Linux devbox: no SSH tunnel from the hub, peer link, disk sample, Coder grant, or once-per-Hedge item.
_Avoid_: Listed box

**Hub**:
The one always-on Linux machine that the profile's `hub` names. Hedge can start on a Mac or on a Linux machine, and the person makes one always-on Linux machine the hub with `hedge hub here`, on that machine. It runs the items placed on the hub, keeps the pack secrets, such as the Slack, incident.io, and MCP gateway sign-ins, adds the nodes with `hedge machine add`, and manages them.
_Avoid_: Controller, master box

**T3 Connect**:
T3 Code's own link from the T3 Code app on the Mac or the phone to the T3 Code server on a cloud box. The person pairs the app with each box once. Hedge turns T3 Connect on for each box and links the boxes' T3 Code to each other, but the pairing stays T3 Code's. Hedge sets up what agents get on each machine: the packs, the profile, and the jobs.
_Avoid_: Hedge Connect, the Hedge link

## Threads

**Question card**:
A question a thread asks the person with the question tool: `AskUserQuestion` in Claude, `request_user_input` in Codex. T3 shows it as a card, and the thread's turn waits until the person answers. On Claude and Codex, which steer without interrupting, a message that steers the turn leaves the card open, and the agent reads it once the person answers. A message in mode `restart`, or a `/goal` command that T3 runs at once, stops the turn and cancels the card. A message in mode `queue` starts a new turn after this one ends.
_Avoid_: Prompt, popup, dialog

**Explainer**:
A short lesson that Hedge shows while a long step runs: packs, the profile, or one pack. One set of words makes two forms: a card in the look of the Hedge site for the chat of T3 Code, and plain text for a terminal. `hedge explain` prints either form. The words of a pack's explainer are the section "What this pack does for you" at the end of its setup note.
_Avoid_: Tooltip, tutorial, info box

**Changelog entry**:
One release on the site's `/changelog/` page: a file `changelog/YYYY-MM-DD.json` with a few curated highlights, notable fixes, and the last commit it covers. `CHANGELOG.md` keeps every change; a changelog entry picks the biggest ones. `docs/changelog.md` has the format.
_Avoid_: Release note, update post

## Decisions

**Decision ledger**:
The append-only log of every decision about a pull request's proof and process. Without a hub, it is `~/.local/state/hedge/decisions.jsonl` on the machine. With a hub, it is `decisions.jsonl` on the `hedge-decisions` branch of the private profile repo. Each machine fetches the branch, queues its own lines, and pushes them; a line that is not pushed yet is not shared. `hedge decision` records, lists, and voids its decisions, and `hedge proof gate` reads it.
_Avoid_: Claim file, answer log

**Approvals ledger**:
The append-only log of the person's approvals of outside pack sources, at `~/.local/state/hedge/approved-sources.jsonl`, owned by the engine and on the hub when the profile has one. Each `approve` row names one source, one commit, its capability, the audit verdict, and the source's revoke epoch. Each `revoke` row raises that epoch, and an approval from an earlier epoch no longer counts. Only `hedge source` commands write it, under one lock, and the Base pack refuses an agent's write to it. No command writes or reads it yet; the source gate will.
_Avoid_: Allowlist, trust store, approved list

**Merge card**:
A question card that asks the person to merge one pull request at one head. Its question is the one Hedge prints, with the pull request as `owner/repo#n`, a Markdown link or its URL, and the full head sha. When an agent accepted proof gaps, it also names each held decision. When only the person's gaps hold the gate, `hedge proof gate` prints one card that also says "It accepts the <kind> (<record>) gap". Its "Merge" accepts only the listed gap records at that head. The person's "Merge", or "Merge" typed right after a message whose last line is the question, is their merge word for that head in the thread that asked; a typed "yes" never is.
_Avoid_: Merge prompt, merge question

**Ask class**:
The kind of question a decision answers, such as a review round, a proof gap, or a status ask. Each decision names one.
_Avoid_: Decision type, category

**Tier**:
The `Tier:` line of a pull request's merge-risk callout at HEAD: critical or non-critical. A pull request without it is ungraded, and an agent decides nothing alone on it.
_Avoid_: Risk level, grade

**Review level**:
How much review a pull request gets: `low`, `medium`, or `high`. `hedge proof level` derives it from the merge-risk grade and the Tier line, and `hedge proof level set` records another one as a review decision. The first review read pins it. It picks the panel's lenses and the read cap: 2 reads at low, 3 at medium, and 4 at high. Every panel round and final read counts against it, round 1 included. Auto and Full share one closing read at the cap. Two independent reviewers check the fix for a blocker from the latest read or a late review bot finding on the same clean head. A HOLD ends that read. If the first reviewer returns the structured `CORRECTABLE` decision instead, both reviewers can check one corrected patch against the original evidence and that objection. Only the user's `--override` runs one more read when the user asks for it. A final read of a merge of the base that resolved a conflict counts nothing when a read, or the gate's carry of one, covers every commit of the pull request below the merge. Reads that a Hedge engine without the cap left count nothing: the PR's first read under the cap frees them once, and every read after it counts.
_Avoid_: Review tier, review budget

**Danger PR**:
A pull request whose first review read finds a danger: the Tier is critical, a changed production file has a path segment with guard, scrub, redact, sanit, pars, auth, permission, secret, token, send, delete or purge in it, or a changed file matches a glob in a code block of the repository's critical-path file. It gets one more read than its review level and the high panel, whose correctness and security lenses check a changed guard, scrubber or parser against its contract. The first read pins it with the level.
_Avoid_: Risky PR, sensitive PR

**Mode**:
How far an agent takes a thread's work on its own: `supervised`, `auto`, or `full`, each a skill of the Pull requests pack. Supervised asks the user before scope, plan, detail, review, and proof decisions. Auto aligns on unsettled scope and architecture with the user up front, decides implementation details, review levels, review rounds, and proof gaps alone as 🤖 decisions, and brings each ready stack to the user's merge card. Full decides scope and architecture with the council on hard calls, accepts gaps, stamps, and merges alone, and reports once at the end. A thread takes its mode from the user's grant in it (`hedge mode set`), else from the nearest thread that started it with a grant, else from the most specific repository grant (`hedge mode set --repo`), else it runs in mode supervised. No setting gives a mode. A repository grant names a scope, `owner/name`, `owner/*` or `*`, and only the user's answer to "Which mode should repository `<scope>` run in?" grants it, for that exact scope; the newest grant of a scope counts. Only the user's answer to the question "Which mode should thread <id> run in?" grants a mode, and the grant is the decision ledger row that `hedge mode set` writes right after the answer. A thread without a grant of its own needs its lineage from T3. While the ledger cannot be read, `hedge mode show` goes by the last read of it on this machine, up to 24 hours old, and says how old it is; the proof and decision commands and the merge hook never do. While that lineage cannot be read, or the ledger cannot be read and no such read is left, the thread has no mode: `hedge mode show`, the proof and decision commands, and the merge hook stop and name the source. A thread that starts on its own, such as a side fix, takes the repository grant.
_Avoid_: Autonomy level, trust level

**Acceptance**:
A decision that lets the gate pass over a proof gap. The user's acceptance always counts; an agent's acceptance counts only while nothing lapses it.
_Avoid_: Waiver, override

**Lapse**:
The gate no longer counts an agent's acceptance, because the pull request is ungraded, CI ran on HEAD, or the user keeps the gap owed. The gate prints each lapsed decision of a kind that stays open.
_Avoid_: Expiry, revoke

**Reversal**:
The user's own words in a T3 thread, a message they typed in the T3 app or their answer to a question tool, that replace a decision's answer. A GitHub comment never counts, since agents post on GitHub as the user. A reversed decision prints as 👤 with the replaced answer struck through, and counts no more. A reversal takes the time the user wrote their words, and those words must be newer than the decision. One answer reverses one decision. A gap the user keeps owed and a voided decision take no reversal.
_Avoid_: Undo, override

**Proof summary**:
The proof state of a pull request at HEAD that the gate builds: each owed kind, the review, the head, CI, the open bot findings, the tier, the judge's verdict, and the lapsed and voided decisions. The gate prints its lines from it, and `hedge proof gate --json` prints it. Each `hedge proof gate` saves its summary for its commit, with the pull request's head, base and base SHA on GitHub, the tier, `--landed`, and a fingerprint of the pull request's proof files, the standing rules and the ledger decisions that cover it. The end-of-run report uses a saved summary for its judge's verdict only while all of these still match.
_Avoid_: Proof status, gate result

**End-of-run report**:
The Markdown that `hedge decision report` prints when a lane ends: what is still the user's, merges under the narrow grant, the lane's decisions, one proofs row per pull request, the end table, and the side fixes it started. It never runs the judge. It builds the proof summary again at HEAD, so CI, the standing rules, the decisions and the tier are read as they are now, and it takes the judge's verdict from the summary the gate saved at HEAD. When a decision was recorded after the gate, or the head, base, merge-risk callout or proofs changed, it says the gate has not run at HEAD with these proofs. When the summary it builds does not pass, such as after a check fails, outside the checkout where a review carried across commits cannot be checked, when an accepted gap now rests on a condition the saved judge did not weigh, when CI shows other checks than the ones the judge weighed, or when the head, base or tier moves while the report reads it, it sends the user to the gate and offers no merge. This holds for a merged pull request too, which it sends to `hedge proof gate --landed`. A pull request whose proofs Hedge cannot read is still the user's, with the reason, and the other rows still print.
_Avoid_: Summary, wrap-up

**End table**:
One row per pull request: its review rounds and final reads, its production lines at the first reviewed commit and at HEAD with the growth between them, and each skipped proof with its reason and who accepted it. The end-of-run report prints this table. The public receipt shows the gate result and skipped proofs without counts or decision IDs. The gate measures the lines at HEAD, so the table holds a pull request only once a gate ran at its HEAD.
_Avoid_: Summary table, scorecard

**Production lines**:
The lines a pull request adds and deletes against the commit where it branched from its base, without tests, docs, lock files and generated files. Tests and docs are counted apart.
_Avoid_: Diff size, LOC

**Candidate**:
A pushed head that the author marks with `hedge proof candidate` after fixing every finding of a review round and pushing once. With the setting `pull-requests.gateOnCandidate` on, `hedge proof gate` and its judge run only on a candidate, and the final CI wait, the approval bot, and the ready mark wait for one. Each mark is one file, `~/.local/state/hedge/candidates/<owner>/<repo>/<pr>/<commit>`, with the repository name in lower case.
_Avoid_: Release candidate, final head

**Mutation sweep**:
Proof that a test kills a mutant in each changed production hunk of a pull request. `hedge proof run --kind mutation-sweep` saves it at HEAD, one line `killed <path>:<line> by <test>` per mutant, or `equivalent <path>:<line> because <why>` for a hunk that no mutant can change. The first final read of a pull request that is critical or a one-way door refuses until the sweep covers every hunk.
_Avoid_: Mutation test, coverage report

**Stop rule**:
A review round runs after another review only when the latest finished review, a round or a final read, found a bug in production code that the pull request introduced. Such a finding states its severity as blocker or major, and its location field names a production file or no file. It is not a TESTS item, none of its fields starts with `[base]`, and it is not answered rejected or known. Without one, `hedge proof review` refuses the round and prints what the review level allows next. The first panel of a pull request still runs, since the gate needs it. Fixes since the last round get a final read.
_Avoid_: Round limit, cutoff

## Secrets

**Secret store**:
The store on the hub that holds standing credentials and delivers secrets the hub already holds, each with its kind, scope, target project, expiry and check. `hedge secret` reaches it from any machine.
_Avoid_: Vault, keychain, secrets folder

**Standing credential**:
A secret kept in the secret store and reused by every lane until it expires or is revoked.
_Avoid_: Shared key, permanent token

**Secret row**:
The declaration of one secret, without its value: its provider, scope, project, region, settings link and variables. Packs and the profile declare rows.
_Avoid_: Secret config, registry entry

**Secret provider**:
The code that owns a secret's shape rule and its read-only live check.
_Avoid_: Validator, plugin

**Live handoff**:
A secret or confirmation that only works at the moment of use, such as an OAuth callback, a tool's literal `confirm`, or a token that lasts under a day. It is asked for at use time and never stored.
_Avoid_: Late ask, just-in-time secret

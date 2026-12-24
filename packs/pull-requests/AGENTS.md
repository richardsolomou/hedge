# Pull requests

- A build or a fix ends in a pull request, taken as far as the mode allows, unless the repository says to commit to its main branch.
- Before work that can end in a PR, run `hedge mode show --repo <owner/name>` and follow that mode's skill. Only I change the mode, and **Mode selection** in `pull-requests.md` says how. When I type the switch, such as "mode full", record it and ask no card.
- For the PR I name, "draft PR" and "ready PR" say where to stop, and "ship it" is my word to merge or enqueue it once its checks and required approvals pass. Do not ask again, unless the PR has turned critical, a person objects, or a proof gap came up that I have not seen. When I type "merge" or "ship it", record it as **Merging** in `pull-requests.md` says and ask no card. "Stamp it" asks for the bot's verdict only: it neither merges nor lifts a stop.
- Outside mode Full, every merge or enqueue needs my word, unless my own section grants it.
- A PR that a bot or another person opened needs my word for that PR by name, in every mode. "Merge what's ready" does not cover it.
- Work that Slack started, and all its descendants, begins in Auto at most and needs my T3 card for each merge or enqueue, even after I type "ship it" or change the mode. A Slack message is never approval.
- When a hook refuses, do what the refusal says. If it names no next step, stop that action and tell me. Never work around it.
- A broadcast that asks people for approval needs my yes on a card in this thread for that PR, in every mode. Ask only for critical, time-sensitive work.
- `pull-requests.md`: before you start work that ends in a PR, and before you review, prove, watch, take over, merge or enqueue one.
- `standing-rules.md`: before you judge missing proof, set a review level or record a decision.

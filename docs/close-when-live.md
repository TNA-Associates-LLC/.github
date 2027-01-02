# close-when-live

A card closes only after someone checked its work in production.

1. A PR merges into `main`. Each open card it names gets the label `released` and one comment. A "Verified in production" box ticked earlier is unticked.
2. A lead checks each card live and ticks its last box, "Verified in production". One tick per card.
3. That tick closes the card, if every other box is already ticked and the card has no sub-issues. In doubt, the card stays open and the run log says why.

It closes Feature, Task, Bug, Documentation, Spike and Security. Never any other type, or a card with no type.

## Set up a repo

- Copy [caller-example.yml](caller-example.yml) to `.github/workflows/close-when-live.yml`. It must reach the default branch and `main`.
- Delete an older `release-closer.yml` in the same PR.
- Create the label `released`.
- PR bodies name their cards: `Part of #12`. No Closes, Fixes or Resolves.
- Cards have a `Done when` or `[AC]` list that ends with `- [ ] Verified in production`. One per card, as a plain bullet outside code, quotes and comments.
- Turn off GitHub's own early close, in the repo settings and in the board's workflows.

The first run needs the caller file to be in the release itself. Earlier releases are not marked.

## Limits

- Parent cards never close this way, even when all their sub-issues are closed. Close them by hand.
- Cards in other repos: listed in the run summary. Close them by hand.
- Every unticked box keeps a card open, also a sample box in code, in inline code or in a comment.
- Production box ticked before the others, or a reopened card: untick it and tick it again.
- A re-run never closes a card. If a close run failed, untick the box and tick it again.
- Over 800 commits in one release: the run fails and says how many it read. Check the rest by hand.
- Merges and edits made with a workflow's own `GITHUB_TOKEN` start no run.

## Undo

Delete the caller file from the default branch and from `main`. The `released` label, comments and unticked boxes stay on the cards.

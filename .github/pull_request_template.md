<!-- Link issues with "Part of" lines only (see the note under Issue). -->

## Issue
Part of #<task>
Part of #<parent>
<!-- Closed means live (R-CLOSED-LIVE, Dec 5). Never write Closes, Fixes or Resolves: merging into the
     default branch (staging, or develop in governance repos) would close the task before it is live.
     After the merge, the task's Status moves to In Staging (Merged on governance boards); the release
     step closes it with a link to the release PR. Another repo: "Part of TNA-Associates-LLC/<repo>#<n>".
     Branch: issue/<n>-slug. -->

## What changes
<!-- One or two lines per file or area. -->

## Checks run
<!-- Each command and the lines of its output that show the result. "Passed" alone isn't evidence. -->
```
$ <command>
<output>
```

## Reviewer
<!-- Who verifies this. Never the code author (whoever wrote the code, not whoever opened the PR). -->
- Author:
- Reviewer:

## Out of scope
<!-- What this PR deliberately leaves out, and where it's tracked. -->

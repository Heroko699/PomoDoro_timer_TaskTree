# Release loop contract

The loop is complete only when the release predicate passes and the requested
source changes, screenshots, and documentation are present in one reviewable
Git commit.

Inputs: the repository working tree and the user request to ship the Windows
Pomodoro Widget.

Outputs: a tested source release, real product screenshots, download/build
instructions, a clean reference scan, and a commit hash.

Failure policy: stop on a failed test, build, screenshot check, forbidden
reference, or whitespace error. Do not weaken the gate to make it pass.

# Conductor

Run the release work in this order:

1. Inspect the working tree and identify artifacts in scope.
2. Apply the requested cleanup and release documentation.
3. Run `loop/guardrails/verify.sh` (or the PowerShell gate directly).
4. Review the diff and screenshot inventory.
5. Commit only after the gate passes.

The conductor does not publish, push, or create a repository release. Those are
separate user-authorized actions.

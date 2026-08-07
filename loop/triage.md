# Triage rules

- Test failures are implementation blockers; investigate the first failing
  assertion before changing the gate.
- Build failures are packaging blockers; keep source and build output separate.
- A forbidden platform reference is a release-content blocker; remove or
  rewrite the reference rather than hiding the scan.
- Missing or personal-looking screenshots are release-content blockers;
  recapture from the renderer with generic sample data.
- Unrelated pre-existing changes stay untouched unless they are explicitly part
  of the ship request.

---
name: ship-pomodoro-widget
status: achieved
predicate: powershell -NoProfile -ExecutionPolicy Bypass -File loop/guardrails/verify.ps1
---

# Ship Pomodoro Widget

Prepare a clean Windows source release with generic phone-companion wording,
real product screenshots, reproducible build commands, and no native Apple
artifacts or references.

## Definition of done

- The logic test suite passes.
- The renderer builds successfully.
- The screenshot gallery contains real captures from the renderer.
- The portable build command is documented.
- Repository text contains no iOS, iPhone, Dynamic Island, ActivityKit, or
  WidgetKit lineage.
- The final Git diff is whitespace-clean and committed intentionally.

The predicate in `loop/guardrails/verify.ps1` is the source of truth for the
machine-checkable release gate.

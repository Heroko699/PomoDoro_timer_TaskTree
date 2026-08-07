#!/usr/bin/env bash
set -euo pipefail

# Single-pass release loop: implement -> verify -> hand off for commit review.
# It intentionally does not run unattended or publish externally.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
"$ROOT/loop/guardrails/verify.sh"

#!/usr/bin/env bash
# Run the independent verifier against a workspace.
# Usage: bash verifier/run.sh [--workspace PATH] [--json OUT]
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PYTHON="${PYTHON:-python}"
"$PYTHON" "$DIR/run_verifier.py" "$@"

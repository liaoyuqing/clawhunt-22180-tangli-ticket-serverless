#!/usr/bin/env bash
# Run the eight mutation variants plus reference/alt_b controls.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PYTHON="${PYTHON:-python}"
"$PYTHON" "$DIR/run_mutants.py" "$@"

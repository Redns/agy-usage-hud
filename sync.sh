#!/usr/bin/env bash
# AGY UsageHUD — Ubuntu deployment entry point

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$SCRIPT_DIR/scripts/deploy-ubuntu.sh" "$@"

#!/usr/bin/env bash
set -euo pipefail
command -v pnpm >/dev/null 2>&1 || npm install -g pnpm
pnpm install
pnpm build

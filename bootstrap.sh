#!/usr/bin/env bash
set -euo pipefail
command -v pnpm >/dev/null 2>&1 || npm install -g pnpm
command -v cdk >/dev/null 2>&1 || npm install -g aws-cdk
pnpm install
pnpm build

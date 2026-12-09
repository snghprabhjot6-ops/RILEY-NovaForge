#!/usr/bin/env bash
# Guided installer for Google Research's Harness² (research code).
# Runs on Linux or inside WSL2 on Windows. Safe to run again: it updates an existing install.
#
#   bash tools/harness2/setup-harness2.sh
#
# Set HARNESS2_DIR to choose where it is installed (default: ~/harness2).
set -euo pipefail

INSTALL_DIR="${HARNESS2_DIR:-$HOME/harness2}"
REPO="https://github.com/google-research/harness2.git"

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$1"; }
ok()   { printf '\033[1;32m✓ %s\033[0m\n' "$1"; }
fail() { printf '\n\033[1;31m✗ %s\033[0m\n' "$1" >&2; exit 1; }
ask()  { local reply; read -r -p "$1 [y/N] " reply; [[ "$reply" =~ ^[Yy]$ ]]; }

cat <<'EOF'
Harness² setup helper (made for Riley · NovaForge users)

Harness² automatically tunes the prompts, tools and scripts around an AI coding agent.
This helper installs it and runs Google's free offline demo (no API key, no cost).
Running it on real benchmarks later needs a paid model API key.
EOF

step "1/5  Checking your system"
[[ "$(uname -s)" == "Linux" ]] || fail "Harness² needs Linux. On Windows, double-click tools/harness2/Setup-Harness2.bat instead (it uses WSL2)."
missing=()
for cmd in git curl; do command -v "$cmd" >/dev/null 2>&1 || missing+=("$cmd"); done
if ((${#missing[@]})); then
  echo "Missing tools: ${missing[*]}"
  if command -v apt-get >/dev/null 2>&1 && ask "Install them now with apt (needs your password)?"; then
    sudo apt-get update && sudo apt-get install -y "${missing[@]}"
  else
    fail "Install ${missing[*]} with your package manager, then run this script again."
  fi
fi
free_kb=$(df -Pk "$HOME" | awk 'NR==2 {print $4}')
if [[ -n "$free_kb" && "$free_kb" -lt 3000000 ]]; then
  echo "Warning: less than 3 GB free in your home folder. The install may fail."
fi
ok "System looks good"

step "2/5  Installing uv (manages Python 3.12 for you)"
export PATH="$HOME/.local/bin:$PATH"
if ! command -v uv >/dev/null 2>&1; then
  echo "uv is not installed. It will be downloaded from the official installer: https://astral.sh/uv/install.sh"
  ask "Install uv now?" || fail "uv is required. See https://docs.astral.sh/uv/getting-started/installation/"
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi
ok "uv $(uv --version | awk '{print $2}')"

step "3/5  Downloading Harness² into $INSTALL_DIR"
if [[ -d "$INSTALL_DIR/.git" ]]; then
  git -C "$INSTALL_DIR" pull --ff-only || echo "Could not update; using the copy you already have."
else
  git clone --depth 1 "$REPO" "$INSTALL_DIR"
fi
cd "$INSTALL_DIR"
ok "Source ready"

step "4/5  Creating a Python 3.12 environment and installing"
[[ -d .venv ]] || uv venv --python 3.12 .venv
# shellcheck disable=SC1091
source .venv/bin/activate
uv pip install -e '.[render]'
ok "Harness² installed"

step "5/5  Running the offline demo"
if harness2-demo --output runs/demo --k 2; then
  ok "Demo finished. Results are in $INSTALL_DIR/runs/demo"
else
  fail "The demo did not finish. Scroll up for the error, or see docs/HARNESS2.md in Riley."
fi

cat <<EOF

All set.

  Use Harness² again later:
    cd "$INSTALL_DIR" && source .venv/bin/activate

  Try a real benchmark (costs money: uses your model API key):
    harness2-setup jb
    harness2-check --bench jb
    harness2 --bench jb --k 1 --mode parallel --only-domains data_entry_keyers --max-tasks 1 --dry-run

  Read Riley's guide: docs/HARNESS2.md
EOF

# Setting up Google's Harness² (the easy way)

**Harness²** (also written Harness2) is research code from Google Cloud AI Research. It improves an AI *coding agent* without retraining the model: it tunes the agent's **harness**, meaning its prompts, tools, memory, skills and scripts.

It works in a loop called **Propose → Probe → Compose**:

1. The agent runs a task with its current harness.
2. Harness² **proposes** changes to the harness.
3. It **probes** them by running the task again with each change.
4. It **composes** the useful changes into a better harness, and saves lessons for future tasks.

> **Important:** Harness² is separate from Riley. It does not make Riley's chat replies faster or smarter. It is a tool for experimenting with coding agents. Riley ships this helper because the manual setup confuses a lot of people.

Official code: https://github.com/google-research/harness2 · Paper: https://arxiv.org/abs/2610.14224

## What you need

| | |
| --- | --- |
| Operating system | Linux, or Windows 10/11 with **WSL2** |
| Disk space | About 3 GB free |
| Internet | To download Python packages and the code |
| Cost | **Free** for the offline demo. Real benchmarks call a paid model API (for example DeepSeek, Gemini or GLM) and cost money each run. |

## One-click setup

### Windows
1. Open the Riley folder, then `tools\harness2`.
2. Double-click **`Setup-Harness2.bat`**.
3. If WSL isn't installed, the helper tells you what to do: open PowerShell **as Administrator**, run `wsl --install`, restart, and double-click the helper again.
4. The first time Ubuntu starts, it asks you to create a Linux username and password. Remember them.

### Linux, or an already-open WSL terminal
```bash
bash tools/harness2/setup-harness2.sh
```

The helper:
- checks for `git` and `curl` (and offers to install them)
- installs **uv**, which downloads Python 3.12 for you (it asks first)
- downloads Harness² into `~/harness2` (set `HARNESS2_DIR` to change this)
- creates a private Python environment and installs Harness²
- runs Google's **offline demo**, which needs no API key

When the demo works you'll see something like:
```
[accounting] 1/2 ok          ledger-1
[accounting] 2/2 ok          ledger-2
Local demo: 2 tasks completed; 0 failed.
```

## Using it again later
```bash
cd ~/harness2
source .venv/bin/activate
```

## Going further: a real benchmark (costs money)

Real runs need **OpenCode** as the agent, **Node.js 20+**, and a model API key. This example uses DeepSeek's OpenAI-compatible API:

```bash
export LLM_BASE_URL='https://api.deepseek.com'
export LLM_API_KEY='YOUR_API_KEY'          # never commit this to Git
export LLM_MODEL='deepseek-chat'
export OPENCODE_CONFIG="$PWD/opencode-deepseek.json"
export HARNESS2_SOLVER_MODEL="deepseek/$LLM_MODEL"
export HARNESS2_IMPROVER_MODEL="$HARNESS2_SOLVER_MODEL"
export HARNESS2_JUDGE_MODEL="$LLM_MODEL"
export HARNESS2_JUDGE_BASE_URL="$LLM_BASE_URL"
export HARNESS2_JUDGE_API_KEY="$LLM_API_KEY"

harness2-setup jb                 # downloads JobBench tasks
harness2-check --bench jb         # checks everything is ready (no model calls yet)
harness2 --bench jb --k 1 --mode parallel --only-domains data_entry_keyers --max-tasks 1 --dry-run
# remove --dry-run to really run it, then score it:
harness2-judge --bench jb --k 1 --mode parallel --bases
harness2-judge --bench jb --k 1 --mode parallel
harness2-report --bench jb --k 1 --mode parallel
```

`opencode-deepseek.json` tells OpenCode where your model lives. DataCamp's "Google's Harness^2 Tutorial: Self-Improving AI Agents" shows the full file.

**`--k`** sets how many improvement rounds to try. Higher values mean more model calls and more cost.

## Honest expectations
- Google reports gains of up to **+11.5 points** on WorkBuddy-Bench and **+4.5** on JobBench with one refinement step.
- Results vary. In DataCamp's single-task test with DeepSeek, the "improved" harness scored **worse** (23.9% vs 58.7%). A refinement can hurt, so always compare against the original.
- It is research code, not a plug-in. It won't automatically improve Claude Code, Codex or OpenCode in your daily work.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `wsl` not recognised | Run `wsl --install` in an Administrator PowerShell, then restart. |
| `uv: command not found` after install | Close and reopen the terminal, or run `export PATH="$HOME/.local/bin:$PATH"`. |
| `$'\r': command not found` | The script has Windows line endings. Use `Setup-Harness2.bat`, which fixes this, or run `sed -i 's/\r$//' tools/harness2/setup-harness2.sh`. |
| Python 3.12 download fails | Check your internet connection, then run the helper again. It continues where it stopped. |
| Demo fails | Delete `~/harness2/.venv` and run the helper again. |

Further reading: DataCamp's "Google's Harness^2 Tutorial: Self-Improving AI Agents" · [uv installation](https://docs.astral.sh/uv/getting-started/installation/)

#!/usr/bin/env bash
# Prepare the local Qwen3-ASR Python environment and model weights.
set -euo pipefail

DATA_DIR="${1:-${DSH_HOME:-$HOME/.dsh}/voice-input}"
MODEL_REPO="${VOICE_INPUT_MODEL_REPO:-Qwen/Qwen3-ASR-1.7B}"
VENV_DIR="$DATA_DIR/venv"
MODEL_DIR="$DATA_DIR/model"
TORCH_INDEX="${VOICE_INPUT_TORCH_INDEX:-}"
PLUGIN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKER_PROJECT="$PLUGIN_DIR/python"

mkdir -p "$DATA_DIR"

if [[ ! -x "$VENV_DIR/bin/python" ]]; then
  if command -v uv >/dev/null 2>&1; then
    uv venv --python 3.12 "$VENV_DIR"
  elif command -v python3.12 >/dev/null 2>&1; then
    python3.12 -m venv "$VENV_DIR"
  elif command -v python3.11 >/dev/null 2>&1; then
    python3.11 -m venv "$VENV_DIR"
  else
    echo "voice-input: needs uv or Python 3.11/3.12 to create $VENV_DIR" >&2
    exit 1
  fi
fi

PYTHON="$VENV_DIR/bin/python"

install_python_package() {
  if command -v uv >/dev/null 2>&1; then
    uv pip install --python "$PYTHON" "$@"
  else
    "$PYTHON" -m pip install "$@"
  fi
}

reinstall_python_package() {
  if command -v uv >/dev/null 2>&1; then
    uv pip install --python "$PYTHON" --reinstall-package torch --reinstall-package torchaudio "$@"
  else
    "$PYTHON" -m pip install --force-reinstall "$@"
  fi
}

if [[ -z "$TORCH_INDEX" && "$(uname -s)" != "Darwin" ]]; then
  if { command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; } \
    || [[ -e /dev/nvidia0 || -e /dev/dxg ]]; then
    TORCH_INDEX="https://download.pytorch.org/whl/cu128"
  else
    TORCH_INDEX="https://download.pytorch.org/whl/cpu"
  fi
fi

INSTALLED_TORCH="$("$PYTHON" -c "import torch; print('cuda' if torch.version.cuda else 'cpu')" 2>/dev/null || true)"
if [[ -z "$INSTALLED_TORCH" ]]; then
  echo "voice-input: installing PyTorch (${TORCH_INDEX:-default}) into $VENV_DIR"
  if [[ "$(uname -s)" == "Darwin" ]]; then
    install_python_package torch torchaudio
  else
    install_python_package --index-url "$TORCH_INDEX" torch torchaudio
  fi
elif [[ "$TORCH_INDEX" == *"/cu"* && "$INSTALLED_TORCH" != "cuda" ]]; then
  echo "voice-input: replacing CPU PyTorch with CUDA PyTorch ($TORCH_INDEX)"
  reinstall_python_package --index-url "$TORCH_INDEX" torch torchaudio
fi

if ! "$PYTHON" -c "import qwen_asr" >/dev/null 2>&1; then
  echo "voice-input: installing qwen-asr into $VENV_DIR"
  install_python_package qwen-asr==0.0.6
fi

if [[ -f "$WORKER_PROJECT/pyproject.toml" ]] && ! "$PYTHON" -c "import dsh_voice_input_worker" >/dev/null 2>&1; then
  echo "voice-input: installing worker package into $VENV_DIR"
  if command -v uv >/dev/null 2>&1; then
    uv pip install --python "$PYTHON" --no-deps -e "$WORKER_PROJECT"
  else
    "$PYTHON" -m pip install --no-deps -e "$WORKER_PROJECT"
  fi
fi

if [[ ! -f "$MODEL_DIR/config.json" ]]; then
  echo "voice-input: downloading $MODEL_REPO into $MODEL_DIR"
  "$PYTHON" - "$MODEL_REPO" "$MODEL_DIR" <<'PY'
import os
import sys

from huggingface_hub import snapshot_download

repo_id, target = sys.argv[1], sys.argv[2]
os.makedirs(target, exist_ok=True)
snapshot_download(
    repo_id=repo_id,
    local_dir=target,
    allow_patterns=["*.json", "*.txt", "*.safetensors", "*.jinja", "*.model"],
)
PY
fi

echo "voice-input: ready"
echo "  python: $PYTHON"
echo "  model:  $MODEL_DIR"
echo "Set HF_ENDPOINT=https://hf-mirror.com before running this script if Hugging Face is slow."
echo "Set VOICE_INPUT_TORCH_INDEX=https://download.pytorch.org/whl/cu128 to force CUDA PyTorch when GPU detection is unavailable."

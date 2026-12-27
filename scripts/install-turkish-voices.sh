#!/bin/sh
set -eu

runtime="$HOME/Library/Application Support/BreathKey/speech"
python3 -m venv "$runtime/venv"
"$runtime/venv/bin/python" -m pip --disable-pip-version-check install --only-binary=:all: supertonic==1.3.1

HF_HUB_DISABLE_TELEMETRY=1 "$runtime/venv/bin/python" - "$runtime/model" <<'PY'
import sys

from huggingface_hub import snapshot_download

snapshot_download(
    repo_id="supertone-oss-archive/supertonic-3",
    revision="aafc6e32416a594460b32413efc49d7fe4ce6d46",
    local_dir=sys.argv[1],
    allow_patterns=["onnx/*", "voice_styles/F1.json", "voice_styles/M1.json", "LICENSE"],
)
PY

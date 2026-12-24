#!/usr/bin/env bash
# Restore the 2026-12-25 OpenTV image beside the new Pod's own environment.
set -euo pipefail
umask 077
snapshot=gs2-20261225-0002
expected=c9485824fc380b23d77b497070de9ec7aa3fda76eadf65156b3239171fcd3d8a
disk=/workspace/opentv
backup=$disk/backups/$snapshot
runtime=/opt/opentv-$snapshot
data=/workspace/ComfyUI
die() { printf '%s\n' "$*" >&2; exit 1; }
mode=${1:-start}
case "$mode" in
  start) port=8188; listen=0.0.0.0 ;;
  test) port=18188; listen=127.0.0.1 ;;
  verify) ;;
  *) die "Usage: bash restore-h3.sh [start|test|verify]" ;;
esac
[[ $(uname -m) == x86_64 ]] || die "Requires Linux x86_64"
[[ $(findmnt -n -T "$backup" -o FSROOT) == /networkvolumes/q3gzmbb472 ]] || die "Mount network volume q3gzmbb472 at /workspace"
cd "$backup"
echo "$expected  runtime.sha256" | sha256sum -c -
echo "441f26d2082baf909a549d029fd11e2bee7d290c71af9611dd4142f4f9a38c6a  volume-plugins.tar.gz" | sha256sum -c -
for d in models input output user; do
  [[ -d "$data/$d" && $(realpath "$data/$d") == /workspace/* ]] || die "Missing volume path: $data/$d"
done
if [[ $mode == verify || ! -e $runtime ]]; then
  sha256sum -c --quiet runtime.sha256
  echo "Backup verified"
  [[ $mode != verify ]] || exit 0
fi
if [[ ! -e $data/custom_nodes ]]; then
  tar --keep-old-files --no-same-owner --no-same-permissions -xzf volume-plugins.tar.gz -C "$data"
fi
[[ -d $data/custom_nodes && $(realpath "$data/custom_nodes") == /workspace/* ]] || die "Invalid custom_nodes"
if (exec 3<>/dev/tcp/127.0.0.1/"$port") 2>/dev/null; then
  die "Port $port is busy. Quit the other ComfyUI first. No process was stopped."
fi
nvidia-smi --query-gpu=name,driver_version --format=csv || die "Requires an NVIDIA GPU with a CUDA 13 compatible driver"
if [[ ! -e $runtime ]]; then
  (( $(df -Pk /opt | awk 'END{print $4}') >= 22*1024*1024 )) || die "Need 22 GiB free under /opt"
  stage=$(mktemp -d "$runtime.partial.XXXXXXXX")
  for part in app venv libraries toolkit; do
    echo "Restoring $part"
    tar --no-same-owner --no-same-permissions -xzf "$part.tar.gz" -C "$stage"
  done
  py=$stage/opt/venv/bin/python3.12
  [[ $(readlink "$py") == /usr/bin/python3.12 ]] || die "Unexpected Python link"
  ln -sfn ../../../usr/bin/python3.12 "$py"
  echo "$expected" > "$stage/.restored"
  mv -Tn "$stage" "$runtime"
fi
[[ -f $runtime/.restored && $(cat "$runtime/.restored") == "$expected" ]] || die "Unexpected installation at $runtime"
base=$disk
if [[ $mode == test ]]; then
  base=$runtime/smoke
  data=$base/data
  mkdir -p "$data"/{input,output,user/__manager}
  printf '[default]\nnetwork_mode = offline\n' > "$data/user/__manager/config.ini"
fi
export TMPDIR=$base/tmp HOME=$base/home XDG_CACHE_HOME=$base/cache
mkdir -p "$TMPDIR" "$HOME" "$XDG_CACHE_HOME"
export HF_HOME=$XDG_CACHE_HOME/huggingface HF_HUB_OFFLINE=1 PIP_CACHE_DIR=$XDG_CACHE_HOME/pip
export TORCH_HOME=$XDG_CACHE_HOME/torch CUDA_CACHE_PATH=$XDG_CACHE_HOME/cuda
export TRITON_CACHE_DIR=$XDG_CACHE_HOME/triton TORCHINDUCTOR_CACHE_DIR=$XDG_CACHE_HOME/inductor
export VIRTUAL_ENV=$runtime/opt/venv PYTHONHOME=$runtime/usr PYTHONNOUSERSITE=1 PYTHONDONTWRITEBYTECODE=1
unset PYTHONPATH
export CUDA_HOME=$runtime/usr/local/cuda-13.0
export PATH=$VIRTUAL_ENV/bin:$CUDA_HOME/bin:$runtime/usr/bin:$PATH
export LD_LIBRARY_PATH="$CUDA_HOME/lib64:${LD_LIBRARY_PATH:+$LD_LIBRARY_PATH:}$runtime/usr/lib/x86_64-linux-gnu"
"$VIRTUAL_ENV/bin/python3" -B - <<'PY'
import os
from pathlib import Path
prefix = Path(os.environ['VIRTUAL_ENV']) / 'bin'
for entry in prefix.iterdir():
    if not entry.is_file() or entry.is_symlink():
        continue
    with entry.open('rb') as f:
        line = f.readline(256)
        if not line.startswith(b'#!/opt/venv/bin/python'):
            continue
        data = line.replace(b'/opt/venv/bin', bytes(prefix), 1) + f.read()
    entry.write_bytes(data)
PY
cd "$runtime/ComfyUI"
"$VIRTUAL_ENV/bin/python3" -B -c '
import os, sys, torch, sageattention
assert sys.base_prefix == os.environ["PYTHONHOME"]
assert sys.prefix == os.environ["VIRTUAL_ENV"]
assert torch.cuda.is_available(), "CUDA unavailable"
print("Python", sys.version.split()[0], "Torch", torch.__version__, "GPU", torch.cuda.get_device_name())
'
ffmpeg -version | sed -n '1p'
exec "$VIRTUAL_ENV/bin/python3" -B "$PWD/main.py" --listen "$listen" --port "$port" \
  --use-sage-attention --extra-model-paths-config "$backup/meta/model-paths.yaml" \
  --disable-dynamic-vram --disable-pinned-memory --reserve-vram 7 --disable-smart-memory --cache-none \
  --temp-directory "$TMPDIR" --input-directory "$data/input" --output-directory "$data/output" --user-directory "$data/user"

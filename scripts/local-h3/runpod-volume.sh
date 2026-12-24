#!/usr/bin/env bash
set -euo pipefail

volume=${RUNPOD_VOLUME_ID:?RunPod network volume required}
[[ "$volume" =~ ^[[:alnum:]-]+$ ]]
[[ "$(findmnt -n -T /workspace -o TARGET)" == /workspace ]]
[[ "$(findmnt -n -T /workspace -o FSROOT)" == "/networkvolumes/$volume" ]]

mounted_path() {
  local path parent
  path=$(realpath -m -- "$1")
  [[ "$path" == /workspace/* ]] || return 1
  parent=$path
  while [[ ! -e "$parent" ]]; do parent=$(dirname "$parent"); done
  [[ "$(findmnt -n -T "$parent" -o TARGET)" == /workspace ]] || return 1
  printf '%s\n' "$path"
}

for directory in models custom_nodes input output user; do
  mounted_path "/workspace/ComfyUI/$directory" >/dev/null
done
root=$(mounted_path /workspace/opentv)
for sub in tmp cache home; do
  mkdir -p "$(mounted_path "$root/$sub")"
done
export TMPDIR="$root/tmp" XDG_CACHE_HOME="$root/cache" HOME="$root/home"
export HF_HOME="$XDG_CACHE_HOME/huggingface" PIP_CACHE_DIR="$XDG_CACHE_HOME/pip"
export TORCH_HOME="$XDG_CACHE_HOME/torch" PYTHONDONTWRITEBYTECODE=1
if [[ "$#" -gt 0 && "$1" != --check ]]; then
  [[ "$#" == 3 && "$1" == https://* && "$2" =~ ^[[:xdigit:]]{64}$ ]]
  target=$(mounted_path "$3")
  [[ "$target" == /workspace/ComfyUI/* || "$target" == "$root/"* ]]
  mkdir -p "$(dirname "$target")"
  [[ ! -e "$target" ]]
  part=$(mktemp "$TMPDIR/download.XXXXXXXX")
  trap 'rm -f -- "$part"' EXIT
  curl -q --proto '=https' --proto-redir '=https' -fsSL "$1" -o "$part"
  printf '%s  %s\n' "$2" "$part" | sha256sum -c -
  ln -- "$part" "$target"
fi

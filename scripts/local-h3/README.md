# Local MiniMax H3

Open **Settings → Local H3** to detect an existing service, start setup, cancel a download or retry it. The desktop sidecar uses its own Node runtime. No system Node, Python package manager or compiler is required for desktop setup.

| Platform | Setup |
| --- | --- |
| Windows x64 with NVIDIA RTX 30 series or later, 8 GB VRAM or more | Launch Local H3. OpenTV downloads FreeVideo to `~/.opentv/local-h3/FreeVideo.exe`. In FreeVideo choose a ComfyUI folder and **Install & launch**. Rescan and connect if startup takes over 45 seconds. |
| Signed Apple Silicon desktop, macOS 15+, 24 GB unified memory or more | Choose a folder on an internal or external SSD containing (or intended to contain) `FL2VA/`. Allow 140 GiB including cached files. Start setup to verify existing files and download missing or damaged files. |
| Linux or a separately installed runtime | Start FreeVideo or ComfyUI on loopback port 8188, or SGLang on 30000 or 8000, then rescan and connect. |
| Low-VRAM Vulkan GPU (4 GB RAM + 6 GB VRAM: NVIDIA 20/30/40 series, AMD Radeon, Intel Arc) | Run `bash scripts/local-h3/setup-h3.sh --engine h3-ncnn [--mirror cn]` (or download the portable ZIP from [nihui/h3-ncnn-vulkan](https://github.com/nihui/h3-ncnn-vulkan/releases) + weights from `nihui-szyl/h3-ncnn` / ModelScope `nihuisyzl/h3-ncnn`), then rescan and connect. No Python, CUDA, or FFmpeg required. |

FreeVideo manages its own ComfyUI installation, models, updates and offline packs. Cancelling OpenTV setup after FreeVideo opens stops the readiness check. Use FreeVideo to manage its downloads. Stop local H3 or quit OpenTV to close a FreeVideo process launched by this desktop session. Separately launched services stay running. The h3.c installer only manages FL2VA. Ref2VA and FreeVideo model packs are separate.

Windows setup checks the pinned release size, SHA-256 and Windows Authenticode trust with the pinned FlashML LLC leaf certificate on each launch. OpenTV uses Windows PowerShell only for a fixed read-only signature query with no policy override. A blocked trust probe fails closed. OpenTV never searches the Desktop for programs to execute.

Downloads are streamed into sibling partial files. After cancellation select the same folder and retry. A server that ignores Range restarts that file. A digest failure discards the bad partial. Existing versions remain until a verified replacement is ready. After stopping setup, remove only unwanted `.part` or `.part.exe` files to discard partial downloads. Avoid deleting shared model folders.

## Ref2VA shot API

Run this companion from the checkout with Node 22.19+ and a trusted local copy of the ComfyUI workflow `MiniMax H3/MiniMax - R2V - Auto Prompt.json`. The companion binds to loopback, accepts CLI clients and leaves the desktop FL2VA route unchanged. The selected ComfyUI server receives your prompt and files. Keep the workflow and output directory private.

```powershell
node scripts/local-h3/ref2va.mjs --base https://YOUR-COMFY-HOST --workflow E:/OpenTV-Exports/ref2va/workflow.json --output E:/OpenTV-Exports/ref2va --allow minimax_h3_lms_v1.0_r64.safetensors
```

Repeat `--allow` for each verified compatible model. The API checks installed filenames at submission. Omit the optional `loras` field for no additional adapters. Node 137 applies the ordered list with model-only weights. Node 158 always keeps the saved Ref2VA Turbo at 1.

From the folder containing the attachments, use UTF-8 files without a BOM. Put the exact final prompt in `prompt.txt` (including any desired newlines). Node 185 passes it through with provider `none`. Set `refs.json` to the following shape. Each file is a multipart field name. The adapter substitutes the uploaded names in order, preserving crop and trim. Video sound defaults on. Soundtracks are numbered before standalone audio.

```json
{"references":[{"kind":"image","file":"boat.png"},{"kind":"video","file":"pond.mp4","use_soundtrack":true},{"kind":"audio","file":"pond.wav"}]}
```

For an additional LoRA put `[{"name":"minimax_h3_lms_v1.0_r64.safetensors","strength":0.25}]` in `loras.json`. Requests accept up to 9 images, 3 videos and 3 audio files within 256 MiB total.

```powershell
curl.exe -sS -i http://127.0.0.1:8199/api/ref2va/pond-01 -F 'prompt=<prompt.txt' -F 'references_json=<refs.json' -F 'loras=<loras.json' -F 'boat.png=@boat.png' -F 'pond.mp4=@pond.mp4' -F 'pond.wav=@pond.wav'
curl.exe -sS http://127.0.0.1:8199/api/ref2va/pond-01
# Once status returns HTTP 200 with a file path
curl.exe -fS http://127.0.0.1:8199/api/ref2va/pond-01/result.mp4 -o shot.mp4
```

Use a new lowercase shot ID for each intentional generation. Poll the same GET while it returns 202. Polling also retrieves and caches the result under `jobs/<id>/result.mp4`. Retry transient failures with the same ID and unchanged multipart fields in the same order. If the queue response was lost, the adapter looks up the client ID in the queue and recent history. If unresolved it returns 409 and stops. Check `submission.json` and the upstream queue/history before considering another ID. The upstream server may retain uploaded files and history.

### Desktop Ref2VA

For the enabled `local-minimax-h3` provider, use the same ComfyUI origin as the companion and set provider notes to `engine=comfyui;ref2va=companion`. Keep the companion listening on 127.0.0.1:8199. Refresh Local H3 status after starting it. The doctor checks the upstream reference pack and compares origins before reporting readiness. A desktop restart retains the provider configuration. Removing the companion flag restores standard ComfyUI routing.

Only `reference-to-video` with `local/minimax-h3-ref2va` uses this route. It passes images in canvas order and sends a JSON `settings` field with pixel width and height rounded to multiples of 32, duration in seconds and an optional seed. A unique script binding supplies the planned duration. Node 132 feeds the graph's frame rounding expression. The editor trims padded frames to the planned time and retains the measured source length. Explicitly disabling audio disconnects the output audio socket. FL2VA still uses the provider's original base URL.

Use the same node run idempotency key for recovery. The desktop derives the companion ID from that key, endpoint, prompt, settings and ordered image contents. A new key requests a new take. After a lost response, check the existing job before requesting another take.

### Restore a RunPod companion

1. Attach the existing network volume at `/workspace`. Check `findmnt -T /workspace -o TARGET,SOURCE,FSROOT`, compare the network volume ID with `RUNPOD_VOLUME_ID`, then run `bash scripts/local-h3/runpod-volume.sh --check`. A Pod's local volume and its container filesystem cannot replace this network volume. Check the real paths of ComfyUI input, output, user data and model roots after changing templates.
2. Keep workflow files, node archives, startup scripts and model path configuration in `/workspace/opentv`. Verify the saved manifest with `sha256sum -c SHA256SUMS` from that directory. Restore missing node packages under the mounted `/workspace/ComfyUI/custom_nodes` and register that directory with the template if necessary. Avoid loading a second copy of a built-in node. Use the same compatible template and Python environment for the core and its binary dependencies.
3. For public downloads run `bash scripts/local-h3/runpod-volume.sh HTTPS_URL SHA256 /workspace/ComfyUI/models/.../filename`. The helper checks the mount and resolved destination, stages under the network volume, verifies the digest and refuses to replace files. On RunPod, `setup-h3.sh` also checks this mount and puts caches and its default install there. Keep credentials out of command lines and saved workflows.
4. Start ComfyUI with the mounted model paths and input/output directories. Check `/prompt` and the required classes in `/object_info` on the new HTTPS origin. Wait for all existing jobs to settle before changing the companion. Restart it with the new `--base`, retaining `--workflow`, `--allow` and the local `--output` cache. Change the Local H3 provider base URL to that same origin. Verify `GET http://127.0.0.1:8199/api/ref2va` and refresh the desktop Local H3 status.

### Script decisions

Script generation, director breakdowns, script prompt edits and creative agent requests use [OpenRouter Decisions](https://openrouter.ai/docs/guides/features/decisions) with [Gemini Decision 2](https://aistudio.google.com/docs/decisions-api). Enable the OpenRouter provider at `https://openrouter.ai/api/v1` with its own key. The server sends the writing brief and relevant script context to this endpoint before authoring. The configured writer still generates the script. Both the winning probability and confidence must reach 0.8. An ambiguous, malformed or unavailable decision stops writing for review. Sensitive themes add non-explicit direction while retaining the output format.

## Interfaces

- `POST /api/local-h3/start` accepts `engine` (auto, freevideo, comfyui, h3c or h3-ncnn), optional `port`, `mirror` (default or cn) and an optional absolute `modelFolder` for h3.c / h3-ncnn. `cn` tries hf-mirror.com before Hugging Face with identical pins.
- `GET /api/local-h3/logs` returns live progress and the current session log. `POST /api/local-h3/cancel` cancels that process's setup. `POST /api/local-h3/stop` stops an owned FreeVideo process when the log response reports `managed: true`.
- MCP `opentv_local_h3_status` accepts `action` values `status`, `start` and `cancel`. Use the same server process for cancellation.
- Provider writes use the active sidecar configuration and the shared provider file lock. The source-tree registrar respects `--config`, `OPENTV_CONFIG_PATH` and `OPENTV_API_ENV=test`.

## Updating pins

- Review [FreeVideo releases](https://github.com/FlashML-org/FreeVideo/releases) and update the version, URL, byte count, release digest and SHA-256 of the DER signer certificate together in `server/providers/h3-freevideo.ts`. Confirm a valid Authenticode chain on Windows.
- `fl2va.json` records the [MiniMaxAI/MiniMax-H3](https://huggingface.co/MiniMaxAI/MiniMax-H3) revision, exact file sizes and SHA-256 digests. Use the Hugging Face model API with `blobs=true` for LFS digests. For small JSON files check the Git blob ID against that revision and hash the bytes. No upstream Python files are installed. Model use is subject to the upstream license.
- Mac packaging builds [antirez/h3.c](https://github.com/antirez/h3.c) from the pinned, hash-checked archive in `desktop/scripts/build-h3.mjs`. The bundle includes the Metal shader, MIT license and third-party BSD notice. The helper uses OpenTV's OpenH264 FFmpeg and must be signed by the app's team. Update the source-tree build revision in `setup-h3.sh` at the same time.
- The optional developer scripts require a source checkout, dependencies and Node 22.19+. `bash scripts/local-h3/setup-h3.sh --engine h3c --build-only` also requires the Apple SDK and build tools. `--offline-dir` validates an existing model without downloading. The desktop package excludes these scripts.

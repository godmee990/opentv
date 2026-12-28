# Scope

User approved the proposed OpenTV Director Center expansion. Deliver working code and tests in your isolated candidate. Follow repo instructions. Deliver a simple, polished Chinese and English desktop experience from Home > AI 导演中心. Do not delegate or touch the installation. The parent integration phase alone builds and deploys the release. Write your independent commits and evidence in your assigned checkout. No edits to anyone else's files.

## Product contract

1. Add 分镜脚本 · 正常 / 分镜脚本 · 敏感 to existing LoRA suggestions and general/sensitive director profiles. Seed from current real script writer prompt, keep existing programs' branch-specific format, timing, references, original-event binding, language, refusal and safety behavior appended exactly once. Both manual and auto classified script requests must consume the right saved profile without changing the other three or model routing. Preserve existing settings, reset, reversible drafts, personal preset CRUD, style, action and camera insertion, separate saved state and conflicts. Existing v1 .director-center.json and .director-presets.json on disk have three customized prompts and six snapshots. No default re-seeding over edits, stale overwrite, destructive migration or broken old release on rollback. Keep legacy compatibility by design.
2. Add H3 六段提示词 with distinct normal and sensitive settings, clear descriptions, per-section edit, restore, explicit save and assembled preview. The ordered sections are subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music. Keep stock output byte-identical if unchanged. Model as typed ordered section registry with validated per-treatment overrides and protected dynamic content. Make each section meaningfully editable. Preserve computed shot windows, manifest and media roles, silent restrictions, LoRA and reference tokens, safety, speaker, plot and formatting constraints. Do not expose executable templating. Honor these settings on real local H3 storyboard execution from either writer, not just preview. Include whole, per-shot, independently bound, >15 s split and subsequent segments. Keep unrelated simple video and hosted behavior intact. Ensure the canvas six-section preview, LoRA draft, approval/submission, revalidation and saved evidence or reuse agree. Resolve the selected treatment honestly, including automatic, inherited and pending. Make changed settings invalidate obsolete approval or reuse when effective input changes. No post-approval prompt drift or double stacking. No hidden extra model calls.
3. Add a clear 导演测试台 from this center, independent of projects. A user can enter a short story, choose AI director or script and either treatment, preview the actual complete system and user messages with current instructions locally, select or see an explicit valid text model, click once to generate and parse a storyboard with existing configured model service, view shot details and timing and inspect the six sections for the result. Preview six sections without paid calls via local example or explicit sample shots as well. Identify whether saved or draft settings are used. Draft testing is welcome if clearly labeled without changing global settings. Never silently substitute a model. Use the same message composition and validation as production. Include model identification, text fee warning and private error handling for missing key, timeouts, malformed JSON or refusal. No sending until explicit generation, no automatic retries. Lock double clicks, handle stale results. No actual video orders, project, asset, chat or LoRA mutation. No credentials in client or logs. Desktop-only local boundaries same as existing. Prefer existing OpenRouter integration.
4. Keep startup and mounted budgets; lazy-load new UI and keep shared entry light. Keep editor usable on narrow windows. Avoid broad rewrites, existing AGENTS limits apply. Protect both working user edits and the custom release template patch anchors, especially server/creative-decision.ts and shared/storyboard-plan.ts sensitiveFraming. Leave scripts and deployment to integrator. Commit locally, by independent logical increments after checks. No PR or push.

## Validation

Build behavioral tests for v1 reads, separate prompt CRUD, invalid and stale writes, exact unchanged defaults, manual and automatic writer requests observed on mock transport, preview and submitted strings, selected model, malformed/refusal flows, split with customized second segment, H3 treatment and inputs, stale review, no dispatch on preview. Exercise normal homepage flow using Chromium with isolated test server, screenshots, mock text and H3 boundaries. Verify relevant checks, typecheck, lint, web and mounted build within resources. Report exact commands, exit codes, any tests deferred and proof paths in your checkout's .audit/report.md, include brief rationale and alternatives rejected. No external requests, paid models, live SSH or GPU. No access to actual projects, credentials or desktop. Use synthetic prompts only. No full suite in candidate.

## Inputs and isolation

For each repo-relative path below read the corresponding copy under your assigned checkout. Absolute parent reference paths (read-only) at the base:
E:/GitHub/opentv/AGENTS.md
E:/GitHub/opentv/web/AGENTS.md
E:/GitHub/opentv/shared/director-center.ts
E:/GitHub/opentv/server/director-center.ts
E:/GitHub/opentv/web/src/pages/DirectorCenter.tsx
E:/GitHub/opentv/web/src/pages/DirectorLibrary.tsx
E:/GitHub/opentv/web/src/i18n/director-center.ts
E:/GitHub/opentv/web/src/api/director-center.ts
E:/GitHub/opentv/server/index.ts
E:/GitHub/opentv/server/workflows/executor.ts
E:/GitHub/opentv/server/storyboard.ts
E:/GitHub/opentv/server/storyboard-parser.ts
E:/GitHub/opentv/server/creative-decision.ts
E:/GitHub/opentv/server/video-treatment.ts
E:/GitHub/opentv/server/lora-draft.ts
E:/GitHub/opentv/server/providers/openrouter-text.ts
E:/GitHub/opentv/server/model-lab.ts
E:/GitHub/opentv/shared/storyboard-plan.ts
E:/GitHub/opentv/shared/treatment.ts
E:/GitHub/opentv/shared/independent-storyboard.ts
E:/GitHub/opentv/server/workflows/h3-submission.ts
E:/GitHub/opentv/server/workflows/submission-prompt.ts
E:/GitHub/opentv/server/workflows/run-review.ts
E:/GitHub/opentv/web/src/components/canvas/VideoTreatmentSelect.tsx
E:/GitHub/opentv/web/src/components/canvas/LoraPicker.tsx
E:/GitHub/opentv/tests/director-center.test.ts
E:/GitHub/opentv/tests/storyboard-diagnostic.test.ts
E:/GitHub/opentv/tests/lora-browser.test.ts
E:/GitHub/opentv/scripts/build-production-desktop.mjs
E:/GitHub/opentv/scripts/deploy-opentv-prompts.mjs
Actual parent creative-decision.ts has a user edit, leave it untouched and use only your assigned checkout's baseline copy. Previous deployment evidence E:/OpenTV-Exports/director36/report.md and env.ps1 are read-only examples; never source that script as written. Use fresh private .audit paths in your checkout. For all tests set disposable HOME USERPROFILE APPDATA LOCALAPPDATA TMP TEMP TMPDIR XDG_CONFIG_HOME OPENTV_HOME OPENTV_CONFIG_PATH OPENTV_PROJECTS_DIR CLAUDE_CONFIG_DIR, disable telemetry, prevent real keys/requests. Existing Chromium C:/Users/KCadmin/AppData/Local/ms-playwright/chromium-1208/chrome-win64/chrome.exe, FFmpeg E:/Apps/OpenTV/resources/app-server/media. Reuse E:/GitHub/opentv/node_modules dependencies read-only (junction if absent, unlink only the junction you create). No dependency installation in parent. Avoid shared cache writes.

Windows has limited memory. A prior parallel tsc/browser/build exhausted commit. Serialize heavy operations (including tsc, build, harness checks and Chromium) using a Windows named mutex Local\OpenTVDirector36Heavy across both candidates. Acquire via [Threading.Mutex]::new($false,'Local\OpenTVDirector36Heavy') and .WaitOne(...) before each heavy command, release in finally, never while editing. Use GOMAXPROCS=2, RAYON_NUM_THREADS=2, test concurrency 1, no parallel builds. If insufficient system commit headroom, defer heavy builds to integration and say so. Do not change OS settings, stop other programs or touch the real installation.

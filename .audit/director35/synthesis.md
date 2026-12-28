# Director Center phase two

Parent scores from candidate diffs and evidence, in plan order

| Criterion | C1 | C2 | Reason |
| --- | --- | --- | --- |
| Editing | 3 | 4 | C2 provides prefilled rename and multi-step undo even after typing. Its undo must end on save. |
| Catalog | 3.5 | 4 | C1 has a visible list but places it below the editor. C2 has adaptive columns, multi-term search and more precise staging. |
| Persistence | 4.5 | 3 | Both separate personal libraries from committed prompts. Only C1 limits growth and rejects invisible names. |
| Propagation | 4 | 4.5 | C2 compares actual outbound system text both before and after saving. Prove both director branches as well. |
| Evidence and design | 4 | 4.5 | C2 exercises personal CRUD, with helpers reusable for packaged verification. Fresh logs required for the reported screenshot retry. |

C1 19, C2 20. Independent Gemini cross-review scored 19 and 20 and also chose C2. Use b127128b as the base with limited fixes. Keep one coherent layout and one preset API. Avoid hidden live dependencies, automatic LoRA attachment and network changes.

Required integration checks

1. Use the shared cap of 50 personal presets per profile, 150 total, and guard stored lists and create at the server. Don't disable valid updates at capacity. Validate the raw 60-unit name before trimming, reject Cc/Cf, blanks and normalized duplicates at both boundaries. Preserve revisions and handle errors distinctly. Parse request JSON once. Include malformed JSON, media type, limit, invisible name and cross-profile rename/update/delete tests. See 9f1a240b as reference.
2. Remove silent textarea truncation, retain 8001+ characters visibly and block invalid saves and appends, including NUL. Reset undo after successful prompt save. Preserve unsaved draft and close obsolete rename after conflict refresh where selected record disappeared. Avoid appending extra blank lines to trailing whitespace. Exercise these cases from the browser. Make both styles and actions searchable, expose result count and show distinguishing built-in directions above the long scrollable preview. Keep scope modest.
3. Verify legacy v1 settings and separate snapshot library, suggestion before/after save, general and sensitive actual request composition and constraints with mock transport or a real serializer fixture. Cover UI from sidebar with CRUD, conflict, navigation, reload and both languages. No real network, real generations or edits to actual settings.
4. Capture fresh test logs at integrated HEAD. C2 initial screenshot failed and the retry was unlogged, and the FFmpeg regression fixture had ENOENT. Use available local FFmpeg if possible. Verify the diff against dcebfd80 in addition to origin/main checks. Keep prioritized evidence, limitations and screenshots.

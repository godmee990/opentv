import { graded } from './quality-store.ts';
import { labStore } from './lab-store.ts';
import { tierRank } from '../../shared/v2/lora-quality.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { ActionPose, Translation } from '../../shared/v2/actions.ts';
import { auditStore } from './llm-audit-store.ts';

export function actionStore(dir: string) {
  const { run } = auditStore(dir);
  run(db => db.exec(`
    CREATE TABLE IF NOT EXISTS v2_action_poses (
      pose_id TEXT PRIMARY KEY, source_site TEXT NOT NULL DEFAULT 'ai-pose-gallery.anhao.app',
      rating_tier TEXT NOT NULL DEFAULT 'adult', system_zh TEXT NOT NULL, pose_code TEXT NOT NULL,
      category_zh TEXT NOT NULL, category_en TEXT NOT NULL, name_zh TEXT NOT NULL, name_en TEXT NOT NULL,
      professional_terms_json TEXT DEFAULT '[]', search_aliases_json TEXT DEFAULT '[]',
      staging_guidance_zh TEXT DEFAULT '', staging_guidance_en TEXT DEFAULT '',
      vision_status TEXT DEFAULT 'pending', vision_trace_id TEXT, vision_error TEXT, manual_override INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS v2_action_pose_images (
      image_id TEXT PRIMARY KEY, pose_id TEXT REFERENCES v2_action_poses(pose_id), angle_zh TEXT, angle_en TEXT,
      remote_thumb_url TEXT, remote_orig_url TEXT, local_thumb_path TEXT, local_orig_path TEXT,
      byte_size INTEGER DEFAULT 0, download_status TEXT DEFAULT 'pending', sort_order INTEGER);
    CREATE TABLE IF NOT EXISTS v2_action_lora_bindings (
      pose_id TEXT REFERENCES v2_action_poses(pose_id), lora_id TEXT REFERENCES v2_loras(id) ON DELETE CASCADE,
      match_source TEXT, match_score INTEGER, matched_terms_json TEXT, recommended_strength REAL, priority INTEGER,
      notes TEXT, dismissed INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(pose_id,lora_id));`));

  run(db => {
    for (const [table, extra] of Object.entries({
      v2_action_poses: ['gap_reason_zh', 'gap_reason_en', 'suggested_search_terms_json', 'rerank_status', 'rerank_trace_id'],
      v2_action_lora_bindings: ['fit_reason_zh', 'fit_reason_en', 'angle_note_zh', 'angle_note_en', 'rerank_trace_id'],
    })) {
      const columns = new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map(row => row.name));
      for (const column of extra) if (!columns.has(column)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' TEXT');
    }
  });

  function list(director = false): ActionPose[] {
    const quality = new Map(graded(dir, labStore(dir).loras.active()).map(l => [l.id, l.quality]));
    return run(db => {
      const poses = db.prepare(`SELECT pose_id poseId, pose_code poseCode, category_zh categoryZh, name_zh nameZh,
        category_en englishCategory, name_en englishTitle, professional_terms_json professionalTerms,
        search_aliases_json searchAliases, staging_guidance_zh stagingGuidanceZh, staging_guidance_en stagingGuidanceEn,
        gap_reason_zh gapReasonZh, gap_reason_en gapReasonEn, suggested_search_terms_json suggestedSearchTerms,
        rerank_status rerankStatus, rerank_trace_id rerankTraceId, vision_status visionStatus, vision_trace_id visionTraceId, vision_error visionError, manual_override manualOverride
        FROM v2_action_poses ORDER BY pose_id`).all();
      const images = db.prepare(`SELECT image_id imageId, angle_zh angleZh, angle_en angleEn, download_status downloadStatus
        FROM v2_action_pose_images WHERE pose_id=? ORDER BY sort_order`);
      const bindings = db.prepare(`SELECT lora_id loraId, match_source matchSource, match_score matchScore,
        fit_reason_zh fitReasonZh, fit_reason_en fitReasonEn, angle_note_zh angleNoteZh, angle_note_en angleNoteEn,
        rerank_trace_id rerankTraceId, matched_terms_json matchedTerms, recommended_strength recommendedStrength, priority, notes,
        json_extract(record,'$.displayName') displayName, fileName, json_extract(record,'$.triggerWords') triggerWords,
        coalesce(installStatus,'not_installed') installStatus FROM v2_action_lora_bindings JOIN v2_loras ON id=lora_id
        WHERE pose_id=? AND catalog_role='lora' AND dismissed=0 ORDER BY priority DESC, match_score DESC, lora_id`);
      return poses.map(p => ({
        ...p, suggestedSearchTerms: JSON.parse(String(p.suggestedSearchTerms ?? '[]')),
        manualOverride: !!p.manualOverride, professionalTerms: JSON.parse(String(p.professionalTerms)),
        searchAliases: JSON.parse(String(p.searchAliases)), images: images.all(p.poseId),
        bindings: bindings.all(p.poseId).map(b => {
          const q = quality.get(String(b.loraId));
          return { ...b, quality: q, qualityTier: q?.qualityTier, pipelineFit: q?.pipelineFit,
            installStatus: b.installStatus, matchScore: Number(b.matchScore),
            fitReason: b.fitReasonEn, matchedTerms: JSON.parse(String(b.matchedTerms)) };
        }).filter(b => !director || (b.quality?.qualityScore !== 0 && b.quality?.pipelineFit !== 'incompatible'))
          .sort((a, b) => director ? Number(b.installStatus === 'installed') - Number(a.installStatus === 'installed')
            || tierRank(a.quality) - tierRank(b.quality) || b.matchScore - a.matchScore : 0),
      })) as unknown as ActionPose[];
    });
  }

  function save(poseId: string, data: Translation, traceId?: string) {
    run(db => db.prepare(`UPDATE v2_action_poses SET category_en=?, name_en=?, professional_terms_json=?,
      search_aliases_json=?, staging_guidance_zh=?, staging_guidance_en=?, updated_at=CURRENT_TIMESTAMP,
      manual_override=?, vision_status=CASE WHEN ? IS NULL THEN vision_status ELSE 'enriched' END,
      vision_trace_id=coalesce(?,vision_trace_id), vision_error=NULL WHERE pose_id=?`)
      .run(data.englishCategory, data.englishTitle, JSON.stringify(data.professionalTerms), JSON.stringify(data.searchAliases),
        data.stagingGuidanceZh, data.stagingGuidanceEn, traceId ? 0 : 1, traceId ?? null, traceId ?? null, poseId));
  }
  return { run, list, save };
}

export type ActionStore = ReturnType<typeof actionStore>;

export function transaction(db: DatabaseSync, work: () => void) {
  db.exec('BEGIN IMMEDIATE');
  try {
    work();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

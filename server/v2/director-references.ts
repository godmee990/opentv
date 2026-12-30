import copy from './prompt-copy.json' with { type: 'json' };
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { sequenceImages, usesPrevLastFrame, type DirectorShot } from '../../shared/v2/director-studio.ts';
import type { ReferenceAsset } from '../../shared/v2/lab.ts';
import { auditStore } from './llm-audit-store.ts';
import { labStore, LabError } from './lab-store.ts';

type References = Pick<DirectorShot, 'poseImageId' | 'poseId' | 'selectedAssetIds' | 'createdAt'>
  & Partial<Pick<DirectorShot, 'continuityMode' | 'continuityFramePath' | 'sessionId'>>;

export function shotReferences(dir: string, s: References, reserve = false) {
  const { selected, assets } = labStore(dir);
  const extra: ReferenceAsset[] = [];
  const audit = auditStore(dir);
  const session = s.sessionId && audit.run(db => db.prepare(
    "SELECT json_extract(story_bible_json,'$.sceneAssetId') AS scene FROM v2_director_sessions WHERE session_id=? AND mode='sequence'"
  ).get(s.sessionId!));
  if (session && s.continuityMode && usesPrevLastFrame(s.continuityMode)) {
    const storagePath = s.continuityFramePath || '';
    const file = storagePath && lstatSync(join(dir, storagePath), { throwIfNoEntry: false });
    if (reserve || file && file.isFile() && file.size) extra.push({
      id: 'prev_last_frame', referenceRole: 'prev_last_frame', fileName: 'prev_last_frame.jpg', storagePath, byteSize: file ? file.size : 0,
      slotRole: 'other', mediaKind: 'image', label: 'prev_last_frame', mimeType: 'image/jpeg',
      enabledByDefault: false, sortOrder: 0, createdAt: s.createdAt,
    });
  }
  if (!reserve && s.continuityMode === 'prev_last_frame_first') return extra;
  if (s.poseImageId) {
    const row = audit.run(db => db.prepare(`SELECT local_orig_path FROM v2_action_pose_images
      WHERE image_id=? AND pose_id=? AND download_status='downloaded'`).get(s.poseImageId!, s.poseId));
    if (!row?.local_orig_path) throw new LabError('Choose a downloaded angle for this pose');
    const storagePath = String(row.local_orig_path);
    const file = lstatSync(join(dir, storagePath), { throwIfNoEntry: false });
    if (!file?.isFile()) throw new LabError('Missing pose image');
    extra.push({
      id: s.poseImageId, referenceRole: 'pose', fileName: s.poseImageId + '.png', storagePath, byteSize: file.size,
      slotRole: 'other', mediaKind: 'image', label: s.poseImageId, mimeType: 'image/png',
      enabledByDefault: false, sortOrder: Number.MAX_SAFE_INTEGER, createdAt: s.createdAt,
    });
  }
  if (!session) return selected(s.selectedAssetIds, extra);
  const scene = session.scene ? assets.get(String(session.scene)) : undefined;
  if (scene && scene.mediaKind !== 'image') throw new LabError('Choose a scene image');
  const images = sequenceImages(s.selectedAssetIds.map(assets.get), scene, extra.length);
  return selected([], [...images, ...extra.map((a, i) => ({ ...a, sortOrder: images.length + i }))]);
}

export function applyContinuityTag(prompt: string, pictureTag: string, isZh: boolean) {
  for (const name of ['subject_definitions', 'retention_analysis']) {
    const heading = name + ':';
    const start = prompt.indexOf(heading);
    const body = start < 0 ? '' : prompt.slice(start + heading.length).split(/\n\s*[a-z_]+:/, 1)[0];
    if (body.includes(pictureTag)) continue;
    const cue = pictureTag + ' attribute_transfer — ' + copy.continuity[Number(isZh)];
    prompt = start < 0 ? prompt + '\n' + heading + '\n' + cue : prompt.replace(heading, heading + '\n' + cue + '\n');
  }
  return prompt;
}

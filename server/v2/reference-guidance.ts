export const rolePolicy = 'Reference roles override visual guesses. Pose diagrams transfer body pose and camera geometry only (attribute_transfer). Never copy a mannequin’s identity, clothing or rendering style. Without a subject reference, derive the cast and art style from the script and story bible.';

export function referenceGuidance(ref: { refTag: string; role?: string; slotRole?: string }) {
  const role = ref.role ?? ref.slotRole;
  const prefix = ref.refTag + ' (' + role + '): ';
  if (role === 'pose') return prefix + 'attribute_transfer ONLY for body pose, framing and camera geometry. ' +
    'The mannequin supplies no identity, face, hair, clothing, skin, realism or art style. Never use it as a subject.';
  if (role === 'scene') return prefix + 'fully_preserved for environment, lighting and art style.';
  if (['male', 'female', 'character', 'prev_last_frame'].includes(role ?? '')) {
    return prefix + 'fully_preserved for identity, face, hair, wardrobe and art style.';
  }
  return prefix + 'Use only for its stated purpose.';
}

export const sectionKeys = [
  'subject_definitions', 'summary', 'retention_analysis', 'detailed_description',
  'overall_soundscape', 'non_diegetic_music',
] as const;
export type SectionKey = typeof sectionKeys[number];
export type SectionNotes = Partial<Record<SectionKey, string>>;
export type H3Treatment = 'normal' | 'sensitive';
export type H3Profiles = Record<H3Treatment, SectionNotes>;
export type H3Settings = { revision: number; profiles: H3Profiles };
export const sectionLimit = 1000;
const header = new RegExp('(?:^|\\s)(?:' + sectionKeys.join('|') + ')(?:\\s*[:：]|\\s*$)', 'i');
export const validNote = (value: string) => !!value.trim() && value.length <= sectionLimit &&
  !/[<>{}\p{Cc}\p{Cf}]|@\[|[\u2028\u2029]/u.test(value) && !header.test(value);

export function effectiveNotes(notes: SectionNotes, silent: boolean): SectionNotes {
  const result: SectionNotes = {};
  for (const key of sectionKeys) {
    if (silent && (key === 'overall_soundscape' || key === 'non_diegetic_music')) continue;
    const note = notes[key]?.trim();
    if (note) result[key] = note;
  }
  return result;
}

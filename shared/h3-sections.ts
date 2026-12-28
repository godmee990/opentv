export const sectionRegistry = {
  subject_definitions: '{{references|Use the subjects described in the shots.}}',
  summary: '{{duration}}s. {{shotTitles}}',
  retention_analysis: 'Maintain identity, wardrobe and spatial continuity through cuts. Follow the staged actions instead of freezing the reference pose.',
  detailed_description: '{{timedShotsAndDialogue}}',
  overall_soundscape: '{{soundRule}}',
  non_diegetic_music: 'None.',
} as const;
export type SectionKey = keyof typeof sectionRegistry;
export const sectionKeys = Object.keys(sectionRegistry) as SectionKey[];
export type Templates = Record<SectionKey, string>;
export type SectionNotes = Partial<Templates> & { templates?: Partial<Templates> };
export type H3Treatment = 'normal' | 'sensitive';
export type H3Profiles = Record<H3Treatment, SectionNotes>;
export type H3Edit = { revision: number; templates: Record<H3Treatment, Templates> };
export type H3Settings = { revision: number; profiles: H3Profiles };
export type H3Preset = { id: string; name: string; treatment: H3Treatment; templates: Templates };
export type H3Change = { revision: number; treatment: H3Treatment } & ({ name: string; templates: Templates } | { remove: string });
export type H3Library = { revision: number; items: H3Preset[] };
export const sectionLimit = 1000;
export const templateLimit = 2000;
export const soundRule = 'Use only specified dialogue and natural scene sounds.';
export const silenceRule = 'Silent. No voices or effects.';
const header = new RegExp('(?:^|\\s)(?:' + sectionKeys.join('|') + ')(?:\\s*[:：]|\\s*$)', 'i');
export const validNote = (value: string) => !!value.trim() && value.length <= sectionLimit &&
  !/[<>{}\p{Cc}\p{Cf}]|@\[|[\u2028\u2029]/u.test(value) && !header.test(value);

const slot = /\{\{(?:([a-zA-Z]+)|references\|([^{}|\n]+))\}\}/g;
const reserved = new RegExp('\\b(?:' + sectionKeys.join('|') + ')\\b(?:\\s*[:：]|\\s*$)', 'im');

export function validTemplate(key: SectionKey, value: string) {
  if (!value.trim() || value.length > templateLimit || reserved.test(value)) return false;
  const required = sectionRegistry[key].match(slot) ?? [];
  const actual: string[] = value.match(slot) ?? [];
  if (key === 'subject_definitions') {
    const fallback = value.matchAll(slot).next().value?.[2];
    if (actual.length !== 1 || !fallback?.trim() || reserved.test(value.replace(slot, () => fallback))) return false;
    if (value.replace(slot, () => fallback).includes('@[')) return false;
  } else if (actual.length !== required.length || !required.every(token => actual.includes(token))) return false;
  return !/[<>\p{Cc}\p{Cf}]|@\[|[\u2028\u2029]/u.test(value.replaceAll('\n', '')) && !/[{}]/.test(value.replace(slot, ''));
}

export function templatesFor(profile: SectionNotes): Templates {
  const result: Templates = { ...sectionRegistry };
  for (const key of sectionKeys) {
    const note = profile[key]?.trim();
    if (note) result[key] = key === 'non_diegetic_music' ? note : result[key] + '\n' + note;
    result[key] = profile.templates?.[key] ?? result[key];
  }
  return result;
}

export function effectiveNotes(notes: SectionNotes, silent: boolean, hasReferences = false): SectionNotes {
  const result: SectionNotes = {};
  const original = templatesFor({ ...notes, templates: undefined });
  for (const key of sectionKeys) {
    if (silent && (key === 'overall_soundscape' || key === 'non_diegetic_music')) continue;
    let template = notes.templates?.[key] ?? original[key];
    if (key === 'subject_definitions' && hasReferences) template = template.replace(slot, sectionRegistry.subject_definitions);
    if (template === sectionRegistry[key]) continue;
    if (template === original[key]) result[key] = notes[key]?.trim();
    else (result.templates ??= {})[key] = template;
  }
  return result;
}

export function compileSections(profile: SectionNotes, silent: boolean, data: {
  references: string; duration: number; shotTitles: string; timedShotsAndDialogue: string;
}) {
  const values = { ...data, soundRule: silent ? silenceRule : soundRule };
  const templates = templatesFor(effectiveNotes(profile, silent));
  return sectionKeys.map(key => key + '\n' + templates[key].replace(slot,
    (_, name: keyof typeof values, fallback?: string) => fallback ? data.references || fallback : String(values[name]))).join('\n\n');
}

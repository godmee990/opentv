const headers = ['subject_definitions', 'summary', 'retention_analysis',
  'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
export function isSixSectionPrompt(text: string) {
  const found = Array.from(text.matchAll(/^\s*([a-z_]+)\s*:/gim), m => m[1].toLowerCase())
    .filter(key => headers.includes(key));
  return found.length === headers.length && found.every((key, i) => key === headers[i]);
}

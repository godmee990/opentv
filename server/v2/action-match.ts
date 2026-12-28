import type { Lora } from '../../shared/v2/lab.ts';
import type { ActionPose } from '../../shared/v2/actions.ts';
import { transaction, type ActionStore } from './action-store.ts';

function normalized(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function termsFor(pose: ActionPose) {
  const terms = [pose.nameZh, pose.categoryZh, pose.englishTitle, pose.englishCategory,
    ...pose.professionalTerms, ...pose.searchAliases];
  const aliases = new Map([
    ['missionary', ['missionary position']], ['rear entry', ['doggy style', 'doggystyle', 'from behind']],
    ['straddle', [pose.englishTitle.includes('Reverse') ? 'reverse cowgirl' : 'cowgirl']],
    ['side lying', ['spooning']], ['standing embrace', ['standing hug']],
  ]);
  return new Set([...terms, ...aliases.get(normalized(pose.englishCategory)) ?? []]
    .map(normalized).filter(t => t.length > 1 && !/^(camera|pose|couple|adult|front|side|angle|view|two people)$/.test(t)));
}

function corpus(lora: Lora) {
  const primary = [lora.fileName, lora.displayName, lora.triggerWords, ...lora.tags];
  const secondary = [lora.usageGuide, ...lora.examples?.flatMap(e => [e.prompt, e.notes, e.samplePrompt]) ?? []];
  const index = (fields: (string | undefined)[]) => ' ' + fields.filter(Boolean).map(s => normalized(s!)).join(' | ') + ' ';
  return { lora, primary: index(primary), secondary: index(secondary) };
}

export function matchLoras(store: ActionStore, loras: Lora[]) {
  const catalog = loras.map(corpus);
  const poses = store.list();
  store.run(db => transaction(db, () => {
    db.exec("DELETE FROM v2_action_lora_bindings WHERE match_source='auto' AND dismissed=0");
    const insert = db.prepare(`INSERT INTO v2_action_lora_bindings
      (pose_id,lora_id,match_source,match_score,matched_terms_json,recommended_strength,priority,notes)
      VALUES (?,?,'auto',?,?,?,0,'') ON CONFLICT(pose_id,lora_id) DO NOTHING`);
    for (const pose of poses) {
      const terms = termsFor(pose);
      for (const { lora, primary, secondary } of catalog) {
        const matched: string[] = [];
        let score = 0;
        for (const term of terms) {
          const needle = /\p{Script=Han}/u.test(term) ? term : ' ' + term + ' ';
          if (primary.includes(needle)) score += 65;
          else if (secondary.includes(needle)) score += 35;
          else continue;
          matched.push(term);
        }
        if (matched.length) insert.run(pose.poseId, lora.id, Math.min(100, score), JSON.stringify(matched),
          lora.recommendedParams?.strength ?? lora.defaultStrength);
      }
    }
  }));
  const results = store.list();
  return { poses: results.length, bound: results.filter(p => p.bindings.length).length,
    bindings: results.reduce((sum, p) => sum + p.bindings.length, 0) };
}

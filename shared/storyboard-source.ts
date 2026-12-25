export interface SourceShot {
  index: number;
  title: string;
  durationSec: number;
  storyEvent: string;
  dialogue?: string;
}

export type StoryboardSource = { brief: string; blocks?: SourceShot[] };

export function storyboardSource(brief: string): StoryboardSource | null {
  const headings = [...brief.matchAll(/^[ \t#*_]*【\s*场景[^\r\n]*/gm)];
  if (!headings.some(h => /\d\s*秒/.test(h[0]))) return { brief };
  const blocks: SourceShot[] = [];
  for (const [i, heading] of headings.entries()) {
    const match = heading[0].trim().match(/^(?:#{1,6}\s*)?(\*\*|__|)【\s*场景\s*(\d+)\s*[:：]\s*(.+?)[，,]\s*(\d+)\s*秒\s*】\1$/);
    if (!match || Number(match[2]) !== i + 1 || !match[3].trim()) return null;
    const durationSec = Number(match[4]);
    const storyEvent = brief.slice(heading.index + heading[0].length, headings[i + 1]?.index).trim();
    if (!storyEvent || durationSec < 1 || durationSec > 15) return null;
    const dialogue = storyEvent.split(/\r?\n/).filter(line =>
      /(?:[:：](?:\*\*)?|说|问|答|喊|says?|asks?|replies)\s*[“「"][^”」"]+[”」"]/i.test(line));
    blocks.push({ index: i + 1, title: match[3].trim(), durationSec, storyEvent,
      dialogue: dialogue.join('\n') || undefined });
  }
  const sum = blocks.reduce((total, block) => total + block.durationSec, 0);
  for (const total of brief.matchAll(/(?:总时长|全片|合计|共计|total(?: duration)?)\s*[:：=为]?\s*(\d+)\s*(?:秒|s\b|seconds?\b)/gi)) {
    if (Number(total[1]) !== sum) return null;
  }
  for (const split of brief.matchAll(/\b\d+(?:\s*\+\s*\d+)+\s*(?:秒|s\b|seconds?\b)/gi)) {
    const times = split[0].match(/\d+/g)?.map(Number);
    if (times?.length !== blocks.length || times.some((sec, i) => blocks[i].durationSec !== sec)) return null;
  }
  return { brief, blocks };
}

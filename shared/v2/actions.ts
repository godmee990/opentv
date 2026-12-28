import type { Lora } from './lab.ts';

export interface ActionImage {
  imageId: string;
  angleZh: string;
  angleEn: string;
  downloadStatus: 'pending' | 'downloaded' | 'failed';
}

export interface ActionBinding extends Pick<Lora, 'displayName' | 'fileName' | 'triggerWords' | 'installStatus'> {
  loraId: string;
  matchSource: 'auto' | 'manual';
  matchScore: number;
  matchedTerms: string[];
  recommendedStrength: number;
  priority: number;
  notes: string;
}

export interface Translation {
  englishTitle: string;
  englishCategory: string;
  professionalTerms: string[];
  searchAliases: string[];
  stagingGuidanceZh: string;
  stagingGuidanceEn: string;
}

export interface ActionPose extends Translation {
  poseId: string;
  poseCode: string;
  categoryZh: string;
  nameZh: string;
  visionStatus: 'pending' | 'failed' | 'enriched';
  visionTraceId: string | null;
  visionError: string | null;
  manualOverride: boolean;
  images: ActionImage[];
  bindings: ActionBinding[];
}

export interface ActionProgress {
  running: 'crawl' | 'enrich' | null;
  completed: number;
  total: number;
  stopped: boolean;
  error?: string;
  traceId?: string;
}

export function matchesAction(pose: ActionPose, query: string) {
  return [pose.poseId, pose.nameZh, pose.categoryZh, pose.englishCategory, pose.englishTitle,
    ...pose.professionalTerms, ...pose.searchAliases, ...pose.bindings.flatMap(b => [b.displayName, b.fileName])]
    .some(value => value.toLowerCase().includes(query.trim().toLowerCase()));
}

import { defaultAdultDirectorConfig } from '@shared/v2/canvas-adult';

export function adultDirectorData(adult?: boolean) {
  return adult ? { contentRating: 'adult' as const, adultDirector: defaultAdultDirectorConfig() } : undefined;
}

export function directorPeers<T extends { type?: string; nodeType?: string; labelEn: string; labelZh: string }>(
  items: T[], label: string,
): Array<T & { adult?: boolean }> {
  return items.flatMap(item => (item.type ?? item.nodeType) === 'director'
    ? [item, { ...item, id: 'adult-director', adult: true, labelEn: label, labelZh: label }] : [item]);
}

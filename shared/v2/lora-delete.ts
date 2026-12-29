import type { Lora } from './lab.ts';

export function weightNames(item: Lora) {
  return [...new Set([item.fileName, item.originalFileName, item.installedFileName, ...item.legacyFileNames ?? []]
    .filter((name): name is string => name !== undefined))];
}

export function protectedWeight(item: Lora) {
  return weightNames(item).some(name => /^(pika_h3_flex_turbo|minimax_h3_(ref2v_turbo|fl2v_turbo|open_regenerate))/i.test(name));
}

export interface DeleteOptions { deleteLocal: boolean; deleteRemote: boolean }
export interface PurgeResult {
  purgedCount: number;
  remoteDeletedCount: number;
  failed: { id: string; fileName: string; error: string }[];
}

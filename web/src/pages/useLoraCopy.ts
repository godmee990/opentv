import { useAppStore } from '../store/useAppStore';
import { useI18n } from '../store/useI18n';
import { testCopy } from '../i18n/lora-test';

export function useLoraCopy() {
  const copy = useAppStore(state => testCopy[state.locale]);
  return { ...useI18n().lora, ...copy };
}

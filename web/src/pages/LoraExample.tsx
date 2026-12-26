import { Button } from 'open-design-ui/button';
import { useState } from 'react';
import type { LoraEntry } from '@shared/lora';
import { useI18n } from '../store/useI18n';

export function exampleFor(file: LoraEntry, example = file.personal?.example) {
  return example?.trim() || [...file.triggers, file.title || file.path.split('/').at(-1)].filter(Boolean).join(', ');
}

export function LoraExample({ text, fallback, preview }: { text: string; fallback: boolean; preview?: boolean }) {
  const { lora: t, modelLab: lab } = useI18n();
  const [copied, setCopied] = useState<string>();
  return <div className="lr-example">
    <div className="lr-row">
      <small>{fallback ? t.fallback : t.example}</small>
      <Button variant="plain" type="button" disabled={!text} onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(text);
        } catch {
          setCopied('');
        }
      }}>{copied === '' ? lab.copyFailed : copied === text ? t.copied : t.copy}</Button>
    </div>
    {preview && <pre>{text}</pre>}
  </div>;
}

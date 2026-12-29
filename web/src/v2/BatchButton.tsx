import { createPortal } from 'react-dom';
import { useId, useRef } from 'react';
import { Button } from 'open-design-ui/button';
import { useI18n } from '../store/useI18n';

export function BatchButton({ title, model, count, disabled, run, kind }: {
  title: string; model: string; count: number; disabled: boolean; run: () => void;
  kind: 'rerank' | 'enrich' | 'cards' | 'eval';
}) {
  const t = useI18n().v2.cards;
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  return <>
    <Button data-batch={kind} disabled={disabled || !model}
      onClick={() => dialog.current?.showModal()}>{title}</Button>
    {createPortal(<dialog ref={dialog} className="v2-batch"
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
      aria-labelledby={id} aria-describedby={id + '-body'}>
      <h2 id={id}>{title}</h2>
      <p id={id + '-body'}>{(count ? t.warning : t.empty).replaceAll('{count}', String(count)).replace('{unit}', kind === 'cards' || kind === 'eval' ? t.loras : t.poses)
        .replace('{model}', () => model)}</p>
      <div className="v2-actions">
        <Button variant="secondary" onClick={() => dialog.current?.close()}>{t.cancel}</Button>
        <Button data-confirm="" disabled={disabled || !count} onClick={() => {
          dialog.current?.close();
          run();
        }}>{t.confirm}</Button>
      </div>
    </dialog>, document.body)}
  </>;
}

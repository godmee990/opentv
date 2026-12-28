import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from 'open-design-ui/button';
import { useI18n } from '../store/useI18n';

export function DirectorImage({ src, thumb, alt, selected, pick }: {
  src: string; thumb?: string; alt: string; selected?: boolean; pick?: () => void;
}) {
  const d = useI18n().v2.rated;
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  const zoom = () => setOpen(true);
  return <span className="rated-thumb">
    <Button variant="ghost" aria-pressed={selected} title={alt} onClick={pick && !selected ? pick : zoom}>
      <img src={thumb ?? src} alt={alt} loading="lazy" />
    </Button>
    {pick && <Button variant="secondary" className="rated-zoom" aria-label={d.zoom} onClick={zoom}>⤢</Button>}
    {open && createPortal(<dialog className="rated-lightbox" ref={dialog} aria-label={alt}
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
      onClose={() => setOpen(false)} onClick={e => {
        if (e.target === e.currentTarget) dialog.current?.close();
      }}>
      <img src={src} alt={alt} />
      <Button variant="secondary" aria-label={d.close} onClick={() => dialog.current?.close()}>×</Button>
    </dialog>, document.body)}
  </span>;
}

import './canvas-field.css';
import { useLayoutEffect, useRef, useState, type ComponentProps, type SyntheticEvent } from 'react';

function stop(event: SyntheticEvent) {
  event.stopPropagation();
}

export const canvasButton = {
  className: 'nodrag nowheel nopan cursor-pointer',
  onPointerDown: stop, onMouseDown: stop, onDoubleClick: stop, onKeyDown: stop,
};

export function canvasField(className = '') {
  return {
    className: 'nodrag nowheel nopan select-text cursor-text ' + className,
    onPointerDown: stop, onMouseDown: stop, onDoubleClick: stop, onKeyDown: stop,
  };
}

type DraftProps = { value: string; onCommit: (value: string) => void };

function useDraft({ value, onCommit }: DraftProps) {
  const [draft, setDraft] = useState(value);
  const composing = useRef(false);
  const committed = useRef(value);
  useLayoutEffect(() => {
    if (!composing.current && value !== committed.current) {
      committed.current = value;
      setDraft(value);
    }
  }, [value]);

  function change(text: string) {
    setDraft(text);
    if (!composing.current && text !== committed.current) {
      committed.current = text;
      onCommit(text);
    }
  }
  function finish(event: SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) {
    composing.current = false;
    change(event.currentTarget.value);
  }
  return {
    value: draft,
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: finish,
    onChange: (event: SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => change(event.currentTarget.value),
    onBlur: finish,
  };
}

export function ImeSafeTextarea({ value, onCommit, onBlur, ...props }: DraftProps & Omit<ComponentProps<'textarea'>, 'value' | 'onChange'>) {
  const draft = useDraft({ value, onCommit });
  return <textarea {...props} {...canvasField(props.className)} {...draft}
    onBlur={event => { draft.onBlur(event); onBlur?.(event); }} />;
}

export function ImeSafeInput({ value, onCommit, ...props }: DraftProps & Omit<ComponentProps<'input'>, 'value' | 'onChange'>) {
  const draft = useDraft({ value, onCommit });
  return <input {...props} {...canvasField(props.className)} {...draft} />;
}

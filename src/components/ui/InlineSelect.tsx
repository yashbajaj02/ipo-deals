'use client';

import { useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

export function InlineSelect<T extends string>({
  label, value, options, onChange, align = 'end', id,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  align?: 'start' | 'end';
  id?: string;
}) {
  const listId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value);

  return (
    <div className="ipo-picker" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={(event) => {
      if (event.key === 'Escape' && open) {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button id={id} ref={trigger} type="button" aria-label={`${label}: ${selected?.label ?? 'Select'}`}
        aria-expanded={open} aria-controls={listId} className="ipo-field ipo-picker-trigger"
        onClick={() => setOpen(!open)}>
        <span>{selected?.label ?? 'Select'}</span><ChevronDown size={15} aria-hidden />
      </button>
      <div id={listId} role="group" aria-label={label} hidden={!open} className={`ipo-picker-options ipo-picker-${align}`}>
        {options.map((option) => (
          <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => {
            onChange(option.value);
            setOpen(false);
            trigger.current?.focus();
          }}>{option.label}</button>
        ))}
      </div>
    </div>
  );
}

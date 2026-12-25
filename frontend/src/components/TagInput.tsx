import React, { useState } from 'react';
import { Tag } from './ui';

interface TagInputProps {
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  tagColor?: string;
}

export const TagInput: React.FC<TagInputProps> = ({
  values,
  onChange,
  placeholder,
  tagColor = 'blue',
}) => {
  const [draft, setDraft] = useState('');

  const commit = (raw: string) => {
    const parts = raw
      .split(/[,，;；\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    onChange(Array.from(new Set([...values, ...parts])));
  };

  return (
    <div className="min-h-[32px] w-full flex flex-wrap items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--card)] px-2 py-1 focus-within:border-[var(--primary)] focus-within:ring-2 focus-within:ring-[var(--ring)]/25 transition-colors">
      {values.map((val) => (
        <Tag
          key={val}
          color={tagColor}
          closable
          onClose={() => onChange(values.filter((v) => v !== val))}
          className="font-mono"
        >
          {val}
        </Tag>
      ))}
      <input
        type="text"
        value={draft}
        placeholder={values.length === 0 ? placeholder : ''}
        onChange={(e) => {
          const val = e.target.value;
          if (/[,，;；\n]/.test(val)) {
            commit(val);
            setDraft('');
          } else {
            setDraft(val);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit(draft);
            setDraft('');
          } else if (e.key === 'Backspace' && draft === '' && values.length > 0) {
            onChange(values.slice(0, -1));
          }
        }}
        onBlur={() => {
          if (draft.trim()) {
            commit(draft);
            setDraft('');
          }
        }}
        className="flex-1 min-w-[96px] bg-transparent border-0 p-0 text-[13px] leading-[22px] text-[var(--foreground)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
      />
    </div>
  );
};

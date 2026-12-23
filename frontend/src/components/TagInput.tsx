import React from 'react';
import { Select, Tag } from 'antd';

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
  return (
    <Select
      mode="tags"
      style={{ width: '100%' }}
      value={values}
      onChange={(next) => {
        const cleaned = Array.from(
          new Set(
            next
              .flatMap((v) => String(v).split(/[,，;；\n]+/))
              .map((s) => s.trim())
              .filter(Boolean)
          )
        );
        onChange(cleaned);
      }}
      tokenSeparators={[',', '，', ';', '；']}
      placeholder={placeholder}
      open={false}
      suffixIcon={null}
      tagRender={(props) => {
        const { label, closable, onClose } = props;
        return (
          <Tag
            color={tagColor}
            closable={closable}
            onClose={onClose}
            style={{ marginInlineEnd: 4, fontFamily: 'monospace' }}
          >
            {label}
          </Tag>
        );
      }}
    />
  );
};

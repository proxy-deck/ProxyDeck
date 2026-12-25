import React, { useState } from 'react';
import { Tooltip } from './ui';
import { Check, Copy } from 'lucide-react';

const copyTextFallback = (text: string) => {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
};

interface CopyButtonProps {
  text: string;
  label?: string;
}

export const CopyButton: React.FC<CopyButtonProps> = ({ text, label = '复制' }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        copyTextFallback(text);
      }
    } catch {
      copyTextFallback(text);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  return (
    <Tooltip title={copied ? '已复制' : label}>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={label}
        className="inline-flex items-center justify-center rounded p-0.5 opacity-60 hover:opacity-100 cursor-pointer transition-opacity shrink-0"
        style={{ color: 'inherit', background: 'none', border: 0 }}
      >
        {copied ? <Check className="w-3.5 h-3.5 text-[#389e0d]" /> : <Copy className="w-3.5 h-3.5" />}
      </button>
    </Tooltip>
  );
};

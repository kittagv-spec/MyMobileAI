import React, {useState} from 'react';
import {Check, Copy} from 'lucide-react';
import {sanitizeHttpUrl} from '../lib/tools';

interface MarkdownMessageProps {
  content: string;
}

const CodeBlock: React.FC<{lang: string; code: string}> = ({lang, code}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="my-3 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-100">
      <div className="flex items-center justify-between px-3.5 py-2 bg-slate-900/90 border-b border-slate-800 text-xs text-slate-400">
        <span className="font-mono">{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 text-slate-300 hover:text-white transition-colors min-h-[28px] px-2 rounded-md hover:bg-slate-800"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-teal-400" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-xs leading-relaxed font-mono">
        <code>{code}</code>
      </pre>
    </div>
  );
};

function renderInline(text: string): React.ReactNode[] {
  // Split inline code, Markdown links, bold, italic, and citation labels [W1]/[K1] safely
  const regex = /(`[^`]+`|\[[^\]\n]+\]\([^)\n]+\)|\*\*[^*]+\*\*|\*[^*\n]+\*|\[(?:W|K)\d+\])/g;
  const parts = text.split(regex);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[0.86em] text-teal-800 dark:text-teal-300"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    const linkMatch = part.match(/^\[([^\]\n]+)\]\(([^)\n]+)\)$/);
    if (linkMatch) {
      const label = linkMatch[1];
      const safeUrl = sanitizeHttpUrl(linkMatch[2]);
      if (safeUrl) {
        return (
          <a
            key={idx}
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-teal-700 dark:text-teal-400 underline underline-offset-2 hover:opacity-80 break-all"
          >
            {label}
          </a>
        );
      }
      return <React.Fragment key={idx}>{label}</React.Fragment>;
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-950 dark:text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length >= 3 && !part.startsWith('**')) {
      return (
        <em key={idx} className="italic">
          {part.slice(1, -1)}
        </em>
      );
    }
    if (/^\[(?:W|K)\d+\]$/.test(part)) {
      return (
        <span
          key={idx}
          className="font-mono text-xs font-semibold text-teal-700 dark:text-teal-400 mx-0.5"
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const MarkdownMessage: React.FC<MarkdownMessageProps> = ({content}) => {
  const segments: Array<{type: 'text' | 'code'; lang?: string; body: string}> = [];
  const fenceRegex = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(content)) !== null) {
    if (match.index > lastIdx) {
      segments.push({type: 'text', body: content.slice(lastIdx, match.index)});
    }
    segments.push({
      type: 'code',
      lang: match[1].trim() || 'text',
      body: match[2].replace(/\r?\n$/, ''),
    });
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < content.length) {
    const tail = content.slice(lastIdx);
    const unclosedFence = tail.match(/```([^\r\n`]*)\r?\n([\s\S]*)$/);
    if (unclosedFence && unclosedFence.index !== undefined) {
      if (unclosedFence.index > 0) {
        segments.push({type: 'text', body: tail.slice(0, unclosedFence.index)});
      }
      segments.push({
        type: 'code',
        lang: unclosedFence[1].trim() || 'text',
        body: unclosedFence[2].replace(/\r?\n$/, ''),
      });
    } else {
      segments.push({type: 'text', body: tail});
    }
  }

  return (
    <div className="space-y-2 text-[15px] leading-relaxed break-words">
      {segments.map((seg, i) => {
        if (seg.type === 'code') {
          return <CodeBlock key={i} lang={seg.lang || 'code'} code={seg.body} />;
        }

        const lines = seg.body.split('\n');
        return (
          <div key={i} className="space-y-1.5">
            {lines.map((line, lineIdx) => {
              const trimmed = line.trim();
              if (!trimmed) return <div key={lineIdx} className="h-1.5" />;

              if (/^([-*_]){3,}$/.test(trimmed)) {
                return <hr key={lineIdx} className="my-2 border-slate-200 dark:border-slate-800" />;
              }
              if (/^###\s+/.test(trimmed)) {
                return (
                  <h4 key={lineIdx} className="text-sm font-bold text-slate-900 dark:text-slate-100 pt-1.5">
                    {renderInline(trimmed.replace(/^###\s+/, ''))}
                  </h4>
                );
              }
              if (/^##\s+/.test(trimmed)) {
                return (
                  <h3 key={lineIdx} className="text-base font-bold text-slate-900 dark:text-slate-100 pt-2">
                    {renderInline(trimmed.replace(/^##\s+/, ''))}
                  </h3>
                );
              }
              if (/^#\s+/.test(trimmed)) {
                return (
                  <h2 key={lineIdx} className="text-lg font-bold text-slate-900 dark:text-slate-100 pt-2">
                    {renderInline(trimmed.replace(/^#\s+/, ''))}
                  </h2>
                );
              }
              if (/^[-*•]\s+/.test(trimmed)) {
                return (
                  <div key={lineIdx} className="flex gap-2.5 pl-1">
                    <span className="text-teal-700 dark:text-teal-400 select-none shrink-0">•</span>
                    <div className="flex-1">{renderInline(trimmed.replace(/^[-*•]\s+/, ''))}</div>
                  </div>
                );
              }
              const ordered = trimmed.match(/^(\d+)\.\s+(.*)$/);
              if (ordered) {
                return (
                  <div key={lineIdx} className="flex gap-2.5 pl-1">
                    <span className="font-mono text-xs text-slate-500 dark:text-slate-400 pt-1 shrink-0 tabular-nums">
                      {ordered[1]}.
                    </span>
                    <div className="flex-1">{renderInline(ordered[2])}</div>
                  </div>
                );
              }

              return <p key={lineIdx}>{renderInline(line)}</p>;
            })}
          </div>
        );
      })}
    </div>
  );
};

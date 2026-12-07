import React from 'react';
import {
  InlineMarkdownToken,
  parseSafeMarkdownBlocks,
} from '../lib/blogCms';

interface SafeMarkdownPreviewProps {
  markdown: string;
  emptyMessage?: string;
}

const renderInlineTokens = (tokens: InlineMarkdownToken[], keyPrefix: string) =>
  tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (token.type) {
      case 'bold':
        return (
          <strong key={key} className="font-semibold text-slate-900">
            {token.text}
          </strong>
        );
      case 'italic':
        return (
          <em key={key} className="italic text-slate-800">
            {token.text}
          </em>
        );
      case 'code':
        return (
          <code
            key={key}
            className="rounded-md bg-slate-100 border border-slate-200/80 px-1.5 py-0.5 font-mono text-[12px] text-emerald-800"
          >
            {token.text}
          </code>
        );
      case 'link':
        return (
          <a
            key={key}
            href={token.url}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="font-medium text-emerald-700 underline decoration-emerald-600/40 underline-offset-2 hover:text-emerald-800"
          >
            {token.label}
          </a>
        );
      default:
        return <React.Fragment key={key}>{token.text}</React.Fragment>;
    }
  });

export const SafeMarkdownPreview: React.FC<SafeMarkdownPreviewProps> = ({
  markdown,
  emptyMessage = 'Nothing to preview yet. Start writing in Markdown to see a live preview.',
}) => {
  const blocks = React.useMemo(() => parseSafeMarkdownBlocks(markdown), [markdown]);

  if (blocks.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-8 text-center text-sm text-slate-500">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div className="space-y-4 text-[15px] leading-relaxed text-slate-700">
      {blocks.map((block, idx) => {
        const key = `md-block-${idx}`;
        switch (block.type) {
          case 'heading': {
            if (block.level === 1) {
              return (
                <h1
                  key={key}
                  className="text-2xl font-bold tracking-tight text-slate-900 pt-2 first:pt-0"
                >
                  {renderInlineTokens(block.tokens, key)}
                </h1>
              );
            }
            if (block.level === 2) {
              return (
                <h2
                  key={key}
                  className="text-xl font-bold tracking-tight text-slate-900 pt-3 border-t border-slate-100 first:border-t-0 first:pt-0"
                >
                  {renderInlineTokens(block.tokens, key)}
                </h2>
              );
            }
            if (block.level === 3) {
              return (
                <h3 key={key} className="text-lg font-semibold text-slate-900 pt-2">
                  {renderInlineTokens(block.tokens, key)}
                </h3>
              );
            }
            return (
              <h4 key={key} className="text-base font-semibold text-slate-900 pt-1">
                {renderInlineTokens(block.tokens, key)}
              </h4>
            );
          }
          case 'paragraph':
            return (
              <p key={key} className="text-slate-700 leading-7">
                {renderInlineTokens(block.tokens, key)}
              </p>
            );
          case 'unordered_list':
            return (
              <ul key={key} className="list-disc pl-6 space-y-1.5 text-slate-700">
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-li-${itemIdx}`} className="leading-6">
                    {renderInlineTokens(item, `${key}-li-${itemIdx}`)}
                  </li>
                ))}
              </ul>
            );
          case 'ordered_list':
            return (
              <ol key={key} className="list-decimal pl-6 space-y-1.5 text-slate-700">
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-ol-${itemIdx}`} className="leading-6">
                    {renderInlineTokens(item, `${key}-ol-${itemIdx}`)}
                  </li>
                ))}
              </ol>
            );
          case 'blockquote':
            return (
              <blockquote
                key={key}
                className="rounded-xl border border-slate-200 bg-slate-50/90 px-4 py-3 text-slate-700 italic space-y-1"
              >
                {block.lines.map((lineTokens, lineIdx) => (
                  <p key={`${key}-q-${lineIdx}`}>
                    {renderInlineTokens(lineTokens, `${key}-q-${lineIdx}`)}
                  </p>
                ))}
              </blockquote>
            );
          case 'code_block':
            return (
              <pre
                key={key}
                className="overflow-x-auto rounded-xl bg-slate-900 p-4 text-xs font-mono leading-relaxed text-slate-100"
              >
                <code>{block.code}</code>
              </pre>
            );
          case 'hr':
            return <hr key={key} className="border-slate-200 my-4" />;
          default:
            return null;
        }
      })}
    </div>
  );
};

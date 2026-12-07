import React from 'react';
import {
  InlineMarkdownToken,
  MarkdownListItem,
  parseInlineMarkdown,
  parseSafeMarkdownBlocks,
} from '../lib/blogCms';

interface SafeMarkdownPreviewProps {
  markdown: string;
  emptyMessage?: string;
}

const hasNestedFormattingSyntax = (text: string) =>
  /(\*\*|\*|~~|==|`|<br\s*\/?>|<u>|\[[^\]]+\]\([^)]+\))/i.test(text);

const renderNestedInline = (
  text: string,
  keyPrefix: string,
  depth: number,
  allowLinks: boolean
): React.ReactNode => {
  if (depth >= 3 || !hasNestedFormattingSyntax(text)) {
    return text;
  }
  const innerTokens = parseInlineMarkdown(text, { allowLinks });
  if (innerTokens.length === 1 && innerTokens[0].type === 'text') {
    return innerTokens[0].text;
  }
  return renderInlineTokens(innerTokens, keyPrefix, depth + 1, allowLinks);
};

const renderInlineTokens = (
  tokens: InlineMarkdownToken[],
  keyPrefix: string,
  depth = 0,
  allowLinks = true
): React.ReactNode =>
  tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (token.type) {
      case 'bold_italic':
        return (
          <strong key={key} className="font-semibold italic text-slate-900">
            {renderNestedInline(token.text, key, depth, allowLinks)}
          </strong>
        );
      case 'bold':
        return (
          <strong key={key} className="font-semibold text-slate-900">
            {renderNestedInline(token.text, key, depth, allowLinks)}
          </strong>
        );
      case 'italic':
        return (
          <em key={key} className="italic text-slate-800">
            {renderNestedInline(token.text, key, depth, allowLinks)}
          </em>
        );
      case 'underline':
        return (
          <u key={key} className="underline decoration-slate-400 underline-offset-2">
            {renderNestedInline(token.text, key, depth, allowLinks)}
          </u>
        );
      case 'strikethrough':
        return (
          <s key={key} className="line-through text-slate-500">
            {renderNestedInline(token.text, key, depth, allowLinks)}
          </s>
        );
      case 'highlight':
        return (
          <mark key={key} className="rounded bg-amber-200/75 px-1 py-0.5 text-slate-900">
            {renderNestedInline(token.text, key, depth, allowLinks)}
          </mark>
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
      case 'link': {
        const isExternal = /^https?:\/\//i.test(token.url);
        return (
          <a
            key={key}
            href={token.url}
            target={isExternal ? '_blank' : undefined}
            rel={isExternal ? 'noopener noreferrer nofollow' : undefined}
            className="font-medium text-emerald-700 underline decoration-emerald-600/40 underline-offset-2 hover:text-emerald-800"
          >
            {renderNestedInline(token.label, key, depth, false)}
          </a>
        );
      }
      case 'br':
        return <br key={key} />;
      default:
        return <React.Fragment key={key}>{token.text}</React.Fragment>;
    }
  });

const renderList = (
  type: 'unordered_list' | 'ordered_list',
  items: MarkdownListItem[],
  keyPrefix: string,
  depth = 0
): React.ReactNode => {
  const Tag = type === 'unordered_list' ? 'ul' : 'ol';
  const listStyleClass =
    type === 'unordered_list'
      ? depth === 0
        ? 'list-disc'
        : depth === 1
        ? 'list-[circle]'
        : 'list-[square]'
      : 'list-decimal';

  return (
    <Tag
      key={keyPrefix}
      className={`${listStyleClass} pl-6 space-y-1.5 text-slate-700 ${depth > 0 ? 'mt-1.5' : ''}`}
    >
      {items.map((item, itemIdx) => {
        const itemKey = `${keyPrefix}-li-${itemIdx}`;
        return (
          <li key={itemKey} className="leading-6">
            <span>{renderInlineTokens(item.tokens, itemKey)}</span>
            {item.children.map((child, childIdx) =>
              renderList(child.type, child.items, `${itemKey}-sub-${childIdx}`, depth + 1)
            )}
          </li>
        );
      })}
    </Tag>
  );
};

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
            if (block.level === 4) {
              return (
                <h4 key={key} className="text-base font-semibold text-slate-900 pt-1">
                  {renderInlineTokens(block.tokens, key)}
                </h4>
              );
            }
            if (block.level === 5) {
              return (
                <h5 key={key} className="text-sm font-semibold uppercase tracking-wide text-slate-800 pt-1">
                  {renderInlineTokens(block.tokens, key)}
                </h5>
              );
            }
            return (
              <h6 key={key} className="text-xs font-semibold uppercase tracking-wider text-slate-600 pt-1">
                {renderInlineTokens(block.tokens, key)}
              </h6>
            );
          }
          case 'paragraph':
            return (
              <p key={key} className="text-slate-700 leading-7">
                {renderInlineTokens(block.tokens, key)}
              </p>
            );
          case 'unordered_list':
          case 'ordered_list':
            return renderList(block.type, block.items, key);
          case 'table':
            return (
              <div key={key} className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full border-collapse text-left text-xs sm:text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      {block.headers.map((headerTokens, colIdx) => {
                        const align = block.alignments[colIdx];
                        const alignClass =
                          align === 'center'
                            ? 'text-center'
                            : align === 'right'
                            ? 'text-right'
                            : 'text-left';
                        return (
                          <th
                            key={`${key}-th-${colIdx}`}
                            className={`px-3.5 py-2.5 font-semibold text-slate-900 ${alignClass}`}
                          >
                            {renderInlineTokens(headerTokens, `${key}-th-${colIdx}`)}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {block.rows.map((rowCells, rowIdx) => (
                      <tr key={`${key}-tr-${rowIdx}`} className="hover:bg-slate-50/50">
                        {rowCells.map((cellTokens, colIdx) => {
                          const align = block.alignments[colIdx];
                          const alignClass =
                            align === 'center'
                              ? 'text-center'
                              : align === 'right'
                              ? 'text-right'
                              : 'text-left';
                          return (
                            <td
                              key={`${key}-td-${rowIdx}-${colIdx}`}
                              className={`px-3.5 py-2.5 text-slate-700 align-top ${alignClass}`}
                            >
                              {renderInlineTokens(cellTokens, `${key}-td-${rowIdx}-${colIdx}`)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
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

import {
  InlineMarkdownToken,
  MarkdownListItem,
  isSafeBlogLinkUrl,
  parseInlineMarkdown,
  parseSafeMarkdownBlocks,
} from './blogCms';

export interface WordPasteConversionStats {
  headings: number;
  links: number;
  listItems: number;
  tables: number;
}

export interface WordPasteConversionResult {
  markdown: string;
  isWordHtml: boolean;
  usedHtmlConversion: boolean;
  stats: WordPasteConversionStats;
}

type HtmlNode =
  | { type: 'text'; text: string }
  | { type: 'marker'; text: string }
  | {
      type: 'element';
      tag: string;
      attrs: Record<string, string>;
      children: HtmlNode[];
    };

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const IGNORED_TAGS = new Set([
  'applet',
  'audio',
  'button',
  'canvas',
  'datalist',
  'form',
  'frame',
  'frameset',
  'head',
  'iframe',
  'input',
  'link',
  'math',
  'meta',
  'noscript',
  'object',
  'option',
  'script',
  'select',
  'style',
  'svg',
  'template',
  'textarea',
  'title',
  'video',
  'xml',
]);

const IMPLICIT_CLOSE_SAME_TAG = new Set(['li', 'p', 'tr', 'td', 'th', 'dt', 'dd', 'option']);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  sbquo: '‚',
  ldquo: '“',
  rdquo: '”',
  bdquo: '„',
  hellip: '…',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  plusmn: '±',
  times: '×',
  divide: '÷',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  sect: '§',
  para: '¶',
  laquo: '«',
  raquo: '»',
  lsaquo: '‹',
  rsaquo: '›',
  larr: '←',
  rarr: '→',
  uarr: '↑',
  darr: '↓',
  harr: '↔',
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (full, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return code === 160 ? ' ' : String.fromCodePoint(code);
      }
      return full;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return code === 160 ? ' ' : String.fromCodePoint(code);
      }
      return full;
    }
    return NAMED_ENTITIES[lower] ?? full;
  });
}

export function isMicrosoftWordHtml(html: string): boolean {
  if (!html) return false;
  return (
    /urn:schemas-microsoft-com:office:(word|office)/i.test(html) ||
    /ProgId\s+content=['"]?Word\.Document/i.test(html) ||
    /Microsoft\s+Word/i.test(html) ||
    /\bclass=['"]?[^'"]*\bMso(?:Normal|Title|Subtitle|Heading[1-6]|ListParagraph|Quote|IntenseQuote|TableGrid|Hyperlink)/i.test(
      html
    ) ||
    /mso-(?:list|style-name|outline-level|bidi-font|ascii-font|fareast-font)/i.test(html) ||
    /<!(?:--)?\[if\s+!supportLists\](?:--)?>/i.test(html)
  );
}

export function hasStructuredRichHtml(html: string): boolean {
  if (!html) return false;
  if (isMicrosoftWordHtml(html)) return true;
  return (
    /<(?:h[1-6]|ul|ol|li|table|blockquote|pre|strong|b|em|i|u|s|del|strike|mark|code|a\s+[^>]*href)\b/i.test(
      html
    ) ||
    /style\s*=\s*['"][^'"]*(?:font-weight|font-style|text-decoration|background(?:-color)?|mso-highlight)/i.test(
      html
    )
  );
}

function parseWordListStyles(fullHtml: string): Map<string, 'ordered' | 'unordered'> {
  const map = new Map<string, 'ordered' | 'unordered'>();
  const styleMatches = fullHtml.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) ?? [];
  for (const styleBlock of styleMatches) {
    const levelRegex = /@list\s+(l\d+):level(\d+)\s*\{([^}]*)\}/gi;
    let match: RegExpExecArray | null;
    while ((match = levelRegex.exec(styleBlock)) !== null) {
      const listId = match[1].toLowerCase();
      const level = match[2];
      const body = match[3] || '';
      const fmtMatch = /mso-level-number-format\s*:\s*([a-z-]+)/i.exec(body);
      if (fmtMatch) {
        const fmt = fmtMatch[1].toLowerCase();
        map.set(`${listId}:${level}`, fmt === 'bullet' ? 'unordered' : 'ordered');
      } else {
        map.set(`${listId}:${level}`, 'ordered');
      }
    }
  }
  return map;
}

function extractHtmlFragment(fullHtml: string): string {
  const startMarker = '<!--StartFragment-->';
  const endMarker = '<!--EndFragment-->';
  const startIdx = fullHtml.indexOf(startMarker);
  const endIdx = fullHtml.indexOf(endMarker);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    return fullHtml.slice(startIdx + startMarker.length, endIdx);
  }
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(fullHtml);
  if (bodyMatch) {
    return bodyMatch[1];
  }
  return fullHtml;
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase();
    // Strip inline event handlers for defense-in-depth
    if (name.startsWith('on')) continue;
    const rawValue = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeHtmlEntities(rawValue);
  }
  return attrs;
}

function parseHtmlToAst(fragment: string): HtmlNode[] {
  const root: HtmlNode & { type: 'element' } = {
    type: 'element',
    tag: 'root',
    attrs: {},
    children: [],
  };
  const stack: Array<HtmlNode & { type: 'element' }> = [root];

  let cursor = 0;
  const len = fragment.length;

  while (cursor < len) {
    const lt = fragment.indexOf('<', cursor);
    if (lt === -1) {
      const text = decodeHtmlEntities(fragment.slice(cursor));
      if (text) stack[stack.length - 1].children.push({ type: 'text', text });
      break;
    }

    if (lt > cursor) {
      const text = decodeHtmlEntities(fragment.slice(cursor, lt));
      if (text) stack[stack.length - 1].children.push({ type: 'text', text });
    }

    // Handle comments & Word conditional comments (<!--[if ...]--> and <![if ...]>)
    if (fragment.startsWith('<!--', lt)) {
      const supportListsMarker = '<!--[if !supportlists]-->';
      if (fragment.slice(lt, lt + supportListsMarker.length).toLowerCase() === supportListsMarker) {
        const endIfIdx = fragment
          .toLowerCase()
          .indexOf('<!--[endif]-->', lt + supportListsMarker.length);
        if (endIfIdx !== -1) {
          const innerMarkerHtml = fragment.slice(lt + supportListsMarker.length, endIfIdx);
          const markerText = decodeHtmlEntities(innerMarkerHtml.replace(/<[^>]*>/g, '')).trim();
          stack[stack.length - 1].children.push({ type: 'marker', text: markerText });
          cursor = endIfIdx + '<!--[endif]-->'.length;
          continue;
        }
      }

      // Skip standard HTML comments and MSO conditional blocks like <!--[if gte mso 9]>...<![endif]-->
      if (/^<!--\[if\b/i.test(fragment.slice(lt, lt + 20))) {
        const endIfIdx = fragment.toLowerCase().indexOf('<![endif]-->', lt + 8);
        if (endIfIdx !== -1) {
          cursor = endIfIdx + '<![endif]-->'.length;
          continue;
        }
      }

      const endComment = fragment.indexOf('-->', lt + 4);
      cursor = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // Handle desktop Word non-comment conditional tags (<![if !supportLists]>...<![endif]>)
    if (fragment.slice(lt, lt + 21).toLowerCase() === '<![if !supportlists]>') {
      const endIfIdx = fragment.toLowerCase().indexOf('<![endif]>', lt + 21);
      if (endIfIdx !== -1) {
        const innerMarkerHtml = fragment.slice(lt + 21, endIfIdx);
        const markerText = decodeHtmlEntities(innerMarkerHtml.replace(/<[^>]*>/g, '')).trim();
        stack[stack.length - 1].children.push({ type: 'marker', text: markerText });
        cursor = endIfIdx + '<![endif]>'.length;
        continue;
      }
    }

    if (/^<!\[if\b/i.test(fragment.slice(lt, lt + 10))) {
      const endIfIdx = fragment.toLowerCase().indexOf('<![endif]>', lt + 5);
      if (endIfIdx !== -1) {
        cursor = endIfIdx + '<![endif]>'.length;
        continue;
      }
    }

    // Handle XML declaration / DOCTYPE
    if (fragment.startsWith('<!', lt) || fragment.startsWith('<?', lt)) {
      const gt = fragment.indexOf('>', lt + 2);
      cursor = gt === -1 ? len : gt + 1;
      continue;
    }

    // Find end of tag cleanly, accounting for quoted attribute values
    let gt = lt + 1;
    let quoteChar: '"' | "'" | null = null;
    while (gt < len) {
      const ch = fragment[gt];
      if (quoteChar) {
        if (ch === quoteChar) quoteChar = null;
      } else {
        if (ch === '"' || ch === "'") quoteChar = ch;
        else if (ch === '>') break;
      }
      gt++;
    }

    if (gt >= len) {
      const text = decodeHtmlEntities(fragment.slice(lt));
      if (text) stack[stack.length - 1].children.push({ type: 'text', text });
      break;
    }

    const rawTag = fragment.slice(lt + 1, gt).trim();
    cursor = gt + 1;

    if (!rawTag) continue;

    // Closing tag
    if (rawTag.startsWith('/')) {
      const closeTag = rawTag.slice(1).trim().toLowerCase().split(/\s+/)[0];
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tag === closeTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const selfClosing = rawTag.endsWith('/');
    const tagContent = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = tagContent.search(/\s/);
    const tagName = (spaceIdx === -1 ? tagContent : tagContent.slice(0, spaceIdx)).toLowerCase();
    const rawAttrs = spaceIdx === -1 ? '' : tagContent.slice(spaceIdx + 1);

    // Ignored / dangerous tags: fast-forward to matching closing tag
    if (IGNORED_TAGS.has(tagName)) {
      if (!selfClosing && !VOID_TAGS.has(tagName)) {
        const closePattern = new RegExp(`</${tagName}\\s*>`, 'i');
        const remaining = fragment.slice(cursor);
        const closeMatch = closePattern.exec(remaining);
        if (closeMatch) {
          cursor += closeMatch.index + closeMatch[0].length;
        } else {
          cursor = len;
        }
      }
      continue;
    }

    // Skip empty Office VML/namespaced shape markup blocks (w:*, v:*, m:*) cleanly unless o:p
    if (/^(?:w|v|m):/.test(tagName)) {
      if (!selfClosing) {
        const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const closePattern = new RegExp(`</${escapedTag}\\s*>`, 'i');
        const remaining = fragment.slice(cursor);
        const closeMatch = closePattern.exec(remaining);
        if (closeMatch) {
          cursor += closeMatch.index + closeMatch[0].length;
        }
      }
      continue;
    }

    const attrs = parseAttributes(rawAttrs);

    // In HTML, any opening block element implicitly closes an open <p> on the stack
    if (stack[stack.length - 1].tag === 'p' && isBlockElementTag(tagName)) {
      stack.pop();
    } else if (IMPLICIT_CLOSE_SAME_TAG.has(tagName) && stack[stack.length - 1].tag === tagName) {
      stack.pop();
    }

    const node: HtmlNode & { type: 'element' } = {
      type: 'element',
      tag: tagName,
      attrs,
      children: [],
    };
    stack[stack.length - 1].children.push(node);

    if (!selfClosing && !VOID_TAGS.has(tagName)) {
      stack.push(node);
    }
  }

  return root.children;
}

function parseInlineStyle(styleRaw: string | undefined): Record<string, string> {
  const styles: Record<string, string> = {};
  if (!styleRaw) return styles;
  for (const decl of styleRaw.split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop && val) {
      styles[prop] = val;
    }
  }
  return styles;
}

interface InlineFormatting {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  highlight: boolean;
  code: boolean;
  insideLink: boolean;
}

const DEFAULT_INLINE_FMT: InlineFormatting = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  highlight: false,
  code: false,
  insideLink: false,
};

function isMeaningfulHighlightColor(value: string | undefined): boolean {
  if (!value) return false;
  const clean = value.trim().toLowerCase();
  if (!clean) return false;
  return (
    clean !== 'none' &&
    clean !== 'transparent' &&
    clean !== 'inherit' &&
    clean !== 'initial' &&
    clean !== 'unset' &&
    clean !== 'white' &&
    clean !== '#fff' &&
    clean !== '#ffffff' &&
    clean !== 'rgb(255, 255, 255)' &&
    clean !== 'rgb(255,255,255)' &&
    clean !== 'window' &&
    clean !== 'windowtext'
  );
}

function mergeInlineFormatting(
  el: HtmlNode & { type: 'element' },
  parent: InlineFormatting
): InlineFormatting {
  const styles = parseInlineStyle(el.attrs.style);
  const next = { ...parent };
  const tag = el.tag;

  if (tag === 'strong' || tag === 'b') next.bold = true;
  if (tag === 'em' || tag === 'i') next.italic = true;
  if (tag === 'u') next.underline = true;
  if (tag === 's' || tag === 'del' || tag === 'strike') next.strike = true;
  if (tag === 'mark') next.highlight = true;
  if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'tt') next.code = true;

  const fw = styles['font-weight']?.toLowerCase();
  if (fw) {
    if (fw === 'bold' || fw === 'bolder' || Number.parseInt(fw, 10) >= 600) {
      next.bold = true;
    } else if (fw === 'normal' || (Number.parseInt(fw, 10) > 0 && Number.parseInt(fw, 10) < 500)) {
      next.bold = false;
    }
  }

  const fs = styles['font-style']?.toLowerCase();
  if (fs === 'italic' || fs === 'oblique') {
    next.italic = true;
  } else if (fs === 'normal') {
    next.italic = false;
  }

  const td = (styles['text-decoration'] || styles['text-decoration-line'] || '').toLowerCase();
  if (td) {
    if (td.includes('line-through')) next.strike = true;
    if (td.includes('underline') && !next.insideLink) next.underline = true;
    if (td === 'none') {
      next.underline = false;
      next.strike = false;
    }
  }

  const hl = styles['mso-highlight'] || styles['background-color'] || styles['background'];
  if (isMeaningfulHighlightColor(hl) && tag !== 'p' && tag !== 'div' && tag !== 'td' && tag !== 'th' && tag !== 'table' && tag !== 'blockquote' && tag !== 'pre') {
    next.highlight = true;
  }

  if (next.insideLink && tag === 'u') {
    // Word automatically wraps hyperlinks in <u>; keep link syntax clean unless explicit styling elsewhere
    next.underline = parent.underline;
  }

  return next;
}

function wrapWithWhitespaceHoist(text: string, prefix: string, suffix: string): string {
  if (!text) return '';
  if (!text.trim()) return text;
  const leading = /^\s+/.exec(text)?.[0] ?? '';
  const trailing = /\s+$/.exec(text)?.[0] ?? '';
  const core = text.slice(leading.length, text.length - trailing.length);
  if (!core) return text;
  return `${leading}${prefix}${core}${suffix}${trailing}`;
}

function escapeMarkdownLinkLabel(label: string): string {
  return label.replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

function normalizeInlineWhitespace(raw: string): string {
  // Collapse newlines and runs of spaces inside HTML inline text into single spaces
  return raw.replace(/\r?\n+/g, ' ').replace(/[ \t\u00A0]+/g, ' ');
}

function collectMarkerText(nodes: HtmlNode[]): string {
  for (const node of nodes) {
    if (node.type === 'marker') return node.text;
    if (node.type === 'element') {
      const nested = collectMarkerText(node.children);
      if (nested) return nested;
    }
  }
  return '';
}

function hasListMarkerElement(node: HtmlNode): boolean {
  if (node.type === 'marker') return true;
  if (node.type !== 'element') return false;
  return node.children.some(hasListMarkerElement);
}

function inferHeadingLevel(el: HtmlNode & { type: 'element' }): 1 | 2 | 3 | 4 | 5 | 6 | null {
  if (/^h[1-6]$/.test(el.tag)) {
    return Number.parseInt(el.tag.slice(1), 10) as 1 | 2 | 3 | 4 | 5 | 6;
  }
  const cls = (el.attrs.class || '').toLowerCase();
  if (/\bmsotitle\b/.test(cls)) return 1;
  if (/\bmsosubtitle\b/.test(cls)) return 2;
  const msoHeadingMatch = /\bmsoheading([1-6])\b/.exec(cls);
  if (msoHeadingMatch) {
    return Number.parseInt(msoHeadingMatch[1], 10) as 1 | 2 | 3 | 4 | 5 | 6;
  }
  const styles = parseInlineStyle(el.attrs.style);
  const outline = styles['mso-outline-level'];
  if (outline && /^[1-6]$/.test(outline.trim())) {
    return Number.parseInt(outline.trim(), 10) as 1 | 2 | 3 | 4 | 5 | 6;
  }
  const ariaLevel = el.attrs['aria-level'];
  if (el.attrs.role?.toLowerCase() === 'heading' && ariaLevel && /^[1-6]$/.test(ariaLevel)) {
    return Number.parseInt(ariaLevel, 10) as 1 | 2 | 3 | 4 | 5 | 6;
  }
  return null;
}

function parseMsoListMeta(
  el: HtmlNode & { type: 'element' },
  listStyles: Map<string, 'ordered' | 'unordered'>
): { listId: string; depth: number; ordered: boolean } | null {
  const styles = parseInlineStyle(el.attrs.style);
  const msoList = styles['mso-list'];
  const cls = (el.attrs.class || '').toLowerCase();
  const isListClass = /\bmsolistparagraph/.test(cls);

  if (!msoList && !isListClass) return null;
  if (msoList && /^ignore\b/i.test(msoList.trim())) return null;

  const listIdMatch = /\b(l\d+)\b/i.exec(msoList || '');
  const levelMatch = /\blevel(\d+)\b/i.exec(msoList || '');
  const listId = (listIdMatch?.[1] || 'l0').toLowerCase();
  const levelNum = levelMatch ? Number.parseInt(levelMatch[1], 10) : 1;
  const depth = Math.max(0, Math.min(6, levelNum - 1));

  // Determine ordered vs unordered using marker text first, then @list CSS
  const markerText = collectMarkerText(el.children);
  let ordered: boolean | undefined;

  if (markerText) {
    const cleanMarker = markerText.replace(/\u00A0/g, ' ').trim();
    if (/^(?:\d+|[a-z]+|[ivxlcdm]+)[.)]$/i.test(cleanMarker)) {
      ordered = true;
    } else if (/^[·•o▪◦–—\-*]+$/.test(cleanMarker) || cleanMarker.length === 1) {
      // Single non-alphanumeric symbol (like Wingdings bullet glyphs) -> unordered
      ordered = /^\d+$/.test(cleanMarker);
    }
  }

  if (ordered === undefined) {
    const styleType = listStyles.get(`${listId}:${levelNum}`);
    if (styleType) {
      ordered = styleType === 'ordered';
    }
  }

  if (ordered === undefined) {
    // Check leading explicit marker span if not inside comment
    ordered = /\bordered\b/i.test(cls);
  }

  return { listId, depth, ordered: Boolean(ordered) };
}

function isBlockElementTag(tag: string): boolean {
  return (
    /^h[1-6]$/.test(tag) ||
    tag === 'p' ||
    tag === 'div' ||
    tag === 'section' ||
    tag === 'article' ||
    tag === 'header' ||
    tag === 'footer' ||
    tag === 'main' ||
    tag === 'aside' ||
    tag === 'blockquote' ||
    tag === 'pre' ||
    tag === 'ul' ||
    tag === 'ol' ||
    tag === 'li' ||
    tag === 'table' ||
    tag === 'hr'
  );
}

function hasBlockDescendant(node: HtmlNode): boolean {
  if (node.type !== 'element') return false;
  for (const child of node.children) {
    if (child.type === 'element') {
      if (isBlockElementTag(child.tag) || hasBlockDescendant(child)) {
        return true;
      }
    }
  }
  return false;
}

export function convertClipboardHtmlToMarkdown(html: string): WordPasteConversionResult {
  const isWordHtml = isMicrosoftWordHtml(html);
  const stats: WordPasteConversionStats = {
    headings: 0,
    links: 0,
    listItems: 0,
    tables: 0,
  };

  if (!html || !html.trim()) {
    return {
      markdown: '',
      isWordHtml,
      usedHtmlConversion: false,
      stats,
    };
  }

  const listStyles = parseWordListStyles(html);
  const fragment = extractHtmlFragment(html);
  const ast = parseHtmlToAst(fragment);

  const renderInline = (
    nodes: HtmlNode[],
    fmt: InlineFormatting,
    opts: { escapePipes?: boolean; useHtmlBr?: boolean } = {}
  ): string => {
    const { escapePipes = false, useHtmlBr = false } = opts;
    let out = '';

    for (const node of nodes) {
      if (node.type === 'marker') {
        continue;
      }

      if (node.type === 'text') {
        let text = normalizeInlineWhitespace(node.text);
        if (!text) continue;

        if (escapePipes) {
          text = text.replace(/\|/g, '\\|');
        }

        if (fmt.code) {
          const cleanCode = text.replace(/`/g, "'");
          out += wrapWithWhitespaceHoist(cleanCode, '`', '`');
          continue;
        }

        let formatted = text;
        if (fmt.highlight) formatted = wrapWithWhitespaceHoist(formatted, '==', '==');
        if (fmt.strike) formatted = wrapWithWhitespaceHoist(formatted, '~~', '~~');
        if (fmt.underline) formatted = wrapWithWhitespaceHoist(formatted, '<u>', '</u>');
        if (fmt.italic && fmt.bold) {
          formatted = wrapWithWhitespaceHoist(formatted, '***', '***');
        } else if (fmt.bold) {
          formatted = wrapWithWhitespaceHoist(formatted, '**', '**');
        } else if (fmt.italic) {
          formatted = wrapWithWhitespaceHoist(formatted, '*', '*');
        }
        out += formatted;
        continue;
      }

      const tag = node.tag;

      if (tag === 'br') {
        out += useHtmlBr ? '<br>' : '  \n';
        continue;
      }

      if (tag === 'img') {
        continue;
      }

      // Safety guard: never concatenate nested block elements without paragraph/line separation
      if (isBlockElementTag(tag)) {
        const inner = renderInline(node.children, mergeInlineFormatting(node, fmt), opts);
        if (inner.trim()) {
          if (out && !out.endsWith('\n') && !out.endsWith('<br>')) {
            out += useHtmlBr ? '<br>' : '\n\n';
          }
          out += inner.trim();
          if (!useHtmlBr) {
            out += '\n\n';
          }
        }
        continue;
      }

      if (tag === 'a') {
        const rawHref = (node.attrs.href || '').trim();
        const safeHref = rawHref && isSafeBlogLinkUrl(rawHref) ? rawHref : '';
        const linkFmt: InlineFormatting = {
          ...mergeInlineFormatting(node, fmt),
          insideLink: Boolean(safeHref),
        };
        const rawInner = renderInline(node.children, linkFmt, opts);
        if (!rawInner.trim()) continue;

        if (safeHref) {
          stats.links++;
          const leading = /^\s+/.exec(rawInner)?.[0] ?? '';
          const trailing = /\s+$/.exec(rawInner)?.[0] ?? '';
          const core = rawInner.slice(leading.length, rawInner.length - trailing.length);
          const safeLabel = escapeMarkdownLinkLabel(core);
          out += `${leading}[${safeLabel}](${safeHref})${trailing}`;
        } else {
          out += rawInner;
        }
        continue;
      }

      if (tag === 'o:p') {
        const inner = renderInline(node.children, fmt, opts);
        if (inner.trim()) out += inner;
        continue;
      }

      const childFmt = mergeInlineFormatting(node, fmt);
      out += renderInline(node.children, childFmt, opts);
    }

    return out;
  };

  const renderInlineClean = (
    nodes: HtmlNode[],
    opts: { escapePipes?: boolean; useHtmlBr?: boolean } = {}
  ): string => {
    const raw = renderInline(nodes, DEFAULT_INLINE_FMT, opts);
    if (opts.useHtmlBr) {
      return raw
        .replace(/(?:<br>\s*)+$/i, '')
        .replace(/^(?:<br>\s*)+/i, '')
        .replace(/^ +/, '');
    }
    return raw
      // Double <br><br> inside a paragraph becomes a real paragraph separator
      .replace(/(?: {2}\n){2,}/g, '\n\n')
      // Preserve intentional single soft breaks (exactly 2 spaces before \n), drop stray single-space trailing noise
      .replace(/ {3,}\n/g, '  \n')
      .replace(/(?: {2}\n)+$/g, '')
      .replace(/^ +/, '');
  };

  const collectPlainText = (nodes: HtmlNode[]): string => {
    let out = '';
    for (const node of nodes) {
      if (node.type === 'text') out += node.text;
      else if (node.type === 'element') {
        if (node.tag === 'br') out += '\n';
        else out += collectPlainText(node.children);
      }
    }
    return out;
  };

  const renderListElement = (
    listNode: HtmlNode & { type: 'element' },
    depth: number
  ): string[] => {
    const isOrdered = listNode.tag === 'ol';
    const startAttr = Number.parseInt(listNode.attrs.start || '1', 10);
    let counter = Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1;
    const lines: string[] = [];

    for (const child of listNode.children) {
      if (child.type !== 'element' || child.tag !== 'li') {
        if (child.type === 'element' && (child.tag === 'ul' || child.tag === 'ol')) {
          lines.push(...renderListElement(child, depth + 1));
        }
        continue;
      }

      const inlineChildren: HtmlNode[] = [];
      const nestedLists: Array<HtmlNode & { type: 'element' }> = [];

      for (const liChild of child.children) {
        if (liChild.type === 'element' && (liChild.tag === 'ul' || liChild.tag === 'ol')) {
          nestedLists.push(liChild);
        } else if (liChild.type === 'element' && liChild.tag === 'p') {
          if (inlineChildren.length > 0) {
            inlineChildren.push({ type: 'element', tag: 'br', attrs: {}, children: [] });
          }
          inlineChildren.push(...liChild.children);
        } else {
          inlineChildren.push(liChild);
        }
      }

      const text = renderInlineClean(inlineChildren, { useHtmlBr: true }).trim();
      const indent = '  '.repeat(depth);
      const prefix = isOrdered ? `${counter}. ` : '- ';

      if (text) {
        stats.listItems++;
        lines.push(`${indent}${prefix}${text}`);
        if (isOrdered) counter++;
      }

      for (const nested of nestedLists) {
        lines.push(...renderListElement(nested, depth + 1));
      }
    }

    return lines;
  };

  const renderTableElement = (tableNode: HtmlNode & { type: 'element' }): string | null => {
    const trNodes: Array<HtmlNode & { type: 'element' }> = [];

    const collectRows = (nodes: HtmlNode[]) => {
      for (const n of nodes) {
        if (n.type !== 'element') continue;
        if (n.tag === 'tr') {
          trNodes.push(n);
        } else if (n.tag === 'thead' || n.tag === 'tbody' || n.tag === 'tfoot') {
          collectRows(n.children);
        }
      }
    };
    collectRows(tableNode.children);

    const parsedRows: Array<{ cells: string[]; hasHeaderTag: boolean }> = [];
    for (const tr of trNodes) {
      const cells: string[] = [];
      let hasHeaderTag = false;
      for (const cell of tr.children) {
        if (cell.type !== 'element' || (cell.tag !== 'td' && cell.tag !== 'th')) continue;
        if (cell.tag === 'th') hasHeaderTag = true;

        // Collect cell content cleanly across paragraphs
        const cellParts: string[] = [];
        let inlineBuf: HtmlNode[] = [];
        const flushInline = () => {
          if (inlineBuf.length > 0) {
            const rendered = renderInlineClean(inlineBuf, {
              escapePipes: true,
              useHtmlBr: true,
            }).trim();
            if (rendered) cellParts.push(rendered);
            inlineBuf = [];
          }
        };
        for (const cNode of cell.children) {
          if (cNode.type === 'element' && (cNode.tag === 'p' || cNode.tag === 'div')) {
            flushInline();
            const pText = renderInlineClean(cNode.children, {
              escapePipes: true,
              useHtmlBr: true,
            }).trim();
            if (pText) cellParts.push(pText);
          } else {
            inlineBuf.push(cNode);
          }
        }
        flushInline();

        const cellText = cellParts.join('<br>').replace(/\n+/g, '<br>').trim();
        cells.push(cellText);
      }
      if (cells.length > 0 && cells.some((c) => c.length > 0)) {
        parsedRows.push({ cells, hasHeaderTag });
      }
    }

    if (parsedRows.length === 0) return null;

    const maxCols = Math.max(...parsedRows.map((r) => r.cells.length));
    // Single-cell layout wrapper box: unwrap cleanly into blocks instead of a 1x1 table
    if (maxCols === 1 && parsedRows.length === 1 && !parsedRows[0].hasHeaderTag) {
      const innerBlocks: string[] = [];
      for (const tr of trNodes) {
        for (const cell of tr.children) {
          if (cell.type === 'element' && (cell.tag === 'td' || cell.tag === 'th')) {
            innerBlocks.push(...convertBlockSequence(cell.children));
          }
        }
      }
      return innerBlocks.join('\n\n') || null;
    }

    const normalizedRows = parsedRows.map((row) => {
      const padded = [...row.cells];
      while (padded.length < maxCols) padded.push('');
      return padded;
    });

    const headerRow = normalizedRows[0];
    const separatorRow = new Array(maxCols).fill('---');
    const bodyRows = normalizedRows.slice(1);

    stats.tables++;
    const lines = [
      `| ${headerRow.join(' | ')} |`,
      `| ${separatorRow.join(' | ')} |`,
      ...bodyRows.map((r) => `| ${r.join(' | ')} |`),
    ];
    return lines.join('\n');
  };

  const convertBlockSequence = (nodes: HtmlNode[]): string[] => {
    const blocks: string[] = [];
    let i = 0;

    const isInlineRunNode = (candidate: HtmlNode): boolean =>
      candidate.type === 'text' ||
      (candidate.type === 'element' &&
        !isBlockElementTag(candidate.tag) &&
        !hasBlockDescendant(candidate));

    while (i < nodes.length) {
      const node = nodes[i];

      if (node.type === 'marker') {
        i++;
        continue;
      }

      if (node.type === 'text') {
        // Collect run of pure inline nodes between block elements
        const inlineRun: HtmlNode[] = [];
        while (i < nodes.length && isInlineRunNode(nodes[i])) {
          inlineRun.push(nodes[i]);
          i++;
        }
        const text = renderInlineClean(inlineRun).trim();
        if (text) blocks.push(text);
        continue;
      }

      const tag = node.tag;

      if (!isBlockElementTag(tag)) {
        // If an inline wrapper tag (e.g. <b>, <span>, <font>) contains nested block elements (<p>, <div>, <h2>, <ul>),
        // preserve its block structure instead of merging paragraphs together.
        if (hasBlockDescendant(node)) {
          blocks.push(...convertBlockSequence(node.children));
          i++;
          continue;
        }

        const inlineRun: HtmlNode[] = [];
        while (i < nodes.length && isInlineRunNode(nodes[i])) {
          inlineRun.push(nodes[i]);
          i++;
        }
        const text = renderInlineClean(inlineRun).trim();
        if (text) blocks.push(text);
        continue;
      }

      if (tag === 'hr') {
        blocks.push('---');
        i++;
        continue;
      }

      if (tag === 'pre') {
        const codeText = collectPlainText(node.children).replace(/^\n+|\n+$/g, '');
        if (codeText.trim()) {
          blocks.push(`\`\`\`\n${codeText}\n\`\`\``);
        }
        i++;
        continue;
      }

      if (tag === 'blockquote') {
        const innerBlocks = convertBlockSequence(node.children);
        const quoteLines = innerBlocks
          .join('\n\n')
          .split('\n')
          .map((line) => (line.trim() ? `> ${line}` : '>'));
        if (quoteLines.length > 0) {
          blocks.push(quoteLines.join('\n'));
        }
        i++;
        continue;
      }

      if (tag === 'ul' || tag === 'ol') {
        const listLines = renderListElement(node, 0);
        if (listLines.length > 0) {
          blocks.push(listLines.join('\n'));
        }
        i++;
        continue;
      }

      if (tag === 'table') {
        const tableMd = renderTableElement(node);
        if (tableMd) blocks.push(tableMd);
        i++;
        continue;
      }

      // Check Word MsoListParagraph sequences
      const listMeta = parseMsoListMeta(node, listStyles);
      if (listMeta) {
        const listLines: string[] = [];
        const counters = new Map<string, number>();

        while (i < nodes.length) {
          const cur = nodes[i];
          if (cur.type === 'marker' || (cur.type === 'text' && !cur.text.trim())) {
            i++;
            continue;
          }
          if (cur.type !== 'element') break;
          const curMeta = parseMsoListMeta(cur, listStyles);
          if (!curMeta) break;

          const itemText = renderInlineClean(cur.children).trim();
          if (itemText) {
            stats.listItems++;
            const indent = '  '.repeat(curMeta.depth);
            if (curMeta.ordered) {
              for (const key of Array.from(counters.keys())) {
                const [, dStr] = key.split(':');
                if (Number(dStr) > curMeta.depth && key.startsWith(`${curMeta.listId}:`)) {
                  counters.delete(key);
                }
              }
              const counterKey = `${curMeta.listId}:${curMeta.depth}`;
              const nextNum = (counters.get(counterKey) ?? 0) + 1;
              counters.set(counterKey, nextNum);
              listLines.push(`${indent}${nextNum}. ${itemText}`);
            } else {
              listLines.push(`${indent}- ${itemText}`);
            }
          }
          i++;
        }

        if (listLines.length > 0) {
          blocks.push(listLines.join('\n'));
        }
        continue;
      }

      // Check heading tags & Word heading classes (MsoTitle, MsoSubtitle, MsoHeading1..6)
      const headingLevel = inferHeadingLevel(node);
      if (headingLevel) {
        const headingText = renderInlineClean(node.children).replace(/\s*\n+\s*/g, ' ').trim();
        if (headingText) {
          stats.headings++;
          blocks.push(`${'#'.repeat(headingLevel)} ${headingText}`);
        }
        i++;
        continue;
      }

      // Check Word quote classes
      const cls = (node.attrs.class || '').toLowerCase();
      if (/\bmso(?:intense)?quote\b/.test(cls)) {
        const quoteText = renderInlineClean(node.children).trim();
        if (quoteText) {
          blocks.push(
            quoteText
              .split('\n')
              .map((l) => `> ${l.trim()}`)
              .join('\n')
          );
        }
        i++;
        continue;
      }

      // Any block container (<div>, <section>, <p>, etc.) with child block elements: recurse to preserve each inner paragraph/heading!
      if (
        tag === 'div' ||
        tag === 'section' ||
        tag === 'article' ||
        tag === 'header' ||
        tag === 'footer' ||
        tag === 'main' ||
        tag === 'aside' ||
        tag === 'p'
      ) {
        if (hasBlockDescendant(node)) {
          blocks.push(...convertBlockSequence(node.children));
          i++;
          continue;
        }
      }

      // Leaf paragraph (<p> or <div>)
      const paraText = renderInlineClean(node.children).trim();
      if (paraText) {
        blocks.push(paraText);
      }
      i++;
    }

    return blocks;
  };

  const blocks = convertBlockSequence(ast);
  const markdown = blocks
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    markdown,
    isWordHtml,
    usedHtmlConversion: Boolean(markdown),
    stats,
  };
}

export interface PasteInsertionInput {
  currentValue: string;
  selectionStart: number;
  selectionEnd: number;
  htmlClipboard: string;
  plainClipboard: string;
  preserveWordFormatting: boolean;
}

export interface PasteInsertionResult {
  intercepted: boolean;
  insertedText: string;
  nextValue: string;
  nextCaretPos: number;
  isWordHtml: boolean;
  stats: WordPasteConversionStats;
}

function isBlockMarkdownSnippet(md: string): boolean {
  const trimmed = md.trim();
  if (!trimmed) return false;
  if (trimmed.includes('\n')) return true;
  return /^(?:#{1,6}\s+|[-*]\s+|\d+\.\s+|>\s?|---\s*$|```|\|.*\|)/.test(trimmed);
}

export function insertConvertedPasteAtSelection(
  input: PasteInsertionInput
): PasteInsertionResult {
  const {
    currentValue,
    selectionStart,
    selectionEnd,
    htmlClipboard,
    plainClipboard,
    preserveWordFormatting,
  } = input;

  const safeStart = Math.max(0, Math.min(selectionStart, currentValue.length));
  const safeEnd = Math.max(safeStart, Math.min(selectionEnd, currentValue.length));
  const before = currentValue.slice(0, safeStart);
  const after = currentValue.slice(safeEnd);

  const emptyStats: WordPasteConversionStats = {
    headings: 0,
    links: 0,
    listItems: 0,
    tables: 0,
  };

  if (!preserveWordFormatting) {
    const nextValue = `${before}${plainClipboard}${after}`;
    return {
      intercepted: false,
      insertedText: plainClipboard,
      nextValue,
      nextCaretPos: before.length + plainClipboard.length,
      isWordHtml: isMicrosoftWordHtml(htmlClipboard),
      stats: emptyStats,
    };
  }

  const shouldConvertHtml =
    Boolean(htmlClipboard.trim()) &&
    (isMicrosoftWordHtml(htmlClipboard) || hasStructuredRichHtml(htmlClipboard));

  if (!shouldConvertHtml) {
    const nextValue = `${before}${plainClipboard}${after}`;
    return {
      intercepted: false,
      insertedText: plainClipboard,
      nextValue,
      nextCaretPos: before.length + plainClipboard.length,
      isWordHtml: false,
      stats: emptyStats,
    };
  }

  const converted = convertClipboardHtmlToMarkdown(htmlClipboard);
  if (!converted.usedHtmlConversion || !converted.markdown) {
    const nextValue = `${before}${plainClipboard}${after}`;
    return {
      intercepted: false,
      insertedText: plainClipboard,
      nextValue,
      nextCaretPos: before.length + plainClipboard.length,
      isWordHtml: converted.isWordHtml,
      stats: emptyStats,
    };
  }

  let insertedText = converted.markdown;
  if (isBlockMarkdownSnippet(insertedText)) {
    if (before.length > 0 && !before.endsWith('\n\n')) {
      insertedText = (before.endsWith('\n') ? '\n' : '\n\n') + insertedText;
    }
    if (after.length > 0 && !after.startsWith('\n\n')) {
      insertedText = insertedText + (after.startsWith('\n') ? '\n' : '\n\n');
    }
  }

  const nextValue = `${before}${insertedText}${after}`;
  return {
    intercepted: true,
    insertedText,
    nextValue,
    nextCaretPos: before.length + insertedText.length,
    isWordHtml: converted.isWordHtml,
    stats: converted.stats,
  };
}

function escapeHtmlAttrAndText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const HAS_NESTED_FORMAT_RE = /(\*\*|\*|~~|==|`|<br\s*\/?>|<u>|\[[^\]]+\]\([^)]+\))/i;

function renderNestedInlineHtml(
  text: string,
  depth: number,
  allowLinks: boolean
): string {
  if (depth >= 3 || !HAS_NESTED_FORMAT_RE.test(text)) {
    return escapeHtmlAttrAndText(text);
  }
  const innerTokens = parseInlineMarkdown(text, { allowLinks });
  if (innerTokens.length === 1 && innerTokens[0].type === 'text') {
    return escapeHtmlAttrAndText(innerTokens[0].text);
  }
  return renderInlineTokensToSafeHtml(innerTokens, depth + 1, allowLinks);
}

function renderInlineTokensToSafeHtml(
  tokens: InlineMarkdownToken[],
  depth = 0,
  allowLinks = true
): string {
  return tokens
    .map((token) => {
      switch (token.type) {
        case 'bold_italic':
          return `<strong><em>${renderNestedInlineHtml(token.text, depth, allowLinks)}</em></strong>`;
        case 'bold':
          return `<strong>${renderNestedInlineHtml(token.text, depth, allowLinks)}</strong>`;
        case 'italic':
          return `<em>${renderNestedInlineHtml(token.text, depth, allowLinks)}</em>`;
        case 'underline':
          return `<u>${renderNestedInlineHtml(token.text, depth, allowLinks)}</u>`;
        case 'strikethrough':
          return `<s>${renderNestedInlineHtml(token.text, depth, allowLinks)}</s>`;
        case 'highlight':
          return `<mark>${renderNestedInlineHtml(token.text, depth, allowLinks)}</mark>`;
        case 'code':
          return `<code>${escapeHtmlAttrAndText(token.text)}</code>`;
        case 'link': {
          if (!isSafeBlogLinkUrl(token.url)) {
            return renderNestedInlineHtml(token.label, depth, false);
          }
          const safeHref = escapeHtmlAttrAndText(token.url);
          const isExternal = /^https?:\/\//i.test(token.url);
          const targetAttrs = isExternal
            ? ' target="_blank" rel="noopener noreferrer nofollow"'
            : '';
          return `<a href="${safeHref}"${targetAttrs}>${renderNestedInlineHtml(token.label, depth, false)}</a>`;
        }
        case 'br':
          return '<br>';
        default:
          return escapeHtmlAttrAndText(token.text);
      }
    })
    .join('');
}

function renderListItemsToSafeHtml(
  type: 'unordered_list' | 'ordered_list',
  items: MarkdownListItem[]
): string {
  const tag = type === 'unordered_list' ? 'ul' : 'ol';
  const inner = items
    .map((item) => {
      const textHtml = renderInlineTokensToSafeHtml(item.tokens);
      const childrenHtml = item.children
        .map((child) => renderListItemsToSafeHtml(child.type, child.items))
        .join('');
      return `<li>${textHtml}${childrenHtml}</li>`;
    })
    .join('');
  return `<${tag}>${inner}</${tag}>`;
}

export function markdownToSafeEditorHtml(markdown: string): string {
  const blocks = parseSafeMarkdownBlocks(markdown);
  if (blocks.length === 0) return '';

  return blocks
    .map((block) => {
      switch (block.type) {
        case 'heading': {
          const tag = `h${block.level}`;
          return `<${tag}>${renderInlineTokensToSafeHtml(block.tokens)}</${tag}>`;
        }
        case 'paragraph':
          return `<p>${renderInlineTokensToSafeHtml(block.tokens)}</p>`;
        case 'unordered_list':
        case 'ordered_list':
          return renderListItemsToSafeHtml(block.type, block.items);
        case 'table': {
          const thead = `<thead><tr>${block.headers
            .map((cell) => `<th>${renderInlineTokensToSafeHtml(cell)}</th>`)
            .join('')}</tr></thead>`;
          const tbody = `<tbody>${block.rows
            .map(
              (row) =>
                `<tr>${row
                  .map((cell) => `<td>${renderInlineTokensToSafeHtml(cell)}</td>`)
                  .join('')}</tr>`
            )
            .join('')}</tbody>`;
          return `<table>${thead}${tbody}</table>`;
        }
        case 'blockquote':
          return `<blockquote>${block.lines
            .map((lineTokens) => `<p>${renderInlineTokensToSafeHtml(lineTokens)}</p>`)
            .join('')}</blockquote>`;
        case 'code_block':
          return `<pre><code>${escapeHtmlAttrAndText(block.code)}</code></pre>`;
        case 'hr':
          return '<hr>';
        default:
          return '';
      }
    })
    .filter(Boolean)
    .join('');
}

export function plainTextToSafeEditorHtml(plainText: string): string {
  const normalized = (plainText || '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';
  const paragraphs = normalized.split(/\n{2,}/);
  return paragraphs
    .map((para) => {
      const lines = para.split('\n').map((l) => escapeHtmlAttrAndText(l));
      return `<p>${lines.join('<br>')}</p>`;
    })
    .join('');
}

export function serializeEditorHtmlToMarkdown(html: string): string {
  if (!html || !html.trim()) return '';
  return convertClipboardHtmlToMarkdown(html).markdown;
}

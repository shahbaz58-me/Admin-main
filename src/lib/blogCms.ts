import type { Tables } from './supabase.types';

export type BlogPost = Tables<'blog_posts'>;
export type BlogStatusFilter = 'all' | 'published' | 'draft' | 'featured';

export const BLOG_MEDIA_BUCKET = 'blog-media';
export const BLOG_MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const BLOG_ALLOWED_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
] as const;

export const BLOG_CATEGORIES = [
  'Prepress',
  'Packaging',
  'Vector Art',
  'Color Separation',
  'Screen Printing',
  'DTF Printing',
  'Print Production',
] as const;

export const BLOG_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const PUBLIC_BLOG_BASE_URL = 'https://pressreadyart.com/blog';

export interface BlogPostFormInput {
  title: string;
  slug: string;
  excerpt: string;
  content_markdown: string;
  category: string;
  tags: string;
  featured_image_url: string;
  seo_title: string;
  seo_description: string;
}

export function slugifyBlogTitle(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 180);
}

export function isValidBlogSlug(slug: string): boolean {
  const clean = slug.trim();
  return clean.length >= 1 && clean.length <= 180 && BLOG_SLUG_REGEX.test(clean);
}

export function parseBlogTags(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(',')) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(clean);
    if (tags.length >= 12) break;
  }
  return tags;
}

export function computeCanonicalBlogUrl(slug: string): string {
  const clean = slug.trim().replace(/^\/+/, '');
  return clean ? `${PUBLIC_BLOG_BASE_URL}/${clean}` : `${PUBLIC_BLOG_BASE_URL}/your-article-slug`;
}

export function estimateReadingTimeMinutes(markdown: string): number {
  const words = markdown.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 200));
}

export function isSafeBlogLinkUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return false;

  if (trimmed.startsWith('/')) {
    // Backslashes are treated as path separators by URL parsers in some browsers.
    // Reject literal and percent-encoded backslashes to prevent a root-relative
    // link from being interpreted as a protocol-relative external URL.
    if (trimmed.startsWith('//') || trimmed.includes('\\') || /%5c/i.test(trimmed)) {
      return false;
    }

    try {
      const siteOrigin = new URL(PUBLIC_BLOG_BASE_URL).origin;
      return new URL(trimmed, siteOrigin).origin === siteOrigin;
    } catch {
      return false;
    }
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('mailto:')) {
    const recipient = trimmed.slice('mailto:'.length).trim();
    return recipient.length > 0 && !/\s/.test(recipient.split('?')[0] || '');
  }

  if (lower.startsWith('tel:')) {
    const phone = trimmed.slice('tel:'.length).trim();
    return /^[+0-9().\-\s]{3,}$/.test(phone);
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function validateBlogImageFile(file: {
  type: string;
  size: number;
  name: string;
}): { valid: true } | { valid: false; error: string } {
  const normalizedType = (file.type || '').toLowerCase();
  const allowedSet: ReadonlySet<string> = new Set(BLOG_ALLOWED_IMAGE_TYPES);

  if (!allowedSet.has(normalizedType)) {
    return {
      valid: false,
      error: 'Unsupported image format. Upload a JPG, PNG, WebP, or AVIF file.',
    };
  }

  if (file.size <= 0) {
    return {
      valid: false,
      error: 'The selected image file is empty.',
    };
  }

  if (file.size > BLOG_MAX_IMAGE_BYTES) {
    return {
      valid: false,
      error: 'Image exceeds the 10 MB upload limit. Choose a smaller image.',
    };
  }

  return { valid: true };
}

export function validateBlogPostForm(
  input: BlogPostFormInput,
  options: {
    publish: boolean;
    existingPosts: Array<{ id: string; slug: string }>;
    editingId?: string | null;
  }
): { valid: true } | { valid: false; error: string } {
  const title = input.title.trim();
  const slug = input.slug.trim();
  const excerpt = input.excerpt.trim();
  const content = input.content_markdown.trim();
  const category = input.category.trim();
  const seoTitle = input.seo_title.trim();
  const seoDescription = input.seo_description.trim();
  const featuredUrl = input.featured_image_url.trim();

  if (title.length < 3 || title.length > 180) {
    return {
      valid: false,
      error: 'Article title must be between 3 and 180 characters.',
    };
  }

  if (!isValidBlogSlug(slug)) {
    return {
      valid: false,
      error: 'URL slug must contain lowercase letters, numbers, and hyphens only (e.g. prepress-checklist).',
    };
  }

  const duplicate = options.existingPosts.find(
    (item) => item.slug.toLowerCase() === slug.toLowerCase() && item.id !== options.editingId
  );
  if (duplicate) {
    return {
      valid: false,
      error: `URL slug "/blog/${slug}" is already used by another article. Choose a unique slug.`,
    };
  }

  if (excerpt.length > 320) {
    return {
      valid: false,
      error: 'Short excerpt must be 320 characters or fewer.',
    };
  }

  if (seoTitle.length > 70) {
    return {
      valid: false,
      error: 'SEO title must be 70 characters or fewer.',
    };
  }

  if (seoDescription.length > 170) {
    return {
      valid: false,
      error: 'Meta description must be 170 characters or fewer.',
    };
  }

  if (featuredUrl && !isSafeBlogLinkUrl(featuredUrl)) {
    return {
      valid: false,
      error: 'Featured image URL must be a valid HTTP/HTTPS URL.',
    };
  }

  if (options.publish) {
    if (!category) {
      return {
        valid: false,
        error: 'Select a category before publishing.',
      };
    }
    if (excerpt.length < 10) {
      return {
        valid: false,
        error: 'Add a short excerpt (at least 10 characters) before publishing.',
      };
    }
    if (content.length < 50) {
      return {
        valid: false,
        error: 'Add complete article content (at least 50 characters) before publishing.',
      };
    }
  }

  return { valid: true };
}

export function canPublishExistingPost(
  post: BlogPost,
  existingPosts: BlogPost[]
): { valid: true } | { valid: false; error: string } {
  return validateBlogPostForm(
    {
      title: post.title,
      slug: post.slug,
      excerpt: post.excerpt,
      content_markdown: post.content_markdown,
      category: post.category,
      tags: post.tags.join(', '),
      featured_image_url: post.featured_image_url ?? '',
      seo_title: post.seo_title,
      seo_description: post.seo_description,
    },
    {
      publish: true,
      existingPosts,
      editingId: post.id,
    }
  );
}

export function hasBlogDraftContent(input: BlogPostFormInput): boolean {
  return Boolean(
    input.title.trim() ||
      input.slug.trim() ||
      input.excerpt.trim() ||
      input.content_markdown.trim() ||
      input.tags.trim() ||
      input.featured_image_url.trim() ||
      input.seo_title.trim() ||
      input.seo_description.trim()
  );
}

export function hasUnsavedBlogFormChanges(
  current: BlogPostFormInput,
  initial: BlogPostFormInput
): boolean {
  return (
    current.title !== initial.title ||
    current.slug !== initial.slug ||
    current.excerpt !== initial.excerpt ||
    current.content_markdown !== initial.content_markdown ||
    current.category !== initial.category ||
    current.tags !== initial.tags ||
    current.featured_image_url !== initial.featured_image_url ||
    current.seo_title !== initial.seo_title ||
    current.seo_description !== initial.seo_description
  );
}

function stripMarkdownForDraftTitle(line: string): string {
  return line
    .replace(/^\s*(?:#{1,6}|>|\d+\.|[-*])\s+/, '')
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1')
    .replace(/<\/?u>/gi, '')
    .replace(/[*~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function prepareAutoDraftFormInput(
  input: BlogPostFormInput,
  existingPosts: Array<{ id: string; slug: string }>,
  editingId?: string | null
): BlogPostFormInput {
  let title = input.title.trim().slice(0, 180);

  if (title.length < 3) {
    const firstNonEmptyLine = input.content_markdown
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => stripMarkdownForDraftTitle(line))
      .find((clean) => clean.length >= 3);

    if (firstNonEmptyLine) {
      title = firstNonEmptyLine.slice(0, 120);
    } else if (input.excerpt.trim().length >= 3) {
      title = input.excerpt.trim().slice(0, 120);
    } else if (title.length > 0) {
      title = `${title} (Draft)`.slice(0, 180);
    } else {
      title = 'Untitled Draft';
    }
  }

  const rawSlug = input.slug.trim();
  const baseSlug =
    (isValidBlogSlug(rawSlug) ? rawSlug : slugifyBlogTitle(rawSlug || title)) || 'untitled-draft';

  const usedSlugs = new Set(
    existingPosts
      .filter((item) => item.id !== editingId)
      .map((item) => item.slug.trim().toLowerCase())
  );

  let slug = baseSlug.slice(0, 180);
  if (usedSlugs.has(slug.toLowerCase())) {
    let suffix = 2;
    while (suffix < 1000) {
      const tag = `-${suffix}`;
      const candidate = `${baseSlug.slice(0, 180 - tag.length)}${tag}`;
      if (!usedSlugs.has(candidate.toLowerCase())) {
        slug = candidate;
        break;
      }
      suffix++;
    }
  }

  const featuredUrl = input.featured_image_url.trim();
  const safeFeaturedUrl = featuredUrl && isSafeBlogLinkUrl(featuredUrl) ? featuredUrl : '';
  const seoTitle = (input.seo_title.trim() || title).slice(0, 70);

  return {
    title,
    slug,
    excerpt: input.excerpt.trim().slice(0, 320),
    content_markdown: input.content_markdown,
    category: input.category.trim() || 'Prepress',
    tags: input.tags,
    featured_image_url: safeFeaturedUrl,
    seo_title: seoTitle,
    seo_description: input.seo_description.trim().slice(0, 170),
  };
}

export function mapBlogSaveError(error: unknown): string {
  if (!error || typeof error !== 'object') {
    return 'Unable to complete the blog operation. Please try again.';
  }
  const err = error as { code?: string; message?: string };
  const code = (err.code || '').trim();
  const message = (err.message || '').trim();

  if (code === '23505' || /duplicate key|unique constraint/i.test(message)) {
    return 'An article with this URL slug already exists. Choose a unique slug.';
  }
  if (
    code === '42501' ||
    /permission denied|row-level security|not authorized|unauthorized/i.test(message)
  ) {
    return 'Permission denied. Only verified administrators can create, edit, or publish blog articles.';
  }
  return message || 'Unable to save blog changes right now.';
}

// ============================================================================
// Safe Markdown Parser (Zero raw HTML / Zero XSS execution)
// ============================================================================

export type InlineMarkdownToken =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'bold_italic'; text: string }
  | { type: 'underline'; text: string }
  | { type: 'strikethrough'; text: string }
  | { type: 'highlight'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; label: string; url: string }
  | { type: 'br' };

export interface MarkdownListItem {
  tokens: InlineMarkdownToken[];
  children: Array<{ type: 'unordered_list' | 'ordered_list'; items: MarkdownListItem[] }>;
}

export type MarkdownTableAlignment = 'left' | 'center' | 'right' | null;

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; tokens: InlineMarkdownToken[] }
  | { type: 'paragraph'; tokens: InlineMarkdownToken[] }
  | { type: 'unordered_list'; items: MarkdownListItem[] }
  | { type: 'ordered_list'; items: MarkdownListItem[] }
  | {
      type: 'table';
      headers: InlineMarkdownToken[][];
      alignments: MarkdownTableAlignment[];
      rows: InlineMarkdownToken[][][];
    }
  | { type: 'blockquote'; lines: InlineMarkdownToken[][] }
  | { type: 'code_block'; language: string; code: string }
  | { type: 'hr' };

function tryScanMarkdownLink(
  input: string,
  startIdx: number
): { label: string; url: string; endIdx: number } | null {
  if (input[startIdx] !== '[') return null;

  // Scan label supporting \[ and \] escapes, stopping at unescaped ] or newline
  let i = startIdx + 1;
  let label = '';
  while (i < input.length) {
    const ch = input[i];
    if (ch === '\n') return null;
    if (ch === '\\' && i + 1 < input.length && (input[i + 1] === ']' || input[i + 1] === '[')) {
      label += input[i + 1];
      i += 2;
      continue;
    }
    if (ch === ']') break;
    label += ch;
    i++;
  }

  if (i >= input.length || input[i] !== ']' || !label) return null;
  if (i + 1 >= input.length || input[i + 1] !== '(') return null;

  // Scan URL supporting balanced parentheses without whitespace/newlines
  let u = i + 2;
  let depth = 1;
  while (u < input.length && depth > 0) {
    const ch = input[u];
    if (ch === '\n' || /\s/.test(ch)) return null;
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) break;
    }
    u++;
  }

  if (depth !== 0 || u >= input.length || input[u] !== ')') return null;
  const rawUrl = input.slice(i + 2, u);
  if (!rawUrl) return null;

  return { label, url: rawUrl, endIdx: u + 1 };
}

function unescapeText(text: string): string {
  return text.replace(/\\\|/g, '|');
}

export function parseInlineMarkdown(
  input: string,
  options: { allowLinks?: boolean } = {}
): InlineMarkdownToken[] {
  const allowLinks = options.allowLinks ?? true;
  const tokens: InlineMarkdownToken[] = [];
  let textBuf = '';
  let i = 0;

  const flushText = () => {
    if (textBuf) {
      tokens.push({ type: 'text', text: unescapeText(textBuf) });
      textBuf = '';
    }
  };

  while (i < input.length) {
    const rest = input.slice(i);

    // Inline code (`...`)
    if (input[i] === '`') {
      const closeIdx = input.indexOf('`', i + 1);
      const newlineIdx = input.indexOf('\n', i + 1);
      if (closeIdx !== -1 && (newlineIdx === -1 || closeIdx < newlineIdx) && closeIdx > i + 1) {
        flushText();
        tokens.push({ type: 'code', text: input.slice(i + 1, closeIdx) });
        i = closeIdx + 1;
        continue;
      }
    }

    // Markdown link [label](url)
    if (allowLinks && input[i] === '[') {
      const link = tryScanMarkdownLink(input, i);
      if (link) {
        flushText();
        if (isSafeBlogLinkUrl(link.url)) {
          tokens.push({ type: 'link', label: link.label, url: link.url.trim() });
        } else {
          tokens.push({ type: 'text', text: link.label });
        }
        i = link.endIdx;
        continue;
      }
    }

    // Safe <br> soft break token
    const brMatch = /^<br\s*\/?>/i.exec(rest);
    if (brMatch) {
      flushText();
      tokens.push({ type: 'br' });
      i += brMatch[0].length;
      continue;
    }

    // Strict <u>...</u> underline token (zero attributes, zero nested HTML tags)
    const uMatch = /^<u>([^<\n]+)<\/u>/.exec(rest);
    if (uMatch) {
      flushText();
      tokens.push({ type: 'underline', text: unescapeText(uMatch[1]) });
      i += uMatch[0].length;
      continue;
    }

    // Highlight ==...==
    if (input.startsWith('==', i)) {
      const closeIdx = input.indexOf('==', i + 2);
      const newlineIdx = input.indexOf('\n', i + 2);
      if (closeIdx !== -1 && (newlineIdx === -1 || closeIdx < newlineIdx) && closeIdx > i + 2) {
        flushText();
        tokens.push({
          type: 'highlight',
          text: unescapeText(input.slice(i + 2, closeIdx)),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (input.startsWith('~~', i)) {
      const closeIdx = input.indexOf('~~', i + 2);
      const newlineIdx = input.indexOf('\n', i + 2);
      if (closeIdx !== -1 && (newlineIdx === -1 || closeIdx < newlineIdx) && closeIdx > i + 2) {
        flushText();
        tokens.push({
          type: 'strikethrough',
          text: unescapeText(input.slice(i + 2, closeIdx)),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // Bold + Italic ***...***
    if (input.startsWith('***', i)) {
      const closeIdx = input.indexOf('***', i + 3);
      const newlineIdx = input.indexOf('\n', i + 3);
      if (closeIdx !== -1 && (newlineIdx === -1 || closeIdx < newlineIdx) && closeIdx > i + 3) {
        flushText();
        tokens.push({
          type: 'bold_italic',
          text: unescapeText(input.slice(i + 3, closeIdx)),
        });
        i = closeIdx + 3;
        continue;
      }
    }

    // Bold **...**
    if (input.startsWith('**', i)) {
      const closeIdx = input.indexOf('**', i + 2);
      const newlineIdx = input.indexOf('\n', i + 2);
      if (closeIdx !== -1 && (newlineIdx === -1 || closeIdx < newlineIdx) && closeIdx > i + 2) {
        flushText();
        tokens.push({
          type: 'bold',
          text: unescapeText(input.slice(i + 2, closeIdx)),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // Italic *...*
    if (input[i] === '*' && input[i + 1] !== '*') {
      const closeIdx = input.indexOf('*', i + 1);
      const newlineIdx = input.indexOf('\n', i + 1);
      if (closeIdx !== -1 && (newlineIdx === -1 || closeIdx < newlineIdx) && closeIdx > i + 1) {
        flushText();
        tokens.push({
          type: 'italic',
          text: unescapeText(input.slice(i + 1, closeIdx)),
        });
        i = closeIdx + 1;
        continue;
      }
    }

    textBuf += input[i];
    i++;
  }

  flushText();
  return tokens.length > 0 ? tokens : [{ type: 'text', text: unescapeText(input) }];
}

function getListLineMatch(
  line: string
): { indent: number; type: 'unordered_list' | 'ordered_list'; content: string } | null {
  const match = /^([ \t]*)([-*]|\d+\.)\s+(.+)$/.exec(line);
  if (!match) return null;
  const rawIndent = match[1].replace(/\t/g, '  ');
  const marker = match[2];
  return {
    indent: rawIndent.length,
    type: marker === '-' || marker === '*' ? 'unordered_list' : 'ordered_list',
    content: match[3].trim(),
  };
}

function parseListBlock(
  lines: string[],
  startIdx: number,
  baseIndent: number,
  listType: 'unordered_list' | 'ordered_list'
): { items: MarkdownListItem[]; nextIdx: number } {
  const items: MarkdownListItem[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const match = getListLineMatch(lines[i]);
    if (!match) break;
    if (match.indent < baseIndent) break;

    if (match.indent === baseIndent) {
      if (match.type !== listType) break;
      const item: MarkdownListItem = {
        tokens: parseInlineMarkdown(match.content),
        children: [],
      };
      items.push(item);
      i++;

      // Collect any indented child lists belonging to this list item
      while (i < lines.length) {
        const nextMatch = getListLineMatch(lines[i]);
        if (!nextMatch || nextMatch.indent <= baseIndent) break;
        const child = parseListBlock(lines, i, nextMatch.indent, nextMatch.type);
        item.children.push({ type: nextMatch.type, items: child.items });
        i = child.nextIdx;
      }
      continue;
    }

    // More indented line without a prior item at baseIndent: attach to last item or promote
    const child = parseListBlock(lines, i, match.indent, match.type);
    if (items.length > 0) {
      items[items.length - 1].children.push({ type: match.type, items: child.items });
    } else {
      items.push(...child.items);
    }
    i = child.nextIdx;
  }

  return { items, nextIdx: i };
}

function splitMarkdownTableRow(line: string): string[] {
  let clean = line.trim();
  if (clean.startsWith('|')) clean = clean.slice(1);
  if (clean.endsWith('|') && !clean.endsWith('\\|')) clean = clean.slice(0, -1);

  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < clean.length; i++) {
    if (clean[i] === '\\' && clean[i + 1] === '|') {
      cur += '\\|';
      i++;
      continue;
    }
    if (clean[i] === '|') {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += clean[i];
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableSeparatorRow(line: string): MarkdownTableAlignment[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|') && !trimmed.includes('-')) return null;
  const cells = splitMarkdownTableRow(trimmed);
  if (cells.length === 0) return null;
  const alignments: MarkdownTableAlignment[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) alignments.push('center');
    else if (cell.endsWith(':')) alignments.push('right');
    else if (cell.startsWith(':')) alignments.push('left');
    else alignments.push(null);
  }
  return alignments;
}

export function parseSafeMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const normalized = (markdown || '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const language = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i++;
      }
      blocks.push({ type: 'code_block', language, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Heading (# through ######)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, tokens: parseInlineMarkdown(headingMatch[2].trim()) });
      i++;
      continue;
    }

    // GFM Table (header row + separator row)
    if (trimmed.includes('|') && i + 1 < lines.length) {
      const alignments = parseTableSeparatorRow(lines[i + 1]);
      if (alignments) {
        const headerCells = splitMarkdownTableRow(trimmed);
        const colCount = Math.max(headerCells.length, alignments.length);
        const normalizeRow = (cells: string[]) => {
          const out = [...cells];
          while (out.length < colCount) out.push('');
          return out.slice(0, colCount);
        };
        const headers = normalizeRow(headerCells).map((c) => parseInlineMarkdown(c));
        const normalizedAlignments = [...alignments];
        while (normalizedAlignments.length < colCount) normalizedAlignments.push(null);

        const rows: InlineMarkdownToken[][][] = [];
        i += 2;
        while (i < lines.length) {
          const rowTrimmed = lines[i].trim();
          if (
            !rowTrimmed ||
            !rowTrimmed.includes('|') ||
            rowTrimmed.startsWith('```') ||
            /^(#{1,6})\s+/.test(rowTrimmed)
          ) {
            break;
          }
          const rowCells = normalizeRow(splitMarkdownTableRow(rowTrimmed)).map((c) =>
            parseInlineMarkdown(c)
          );
          rows.push(rowCells);
          i++;
        }

        blocks.push({
          type: 'table',
          headers,
          alignments: normalizedAlignments.slice(0, colCount),
          rows,
        });
        continue;
      }
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: InlineMarkdownToken[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        const cleanQuote = lines[i].trim().replace(/^>\s?/, '');
        if (cleanQuote) {
          quoteLines.push(parseInlineMarkdown(cleanQuote));
        }
        i++;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Unordered or Ordered list (supporting nested indentation)
    const listStart = getListLineMatch(line);
    if (listStart) {
      const parsedList = parseListBlock(lines, i, listStart.indent, listStart.type);
      blocks.push({ type: listStart.type, items: parsedList.items });
      i = parsedList.nextIdx;
      continue;
    }

    // Paragraph (collect consecutive non-special lines, preserving intentional hard line breaks `  `)
    const paraSegments: string[] = [];
    while (i < lines.length) {
      const rawLine = lines[i];
      const cur = rawLine.trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        /^(#{1,6})\s+/.test(cur) ||
        cur.startsWith('>') ||
        Boolean(getListLineMatch(rawLine)) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && Boolean(parseTableSeparatorRow(lines[i + 1])))
      ) {
        break;
      }
      const hasHardBreak = / {2,}$/.test(rawLine);
      paraSegments.push(hasHardBreak ? `${cur}<br>` : cur);
      i++;
    }
    if (paraSegments.length > 0) {
      const joined = paraSegments.reduce((acc, seg, idx) => {
        if (idx === 0) return seg;
        return acc.endsWith('<br>') ? `${acc}${seg}` : `${acc} ${seg}`;
      }, '');
      blocks.push({ type: 'paragraph', tokens: parseInlineMarkdown(joined) });
    }
  }

  return blocks;
}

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
    return !trimmed.startsWith('//');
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
  | { type: 'code'; text: string }
  | { type: 'link'; label: string; url: string };

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; tokens: InlineMarkdownToken[] }
  | { type: 'paragraph'; tokens: InlineMarkdownToken[] }
  | { type: 'unordered_list'; items: InlineMarkdownToken[][] }
  | { type: 'ordered_list'; items: InlineMarkdownToken[][] }
  | { type: 'blockquote'; lines: InlineMarkdownToken[][] }
  | { type: 'code_block'; language: string; code: string }
  | { type: 'hr' };

export function parseInlineMarkdown(input: string): InlineMarkdownToken[] {
  const tokens: InlineMarkdownToken[] = [];
  let cursor = 0;

  // Match inline code, links, bold (**), or italic (*) without allowing raw HTML
  const pattern = /(`[^`\n]+`)|(\[([^\]\n]+)\]\(([^)\s]+)\))|(\*\*([^*\n]+)\*\*)|(\*([^*\n]+)\*)/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(input)) !== null) {
    if (match.index > cursor) {
      tokens.push({ type: 'text', text: input.slice(cursor, match.index) });
    }

    if (match[1]) {
      tokens.push({ type: 'code', text: match[1].slice(1, -1) });
    } else if (match[2]) {
      const label = match[3] || '';
      const rawUrl = match[4] || '';
      if (isSafeBlogLinkUrl(rawUrl)) {
        tokens.push({ type: 'link', label, url: rawUrl.trim() });
      } else {
        tokens.push({ type: 'text', text: label });
      }
    } else if (match[5]) {
      tokens.push({ type: 'bold', text: match[6] || '' });
    } else if (match[7]) {
      tokens.push({ type: 'italic', text: match[8] || '' });
    }

    cursor = match.index + match[0].length;
  }

  if (cursor < input.length) {
    tokens.push({ type: 'text', text: input.slice(cursor) });
  }

  return tokens.length > 0 ? tokens : [{ type: 'text', text: input }];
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

    // Heading (# through ####)
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, tokens: parseInlineMarkdown(headingMatch[2].trim()) });
      i++;
      continue;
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

    // Unordered list (- or *)
    if (/^[-*]\s+/.test(trimmed)) {
      const items: InlineMarkdownToken[][] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(parseInlineMarkdown(lines[i].trim().replace(/^[-*]\s+/, '')));
        i++;
      }
      blocks.push({ type: 'unordered_list', items });
      continue;
    }

    // Ordered list (1. )
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: InlineMarkdownToken[][] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(parseInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, '')));
        i++;
      }
      blocks.push({ type: 'ordered_list', items });
      continue;
    }

    // Paragraph (collect consecutive non-special lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        /^(#{1,4})\s+/.test(cur) ||
        cur.startsWith('>') ||
        /^[-*]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', tokens: parseInlineMarkdown(paraLines.join(' ')) });
    }
  }

  return blocks;
}

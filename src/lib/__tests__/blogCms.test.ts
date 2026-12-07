import { describe, expect, it } from 'vitest';
import {
  BLOG_MAX_IMAGE_BYTES,
  canPublishExistingPost,
  computeCanonicalBlogUrl,
  estimateReadingTimeMinutes,
  isSafeBlogLinkUrl,
  isValidBlogSlug,
  mapBlogSaveError,
  parseBlogTags,
  parseInlineMarkdown,
  parseSafeMarkdownBlocks,
  slugifyBlogTitle,
  validateBlogImageFile,
  validateBlogPostForm,
} from '../blogCms';

describe('blogCms slug, tags, and canonical URL helpers', () => {
  it('generates clean SEO slugs from arbitrary article titles', () => {
    expect(slugifyBlogTitle('  How to Prepare Artwork for Flexographic Printing! ')).toBe(
      'how-to-prepare-artwork-for-flexographic-printing'
    );
    expect(slugifyBlogTitle('CMYK vs. Spot Colors — Café Edition 2026')).toBe(
      'cmyk-vs-spot-colors-cafe-edition-2026'
    );
    expect(isValidBlogSlug('prepress-checklist-2026')).toBe(true);
    expect(isValidBlogSlug('Bad_Slug!')).toBe(false);
    expect(isValidBlogSlug('-leading-hyphen')).toBe(false);
  });

  it('parses, deduplicates, and caps up to 12 tags', () => {
    expect(parseBlogTags('prepress, Dieline, prepress,  packaging , ,')).toEqual([
      'prepress',
      'Dieline',
      'packaging',
    ]);
    const many = Array.from({ length: 16 }, (_, i) => `tag-${i}`).join(', ');
    expect(parseBlogTags(many)).toHaveLength(12);
  });

  it('computes canonical URL cleanly from slug', () => {
    expect(computeCanonicalBlogUrl('spot-color-guide')).toBe(
      'https://pressreadyart.com/blog/spot-color-guide'
    );
    expect(computeCanonicalBlogUrl('')).toBe('https://pressreadyart.com/blog/your-article-slug');
  });

  it('estimates reading time from markdown content', () => {
    expect(estimateReadingTimeMinutes('short text')).toBe(1);
    expect(estimateReadingTimeMinutes('word '.repeat(450))).toBe(3);
  });
});

describe('blogCms image and form validation', () => {
  it('validates supported image MIME types and 10 MB size limit', () => {
    expect(
      validateBlogImageFile({ type: 'image/webp', size: 1024 * 500, name: 'cover.webp' })
    ).toEqual({ valid: true });
    expect(
      validateBlogImageFile({ type: 'image/avif', size: BLOG_MAX_IMAGE_BYTES, name: 'max.avif' })
    ).toEqual({ valid: true });

    expect(
      validateBlogImageFile({ type: 'image/svg+xml', size: 1200, name: 'bad.svg' }).valid
    ).toBe(false);
    expect(
      validateBlogImageFile({ type: 'application/pdf', size: 1200, name: 'doc.pdf' }).valid
    ).toBe(false);
    expect(
      validateBlogImageFile({ type: 'image/png', size: BLOG_MAX_IMAGE_BYTES + 1, name: 'big.png' })
        .valid
    ).toBe(false);
    expect(validateBlogImageFile({ type: 'image/jpeg', size: 0, name: 'empty.jpg' }).valid).toBe(
      false
    );
  });

  it('allows partial drafts while blocking incomplete articles from publishing', () => {
    const existingPosts = [{ id: 'post-1', slug: 'existing-guide' }];

    const draftCheck = validateBlogPostForm(
      {
        title: 'Draft Guide',
        slug: 'draft-guide',
        excerpt: '',
        content_markdown: '',
        category: 'Prepress',
        tags: '',
        featured_image_url: '',
        seo_title: '',
        seo_description: '',
      },
      { publish: false, existingPosts }
    );
    expect(draftCheck).toEqual({ valid: true });

    const incompletePublish = validateBlogPostForm(
      {
        title: 'Draft Guide',
        slug: 'draft-guide',
        excerpt: 'Too short',
        content_markdown: 'Too short body',
        category: 'Prepress',
        tags: '',
        featured_image_url: '',
        seo_title: '',
        seo_description: '',
      },
      { publish: true, existingPosts }
    );
    expect(incompletePublish.valid).toBe(false);

    const duplicateSlug = validateBlogPostForm(
      {
        title: 'Another Guide',
        slug: 'existing-guide',
        excerpt: 'A valid summary with enough detail.',
        content_markdown: 'This article explains color separation steps for screen printing in detail.',
        category: 'Prepress',
        tags: '',
        featured_image_url: '',
        seo_title: '',
        seo_description: '',
      },
      { publish: true, existingPosts, editingId: 'post-2' }
    );
    expect(duplicateSlug.valid).toBe(false);

    const validPublish = validateBlogPostForm(
      {
        title: 'Complete Guide',
        slug: 'existing-guide',
        excerpt: 'A valid summary with enough detail for readers.',
        content_markdown: 'This article explains color separation steps for screen printing in full detail.',
        category: 'Prepress',
        tags: 'prepress, separation',
        featured_image_url: 'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/public/blog-media/featured/1.png',
        seo_title: 'Complete Guide',
        seo_description: 'Learn color separation workflow.',
      },
      { publish: true, existingPosts, editingId: 'post-1' }
    );
    expect(validPublish).toEqual({ valid: true });
  });

  it('validates existing draft records before table quick-publish', () => {
    const basePost = {
      id: 'p1',
      title: 'Incomplete Draft',
      slug: 'incomplete-draft',
      excerpt: '',
      content_markdown: 'Too short',
      featured_image_url: null,
      category: 'Prepress',
      tags: [],
      seo_title: '',
      seo_description: '',
      status: 'draft',
      author_id: null,
      published_at: null,
      created_at: '2026-12-07T00:00:00Z',
      updated_at: '2026-12-07T00:00:00Z',
    };
    expect(canPublishExistingPost(basePost, [basePost]).valid).toBe(false);
  });

  it('maps Supabase constraint and RLS errors cleanly', () => {
    expect(mapBlogSaveError({ code: '23505', message: 'duplicate key value' })).toContain(
      'already exists'
    );
    expect(mapBlogSaveError({ code: '42501', message: 'permission denied' })).toContain(
      'Only verified administrators'
    );
  });
});

describe('blogCms safe Markdown parser and URL sanitization', () => {
  it('allows only safe HTTP/HTTPS and site-relative URLs', () => {
    expect(isSafeBlogLinkUrl('https://pressreadyart.com/services')).toBe(true);
    expect(isSafeBlogLinkUrl('/blog/prepress')).toBe(true);
    expect(isSafeBlogLinkUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeBlogLinkUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeBlogLinkUrl('//evil.example.com')).toBe(false);
  });

  it('strips dangerous link protocols and parses Markdown structures safely without HTML execution', () => {
    const tokens = parseInlineMarkdown(
      'Check [bad](javascript:alert(1)) and [good](https://pressreadyart.com) with **bold** and `code`.'
    );
    expect(tokens.some((t) => t.type === 'link' && t.url.startsWith('javascript:'))).toBe(false);
    expect(tokens).toContainEqual({
      type: 'link',
      label: 'good',
      url: 'https://pressreadyart.com',
    });
    expect(tokens).toContainEqual({ type: 'bold', text: 'bold' });
    expect(tokens).toContainEqual({ type: 'code', text: 'code' });

    const md = [
      '## Prepress Setup',
      '### Bleed Settings',
      '- Add 3mm bleed',
      '- Convert fonts to outlines',
      '1. Check DPI',
      '2. Export PDF/X-1a',
      '> Always verify overprint preview.',
      '<script>alert("xss")</script>',
    ].join('\n');

    const blocks = parseSafeMarkdownBlocks(md);
    expect(blocks.map((b) => b.type)).toEqual([
      'heading',
      'heading',
      'unordered_list',
      'ordered_list',
      'blockquote',
      'paragraph',
    ]);
    // Raw <script> stays a plain paragraph string (escaped by React text nodes)
    expect(blocks[5]).toEqual({
      type: 'paragraph',
      tokens: [{ type: 'text', text: '<script>alert("xss")</script>' }],
    });
  });
});

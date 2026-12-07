import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Highlighter,
  Image as ImageIcon,
  ImagePlus,
  Indent,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Minus,
  Outdent,
  Pilcrow,
  Plus,
  Quote,
  Redo2,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Strikethrough,
  Table2,
  Trash2,
  Underline,
  Undo2,
  Unlink,
  X,
} from 'lucide-react';
import { requireSupabase } from '../lib/supabase';
import {
  BLOG_CATEGORIES,
  BLOG_MEDIA_BUCKET,
  BlogPost,
  BlogPostFormInput,
  BlogStatusFilter,
  canPublishExistingPost,
  computeCanonicalBlogUrl,
  estimateReadingTimeMinutes,
  hasBlogDraftContent,
  hasUnsavedBlogFormChanges,
  isSafeBlogLinkUrl,
  mapBlogSaveError,
  parseBlogTags,
  prepareAutoDraftFormInput,
  slugifyBlogTitle,
  validateBlogImageFile,
  validateBlogPostForm,
} from '../lib/blogCms';
import {
  convertClipboardHtmlToMarkdown,
  hasStructuredRichHtml,
  isMicrosoftWordHtml,
  markdownToSafeEditorHtml,
  plainTextToSafeEditorHtml,
  serializeEditorHtmlToMarkdown,
} from '../lib/wordToMarkdown';
import { SafeMarkdownPreview } from './SafeMarkdownPreview';
import { ConfirmDialog } from './ConfirmDialog';

const PAGE_SIZE = 10;
const WORD_PASTE_PREF_KEY = 'pra_blog_preserve_word_paste';

const EMPTY_FORM: BlogPostFormInput = {
  title: '',
  slug: '',
  excerpt: '',
  content_markdown: '',
  category: 'Prepress',
  tags: '',
  featured_image_url: '',
  seo_title: '',
  seo_description: '',
};

const dateLabel = (value: string | null | undefined) => {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(parsed);
};

const inputClass =
  'w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 outline-none transition focus:border-emerald-600 focus:ring-3 focus:ring-emerald-600/10';
const labelClass = 'mb-1.5 block text-xs font-semibold text-slate-700';

export const AdminBlogView: React.FC = () => {
  const [posts, setPosts] = useState<BlogPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Upload state with progress
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [uploadFileName, setUploadFileName] = useState<string>('');
  const [imagePreviewError, setImagePreviewError] = useState(false);

  // Dashboard filtering & pagination
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<BlogStatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [currentPage, setCurrentPage] = useState(1);

  // Editor state (single unified WYSIWYG canvas)
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorSessionKey, setEditorSessionKey] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [slugTouched, setSlugTouched] = useState(false);
  const [seoTitleTouched, setSeoTitleTouched] = useState(false);
  const [form, setForm] = useState<BlogPostFormInput>(EMPTY_FORM);

  // Inline link popover & active hyperlink inspector (avoids window.prompt inside iframe)
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('https://');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [activeLink, setActiveLink] = useState<{
    url: string;
    label: string;
    anchorEl: HTMLAnchorElement;
  } | null>(null);

  // Microsoft Word formatting preservation toggle (default ON)
  const [preserveWordFormatting, setPreserveWordFormatting] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(WORD_PASTE_PREF_KEY);
      if (saved === 'false') return false;
    } catch {
      // Ignore storage access restrictions
    }
    return true;
  });
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);

  // Preview & Delete confirmation modals
  const [previewPost, setPreviewPost] = useState<BlogPost | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BlogPost | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null);

  // Feedback banner
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const editorRef = useRef<HTMLDivElement | null>(null);
  const editorInitialHtmlRef = useRef<string>('');
  const savedSelectionRef = useRef<Range | null>(null);
  const editingAnchorRef = useRef<HTMLAnchorElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pasteNoticeTimerRef = useRef<number | null>(null);
  const initialFormRef = useRef<BlogPostFormInput>(EMPTY_FORM);

  const loadPosts = useCallback(async () => {
    setLoading(true);
    try {
      const client = requireSupabase();
      const { data, error } = await client
        .from('blog_posts')
        .select('*')
        .order('updated_at', { ascending: false });
      if (error) throw error;
      setPosts(data ?? []);
    } catch (error) {
      setNotice({
        type: 'error',
        text: mapBlogSaveError(error),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPosts();
  }, [loadPosts]);

  // Reset pagination when filters or search change
  useEffect(() => {
    setCurrentPage(1);
  }, [search, statusFilter, categoryFilter]);

  const availableCategories = useMemo(() => {
    const set = new Set<string>(BLOG_CATEGORIES);
    for (const post of posts) {
      if (post.category?.trim()) {
        set.add(post.category.trim());
      }
    }
    return Array.from(set);
  }, [posts]);

  const counts = useMemo(() => {
    const published = posts.filter((p) => p.status === 'published').length;
    const draft = posts.filter((p) => p.status === 'draft').length;
    const featured = posts.filter((p) => Boolean(p.featured_image_url?.trim())).length;
    return {
      total: posts.length,
      published,
      draft,
      featured,
    };
  }, [posts]);

  const filteredPosts = useMemo(() => {
    const query = search.trim().toLowerCase();
    return posts.filter((post) => {
      const matchesStatus =
        statusFilter === 'all'
          ? true
          : statusFilter === 'featured'
          ? Boolean(post.featured_image_url?.trim())
          : post.status === statusFilter;

      const matchesCategory =
        categoryFilter === 'all' ||
        post.category.toLowerCase() === categoryFilter.toLowerCase();

      const matchesSearch =
        !query ||
        [post.title, post.slug, post.category, post.excerpt, post.tags.join(' ')].some((value) =>
          value.toLowerCase().includes(query)
        );

      return matchesStatus && matchesCategory && matchesSearch;
    });
  }, [posts, search, statusFilter, categoryFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredPosts.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedPosts = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredPosts.slice(start, start + PAGE_SIZE);
  }, [filteredPosts, safePage]);

  const updateForm = (key: keyof BlogPostFormInput, value: string) => {
    if (key === 'featured_image_url') {
      setImagePreviewError(false);
    }
    setForm((current) => ({ ...current, [key]: value }));
  };

  // Hydrate contentEditable WYSIWYG canvas once when opening a new or existing article
  useEffect(() => {
    if (!editorOpen) return;
    const el = editorRef.current;
    if (!el) return;
    el.innerHTML = editorInitialHtmlRef.current;
    try {
      document.execCommand('defaultParagraphSeparator', false, 'p');
    } catch {
      // Ignore in unsupported environments
    }
  }, [editorOpen, editorSessionKey]);

  const syncEditorToForm = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const markdown = serializeEditorHtmlToMarkdown(el.innerHTML);
    setForm((current) =>
      current.content_markdown === markdown
        ? current
        : { ...current, content_markdown: markdown }
    );
  }, []);

  // Read directly from the live contentEditable DOM before any save/navigation action.
  // This closes the small state-update timing gap between the last keystroke and button click.
  const getCurrentFormSnapshot = (): BlogPostFormInput => {
    const editor = editorRef.current;
    if (!editor) return form;
    const contentMarkdown = serializeEditorHtmlToMarkdown(editor.innerHTML);
    return contentMarkdown === form.content_markdown
      ? form
      : { ...form, content_markdown: contentMarkdown };
  };

  const findAncestorElement = <T extends HTMLElement>(
    node: Node | null,
    tagNames: string[]
  ): T | null => {
    const root = editorRef.current;
    let cur: Node | null = node;
    while (cur && cur !== root) {
      if (cur.nodeType === Node.ELEMENT_NODE) {
        const el = cur as HTMLElement;
        if (tagNames.includes(el.tagName.toLowerCase())) {
          return el as T;
        }
      }
      cur = cur.parentNode;
    }
    return null;
  };

  const inspectActiveSelection = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || !editorRef.current || sel.rangeCount === 0) {
      setActiveLink(null);
      return;
    }
    const anchorEl = findAncestorElement<HTMLAnchorElement>(sel.anchorNode, ['a']);
    if (anchorEl) {
      const href = anchorEl.getAttribute('href') || '';
      if (isSafeBlogLinkUrl(href)) {
        setActiveLink({
          url: href,
          label: anchorEl.textContent || href,
          anchorEl,
        });
        return;
      }
    }
    setActiveLink(null);
  }, []);

  const saveEditorSelection = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editorRef.current?.contains(sel.anchorNode)) {
      savedSelectionRef.current = sel.getRangeAt(0).cloneRange();
    } else {
      savedSelectionRef.current = null;
    }
  };

  const restoreEditorSelection = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return;
    if (savedSelectionRef.current && el.contains(savedSelectionRef.current.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(savedSelectionRef.current);
    } else {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  };

  const insertSafeHtmlAtCaret = (html: string) => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    let inserted = false;
    try {
      if (typeof document.execCommand === 'function') {
        inserted = document.execCommand('insertHTML', false, html);
      }
    } catch {
      inserted = false;
    }

    if (!inserted) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const template = document.createElement('template');
        template.innerHTML = html;
        const frag = template.content;
        const lastInserted = frag.lastChild;
        range.insertNode(frag);
        if (lastInserted) {
          const nextRange = document.createRange();
          nextRange.setStartAfter(lastInserted);
          nextRange.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nextRange);
        }
      } else {
        el.innerHTML += html;
      }
    }
  };

  const execEditorCommand = (command: string, value?: string) => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    try {
      document.execCommand('defaultParagraphSeparator', false, 'p');
      document.execCommand(command, false, value);
    } catch {
      // Ignore unsupported commands cleanly
    }
    syncEditorToForm();
    inspectActiveSelection();
  };

  const toggleBlockHeading = (tag: 'h1' | 'h2' | 'h3' | 'h4' | 'p') => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    const currentBlock = sel
      ? findAncestorElement<HTMLElement>(sel.anchorNode, ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'blockquote'])
      : null;

    const targetTag =
      currentBlock && currentBlock.tagName.toLowerCase() === tag && tag !== 'p' ? 'p' : tag;
    execEditorCommand('formatBlock', `<${targetTag}>`);
  };

  const toggleInlineTag = (tagName: 'code' | 'mark') => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;

    const existing = findAncestorElement<HTMLElement>(sel.anchorNode, [tagName]);
    if (existing) {
      const parent = existing.parentNode;
      if (parent) {
        const textNode = document.createTextNode(existing.textContent || '');
        parent.replaceChild(textNode, existing);
        const nextRange = document.createRange();
        nextRange.selectNodeContents(textNode);
        sel.removeAllRanges();
        sel.addRange(nextRange);
        syncEditorToForm();
      }
      return;
    }

    const selectedText = sel.toString();
    const content = selectedText || (tagName === 'code' ? 'code' : 'highlighted text');
    const escaped = content
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    insertSafeHtmlAtCaret(`<${tagName}>${escaped}</${tagName}>`);
    syncEditorToForm();
  };

  const insertStarterTable = () => {
    const tableHtml =
      '<table><thead><tr><th>Column 1</th><th>Column 2</th><th>Column 3</th></tr></thead><tbody><tr><td>Item 1</td><td>Details</td><td>Notes</td></tr><tr><td>Item 2</td><td>Details</td><td>Notes</td></tr></tbody></table><p><br></p>';
    insertSafeHtmlAtCaret(tableHtml);
    syncEditorToForm();
  };

  const openLinkPopover = (existingAnchor?: HTMLAnchorElement | null) => {
    saveEditorSelection();
    const sel = window.getSelection();
    const anchor =
      existingAnchor ??
      (sel ? findAncestorElement<HTMLAnchorElement>(sel.anchorNode, ['a']) : null);

    if (anchor) {
      editingAnchorRef.current = anchor;
      setLinkLabel(anchor.textContent || '');
      setLinkUrl(anchor.getAttribute('href') || 'https://');
      setLinkError(null);
      setLinkPopoverOpen(true);
      return;
    }

    editingAnchorRef.current = null;
    const selectedText = sel?.toString().trim() || '';
    setLinkLabel(selectedText);
    setLinkUrl('https://');
    setLinkError(null);
    setLinkPopoverOpen((prev) => !prev);
  };

  const handleInsertLinkConfirm = () => {
    const cleanLabel = linkLabel.trim() || 'link text';
    const cleanUrl = linkUrl.trim();
    if (!isSafeBlogLinkUrl(cleanUrl)) {
      setLinkError('Enter a valid HTTP, HTTPS, mailto:, tel:, or site-relative (/...) URL.');
      return;
    }

    const existing = editingAnchorRef.current;
    if (existing && editorRef.current?.contains(existing)) {
      existing.textContent = cleanLabel;
      existing.setAttribute('href', cleanUrl);
      if (/^https?:\/\//i.test(cleanUrl)) {
        existing.setAttribute('target', '_blank');
        existing.setAttribute('rel', 'noopener noreferrer nofollow');
      } else {
        existing.removeAttribute('target');
        existing.removeAttribute('rel');
      }
      editingAnchorRef.current = null;
      setLinkPopoverOpen(false);
      setLinkError(null);
      syncEditorToForm();
      inspectActiveSelection();
      return;
    }

    restoreEditorSelection();
    const safeHref = cleanUrl
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;');
    const safeText = cleanLabel
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const isExternal = /^https?:\/\//i.test(cleanUrl);
    const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer nofollow"' : '';
    insertSafeHtmlAtCaret(`<a href="${safeHref}"${attrs}>${safeText}</a> `);

    setLinkPopoverOpen(false);
    setLinkError(null);
    syncEditorToForm();
    inspectActiveSelection();
  };

  const handleRemoveAnchor = (anchorEl: HTMLAnchorElement) => {
    if (!editorRef.current?.contains(anchorEl)) return;
    const parent = anchorEl.parentNode;
    if (parent) {
      const textNode = document.createTextNode(anchorEl.textContent || '');
      parent.replaceChild(textNode, anchorEl);
      syncEditorToForm();
      setActiveLink(null);
    }
  };

  const togglePreserveWordFormatting = () => {
    setPreserveWordFormatting((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(WORD_PASTE_PREF_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  useEffect(() => {
    return () => {
      if (pasteNoticeTimerRef.current !== null) {
        window.clearTimeout(pasteNoticeTimerRef.current);
      }
    };
  }, []);

  const handleContentPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const clipboardData = e.clipboardData;
    if (!clipboardData) return;

    e.preventDefault();

    const htmlClipboard = clipboardData.getData('text/html') || '';
    const plainClipboard = clipboardData.getData('text/plain') || '';

    const shouldConvertHtml =
      preserveWordFormatting &&
      Boolean(htmlClipboard.trim()) &&
      (isMicrosoftWordHtml(htmlClipboard) || hasStructuredRichHtml(htmlClipboard));

    if (shouldConvertHtml) {
      const converted = convertClipboardHtmlToMarkdown(htmlClipboard);
      if (converted.usedHtmlConversion && converted.markdown) {
        const cleanHtml = markdownToSafeEditorHtml(converted.markdown);
        insertSafeHtmlAtCaret(cleanHtml);
        syncEditorToForm();
        inspectActiveSelection();

        const summaryParts: string[] = [];
        if (converted.stats.headings > 0) {
          summaryParts.push(
            `${converted.stats.headings} heading${converted.stats.headings > 1 ? 's' : ''}`
          );
        }
        if (converted.stats.links > 0) {
          summaryParts.push(
            `${converted.stats.links} link${converted.stats.links > 1 ? 's' : ''}`
          );
        }
        if (converted.stats.listItems > 0) {
          summaryParts.push(
            `${converted.stats.listItems} list item${converted.stats.listItems > 1 ? 's' : ''}`
          );
        }
        if (converted.stats.tables > 0) {
          summaryParts.push(
            `${converted.stats.tables} table${converted.stats.tables > 1 ? 's' : ''}`
          );
        }

        const sourceLabel = converted.isWordHtml
          ? 'Microsoft Word formatting'
          : 'Rich formatting';
        const message =
          summaryParts.length > 0
            ? `${sourceLabel} preserved (${summaryParts.join(', ')}).`
            : `${sourceLabel} preserved on paste.`;
        setPasteNotice(message);
        if (pasteNoticeTimerRef.current !== null) {
          window.clearTimeout(pasteNoticeTimerRef.current);
        }
        pasteNoticeTimerRef.current = window.setTimeout(() => {
          setPasteNotice(null);
        }, 4500);
        return;
      }
    }

    // Sanitized plain-text fallback preserving paragraph breaks cleanly
    if (plainClipboard) {
      const safePlainHtml = plainTextToSafeEditorHtml(plainClipboard);
      if (safePlainHtml) {
        insertSafeHtmlAtCaret(safePlainHtml);
        syncEditorToForm();
      }
    }
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const isMod = e.metaKey || e.ctrlKey;
    if (isMod) {
      const key = e.key.toLowerCase();
      if (key === 'b') {
        e.preventDefault();
        execEditorCommand('bold');
        return;
      }
      if (key === 'i') {
        e.preventDefault();
        execEditorCommand('italic');
        return;
      }
      if (key === 'u') {
        e.preventDefault();
        execEditorCommand('underline');
        return;
      }
      if (key === 'k') {
        e.preventDefault();
        openLinkPopover();
        return;
      }
    }

    if (e.key === 'Tab') {
      const sel = window.getSelection();
      const li = sel ? findAncestorElement<HTMLLIElement>(sel.anchorNode, ['li']) : null;
      if (li) {
        e.preventDefault();
        execEditorCommand(e.shiftKey ? 'outdent' : 'indent');
        return;
      }

      const cell = sel
        ? findAncestorElement<HTMLTableCellElement>(sel.anchorNode, ['td', 'th'])
        : null;
      const table = cell ? findAncestorElement<HTMLTableElement>(cell, ['table']) : null;
      if (cell && table) {
        e.preventDefault();
        const cells = Array.from(table.querySelectorAll('th, td'));
        const idx = cells.indexOf(cell);
        const nextIdx = e.shiftKey ? idx - 1 : idx + 1;
        if (idx !== -1 && nextIdx >= 0 && nextIdx < cells.length) {
          const targetCell = cells[nextIdx];
          const range = document.createRange();
          range.selectNodeContents(targetCell);
          range.collapse(false);
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
      }
    }
  };

  const openNewPost = () => {
    setEditingId(null);
    setSlugTouched(false);
    setSeoTitleTouched(false);
    setLinkPopoverOpen(false);
    setActiveLink(null);
    setImagePreviewError(false);
    setUploadProgress(0);
    setUploadFileName('');
    initialFormRef.current = { ...EMPTY_FORM };
    editorInitialHtmlRef.current = '';
    setForm(EMPTY_FORM);
    setNotice(null);
    setEditorSessionKey((k) => k + 1);
    setEditorOpen(true);
  };

  const openEditPost = (post: BlogPost) => {
    const initialForm: BlogPostFormInput = {
      title: post.title,
      slug: post.slug,
      excerpt: post.excerpt,
      content_markdown: post.content_markdown,
      category: post.category,
      tags: post.tags.join(', '),
      featured_image_url: post.featured_image_url ?? '',
      seo_title: post.seo_title,
      seo_description: post.seo_description,
    };
    setEditingId(post.id);
    setSlugTouched(true);
    setSeoTitleTouched(Boolean(post.seo_title?.trim()));
    setLinkPopoverOpen(false);
    setActiveLink(null);
    setImagePreviewError(false);
    setUploadProgress(0);
    setUploadFileName('');
    initialFormRef.current = initialForm;
    editorInitialHtmlRef.current = markdownToSafeEditorHtml(post.content_markdown);
    setForm(initialForm);
    setNotice(null);
    setEditorSessionKey((k) => k + 1);
    setEditorOpen(true);
  };

  const uploadFeaturedImage = async (file?: File) => {
    if (!file) return;

    const validation = validateBlogImageFile({
      type: file.type,
      size: file.size,
      name: file.name,
    });

    if (!validation.valid) {
      setNotice({ type: 'error', text: validation.error });
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setUploading(true);
    setUploadProgress(15);
    setUploadFileName(file.name);
    setNotice(null);

    const progressTimer = window.setInterval(() => {
      setUploadProgress((prev) => (prev < 85 ? prev + 12 : prev));
    }, 180);

    try {
      const client = requireSupabase();
      const rawExt = file.name.split('.').pop()?.toLowerCase() || '';
      const extension = ['jpg', 'jpeg', 'png', 'webp', 'avif'].includes(rawExt)
        ? rawExt
        : file.type === 'image/png'
        ? 'png'
        : file.type === 'image/webp'
        ? 'webp'
        : file.type === 'image/avif'
        ? 'avif'
        : 'jpg';
      const storagePath = `featured/${crypto.randomUUID()}.${extension}`;

      const { error } = await client.storage
        .from(BLOG_MEDIA_BUCKET)
        .upload(storagePath, file, {
          contentType: file.type,
          cacheControl: '31536000',
          upsert: false,
        });

      if (error) throw error;

      setUploadProgress(95);
      const { data } = client.storage.from(BLOG_MEDIA_BUCKET).getPublicUrl(storagePath);
      setImagePreviewError(false);
      updateForm('featured_image_url', data.publicUrl);
      setUploadProgress(100);
      setNotice({ type: 'success', text: `Featured image "${file.name}" uploaded to blog-media.` });
    } catch (error) {
      setUploadProgress(0);
      setNotice({
        type: 'error',
        text: mapBlogSaveError(error),
      });
    } finally {
      window.clearInterval(progressTimer);
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const persistPostPayload = async (
    targetForm: BlogPostFormInput,
    publish: boolean,
    successText: string
  ) => {
    setSaving(true);
    setNotice(null);
    try {
      const client = requireSupabase();
      const {
        data: { user },
      } = await client.auth.getUser();
      const existing = posts.find((post) => post.id === editingId);
      const cleanTags = parseBlogTags(targetForm.tags);
      const nowIso = new Date().toISOString();

      const payload = {
        title: targetForm.title.trim(),
        slug: targetForm.slug.trim(),
        excerpt: targetForm.excerpt.trim(),
        content_markdown: targetForm.content_markdown,
        category: targetForm.category.trim() || 'Prepress',
        tags: cleanTags,
        featured_image_url: targetForm.featured_image_url.trim() || null,
        seo_title: (targetForm.seo_title.trim() || targetForm.title.trim()).slice(0, 70),
        seo_description: targetForm.seo_description.trim(),
        status: publish ? 'published' : 'draft',
        published_at: publish ? existing?.published_at || nowIso : null,
        author_id: existing?.author_id || user?.id || null,
        updated_at: nowIso,
      };

      const result = editingId
        ? await client.from('blog_posts').update(payload).eq('id', editingId)
        : await client.from('blog_posts').insert(payload);

      if (result.error) throw result.error;

      setEditorOpen(false);
      await loadPosts();
      setNotice({
        type: 'success',
        text: successText.replace('{slug}', payload.slug),
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text: mapBlogSaveError(error),
      });
    } finally {
      setSaving(false);
    }
  };

  const savePost = async (publish: boolean) => {
    const formSnapshot = getCurrentFormSnapshot();
    if (formSnapshot !== form) setForm(formSnapshot);

    const validation = validateBlogPostForm(formSnapshot, {
      publish,
      existingPosts: posts,
      editingId,
    });

    if (!validation.valid) {
      setNotice({ type: 'error', text: validation.error });
      return;
    }

    await persistPostPayload(
      formSnapshot,
      publish,
      publish
        ? 'Article "/blog/{slug}" published successfully.'
        : 'Draft saved successfully.'
    );
  };

  const handleBackFromEditor = async () => {
    if (saving || uploading) return;

    const formSnapshot = getCurrentFormSnapshot();
    if (formSnapshot !== form) setForm(formSnapshot);

    const currentExisting = editingId ? posts.find((p) => p.id === editingId) ?? null : null;
    const isDirty = hasUnsavedBlogFormChanges(formSnapshot, initialFormRef.current);
    const hasContent = hasBlogDraftContent(formSnapshot);

    // Do not silently discard edits to a live published article or unpublish it without consent.
    if (currentExisting?.status === 'published' && isDirty) {
      setNotice({
        type: 'error',
        text: 'This article is already published. Your unsaved edits are still in the editor. Use “Unpublish & Save Draft” to save them as a draft, or publish the updates.',
      });
      return;
    }

    // New articles and existing drafts are automatically saved as drafts before returning.
    const shouldAutoSaveDraft =
      isDirty && hasContent && (!currentExisting || currentExisting.status !== 'published');

    if (!shouldAutoSaveDraft) {
      setEditorOpen(false);
      return;
    }

    const draftForm = prepareAutoDraftFormInput(formSnapshot, posts, editingId);
    await persistPostPayload(
      draftForm,
      false,
      'Unfinished article saved to drafts automatically.'
    );
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setNotice(null);
    try {
      const { error } = await requireSupabase()
        .from('blog_posts')
        .delete()
        .eq('id', deleteTarget.id);
      if (error) throw error;

      setPosts((current) => current.filter((item) => item.id !== deleteTarget.id));
      if (previewPost?.id === deleteTarget.id) {
        setPreviewPost(null);
      }
      setNotice({
        type: 'success',
        text: `Article "${deleteTarget.title}" deleted.`,
      });
      setDeleteTarget(null);
    } catch (error) {
      setNotice({
        type: 'error',
        text: mapBlogSaveError(error),
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleTogglePublishStatus = async (post: BlogPost, publish: boolean) => {
    if (publish) {
      const check = canPublishExistingPost(post, posts);
      if (!check.valid) {
        setNotice({
          type: 'error',
          text: `Cannot publish "${post.title}": ${check.error}`,
        });
        return;
      }
    }

    setStatusBusyId(post.id);
    setNotice(null);
    try {
      const nowIso = new Date().toISOString();
      const { error } = await requireSupabase()
        .from('blog_posts')
        .update({
          status: publish ? 'published' : 'draft',
          published_at: publish ? post.published_at || nowIso : null,
          updated_at: nowIso,
        })
        .eq('id', post.id);

      if (error) throw error;
      await loadPosts();
      setNotice({
        type: 'success',
        text: publish
          ? `"${post.title}" is now published.`
          : `"${post.title}" moved back to drafts.`,
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text: mapBlogSaveError(error),
      });
    } finally {
      setStatusBusyId(null);
    }
  };

  const editingPost = useMemo(
    () => (editingId ? posts.find((p) => p.id === editingId) ?? null : null),
    [editingId, posts]
  );

  const parsedFormTags = useMemo(() => parseBlogTags(form.tags), [form.tags]);
  const computedCanonicalUrl = useMemo(() => computeCanonicalBlogUrl(form.slug), [form.slug]);
  const readingMinutes = useMemo(
    () => estimateReadingTimeMinutes(form.content_markdown),
    [form.content_markdown]
  );

  // ============================================================================
  // EDITOR VIEW
  // ============================================================================
  if (editorOpen) {
    const serpTitle = (form.seo_title.trim() || form.title.trim() || 'Article SEO Title').slice(
      0,
      70
    );
    const serpDesc = (
      form.seo_description.trim() ||
      form.excerpt.trim() ||
      'Add a meta description to control how this article appears in Google search results.'
    ).slice(0, 170);

    return (
      <div className="space-y-5">
        {/* Top Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-black/[0.06] rounded-2xl p-4 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => void handleBackFromEditor()}
              disabled={saving || uploading}
              className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 transition cursor-pointer disabled:opacity-50"
              aria-label="Back to articles"
              title="Back to articles (saves unfinished article to Drafts)"
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowLeft className="h-4 w-4" />
              )}
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span className="font-semibold text-emerald-700">Blog Management</span>
                <span aria-hidden="true">/</span>
                <span className="capitalize">
                  {editingPost ? editingPost.status : 'New draft'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{readingMinutes} min read</span>
              </div>
              <h2 className="text-lg font-bold text-slate-900 truncate">
                {editingId ? form.title.trim() || 'Edit Article' : 'Create New Article'}
              </h2>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={saving || uploading}
              onClick={() => void savePost(false)}
              className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {editingPost?.status === 'published' ? 'Unpublish & Save Draft' : 'Save as Draft'}
            </button>
            <button
              type="button"
              disabled={saving || uploading}
              onClick={() => void savePost(true)}
              className="min-h-[40px] inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-emerald-700 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>{editingPost?.status === 'published' ? 'Update Published' : 'Publish Article'}</span>
            </button>
          </div>
        </div>

        {notice && (
          <div
            role={notice.type === 'error' ? 'alert' : 'status'}
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-medium ${
              notice.type === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : 'border-emerald-200 bg-emerald-50 text-emerald-800'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="p-1 rounded-lg hover:bg-black/5 cursor-pointer"
              aria-label="Dismiss message"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
          {/* Primary Content Column */}
          <div className="space-y-5">
            <div className="space-y-4 rounded-2xl border border-black/[0.06] bg-white p-5 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="md:col-span-2">
                  <label htmlFor="blog-title" className={labelClass}>
                    Article Title <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="blog-title"
                    className={inputClass}
                    value={form.title}
                    maxLength={180}
                    onChange={(e) => {
                      const title = e.target.value;
                      setForm((prev) => ({
                        ...prev,
                        title,
                        slug: !editingId && !slugTouched ? slugifyBlogTitle(title) : prev.slug,
                        seo_title: !seoTitleTouched ? title.slice(0, 70) : prev.seo_title,
                      }));
                    }}
                    placeholder="e.g. How to Prepare Artwork for Flexographic Printing"
                  />
                </div>

                <div className="md:col-span-2">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label htmlFor="blog-slug" className="text-xs font-semibold text-slate-700">
                      URL Slug <span className="text-rose-600">*</span>
                    </label>
                    {form.title.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          setSlugTouched(false);
                          updateForm('slug', slugifyBlogTitle(form.title));
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:underline cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Regenerate from title</span>
                      </button>
                    )}
                  </div>
                  <input
                    id="blog-slug"
                    className={`${inputClass} font-mono text-xs`}
                    value={form.slug}
                    maxLength={180}
                    onChange={(e) => {
                      setSlugTouched(true);
                      updateForm('slug', slugifyBlogTitle(e.target.value));
                    }}
                    placeholder="how-to-prepare-artwork-for-flexographic-printing"
                  />
                  <p className="mt-1 text-xs text-slate-500 font-mono truncate">
                    Public URL: {computedCanonicalUrl}
                  </p>
                </div>

                <div className="md:col-span-2">
                  <label htmlFor="blog-excerpt" className={labelClass}>
                    Short Excerpt <span className="text-slate-400 font-normal">(required to publish)</span>
                  </label>
                  <textarea
                    id="blog-excerpt"
                    className={inputClass}
                    rows={2}
                    maxLength={320}
                    value={form.excerpt}
                    onChange={(e) => updateForm('excerpt', e.target.value)}
                    placeholder="A concise summary shown on blog cards and article headers."
                  />
                  <p className="mt-1 text-right text-xs text-slate-400 tabular-nums">
                    {form.excerpt.length}/320
                  </p>
                </div>
              </div>
            </div>

            {/* Single Unified WYSIWYG Content Editor */}
            <div className="rounded-2xl border border-black/[0.06] bg-white p-5 shadow-[0_2px_8px_rgba(0,0,0,0.02)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div>
                  <label htmlFor="blog-content" className="text-xs font-semibold text-slate-800 block">
                    Article Content <span className="text-slate-400 font-normal">(required to publish)</span>
                  </label>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Visual WYSIWYG editor matching published PressReadyArt typography. Paste directly from Microsoft Word.
                  </p>
                </div>

                <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                  {readingMinutes} min read
                </span>
              </div>

              {/* Unified Formatting Toolbar + Word Paste Toggle */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    className="flex flex-wrap items-center gap-1"
                    role="toolbar"
                    aria-label="Article formatting"
                  >
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('undo')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Undo (Ctrl+Z)"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('redo')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Redo (Ctrl+Y)"
                    >
                      <Redo2 className="w-3.5 h-3.5" />
                    </button>

                    <span className="h-5 w-px bg-slate-200 mx-0.5" aria-hidden="true" />

                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => toggleBlockHeading('p')}
                      className="min-h-[34px] inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Paragraph"
                    >
                      <Pilcrow className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => toggleBlockHeading('h1')}
                      className="min-h-[34px] inline-flex items-center gap-0.5 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Heading 1"
                    >
                      <Heading1 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => toggleBlockHeading('h2')}
                      className="min-h-[34px] inline-flex items-center gap-0.5 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Heading 2"
                    >
                      <Heading2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => toggleBlockHeading('h3')}
                      className="min-h-[34px] inline-flex items-center gap-0.5 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Heading 3"
                    >
                      <Heading3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => toggleBlockHeading('h4')}
                      className="min-h-[34px] inline-flex items-center gap-0.5 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Heading 4"
                    >
                      <Heading4 className="w-3.5 h-3.5" />
                    </button>

                    <span className="h-5 w-px bg-slate-200 mx-0.5" aria-hidden="true" />

                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('bold')}
                      className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Bold (Ctrl+B)"
                    >
                      B
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('italic')}
                      className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs italic font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Italic (Ctrl+I)"
                    >
                      I
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('underline')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Underline (Ctrl+U)"
                    >
                      <Underline className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('strikeThrough')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Strikethrough"
                    >
                      <Strikethrough className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => toggleInlineTag('mark')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Highlight text"
                    >
                      <Highlighter className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => toggleInlineTag('code')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Inline code"
                    >
                      <Code2 className="w-3.5 h-3.5" />
                    </button>

                    <span className="h-5 w-px bg-slate-200 mx-0.5" aria-hidden="true" />

                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => openLinkPopover()}
                      className={`min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
                        linkPopoverOpen || activeLink
                          ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                      title="Insert or edit hyperlink (Ctrl+K)"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      <span>Link</span>
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('insertUnorderedList')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Bulleted list"
                    >
                      <List className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('insertOrderedList')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Numbered list"
                    >
                      <ListOrdered className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('outdent')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Decrease list indent"
                    >
                      <Outdent className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('indent')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Increase list indent"
                    >
                      <Indent className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('formatBlock', '<blockquote>')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Blockquote"
                    >
                      <Quote className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={insertStarterTable}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Insert table"
                    >
                      <Table2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => execEditorCommand('insertHorizontalRule')}
                      className="min-h-[34px] px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      title="Horizontal divider"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={preserveWordFormatting}
                    onClick={togglePreserveWordFormatting}
                    className="min-h-[34px] inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 transition cursor-pointer whitespace-nowrap"
                    title="Automatically convert Microsoft Word headings, formatting, lists, tables, and hyperlinks when pasting into the editor."
                  >
                    <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>Preserve Word Formatting on Paste</span>
                    <span
                      className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                        preserveWordFormatting
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {preserveWordFormatting ? 'ON' : 'OFF'}
                    </span>
                  </button>
                </div>

                {pasteNotice && (
                  <p
                    role="status"
                    className="text-[11px] font-medium text-emerald-700 bg-emerald-50/80 border border-emerald-200/80 rounded-lg px-3 py-1.5"
                  >
                    {pasteNotice}
                  </p>
                )}

                {activeLink && !linkPopoverOpen && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <Link2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      <span className="font-medium text-slate-700 truncate max-w-[180px]">
                        {activeLink.label}
                      </span>
                      <span aria-hidden="true" className="text-slate-400">→</span>
                      <a
                        href={activeLink.url}
                        target={/^https?:\/\//i.test(activeLink.url) ? '_blank' : undefined}
                        rel={/^https?:\/\//i.test(activeLink.url) ? 'noopener noreferrer nofollow' : undefined}
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-700 underline truncate max-w-xs hover:text-emerald-800"
                      >
                        <span className="truncate">{activeLink.url}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => openLinkPopover(activeLink.anchorEl)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Edit URL
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveAnchor(activeLink.anchorEl)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        <Unlink className="w-3 h-3" />
                        <span>Unlink</span>
                      </button>
                    </div>
                  </div>
                )}

                {linkPopoverOpen && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-2.5">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        value={linkLabel}
                        onChange={(e) => setLinkLabel(e.target.value)}
                        placeholder="Link text (e.g. Read our prepress guide)"
                        className={inputClass}
                      />
                      <input
                        type="url"
                        value={linkUrl}
                        onChange={(e) => {
                          setLinkUrl(e.target.value);
                          if (linkError) setLinkError(null);
                        }}
                        placeholder="https://pressreadyart.com/..."
                        className={inputClass}
                      />
                    </div>
                    {linkError && <p className="text-xs text-rose-700 font-medium">{linkError}</p>}
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          editingAnchorRef.current = null;
                          setLinkPopoverOpen(false);
                        }}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-200/60 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleInsertLinkConfirm}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 cursor-pointer"
                      >
                        {editingAnchorRef.current ? 'Update Link' : 'Insert Link'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Single Unified WYSIWYG Article Canvas (Matches Published Appearance) */}
              <div className="relative rounded-xl border border-slate-200 bg-white focus-within:border-emerald-600 focus-within:ring-3 focus-within:ring-emerald-600/10 transition">
                {!form.content_markdown.trim() && (
                  <p
                    aria-hidden="true"
                    className="pointer-events-none absolute left-6 top-5 text-[15px] leading-7 text-slate-400"
                  >
                    Start writing your article here or paste directly from Microsoft Word...
                  </p>
                )}

                <div
                  id="blog-content"
                  ref={editorRef}
                  role="textbox"
                  aria-multiline="true"
                  aria-label="Article Content"
                  contentEditable
                  suppressContentEditableWarning
                  onInput={syncEditorToForm}
                  onBlur={() => {
                    syncEditorToForm();
                  }}
                  onPaste={handleContentPaste}
                  onKeyDown={handleEditorKeyDown}
                  onKeyUp={inspectActiveSelection}
                  onMouseUp={inspectActiveSelection}
                  onClick={(e) => {
                    inspectActiveSelection();
                    const targetAnchor = (e.target as HTMLElement | null)?.closest('a');
                    if (targetAnchor && (e.metaKey || e.ctrlKey)) {
                      const href = targetAnchor.getAttribute('href') || '';
                      if (isSafeBlogLinkUrl(href)) {
                        e.preventDefault();
                        const linkEl = document.createElement('a');
                        linkEl.href = href;
                        if (/^https?:\/\//i.test(href)) {
                          linkEl.target = '_blank';
                          linkEl.rel = 'noopener noreferrer nofollow';
                        }
                        linkEl.click();
                      }
                    }
                  }}
                  className="min-h-[480px] max-h-[760px] overflow-y-auto px-6 py-5 outline-none space-y-4 text-[15px] leading-relaxed text-slate-700 [&_h1]:text-2xl [&_h1]:font-bold [&_h1]:tracking-tight [&_h1]:text-slate-900 [&_h1]:pt-2 [&_h1:first-child]:pt-0 [&_h2]:text-xl [&_h2]:font-bold [&_h2]:tracking-tight [&_h2]:text-slate-900 [&_h2]:pt-3 [&_h2]:border-t [&_h2]:border-slate-100 [&_h2:first-child]:border-t-0 [&_h2:first-child]:pt-0 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:text-slate-900 [&_h3]:pt-2 [&_h4]:text-base [&_h4]:font-semibold [&_h4]:text-slate-900 [&_h4]:pt-1 [&_h5]:text-sm [&_h5]:font-semibold [&_h5]:uppercase [&_h5]:tracking-wide [&_h5]:text-slate-800 [&_h6]:text-xs [&_h6]:font-semibold [&_h6]:uppercase [&_h6]:tracking-wider [&_h6]:text-slate-600 [&_p]:text-slate-700 [&_p]:leading-7 [&_strong]:font-semibold [&_strong]:text-slate-900 [&_b]:font-semibold [&_b]:text-slate-900 [&_em]:italic [&_em]:text-slate-800 [&_i]:italic [&_i]:text-slate-800 [&_u]:underline [&_u]:decoration-slate-400 [&_u]:underline-offset-2 [&_s]:line-through [&_s]:text-slate-500 [&_mark]:rounded [&_mark]:bg-amber-200/75 [&_mark]:px-1 [&_mark]:py-0.5 [&_mark]:text-slate-900 [&_code]:rounded-md [&_code]:bg-slate-100 [&_code]:border [&_code]:border-slate-200/80 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px] [&_code]:text-emerald-800 [&_a]:font-medium [&_a]:text-emerald-700 [&_a]:underline [&_a]:decoration-emerald-600/40 [&_a]:underline-offset-2 [&_a]:cursor-pointer [&_ul]:list-disc [&_ul]:pl-6 [&_ul]:space-y-1.5 [&_ul_ul]:list-[circle] [&_ul_ul]:mt-1.5 [&_ol]:list-decimal [&_ol]:pl-6 [&_ol]:space-y-1.5 [&_ol_ol]:mt-1.5 [&_li]:leading-6 [&_blockquote]:rounded-xl [&_blockquote]:border [&_blockquote]:border-slate-200 [&_blockquote]:bg-slate-50/90 [&_blockquote]:px-4 [&_blockquote]:py-3 [&_blockquote]:text-slate-700 [&_blockquote]:italic [&_blockquote]:space-y-1 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:bg-slate-900 [&_pre]:p-4 [&_pre]:text-xs [&_pre]:font-mono [&_pre]:text-slate-100 [&_pre_code]:bg-transparent [&_pre_code]:border-0 [&_pre_code]:p-0 [&_pre_code]:text-slate-100 [&_hr]:border-slate-200 [&_hr]:my-4 [&_table]:w-full [&_table]:border-collapse [&_table]:rounded-xl [&_table]:border [&_table]:border-slate-200 [&_table]:text-left [&_table]:text-xs sm:[&_table]:text-sm [&_thead]:bg-slate-50 [&_th]:border [&_th]:border-slate-200 [&_th]:px-3.5 [&_th]:py-2.5 [&_th]:font-semibold [&_th]:text-slate-900 [&_td]:border [&_td]:border-slate-200 [&_td]:px-3.5 [&_td]:py-2.5 [&_td]:text-slate-700 [&_td]:align-top"
                />
              </div>
            </div>
          </div>

          {/* Sidebar Controls Column */}
          <aside className="space-y-5">
            {/* Category & Tags */}
            <div className="rounded-2xl border border-black/[0.06] bg-white p-5 shadow-[0_2px_8px_rgba(0,0,0,0.02)] space-y-4">
              <h3 className="text-sm font-bold text-slate-900">Category &amp; Tags</h3>

              <div>
                <label htmlFor="blog-category" className={labelClass}>
                  Category
                </label>
                <select
                  id="blog-category"
                  className={inputClass}
                  value={form.category}
                  onChange={(e) => updateForm('category', e.target.value)}
                >
                  {availableCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="blog-tags" className={labelClass}>
                  Tags
                </label>
                <input
                  id="blog-tags"
                  className={inputClass}
                  value={form.tags}
                  onChange={(e) => updateForm('tags', e.target.value)}
                  placeholder="dieline, prepress, packaging"
                />
                <p className="mt-1 text-xs text-slate-400">
                  Comma-separated, up to 12 tags.
                </p>
                {parsedFormTags.length > 0 && (
                  <p className="mt-1.5 text-xs text-slate-600">
                    Parsed ({parsedFormTags.length}/12): {parsedFormTags.join(' · ')}
                  </p>
                )}
              </div>
            </div>

            {/* Featured Image */}
            <div className="rounded-2xl border border-black/[0.06] bg-white p-5 shadow-[0_2px_8px_rgba(0,0,0,0.02)] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900">Featured Image</h3>
                <span className="text-[11px] font-medium text-slate-400">Max 10 MB</span>
              </div>

              <label
                className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-5 text-center transition ${
                  uploading
                    ? 'border-emerald-300 bg-emerald-50/60 cursor-wait'
                    : 'border-slate-300 bg-slate-50/70 hover:border-emerald-500 hover:bg-emerald-50/40 cursor-pointer'
                }`}
              >
                {uploading ? (
                  <Loader2 className="h-5 w-5 animate-spin text-emerald-600" />
                ) : (
                  <ImagePlus className="h-5 w-5 text-slate-500" />
                )}
                <span className="text-xs font-semibold text-slate-700">
                  {uploading
                    ? `Uploading ${uploadFileName}…`
                    : form.featured_image_url
                    ? 'Replace featured image'
                    : 'Upload featured image'}
                </span>
                <span className="text-[11px] text-slate-400">
                  JPG, PNG, WebP or AVIF · bucket: blog-media
                </span>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/avif"
                  className="hidden"
                  disabled={uploading}
                  onChange={(e) => void uploadFeaturedImage(e.target.files?.[0])}
                />
              </label>

              {uploading && (
                <div className="space-y-1">
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full bg-emerald-600 transition-all duration-200"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                  <p className="text-right text-[11px] font-mono tabular-nums text-slate-500">
                    {uploadProgress}%
                  </p>
                </div>
              )}

              {form.featured_image_url && (
                <div className="space-y-2 pt-1">
                  {imagePreviewError ? (
                    <div className="aspect-video w-full rounded-xl border border-slate-200 bg-slate-50 flex flex-col items-center justify-center gap-1.5 text-slate-400 text-xs p-3 text-center">
                      <ImageIcon className="w-6 h-6" />
                      <span>Preview could not load from image URL.</span>
                    </div>
                  ) : (
                    <img
                      src={form.featured_image_url}
                      alt={form.title || 'Featured article preview'}
                      referrerPolicy="no-referrer"
                      onError={() => setImagePreviewError(true)}
                      className="aspect-video w-full rounded-xl border border-slate-200 object-cover"
                    />
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploading}
                      className="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer disabled:opacity-50"
                    >
                      Replace image
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        updateForm('featured_image_url', '');
                        setUploadProgress(0);
                      }}
                      disabled={uploading}
                      className="text-xs font-semibold text-rose-600 hover:underline cursor-pointer disabled:opacity-50"
                    >
                      Remove image
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* SEO Settings + Search Engine Preview */}
            <div className="rounded-2xl border border-black/[0.06] bg-white p-5 shadow-[0_2px_8px_rgba(0,0,0,0.02)] space-y-4">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-emerald-600" />
                <h3 className="text-sm font-bold text-slate-900">SEO Settings</h3>
              </div>

              <div>
                <label htmlFor="blog-seo-title" className={labelClass}>
                  SEO Title
                </label>
                <input
                  id="blog-seo-title"
                  className={inputClass}
                  maxLength={70}
                  value={form.seo_title}
                  onChange={(e) => {
                    setSeoTitleTouched(true);
                    updateForm('seo_title', e.target.value);
                  }}
                  placeholder="SEO title (up to 70 characters)"
                />
                <p className="mt-1 text-right text-xs text-slate-400 tabular-nums">
                  {form.seo_title.length}/70
                </p>
              </div>

              <div>
                <label htmlFor="blog-seo-description" className={labelClass}>
                  Meta Description
                </label>
                <textarea
                  id="blog-seo-description"
                  className={inputClass}
                  rows={3}
                  maxLength={170}
                  value={form.seo_description}
                  onChange={(e) => updateForm('seo_description', e.target.value)}
                  placeholder="Summarize the article clearly for search engines."
                />
                <p className="mt-1 text-right text-xs text-slate-400 tabular-nums">
                  {form.seo_description.length}/170
                </p>
              </div>

              <div className="border-t border-slate-100 pt-3 space-y-2">
                <p className="text-xs font-semibold text-slate-700">Search Engine Preview</p>
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-1">
                  <p className="text-[11px] text-emerald-700 truncate font-mono">
                    {computedCanonicalUrl}
                  </p>
                  <p className="text-sm font-semibold text-blue-700 leading-snug line-clamp-2">
                    {serpTitle}
                  </p>
                  <p className="text-xs text-slate-600 leading-relaxed line-clamp-3">
                    {serpDesc}
                  </p>
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Canonical URL is derived automatically from the article URL slug.
                </p>
              </div>
            </div>
          </aside>
        </div>
      </div>
    );
  }

  // ============================================================================
  // DASHBOARD & ARTICLE TABLE VIEW
  // ============================================================================
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
            Content workspace
          </p>
          <h2 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-900">
            Blog Management
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Create, preview, and publish pre-press articles for PressReadyArt.
          </p>
        </div>

        <button
          type="button"
          onClick={openNewPost}
          className="min-h-[42px] inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-emerald-700 transition cursor-pointer whitespace-nowrap"
        >
          <Plus className="h-4 w-4" />
          <span>New Article</span>
        </button>
      </div>

      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-medium ${
            notice.type === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-1 rounded-lg hover:bg-black/5 cursor-pointer"
            aria-label="Dismiss"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* 4 Overview Cards */}
      <section aria-label="Blog summary dashboard" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            key: 'all' as BlogStatusFilter,
            label: 'Total Articles',
            value: counts.total,
            subtext: 'All blog entries',
            icon: BookOpen,
            accent: 'text-slate-500',
          },
          {
            key: 'published' as BlogStatusFilter,
            label: 'Published Articles',
            value: counts.published,
            subtext: 'Live on public blog',
            icon: CheckCircle2,
            accent: 'text-emerald-600',
          },
          {
            key: 'draft' as BlogStatusFilter,
            label: 'Draft Articles',
            value: counts.draft,
            subtext: 'Private to admins',
            icon: FileText,
            accent: 'text-amber-600',
          },
          {
            key: 'featured' as BlogStatusFilter,
            label: 'Featured Articles',
            value: counts.featured,
            subtext: 'With featured image',
            icon: Sparkles,
            accent: 'text-emerald-600',
          },
        ].map((card) => {
          const Icon = card.icon;
          const active = statusFilter === card.key;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() =>
                setStatusFilter(active && card.key !== 'all' ? 'all' : card.key)
              }
              className={`text-left p-5 bg-white border rounded-2xl transition-all cursor-pointer ${
                active
                  ? 'border-slate-900 ring-2 ring-slate-900/10 shadow-sm'
                  : 'border-black/[0.06] hover:border-black/[0.14] shadow-[0_2px_8px_rgba(0,0,0,0.02)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  {card.label}
                </span>
                <Icon className={`w-4 h-4 shrink-0 ${card.accent}`} />
              </div>
              <div className="mt-2 text-3xl font-bold tracking-tight text-slate-900 tabular-nums">
                {card.value}
              </div>
              <div className="mt-1 text-xs text-slate-500">{card.subtext}</div>
            </button>
          );
        })}
      </section>

      {/* Search, Status Filter & Category Filter Bar */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-1 flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative w-full sm:max-w-xs">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              type="text"
              className={`${inputClass} pl-10`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title, slug, tags…"
            />
          </div>

          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-700 outline-none focus:border-emerald-600 focus:ring-3 focus:ring-emerald-600/10 sm:w-52"
          >
            <option value="all">All Categories</option>
            {availableCategories.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1 rounded-xl bg-slate-200/60 p-1 self-start lg:self-auto">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'published', label: 'Published' },
              { id: 'draft', label: 'Drafts' },
              { id: 'featured', label: 'Featured' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setStatusFilter(item.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                statusFilter === item.id
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Articles Table */}
      <div className="overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
        {loading ? (
          <div className="flex items-center justify-center gap-2 p-14 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
            <span>Loading articles…</span>
          </div>
        ) : filteredPosts.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-14 text-center">
            <div className="mb-3 rounded-2xl bg-emerald-50 p-3 text-emerald-700">
              <BookOpen className="h-6 w-6" />
            </div>
            <h3 className="font-semibold text-slate-900">
              {search || statusFilter !== 'all' || categoryFilter !== 'all'
                ? 'No matching articles'
                : 'No articles yet'}
            </h3>
            <p className="mt-1 max-w-sm text-sm text-slate-500">
              {search || statusFilter !== 'all' || categoryFilter !== 'all'
                ? 'Try clearing your search or adjusting the active filters.'
                : 'Create your first article to publish pre-press guides for PressReadyArt.'}
            </p>
            <div className="mt-4 flex items-center gap-2">
              {(search || statusFilter !== 'all' || categoryFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setStatusFilter('all');
                    setCategoryFilter('all');
                  }}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Clear filters
                </button>
              )}
              <button
                type="button"
                onClick={openNewPost}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>New Article</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-3 pl-5 pr-3">Article</th>
                    <th className="py-3 px-3">URL Slug</th>
                    <th className="py-3 px-3">Category</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3">Last Updated</th>
                    <th className="py-3 pl-3 pr-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {paginatedPosts.map((post) => {
                    const isPublished = post.status === 'published';
                    const isBusy = statusBusyId === post.id;
                    return (
                      <tr key={post.id} className="hover:bg-slate-50/60 transition-colors">
                        <td className="py-3.5 pl-5 pr-3">
                          <div className="flex items-center gap-3 min-w-[240px] max-w-md">
                            <div className="h-11 w-16 shrink-0 overflow-hidden rounded-lg border border-slate-200/80 bg-slate-100">
                              {post.featured_image_url ? (
                                <img
                                  src={post.featured_image_url}
                                  alt={post.title}
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center text-slate-300">
                                  <FileText className="h-4 w-4" />
                                </div>
                              )}
                            </div>
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => openEditPost(post)}
                                className="font-semibold text-slate-900 hover:text-emerald-700 text-left truncate block max-w-[280px] cursor-pointer"
                              >
                                {post.title}
                              </button>
                              <p className="text-xs text-slate-500 truncate max-w-[280px]">
                                {post.excerpt || 'No excerpt yet'}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3.5 px-3 font-mono text-xs text-slate-600 whitespace-nowrap max-w-[200px] truncate">
                          /blog/{post.slug}
                        </td>
                        <td className="py-3.5 px-3 text-xs font-medium text-slate-700 whitespace-nowrap">
                          {post.category}
                        </td>
                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5 text-xs font-semibold">
                            {isPublished ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                <span className="text-emerald-700">Published</span>
                              </>
                            ) : (
                              <>
                                <FileText className="w-3.5 h-3.5 text-amber-600" />
                                <span className="text-amber-700">Draft</span>
                              </>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-3 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                          {dateLabel(post.updated_at)}
                        </td>
                        <td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setPreviewPost(post)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                              title="Preview article"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span className="hidden sm:inline">Preview</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditPost(post)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                              title="Edit article"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              <span>Edit</span>
                            </button>
                            {isPublished ? (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleTogglePublishStatus(post, false)}
                                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                              >
                                {isBusy ? 'Updating…' : 'Unpublish'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleTogglePublishStatus(post, true)}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
                              >
                                <Send className="h-3 w-3" />
                                <span>{isBusy ? 'Publishing…' : 'Publish'}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(post)}
                              aria-label={`Delete ${post.title}`}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                              title="Delete article"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            {filteredPosts.length > PAGE_SIZE && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
                <span className="tabular-nums">
                  Showing {(safePage - 1) * PAGE_SIZE + 1}–
                  {Math.min(safePage * PAGE_SIZE, filteredPosts.length)} of {filteredPosts.length}{' '}
                  articles
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Prev</span>
                  </button>
                  <span className="px-2 font-semibold text-slate-700 tabular-nums">
                    Page {safePage} of {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <p className="text-xs text-slate-400">
        Drafts are visible only to verified administrators. Only published articles are publicly readable under Supabase RLS.
      </p>

      {/* Safe Article Preview Modal */}
      {previewPost && (
        <div
          className="fixed inset-0 z-[65] flex items-center justify-center p-4 bg-black/35 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Article preview"
        >
          <div className="w-full max-w-3xl max-h-[88vh] bg-white border border-black/[0.08] rounded-2xl shadow-xl flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="font-semibold text-emerald-700">{previewPost.category}</span>
                  <span aria-hidden="true">·</span>
                  <span className="capitalize">{previewPost.status}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {estimateReadingTimeMinutes(previewPost.content_markdown)} min read
                  </span>
                </div>
                <p className="text-xs font-mono text-slate-400 truncate mt-0.5">
                  {computeCanonicalBlogUrl(previewPost.slug)}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const target = previewPost;
                    setPreviewPost(null);
                    openEditPost(target);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewPost(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                  aria-label="Close preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="overflow-y-auto p-6 space-y-5">
              <div className="space-y-2">
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                  {previewPost.title}
                </h2>
                {previewPost.excerpt && (
                  <p className="text-sm text-slate-600 leading-relaxed">{previewPost.excerpt}</p>
                )}
                {previewPost.tags.length > 0 && (
                  <p className="text-xs text-slate-500">
                    Tags: {previewPost.tags.join(' · ')}
                  </p>
                )}
              </div>

              {previewPost.featured_image_url && (
                <img
                  src={previewPost.featured_image_url}
                  alt={previewPost.title}
                  referrerPolicy="no-referrer"
                  className="aspect-video w-full rounded-xl border border-slate-200 object-cover"
                />
              )}

              <SafeMarkdownPreview markdown={previewPost.content_markdown} />
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete blog article?"
        description={
          deleteTarget
            ? `Permanently delete "${deleteTarget.title}" (/blog/${deleteTarget.slug})? This action cannot be undone.`
            : ''
        }
        confirmLabel="Delete Article"
        variant="danger"
        busy={deleting}
        onCancel={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
};

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  Columns,
  Edit3,
  Eye,
  FileText,
  Globe,
  Heading2,
  Heading3,
  Image as ImageIcon,
  ImagePlus,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Plus,
  Quote,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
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
import { insertConvertedPasteAtSelection } from '../lib/wordToMarkdown';
import { SafeMarkdownPreview } from './SafeMarkdownPreview';
import { ConfirmDialog } from './ConfirmDialog';

type EditorTabMode = 'write' | 'preview' | 'split';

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

  // Editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [slugTouched, setSlugTouched] = useState(false);
  const [seoTitleTouched, setSeoTitleTouched] = useState(false);
  const [editorMode, setEditorMode] = useState<EditorTabMode>('write');
  const [form, setForm] = useState<BlogPostFormInput>(EMPTY_FORM);

  // Inline link helper popover (avoids window.prompt inside iframe)
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('https://');
  const [linkError, setLinkError] = useState<string | null>(null);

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

  const contentRef = useRef<HTMLTextAreaElement | null>(null);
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

  const insertMarkdown = (prefix: string, suffix = '', placeholder = 'text') => {
    const textarea = contentRef.current;
    const start = textarea?.selectionStart ?? form.content_markdown.length;
    const end = textarea?.selectionEnd ?? start;
    const selected = form.content_markdown.slice(start, end);
    const inserted = prefix + (selected || placeholder) + suffix;
    const next =
      form.content_markdown.slice(0, start) + inserted + form.content_markdown.slice(end);
    updateForm('content_markdown', next);
    requestAnimationFrame(() => {
      textarea?.focus();
      const selStart = start + prefix.length;
      const selEnd = selStart + (selected || placeholder).length;
      textarea?.setSelectionRange(selStart, selEnd);
    });
  };

  const prefixMarkdownLines = (mode: 'bullet' | 'numbered' | 'quote' | 'h2' | 'h3') => {
    const textarea = contentRef.current;
    const start = textarea?.selectionStart ?? form.content_markdown.length;
    const end = textarea?.selectionEnd ?? start;
    const fallback =
      mode === 'h2'
        ? 'Section heading'
        : mode === 'h3'
        ? 'Subsection heading'
        : mode === 'quote'
        ? 'Quoted note'
        : 'List item';
    const selected = form.content_markdown.slice(start, end) || fallback;
    const lines = selected.split('\n');
    const inserted = lines
      .map((line, index) => {
        if (mode === 'numbered') return `${index + 1}. ${line}`;
        if (mode === 'bullet') return `- ${line}`;
        if (mode === 'quote') return `> ${line}`;
        if (mode === 'h2') return `## ${line}`;
        return `### ${line}`;
      })
      .join('\n');

    const needsLeadingNewline =
      start > 0 && form.content_markdown[start - 1] !== '\n' ? '\n' : '';
    const finalInsert = needsLeadingNewline + inserted;
    const next =
      form.content_markdown.slice(0, start) + finalInsert + form.content_markdown.slice(end);
    updateForm('content_markdown', next);
    requestAnimationFrame(() => {
      textarea?.focus();
      const cursor = start + finalInsert.length;
      textarea?.setSelectionRange(cursor, cursor);
    });
  };

  const openLinkPopover = () => {
    const textarea = contentRef.current;
    const start = textarea?.selectionStart ?? 0;
    const end = textarea?.selectionEnd ?? 0;
    const selected = form.content_markdown.slice(start, end).trim();
    setLinkLabel(selected || '');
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
    insertMarkdown(`[${cleanLabel}](`, ')', cleanUrl);
    setLinkPopoverOpen(false);
    setLinkError(null);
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

  const handleContentPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!preserveWordFormatting) return;
    const clipboardData = e.clipboardData;
    if (!clipboardData) return;

    const htmlClipboard = clipboardData.getData('text/html') || '';
    if (!htmlClipboard.trim()) return;

    const plainClipboard = clipboardData.getData('text/plain') || '';
    const textarea = e.currentTarget;
    const selectionStart = textarea.selectionStart ?? form.content_markdown.length;
    const selectionEnd = textarea.selectionEnd ?? selectionStart;

    const result = insertConvertedPasteAtSelection({
      currentValue: form.content_markdown,
      selectionStart,
      selectionEnd,
      htmlClipboard,
      plainClipboard,
      preserveWordFormatting,
    });

    if (!result.intercepted) return;

    e.preventDefault();

    // Try native execCommand('insertText') first so browser Undo/Redo works smoothly
    let appliedNatively = false;
    try {
      textarea.focus();
      textarea.setSelectionRange(selectionStart, selectionEnd);
      if (typeof document.execCommand === 'function') {
        appliedNatively = document.execCommand('insertText', false, result.insertedText);
      }
    } catch {
      appliedNatively = false;
    }

    if (appliedNatively && textarea.value === result.nextValue) {
      updateForm('content_markdown', textarea.value);
    } else {
      updateForm('content_markdown', result.nextValue);
    }

    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(result.nextCaretPos, result.nextCaretPos);
    });

    const summaryParts: string[] = [];
    if (result.stats.headings > 0) summaryParts.push(`${result.stats.headings} heading${result.stats.headings > 1 ? 's' : ''}`);
    if (result.stats.links > 0) summaryParts.push(`${result.stats.links} link${result.stats.links > 1 ? 's' : ''}`);
    if (result.stats.listItems > 0) summaryParts.push(`${result.stats.listItems} list item${result.stats.listItems > 1 ? 's' : ''}`);
    if (result.stats.tables > 0) summaryParts.push(`${result.stats.tables} table${result.stats.tables > 1 ? 's' : ''}`);

    const sourceLabel = result.isWordHtml ? 'Microsoft Word formatting' : 'Rich formatting';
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
  };

  const openNewPost = () => {
    setEditingId(null);
    setSlugTouched(false);
    setSeoTitleTouched(false);
    setEditorMode('write');
    setLinkPopoverOpen(false);
    setImagePreviewError(false);
    setUploadProgress(0);
    setUploadFileName('');
    initialFormRef.current = { ...EMPTY_FORM };
    setForm(EMPTY_FORM);
    setNotice(null);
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
    setEditorMode('write');
    setLinkPopoverOpen(false);
    setImagePreviewError(false);
    setUploadProgress(0);
    setUploadFileName('');
    initialFormRef.current = initialForm;
    setForm(initialForm);
    setNotice(null);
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
    const validation = validateBlogPostForm(form, {
      publish,
      existingPosts: posts,
      editingId,
    });

    if (!validation.valid) {
      setNotice({ type: 'error', text: validation.error });
      return;
    }

    await persistPostPayload(
      form,
      publish,
      publish
        ? 'Article "/blog/{slug}" published successfully.'
        : 'Draft saved successfully.'
    );
  };

  const handleBackFromEditor = async () => {
    if (saving || uploading) return;

    const currentExisting = editingId ? posts.find((p) => p.id === editingId) ?? null : null;
    const isDirty = hasUnsavedBlogFormChanges(form, initialFormRef.current);
    const hasContent = hasBlogDraftContent(form);

    // If creating a brand-new article or editing an existing draft with unsaved changes,
    // automatically persist the article into Drafts before returning to the articles table.
    const shouldAutoSaveDraft =
      isDirty &&
      hasContent &&
      (!currentExisting || currentExisting.status !== 'published');

    if (!shouldAutoSaveDraft) {
      setEditorOpen(false);
      return;
    }

    const draftForm = prepareAutoDraftFormInput(form, posts, editingId);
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

            {/* Markdown Content Editor + Safe Live Preview */}
            <div className="rounded-2xl border border-black/[0.06] bg-white p-5 shadow-[0_2px_8px_rgba(0,0,0,0.02)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div>
                  <label htmlFor="blog-content" className="text-xs font-semibold text-slate-800 block">
                    Article Content (Markdown) <span className="text-slate-400 font-normal">(required to publish)</span>
                  </label>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Safe Markdown formatting only. Raw HTML and scripts are automatically escaped.
                  </p>
                </div>

                <div
                  className="inline-flex items-center gap-1 rounded-xl bg-slate-100 p-1"
                  role="tablist"
                  aria-label="Editor view mode"
                >
                  {(
                    [
                      { id: 'write', label: 'Write', icon: Edit3 },
                      { id: 'split', label: 'Split', icon: Columns },
                      { id: 'preview', label: 'Preview', icon: Eye },
                    ] as const
                  ).map((mode) => {
                    const Icon = mode.icon;
                    const active = editorMode === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setEditorMode(mode.id)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                          active
                            ? 'bg-white text-slate-900 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{mode.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Formatting Toolbar */}
              {editorMode !== 'preview' && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div
                      className="flex flex-wrap items-center gap-1.5"
                      role="toolbar"
                      aria-label="Markdown formatting"
                    >
                      <button
                        type="button"
                        onClick={() => insertMarkdown('**', '**', 'bold text')}
                        className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title="Bold"
                      >
                        B
                      </button>
                      <button
                        type="button"
                        onClick={() => insertMarkdown('*', '*', 'italic text')}
                        className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs italic font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title="Italic"
                      >
                        I
                      </button>
                      <button
                        type="button"
                        onClick={() => prefixMarkdownLines('h2')}
                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title="Heading 2"
                      >
                        <Heading2 className="w-3.5 h-3.5" />
                        <span>H2</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => prefixMarkdownLines('h3')}
                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title="Heading 3"
                      >
                        <Heading3 className="w-3.5 h-3.5" />
                        <span>H3</span>
                      </button>
                      <button
                        type="button"
                        onClick={openLinkPopover}
                        className={`min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
                          linkPopoverOpen
                            ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                        title="Insert link"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>Link</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => prefixMarkdownLines('bullet')}
                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title="Bulleted list"
                      >
                        <List className="w-3.5 h-3.5" />
                        <span>Bullets</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => prefixMarkdownLines('numbered')}
                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title="Numbered list"
                      >
                        <ListOrdered className="w-3.5 h-3.5" />
                        <span>Numbered</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => prefixMarkdownLines('quote')}
                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title="Blockquote"
                      >
                        <Quote className="w-3.5 h-3.5" />
                        <span>Quote</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => insertMarkdown('`', '`', 'code')}
                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title="Inline code"
                      >
                        <Code2 className="w-3.5 h-3.5" />
                        <span>Code</span>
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
                          onClick={() => setLinkPopoverOpen(false)}
                          className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-200/60 cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={handleInsertLinkConfirm}
                          className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 cursor-pointer"
                        >
                          Insert Link
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Editor + Preview Panes */}
              <div
                className={
                  editorMode === 'split'
                    ? 'grid grid-cols-1 gap-4 lg:grid-cols-2'
                    : 'block'
                }
              >
                {editorMode !== 'preview' && (
                  <textarea
                    id="blog-content"
                    ref={contentRef}
                    className={`${inputClass} min-h-[440px] font-mono text-[13px] leading-6 resize-y`}
                    value={form.content_markdown}
                    onChange={(e) => updateForm('content_markdown', e.target.value)}
                    onPaste={handleContentPaste}
                    placeholder={`## Introduction\n\nWrite your article using Markdown or paste directly from Microsoft Word. Use the toolbar above for headings, lists, links, blockquotes, and inline code.`}
                  />
                )}

                {editorMode !== 'write' && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/40 p-5 min-h-[440px] max-h-[600px] overflow-y-auto">
                    {form.title.trim() && (
                      <div className="mb-5 pb-4 border-b border-slate-200/80 space-y-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className="font-semibold text-emerald-700">{form.category}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{readingMinutes} min read</span>
                        </div>
                        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                          {form.title}
                        </h1>
                        {form.excerpt.trim() && (
                          <p className="text-sm text-slate-600 leading-relaxed">{form.excerpt}</p>
                        )}
                        {form.featured_image_url && !imagePreviewError && (
                          <img
                            src={form.featured_image_url}
                            alt={form.title}
                            referrerPolicy="no-referrer"
                            className="mt-3 aspect-video w-full rounded-xl border border-slate-200 object-cover"
                          />
                        )}
                      </div>
                    )}
                    <SafeMarkdownPreview markdown={form.content_markdown} />
                  </div>
                )}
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

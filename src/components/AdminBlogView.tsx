import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, BookOpen, CheckCircle2, Edit3, FileText,
  ImagePlus, Loader2, Plus, Search, Send, Trash2, X,
} from 'lucide-react';
import { requireSupabase } from '../lib/supabase';
import type { Tables } from '../lib/supabase.types';

type BlogPost = Tables<'blog_posts'>;
type PostStatus = 'all' | 'draft' | 'published';

const slugify = (value: string) =>
  value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 180);

const dateLabel = (value: string) =>
  new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(value));

const inputClass = 'w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-emerald-500 focus:ring-3 focus:ring-emerald-500/10';
const labelClass = 'mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500';

export const AdminBlogView: React.FC = () => {
  const [posts, setPosts] = useState<BlogPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<PostStatus>('all');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [form, setForm] = useState({
    title: '', slug: '', excerpt: '', content_markdown: '', category: 'Prepress',
    tags: '', featured_image_url: '', seo_title: '', seo_description: '',
  });
  const contentRef = useRef<HTMLTextAreaElement | null>(null);

  const loadPosts = useCallback(async () => {
    setLoading(true);
    setNotice(null);
    try {
      const client = requireSupabase();
      const { data, error } = await client.from('blog_posts').select('*').order('updated_at', { ascending: false });
      if (error) throw error;
      setPosts(data ?? []);
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Could not load blog posts.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadPosts(); }, [loadPosts]);

  const filteredPosts = useMemo(() => posts.filter((post) => {
    const matchesStatus = statusFilter === 'all' || post.status === statusFilter;
    const query = search.trim().toLowerCase();
    const matchesSearch = !query || [post.title, post.slug, post.category, post.excerpt].some((value) => value.toLowerCase().includes(query));
    return matchesStatus && matchesSearch;
  }), [posts, search, statusFilter]);

  const counts = useMemo(() => ({
    all: posts.length,
    draft: posts.filter((post) => post.status === 'draft').length,
    published: posts.filter((post) => post.status === 'published').length,
  }), [posts]);

  const updateForm = (key: keyof typeof form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  const insertMarkdown = (prefix: string, suffix = '', placeholder = 'text') => {
    const textarea = contentRef.current;
    const start = textarea?.selectionStart ?? form.content_markdown.length;
    const end = textarea?.selectionEnd ?? start;
    const selected = form.content_markdown.slice(start, end);
    const inserted = prefix + (selected || placeholder) + suffix;
    const next = form.content_markdown.slice(0, start) + inserted + form.content_markdown.slice(end);
    updateForm('content_markdown', next);
    requestAnimationFrame(() => {
      textarea?.focus();
      const cursor = start + inserted.length;
      textarea?.setSelectionRange(cursor, cursor);
    });
  };

  const prefixMarkdownLines = (prefix: string) => {
    const textarea = contentRef.current;
    const start = textarea?.selectionStart ?? form.content_markdown.length;
    const end = textarea?.selectionEnd ?? start;
    const selected = form.content_markdown.slice(start, end) || 'List item';
    const inserted = selected.split('\n').map((line) => prefix + line).join('\n');
    const next = form.content_markdown.slice(0, start) + inserted + form.content_markdown.slice(end);
    updateForm('content_markdown', next);
    requestAnimationFrame(() => {
      textarea?.focus();
      const cursor = start + inserted.length;
      textarea?.setSelectionRange(cursor, cursor);
    });
  };

  const openNewPost = () => {
    setEditingId(null);
    setForm({ title: '', slug: '', excerpt: '', content_markdown: '', category: 'Prepress', tags: '', featured_image_url: '', seo_title: '', seo_description: '' });
    setNotice(null);
    setEditorOpen(true);
  };

  const openEditPost = (post: BlogPost) => {
    setEditingId(post.id);
    setForm({
      title: post.title, slug: post.slug, excerpt: post.excerpt,
      content_markdown: post.content_markdown, category: post.category,
      tags: post.tags.join(', '), featured_image_url: post.featured_image_url ?? '',
      seo_title: post.seo_title, seo_description: post.seo_description,
    });
    setNotice(null);
    setEditorOpen(true);
  };

  const uploadFeaturedImage = async (file?: File) => {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(file.type)) {
      setNotice({ type: 'error', text: 'Use a JPG, PNG, WebP or AVIF image.' });
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setNotice({ type: 'error', text: 'Image must be 10 MB or smaller.' });
      return;
    }
    setUploading(true);
    setNotice(null);
    try {
      const client = requireSupabase();
      const extension = file.name.split('.').pop()?.toLowerCase() || 'jpg';
      const path = `featured/${crypto.randomUUID()}.${extension}`;
      const { error } = await client.storage.from('blog-media').upload(path, file, { contentType: file.type, cacheControl: '31536000', upsert: false });
      if (error) throw error;
      const { data } = client.storage.from('blog-media').getPublicUrl(path);
      updateForm('featured_image_url', data.publicUrl);
      setNotice({ type: 'success', text: 'Featured image uploaded.' });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Image upload failed.' });
    } finally {
      setUploading(false);
    }
  };

  const savePost = async (publish: boolean) => {
    if (form.title.trim().length < 3 || !form.slug.trim()) {
      setNotice({ type: 'error', text: 'Add a title (at least 3 characters) and a valid URL slug.' });
      return;
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(form.slug)) {
      setNotice({ type: 'error', text: 'Slug must use lowercase letters, numbers and hyphens only.' });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const client = requireSupabase();
      const { data: { user } } = await client.auth.getUser();
      const existing = posts.find((post) => post.id === editingId);
      const payload = {
        title: form.title.trim(),
        slug: form.slug.trim(),
        excerpt: form.excerpt.trim(),
        content_markdown: form.content_markdown,
        category: form.category.trim() || 'Prepress',
        tags: form.tags.split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, 12),
        featured_image_url: form.featured_image_url.trim() || null,
        seo_title: form.seo_title.trim(),
        seo_description: form.seo_description.trim(),
        status: publish ? 'published' : 'draft',
        published_at: publish ? (existing?.published_at || new Date().toISOString()) : null,
        author_id: existing?.author_id || user?.id || null,
        updated_at: new Date().toISOString(),
      };
      const result = editingId
        ? await client.from('blog_posts').update(payload).eq('id', editingId)
        : await client.from('blog_posts').insert(payload);
      if (result.error) throw result.error;
      setEditorOpen(false);
      await loadPosts();
      setNotice({ type: 'success', text: publish ? 'Post published successfully.' : 'Draft saved successfully.' });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Could not save this post.' });
    } finally {
      setSaving(false);
    }
  };

  const deletePost = async (post: BlogPost) => {
    if (!window.confirm(`Delete “${post.title}”? This cannot be undone.`)) return;
    try {
      const { error } = await requireSupabase().from('blog_posts').delete().eq('id', post.id);
      if (error) throw error;
      setPosts((current) => current.filter((item) => item.id !== post.id));
      setNotice({ type: 'success', text: 'Post deleted.' });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Could not delete this post.' });
    }
  };

  const setStatus = async (post: BlogPost, publish: boolean) => {
    try {
      const { error } = await requireSupabase().from('blog_posts').update({
        status: publish ? 'published' : 'draft',
        published_at: publish ? (post.published_at || new Date().toISOString()) : null,
        updated_at: new Date().toISOString(),
      }).eq('id', post.id);
      if (error) throw error;
      await loadPosts();
      setNotice({ type: 'success', text: publish ? 'Post published.' : 'Post moved to drafts.' });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Status update failed.' });
    }
  };

  if (editorOpen) {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button onClick={() => setEditorOpen(false)} className="rounded-xl border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-50"><ArrowLeft className="h-4 w-4" /></button>
            <div><p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">Blog Management</p><h2 className="text-xl font-bold text-slate-900">{editingId ? 'Edit article' : 'Create article'}</h2></div>
          </div>
          <div className="flex gap-2">
            <button disabled={saving || uploading} onClick={() => void savePost(false)} className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Save Draft</button>
            <button disabled={saving || uploading} onClick={() => void savePost(true)} className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50">{saving && <Loader2 className="h-4 w-4 animate-spin" />} Publish</button>
          </div>
        </div>

        {notice && <div className={`rounded-xl border px-4 py-3 text-sm ${notice.type === 'error' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>{notice.text}</div>}

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div><label className={labelClass}>Article title</label><input className={inputClass} value={form.title} maxLength={180} onChange={(e) => { const title = e.target.value; setForm((v) => ({ ...v, title, slug: editingId ? v.slug : slugify(title), seo_title: v.seo_title || title })); }} placeholder="e.g. How to Prepare Artwork for Flexographic Printing" /></div>
            <div><label className={labelClass}>URL slug</label><input className={inputClass} value={form.slug} onChange={(e) => updateForm('slug', slugify(e.target.value))} placeholder="article-url-slug" /><p className="mt-1 text-xs text-slate-400">/blog/{form.slug || 'your-article-slug'}</p></div>
            <div><label className={labelClass}>Short excerpt</label><textarea className={inputClass} rows={2} maxLength={320} value={form.excerpt} onChange={(e) => updateForm('excerpt', e.target.value)} placeholder="A concise summary for blog cards and search previews." /><p className="mt-1 text-right text-xs text-slate-400">{form.excerpt.length}/320</p></div>
            <div>
              <label className={labelClass}>Article content</label>
              <div className="mb-2 flex flex-wrap gap-1.5" role="toolbar" aria-label="Article formatting">
                <button type="button" onClick={() => insertMarkdown('**', '**', 'bold text')} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50" title="Bold">B</button>
                <button type="button" onClick={() => insertMarkdown('*', '*', 'italic text')} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs italic text-slate-700 hover:bg-slate-50" title="Italic">I</button>
                <button type="button" onClick={() => insertMarkdown('## ', '', 'Section heading')} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50" title="Heading">H2</button>
                <button type="button" onClick={() => insertMarkdown('[', '](https://)', 'link text')} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50" title="Link">Link</button>
                <button type="button" onClick={() => prefixMarkdownLines('- ')} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50" title="Bulleted list">• List</button>
                <button type="button" onClick={() => prefixMarkdownLines('1. ')} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50" title="Numbered list">1. List</button>
                <button type="button" onClick={() => prefixMarkdownLines('> ')} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50" title="Quote">Quote</button>
                <button type="button" onClick={() => insertMarkdown('`', '`', 'code')} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50" title="Inline code">`code`</button>
              </div>
              <textarea ref={contentRef} className={inputClass + ' min-h-[420px] font-mono text-[13px] leading-6'} value={form.content_markdown} onChange={(e) => updateForm('content_markdown', e.target.value)} placeholder={'# Main heading\\n\\nWrite your article here. Use the toolbar for headings, lists, links and emphasis.'} />
              <p className="mt-1 text-xs text-slate-400">Content is stored as Markdown and safely rendered on published article pages. Raw HTML is not supported.</p>
            </div>
          </div>

          <aside className="space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="mb-3 text-sm font-bold text-slate-900">Publishing details</h3>
              <div className="space-y-3">
                <div><label className={labelClass}>Category</label><select className={inputClass} value={form.category} onChange={(e) => updateForm('category', e.target.value)}>{['Prepress','Packaging','Vector Art','Color Separation','Screen Printing','DTF Printing','Print Production'].map((v) => <option key={v}>{v}</option>)}</select></div>
                <div><label className={labelClass}>Tags</label><input className={inputClass} value={form.tags} onChange={(e) => updateForm('tags', e.target.value)} placeholder="dieline, prepress, packaging" /><p className="mt-1 text-xs text-slate-400">Comma-separated, up to 12 tags.</p></div>
                <div><label className={labelClass}>Featured image</label><label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-4 text-sm font-medium text-slate-600 hover:border-emerald-400 hover:bg-emerald-50">{uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}{uploading ? 'Uploading…' : 'Upload image'}<input type="file" accept="image/jpeg,image/png,image/webp,image/avif" className="hidden" disabled={uploading} onChange={(e) => void uploadFeaturedImage(e.target.files?.[0])} /></label>{form.featured_image_url && <div className="mt-3"><img src={form.featured_image_url} alt="Featured article" className="aspect-video w-full rounded-lg border border-slate-200 object-cover" /><button onClick={() => updateForm('featured_image_url', '')} className="mt-2 text-xs font-semibold text-rose-600">Remove image</button></div>}</div>
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="mb-3 text-sm font-bold text-slate-900">Search appearance</h3>
              <div className="space-y-3">
                <div><label className={labelClass}>SEO title</label><input className={inputClass} maxLength={70} value={form.seo_title} onChange={(e) => updateForm('seo_title', e.target.value)} placeholder="SEO title (up to 70 characters)" /><p className="mt-1 text-right text-xs text-slate-400">{form.seo_title.length}/70</p></div>
                <div><label className={labelClass}>Meta description</label><textarea className={inputClass} rows={3} maxLength={170} value={form.seo_description} onChange={(e) => updateForm('seo_description', e.target.value)} placeholder="Describe the article clearly for searchers." /><p className="mt-1 text-right text-xs text-slate-400">{form.seo_description.length}/170</p></div>
              </div>
            </div>
          </aside>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">Content workspace</p><h2 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">Blog Management</h2><p className="mt-1 text-sm text-slate-500">Create, edit and publish technical articles for PressReadyArt.</p></div>
        <button onClick={openNewPost} className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700"><Plus className="h-4 w-4" /> New Article</button>
      </div>

      {notice && <div className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${notice.type === 'error' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}><span>{notice.text}</span><button onClick={() => setNotice(null)} aria-label="Dismiss"><X className="h-4 w-4" /></button></div>}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[{key:'all',label:'All articles',value:counts.all,icon:BookOpen},{key:'published',label:'Published',value:counts.published,icon:CheckCircle2},{key:'draft',label:'Drafts',value:counts.draft,icon:FileText}].map((item) => { const Icon = item.icon; return <div key={item.key} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><div className="flex items-center justify-between"><span className="text-xs font-semibold text-slate-500">{item.label}</span><Icon className="h-4 w-4 text-emerald-600" /></div><p className="mt-2 text-2xl font-bold text-slate-900">{item.value}</p></div>; })}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-sm"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input className={inputClass + ' pl-9'} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search articles…" /></div>
        <div className="flex gap-1 rounded-xl bg-slate-100 p-1">{(['all','published','draft'] as PostStatus[]).map((status) => <button key={status} onClick={() => setStatusFilter(status)} className={`rounded-lg px-3 py-2 text-xs font-semibold capitalize transition ${statusFilter === status ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}>{status}</button>)}</div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {loading ? <div className="flex items-center justify-center gap-2 p-12 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading articles…</div> : filteredPosts.length === 0 ? <div className="flex flex-col items-center px-6 py-14 text-center"><div className="mb-3 rounded-2xl bg-emerald-50 p-3 text-emerald-700"><BookOpen className="h-6 w-6" /></div><h3 className="font-semibold text-slate-900">{search || statusFilter !== 'all' ? 'No matching articles' : 'No articles yet'}</h3><p className="mt-1 max-w-sm text-sm text-slate-500">Create your first technical article to start building the PressReadyArt resource library.</p><button onClick={openNewPost} className="mt-4 inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"><Plus className="h-4 w-4" /> Create first article</button></div> : <div className="divide-y divide-slate-100">{filteredPosts.map((post) => <article key={post.id} className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-5"><div className="h-20 w-full shrink-0 overflow-hidden rounded-xl bg-slate-100 sm:w-32">{post.featured_image_url ? <img src={post.featured_image_url} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-slate-300"><FileText className="h-7 w-7" /></div>}</div><div className="min-w-0 flex-1"><div className="mb-1 flex flex-wrap items-center gap-2"><span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ${post.status === 'published' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{post.status}</span><span className="text-xs text-slate-400">{post.category}</span><span className="text-xs text-slate-400">Updated {dateLabel(post.updated_at)}</span></div><h3 className="truncate text-sm font-bold text-slate-900">{post.title}</h3><p className="mt-1 truncate text-xs text-slate-500">/blog/{post.slug}</p></div><div className="flex shrink-0 items-center gap-2"><button onClick={() => openEditPost(post)} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"><Edit3 className="h-3.5 w-3.5" /> Edit</button>{post.status === 'draft' ? <button onClick={() => void setStatus(post, true)} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700"><Send className="h-3.5 w-3.5" /> Publish</button> : <button onClick={() => void setStatus(post, false)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">Unpublish</button>}<button onClick={() => void deletePost(post)} aria-label={`Delete ${post.title}`} className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button></div></article>)}</div>}
      </div>
      <p className="text-xs text-slate-400">Drafts are private to verified admins. Only published articles are readable publicly through the blog API.</p>
    </div>
  );
};

-- Additive Blog CMS schema for the Admin Panel.
-- Isolated from existing briefs, orders, client portal and authentication workflows.

create table if not exists public.blog_posts (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 3 and 180),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  excerpt text not null default '' check (char_length(excerpt) <= 320),
  content_markdown text not null default '',
  featured_image_url text,
  category text not null default 'Prepress',
  tags text[] not null default '{}',
  seo_title text not null default '' check (char_length(seo_title) <= 70),
  seo_description text not null default '' check (char_length(seo_description) <= 170),
  status text not null default 'draft' check (status in ('draft', 'published')),
  author_id uuid references auth.users(id) on delete set null,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists blog_posts_status_published_at_idx
  on public.blog_posts (status, published_at desc);
create index if not exists blog_posts_category_idx
  on public.blog_posts (category);

alter table public.blog_posts enable row level security;

revoke all on table public.blog_posts from anon, authenticated;
grant select on table public.blog_posts to anon, authenticated;
grant insert, update, delete on table public.blog_posts to authenticated;

drop policy if exists "Public can read published blog posts" on public.blog_posts;
create policy "Public can read published blog posts"
  on public.blog_posts for select
  to anon, authenticated
  using (status = 'published' and published_at is not null and published_at <= now());

drop policy if exists "Verified admins can read all blog posts" on public.blog_posts;
create policy "Verified admins can read all blog posts"
  on public.blog_posts for select
  to authenticated
  using (public.is_admin());

drop policy if exists "Verified admins can create blog posts" on public.blog_posts;
create policy "Verified admins can create blog posts"
  on public.blog_posts for insert
  to authenticated
  with check (public.is_admin() and (author_id is null or author_id = auth.uid()));

drop policy if exists "Verified admins can update blog posts" on public.blog_posts;
create policy "Verified admins can update blog posts"
  on public.blog_posts for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Verified admins can delete blog posts" on public.blog_posts;
create policy "Verified admins can delete blog posts"
  on public.blog_posts for delete
  to authenticated
  using (public.is_admin());

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('blog-media', 'blog-media', true, 10485760, array['image/jpeg','image/png','image/webp','image/avif'])
on conflict (id) do nothing;

drop policy if exists "Public can view blog media" on storage.objects;
create policy "Public can view blog media"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'blog-media');

drop policy if exists "Verified admins can upload blog media" on storage.objects;
create policy "Verified admins can upload blog media"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'blog-media' and public.is_admin());

drop policy if exists "Verified admins can update blog media" on storage.objects;
create policy "Verified admins can update blog media"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'blog-media' and public.is_admin())
  with check (bucket_id = 'blog-media' and public.is_admin());

drop policy if exists "Verified admins can delete blog media" on storage.objects;
create policy "Verified admins can delete blog media"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'blog-media' and public.is_admin());

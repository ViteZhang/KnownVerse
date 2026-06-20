-- 我的页二级页：帮助与反馈。用户反馈落库。
-- 反馈量低频，前端直接 insert；普通用户只能插入自己的反馈，不开放 select。

create table if not exists public.feedback (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null,
  content     text not null,
  contact     text,
  app_version text,
  platform    text,
  created_at  timestamptz not null default now()
);

alter table public.feedback enable row level security;

create policy "feedback_insert_own" on public.feedback
  for insert with check (auth.uid() = user_id);

create index if not exists feedback_created_at_idx
  on public.feedback (created_at desc);

create index if not exists feedback_user_id_created_at_idx
  on public.feedback (user_id, created_at desc);

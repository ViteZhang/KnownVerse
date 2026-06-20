-- 第二优先(二)· S1:档案动态层回流 — 事件底账幂等支撑。
--
-- learning_events 已是线上表(id/user_id/space_id/type/payload/created_at),
-- 本迁移只做两件「只增不改」的事:
--   1) 加 processed 标志位:归纳任务(summarize_profile)消费事件后置 true,
--      保证「按事件去重、重复触发不重复写 dynamic」的幂等(规范 §8 / 施工 §2.3)。
--   2) 加查询索引:供归纳任务高效拉取「某 space 未处理事件」。
--
-- 应用方式:在 Supabase SQL Editor 执行一次即可(幂等,可重复执行)。

alter table public.learning_events
  add column if not exists processed boolean not null default false;

-- 归纳任务热路径:where space_id = ? and processed = false order by created_at
create index if not exists learning_events_unprocessed
  on public.learning_events (space_id, processed, created_at);

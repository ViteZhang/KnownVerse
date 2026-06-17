-- 迭代 §5 用户记忆模块:跨空间的「用户级记忆」。
-- 记录关于「这个人」的稳定属性(职业/背景/通用偏好/备注),
-- 与单空间的 space_profiles(关于某个学习目标)区分。
--
-- 应用方式:在 Supabase SQL Editor 执行本文件一次即可(幂等)。
alter table public.app_users
  add column if not exists memory jsonb not null default '{}'::jsonb;

-- memory 建议结构(可迭代):
-- {
--   "background": "8 年互联网产品经理,CS 背景",
--   "profession": "产品经理",
--   "general_preferences": { "style": ["案例驱动"], "avoid": ["纯理论堆砌"] },
--   "language": "zh",
--   "notes": ["偏好用已有工作经验类比"]
-- }
--
-- RLS:app_users 已有「owner 可读写自己行」的策略,memory 列随之可由本人增删改查。
-- Edge Function 用 service-role 读写,绕过 RLS,统一在函数内组装注入。

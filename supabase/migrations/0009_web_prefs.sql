-- 网页版 Phase 2 §5：阅读偏好随账号存储（唯一后端触碰）。
-- 仅新增一个可空列，不改现有列、不影响 App、不需新 RLS 策略
--（app_users 已按自有行约束）。存 {fontSize, width, lineHeight}。
alter table public.app_users
  add column if not exists web_prefs jsonb;

-- 放宽 learning_type 约束到四类学习类型。
--
-- 背景:spaces / space_profiles 的 learning_type CHECK 约束是建库初期(早于
-- 0001)在线上直接建的,当时只覆盖创始人最初的两个用例
-- (knowledge_career 职业型、skill_practice 技能练习型)。
-- 但 0002_prompt_templates.sql 已为四类补齐 gen_path/gen_unit 模板,
-- ai-task 的 DEFAULT_TEMPLATES 也含四类,App 与网页端的确认页均提供四类选择。
-- 用户新建「应试型」/「思辨阅读型」空间时,旧约束会以
-- spaces_learning_type_check 拒绝落库。此迁移把两处约束对齐到四类。
--
-- 既有行仅为 knowledge_career/skill_practice,均在新集合内,ADD 校验不会失败。

alter table public.spaces
  drop constraint if exists spaces_learning_type_check;
alter table public.spaces
  add constraint spaces_learning_type_check
  check (learning_type in (
    'knowledge_career', 'skill_practice', 'exam', 'reading_reflection'
  ));

alter table public.space_profiles
  drop constraint if exists space_profiles_learning_type_check;
alter table public.space_profiles
  add constraint space_profiles_learning_type_check
  check (learning_type in (
    'knowledge_career', 'skill_practice', 'exam', 'reading_reflection'
  ));

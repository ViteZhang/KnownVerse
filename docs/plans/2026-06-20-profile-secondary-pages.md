# 「我的」页三个二级页 Implementation Plan

> **For Hermes:** 先按本计划确认范围；确认后再实现。实现时逐切片提交，每片完成后跑 lint / tsc。

**Goal:** 把「我的」页里的「通用设置 / 关于知识宇宙 / 帮助与反馈」从占位变成可点击、有内容、可返回的二级页，并支持反馈写入 Supabase。

**Architecture:** 当前项目的「我的」页不是 React Navigation stack，而是 `src/components/profile-view.tsx` 内的全屏 Modal；已有「关于我」二级页也是独立 Modal 组件 `AboutMeView`。为避免重构首页/导航，本批沿用现有架构：在 ProfileView 内管理 3 个二级页 Modal 状态，分别新增三个组件。反馈落库通过前端 Supabase client 直接 insert 到 `feedback` 表，不新增 Edge Function。

**Tech Stack:** Expo 56 + React Native 0.85 + TypeScript + Supabase JS + expo-constants。

**Source Spec:** `/Volumes/Files/workspace/LearnPath/docs/施工提示词_我的页二级页_设置关于帮助反馈_App版.md`

**Important Scope Rules:**
- 不动学习 / AI / 路径 / 单元生成逻辑。
- 不做推送提醒、阅读字号全局设置、后台反馈管理、多语言、主题切换。
- 不把 ProfileView 改成全局 navigation stack，除非后续董事长明确要求；本批优先保持现有 Modal 架构稳定。

---

## Current Code Findings

- 我的页入口：`src/components/profile-view.tsx`
- 现有二级页样例：`src/components/about-me-view.tsx`
- 首页挂载我的页：`src/app/index.tsx` 第 193 行附近
- 现有账号信息来源：`supabase.auth.getSession()`
- 邀请码信息来源：`src/lib/invites.ts` 的 `fetchMyInvites()`
- RLS 插入用户 ID 模式可参考：
  - `src/lib/questions.ts`
  - `src/lib/events.ts`
- 施工文档当前是未跟踪文件，需要纳入 git：`docs/施工提示词_我的页二级页_设置关于帮助反馈_App版.md`

---

## Task 1: 新建反馈表迁移文件

**Objective:** 增加 `feedback` 表，支持用户提交反馈并按本人 user_id 做 insert RLS。

**Files:**
- Create: `supabase/migrations/0004_feedback.sql`

**Implementation:**

```sql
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
```

**Verification:**

Run:

```bash
npm run lint
npx tsc --noEmit
```

Expected:
- both pass.

**Commit:**

```bash
git add supabase/migrations/0004_feedback.sql
git commit -m "feat(feedback): add feedback table migration"
```

---

## Task 2: 新建反馈提交 lib

**Objective:** 封装提交反馈的 Supabase insert 逻辑，自动附带 `user_id / app_version / platform`。

**Files:**
- Create: `src/lib/feedback.ts`

**Implementation:**

```ts
import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { supabase } from '@/lib/supabase';

export type SubmitFeedbackInput = {
  content: string;
  contact?: string;
};

export type SubmitFeedbackResult = {
  ok: boolean;
  error: string | null;
};

export async function submitFeedback(
  input: SubmitFeedbackInput,
): Promise<SubmitFeedbackResult> {
  const content = input.content.trim();
  const contact = input.contact?.trim() || null;

  if (!content) return { ok: false, error: '请先写下你的反馈' };

  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session?.user) return { ok: false, error: '请先登录后再提交反馈' };

  const { error } = await supabase.from('feedback').insert({
    user_id: session.user.id,
    content,
    contact,
    app_version: Constants.expoConfig?.version ?? null,
    platform: Platform.OS,
  });

  if (error) {
    console.warn('[feedback] submit failed', error);
    return { ok: false, error: '提交失败，请稍后再试' };
  }

  return { ok: true, error: null };
}
```

**Verification:**

Run:

```bash
npx tsc --noEmit
```

Expected:
- no TypeScript errors.

**Commit:**

```bash
git add src/lib/feedback.ts
git commit -m "feat(feedback): add submit helper"
```

---

## Task 3: 新建通用二级页基础组件模式

**Objective:** 先做最小可打开/可关闭的三页 Modal 壳，复用 AboutMeView 的视觉结构。

**Files:**
- Create: `src/components/general-settings-view.tsx`
- Create: `src/components/about-app-view.tsx`
- Create: `src/components/help-feedback-view.tsx`
- Modify: `src/components/profile-view.tsx`

**Implementation Outline:**

1. 每个组件都导出：

```ts
export function XxxView({ visible, onClose }: { visible: boolean; onClose: () => void })
```

2. 每页使用：
- `Modal visible={visible} animationType="slide" onRequestClose={onClose}`
- `useSafeAreaInsets()`
- 顶栏左标题，右侧「关闭」
- 根背景 `#FBFAF8`
- 卡片 `#FFFFFF`、边框 `#E7E4DD`、圆角 16

3. `profile-view.tsx` 增加状态：

```ts
const [generalSettingsOpen, setGeneralSettingsOpen] = useState(false);
const [aboutAppOpen, setAboutAppOpen] = useState(false);
const [helpFeedbackOpen, setHelpFeedbackOpen] = useState(false);
```

4. 将当前不可点击的 `SETTINGS.map` 改成 Pressable，根据 key 打开对应页面。

5. 挂载三个二级页组件，和 `AboutMeView` 同级。

**Verification:**

Run:

```bash
npm run lint
npx tsc --noEmit
```

Manual check:
- 打开「我的」页。
- 点击「通用设置 / 关于知识宇宙 / 帮助与反馈」均能打开空页。
- 点击「关闭」能返回我的页。
- 「关于我」仍能打开。
- 「退出登录」仍在原位。

**Commit:**

```bash
git add src/components/general-settings-view.tsx src/components/about-app-view.tsx src/components/help-feedback-view.tsx src/components/profile-view.tsx
git commit -m "feat(profile): wire secondary profile pages"
```

---

## Task 4: 实现「关于知识宇宙」内容页

**Objective:** 按施工文档填充关于页静态内容，显示版本号和内测标识。

**Files:**
- Modify: `src/components/about-app-view.tsx`

**Content Requirements:**

- 顶部 wordmark：「知识宇宙」
- 版本号：`Constants.expoConfig?.version ?? '1.0.0'`
- badge：「内测版」
- 一句话定位：
  - `把和 AI 的对话式学习，变成结构化、可沉淀的个人学习空间。`
- 理念文案：
  - `知识宇宙不是又一个聊天框。每一个学习目标都是一个独立的「学习空间」——有你的学习档案、有结构化的学习路径、有你在阅读现场随手问 AI 沉淀下来的问答。AI 带着「它对你的了解」回答，而不是给所有人同一个泛泛的答案。`
- 用户协议 / 隐私政策占位卡：
  - 标题：`用户协议与隐私政策`
  - 内容：`内测期暂以本说明为准。正式分发前会补充可访问的用户协议与隐私政策链接。`
  - 提醒：`上架前必须准备隐私政策 URL。`

**Verification:**

Run:

```bash
npm run lint
npx tsc --noEmit
```

Manual check:
- 关于页显示 app 版本号。
- 文案没有「学径」残留。

**Commit:**

```bash
git add src/components/about-app-view.tsx
git commit -m "feat(profile): add about knowledge universe page"
```

---

## Task 5: 实现「通用设置」内容页

**Objective:** 按内测期最小范围展示账号信息和学习提醒占位，不硬塞功能。

**Files:**
- Modify: `src/components/general-settings-view.tsx`

**Data Requirements:**

- 页面打开时通过 `supabase.auth.getSession()` 读取：
  - email
  - user id
- 展示：
  - 账号：email，没有则显示 `未登录`
  - 身份：`内测用户`
  - 邀请码状态：可用已有 `fetchMyInvites()` 读取 `remaining`，显示 `剩余 X 个邀请名额`
  - 学习提醒：`即将上线`，禁用占位
  - 阅读字号：不做，仅显示 `下批考虑` 或不展示；建议不展示，避免用户以为已支持。

**Implementation Notes:**

- 避免 React 19 `set-state-in-effect` 问题，参考 AboutMeView：

```ts
useEffect(() => {
  if (!visible) return;
  let active = true;
  void Promise.resolve().then(async () => {
    // load session / invites
    if (!active) return;
    // set state
  });
  return () => {
    active = false;
  };
}, [visible]);
```

**Verification:**

Run:

```bash
npm run lint
npx tsc --noEmit
```

Manual check:
- 通用设置能显示当前登录邮箱。
- 学习提醒明确 disabled / 即将上线。
- 不影响我的页邀请卡片展示。

**Commit:**

```bash
git add src/components/general-settings-view.tsx
git commit -m "feat(profile): add general settings page"
```

---

## Task 6: 实现「帮助与反馈」FAQ 静态区

**Objective:** 先完成帮助 FAQ 展示，不接提交。

**Files:**
- Modify: `src/components/help-feedback-view.tsx`

**FAQ Content:**

1. 怎么开始？
   - `首页点「＋ 新建学习空间」，告诉 AI 你想学什么，它会访谈你并生成学习路径。`
2. 怎么问 AI？
   - 当前产品不是自由选词，所以用施工文档的备选：`在单元正文里点中段落或长按句子问 AI，回答会结合你的学习档案。`
3. 学过的还能复习吗？
   - `能。已完成的空间不会消失，任意学过的单元都能重新打开阅读。`
4. 空间能删吗？
   - `能。进空间路径页右上「⋯」→ 删除空间。删除后不可恢复。`
5. 名额上限？
   - `内测期每人最多 3 个学习空间。`

**Verification:**

Run:

```bash
npm run lint
npx tsc --noEmit
```

Manual check:
- 帮助页 FAQ 展示清晰。
- 文案与当前交互一致，没有写“长按选中任意文字”。

**Commit:**

```bash
git add src/components/help-feedback-view.tsx
git commit -m "feat(profile): add help faq"
```

---

## Task 7: 实现「帮助与反馈」提交表单

**Objective:** 增加反馈输入、联系方式输入、提交状态、成功/失败提示。

**Files:**
- Modify: `src/components/help-feedback-view.tsx`
- Use: `src/lib/feedback.ts`

**Implementation Requirements:**

- 输入框 1：多行「你的反馈」
- 输入框 2：单行「联系方式（可选）」
- 提交按钮：
  - content 为空时 disabled 或点击提示 `请先写下你的反馈`
  - submitting 时显示 `提交中…`
- 成功：
  - 清空 content/contact
  - 显示 `已收到，谢谢！`
- 失败：
  - 显示 lib 返回的错误文案
- iOS 键盘避让：用 `KeyboardAvoidingView` 包住页面。

**Verification:**

Run:

```bash
npm run lint
npx tsc --noEmit
```

Manual check:
- 空反馈不能提交。
- 输入反馈后按钮可点。
- 如果本地尚未跑 0004，提交会失败但有错误提示；跑完迁移后应成功并清空。

**Commit:**

```bash
git add src/components/help-feedback-view.tsx
git commit -m "feat(feedback): add feedback form"
```

---

## Task 8: 更新项目进度文档

**Objective:** 把本批「我的页二级页」计划和执行结果写入项目锚点文档，便于后续会话接续。

**Files:**
- Modify: `docs/项目进度与决策纪要_知识宇宙.md`
- Add to git: `docs/施工提示词_我的页二级页_设置关于帮助反馈_App版.md`

**Content to Add:**

在当前迭代 / 第二优先后新增小节：

```md
## 七·补三、我的页二级页：设置 / 关于 / 帮助反馈

按《施工提示词_我的页二级页_设置关于帮助反馈_App版》补齐 Step 4 留尾：通用设置、关于知识宇宙、帮助与反馈。范围为纯前端 + feedback 表，不动学习 / AI / 路径逻辑。

已完成：
- 通用设置：账号只读展示、学习提醒即将上线。
- 关于知识宇宙：版本号、内测标识、产品理念、协议/隐私占位提醒。
- 帮助与反馈：FAQ + 反馈表单，反馈写入 Supabase feedback 表。

部署/验收：
- Supabase SQL Editor 跑 `supabase/migrations/0004_feedback.sql`。
- 真机从「我的」进入三页，提交反馈后在 feedback 表确认新增记录。
```

如果执行时尚未完成，则把“已完成”改成“计划”。

**Verification:**

Run:

```bash
npm run lint
npx tsc --noEmit
git status --short
```

**Commit:**

```bash
git add docs/项目进度与决策纪要_知识宇宙.md docs/施工提示词_我的页二级页_设置关于帮助反馈_App版.md
git commit -m "docs: record profile secondary pages work"
```

---

## Task 9: 最终验证与提交到主分支

**Objective:** 完成本批开发后统一验证并推送 main。

**Commands:**

```bash
npm run lint
npx tsc --noEmit
git status --short --branch
git log --oneline --decorate origin/main..HEAD
git push origin main
git rev-parse HEAD && git rev-parse origin/main
git log -1 --oneline --decorate
```

**Expected:**
- lint pass
- tsc pass
- push 成功
- HEAD 与 origin/main 一致

**Post-deploy Manual Acceptance:**

1. Supabase SQL Editor 执行：

```sql
select exists (
  select 1
  from information_schema.tables
  where table_schema = 'public'
    and table_name = 'feedback'
) as feedback_table_exists;
```

2. 真机验收：
- 我的页三项都能点开、关闭返回。
- 关于页显示正确版本号，无「学径」残留。
- 通用设置显示账号，只读；学习提醒为即将上线。
- 帮助 FAQ 展示正常。
- 提交反馈后 Supabase `feedback` 表新增一行，含 `app_version / platform / user_id`。
- 退出登录、关于我、邀请好友不受影响。

---

## Confirmation Needed Before Development

请董事长确认两点后我再开始开发：

1. 二级页实现方式：是否同意沿用现有 ProfileView 内的全屏 Modal 架构，而不是重构成 React Navigation stack？
2. 反馈落库：是否确认新增 `feedback` 表，并由前端直接 insert？

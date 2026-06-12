# 开发起步说明 · 给 Claude Code 的开工书 V1

> 项目:学径(LearnPath)· 工作代号
> 读者:创始人(单人 vibe coding,使用 Claude Code)
> 配套:本文是"怎么搭、什么顺序";UI 以《学径 App 交互原型》为准;逻辑/数据/AI 以四份规格文档为准
> 关联文档:《产品方案 V1.1》《入学访谈提示词系统设计》《档案数据结构定义 V1.1》《学习类型内容模板规范 V1.1》《内测准入与成本控制方案 V1》
> 版本:V1 · 2026-06

---

## 0. 怎么用这份文档(先读这段)

你在单人 vibe coding。你比绝大多数 vibe coder 强的地方在于:**你手里有完整的规格**。所以铁律是——**每开一个功能,先把对应那份文档的相关章节贴给 Claude Code,再让它写**,不要凭口头描述。

三个"真理来源",分工明确:
- **交互原型(HTML)** = UI 与交互的样子(布局、流程、状态)的基准
- **四份规格文档** = 数据结构、AI 提示词、内容模板、产品逻辑的基准
- **本开工书** = 技术栈、数据模型落地、Edge Function、开工顺序

工作纪律(单人必须守住):
1. **垂直切片**:一次只做一个能自测的小功能,做完自己点一遍,再下一个。别让 Claude Code 一次生成一大坨没验证的东西。
2. **频繁提交/快照**:vibe coding 会回退、会越改越乱,随时要能回到上一个能用的版本(git commit 或 Claude Code 的检查点)。
3. **密钥只在服务端**:所有 OpenAI 调用走 Supabase Edge Function,key 存 Edge Function 的 secrets,**客户端代码里不能出现任何密钥**。
4. **范围纪律**:开工书里没排进当前步的东西,一律进 backlog,不要顺手做。

---

## 1. 技术栈(已锁定)

| 层 | 选型 | 说明 |
|---|---|---|
| 前端/App | **React Native + Expo** | 一套代码出 iOS/Android,vibe coding 友好 |
| 构建/分发 | **EAS(Expo Application Services)** | 云端构建,免本地 Xcode/Android Studio 深配置;内测用内部分发 / TestFlight |
| 后端 | **Supabase** | Auth + Postgres + Storage + Edge Functions 一站式,免自建服务器 |
| 数据库 | **Postgres(Supabase 内置)** | 结构化表 + JSONB 灵活字段;多用户隔离用 **RLS** |
| AI 调用 | **OpenAI,经 Supabase Edge Function 代理** | key 在 Edge Function secrets;封装在 `callLLM()` 适配层后 |
| 导航 | Expo Router(推荐)或 React Navigation | 与原型的页面结构对齐 |

**关于栈的地域提醒(不用现在处理):** 这套是海外托管(Supabase + OpenAI),适合单人快速开发、验证假设。若日后面向大陆放量,后端与模型都需迁移——所以 AI 调用务必封在 `callLLM()` 适配层后(见 §4.3),迁的时候只改这一层。

---

## 2. 系统架构(一张图)

```
┌─────────────────────────┐
│  React Native App (Expo)│   ← UI 以交互原型为准
│  · 阅读/路径/访谈/我的  │
└───────────┬─────────────┘
            │ Supabase JS Client(Auth + 数据读写,受 RLS 约束)
            ▼
┌─────────────────────────┐        ┌──────────────────┐
│  Supabase               │        │  Edge Function   │
│  · Auth(登录/会话)     │  调用  │  ai-task         │
│  · Postgres + RLS(数据)│ ─────► │  · 组装上下文     │
│  · Storage(V1 基本不用)│        │  · callLLM()适配 │──► OpenAI API
└─────────────────────────┘        │  · 结构化/流式    │   (key in secrets)
                                    └──────────────────┘
```

要点:**App 直接读写 Supabase 数据库**(增删查改 space/unit/提问记录等,靠 RLS 保证只能碰自己的数据);**只有 AI 调用走 Edge Function**(因为要藏 key、要组装档案上下文)。

---

## 3. 数据模型(Supabase / Postgres)

> 命名注意:为避免"用户账号"与"学习档案(Profile)"混淆,账号相关用 `app_users`,学习档案用 `space_profiles`。

### 3.1 表清单

| 表 | 作用 | 关键字段 |
|---|---|---|
| `app_users` | 账号扩展(挂在 Supabase auth.users 上) | id(=auth.uid)、display_name、is_seed(bool)、invite_quota(int)、invited_by(uuid) |
| `spaces` | 学习空间 | id、user_id、name、learning_type、created_at、updated_at |
| `space_profiles` | 学习档案(对应《档案数据结构》) | id、space_id、schema_version、learning_type、**static jsonb**、**dynamic jsonb** |
| `phases` | 路径的阶段 | id、space_id、idx、title、status |
| `units` | 学习单元 | id、space_id、phase_id、idx、title、status('not_generated'\|'learning'\|'done')、**content jsonb**(块数组,未生成时 null)、generated_at |
| `questions` | 提问记录(点段问 AI) | id、user_id、space_id、unit_id、selected_text、question、answer、created_at |
| `learning_events` | 学习事件流水(档案可重建的源数据) | id、user_id、space_id、type、**payload jsonb**、created_at |
| `invite_codes` | 邀请码 | code(pk)、created_by、used_by、used_at、active |

### 3.2 关键设计

- **`units.content` 存"块数组"而非一大段富文本**:形如 `[{ "type":"h2","text":"..." }, { "type":"para","text":"..." }, { "type":"card","text":"..." }]`。这样 App 能逐块渲染、逐块可点 → 支撑点段问 AI。这是从第一天就要定下的结构。
- **`space_profiles.static / dynamic` 用 JSONB**:直接对应《档案数据结构》的两层结构,static 来自访谈确认页,dynamic 由归纳任务增量更新。
- **`learning_events` 必建**:每次"单元完成 / 提问"都写一条原始事件。它是 dynamic 层的"事实底账",归纳逻辑日后升级可回溯重算(见《档案数据结构》§7)。
- **`spaces` 数量上限**:新建前用 `count(*) where user_id=auth.uid()` 校验 ≤ 3(《内测准入》§3)。

### 3.3 RLS(行级安全)—— 多用户隔离的核心

为**每张表**开启 RLS,基本策略:
- 直接含 `user_id` 的表(spaces、questions、learning_events、app_users):`user_id = auth.uid()`
- 通过 space 归属的表(space_profiles、phases、units):策略里 join `spaces`,要求 `spaces.user_id = auth.uid()`
- `invite_codes`:激活逻辑放 Edge Function / RPC,普通客户端不直接改

> RLS 从建表第一天就配,别等数据混了再补。这是 Supabase 替代"自建后端鉴权"的关键,做对了多用户隔离就免费拿到了。

---

## 4. AI 任务与 Edge Function

### 4.1 一个统一的 `ai-task` Edge Function

对单人最省心:**一个 Edge Function,按 `task` 参数路由**,内部统一走 `callLLM()` 适配层。任务清单(对应各文档):

| task | 来源文档 | 输出形态 |
|---|---|---|
| `interview_next` | 访谈系统 任务A | 结构化 JSON(ask/done) |
| `slot_eval` | 访谈系统 任务B | 结构化 JSON(槽位表) |
| `summarize_understanding` | 访谈系统 任务C | 结构化 JSON(档案初稿) |
| `gen_path` | 产品方案/模板规范 | 结构化 JSON(阶段-单元) |
| `gen_unit` | 模板规范 | **流式** Markdown/块 |
| `ask` | 产品方案 §3.5(本步要做) | 文本回答(V1 可一次性,后续流式) |
| `summarize_profile` | 档案数据结构 §5.2 | 结构化 JSON(动态层增量) |

### 4.2 结构化输出(用 OpenAI 原生能力,别靠提示词硬凑)

吐 JSON 的任务(slot_eval / summarize_understanding / gen_path / summarize_profile)一律用 OpenAI 的 **Structured Outputs(response_format 带 JSON schema)**,保证解析不出错——比文档里"提示模型只输出 JSON 再解析"更稳。把各文档里定义的 JSON 结构翻译成 JSON schema 传进去即可。

### 4.3 `callLLM()` 适配层(必须)

```
// 伪代码:所有 AI 调用都过这里,业务逻辑不直接碰 OpenAI
async function callLLM({ messages, jsonSchema?, stream?, tier }) {
  // tier: 'light' | 'strong' → 映射到具体模型(见 4.4)
  // 内部封装 OpenAI 调用;日后换国内模型只改这个函数
}
```

### 4.4 模型分级(按 2026-06 OpenAI 线,最终以你控制台为准)

| 用途 | tier | 建议模型 | 备注 |
|---|---|---|---|
| 单元内容生成、理解摘要 | strong | **GPT-5.4**(均衡的前沿档)或 GPT-4.1(更便宜、1M 上下文) | 质量优先;成本敏感可用 4.1 |
| 访谈、问 AI、生成路径 | light | **GPT-5.4 mini** | 质量够、便宜 |
| 槽位评估、档案归纳(纯抽取) | light | **GPT-5.4 nano** | 最省,适合后台抽取 |

> 价格会变,模型名也会变。`callLLM` 里把模型名做成可配置项,别写死在业务里。

### 4.5 流式(留意)

`gen_unit`(单元生成)需要流式以改善等待体验;`ask`(问 AI)V1 可先一次性返回、后续再上流式。Edge Function 转发 OpenAI 流式是这套栈里相对 fiddly 的一环,做 `gen_unit` 那步时单独验证。

---

## 5. 开工顺序(按"风险 + 价值"排,不按功能堆)

> 每一步**自己 dogfood 验证通过,再进下一步**。前两步是地基与灵魂,务必先做。

**Step 0 · 脚手架 + 最薄一条线**
- 建 Expo 项目 + 连 Supabase;建 §3 的表 + 开 RLS
- 手动塞入一个种子空间 + 一个单元(content 用写死的块数组)
- App 里把这个单元**按块渲染**成可读文档(对应原型"单元学习"页)
- 建 `ai-task` Edge Function,跑通一个 `task:"ask"` 的最小调用(写死输入),确认:OpenAI 通了、key 在服务端、能拿到回答
- 目标:证明"App ⇄ Supabase ⇄ Edge Function ⇄ OpenAI"整条链路通

**Step 1 · 问 AI + 提问记录(核心差异化)** ← 配套《施工提示词》
- 点段问 AI + 上下文注入 + 提问记录平铺存储
- 这是产品的灵魂,且能拿你自己真实学习立刻验证

**Step 2 · 单元内容生成**
- `gen_unit` 流式生成、生成后固化进 `units.content`;接《学习类型模板规范》(先做"知识职业型")

**Step 3 · 访谈 → 理解确认 → 生成路径(单空间端到端)**
- 自适应单输入访谈 → 理解确认页 → `gen_path` 生成路径;接《访谈提示词系统》《档案数据结构》

**Step 4 · 多空间 + 首页 + 进度/断点 + 我的**
- 空间列表、进度标记、断点续学、我的页

**Step 5 · 内测脚手架**
- Supabase Auth 登录 + 邀请码激活(种子3/受邀1 + 全局上限)+ 空间上限 + RLS 最终化;接《内测准入与成本控制方案》

**Step 6 · 部署(我陪你走)**
- EAS 构建 + 内部分发 / TestFlight(见 §6)

---

## 6. 部署预告:哪些我做、哪些必须你做

**我能全程陪你做的**:写 `app.json` / `eas.json`、给你 EAS 构建命令、配 Supabase 项目与 Edge Function、写部署步骤、排错。

**必须你本人做、我不能替你操作的**:注册苹果/谷歌开发者账号、付开发者费用、输你自己的账号密码、在你自己账号里点"提交/发布"。这些我会把步骤列清楚,你照着点。

**内测期路径**:先用 **EAS 内部分发**(或 iOS 的 **TestFlight**)把包发给内测用户,不必一上来就过应用商店审核——这条对单人最省力。

---

## 7. 给 Claude Code 的起手第一句(示例)

> 把这份开工书 §1–§3 贴给它,然后:
>
> "我们用 Expo + Supabase 起一个 React Native 项目。先做 Step 0:① 初始化 Expo 项目(用 Expo Router);② 接入 Supabase JS client(环境变量配 URL/anon key);③ 按我给的表结构在 Supabase 建表并开启 RLS(我把 SQL 给你);④ 做一个『单元阅读页』,从 Supabase 读一个写死的种子单元,把它的 content 块数组按块渲染成可读文档(标题/正文/卡片样式参考交互原型)。先把这一条链路跑通,我自己验证后再继续。"

之后每一步,都按"贴对应文档章节 → 让它做一个垂直切片 → 你自测 → 提交"的节奏推进。

---

*附注:本文是开工基准,随开发推进可迭代。Step 1 的详细施工提示词见配套文档《施工提示词 · 问 AI + 提问记录(App 版)》。*

# 施工提示词 · 问 AI + 提问记录(App 版 · Step 1)

> 用途:粘贴给 Claude Code 作为开发任务规格。
> 栈:React Native + Expo · Supabase(Postgres + RLS + Edge Function)· OpenAI
> 前置:已完成 Step 0(项目脚手架、Supabase 接通、表与 RLS 已建、一个种子单元能在「单元阅读页」按块渲染)。
> 目标产物:用户读单元时,点中某段内容向 AI 提问,AI 结合上下文即时作答,问答平铺存入「提问记录」。
> 范围纪律:只做这一个功能。不做位置锚定、不做回答内嵌挂载原文、不做流式、不做同段多轮线程。

---

## 0. 给 Claude Code 的前置说明

- 这是产品差异化最强的交互。产品让用户按"空间 → 路径 → 单元"学习,单元内容是按块渲染的结构化文档。本任务实现:读单元时对某段有疑问 → 点中该段 → 提问 → AI 结合"选中内容 + 所在上下文 + 学习档案"作答 → 看完关闭 → 问答自动进「提问记录」。
- **增量开发,每完成一个可验证的小块就停下来让我确认**,不要一次性生成整套代码。建议顺序见 §6。
- OpenAI key 只能在 Edge Function 的 secrets 里,**App 端代码不得出现任何密钥**。
- UI 风格(浮层、引用样式、卡片)参考《学径 App 交互原型》里的「问 AI」浮层。

---

## 1. 涉及的数据

### 1.1 `questions` 表(Step 0 已建,确认结构)

```
id           uuid pk default gen_random_uuid()
user_id      uuid  not null            -- = auth.uid()
space_id     uuid  not null references spaces(id)
unit_id      uuid  not null references units(id)
selected_text text not null            -- 被点中的那一段原文
question     text  not null
answer       text  not null
created_at   timestamptz default now()
```

RLS:`user_id = auth.uid()`(读写均限本人)。

**不存任何位置/锚点字段**——V1 只做平铺记录,`selected_text + unit_id` 足够日后(V2)回溯升级为锚定。

### 1.2 读取学习档案(上下文注入用)

从 `space_profiles` 取该 space 的 `static`(目标 goal、起点 baseline、偏好 preferences、深度 depth_level),拼成简短"学习者画像"传给 Edge Function。**这是回答质量的关键,务必注入。**

---

## 2. 交互流程(React Native)

在「单元阅读页」(单元内容已按块渲染)上:

1. 每个内容块(段落/卡片)是**可点的**(TouchableOpacity / Pressable 包裹)。
2. 点中某块 → 该块高亮,底部浮出操作:**问 AI**。
   - V1 用"点段"作为选取方式。RN 的自由划线选词(selectable Text + onSelectionChange)较繁琐,**留作后续增强**,本步不做。
3. 点「问 AI」→ 弹出底部面板(bottom sheet,可用 @gorhom/bottom-sheet 或 RN Modal):
   - 顶部以引用样式显示被点中的整段文字(可截断)
   - 快捷预设 chips:展开讲讲 / 举个例子 / 联系我的背景 / 太难了简单点
   - 问题输入框 + 发送
4. 发送 → 进入加载态("AI 正在思考…")→ 调 Edge Function `ai-task`(task="ask")。
5. 拿到回答 → 在面板内渲染(Markdown,用 react-native-markdown-display 之类)。用户滚动阅读。
6. 用户关闭面板。**在收到回答成功时,即把该问答 insert 进 `questions`**(写库失败不阻塞用户,静默重试一次,仍失败则记日志)。
7. 单元页可进入「提问记录」页(见 §4)。

约束:
- 同一次只处理一个问题;追问 = 重新点段、重新问(V1 不做同段多轮线程)。
- V1 回答**非流式**:加载态 → 一次性出完整回答(流式留作后续)。

---

## 3. Edge Function:`ai-task`(task = "ask")

入参:
```json
{ "task": "ask",
  "spaceId": "...", "unitId": "...",
  "selectedText": "被点中的段落",
  "sectionContext": "该段所在小节/相邻若干块拼成的文本(端上拼好,做长度上限截断)",
  "question": "用户的问题" }
```

处理:
1. 用 service-role 从 `space_profiles` 读该 space 的 static,拼"学习者画像"片段(目标/起点/偏好/深度)。
2. 组装提示词(见 §3.1),经 `callLLM({ tier:'light', messages })` 调 OpenAI(light 档,如 GPT-5.4 mini)。
3. 返回 `{ "answer": "..." }`(Markdown 文本)。
4. 出错返回友好文案("AI 暂时没能回答,请稍后再试"),不要把原始报错透给前端。
5. key 从 Edge Function 环境变量读;OpenAI 调用封在 `callLLM()` 里(便于日后换模型)。

### 3.1 提示词组装

```
[System]
你是「学径」学习工具里的答疑助手。用户正在学习,对正在读的某段内容有疑问。
请基于用户的水平和正在学习的上下文,给出清晰、贴合其背景的解答。

要求:
- 紧扣选中的内容和问题作答,不跑题、不堆无关知识
- 按用户的水平和偏好讲解,能用其已有经验类比则类比
- 简洁直接,必要时举一个具体例子,不写成长篇大论
- 涉及不确定的事实(具体数据、最新信息),诚实说明不确定,不要编造

[学习者画像]
学习目标:{static.goal.target_state}(领域:{static.goal.domain})
起点水平:{static.baseline.summary}
讲解偏好:偏好 {static.preferences.style};避免 {static.preferences.avoid}
深度基调:{static.depth_level}

[正在学习的上下文]
所在小节:{sectionContext}
用户选中的段落:{selectedText}

[User]
{question}
```

档案字段缺失时对应行省略,不要输出 "null"。

---

## 4. 提问记录页

- 入口:单元页 / 空间主视图可进入「提问记录」
- 内容:该 space 的全部 `questions`,按 `created_at` 倒序;每条显示问题、所属单元标题、时间;点击展开看完整问答(Markdown 渲染)
- **所属单元标签可点 → 导航回该单元**(对应原型里的"↩")
- 空状态:无提问时显示引导("还没有提问。读到不懂的地方,点段落问我。")
- 查询:`where space_id = ? and user_id = auth.uid() order by created_at desc`(RLS 也会兜底)

---

## 5. 验收标准

- [ ] 点中单元里的某段 → 提问 → 回答明显"知道我在学什么、是给我这个水平的人讲的"(不是泛泛百科式回答)
- [ ] 回答以 Markdown 正常渲染
- [ ] 关闭面板后,该问答出现在「提问记录」里;杀掉重进仍在
- [ ] 提问记录只显示当前用户、当前空间的记录(RLS 生效)
- [ ] App 端代码中**搜不到任何 OpenAI 密钥**
- [ ] OpenAI 调用是通过 `callLLM()` 适配函数发出的(便于日后换模型)
- [ ] 快捷预设 chips 能正常带入对应问法

---

## 6. 建议开发顺序(每步停下来让我验证)

1. **先单独跑通 Edge Function 的 `ask`**:用写死的 mock 入参(含一段假 selectedText + 假画像)调用,确认 OpenAI 能返回贴合上下文的 Markdown 回答——这一步验证"上下文注入有没有效果",是整个功能的灵魂,先独立验证。
2. 单元页的"块可点 → 高亮 → 浮出操作条"(此时点「问 AI」先弹个假面板)。
3. 接真实流程:面板输入 → 调 `ai-task` → 渲染回答。
4. 接 `questions` 表:回答成功后 insert,处理失败重试。
5. 提问记录页:列表 + 详情展开 + 单元标签跳转。
6. 收尾:加载态、错误态、空状态、长文本截断。

---

## 7. 明确不做(范围纪律)

- ✗ 回答内嵌挂载到原文段落位置(无位置锚定)
- ✗ 同一段落的多轮追问线程(一次一问)
- ✗ 流式输出(V1 一次性返回)
- ✗ 自由划线选词(V1 用点段;留作后续增强)
- ✗ 编辑单元内容
- ✗ 跨空间的全局提问记录(按空间隔离)

如对以上有更优实现建议,先说明再改,不要默默扩大范围。

# 施工提示词 · 单元内容生成(App 版 · Step 2)

> 用途:粘贴给 Claude Code 作为开发任务规格。
> 栈:React Native + Expo · Supabase(Edge Function)· OpenAI
> 前置:Step 0/1 已完成(单元能按块渲染、点段问 AI、提问记录可用)。
> 目标产物:打开一个"未生成"的单元时,AI 按该空间的学习者画像 + 学习类型模板**生成这一单元的内容**,生成后**永久固化**进 `units.content`;之后再打开直接读固化内容,不重复生成。生成出的内容自动接上已有的"点段问 AI"。
> 本步范围:**只做"知识职业型"这一种模板**;先做**一次性生成 + 生成中 spinner**,流式作为紧接的增强(见 §6)。

---

## 0. 给 Claude Code 的前置说明

- 单元内容是 AI 现生成的:用户进入一个 `status='not_generated'`(content 为 null)的单元 → 触发生成 → 生成完写回数据库固化 → 渲染。
- 生成出的内容必须**沿用现有的块结构**,这样它能直接复用 Step 0 的"按块渲染"和 Step 1 的"点段问 AI",不需要另写一套阅读逻辑。
- 个性化是关键:生成时要注入该空间的学习者画像(`space_profiles.static`),让单元"是给这个学习者讲的",而不是一篇通用文章。这点和问 AI 的上下文注入是同一个道理,也是这一步最该验证的。
- 增量开发,每个小块做完停下让我确认(顺序见 §6),不要一次写完一大坨。
- OpenAI key 只在 Edge Function secrets;调用封在 `callLLM()` 里。

---

## 1. 内容的块结构(units.content)

`units.content` 存一个**块数组**。本步在 Step 0 的 `h2 / para / card` 基础上,扩展两种单元头部块:

```json
[
  { "type": "guide", "text": "导引:这一单元解决什么、为什么值得学(2-3 句)" },
  { "type": "goals", "items": ["学完能…①", "学完能…②", "学完能…③"] },
  { "type": "h2",   "text": "小节标题" },
  { "type": "para", "text": "正文段落" },
  { "type": "card", "text": "类比 / 要点提炼(浅底色卡片)" },
  { "type": "h2",   "text": "…" },
  { "type": "para", "text": "…" }
]
```

- `guide`(导引)、`goals`(学习目标,items 数组)各出现一次,放在最前
- 之后是若干 `h2 / para / card` 组成的正文小节
- **本步需要在单元阅读页的块渲染器里补上 `guide` 和 `goals` 两种块的渲染**(样式参考 `docs/学径App交互原型.html` 的"单元学习"页:guide 是左侧带竖线的引文样式,goals 是带方框勾选项的卡片)
- 注:`para` 是"点段问 AI"的可点单位——生成出的 para 必须和 Step 1 的点段交互无缝接上

---

## 2. 触发与流程(App)

1. 用户从路径页/继续学习进入一个单元。
2. 若该单元 `content` 不为 null(已固化)→ 直接按块渲染(走 Step 0/1 既有逻辑),**结束**。
3. 若 `content` 为 null(未生成)→ 显示"生成中"状态(参考原型的"正在为你生成这一单元…",本步先用一个带说明文字的 spinner 即可)→ 调 Edge Function `ai-task`(task='gen_unit')。
4. 拿到块数组 → **写回数据库固化**:`update units set content=<blocks>, status='learning', generated_at=now() where id=...` → 切换到正常的按块阅读视图。
5. 写回失败:重试一次;仍失败则提示"生成失败,点此重试",不要把已生成内容丢掉(可暂存内存里先让用户读)。

约束:同一单元只在首次进入时生成一次;固化后永不自动重生成(手动"重新生成"是后续步骤,本步不做)。

---

## 3. Edge Function:`ai-task`(task = "gen_unit")

入参:
```json
{ "task": "gen_unit", "spaceId": "...", "unitId": "..." }
```

处理:
1. 用 service-role 读:`units`(该单元 title、idx、所属 phase 的 title)、`space_profiles`(static,必要时 dynamic)、`spaces`(learning_type)。
2. 取该单元在路径中的位置上下文(上一单元标题、本阶段标题),让生成"承接上文"。
3. 按 `docs/学习类型内容模板规范.md` 的**「知识职业型」单元模板**组装提示词(见 §3.1)。
4. 经 `callLLM({ tier:'strong', jsonSchema: <见 §3.2>, messages })` 调 OpenAI(strong 档,如 GPT-5.4),用 **Structured Outputs** 直接产出 §1 的块数组。
5. 返回 `{ "content": [ ...blocks ] }`。
6. 出错返回友好文案,不透原始报错。

### 3.1 提示词组装

```
[System]
你在为「学径」学习工具生成一个"知识职业型"学习单元的内容。
学习者是带着明确职业目标来学的,内容必须能落地到他的实际工作,不是泛泛科普。

生成要求:
- 紧扣本单元主题,承接上一单元,服务于学习者的总目标
- 按学习者的水平和偏好来写;能用他已有的经验/职业背景类比就类比
- 结构:先一段导引(为什么学这个),再 3 条具体的学习目标,然后正文用"概念 + 案例"展开,
  概念讲清、配贴近其工作的例子,关键处用一个类比卡片(card)收束
- 语言简洁、有阅读感,不堆砌;每个正文段落自成一个可被追问的单位
- 涉及不确定的事实不要编造

[学习者画像]
学习目标:{static.goal.target_state}(领域:{static.goal.domain})
起点水平:{static.baseline.summary}
讲解偏好:偏好 {static.preferences.style};避免 {static.preferences.avoid}
深度基调:{static.depth_level}

[本单元在路径中的位置]
所属阶段:{phase.title}
上一单元:{prev_unit.title}
本单元标题:{unit.title}

[User]
请生成本单元的内容,严格按给定的 JSON 结构输出(块数组)。
```

画像字段缺失时省略对应行,不要输出 "null"。

### 3.2 JSON Schema(传给 Structured Outputs)

让模型只能输出 §1 那种块数组:`content` 为数组,每个元素是 `{type, text}` 或 `{type:"goals", items:[...]}`;`type` 限定在 `guide|goals|h2|para|card`。把它写成对应的 JSON schema 传进 `response_format`。

---

## 4. 数据与固化

- 生成成功后写回 `units.content / status='learning' / generated_at`(§2 第 4 步)
- 同时可写一条 `learning_events`(type='unit_generated', payload 记 unitId),作为底账——可选,但建议顺手做
- 准备一个**测试用的未生成单元**:在 Supabase 给种子空间再插一条 `content=null, status='not_generated'` 的单元(或把现有种子单元的 content 临时置空),用来触发并验证生成

---

## 5. 验收标准

- [ ] 进入一个未生成单元 → 出现生成中状态 → 几秒后出现一篇结构完整的单元(导引 + 3 条目标 + 概念/案例正文 + 类比卡片)
- [ ] **内容明显是"给这个学习者写的"**:贴合他的目标、水平、职业背景,而不是通用文章(这是本步最关键的验证)
- [ ] 生成的 `para` 能直接点段问 AI(和 Step 1 无缝接上)
- [ ] 退出重进同一单元:**直接读固化内容,不再重新生成**
- [ ] `guide` / `goals` 两种新块在阅读页正常渲染
- [ ] App 端代码搜不到 OpenAI 密钥;生成调用经 `callLLM()` 发出

---

## 6. 建议开发顺序(每步停下来让我验证)

1. **先单独跑通 Edge Function 的 `gen_unit`**:用一个真实单元 + 真实画像调用,把返回的块数组打出来看——**先验"生成质量好不好、像不像给我写的"**,这是灵魂,先于任何 UI。质量不行就调 §3.1 的提示词和画像注入。
2. 阅读页块渲染器补上 `guide` / `goals` 两种块。
3. 接流程:进未生成单元 → 生成中 spinner → 调 `gen_unit` → 渲染。
4. 固化:写回 `units.content/status/generated_at`;重进读固化内容。
5. 收尾:错误态、重试、`learning_events` 底账。
6. **(增强,本步之后再做)流式**:把"一次性 + spinner"升级为流式生成(参考原型的逐段冒出)。Edge Function 转发 OpenAI 流式是这套栈里相对 fiddly 的一环,等内容质量验证 OK 了再单独攻。

---

## 7. 明确不做(范围纪律)

- ✗ 其余三种学习类型的模板(技能练习/应试/思辨阅读)——本步只做知识职业型
- ✗ 流式输出(本步一次性 + spinner,流式留作紧接的增强)
- ✗ "重新生成 / 换种讲法"的入口(后续步骤)
- ✗ 实操作业型单元(那是独立单元类型,后续做)
- ✗ 路径/阶段的生成(那是 Step 3)

如对实现有更优建议,先说明再改,不要默默扩大范围。

# 施工提示词 · 访谈 → 理解确认 → 生成路径(App 版 · Step 3)

> 用途:粘贴给 Claude Code 作为开发任务规格。
> 栈:React Native + Expo · Supabase(Edge Function)· OpenAI
> 前置:Step 0/1/2 已完成(单元能现生成、固化、按块渲染、点段问 AI、提问记录)。
> 目标产物:用户从**一句话/一段话**凭空创建一个学习空间 —— AI 追问补全 → 给出"对你的理解"供确认 → 生成一条专属学习路径(阶段+单元)→ 落到路径页 → 点进任一单元即触发 Step 2 的现生成。**做完这步,"创建空间并学起来"的核心闭环成立。**
> 本步范围:**单空间端到端**;只做"知识职业型"。多空间首页、我的、进度/断点细节属 Step 4;登录/邀请码属 Step 5。

---

## 0. 给 Claude Code 的前置说明

- 这是本项目最大的一步,**务必按 §6 的内部顺序逐切片做,每片做完停下让我验证**,不要一次写完整条链路。
- 三个新 AI 任务都加到现有的 `ai-task` Edge Function 里(按 task 路由),复用 `callLLM()` 适配层;吐 JSON 的任务用 OpenAI **Structured Outputs**。
- 访谈过程**不必持久化**(放在 App 内存即可);只有"确认理解"之后才落库(建空间、写档案、生成路径)。
- 个性化贯穿始终:访谈收集的信息 → 落进 `space_profiles.static` → 生成路径时注入。路径要"是给这个学习者排的",不是通用大纲。
- UI 参考 `docs/学径App交互原型.html`:新建空间(单一自适应输入)、理解确认页、学习路径页。
- 逻辑细节以 `docs/入学访谈提示词系统设计.md`、`docs/档案数据结构定义.md`、`docs/学习类型内容模板规范.md` 为准。

---

## 1. 三个新 AI 任务(加进 ai-task)

### 1.1 `interview_next` —— 追问 / 判断是否问够了
入参:`{ task:"interview_next", initialInput:"用户第一段输入", history:[{role:"ai"|"user", text}] }`
出参(结构化):`{ "status":"ask"|"done", "question": "下一个要问的问题(status=ask 时)" }`
- 内部判断信息是否足够(目标 / 起点 / 可投入时间 / 偏好 这几个槽位);够了就 `done`,否则给出**一个**最该补的问题
- 用户说得多就快速 `done`、说得少就多问几轮(这就是我们要的"自适应单输入",不要做成固定问卷)
- 提示词依据《入学访谈提示词系统设计》任务 A/B

### 1.2 `summarize_understanding` —— 产出"对你的理解"
入参:`{ task:"summarize_understanding", initialInput, history }`
出参(结构化):
```json
{
  "space_name": "AI 产品经理转型",
  "static": {
    "goal":        { "domain":"...", "target_state":"...", "deadline": null },
    "baseline":    { "summary":"..." },
    "time":        { "summary":"每周约 8 小时…" },
    "preferences": { "style":["案例驱动"], "avoid":["纯理论堆砌"] }
  },
  "inferences": {
    "learning_type":"knowledge_career",
    "pace":"每周 2 个单元 · 约 12 周",
    "depth_level":"intermediate"
  }
}
```
- 依据《档案数据结构》的 static 结构;`inferences` 用于确认页的"我的推断"区
- 本步 learning_type 固定按 knowledge_career 处理(其余类型后续)

### 1.3 `gen_path` —— 生成学习路径
入参:`{ task:"gen_path", spaceId }`(读该 space 的 `space_profiles.static` + learning_type)
出参(结构化):
```json
{ "phases":[
  { "idx":1, "title":"阶段一 · …", "units":[ {"idx":1,"title":"…"}, {"idx":2,"title":"…"} ] },
  { "idx":2, "title":"阶段二 · …", "units":[ … ] }
] }
```
- 依据《学习类型内容模板规范》的「知识职业型」路径结构(探索/打基础→产品化→产出 这类能力阶梯)
- **只生成阶段与单元的标题**,不生成单元正文(正文是进入单元时由 Step 2 现生成)
- 阶段数 / 单元数贴合学习者的目标与可投入时间,不要套死

---

## 2. 页面与流程(App)

```
新建空间(单输入)
   └─ 提交 → 访谈追问(loop: interview_next)──status=done──┐
                                                           ▼
                                            summarize_understanding
                                                           ▼
                                                理解确认页(可编辑卡片 + 我的推断)
                                                           └─ 确认 ─┐
                                                                    ▼
                          落库:建 space + space_profiles(static)  →  gen_path(生成中)
                                                                    ▼
                                            落库:phases + units(status='not_generated')
                                                                    ▼
                                                       路径页(阶段→单元)
                                                                    └─ 点单元 → Step 2 现生成 + 阅读 + 问 AI
```

### 2.1 新建空间(单一自适应输入)
- 一个大输入框 + 引导语("一句话或一段话都行:你想学什么、现在的基础、想到什么程度、大概多少时间")。参考原型"新建空间"页。
- 提交 → 进入访谈追问。

### 2.2 访谈追问
- 对话气泡式;循环调 `interview_next`,把 AI 的问题和用户的回答追加进 history。
- `status=done` → 调 `summarize_understanding` → 进确认页。

### 2.3 理解确认页
- 把 `static` 渲染成**可编辑卡片**(目标/起点/时间/偏好),`inferences` 渲染成"我的推断"(学习类型/节奏/深度)。参考原型确认页。
- 用户可改(本步至少支持文本编辑;改不动也可先只读 + 一个"重新访谈"返回,但建议做可编辑)。
- "确认,生成学习路径" → 进 2.4。

### 2.4 落库 + 生成路径
- 建 `spaces`(name=space_name,learning_type=inferences.learning_type)
- 建 `space_profiles`(space_id,learning_type,static=确认后的 static,dynamic={})
- 显示"正在为你规划学习路径…"(spinner 即可)→ 调 `gen_path`
- 把返回的 phases/units 落库:`phases`(idx/title,首阶段 status='active' 其余 'locked')、`units`(idx/title/phase_id/space_id,status='not_generated',content=null)
- 完成 → 跳路径页

### 2.5 路径页(空间主视图)
- 读该 space 的 phases(按 idx)+ units(按 idx),分阶段渲染。参考原型"学习路径"页。
- 单元显示状态(未学/学习中/已完成)。
- **点单元 → 进入单元页**:若 content 为 null,走 Step 2 现生成;否则直接读。问 AI、提问记录沿用既有逻辑。
- 进度、断点续学、阶段解锁等做**最简**即可(完整版属 Step 4),本步保证"能点进去学"就行。

---

## 3. 数据落库小结

| 时机 | 写入 |
|---|---|
| 确认理解 | `spaces` 一行、`space_profiles` 一行(static) |
| gen_path 返回 | `phases` 若干、`units` 若干(均 not_generated) |
| (沿用 Step 2) 进入单元生成后 | `units.content/status/generated_at` |

访谈对话本步不落库。

---

## 4. 验收标准

- [ ] 从一句话(如"我想转型做 AI 产品经理,8 年 PM,大模型没碰过,想 3 个月能写 PRD")出发,能走完:追问 → 确认 → 生成路径 → 路径页
- [ ] 说得详细时 AI 少追问、说得少时多追问(自适应,不是固定问卷)
- [ ] 确认页能看到并(至少)编辑"对你的理解";能确认
- [ ] **生成的路径明显贴合该目标**(阶段/单元是为"转型 AI 产品经理"排的,不是通用大纲)
- [ ] 路径页能点进任一单元 → 触发 Step 2 现生成 → 正常阅读 + 点段问 AI
- [ ] 全程 OpenAI key 不出现在 App 端;AI 调用经 `callLLM()`

---

## 5. (本步最该较真的验证)

和前两步一样,**先单独把 AI 任务的输出打出来看质量,再接 UI**:
- `interview_next`:追问得自然吗? 该停的时候停了吗?
- `summarize_understanding`:理解得准吗?
- `gen_path`:**路径排得专业、贴合目标吗?** —— 这是本步的灵魂。如果生成的路径像随便套的通用大纲,先调 `gen_path` 的提示词和 static 注入,再谈 UI。

---

## 6. 建议开发顺序(每片停下来让我验证)

1. **先单独跑通三个 AI 任务**(写死输入,把 JSON 输出打出来看质量):`interview_next` → `summarize_understanding` → `gen_path`。质量过关再碰 UI。
2. 新建空间单输入 + 访谈追问对话(接 `interview_next`,内存里管理 history)。
3. 理解确认页(接 `summarize_understanding`,渲染可编辑卡片)。
4. 确认 → 落库 space + space_profiles → `gen_path` → 落库 phases+units → 生成中过渡。
5. 路径页:读 phases+units 分阶段渲染,点单元接入既有单元页。
6. 端到端走一遍:一句话 → 一直点到读着一篇现生成的单元、并能问 AI。收尾错误态/空态。

---

## 7. 明确不做(范围纪律)

- ✗ 多空间首页、空间切换、我的页(Step 4)
- ✗ 完整的进度统计、断点续学、阶段解锁动画、空间结业(Step 4)
- ✗ 登录、邀请码、空间数量上限(Step 5)
- ✗ 其余三种学习类型(本步只 knowledge_career)
- ✗ 路径手动增删/排序、重新访谈重置(后续)
- ✗ 访谈对话持久化(本步放内存)

如对实现有更优建议,先说明再改,不要默默扩大范围。

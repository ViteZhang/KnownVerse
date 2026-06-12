# 学习档案(Profile)V1 数据结构定义

> 所属项目:学径(LearnPath)· 工作代号
> 上游文档:《AI 学习工具产品方案 V1.1》第 3.2 / 3.5 节、《入学访谈提示词系统设计 V1.0》任务 C
> 本文档读者:技术合伙人(建库 / 接口)+ 产品(字段语义维护)
> 版本:V1.1 · 2026-06
>
> **V1.1 调整说明**:因产品方案将"追问锚定挂载"简化为"平铺提问记录",本文档同步——动态层 weak_points 的证据来源由"同一锚点连续追问"改为"提问记录中同主题/同段落反复提问";evidence_refs 由 annotation_id 改为提问记录条目 ID(question_id)。结构与机制不变,数据壁垒不受影响。

---

## 一、定位:为什么 Profile 是产品的核心资产

Profile 是每个学习空间的"AI 对这个学习者的理解",它回答一个问题:**当系统要为这个人生成下一篇学习内容时,它需要知道关于他的什么?**

它在产品中的地位:

- **质量源头**:所有 AI 生成任务(路径、单元、追问、补充)都把 Profile 作为上下文注入(L3 空间层)。Profile 的丰富度直接决定生成内容的针对性。
- **长期壁垒**:用户学得越久,Profile 越厚(掌握的概念、暴露的薄弱点、学习节奏)。这是竞品无法复制、用户迁移成本的来源。一句话——**对话产品换个会话就丢失的东西,正是本产品要永久沉淀的东西。**
- **必须从第一天结构化**:即使 V1 用得浅,也要按完整结构存储。Profile 的历史数据一旦缺失无法补录,所以宁可先建好结构、暂时少用,也不能先简化、日后重构。

### 1.1 两层结构

| 层 | 来源 | 更新时机 | 可见性 |
|---|---|---|---|
| **静态层 static** | 入学访谈(任务 C 输出)+ 用户在确认页的修改 | 初始化时写入;之后仅用户主动编辑空间设置时变更 | 用户可见可编辑(确认页 / 空间设置) |
| **动态层 dynamic** | 学习行为(单元完成、提问、进度) | 后台异步,由"档案归纳"任务增量更新 | V1 对用户不可见(纯生成上下文);V2 起做可视化 |

静态层是"用户告诉我们的",动态层是"我们从行为里学到的"。两者共同构成注入生成的完整画像。

---

## 二、顶层结构总览

```json
{
  "profile_id": "string",
  "space_id": "string",
  "schema_version": "1.0",
  "learning_type": "knowledge_career",
  "created_at": "ISO8601",
  "updated_at": "ISO8601",
  "static": { /* 见第三节 */ },
  "dynamic": { /* 见第四节 */ }
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| profile_id | string | 档案唯一 ID(与 space 一对一,可直接复用 space_id,保留独立字段以备未来一空间多档案的扩展) |
| space_id | string | 所属学习空间 |
| schema_version | string | 数据结构版本号,**必填**,见第七节迁移策略 |
| learning_type | enum | 学习类型,见 2.1;决定 L2 模板,也是动态层部分字段的取舍依据 |
| created_at / updated_at | ISO8601 | updated_at 在任一层变更时刷新 |
| static | object | 静态层 |
| dynamic | object | 动态层 |

### 2.1 learning_type 枚举(与访谈任务 B/C 对齐)

| 枚举值 | 中文 | 对应访谈类型 |
|---|---|---|
| `skill_practice` | 技能练习型 | 技能练习型 |
| `exam_prep` | 应试型 | 应试型 |
| `contemplative_reading` | 思辨阅读型 | 思辨阅读型 |
| `knowledge_career` | 知识职业型 | 知识职业型(兜底) |

> 工程注:全库英文枚举值,中文仅用于展示层映射,避免中文做主键。

---

## 三、静态层(static)

静态层结构**与访谈任务 C 的输出 JSON 一一对应**,确认页修改后的最终值直接落入此层。字段语义不在此重复,只标注与任务 C 的差异和约束。

```json
"static": {
  "goal": {
    "domain": "string",
    "target_state": "string",
    "deadline": "ISO8601 | null"
  },
  "baseline": {
    "summary": "string",
    "known": ["string"],
    "gaps_selfreported": ["string"]
  },
  "context": {
    "identity": "string",
    "motivation_type": "career | exam | interest | self_growth",
    "motivation_note": "string | null"
  },
  "time_budget": {
    "weekly_hours_estimate": "number",
    "pattern": "string",
    "sustainability_note": "string | null"
  },
  "preferences": {
    "style": ["string"],
    "avoid": ["string"],
    "note": "string | null"
  },
  "depth_level": "beginner | intermediate | advanced",
  "boundary_note": "string | null"
}
```

### 3.1 与任务 C 输出的映射与差异

| static 字段 | 任务 C 来源 | 处理 |
|---|---|---|
| goal / baseline / context / time_budget / preferences | 任务 C 同名字段 | 直接落库 |
| depth_level | 任务 C 的 `inferences.depth_level.value` | **推断值经用户确认后**落入静态层(去掉 reason);若用户在确认页修改则用修改值 |
| learning_type(顶层)| 任务 C 的 `inferences.learning_type.value` | 同上,经确认落入**顶层**而非 static 内 |
| boundary_note | 任务 C 中 E4 类边界说明(医疗/法律/投资等)| 若有则落库,注入生成时作为安全约束 |
| missing_fields | 任务 C 的 `missing_fields` | **不落库**;用户在确认页补齐后字段直接有值;仍为空则对应字段存 null |

> 关键约束:`inferences` 区块本身不进入静态层。它的作用是在确认页供用户裁决,裁决后的结论(learning_type、depth_level、节奏)分别落入对应字段。建议节奏 `suggested_pace` 落入动态层的 `pace.target`(见 4.4),因为节奏后续会被真实行为校准。

### 3.2 motivation_type 枚举对齐

访谈中文动机("职业/应试/兴趣/自我成长")映射为英文枚举 `career | exam | interest | self_growth`。注意与顶层 `learning_type` 区分:motivation 是"为什么学",learning_type 是"这类学习怎么教",两者相关但不等价(例:出于兴趣 interest 学钢琴 → learning_type 仍是 skill_practice)。

---

## 四、动态层(dynamic)

动态层是产品壁垒的实际载体,记录从学习行为中归纳出的画像。V1 定义完整结构,归纳任务按需填充。

```json
"dynamic": {
  "mastered_concepts": [
    {
      "concept": "string",
      "source_unit_id": "string",
      "confidence": "low | medium | high",
      "first_seen_at": "ISO8601",
      "updated_at": "ISO8601"
    }
  ],
  "weak_points": [
    {
      "topic": "string",
      "evidence": ["string"],
      "evidence_refs": ["question_id | unit_id"],
      "status": "open | improving | resolved",
      "severity": "low | medium | high",
      "first_seen_at": "ISO8601",
      "updated_at": "ISO8601"
    }
  ],
  "pace": {
    "target": "string",
    "actual_units_per_week": "number | null",
    "last_active_at": "ISO8601 | null",
    "streak_note": "string | null"
  },
  "interaction_signals": {
    "total_annotations": "number",
    "total_questions": "number",
    "avg_questions_per_unit": "number | null",
    "preferred_depth_observed": "shallower | as_planned | deeper | null",
    "recurring_question_patterns": ["string"]
  },
  "progress_snapshot": {
    "total_units": "number",
    "completed_units": "number",
    "current_phase_index": "number | null",
    "current_unit_id": "string | null"
  }
}
```

### 4.1 mastered_concepts(已掌握概念)

- 当一个单元被标记完成、且其中的关键概念未在后续追问中暴露困惑时,归纳任务将该概念加入,confidence 初始 `medium`
- 若该概念在后续单元的追问中再次被问到且显示困惑 → confidence 下调或移入 weak_points(状态联动见 4.6)
- 用途:生成新单元时,系统提示词可声明"以下概念用户已掌握,可直接引用不必重新解释",避免内容冗余

### 4.2 weak_points(薄弱点)—— 动态层最重要的字段

- 来源:提问记录(同一段落 / 同主题反复提问)、快捷预设求助("太难了简单点")、V2 起的测验错题
- `evidence`:人类可读的证据摘要(如"在'反向传播'单元就该概念反复提问 3 次仍要求举例")
- `evidence_refs`:指向具体提问记录条目(question_id)/ unit 的 ID,供未来溯源(V1 可只存,不一定用)
- `status` 生命周期:`open`(发现)→ `improving`(后续相关内容未再暴露困惑)→ `resolved`(确认掌握,可联动写入 mastered_concepts)
- 用途:生成后续单元时注入"用户在 X 上较弱,讲到相关处放慢、多举例";这是"第三阶段内容知道你第一阶段问过什么"的直接实现

### 4.3 weak_points 与 mastered_concepts 的互斥与联动

同一概念不应同时高置信出现在两个列表。归纳任务遵循:

- weak_point.status 变 `resolved` → 可生成对应 mastered_concept(confidence=medium)
- mastered_concept 在后续暴露困惑 → confidence 降至 low,若持续困惑则降级,生成对应 weak_point(status=open)
- 工程上以 concept 文本 + 语义近似做去重键(V1 可简单按文本归一化匹配,语义去重留到数据量大时再做)

### 4.4 pace(节奏)

- `target`:来自访谈 `inferences.suggested_pace`,经确认的目标节奏(如"每周 2 单元")
- `actual_units_per_week`:由完成事件的时间戳滚动计算(工程侧计算,非 AI 归纳)
- `last_active_at`:任一学习行为刷新;V2 督学召回依赖此字段
- `streak_note`:AI 归纳的节奏观察(如"周末活跃,工作日几乎不学")

### 4.5 interaction_signals(交互信号)

- 计数类字段(total_*、avg_*)由**工程侧统计**,非 AI 归纳,保证准确与低成本
- `preferred_depth_observed`:AI 归纳——大量"展开讲讲"→ deeper;大量"简单点"→ shallower;用于校准后续单元默认深度(与静态层 depth_level 形成"声明 vs 实际"对照)
- `recurring_question_patterns`:AI 归纳的提问模式(如"频繁要求联系实际案例"),回流为生成偏好

### 4.6 progress_snapshot(进度快照)

- 纯工程维护,不经 AI;为生成任务提供"用户当前在路径何处"的即时上下文
- 与 Path 数据冗余一份关键指针,避免生成时多查一次 Path 表;以 Path 为准,本快照为缓存性质

---

## 五、更新机制

### 5.1 触发与分工

| 触发事件 | 更新字段 | 执行者 | 同步/异步 |
|---|---|---|---|
| 访谈确认页提交 | 整个 static + 顶层 learning_type/depth | 工程(直接写入 C 的结构化结果) | 同步 |
| 用户编辑空间设置 | static 对应字段 | 工程 | 同步 |
| 单元标记完成 | progress_snapshot、pace.actual、mastered_concepts、weak_points 状态联动 | 工程(计数类)+ AI 归纳任务(概念/薄弱点) | 计数同步 / 归纳异步 |
| 追问发生 | interaction_signals 计数、weak_points | 工程(计数)+ AI 归纳(薄弱点) | 计数同步 / 归纳异步 |
| 补充请求 | interaction_signals(depth 信号) | AI 归纳 | 异步 |

**分工原则:能用代码算准的(计数、进度、节奏)一律工程算,不交给 AI;需要语义理解的(概念、薄弱点、模式)才交给 AI 归纳任务。** 这样既准又省 token。

### 5.2 AI 归纳任务(L4 任务:档案归纳)

**调用时机**:单元完成 / 提问事件后,进异步队列(可合并:同一单元的多次事件在一定时间窗内合并为一次归纳调用,降本)。
**注入**:当前 dynamic 层 + 本次事件的具体内容(完成的单元摘要 / 提问问答)。

```
# 任务
你在维护一份学习者档案的动态层。根据最新学习事件,对动态层做
增量更新。只输出需要变更的部分,不重写未变字段。

# 输入
当前动态层(关键部分):{dynamic_excerpt}
本次事件:{event_payload}

# 规则
1. 仅基于事件中的明确证据更新,不臆测。无可更新则返回空 patch。
2. mastered_concepts 与 weak_points 遵循互斥联动规则(见档案文档 4.3)。
3. weak_point 必须附 evidence(可读证据摘要)。
4. 不更新任何计数类或进度类字段(那些由系统维护)。
5. recurring_question_patterns 仅在出现≥2次的模式时才记录。

# 输出格式(只输出 JSON,JSON Merge Patch 风格的增量)
{
  "mastered_concepts": { "add": [...], "update": [...] },
  "weak_points": { "add": [...], "update": [...] },
  "interaction_signals": { "preferred_depth_observed": "...|null",
                            "recurring_question_patterns": [...] }
}
若无更新:{}
```

> 工程实现:服务端拿到 patch 后,与现有 dynamic 做合并写入(add 追加 + 去重,update 按 concept/topic 键定位修改)。归纳任务用轻量模型即可。

---

## 六、注入生成:Profile 如何变成上下文

这是 Profile 价值兑现的环节。所有生成任务经"上下文组装器",将 Profile 压缩为 L3 空间层提示词片段。

### 6.1 注入策略(不是全量塞入)

不同生成任务需要 Profile 的不同切片,避免上下文臃肿:

| 生成任务 | 注入的 Profile 切片 |
|---|---|
| 生成路径 | static 全量(此时 dynamic 尚空) |
| 生成单元 | static.goal + static.baseline + static.preferences + depth_level + dynamic.mastered_concepts(相关) + dynamic.weak_points(open/improving) + interaction_signals.preferred_depth_observed |
| 问 AI 答疑 | static.baseline + 相关 weak_points + 当前单元上下文 |
| 补充内容 | preferences + preferred_depth_observed + 选段上下文 |

### 6.2 组装为自然语言片段(示例)

组装器将结构化 Profile 转写为提示词中的一段画像描述,例如生成单元时:

```
[学习者画像]
目标:{goal.target_state}(领域:{goal.domain})
起点:{baseline.summary}
讲解偏好:偏好 {preferences.style},避免 {preferences.avoid}
深度基调:{depth_level};实际观察到该用户倾向 {preferred_depth_observed}
已掌握(可直接引用,无需重新解释):{相关 mastered_concepts 列表}
需重点关照(讲到相关处放慢、多举例):
  {open 状态 weak_points 的 topic 列表}
```

> 这段转写本身是一个稳定模板,放在组装器代码里,不需 AI 生成,保证确定性与零额外成本。

---

## 七、版本与迁移策略

Profile 是要长期积累的数据,Schema 一定会演进,**从 V1 就必须处理向前兼容**:

1. **schema_version 必填**:每条记录带版本号。读取时按版本走对应解析逻辑。
2. **只增不改原则**:新版本只允许新增可选字段或新增枚举值,不改字段语义、不删字段。需要"改"时,新增字段 + 旧字段标记 deprecated,保留一段过渡期。
3. **缺字段容错**:读取低版本记录时,新字段以默认值(空数组 / null)填充,不报错。归纳任务下次运行时自然补全。
4. **迁移脚本**:大版本升级提供一次性迁移脚本(填充新字段默认值、补 schema_version),而非运行时实时迁移。
5. **动态层可重算性**:动态层理论上可由完整学习事件日志重新归纳得出。建议**保留原始学习事件流水**(完成 / 提问的原始记录),作为动态层的"事实底账"——一旦归纳逻辑升级,可回溯重算。这是比 Profile 本身更底层的资产,强烈建议 V1 就埋点存储。

> 第 5 点是本文档对工程侧最重要的一条建议:**Profile 是派生数据,事件流水才是源数据。** 存好流水,Profile 永远可以重建和升级。

---

## 八、存储与工程约定

| 项 | 建议 |
|---|---|
| 存储形态 | Profile 整体可作为文档存储(单条 JSON);若用关系库,static/dynamic 可拆表,但 dynamic 的列表类字段(concepts/weak_points)建议 JSON 列或子表 |
| 并发 | 异步归纳任务可能与用户编辑 static 并发;两层物理隔离,归纳任务只写 dynamic,用户编辑只写 static,天然无冲突 |
| 归纳幂等 | 同一事件重复触发归纳应幂等(按事件 ID 去重),防队列重试导致重复 add |
| 事件流水 | 独立表存储原始学习事件(见 7.5),字段:event_id、space_id、type、payload、created_at |
| 隐私 | Profile 含用户自述背景,属个人数据;V1 内测期最简存储即可,正式期需纳入隐私合规(导出/删除空间时级联删除 Profile 与流水) |

---

## 九、完整示例(知识职业型 · AI PM 转型)

```json
{
  "profile_id": "prof_a1b2",
  "space_id": "space_a1b2",
  "schema_version": "1.0",
  "learning_type": "knowledge_career",
  "created_at": "2026-06-11T09:00:00Z",
  "updated_at": "2026-06-25T14:30:00Z",
  "static": {
    "goal": {
      "domain": "AI 产品经理",
      "target_state": "3 个月内能独立产出 AI 产品 PRD 并评估技术可行性",
      "deadline": "2026-09-11"
    },
    "baseline": {
      "summary": "8 年产品经理经验,熟悉需求分析与项目管理,未接触过大模型技术",
      "known": ["产品方法论", "需求分析", "项目管理"],
      "gaps_selfreported": ["大模型基本原理", "AI 能力边界判断"]
    },
    "context": {
      "identity": "在职产品经理",
      "motivation_type": "career",
      "motivation_note": "公司业务转向 AI,需补齐能力"
    },
    "time_budget": {
      "weekly_hours_estimate": 8,
      "pattern": "工作日晚间 1 小时 + 周末半天",
      "sustainability_note": null
    },
    "preferences": {
      "style": ["案例驱动", "联系实际工作"],
      "avoid": ["纯理论堆砌"],
      "note": null
    },
    "depth_level": "intermediate",
    "boundary_note": null
  },
  "dynamic": {
    "mastered_concepts": [
      {
        "concept": "Token 与上下文窗口",
        "source_unit_id": "unit_03",
        "confidence": "high",
        "first_seen_at": "2026-06-18T20:00:00Z",
        "updated_at": "2026-06-18T20:00:00Z"
      }
    ],
    "weak_points": [
      {
        "topic": "RAG 与微调的选型判断",
        "evidence": ["在 unit_05 就该概念反复提问 3 次,反复要求举例区分二者适用场景"],
        "evidence_refs": ["q_77", "q_78", "q_79"],
        "status": "open",
        "severity": "medium",
        "first_seen_at": "2026-06-24T21:00:00Z",
        "updated_at": "2026-06-24T21:00:00Z"
      }
    ],
    "pace": {
      "target": "每周 2 个单元",
      "actual_units_per_week": 1.5,
      "last_active_at": "2026-06-25T14:30:00Z",
      "streak_note": "周末活跃度明显高于工作日"
    },
    "interaction_signals": {
      "total_annotations": 12,
      "total_questions": 8,
      "avg_questions_per_unit": 1.6,
      "preferred_depth_observed": "deeper",
      "recurring_question_patterns": ["频繁要求联系实际产品案例"]
    },
    "progress_snapshot": {
      "total_units": 24,
      "completed_units": 5,
      "current_phase_index": 1,
      "current_unit_id": "unit_06"
    }
  }
}
```

---

## 十、本文档的待办事项

1. 原始学习事件流水(event log)的字段规格细化 → 与单元 / 提问记录的数据结构一并定义
2. 上下文组装器的转写模板完整版(第六节示例为骨架)→ 与单元内容生成模块共建
3. 动态层各字段在 V2 档案可视化中的展示映射 → V2 阶段
4. 语义去重(concept/topic)方案 → 数据量上来后再做,V1 用文本归一化

---

*附注:本文档定义 V1 数据契约。static 层已可冻结(与访谈任务 C 对齐);dynamic 层结构冻结,但归纳任务的填充质量需在内测中迭代。事件流水(第七节第 5 点)建议立即纳入 V1 建库范围,它是动态层可重建的前提。*

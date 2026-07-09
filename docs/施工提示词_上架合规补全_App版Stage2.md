# 施工提示词 · 上架合规补全(App 版 · Stage 2)

> 用途:粘贴给 Claude Code 作为开发任务规格。
> 栈:React Native + Expo · Supabase(Auth + Postgres + Edge Function)· EAS。
> 前置:Stage 1「开放验证版(登录 + 准入 + 额度改造)」已合并;注册已开放、Apple/Google/邮箱登录已接、额度与邀请已改造。**本步补齐"公开上架"所需的合规与构建缺口,不改业务逻辑。**
> 目标产物:① **应用内账号删除**(苹果 5.1.1(v) + 谷歌数据删除硬要求);② **AI 回答举报入口**(谷歌生成式 AI 政策);③ **应用内隐私政策 / 用户协议入口 + 注册同意**;④ **production 构建配置 + iOS 隐私清单**;⑤ **注册开关与审核可达性**。
> 关联文档:《上架物料清单(填写版)》、《海外上架施工说明 Step 7》、Stage 1 施工提示词。
> 安全原则:**删除 / 写入全部走服务端(SECURITY DEFINER / service role);客户端只发起、不直接操作他人或自己的敏感数据。**

---

## 0. 给 Claude Code 的前置说明

- **先读现有代码再动手**:Stage 1 的 `app_users` 表、`handle_new_user`、登录页、设置 / "我的"页、`callLLM()` / `ai-task` Edge Function、`spaces / profiles / paths / questions / llm_usage` 各表的外键关系。
- 按 §6 顺序**逐切片**做,每片停下让我真机验收;**每片都试着"弄坏它"**(见 §7)。
- **不扩大范围**:找回密码、完整账号管理、深链、英文 i18n、IAP 本步都不做(见 §8)。有更优实现先说明再改。

### 已锁定的默认值

| 项 | 值 |
|---|---|
| 账号删除方式 | 应用内硬删除(个人内容)+ `llm_usage` 匿名化保留 |
| 删除二次确认 | 需用户主动确认(如输入"删除"或长按确认),防误触 |
| 举报写入权限 | 登录用户可对 AI 回答插入一条举报记录(只插自己的)|
| `registration_open`(审核期)| **必须 true** |

---

## 1. 应用内账号删除(本步重点 · 苹果硬要求)

苹果 5.1.1(v):支持注册的 App 必须在**应用内**提供账号删除;谷歌数据删除要求同源。缺这个**苹果必拒**。

**1.1 服务端删除函数(Edge Function,service role)**
新建 `delete-account` Edge Function,以 service role 执行,顺序:

1. 取 `auth.uid()`(从调用者 JWT,确认是本人);
2. **匿名化** `llm_usage`:`update llm_usage set user_id = null where user_id = :uid;`(保留成本统计,去掉身份关联);
3. **硬删个人内容**:按外键依赖从叶到根删 `questions → paths → profiles → spaces`(或确认这些表对 `user_id` / 上级有 `ON DELETE CASCADE`,有则随 app_users 级联);
4. 删 `app_users` 行;
5. `supabase.auth.admin.deleteUser(uid)` 删认证用户;
6. 返回成功。任一步失败要回滚 / 报错,不能删一半。

> **先确认级联关系**:若 `app_users.id` → `auth.users.id` 已是 `on delete cascade`,且各内容表 → `app_users` 也 cascade,则第 3–4 步可由第 5 步级联完成,函数更简。Claude Code 先查清现有外键再决定显式删还是靠级联。

**1.2 客户端入口**
- 设置页加 **"删除账号"**(红色 / 危险样式),点击 → 二次确认弹窗(说明不可恢复 + 删除范围)→ 用户主动确认 → 调 `delete-account` → 成功后登出、回登录页。
- 文案【草稿】:
  > "删除账号将永久移除你的账号与全部学习内容(空间 / 档案 / 路径 / 提问 / AI 问答 / 关于我记忆),不可恢复。确定继续吗?"

---

## 2. AI 回答举报入口(谷歌生成式 AI 政策)

谷歌要求含生成式 AI 的 App 提供"举报不当输出"的入口。最小实现:

**2.1 数据表**
```sql
create table if not exists public.content_reports (
  id bigint generated always as identity primary key,
  reporter_id uuid not null default auth.uid(),
  question_id bigint,           -- 关联被举报的那条 AI 回答(按你 questions 表主键类型调整)
  reason text,                  -- 用户选择 / 填写的原因
  detail text,
  created_at timestamptz not null default now()
);
alter table public.content_reports enable row level security;
-- 只允许登录用户插入"自己作为 reporter"的记录;不开放读(你在 Dashboard 看)
create policy "insert own report" on public.content_reports
  for insert to authenticated with check (reporter_id = auth.uid());
```

**2.2 客户端入口**
- 每条 AI 回答旁放一个轻量入口(如长按 / "⋯" 菜单里的"举报")→ 选原因(不当 / 错误 / 冒犯 / 其他)→ 可选填补充 → `insert into content_reports` → 轻确认("已收到,感谢反馈")。
- 失败不阻塞阅读体验。

---

## 3. 应用内隐私政策 / 用户协议入口 + 注册同意

两个商店都要求应用内能访问到隐私政策;注册环节要有同意。

- **设置页**:加"隐私政策""用户协议"两个链接,点击打开对应 URL(用《物料清单》§8 托管后的网址)。
- **登录 / 注册页**:底部一行 **"注册即代表你同意《用户协议》与《隐私政策》"**,其中书名号部分可点开。OAuth 与邮箱注册都覆盖到。
- URL 先用占位常量集中放一处(`config`),托管好后替换真实地址即可。

---

## 4. production 构建配置(Claude Code)

把内测的 preview 档升级为正式发布档,**不改业务代码**:

- `eas.json` 加 **production** 档:iOS 走 App Store 分发;Android 出 **AAB**(非 APK);`buildNumber` / `versionCode` 开 `autoIncrement`。
- `app.json`:`name` / `version` / 图标 / 启动屏到位;**`ios.bundleIdentifier` 与 `android.package` 沿用内测包,不变**。
- **环境变量**:确认 `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY` 已打进 production 构建(漏了 = 装上连不到 Supabase)。
- **iOS 隐私清单**:确保产物含 `PrivacyInfo.xcprivacy`,声明用到的"需说明原因 API"与 SDK 数据用途。Expo 新版基本自动带,Claude Code 核对一遍。
- **先只配置、出一个 production 测试包给我验**,确认能连后端、能登录、能删账号,再正式 submit。

---

## 5. 注册开关与审核可达性

- `registration_open` 在审核期**必须 = true**(Stage 1 已有该开关),否则审核员注册被挡 → 拒审。把这条写进发布 checklist。
- **(你本人)** 预置一个 demo 邮箱账号(已激活、有一个示例空间),账号密码填进《物料清单》§9 审核备注,作为 OAuth 沙盒异常时的兜底。

---

## 6. 建议开发顺序(每片停下来让我验证)

1. **账号删除**:§1 `delete-account` Edge Function(先确认外键级联)→ 客户端入口 + 二次确认。(双账号实测:删完登不回、数据查不到、`llm_usage` 行 user_id 变 null。)
2. **AI 举报**:§2 表 + RLS + 客户端入口。(实测能写库、只能写自己的、读不到别人的。)
3. **隐私入口 + 注册同意**:§3 设置页链接 + 登录页同意行。
4. **production 构建**:§4 eas.json / app.json / 隐私清单 / 环境变量 → 出 production 测试包给我验。
5. **审核可达 checklist**:§5 确认 `registration_open=true` + demo 账号就绪。

---

## 7. 验收标准(重点:试着弄坏它)

- [ ] 设置里能找到"删除账号";二次确认后,账号与个人内容(空间/档案/路径/提问/AI问答/记忆)**全部删除**,删完无法再用该账号登录
- [ ] 删除后 `llm_usage` 对应行 **user_id 变 null**(统计保留、身份去关联),无残留个人内容
- [ ] 删除中途失败不会留"删一半"的脏数据(回滚或全成)
- [ ] AI 回答处能发起举报,写入 `content_reports`;**只能插自己的、读不到任何人的**举报
- [ ] 设置页与登录页都能打开隐私政策 / 用户协议;注册页有同意提示
- [ ] production 测试包能连 Supabase、能 Apple/Google/邮箱登录、能删账号(环境变量没漏)
- [ ] 产物含 `PrivacyInfo.xcprivacy`;bundleId / package 与内测一致
- [ ] `registration_open=true` 时,全新用户可注册登录并走完核心流程(模拟审核员)
- [ ] 客户端无任何密钥;删除 / 举报写入全在服务端

---

## 8. 明确不做(范围纪律)

- ✗ 找回密码 / 完整账号资料管理(第三方登录规避;删除是唯一硬要求,已做)
- ✗ 深链自动捕获邀请码 / universal links(留下一迭代)
- ✗ IAP / 付费墙(首版纯免费)
- ✗ 微信登录、英文 i18n、国内迁移(后续阶段)
- ✗ 举报后台审核流 / 自动下架(本步只做"能举报 + 能在 Dashboard 看")

> 如对实现有更优建议,先说明再改,不要默默扩大范围。

---

> 做完 Stage 2,应用内就具备了上架两个商店所需的全部合规要素(可删号 / 可举报 / 可见隐私条款 / 正式构建)。配合《物料清单》填好后台,即可进入 Step 7 §4 出包提审。

# 施工提示词 · 内测脚手架:登录 + 邀请码 + 限额(App 版 · Step 5)

> 用途:粘贴给 Claude Code 作为开发任务规格。
> 栈:React Native + Expo · Supabase(Auth + Edge Function)· OpenAI
> 前置:Step 0–4 已完成(多空间产品可用,但此前是用一个测试用户登录在跑)。
> 目标产物:正式接入登录;**无有效邀请码进不来**;邀请码一次性、记录邀请关系;**全局激活上限**兜住总人数;每人**最多 3 个空间**;邀请好友名额(种子 2-3 / 受邀 1)。做完即可把码发给第一批内测用户。
> 关联文档:`docs/内测准入与成本控制方案.md`(规则以它为准)。
> 安全原则:**所有"准入/核销/限额"判断必须在服务端做(Edge Function + service role 或 SECURITY DEFINER),绝不信任客户端**。

---

## 0. 给 Claude Code 的前置说明

- 这是安全敏感的一步。邀请码校验、账号创建、码核销、全局上限**必须原子化地在服务端完成**;客户端只负责收集输入和展示结果。
- 所有限制(是否需要邀请码、全局上限 N、每人空间上限)做成**集中配置 / 可一键关闭**的脚手架——正式版要能直接放开,别把限制逻辑散进各业务模块。
- 按 §7 顺序逐片做,每片停下让我验证;**每片都试着"弄坏它"**(见 §6 验收)。
- UI 参考 `docs/学径App交互原型.html`:登录页、申请内测二维码、我的页的"邀请好友"。

---

## 1. 先补一点库结构

邀请码要能区分"种子码(给的额度多)"和"普通码(额度 1)",给 `invite_codes` 加一列:

```sql
alter table public.invite_codes
  add column if not exists grants_quota integer not null default 1;
```

含义:谁用了这个码,谁就获得 `grants_quota` 个自己的邀请名额。普通码=1;你手动放的种子码=3。

**手动放种子码**(你创始人在 Supabase 跑,然后把 code 通过微信小号发出去):
```sql
insert into public.invite_codes (code, grants_quota) values
  ('LX-SEED-A1', 3), ('LX-SEED-A2', 3), ('LX-SEED-A3', 3);
-- created_by 留空 = 你发的种子码
```

---

## 2. 邀请码激活 + 建号(服务端,核心)

新建 Edge Function `redeem-invite`(用 service role)。入参:`{ code, email, password }`。逻辑(尽量放在一个事务/RPC 里,避免并发重复用码):

1. 查 `invite_codes`:code 存在、`active=true`、`used_by is null`?否则报"邀请码无效或已被使用"。
2. **全局上限**:`select count(*) from app_users` ≥ `ACTIVATION_CAP`(配置常量,如 80)?是 → 报"内测名额已满"。
3. 用 Supabase Admin API 创建账号(`email`/`password`,**email_confirm=true 直接确认**,免邮件往返)。`handle_new_user` 触发器会自动建 `app_users` 行。
4. 更新该用户的 `app_users`:`invite_quota = code.grants_quota`、`is_seed = (code.grants_quota >= 2)`、`invited_by = code.created_by`。
5. 核销码:`update invite_codes set used_by=新用户, used_at=now(), active=false where code=...`。
6. **给新用户生成他自己的邀请码**:按 `invite_quota` 条,插入 `invite_codes(code=随机串, created_by=新用户, grants_quota=1)`。
7. 返回成功(客户端随后用 email/password 登录;或直接返回 session)。

> 任一步失败要回滚,别出现"账号建了但码没核销""码核销了但账号没建"的中间态。

**配置项集中放一处**(env 或一张 `app_config` 表):`INVITE_REQUIRED`(是否需要码)、`ACTIVATION_CAP`(全局上限)、`SPACE_LIMIT`(空间上限)。正式版把 `INVITE_REQUIRED` 关掉、CAP 调大即可。

---

## 3. 登录 / 激活 / 申请 页面

- **激活(注册)**:输入 **邀请码 + 邮箱 + 密码** → 调 `redeem-invite` → 成功后登录进 App。
- **登录(老用户)**:邮箱 + 密码 → `supabase.auth.signInWithPassword`。
- **申请内测**:弹小号二维码 + 微信号(参考原型登录页"申请内测名额")。
- 一个页面用 Tab/切换 容纳"登录 / 激活"两种即可。
- 退出登录(我的页)→ 回到此页。

> 注:本步用邮箱+密码,最省事。手机号 OTP 更贴合大陆用户但要接短信服务,留作后续。

---

## 4. 邀请好友(我的页,Step 4 占位处补上)

- 读 `invite_codes where created_by = auth.uid()`,显示:剩余名额、每个码及其状态(待使用 / 已被谁激活)。
- 每个码可复制 / 分享。
- 受邀用户(quota=1)和种子用户(quota=2-3)走同一套展示,只是码数量不同。
- 文案参考原型"邀请好友"卡;说明"每码限 1 人"。
- RLS:用户只能看自己创建的码(策略已在初始化 SQL 里:`invite_codes_select_own`)。

---

## 5. 空间数量上限(3)

两层一起做(客户端给体验,服务端做真拦截):

1. **客户端**:新建空间前 `count` 当前空间数,≥ `SPACE_LIMIT(3)` 则弹友好提示(参考原型上限弹窗:"内测期最多 3 个,先专注当下的,正式版会放开,可先归档或删一个"),不进新建流程。
2. **服务端硬拦**(防绕过):加一个 before insert 触发器:
```sql
create or replace function public.enforce_space_limit()
returns trigger language plpgsql as $$
begin
  if (select count(*) from public.spaces where user_id = new.user_id) >= 3 then
    raise exception 'SPACE_LIMIT_REACHED';
  end if;
  return new;
end; $$;
create trigger trg_space_limit before insert on public.spaces
  for each row execute function public.enforce_space_limit();
```
正式版放开 = `drop trigger trg_space_limit on public.spaces;`(这就是"一键关闭")。

---

## 6. RLS 最终化(收口)

真实多用户上线前,过一遍所有表的 RLS:
- 逐表确认 select/insert/update/delete 都被正确策略覆盖,没有"裸奔"的表。
- `invite_codes`:用户只读自己创建的;**激活/核销只走 `redeem-invite`(service role)**,客户端不能直接写。
- 拿两个不同账号交叉测:A 绝对看不到、改不了 B 的任何空间/单元/提问/码。

---

## 7. 建议开发顺序(每片停下来让我验证)

1. 库结构:加 `grants_quota` 列;放几个种子码。
2. `redeem-invite` Edge Function(先用 curl 测:有效码能建号、无效/已用码被拒、超 CAP 被拒)。
3. 登录/激活/申请页面,接 `redeem-invite` 与 `signInWithPassword`;退出登录回此页。
4. 我的页"邀请好友"补上(读自己的码 + 状态)。
5. 空间上限:客户端提示 + 服务端触发器。
6. RLS 最终化 + 双账号交叉测。

---

## 8. 验收标准(重点:试着弄坏它)

- [ ] 没有有效邀请码,进不去
- [ ] 一个码激活成功后,**再用同一个码激活会被拒**
- [ ] 把 `ACTIVATION_CAP` 临时设小(如 2),超过后**新激活被拒**("名额已满")
- [ ] 新用户激活后,在"我的"里看到自己应得的名额(种子 3 / 受邀 1),数量正确
- [ ] 已建满 3 个空间时,新建被拦(客户端提示友好;**即使绕过客户端,服务端触发器也拦得住**)
- [ ] 两个账号交叉:互相看不到、改不了对方的数据
- [ ] App 端代码里没有任何密钥;激活/核销逻辑全在服务端
- [ ] 限制项集中在配置里,理论上能一键放开

---

## 9. 明确不做(范围纪律)

- ✗ 手机号 OTP / 第三方登录(本步用邮箱+密码)
- ✗ 找回密码、改密码等完整账号管理(内测够用即可,后续补)
- ✗ 正式版的注册/订阅体系(本步是内测脚手架,正式版会整体替换)
- ✗ 学习提醒 / 推送(V2)

如对实现有更优建议,先说明再改,不要默默扩大范围。

---

> 做完 Step 5,功能就齐了。下一步是 **Step 6 部署**:用 EAS 出包、发给内测用户(这时才需要处理苹果账号那一摊)。到那步我们再细聊。

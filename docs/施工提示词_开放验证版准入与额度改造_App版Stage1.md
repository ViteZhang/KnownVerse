# 施工提示词 · 开放验证版:登录 + 准入 + 额度改造(App 版 · Stage 1)

> 用途:粘贴给 Claude Code 作为开发任务规格。
> 栈:React Native + Expo · Supabase(Auth + Postgres + Edge Function)· OpenAI
> 前置:Stage 0(8 点迭代 PRD)已完成合并;当前在跑的是 Step 5 的**内测脚手架**(邮箱+密码 + 一次性邀请码门槛 + 全局上限 N + 硬编码空间上限 3)。**本步把它整体替换为"开放验证版"。**
> 目标产物:① 第三方一键登录(Apple + Google,邮箱密码保留兜底);② 注册不再需要邀请码(开放注册 + 安全阀);③ 空间额度从硬编码 3 改为**可累加的 per-user 额度**;④ 邀请从一次性码改为**可复用邀请码 + 双边奖励 + 封顶**;⑤ token 用量监控。
> 关联文档:《方案 · 海外华语验证阶段》(规则以它为准)、《施工提示词 Step 5》(被本步替换的脚手架)、`supabase 初始化 SQL`。
> 安全原则:**额度 / 邀请 / 核销的判断与写入全部在服务端(SECURITY DEFINER 函数 / service role),客户端绝不能改自己的额度字段。**

---

## 0. 给 Claude Code 的前置说明

- **先读现有代码再动手**:Step 5 的 `redeem-invite` Edge Function、`invite_codes` 表、`enforce_space_limit` 触发器、登录/激活页、"我的·邀请好友"页、`handle_new_user` 触发器、`app_users` 表结构。**别重写能用的部分**,只改本文指明的地方。
- 按 §8 顺序**逐切片**做,每片停下让我真机验收;**每片都试着"弄坏它"**(见 §9)。
- 这一步把"封闭内测脚手架"换成"开放验证版",**逻辑位置整体搬家**:邀请从"准入门槛"变成"额度激励"。账号创建从"`redeem-invite` 用 Admin API 建号"改为"Supabase OAuth 直接建号 + `handle_new_user` 镜像"。
- **不扩大范围**:微信登录、会员付费/IAP、邀请反作弊、英文 i18n、国内迁移本步都不做(见 §10)。有更优实现先说明再改。

### 已锁定的默认值(写死前先确认无误)

| 项 | 值 |
|---|---|
| 免费基础额度 `base_space_quota` | **2** |
| 被邀请者甜头 `referral_bonus` | 首次被邀请 **+1**(2 → 3) |
| 邀请他人累加 `invite_space_bonus` | 每成功 1 人 +1,**封顶 +3**(邀请途径最多到 5 个空间) |
| 会员额度 `member_space_quota` | 预埋,本步**恒 0** |
| 付费 / IAP | 本步**不上**,只留字段 |

---

## 1. 数据模型:可累加的空间额度

把"空间上限"从硬编码 3 改成 `app_users` 上**可累加、可审计、可重算**的四个来源,效果额度用 generated 列自动求和。

```sql
-- 1.1 四个额度来源(可叠加)
alter table public.app_users
  add column if not exists base_space_quota   integer not null default 2,
  add column if not exists referral_bonus     integer not null default 0,  -- 被邀请甜头(0/1)
  add column if not exists invite_space_bonus integer not null default 0,  -- 邀请他人累加(0..3)
  add column if not exists member_space_quota integer not null default 0;  -- 预埋,本步恒 0

-- 1.2 有效额度 = 四者之和(自动一致,改不乱)
alter table public.app_users
  add column if not exists space_quota integer
    generated always as
      (base_space_quota + referral_bonus + invite_space_bonus + member_space_quota) stored;

-- 1.3 每用户一个持久、可复用的邀请码
alter table public.app_users
  add column if not exists referral_code text unique;
```

> 设计意图:`space_quota` 永远 = 四个来源之和,不存在"手动改一个数改漏了"的问题。未来上会员只动 `member_space_quota`,上促销只动 `base_space_quota`,互不干扰——这正是为后续付费预留的累加接口。

---

## 2. 空间上限触发器:改读 `space_quota`,不再写死 3

替换 Step 5 那个硬编码 `>= 3` 的触发器:

```sql
create or replace function public.enforce_space_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_quota integer;
begin
  select space_quota into v_quota from public.app_users where id = new.user_id;
  if (select count(*) from public.spaces where user_id = new.user_id) >= coalesce(v_quota, 2) then
    raise exception 'SPACE_LIMIT_REACHED';
  end if;
  return new;
end; $$;
-- 触发器本身若已存在(Step 5 建过)无需重建,replace 函数体即可生效。
```

> 客户端那层"建空间前先 count、满了弹友好提示"保留,但**判断依据从常量 3 改为读 `app_users.space_quota`**。服务端触发器仍是真拦截(绕过客户端也拦得住)。

---

## 3. `handle_new_user`:新用户自动给基础额度 + 邀请码

改造现有 `handle_new_user`,让**任何来源(OAuth / 邮箱)新建的用户**都自动:base_space_quota=2 + 分配唯一 referral_code。

```sql
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_code text; v_ok boolean := false;
begin
  insert into public.app_users (id, display_name, base_space_quota)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'name', split_part(coalesce(new.email,''),'@',1)),
          2)
  on conflict (id) do nothing;

  -- 分配唯一 referral_code(碰撞重试)
  while not v_ok loop
    v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
    begin
      update public.app_users set referral_code = v_code
       where id = new.id and referral_code is null;
      v_ok := true;
    exception when unique_violation then
      v_ok := false;  -- 换码重试
    end;
  end loop;
  return new;
end; $$;
```

**对已存在的老用户做一次性回填**(他们还没有 referral_code):

```sql
do $$
declare r record; v_code text;
begin
  for r in select id from public.app_users where referral_code is null loop
    loop
      v_code := upper(substr(md5(random()::text || clock_timestamp()::text),1,8));
      begin
        update public.app_users set referral_code = v_code where id = r.id;
        exit;
      exception when unique_violation then continue;
      end;
    end loop;
  end loop;
end $$;
```

> 邀请码字母表先用 8 位 hex 够用;日后想避开易混字符(0/O/1/I)再换,不影响逻辑。

---

## 4. 邀请:可复用 + 双边奖励 + 封顶(服务端 RPC)

废弃 Step 5 的"一次性码核销"模型。新模型:每人一个**持久可复用**的 `referral_code`;被邀请者注册后,客户端调一个 **SECURITY DEFINER 的 RPC** `apply_referral` 来应用邀请关系。**必须服务端做**——因为要改邀请者(别人)的额度行,RLS 会拦普通客户端,SECURITY DEFINER 内置校验后安全越过 RLS。

```sql
create or replace function public.apply_referral(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_invitee uuid := auth.uid();
  v_inviter uuid;
  v_already uuid;
begin
  if v_invitee is null then
    return jsonb_build_object('applied', false, 'reason', 'not_authenticated');
  end if;

  select invited_by into v_already from public.app_users where id = v_invitee;
  if v_already is not null then               -- 幂等:已被邀请过,直接无操作返回
    return jsonb_build_object('applied', false, 'reason', 'already_referred');
  end if;

  select id into v_inviter from public.app_users
   where referral_code = upper(trim(p_code));
  if v_inviter is null then
    return jsonb_build_object('applied', false, 'reason', 'invalid_code');
  end if;

  if v_inviter = v_invitee then               -- 禁止自邀
    return jsonb_build_object('applied', false, 'reason', 'self_referral');
  end if;

  -- 给被邀请者:记录关系 + 甜头 +1(带 race 守卫)
  update public.app_users
     set invited_by = v_inviter, referral_bonus = 1
   where id = v_invitee and invited_by is null;
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'already_referred');
  end if;

  -- 给邀请者:累加 +1,封顶 3
  update public.app_users
     set invite_space_bonus = least(invite_space_bonus + 1, 3)
   where id = v_inviter;

  return jsonb_build_object('applied', true);
end $$;

revoke all on function public.apply_referral(text) from public;
grant execute on function public.apply_referral(text) to authenticated;
```

客户端调用:`supabase.rpc('apply_referral', { p_code })`,在用户**成功登录之后**调一次(见 §6)。

> 处置旧物:`invite_codes` 表与 `redeem-invite` Edge Function **不再用于公开流程**。为降风险**保留旧表不动**(历史记录),但登录/注册不再走它。无需迁移内测期老码。

---

## 5. 登录改造:Apple + Google + 邮箱兜底

**账号创建改由 Supabase OAuth 直接完成**(不再走 `redeem-invite` 的 Admin 建号)。

**分工**:
- **你本人(在各控制台)**:在 Apple Developer 配 Service ID + Key、在 Google Cloud 配 OAuth Client,把凭据填进 **Supabase Dashboard → Authentication → Providers**(Apple / Google)。这步只有你能做,我可把每个字段填什么列给你。
- **Claude Code(客户端 + 配置)**:接登录页。

客户端实现要点:
- **Apple**:iOS 上优先用 `expo-apple-authentication` 拿 identityToken,再 `supabase.auth.signInWithIdToken({ provider: 'apple', token })`(原生体验最好)。Apple 规则:既然提供第三方社交登录,Sign in with Apple 必须并列存在——本就要做。
- **Google**:用 `expo-auth-session` / `signInWithOAuth({ provider:'google' })`,redirect 走 app scheme deep link 回 App。
- **邮箱兜底**:保留 `signInWithPassword`(老用户)和可选的 `signUp`(新用户走 OAuth 为主,邮箱注册留作兜底;`handle_new_user` 已覆盖额度与邀请码分配)。
- **登录页清理**:**移除**"邀请码激活" Tab、"申请内测"微信二维码入口(那是内测脚手架)。登录页变成:Apple / Google 两个主按钮 + "用邮箱登录"次入口 + 一个可选的"有邀请码?"入口(见 §6)。
- 退出登录 → 回登录页。

---

## 6. 开放注册 + 邀请码的捕获时机

**6.1 开放注册(拆门槛)**
- 等价于关掉 `INVITE_REQUIRED`:登录页不再要求任何码即可注册登录。
- **安全阀**:在 `app_config`(或现有配置处)加 `registration_open boolean default true`。客户端进入登录页前读它;为 false 时,**隐藏注册/登录入口并提示"注册暂时已满,请稍后再来"**。这是应急刹车(token 成本异常时一键收紧),日常为 true。Step 5 的 `ACTIVATION_CAP` 可保留为可选的第二道(按 `count(app_users)` 卡),但**默认放到很大或不启用**,不挡正常注册。

**6.2 邀请码捕获(本步只做"手动输入"这一条,够用)**
- 在登录页放一个可选入口"有邀请码?"→ 用户粘贴码 → 客户端**先存在本地内存/状态**。
- 用户**成功登录后**,若本地暂存了邀请码且本人 `invited_by` 为空 → 调 `supabase.rpc('apply_referral', { p_code })` 一次 → 按返回的 `applied/reason` 给轻提示(成功:"已为你和邀请人各解锁 1 个空间";已被邀请过/无效:静默或轻提示)。
- **深链自动捕获(`https://.../invite/XXXX` 点开即填)= 加分项,本步不做**(universal links 配置 fiddly),留到下一迭代。先手动输入,验证逻辑正确即可。

---

## 7. "我的 · 邀请好友"页改造

替换 Step 5 那套"剩余名额 + 每个一次性码状态"的展示,改为持久邀请码模型:

- 显示**我的专属邀请码**(`app_users.referral_code`),一键复制 / 系统分享。
- 显示**已成功邀请人数** = `count(app_users where invited_by = 我)`。
- 显示**已解锁空间**:当前 `space_quota`,并标注来源(基础 2 / 被邀请 +`referral_bonus` / 邀请他人 +`invite_space_bonus`),以及**邀请途径还能解锁几个**(`3 - invite_space_bonus`)。
- 文案体现新规则:"把邀请码发给朋友,每邀请 1 位成功注册,你和 TA 各解锁 1 个学习空间(邀请最多再解锁 3 个)。"
- RLS:这些都是读自己的 `app_users` 行,现有策略已覆盖。

**空间上限弹窗文案**也同步改(不再说"内测期/正式版"):
> "你已用满当前可创建的学习空间。邀请好友可再解锁,后续也会有会员解锁更多。想换方向?可先归档或删掉一个。"

---

## 8. 额度字段的写入收口(安全关键)

防止用户自己改额度字段给自己加空间。额度列**只能由 SECURITY DEFINER 函数 / service role 写**,客户端连自己的额度列都不能 update。

```sql
-- 普通用户对 app_users 只能改安全列(显示名、关于我记忆);额度列一律不可改
revoke update on public.app_users from authenticated;
grant update (display_name, memory) on public.app_users to authenticated;
```

> `handle_new_user` 与 `apply_referral` 是 SECURITY DEFINER,以属主身份运行,不受上面 grant 限制,照常写额度。现有 app_users 的行级 RLS(`id = auth.uid()`)保留,与列级 grant 叠加生效。**确认 `memory` 列存在**(Stage 0 用户记忆模块已加);若你的"关于我"页还更新别的列,把那些列名补进 grant。

---

## 9. token 用量监控(取代全局上限 N 的成本可见性)

开放注册后没有 N 兜底了,必须**看得见用量**。做一个最小日志 + 日汇总。

```sql
create table if not exists public.llm_usage (
  id bigint generated always as identity primary key,
  user_id uuid,
  task text, tier text, model text,
  prompt_tokens int, completion_tokens int, total_tokens int,
  created_at timestamptz not null default now()
);
alter table public.llm_usage enable row level security;
-- 不开放给客户端:只 service role 写、你在 Dashboard 看;不建普通用户策略 = 客户端读不到

create or replace view public.llm_usage_daily as
  select date_trunc('day', created_at) as day,
         count(*) as calls, sum(total_tokens) as total_tokens
  from public.llm_usage group by 1 order by 1 desc;
```

- 在 `callLLM()` / `ai-task` Edge Function 里,**每次 OpenAI 调用返回后**,用响应里的 `usage` 字段写一行 `llm_usage`(service role)。失败不阻塞主流程(best-effort,catch 后打日志)。
- 本步**只做"看得见"**:你在 Supabase 查 `llm_usage_daily` 即可掌握每日量级。自动告警/熔断留到真有量再加。

---

## 10. 建议开发顺序(每片停下来让我验证)

1. **数据模型**:§1 四组件 + generated `space_quota` + `referral_code`;§2 触发器改读额度;§3 `handle_new_user` 改造 + 老用户回填。(先纯 SQL,手动改额度值试拦截。)
2. **邀请 RPC**:§4 `apply_referral`(先用两个测试账号 + `supabase.rpc` 手测:有效码双边 +1、自邀拒、重复幂等、封顶 3)。
3. **登录改造**:§5 Apple + Google + 邮箱兜底;清理内测入口。(你先在 Dashboard 配好 provider 凭据。)
4. **开放注册 + 邀请捕获**:§6 `registration_open` 安全阀 + 登录后调 `apply_referral`。
5. **我的·邀请好友**:§7 改成持久码 + 解锁来源展示;空间上限弹窗文案。
6. **额度写入收口**:§8 列级 grant;双账号交叉测(改不了对方、也改不了自己的额度列)。
7. **token 监控**:§9 `llm_usage` 表 + 视图 + 在 Edge Function 写入。

---

## 11. 验收标准(重点:试着弄坏它)

- [ ] 新用户用 **Apple / Google** 登录都能进;`handle_new_user` 给了 `base_space_quota=2` + 一个 `referral_code`
- [ ] 新用户默认能建 2 个空间;**建第 3 个被拦**(客户端友好提示;**绕过客户端,服务端触发器也拦**)
- [ ] 带邀请码注册:被邀请者额度变 **3**(2+1),邀请者 `invite_space_bonus` **+1**
- [ ] 同一被邀请者**重复**调 `apply_referral` → 只生效一次(幂等,第二次 `already_referred`)
- [ ] **自己邀请自己** / 已被邀请者再被邀请 → 拒绝,额度不变
- [ ] 邀请第 4 人后,邀请者 `invite_space_bonus` **停在 3**(封顶生效)
- [ ] 客户端尝试直接 `update app_users set base_space_quota=99 where id=自己` → **被拒**(无列权限)
- [ ] `registration_open=false` → 登录/注册入口关闭,提示"注册暂停";设回 true 恢复
- [ ] 每次 AI 调用后 `llm_usage` 有记录;`llm_usage_daily` 出当日 calls / total_tokens
- [ ] 两账号交叉:看不到、改不了对方的空间/单元/提问/额度/邀请码
- [ ] App 端无任何密钥;额度/邀请写入全在服务端

---

## 12. 明确不做(范围纪律)

- ✗ **微信登录**(待国内主体)
- ✗ **会员付费 / IAP**(仅预埋 `member_space_quota` 字段,本步恒 0)
- ✗ **邀请反作弊风控**(封顶 +3 兜底,先观察;多账号自邀暂不拦)
- ✗ **深链自动捕获邀请码 / universal links**(本步用手动输入;深链留下一迭代)
- ✗ **找回密码 / 完整账号管理**(第三方登录基本规避)
- ✗ **英文 i18n、国内迁移**(后续阶段)

> 如对实现有更优建议,先说明再改,不要默默扩大范围。

---

> 做完 Stage 1,产品就从"封闭内测脚手架"变成"开放验证版"。下一步是 Stage 2 上架前置(隐私政策 / 苹果开发者账号 / 商店元数据)与 Stage 3 出包上架(TestFlight External → App Store / Google Play)——见《方案 · 海外华语验证阶段》第五节。

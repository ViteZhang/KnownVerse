# 自定义邮件发信配置 · 阿里云 → Supabase(开放验证版)

> 目的:把注册确认邮件的发件人从 "Supabase Auth" 换成「知识宇宙」,用你自己的阿里云邮件服务发,
> 解除 Supabase 自带测试邮件的限频(每小时几封)、提升送达率(少进垃圾箱)。
> ⚠️ **SMTP 密码不要贴进聊天**,直接填进 Supabase 后台。

---

## 0. 先选用哪个阿里云产品

| 产品 | 适不适合 | SMTP 主机 |
|---|---|---|
| **邮件推送 DirectMail**(推荐) | 专为「验证码/通知」这类触发邮件设计,送达率高、可加 DKIM | `smtpdm.aliyun.com`(国内地域)/ `smtpdm-ap-southeast-1.aliyun.com`(新加坡地域) |
| 企业邮箱 Alimail | 也能用,但本质是人用的邮箱,批量触发不如上者 | `smtp.qiye.aliyun.com` |

> 海外华语验证,建议 **DirectMail + 新加坡地域**(发往海外更稳)。下面按 DirectMail 写;
> 用企业邮箱的话只是主机/用户名不同(见 §3 备注)。

---

## 1. 你需要先准备 / 获取的信息(清单)

- [ ] 你的**主域名**(例:`dreamerlab.cn`)
- [ ] 给发信用的**子域名**(例:`mail.dreamerlab.cn`)—— 建议单独子域,不影响主域收信
- [ ] **发信地址**(例:`noreply@mail.dreamerlab.cn`)
- [ ] 该发信地址的 **SMTP 密码**(在阿里云控制台为这个地址单独设,不是阿里云账号密码)
- [ ] 你 DirectMail 开通的**地域**(国内 / 新加坡)→ 决定 SMTP 主机
- [ ] 能改这个域名 **DNS 解析**的权限(加 SPF / DKIM / 域名验证记录)

---

## 2. 阿里云 DirectMail 控制台配置(一次性)

1. 开通 **邮件推送 DirectMail**(选好地域,海外建议新加坡)。
2. **发信域名** → 新建域名 `mail.dreamerlab.cn` → 控制台会给你一组 DNS 记录,去你的域名解析处全部加上:
   - **SPF**:TXT,值形如 `v=spf1 include:spf.dm.aliyun.com ~all`
   - **DKIM**:TXT,主机记录 `dkim._domainkey`,值是控制台给的公钥串
   - **域名所有权验证**:控制台给的一条 TXT(`_dmverify` 之类)
   - **(建议)_dmarc**:TXT,主机 `_dmarc`,值 `v=DMARC1; p=none; rua=mailto:你的邮箱`
   - 加完回控制台点**验证**,等全部「验证通过」(DNS 生效可能要几分钟到几十分钟)。
3. **发信地址** → 新建 → 填 `noreply@mail.dreamerlab.cn`,类型选**触发**(Transactional)。
4. 给这个发信地址**设置 SMTP 密码**(记住它,下一步填进 Supabase)。

---

## 3. Supabase 后台填 SMTP

**Dashboard → Authentication → (Settings 区) SMTP Settings → 打开 Enable Custom SMTP**,按下表填:

| Supabase 字段 | 填什么 |
|---|---|
| Sender email | `noreply@mail.dreamerlab.cn`(= 你的发信地址) |
| Sender name | `知识宇宙` |
| Host | `smtpdm-ap-southeast-1.aliyun.com`(新加坡)或 `smtpdm.aliyun.com`(国内)|
| Port | `465`(SSL);若发不出再试 `587` |
| Username | `noreply@mail.dreamerlab.cn`(= 发信地址全名,**不是**只填 noreply)|
| Password | 你在 §2.4 设的 **SMTP 密码**(直接填这里,别发给别人)|
| Minimum interval | 默认即可 |

> 备注(企业邮箱方案):Host 用 `smtp.qiye.aliyun.com`、Port `465`、Username 用完整邮箱
> (如 `noreply@dreamerlab.cn`)、Password 用该邮箱的客户端授权码/密码。

填完 **Save**,然后在 Supabase 里发一封测试(或直接在 App 注册一个新邮箱)验证能收到、发件人显示「知识宇宙」。

---

## 4. 邮件正文品牌化(加上 App 信息)

**Dashboard → Authentication → Email Templates → Confirm signup**:

- **Subject(标题)**:`【知识宇宙】请确认你的注册邮箱`
- **Message body(正文,HTML)** 参考:

```html
<h2>欢迎加入知识宇宙 👋</h2>
<p>你正在用这个邮箱注册「知识宇宙」——从一个目标开始,边学边问。</p>
<p>点下面的按钮确认邮箱,即可开始:</p>
<p><a href="{{ .ConfirmationURL }}"
      style="display:inline-block;padding:12px 20px;background:#1C1F26;color:#fff;border-radius:8px;text-decoration:none;">
   确认邮箱并进入知识宇宙</a></p>
<p style="color:#888;font-size:12px;">如果不是你本人操作,忽略这封邮件即可。</p>
```

> `{{ .ConfirmationURL }}` 是 Supabase 注入的确认链接,别删。

---

## 5. 手机端确认体验:两种,挑一个

**A. 现状(最简,已可用,无需我改代码)**
用户手机点确认链接 → Safari 打开 → Supabase 服务端确认邮箱 → 回跳 `learnpath://auth-callback`
打开 App(可能显示一下空白)。**邮箱此刻已确认** → 用户回 App 用邮箱+密码登录即可,暂存的邀请码登录后照常应用。

**B. 进阶:6 位验证码(OTP,体验最顺,需要我加客户端代码)**
把确认邮件模板改成显示验证码(`{{ .Token }}`),App 注册后弹「输入验证码」页,调
`supabase.auth.verifyOtp({ email, token, type: 'signup' })`。全程不跳出 App、不依赖深链,
移动端最干净。**想要这个告诉我,我加一个验证码输入页 + verifyOtp 调用(约半小时活)。**

---

## 6. 配完回执(照抄勾选)

- [ ] DirectMail 发信域名 DNS(SPF/DKIM/验证)全部「验证通过」
- [ ] 发信地址已建、SMTP 密码已设
- [ ] Supabase Custom SMTP 已填并 Save,测试邮件能收到、发件人=「知识宇宙」
- [ ] Confirm signup 模板标题/正文已品牌化
- [ ] 决定手机端确认走 A(现状)还是 B(OTP,要我接)

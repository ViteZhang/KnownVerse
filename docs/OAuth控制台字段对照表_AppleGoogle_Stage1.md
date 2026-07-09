# OAuth 控制台字段对照表 · Apple + Google(开放验证版 Stage1 §5)

> 用途:照此在 Apple Developer / Google Cloud / Supabase Dashboard 三处把凭据配好。
> 配完告诉 Claude Code,他接客户端登录代码(装 expo-apple-authentication + 出原生包)。
> 这一步只有你能做(涉及你的开发者账号)。**每个框填什么,下面都写死了。**

---

## 0. 通用值(先抄下来,后面到处用)

| 名称 | 值 |
|---|---|
| Supabase 项目 ref | `nfvsbyvlovvpmowklbtn` |
| Supabase 回调地址(Apple/Google 都填它) | `https://nfvsbyvlovvpmowklbtn.supabase.co/auth/v1/callback` |
| Supabase 域名(JS origin 用) | `https://nfvsbyvlovvpmowklbtn.supabase.co` |
| iOS Bundle ID | `cn.dreamerlab.learnpath.app` |
| Android 包名 | `cn.dreamerlab.learnpath.app` |
| App 自定义 scheme(深链) | `learnpath` |
| App 深链回跳地址(Google 用) | `learnpath://auth-callback` |

> 说明:**Apple 走 iOS 原生**(`expo-apple-authentication` → identityToken → `signInWithIdToken`),
> **Google 走浏览器 OAuth**(`signInWithOAuth` → 系统浏览器 → Supabase 回调 → 深链回 App)。
> 两条路径所需配置不同,下面分开列。

---

## 1. Apple(iOS 原生登录)

Apple 规则:App 提供了第三方社交登录,就**必须**并列提供 Sign in with Apple。这是上架硬性要求。

### 1A. Apple Developer → Certificates, Identifiers & Profiles

**① App ID(标识你的 App)**
| 字段 | 填什么 |
|---|---|
| Identifier(Bundle ID) | `cn.dreamerlab.learnpath.app`(应已存在,EAS 出包时建的) |
| Capabilities | 勾选 **Sign In with Apple** |

> 纯 iOS 原生流程(本步采用)**只需要上面这一步**:App ID 开启 Sign in with Apple。
> 下面的 Service ID + Key(1B/1C)只有将来要做「网页版 / 安卓上的 Apple 登录」才需要——本步可先跳过。

### 1B.(可选,网页/安卓才需)Service ID
| 字段 | 填什么 |
|---|---|
| Identifier | 形如 `cn.dreamerlab.learnpath.signin`(自取,**不能**与 Bundle ID 相同) |
| Sign In with Apple → Configure → Domains | `nfvsbyvlovvpmowklbtn.supabase.co` |
| Sign In with Apple → Configure → Return URLs | `https://nfvsbyvlovvpmowklbtn.supabase.co/auth/v1/callback` |

### 1C.(可选,配合 1B)Key
| 字段 | 填什么 |
|---|---|
| Keys → 新建 Key | 勾选 **Sign In with Apple**,下载 `.p8`(只能下一次,存好) |
| 记录 | Key ID、你的 Team ID |

### 1D. Supabase Dashboard → Authentication → Providers → **Apple**
| 字段 | 填什么 |
|---|---|
| Enable Sign in with Apple | **打开** |
| **Authorized Client IDs**(关键,原生流程靠它) | `cn.dreamerlab.learnpath.app`(你的 Bundle ID) |
| Service ID / Secret Key | 留空即可(本步纯原生不需要;做了 1B/1C 才填) |

> 原理:原生流程里,Apple 发给 App 的 identityToken 的 `aud` 字段 = Bundle ID;
> Supabase 拿这个 token 校验时,会比对 **Authorized Client IDs** 里有没有这个 Bundle ID。
> 所以这一格**必须**填 Bundle ID,否则会报 audience 不匹配。

---

## 2. Google(浏览器 OAuth 登录)

本步 Google 用 `signInWithOAuth({ provider:'google' })`:打开系统浏览器 → Google 授权 →
回到 Supabase 回调 → Supabase 再用深链 `learnpath://auth-callback` 把会话送回 App。
所以 Google Cloud 只需配**一个 Web 类型的 OAuth Client**。

### 2A. Google Cloud Console → APIs & Services → OAuth consent screen
| 字段 | 填什么 |
|---|---|
| User Type | External |
| App name | 知识宇宙(或英文名,海外验证建议英文) |
| User support email / Developer contact | 你的邮箱 |
| Scopes | 加 `.../auth/userinfo.email`、`.../auth/userinfo.profile`、`openid` |
| Publishing status | 验证期可先 Testing + 把测试者邮箱加进 Test users;放量前再 Publish |

### 2B. Google Cloud → Credentials → Create Credentials → **OAuth client ID**
| 字段 | 填什么 |
|---|---|
| Application type | **Web application** |
| Name | `LearnPath Supabase Web`(自取) |
| Authorized JavaScript origins | `https://nfvsbyvlovvpmowklbtn.supabase.co` |
| Authorized redirect URIs | `https://nfvsbyvlovvpmowklbtn.supabase.co/auth/v1/callback` |
| 创建后记录 | **Client ID**、**Client Secret** |

> 注意:类型选 **Web application**,不是 iOS/Android。因为回调先打到 Supabase 域名(Web),
> 不是直接打回 App。App 那段回跳由 Supabase 用深链完成,不需要 Google 端配深链。

### 2C. Supabase Dashboard → Authentication → Providers → **Google**
| 字段 | 填什么 |
|---|---|
| Enable Sign in with Google | **打开** |
| Client ID (for OAuth) | 2B 拿到的 **Client ID** |
| Client Secret (for OAuth) | 2B 拿到的 **Client Secret** |
| Skip nonce check | 保持默认(关) |

---

## 3. Supabase → Authentication → URL Configuration(两者都要)

| 字段 | 填什么 |
|---|---|
| Site URL | `learnpath://auth-callback`(或留你的官网,不影响 App) |
| **Redirect URLs**(允许回跳的白名单,必须加) | `learnpath://auth-callback` |

> Google 浏览器流程结束时,Supabase 要把会话回跳到 `learnpath://auth-callback`;
> 这个地址不在白名单里会被拒。Apple 原生流程不经过浏览器回跳,可不依赖它,但加上无害。

---

## 4. 客户端 / app.json(配完凭据后由 Claude Code 来做,这里先告知影响面)

- 安装 `expo-apple-authentication`(Apple 原生按钮 + identityToken)。
- `app.json` 加该插件;iOS 需要 **Sign In with Apple** entitlement —— 因 `ios/` 是预构建目录,
  要 `npx expo prebuild -p ios` 重新生成 entitlement,再重出原生包(EAS build 或本地 `expo run:ios`)。
- `scheme` 已是 `learnpath`(无需改);Google 回跳用 `learnpath://auth-callback`。
- 登录页加 Apple / Google 两个主按钮,邮箱降为次入口(目前是邮箱为主,接好后调整版式)。

---

## 5. 配完给 Claude Code 的回执(照抄勾选)

- [ ] Apple App ID 已开 Sign In with Apple
- [ ] Supabase Apple provider:Authorized Client IDs = `cn.dreamerlab.learnpath.app`,已 Enable
- [ ] Google OAuth consent screen 已建,测试者邮箱已加(若 Testing)
- [ ] Google Web OAuth Client 已建,redirect URI = Supabase 回调,Client ID/Secret 已填进 Supabase Google provider
- [ ] Supabase URL Configuration → Redirect URLs 已加 `learnpath://auth-callback`

> 这五项打齐,告诉 Claude Code「OAuth 控制台配好了」,他接 Apple/Google 客户端代码并指导你重出原生包。

# 部署说明 · EAS 出包与内测分发(Step 6)

> 用途:把功能完整的 App 发到第一批内测用户手机上。
> 栈:React Native + Expo · EAS(Build / Submit / Update)。
> 你的第一批用户 iPhone + Android 都有 → **先发 Android(免费、当天),同时启动苹果账号,iOS 随后跟上**。
> 分工:**Claude Code** 负责配置与命令(app.json / eas.json / 环境变量 / 跑 eas);**你本人** 负责账号、付费、Apple 登录输密码、在 App Store Connect 管测试者。我(对话里)随时陪你排错。

---

## 0. 一次性前置(Claude Code 做,你旁边看)

1. 注册一个 **Expo 账号(免费)**;装 EAS CLI;`eas login`;`eas build:configure`(生成 `eas.json`)。
2. `app.json` 配齐:`name`、`slug`、**`android.package`** 和 **`ios.bundleIdentifier`**(如 `com.aiyo.xuejing`)、`version`、图标、启动屏。
3. **环境变量打进构建**(最关键、最容易漏):把 `EXPO_PUBLIC_SUPABASE_URL`、`EXPO_PUBLIC_SUPABASE_ANON_KEY` 配进 EAS 构建环境(`eas.json` 的 env 或 EAS 环境变量),否则**打出来的包连不上 Supabase,装上能开但功能全废**。OpenAI key 不在 App 里(在 Edge Function),无需打包。
4. `eas.json` 里准备一个 **internal/preview** 构建档:`"distribution": "internal"`,Android 设 `"buildType": "apk"`。

> 让 Claude Code 配完后,先只跑 Android(下一节),别一上来同时碰 iOS。

---

## 1. Track A · Android(先做,免费,当天可发)

1. **(Claude Code)** `eas build -p android --profile preview` → EAS 云端出一个 **APK + 一个分发链接/二维码**。
2. **(你)** 把链接通过微信发给 Android 内测用户 → 他们手机打开 → 下载 APK → 允许"未知来源"安装 → 打开 App。
3. 不需要任何账号、不花钱。这条当天就能让 Android 那批人用上、开始给你反馈。

> Android 没有"审核"这道坎,侧载即用——这也是面向大陆 Android 用户的常规做法(Google Play 大陆本来也用不了)。

---

## 2. Track B · iOS / TestFlight(并行启动,有等待期)

**这条的账号步骤是你本人做的,Claude Code 不能替你注册/付费/输密码。**

1. **(你 · 现在就去启动)** 注册 **苹果开发者账号($99/年)**:developer.apple.com → Enroll。**审批有时要一两天,所以越早启动越好**,别等 Android 跑完才开始。
2. **(Claude Code)** `app.json` 配好 `ios.bundleIdentifier`;`eas.json` 的 preview 档。
3. **(Claude Code 跑 + 你配合)** `eas build -p ios --profile preview` → 过程中 Apple 登录处**你本人输账号密码**,EAS 自动处理证书与签名(你不用手动碰 Xcode 证书那套)。
4. **(Claude Code)** `eas submit -p ios --latest` → 上传到 App Store Connect → 处理约 10–15 分钟。
   - 也可以用一条 `npx testflight` 把 build + submit 合并成一步(它会引导你过 Apple 凭据)。
5. **(你 · 在 App Store Connect 里)** TestFlight → 建一个**内部测试组**(Internal Testing)→ 把内测用户作为你账号下的用户加进来 → 他们收到邮件 → 装 **TestFlight** App → 装你的 App。
   - **内部测试组:最多 100 人、无需审核、处理完即可用**——内测初期用这个最快。
   - 如果人数会超 100,或你想用"一条邀请链接公开发",改用 **External Testing**(最多 1 万人),但要先过一道**轻量 Beta App Review**(通常几小时)。

---

## 3. 贯穿全程的几个关键点

- **OTA 热更新(强烈建议装上)**:装 `expo-updates` 后,日常 JS / UI / 文案的小修小补用 `eas update --channel preview` 推送,内测用户重开 App 就更新,**不用每次都重新出包/重新上传**。只有动到原生模块才需要重新 build。对你单人快速迭代极其省时。
- **环境变量(再强调)**:见 §0.3。装上的包连不上 Supabase 99% 是这里没配对。
- **版本号**:每次提交 TestFlight,build number 要递增(EAS 可设 `autoIncrement` 自动管理)。
- **图标 / 启动屏**:发给别人前放上你自己的图标 + splash,哪怕简单也比默认占位体面。
- **内测准入仍然生效**:用户装上后,看到的是你 Step 5 做的"邀请码激活"门——所以发包之前,确认你已经在 Supabase 放好种子码、并准备好通过微信小号发给这批人。

---

## 4. 你的行动顺序(建议)

1. 让 Claude Code 做 §0 前置 + §1 Android 构建 → 拿到 APK 链接,**先发给 Android 测试者**,反馈先跑起来。
2. **同时**你本人去注册苹果开发者账号(并行,因为有审批等待)。
3. 账号下来后,让 Claude Code 跑 §2 的 iOS build + submit,你在 Apple 登录处输密码、在 App Store Connect 配 TestFlight 内部测试者,把 iPhone 那批人接上。
4. 之后日常小修用 `eas update` OTA 推,大改(原生)才重新出包。

---

## 5. 我能做 / 你必须做(再说清楚)

| 谁 | 做什么 |
|---|---|
| Claude Code / 我 | app.json、eas.json、环境变量、所有 eas 命令、排错、OTA 配置 |
| 你本人 | 注册 Expo(免费)、注册苹果开发者(付费)、付款、Apple 登录输密码、App Store Connect 加测试者、点提交/分发 |

---

> 到这一步,你就完成了从一句产品想法到"内测用户手机上能跑的 App"的全过程。发出去之后,反馈、问题、要改的地方,随时回来,我们继续迭代(很多都能靠 OTA 当天推给用户)。

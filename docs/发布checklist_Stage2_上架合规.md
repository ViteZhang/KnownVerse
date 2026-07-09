# 发布 Checklist · Stage 2 上架合规补全

> 配套《施工提示词_上架合规补全_App版Stage2》。本步只补合规与构建缺口,不改业务逻辑。
> 出 production 测试包前,逐条确认。

## 一、后端(Supabase)

- [ ] **执行迁移**(SQL Editor,各一次,幂等):
  - `supabase/migrations/0007_delete_account.sql` —— `delete_my_account()` 原子删除 RPC
  - `supabase/migrations/0008_content_reports.sql` —— `content_reports` 表 + RLS(只插自己、不可读)
- [ ] **部署 Edge Function**:`supabase functions deploy delete-account`
  - `config.toml` 已设 `[functions.delete-account] verify_jwt = true`(只允许本人调用)
  - 函数依赖平台自动注入的 `SUPABASE_URL` / `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY`
- [ ] **registration_open = true**(审核期硬要求):
  - `select value from app_config where key='registration_open';` 应为 `true`
  - 应急刹车关闭注册前,确认不在审核窗口
- [ ] **预置 demo 审核账号**:已激活邮箱 + 1 个示例空间;账号密码填进《物料清单》§9 审核备注

## 二、法务链接(代码)

- [ ] `src/lib/legal.ts` 的 `LEGAL_LINKS.privacy` / `.terms` 已替换为《物料清单》§8 托管后的**真实 URL**(当前为占位)
- [ ] 真机确认:**设置页**「条款与隐私」、**关于知识宇宙**、**登录/注册页底部同意行** 三处都能打开

## 三、构建(EAS)

- [ ] `eas.json` production 档:iOS `distribution: store`、Android `buildType: app-bundle`(AAB)、`autoIncrement: true`
- [ ] `app.json`:`name=知识宇宙` / `version` / 图标 / 启动屏到位;`ios.bundleIdentifier` 与 `android.package` **沿用内测包不变**(`cn.dreamerlab.learnpath.app`)
- [ ] 环境变量已打进 production 构建(`eas.json > build.production.env` 含 `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY`)
- [ ] 产物含 `ios/LearnPath/PrivacyInfo.xcprivacy`(已在 Xcode 工程 Resources 中;声明 UserDefaults / SystemBootTime / FileTimestamp,无 tracking)
- [ ] **先出 production 测试包自验**:能连 Supabase、能 Apple/Google/邮箱登录、能删账号 → 再 `eas submit`

## 四、真机验收(试着弄坏它,对照 §7)

- [ ] 设置 → 账号管理 → 删除账号;二次确认需键入「删除」;删完登不回、数据查不到
- [ ] 删除后 `select user_id from llm_usage where ...` 对应行 **user_id 变 null**(统计保留、身份去关联)
- [ ] 删除中途失败不留脏数据(RPC 单事务原子;auth 删除失败可重试)
- [ ] AI 回答处(单元实时回答 / 提问记录)能举报 → 写入 `content_reports`;客户端**读不到任何举报**
- [ ] 双账号交叉:A 不能写/读 B 的举报
- [ ] 客户端无任何密钥;删除 / 举报写入全在服务端

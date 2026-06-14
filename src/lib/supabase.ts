// Supabase JS client（React Native / Expo 版）
//
// 设计要点（对应开工书 §2）：
// - App 直接读写 Supabase 数据库，受 RLS 约束；只有 AI 调用走 Edge Function。
// - 这里用的是「anon key」（公开可分发的密钥，靠 RLS 保护数据），
//   不是服务端密钥；OpenAI / service_role 等敏感密钥永远不会出现在客户端。
// - URL / anon key 从环境变量读取（EXPO_PUBLIC_* 会被 Expo 注入到 app）。
import 'react-native-url-polyfill/auto';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

/** 环境变量是否已正确配置（用于界面上做可视化自检）。 */
export const isSupabaseConfigured =
  supabaseUrl.length > 0 && supabaseAnonKey.length > 0;

/** 仅用于界面展示的 URL（不展示 anon key）。 */
export const supabaseUrlForDisplay = supabaseUrl;

if (!isSupabaseConfigured) {
  console.warn(
    '[supabase] 缺少 EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY，请在项目根目录的 .env 中配置后重启 dev server。',
  );
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    // RN 没有 localStorage，用 AsyncStorage 持久化会话（为后续 Auth 步骤铺路）。
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    // 移动端不走 URL 回调，关闭以避免无谓的解析。
    detectSessionInUrl: false,
  },
});

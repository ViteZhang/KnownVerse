// 开放注册安全阀(开放验证版 Stage1 §6.1):读 app_config.registration_open。
//
// 应急刹车:token 成本异常时你在 Dashboard 把它置 false 即可关闭注册/登录入口,
// 日常为 true。登录页未登录也要读,故 app_config 的 RLS 对 anon 放开 select。
import { supabase } from '@/lib/supabase';

export async function isRegistrationOpen(): Promise<boolean> {
  const { data, error } = await supabase
    .from('app_config')
    .select('value')
    .eq('key', 'registration_open')
    .maybeSingle();
  // 默认放行:配置读不到/异常时不误伤正常注册(安全阀只在显式 false 时收紧)。
  if (error || !data) return true;
  return data.value !== false;
}

// 纯积分制:余额读取 + 用户端积分动作(《终版》§3、§4)。App 版,镜像 Web lib/credits.ts。
// 余额走 get_credit_status(服务端 auth.uid() 认人),签到/兑换/建空间扣费走各自 RPC。
// 客户端只读余额;一切写入在服务端 SECURITY DEFINER 函数里。
import { supabase } from '@/lib/supabase';

export type CreditStatus = {
  free: number;
  paid: number;
  balance: number;
  freeCap: number;
  checkinCredits: number;
  checkedToday: boolean;
};

export async function getCreditStatus(): Promise<CreditStatus | null> {
  try {
    const { data, error } = await supabase.rpc('get_credit_status');
    if (error || !data?.ok) return null;
    return {
      free: data.free ?? 0,
      paid: data.paid ?? 0,
      balance: data.balance ?? 0,
      freeCap: data.free_cap ?? 100,
      checkinCredits: data.checkin_credits ?? 5,
      checkedToday: Boolean(data.checked_today),
    };
  } catch {
    return null;
  }
}

export type ClaimResult = { ok: boolean; granted: number; capped: boolean; reason?: string };

export async function claimDaily(): Promise<ClaimResult> {
  try {
    const { data, error } = await supabase.rpc('claim_daily_credits');
    if (error || !data) return { ok: false, granted: 0, capped: false, reason: 'network' };
    return {
      ok: Boolean(data.ok),
      granted: data.granted ?? 0,
      capped: Boolean(data.capped),
      reason: data.reason,
    };
  } catch {
    return { ok: false, granted: 0, capped: false, reason: 'network' };
  }
}

export type RedeemResult = { ok: boolean; credits?: number; reason?: string };

export async function redeemCode(code: string): Promise<RedeemResult> {
  try {
    const { data, error } = await supabase.rpc('redeem_credit_code', { p_code: code });
    if (error || !data) return { ok: false, reason: 'network' };
    return { ok: Boolean(data.ok), credits: data.credits, reason: data.reason };
  } catch {
    return { ok: false, reason: 'network' };
  }
}

export type SpendResult = { ok: boolean; balance?: number; reason?: string; needed?: number };

// 建空间扣费(§5.3):访谈开始前调,idem=客户端一次性字符串(重试不重扣)。
export async function spendSpaceCreation(idem: string): Promise<SpendResult> {
  try {
    const { data, error } = await supabase.rpc('spend_space_creation', { p_idem: idem });
    if (error || !data) return { ok: false, reason: 'network' };
    return { ok: Boolean(data.ok), balance: data.balance, reason: data.reason, needed: data.needed };
  } catch {
    return { ok: false, reason: 'network' };
  }
}

export type LedgerRow = {
  id: number;
  delta: number;
  reason: string;
  balance_after: number | null;
  created_at: string;
};

export async function fetchLedger(limit = 100): Promise<LedgerRow[]> {
  try {
    const { data, error } = await supabase
      .from('credit_ledger')
      .select('id,delta,reason,balance_after,created_at')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error || !data) return [];
    return data as LedgerRow[];
  } catch {
    return [];
  }
}

// 公开积分配置(建空间成本 / 上限等),读 billing_config_public;失败用锁定默认。
export type PublicCosts = {
  cost_space_creation: number;
  cost_unit_generation: number;
  cost_ask_ai: number;
  welcome_credits: number;
  daily_checkin_credits: number;
  free_balance_cap: number;
  referral_credits: number;
  space_hard_cap: number;
};

const COSTS_FALLBACK: PublicCosts = {
  cost_space_creation: 50,
  cost_unit_generation: 10,
  cost_ask_ai: 1,
  welcome_credits: 150,
  daily_checkin_credits: 5,
  free_balance_cap: 100,
  referral_credits: 50,
  space_hard_cap: 50,
};

export async function fetchPublicCosts(): Promise<PublicCosts> {
  try {
    const { data } = await supabase.from('billing_config_public').select('*').single();
    return { ...COSTS_FALLBACK, ...(data ?? {}) };
  } catch {
    return COSTS_FALLBACK;
  }
}

export const REASON_LABEL: Record<string, string> = {
  welcome_bonus: '注册新手包',
  daily_checkin: '每日签到',
  referral_invitee: '接受邀请',
  referral_inviter: '邀请好友',
  redeem_code: '兑换激活码',
  space_creation: '新建学习空间',
  unit_generation: '生成学习单元',
  ask_ai: '划词问 AI',
  refund: '退回积分',
};

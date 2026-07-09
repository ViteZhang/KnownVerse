// Edge Function: paddle-webhook —— 商业化 Phase 3 · Slice 2「灵魂链路」。
// (《施工提示词_网页版商业化_积分制Phase3》§5 + §7)
//
// 职责:接收 Paddle Billing 的 webhook,验签 + 事件去重 + 写三处真源
//   (subscriptions / user_credits / app_users.member_space_quota)。
//   全程 service role 写库;客户端永远不碰这条链路。
//
// 安全原则:
//   - 验签只在这里(webhook secret 存 Edge Function secret,绝不进前端 bundle)。
//   - 验不过直接 401,零写库。
//   - 事件去重(paddle_events)保证 webhook 重放不重复发积分。
//   - 处理成功后才记 paddle_events;中途异常返回非 2xx 让 Paddle 重试(配合去重,重试安全)。
//
// 环境变量(Supabase Edge Function secret,§12 由你在控制台配):
//   PADDLE_WEBHOOK_SECRET —— Paddle 通知密钥(pdl_ntfset_... / whsec_...),用于 HMAC 验签
//   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY —— 平台自动注入
//
// 部署后在 Paddle 后台把 webhook 目标 URL 指向本函数地址(§12)。

import { createClient } from 'npm:@supabase/supabase-js@2';

// ────────────────────────────────────────────────────────────
// 验签:Paddle-Signature 头形如  ts=1700000000;h1=<hex hmac-sha256>
// 签名载荷 = `${ts}:${rawBody}`,密钥 = webhook secret。
// ────────────────────────────────────────────────────────────
function parseSignature(header: string): { ts: string; h1: string } | null {
  const parts: Record<string, string> = {};
  for (const seg of header.split(';')) {
    const i = seg.indexOf('=');
    if (i > 0) parts[seg.slice(0, i).trim()] = seg.slice(i + 1).trim();
  }
  if (!parts.ts || !parts.h1) return null;
  return { ts: parts.ts, h1: parts.h1 };
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyPaddleSignature(
  rawBody: string,
  sigHeader: string | null,
  secret: string,
): Promise<boolean> {
  if (!sigHeader) return false;
  const parsed = parseSignature(sigHeader);
  if (!parsed) return false;
  const signedPayload = `${parsed.ts}:${rawBody}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signedPayload));
  const computed = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return timingSafeEqualHex(computed, parsed.h1.toLowerCase());
}

// ────────────────────────────────────────────────────────────
// 主处理
// ────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });

  const secret = Deno.env.get('PADDLE_WEBHOOK_SECRET');
  if (!secret) {
    console.error('[paddle-webhook] 缺少 PADDLE_WEBHOOK_SECRET');
    return new Response('server misconfigured', { status: 500 });
  }

  // 1) 原始 body + 验签。必须用原始字符串验签,不能先 JSON.parse 再 stringify(会改字节)。
  const rawBody = await req.text();
  const sigHeader = req.headers.get('Paddle-Signature');
  const ok = await verifyPaddleSignature(rawBody, sigHeader, secret);
  if (!ok) {
    console.warn('[paddle-webhook] 验签失败,拒绝');
    return new Response('invalid signature', { status: 401 });
  }

  let event: any;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response('bad json', { status: 400 });
  }

  const eventId: string | undefined = event?.event_id;
  const eventType: string | undefined = event?.event_type;
  const data: any = event?.data ?? {};
  if (!eventId || !eventType) return new Response('missing event fields', { status: 400 });

  const url = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const admin = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    // 2) 事件去重:已处理过 → 直接 200,不重复发积分/解锁。
    const { data: seen } = await admin
      .from('paddle_events')
      .select('event_id')
      .eq('event_id', eventId)
      .maybeSingle();
    if (seen) {
      return new Response(JSON.stringify({ ok: true, deduped: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 读 billing_config 单一真源(发放量 / 空间上限 / 加购包大小 / price id)。
    const { data: cfg, error: cfgErr } = await admin
      .from('billing_config')
      .select(
        'member_monthly_credits, member_space_cap, credit_pack_amount, space_pack_amount, price_credit_pack, price_space_pack',
      )
      .eq('id', true)
      .single();
    if (cfgErr || !cfg) throw new Error('读 billing_config 失败: ' + (cfgErr?.message ?? 'no row'));

    // 3) 按事件类型分派。
    switch (eventType) {
      case 'subscription.created':
      case 'subscription.updated':
      case 'subscription.resumed': {
        // 只在 status=active 时授予权益;其余 status 的 updated 走各自分支(下面 past_due/canceled)。
        const status: string = data?.status ?? '';
        if (status === 'active' || eventType === 'subscription.resumed') {
          await activateMembership(admin, cfg, event, eventId);
        } else if (status === 'past_due') {
          await setSubStatus(admin, data, 'past_due', eventId);
        } else if (status === 'canceled' || status === 'paused') {
          await revokeMembership(admin, data, status === 'paused' ? 'canceled' : 'canceled', eventId);
        } else {
          // trialing / 其他:仅登记订阅行,不动积分/空间。
          await upsertSubscription(admin, data, status || 'none', eventId);
        }
        break;
      }
      case 'subscription.past_due': {
        // 宽限:不回收权益,积分/空间维持到 period_end,等 dunning。
        await setSubStatus(admin, data, 'past_due', eventId);
        break;
      }
      case 'subscription.canceled':
      case 'subscription.paused': {
        await revokeMembership(admin, data, 'canceled', eventId);
        break;
      }
      case 'transaction.completed': {
        // 一次性加购:积分包 → purchased_balance +=;空间包 → addon_space_bonus +=(均幂等)。
        await handleOneTimePurchase(admin, cfg, data, eventId);
        break;
      }
      default:
        // 其余事件本 Phase 不处理,但仍登记去重,避免 Paddle 反复重试。
        break;
    }

    // 4) 处理成功 → 登记事件(此后重放会在第 2 步被拦)。
    await admin
      .from('paddle_events')
      .insert({ event_id: eventId, event_type: eventType });

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (e) {
    // 任何异常返回非 2xx → Paddle 重试;因为尚未登记 paddle_events,重试会重新处理(去重不会误拦)。
    console.error('[paddle-webhook] 处理异常:', e);
    return new Response('processing error', { status: 500 });
  }
});

// ────────────────────────────────────────────────────────────
// 帮助函数:从 Paddle 订阅事件里取 user_id / period_end / 标识
// ────────────────────────────────────────────────────────────
function extractUserId(data: any): string | null {
  // 结账时通过 customData:{ user_id } 回传;Paddle 在事件里放在 data.custom_data.user_id。
  return data?.custom_data?.user_id ?? null;
}

function extractPeriodEnd(data: any): string | null {
  return data?.current_billing_period?.ends_at ?? data?.next_billed_at ?? null;
}

async function upsertSubscription(admin: any, data: any, status: string, _eventId: string) {
  const userId = extractUserId(data);
  if (!userId) throw new Error('订阅事件缺少 custom_data.user_id');
  const row: any = {
    user_id: userId,
    status,
    tier: 'pro',
    current_period_end: extractPeriodEnd(data),
    paddle_subscription_id: data?.id ?? null,
    paddle_customer_id: data?.customer_id ?? null,
    updated_at: new Date().toISOString(),
  };
  const { error } = await admin.from('subscriptions').upsert(row, { onConflict: 'user_id' });
  if (error) throw new Error('写 subscriptions 失败: ' + error.message);
}

async function setSubStatus(admin: any, data: any, status: string, _eventId: string) {
  // 只改 status,不动积分/空间(宽限期)。
  await upsertSubscription(admin, data, status, _eventId);
}

// 会员激活:订阅真源 active + 发放会员积分 + 空间上限到 member_space_cap。
async function activateMembership(admin: any, cfg: any, event: any, eventId: string) {
  const data = event.data;
  const userId = extractUserId(data);
  if (!userId) throw new Error('订阅事件缺少 custom_data.user_id');
  const periodEnd = extractPeriodEnd(data);

  // (a) 订阅真源
  await upsertSubscription(admin, data, 'active', eventId);

  // (b) 发放会员月度积分:granted 重置为 member_monthly_credits,period 跟 Paddle next_billed_at。
  //     续费事件同样走这里,自然刷新。granted 用 SET 语义 = 幂等。
  const { error: ucErr } = await admin
    .from('user_credits')
    .upsert(
      {
        user_id: userId,
        granted_balance: cfg.member_monthly_credits,
        current_period_end: periodEnd,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' },
    );
  if (ucErr) throw new Error('发放会员积分失败: ' + ucErr.message);

  // 读回当前余额记流水(idem_key=event_id,重放不重复记)。
  const { data: uc } = await admin
    .from('user_credits')
    .select('granted_balance, purchased_balance')
    .eq('user_id', userId)
    .single();
  await admin.from('credit_ledger').insert({
    user_id: userId,
    delta: cfg.member_monthly_credits,
    reason: 'grant_member',
    idem_key: eventId,
    balance_after: (uc?.granted_balance ?? 0) + (uc?.purchased_balance ?? 0),
  }).then((r: any) => {
    // 唯一键冲突(重放)忽略;其余错误抛出。
    if (r.error && !String(r.error.code).includes('23505')) throw new Error('记 grant_member 流水失败: ' + r.error.message);
  });

  // (c) 解锁空间:member_space_quota = member_space_cap - 2(地板 2 基础额度),
  //     总额度 space_quota(generated)自动到 member_space_cap;与邀请奖励自然叠加。
  const memberQuota = Math.max(0, (cfg.member_space_cap ?? 50) - 2);
  const { error: spErr } = await admin
    .from('app_users')
    .update({ member_space_quota: memberQuota })
    .eq('id', userId);
  if (spErr) throw new Error('解锁空间失败: ' + spErr.message);
}

// 会员失效:订阅 canceled + 回收空间;积分不强制清零,靠 ensure_credit_period 下周期回落免费额度。
async function revokeMembership(admin: any, data: any, status: string, eventId: string) {
  const userId = extractUserId(data);
  if (!userId) throw new Error('订阅事件缺少 custom_data.user_id');

  await upsertSubscription(admin, data, status, eventId);

  const { error } = await admin
    .from('app_users')
    .update({ member_space_quota: 0 })
    .eq('id', userId);
  if (error) throw new Error('回收空间失败: ' + error.message);
}

// 一次性加购(积分包 / 空间包)。
async function handleOneTimePurchase(admin: any, cfg: any, data: any, eventId: string) {
  const userId = extractUserId(data);
  if (!userId) {
    console.warn('[paddle-webhook] transaction.completed 缺少 user_id,跳过');
    return;
  }
  // 订阅首期付款也会发 transaction.completed(带 subscription_id);那不是加购,跳过。
  if (data?.subscription_id) return;

  const priceIds: string[] = (data?.items ?? [])
    .map((it: any) => it?.price?.id ?? it?.price_id)
    .filter(Boolean);

  const isCreditPack = cfg.price_credit_pack && priceIds.includes(cfg.price_credit_pack);
  const isSpacePack = cfg.price_space_pack && priceIds.includes(cfg.price_space_pack);

  if (isCreditPack) {
    // 幂等:先占坑流水(idem_key=event_id);已存在 → 说明加过,跳过增量。
    const { error: ledErr } = await admin.from('credit_ledger').insert({
      user_id: userId,
      delta: cfg.credit_pack_amount,
      reason: 'purchase',
      idem_key: eventId,
      balance_after: null, // 增量场景先不精算 after,审计以 delta 为准
    });
    if (ledErr) {
      if (String(ledErr.code).includes('23505')) return; // 重放,已加过
      throw new Error('记 purchase 流水失败: ' + ledErr.message);
    }
    // 未冲突 → 真正加购(持久桶)。
    const { data: uc } = await admin
      .from('user_credits')
      .select('purchased_balance')
      .eq('user_id', userId)
      .single();
    const { error: incErr } = await admin
      .from('user_credits')
      .update({
        purchased_balance: (uc?.purchased_balance ?? 0) + cfg.credit_pack_amount,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', userId);
    if (incErr) throw new Error('加购积分失败: ' + incErr.message);
  } else if (isSpacePack) {
    // 空间包(Slice 6 §11):加到持久分量 addon_space_bonus(取消会员不清零)。
    // 幂等:先占坑一条 delta=0 的流水(idem_key=event_id)作去重标记;已存在则跳过增量。
    const { error: ledErr } = await admin.from('credit_ledger').insert({
      user_id: userId,
      delta: 0,
      reason: 'space_pack',
      idem_key: eventId,
      balance_after: null,
    });
    if (ledErr) {
      if (String(ledErr.code).includes('23505')) return; // 重放,已加过
      throw new Error('记 space_pack 流水失败: ' + ledErr.message);
    }
    const { data: au } = await admin
      .from('app_users')
      .select('addon_space_bonus')
      .eq('id', userId)
      .single();
    const { error: incErr } = await admin
      .from('app_users')
      .update({ addon_space_bonus: (au?.addon_space_bonus ?? 0) + cfg.space_pack_amount })
      .eq('id', userId);
    if (incErr) throw new Error('加购空间失败: ' + incErr.message);
  }
}

import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { supabase } from '@/lib/supabase';

export type SubmitFeedbackInput = {
  content: string;
  contact?: string;
};

export type SubmitFeedbackResult = {
  ok: boolean;
  error: string | null;
};

export async function submitFeedback(
  input: SubmitFeedbackInput,
): Promise<SubmitFeedbackResult> {
  const content = input.content.trim();
  const contact = input.contact?.trim() || null;

  if (!content) return { ok: false, error: '请先写下你的反馈' };

  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session?.user) return { ok: false, error: '请先登录后再提交反馈' };

  const { error } = await supabase.from('feedback').insert({
    user_id: session.user.id,
    content,
    contact,
    app_version: Constants.expoConfig?.version ?? null,
    platform: Platform.OS,
  });

  if (error) {
    console.warn('[feedback] submit failed', error);
    return { ok: false, error: '提交失败，请稍后再试' };
  }

  return { ok: true, error: null };
}

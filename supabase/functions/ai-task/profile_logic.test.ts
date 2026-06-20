// 档案动态层纯逻辑离线单测(施工·第二优先二 §4①)。
// 验证「把 AI 的 Merge Patch 合并进 dynamic」这一确定性环节:去重 / 互斥联动 /
// 证据保全 / 状态更新,以及 §6.2 动态画像转写。不依赖 LLM 或 DB。
//
// 运行:deno test supabase/functions/ai-task/profile_logic.test.ts
import { assertEquals, assert } from 'jsr:@std/assert@1';
import {
  buildDynamicSnippet,
  buildEventDigest,
  buildWeakPointsSnippet,
  mergeSemanticPatch,
  normKey,
} from './profile_logic.ts';

Deno.test('normKey 归一化(大小写/空白)', () => {
  assertEquals(normKey('  RAG 与  微调 '), 'rag 与 微调');
  assertEquals(normKey(null), '');
});

Deno.test('mergeSemanticPatch: 空 dynamic + add 概念与薄弱点', () => {
  const out = mergeSemanticPatch(
    {},
    {
      mastered_concepts: { add: [{ concept: 'Token 与上下文窗口', confidence: 'high' }] },
      weak_points: {
        add: [
          {
            topic: 'RAG 与微调选型',
            evidence: ['反复提问 3 次仍要求举例'],
            evidence_refs: ['q_1', 'q_2'],
            status: 'open',
            severity: 'medium',
          },
        ],
      },
    },
  );
  assertEquals(out.mastered_concepts.length, 1);
  assertEquals(out.mastered_concepts[0].confidence, 'high');
  assert(out.mastered_concepts[0].first_seen_at); // 自动补时间戳
  assertEquals(out.weak_points.length, 1);
  assertEquals(out.weak_points[0].status, 'open');
  assertEquals(out.weak_points[0].evidence_refs, ['q_1', 'q_2']);
});

Deno.test('mergeSemanticPatch: 文本归一化去重(不重复 add)', () => {
  const prev = {
    mastered_concepts: [
      { concept: 'RAG', confidence: 'medium', first_seen_at: 't', updated_at: 't' },
    ],
  };
  const out = mergeSemanticPatch(prev, {
    mastered_concepts: { add: [{ concept: ' rag ', confidence: 'high' }] },
  });
  assertEquals(out.mastered_concepts.length, 1); // 归一化后视为同一概念,不重复
  assertEquals(out.mastered_concepts[0].confidence, 'medium'); // 既存项不被 add 覆盖
});

Deno.test('mergeSemanticPatch: 同主题 weak_point 再现 → 合并证据而非重复', () => {
  const prev = {
    weak_points: [
      {
        topic: '反向传播',
        evidence: ['第一次卡壳'],
        evidence_refs: ['q_1'],
        status: 'open',
        severity: 'medium',
        first_seen_at: 't',
        updated_at: 't',
      },
    ],
  };
  const out = mergeSemanticPatch(prev, {
    weak_points: {
      add: [
        {
          topic: '反向传播',
          evidence: ['再次提问'],
          evidence_refs: ['q_5'],
          status: 'improving',
        },
      ],
    },
  });
  assertEquals(out.weak_points.length, 1);
  assertEquals(out.weak_points[0].evidence, ['第一次卡壳', '再次提问']);
  assertEquals(out.weak_points[0].evidence_refs, ['q_1', 'q_5']);
  assertEquals(out.weak_points[0].status, 'improving'); // 状态推进
});

Deno.test('mergeSemanticPatch: 互斥联动 — resolved 薄弱点生成 mastered', () => {
  const out = mergeSemanticPatch(
    {},
    {
      weak_points: {
        add: [{ topic: '梯度下降', evidence: ['已弄懂'], status: 'resolved' }],
      },
    },
  );
  // resolved 的薄弱点应联动补一条 medium 置信的 mastered_concept
  const m = out.mastered_concepts.find((c: any) => normKey(c.concept) === normKey('梯度下降'));
  assert(m, '应生成对应 mastered_concept');
  assertEquals(m.confidence, 'medium');
});

Deno.test('mergeSemanticPatch: update 按键定位修改', () => {
  const prev = {
    weak_points: [
      { topic: 'A', status: 'open', severity: 'high', first_seen_at: 't', updated_at: 't' },
    ],
  };
  const out = mergeSemanticPatch(prev, {
    weak_points: { update: [{ topic: 'A', status: 'resolved' }] },
  });
  const a = out.weak_points.find((w: any) => w.topic === 'A');
  assertEquals(a.status, 'resolved');
  assertEquals(a.severity, 'high'); // 未提及字段保持不变
});

Deno.test('mergeSemanticPatch: interaction_signals 深度与模式合并(计数不在此处)', () => {
  const out = mergeSemanticPatch(
    { interaction_signals: { recurring_question_patterns: ['要案例'] } },
    {
      interaction_signals: {
        preferred_depth_observed: 'deeper',
        recurring_question_patterns: ['要案例', '要类比'],
      },
    },
  );
  assertEquals(out.interaction_signals.preferred_depth_observed, 'deeper');
  assertEquals(out.interaction_signals.recurring_question_patterns, ['要案例', '要类比']);
});

Deno.test('buildDynamicSnippet: §6.2 模板,空字段整行省略、不输出 null', () => {
  const snippet = buildDynamicSnippet({
    mastered_concepts: [{ concept: 'Token' }],
    weak_points: [
      { topic: 'RAG 选型', status: 'open' },
      { topic: '已解决项', status: 'resolved' }, // resolved 不应进入「需关照」
    ],
    interaction_signals: { preferred_depth_observed: 'deeper' },
  });
  assert(snippet.includes('已掌握'));
  assert(snippet.includes('Token'));
  assert(snippet.includes('RAG 选型'));
  assert(!snippet.includes('已解决项'), 'resolved 薄弱点不应注入');
  assert(snippet.includes('deeper'));
  assert(!snippet.includes('null'));

  assertEquals(buildDynamicSnippet({}), ''); // 空 dynamic → 空片段
  assertEquals(buildDynamicSnippet(null), '');
});

Deno.test('buildWeakPointsSnippet: 仅 open/improving', () => {
  const s = buildWeakPointsSnippet({
    weak_points: [
      { topic: 'X', status: 'open' },
      { topic: 'Y', status: 'improving' },
      { topic: 'Z', status: 'resolved' },
    ],
  });
  assertEquals(s, 'X、Y');
});

Deno.test('buildEventDigest: 完成 + 提问 混合', () => {
  const d = buildEventDigest([
    { type: 'unit_completed', payload: { title: '神经网络入门' } },
    { type: 'question_asked', payload: { questionId: 'q9', selected_text: '反向传播', question: '为什么要链式法则?' } },
  ]);
  assert(d.includes('[完成单元] 神经网络入门'));
  assert(d.includes('反向传播'));
  assert(d.includes('q9'));
});

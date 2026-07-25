// 新建学习空间流程（Step 3 §6.2）：单输入 → 自适应访谈追问。
// 本步范围：到「访谈完成」为止；理解确认页 / 生成路径在后续切片接入。
// 访谈对话只放内存（施工 §3：本步不落库）。
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  extractUserMemory,
  genPath,
  interviewNext,
  InterviewTurn,
  summarizeUnderstanding,
} from '@/lib/ai';
import { fetchPublicCosts, getCreditStatus, spendSpaceCreation } from '@/lib/credits';
import { createSpace, persistPath } from '@/lib/spaces';

// 生成一次性 idem(整个建空间草稿共用,重试不重扣)。RN 无 crypto.randomUUID 兜底。
const newIdem = () =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const C = {
  bg: '#FBFAF8',
  card: '#FFFFFF',
  ink: '#1C1F26',
  inkSoft: '#565B66',
  inkFaint: '#9A9EA8',
  line: '#E7E4DD',
  userBubble: '#2B2F39',
  aiBubble: '#F0EEE9',
  accent: '#B0701A',
} as const;

// 学习类型 → 友好中文(确认页展示用;值与 spaces.learning_type 一致)。
const TYPE_LABEL: Record<string, string> = {
  knowledge_career: '知识职业型',
  skill_practice: '技能练习型',
  exam: '应试型',
  reading_reflection: '思辨阅读型',
};
// 确认页类型 picker 的固定顺序(AI 推断错时用户可改选)。
const TYPE_ORDER = [
  'knowledge_career',
  'skill_practice',
  'exam',
  'reading_reflection',
] as const;

type Step =
  | 'input'
  | 'interview'
  | 'summarizing'
  | 'confirm'
  | 'creating'
  | 'created';

export function NewSpaceFlow({
  visible,
  onClose,
  onOpenPath,
}: {
  visible: boolean;
  onClose: () => void;
  onOpenPath: () => void;
}) {
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollView>(null);

  const [step, setStep] = useState<Step>('input');
  const [initialInput, setInitialInput] = useState('');
  const [history, setHistory] = useState<InterviewTurn[]>([]);
  const [answer, setAnswer] = useState('');
  const [asking, setAsking] = useState(false);
  const [closing, setClosing] = useState('');
  const [error, setError] = useState<string | null>(null);

  // 建空间扣费(《终版》§5.3、§8②):访谈开始前扣 50,须前置讲清、余额不足直接拦。
  const [cost, setCost] = useState(50);
  const [balance, setBalance] = useState<number | null>(null);
  const [charging, setCharging] = useState(false);
  const draftIdem = useRef<string>(newIdem());

  // 每次打开:拉当前余额 + 建空间成本(单一真源 billing_config)。
  useEffect(() => {
    if (!visible) return;
    draftIdem.current = newIdem();
    fetchPublicCosts().then((c) => setCost(c.cost_space_creation));
    getCreditStatus().then((s) => setBalance(s?.balance ?? 0));
  }, [visible]);

  const insufficient = balance != null && balance < cost;

  // 理解确认页（§6.3）：可编辑字段 + 推断（只读展示）。
  const [spaceName, setSpaceName] = useState('');
  const [goalText, setGoalText] = useState('');
  const [baselineText, setBaselineText] = useState('');
  const [timeText, setTimeText] = useState('');
  const [styleText, setStyleText] = useState('');
  const [avoidText, setAvoidText] = useState('');
  const [inferLearningType, setInferLearningType] = useState('');
  const [inferPace, setInferPace] = useState('');
  const [inferDepth, setInferDepth] = useState('');
  // 非编辑字段（保留自摘要，落库时一并写入）。
  const [goalDomain, setGoalDomain] = useState<string | null>(null);
  const [goalDeadline, setGoalDeadline] = useState<string | null>(null);
  // 落库结果（§6.4）。
  const [createdInfo, setCreatedInfo] = useState<{
    phaseCount: number;
    unitCount: number;
  } | null>(null);

  const reset = () => {
    setStep('input');
    setInitialInput('');
    setHistory([]);
    setAnswer('');
    setAsking(false);
    setClosing('');
    setError(null);
    setSpaceName('');
    setGoalText('');
    setBaselineText('');
    setTimeText('');
    setStyleText('');
    setAvoidText('');
    setInferLearningType('');
    setInferPace('');
    setInferDepth('');
    setGoalDomain(null);
    setGoalDeadline(null);
    setCreatedInfo(null);
  };

  const close = () => {
    onClose();
    // 关闭后重置，下次打开是干净的。
    setTimeout(reset, 200);
  };

  const scrollToEnd = () =>
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 50);

  // 访谈结束 → 整理「对你的理解」（§6.3）。
  const doSummarize = useCallback(
    async (firstInput: string, hist: InterviewTurn[]) => {
      setError(null);
      const res = await summarizeUnderstanding(firstInput, hist);
      if (res.error !== null) {
        setError(res.error);
        return; // 停在 summarizing,显示错误 + 重试
      }
      // 访谈结束顺手抽取「关于这个人」的用户级记忆并合并写回（§5.3）。
      // 不 await：记忆是增强项，不阻塞「对你的理解」展示。
      extractUserMemory(firstInput, hist);
      const u = res.data;
      setSpaceName(u.space_name ?? '');
      setGoalDomain(u.static?.goal?.domain ?? null);
      setGoalDeadline(u.static?.goal?.deadline ?? null);
      setGoalText(u.static?.goal?.target_state ?? '');
      setBaselineText(u.static?.baseline?.summary ?? '');
      setTimeText(u.static?.time?.summary ?? '');
      setStyleText((u.static?.preferences?.style ?? []).join('、'));
      setAvoidText((u.static?.preferences?.avoid ?? []).join('、'));
      // 推断值若不在四类内(模型异常/为空),兜底高亮职业型,保证 picker 总有选中项。
      const inferred = u.inferences?.learning_type ?? '';
      setInferLearningType(
        (TYPE_ORDER as readonly string[]).includes(inferred)
          ? inferred
          : 'knowledge_career',
      );
      setInferPace(u.inferences?.pace ?? '');
      setInferDepth(u.inferences?.depth_level ?? '');
      setStep('confirm');
    },
    [],
  );

  // 确认 → 落库 + 生成路径（§6.4）。
  const splitList = (s: string) =>
    s
      .split(/[、,，;；]/)
      .map((x) => x.trim())
      .filter(Boolean);

  const onConfirm = async () => {
    setStep('creating');
    setError(null);

    const staticProfile = {
      goal: {
        domain: goalDomain,
        target_state: goalText.trim(),
        deadline: goalDeadline,
      },
      baseline: { summary: baselineText.trim() },
      time: { summary: timeText.trim() },
      preferences: { style: splitList(styleText), avoid: splitList(avoidText) },
      depth_level: inferDepth || null,
    };
    const learningType = inferLearningType || 'knowledge_career';

    const created = await createSpace({
      spaceName: spaceName.trim() || '我的学习空间',
      learningType,
      staticProfile,
    });
    if (created.error || !created.spaceId) {
      setError(`创建空间失败:${created.error ?? ''}`);
      return;
    }

    const path = await genPath(created.spaceId);
    if (path.error !== null) {
      setError(path.error);
      return;
    }

    const saved = await persistPath(created.spaceId, path.phases);
    if (!saved.ok) {
      setError(`路径保存失败:${saved.error ?? ''}`);
      return;
    }

    setCreatedInfo({
      phaseCount: saved.phaseCount,
      unitCount: saved.unitCount,
    });
    setStep('created');
  };

  // 调一轮 interview_next；nextHistory 是本轮要发送的历史。
  const runTurn = useCallback(
    async (firstInput: string, nextHistory: InterviewTurn[]) => {
      setAsking(true);
      setError(null);
      const res = await interviewNext(firstInput, nextHistory);
      setAsking(false);
      if (res.error !== null) {
        setError(res.error);
        return;
      }
      if (res.status === 'done') {
        setClosing(res.question || '好的,我已经了解得差不多了。');
        setStep('summarizing');
        void doSummarize(firstInput, nextHistory);
        return;
      }
      // ask：把 AI 的问题加进历史。
      setHistory((prev) => [...prev, { role: 'ai', text: res.question }]);
      scrollToEnd();
    },
    [doSummarize],
  );

  // 确认并开始访谈:先在服务端扣 50(§5.3),成功才进访谈;不足则不进入。
  const startInterview = async () => {
    const input = initialInput.trim();
    if (!input || charging || insufficient) return;
    setError(null);
    setCharging(true);
    const paid = await spendSpaceCreation(draftIdem.current);
    setCharging(false);
    if (!paid.ok) {
      if (paid.reason === 'insufficient_credits') {
        setBalance(paid.balance ?? balance ?? 0);
        setError('积分不足,先去签到或兑换激活码再来。');
      } else {
        setError('扣费失败,请稍后再试。');
      }
      return;
    }
    setStep('interview');
    void runTurn(input, []);
    scrollToEnd();
  };

  const sendAnswer = () => {
    const a = answer.trim();
    if (!a || asking) return;
    const nextHistory: InterviewTurn[] = [...history, { role: 'user', text: a }];
    setHistory(nextHistory);
    setAnswer('');
    scrollToEnd();
    void runTurn(initialInput.trim(), nextHistory);
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={close}
      transparent={false}>
      <KeyboardAvoidingView
        style={[styles.root, { paddingTop: insets.top }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* 顶栏 */}
        <View style={styles.topbar}>
          <Text style={styles.topTitle}>
            {step === 'confirm'
              ? '对你的理解'
              : step === 'creating' || step === 'created'
                ? '生成学习路径'
                : '新建学习空间'}
          </Text>
          <Pressable onPress={close} hitSlop={10}>
            <Text style={styles.close}>关闭</Text>
          </Pressable>
        </View>

        {/* 1) 单输入 */}
        {step === 'input' && (
          <ScrollView
            contentContainerStyle={styles.inputPage}
            keyboardShouldPersistTaps="handled">
            <Text style={styles.lead}>你想学什么？</Text>
            <Text style={styles.leadSub}>
              说说你想学什么、现在的基础、想学到什么程度、大概每周多少时间——
              知道得越多,后面问得越少。
            </Text>
            <TextInput
              style={styles.bigInput}
              placeholder="例如:我想转型做 AI 产品经理,有 8 年 PM 经验,大模型没碰过,想 3 个月能写 PRD,每周大概 8 小时…"
              placeholderTextColor={C.inkFaint}
              value={initialInput}
              onChangeText={setInitialInput}
              multiline
              textAlignVertical="top"
            />

            {/* 扣费确认(§8②):访谈开始前扣费,必须前置讲清、余额不足不允许进入。 */}
            <View style={styles.chgCard}>
              <ChgRow k="入学访谈 + 理解摘要 + 路径生成" v="含" />
              <ChgRow k="合计消耗" v={`−${cost} 积分`} total />
              <ChgRow k="当前余额" v={balance == null ? '…' : String(balance)} />
              <ChgRow
                k="完成后剩余"
                v={balance == null ? '…' : String(Math.max(0, balance - cost))}
              />
            </View>
            <Text style={styles.chgWarn}>
              ⚠️ 积分在访谈开始前扣除。中途退出不退还——因为对话已经产生了成本。
            </Text>
            {error && <Text style={styles.errorText}>{error}</Text>}

            <Pressable
              disabled={!initialInput.trim() || charging || insufficient}
              style={[
                styles.primaryBtn,
                (!initialInput.trim() || charging || insufficient) && styles.btnDisabled,
              ]}
              onPress={startInterview}>
              <Text style={styles.primaryBtnText}>
                {insufficient
                  ? `积分不足(还差 ${cost - (balance ?? 0)})`
                  : charging
                    ? '扣费中…'
                    : '确认并开始访谈'}
              </Text>
            </Pressable>
            {insufficient && (
              <Text style={styles.chgOutlet}>
                回首页签到,或在「我的 → 兑换激活码」充值后再来。
              </Text>
            )}
          </ScrollView>
        )}

        {/* 2) 访谈对话 */}
        {step === 'interview' && (
          <View style={styles.chatWrap}>
            <ScrollView
              ref={scrollRef}
              style={styles.chatScroll}
              contentContainerStyle={styles.chatContent}>
              {/* 用户的首段输入作为第一条气泡 */}
              <Bubble role="user" text={initialInput.trim()} />
              {history.map((t, i) => (
                <Bubble key={i} role={t.role} text={t.text} />
              ))}
              {asking && (
                <View style={[styles.bubble, styles.aiBubbleBox, styles.typing]}>
                  <ActivityIndicator size="small" color={C.inkSoft} />
                  <Text style={styles.typingText}>正在思考…</Text>
                </View>
              )}
              {error && <Text style={styles.errorText}>{error}</Text>}
            </ScrollView>

            <View
              style={[
                styles.composer,
                { paddingBottom: insets.bottom + 10 },
              ]}>
              <TextInput
                style={styles.answerInput}
                placeholder="回答…"
                placeholderTextColor={C.inkFaint}
                value={answer}
                onChangeText={setAnswer}
                multiline
                onSubmitEditing={sendAnswer}
              />
              <Pressable
                disabled={!answer.trim() || asking}
                style={[
                  styles.sendBtn,
                  (!answer.trim() || asking) && styles.btnDisabled,
                ]}
                onPress={sendAnswer}>
                <Text style={styles.sendBtnText}>发送</Text>
              </Pressable>
            </View>
          </View>
        )}

        {/* 3) 整理理解中 */}
        {step === 'summarizing' && (
          <View style={styles.donePage}>
            {error ? (
              <>
                <Text style={styles.doneTitle}>整理出错</Text>
                <Text style={styles.doneClosing}>{error}</Text>
                <Pressable
                  style={styles.primaryBtn}
                  onPress={() => doSummarize(initialInput.trim(), history)}>
                  <Text style={styles.primaryBtnText}>重试</Text>
                </Pressable>
              </>
            ) : (
              <>
                <ActivityIndicator color={C.accent} />
                <Text style={styles.doneTitle}>正在整理我对你的理解…</Text>
                <Text style={styles.doneClosing}>{closing}</Text>
              </>
            )}
          </View>
        )}

        {/* 4) 理解确认页：可编辑卡片 + 我的推断 */}
        {step === 'confirm' && (
          <ScrollView
            contentContainerStyle={[
              styles.confirmPage,
              { paddingBottom: insets.bottom + 90 },
            ]}>
            <Text style={styles.confirmIntro}>
              这是我对你的理解,确认后会据此生成专属路径。可直接修改。
            </Text>

            <Field label="空间名称" value={spaceName} onChange={setSpaceName} />
            <Field
              label="学习目标"
              value={goalText}
              onChange={setGoalText}
              multiline
            />
            <Field
              label="起点水平"
              value={baselineText}
              onChange={setBaselineText}
              multiline
            />
            <Field label="可投入时间" value={timeText} onChange={setTimeText} />
            <Field label="偏好(喜欢)" value={styleText} onChange={setStyleText} />
            <Field label="忌讳(避免)" value={avoidText} onChange={setAvoidText} />

            <View style={styles.inferBox}>
              <Text style={styles.inferTitle}>我的推断 · 请纠正我</Text>
              {/* 学习类型可改:推断错会用错模板,点一下就能纠正。 */}
              <View style={styles.typeRow}>
                <Text style={styles.inferLabel}>学习类型</Text>
                <View style={styles.typeChips}>
                  {TYPE_ORDER.map((t) => {
                    const on = inferLearningType === t;
                    return (
                      <Pressable
                        key={t}
                        onPress={() => setInferLearningType(t)}
                        style={[styles.typeChip, on && styles.typeChipOn]}>
                        <Text
                          style={[styles.typeChipText, on && styles.typeChipTextOn]}>
                          {TYPE_LABEL[t]}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
              <InferRow label="建议节奏" value={inferPace} />
              <InferRow label="深度基调" value={inferDepth} />
            </View>

            <Pressable style={styles.primaryBtn} onPress={onConfirm}>
              <Text style={styles.primaryBtnText}>确认,生成学习路径</Text>
            </Pressable>
          </ScrollView>
        )}

        {/* 5) 落库 + 生成路径中 */}
        {step === 'creating' && (
          <View style={styles.donePage}>
            {error ? (
              <>
                <Text style={styles.doneTitle}>出错了</Text>
                <Text style={styles.doneClosing}>{error}</Text>
                <Pressable style={styles.primaryBtn} onPress={close}>
                  <Text style={styles.primaryBtnText}>关闭</Text>
                </Pressable>
              </>
            ) : (
              <>
                <ActivityIndicator color={C.accent} />
                <Text style={styles.doneTitle}>正在为你规划学习路径…</Text>
                <Text style={styles.doneClosing}>
                  按你的目标和背景排阶段与单元,稍等十几秒。
                </Text>
              </>
            )}
          </View>
        )}

        {/* 6) 已生成（占位：路径页 §6.5 接入） */}
        {step === 'created' && (
          <View style={styles.donePage}>
            <Text style={styles.doneTick}>✓</Text>
            <Text style={styles.doneTitle}>学习路径已生成</Text>
            <Text style={styles.doneClosing}>
              共 {createdInfo?.phaseCount ?? 0} 个阶段 ·{' '}
              {createdInfo?.unitCount ?? 0} 个单元,已存入你的空间。
            </Text>
            <Pressable
              style={styles.primaryBtn}
              onPress={() => {
                onClose();
                setTimeout(() => {
                  reset();
                  onOpenPath();
                }, 250);
              }}>
              <Text style={styles.primaryBtnText}>进入学习路径</Text>
            </Pressable>
          </View>
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Field({
  label,
  value,
  onChange,
  multiline,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  multiline?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        style={[styles.fieldInput, multiline && styles.fieldInputMulti]}
        value={value}
        onChangeText={onChange}
        placeholder="（访谈未覆盖,可补充）"
        placeholderTextColor={C.inkFaint}
        multiline={multiline}
        textAlignVertical={multiline ? 'top' : 'center'}
      />
    </View>
  );
}

function InferRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.inferRow}>
      <Text style={styles.inferLabel}>{label}</Text>
      <Text style={styles.inferValue}>{value || '—'}</Text>
    </View>
  );
}

function ChgRow({ k, v, total }: { k: string; v: string; total?: boolean }) {
  return (
    <View style={styles.chgRow}>
      <Text style={styles.chgK}>{k}</Text>
      <Text style={[styles.chgV, total && styles.chgVTotal]}>{v}</Text>
    </View>
  );
}

function Bubble({ role, text }: { role: 'ai' | 'user'; text: string }) {
  const isUser = role === 'user';
  return (
    <View style={[styles.bubbleRow, isUser ? styles.rowRight : styles.rowLeft]}>
      <View
        style={[
          styles.bubble,
          isUser ? styles.userBubbleBox : styles.aiBubbleBox,
        ]}>
        <Text style={isUser ? styles.userText : styles.aiText}>{text}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  topbar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
  },
  topTitle: { fontSize: 17, fontWeight: '700', color: C.ink },
  close: { fontSize: 14, color: C.inkSoft },

  // 输入页
  inputPage: { padding: 20, gap: 14 },
  lead: { fontSize: 20, fontWeight: '700', color: C.ink, marginTop: 8 },
  leadSub: { fontSize: 14, lineHeight: 22, color: C.inkSoft },
  bigInput: {
    minHeight: 160,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 14,
    backgroundColor: C.card,
    padding: 14,
    fontSize: 16,
    lineHeight: 24,
    color: C.ink,
  },
  primaryBtn: {
    backgroundColor: C.ink,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 24,
    alignSelf: 'stretch',
    alignItems: 'center',
  },
  primaryBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  btnDisabled: { opacity: 0.4 },

  // 扣费确认卡
  chgCard: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 14,
    backgroundColor: '#F6F2EA',
    paddingHorizontal: 14,
    paddingVertical: 2,
  },
  chgRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(0,0,0,0.06)',
  },
  chgK: { fontSize: 13.5, color: C.inkSoft, flex: 1 },
  chgV: { fontSize: 13.5, fontWeight: '700', color: C.ink },
  chgVTotal: { color: C.accent, fontSize: 16 },
  chgWarn: {
    fontSize: 12.5,
    lineHeight: 19,
    color: '#8E3F35',
    backgroundColor: 'rgba(192,88,75,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(192,88,75,0.22)',
    borderRadius: 12,
    padding: 11,
  },
  chgOutlet: {
    fontSize: 12.5,
    lineHeight: 19,
    color: C.inkSoft,
    textAlign: 'center',
    marginTop: -4,
  },

  // 对话
  chatWrap: { flex: 1 },
  chatScroll: { flex: 1 },
  chatContent: { padding: 16, gap: 10 },
  bubbleRow: { flexDirection: 'row' },
  rowRight: { justifyContent: 'flex-end' },
  rowLeft: { justifyContent: 'flex-start' },
  bubble: {
    maxWidth: '82%',
    borderRadius: 16,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  userBubbleBox: { backgroundColor: C.userBubble, borderBottomRightRadius: 4 },
  aiBubbleBox: { backgroundColor: C.aiBubble, borderBottomLeftRadius: 4 },
  userText: { color: '#fff', fontSize: 15, lineHeight: 22 },
  aiText: { color: C.ink, fontSize: 15, lineHeight: 22 },
  typing: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  typingText: { color: C.inkSoft, fontSize: 14 },
  errorText: { color: '#B23B3B', fontSize: 13, textAlign: 'center', marginTop: 6 },

  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: C.line,
    backgroundColor: C.bg,
  },
  answerInput: {
    flex: 1,
    maxHeight: 120,
    minHeight: 42,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 20,
    backgroundColor: C.card,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 15,
    lineHeight: 21,
    color: C.ink,
  },
  sendBtn: {
    backgroundColor: C.ink,
    borderRadius: 20,
    paddingVertical: 11,
    paddingHorizontal: 18,
  },
  sendBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },

  // 理解确认页
  confirmPage: { padding: 18, gap: 12 },
  confirmIntro: {
    fontSize: 14,
    lineHeight: 21,
    color: C.inkSoft,
    marginBottom: 2,
  },
  field: { gap: 6 },
  fieldLabel: { fontSize: 12, fontWeight: '700', color: C.inkFaint },
  fieldInput: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 12,
    backgroundColor: C.card,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    lineHeight: 22,
    color: C.ink,
  },
  fieldInputMulti: { minHeight: 64 },
  inferBox: {
    marginTop: 6,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 14,
    backgroundColor: '#FBF6EC',
    padding: 14,
    gap: 8,
  },
  inferTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: C.accent,
    marginBottom: 2,
  },
  inferRow: { flexDirection: 'row', gap: 10 },
  inferLabel: { width: 64, fontSize: 13, color: C.inkFaint },
  inferValue: { flex: 1, fontSize: 14, color: C.ink, lineHeight: 20 },

  // 学习类型 picker
  typeRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  typeChips: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  typeChip: {
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.card,
    borderRadius: 999,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  typeChipOn: { borderColor: C.accent, backgroundColor: C.accent },
  typeChipText: { fontSize: 13, color: C.inkSoft, fontWeight: '600' },
  typeChipTextOn: { color: '#fff' },

  // 完成页
  donePage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 30,
    gap: 12,
  },
  doneTick: {
    fontSize: 40,
    color: C.accent,
  },
  doneTitle: { fontSize: 20, fontWeight: '700', color: C.ink },
  doneClosing: {
    fontSize: 15,
    lineHeight: 23,
    color: C.inkSoft,
    textAlign: 'center',
  },
  doneNote: {
    fontSize: 13,
    lineHeight: 20,
    color: C.inkFaint,
    textAlign: 'center',
    marginTop: 4,
  },
});

import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Markdown from 'react-native-markdown-display';

import { ReportSheet } from '@/components/report-sheet';
import { askAI, genUnit, genUnitStream } from '@/lib/ai';
import { ensureTestSession } from '@/lib/auth';
import {
  consumePendingAnchor,
  setCurrentUnitId,
  useCurrentUnitId,
} from '@/lib/current-unit';
import { saveReadingProgress } from '@/lib/reading-progress';
import { fetchSpacePath, findNextUnit, markUnitDone } from '@/lib/spaces';
import {
  fetchQuestions,
  QuestionRecord,
  saveQuestion,
} from '@/lib/questions';
import { Fonts } from '@/constants/theme';
import {
  ContentBlock,
  fetchUnitById,
  fetchUnitForReader,
  logUnitGenerated,
  persistUnitContent,
  Unit,
} from '@/lib/units';

// ── 阅读主题（对照原型「单元学习」页的暖纸 + 衬线阅读感）────────────
// 这页是内容阅读页，固定走暖色纸质主题，不跟随系统深浅色，专注阅读体验。
const Reader = {
  paper: '#FAF8F3', // 页面背景
  surface2: '#F6F2EA', // 卡片底色
  ink: '#20242E', // 标题/强调
  inkBody: '#2B2F39', // 正文
  inkSoft: '#565B66', // 次要文字
  inkFaint: '#9A9EA8', // 最弱（标签/元信息）
  line: '#ECE6DB', // 描边
  amberLine: 'rgba(221,149,39,0.5)', // 导语左边线
  amberDeep: '#B0701A',
  selBg: 'rgba(221,149,39,0.10)', // 选中段落高亮底
  selBorder: 'rgba(221,149,39,0.40)', // 选中段落描边
} as const;

const serif = Fonts?.serif ?? 'serif';
const sans = Fonts?.sans ?? 'system-ui';

const SHEET_MIN_RATIO = 0.45;
const SHEET_MID_RATIO = 0.68;
const SHEET_MAX_RATIO = 0.88;

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

// 哪些块可以「点段问 AI」：段落与卡片（施工 §2.1：段落/卡片可点）。
// 标题/导语属结构元素，不作为提问对象。
function isSelectable(type: string): boolean {
  return type === 'para' || type === 'card';
}

// 安全取块文本（goals 块没有 text，用 items；其余块用 text）。
function blockText(b: ContentBlock): string {
  return typeof (b as any).text === 'string' ? (b as any).text : '';
}

// 断句（迭代 §6 长按选句）：在中英文句末标点/换行后切，保留标点，
// 拼回去要与原文一致（直接渲染这些片段不丢字、不改版式）。
function splitSentences(text: string): string[] {
  const parts = text.match(/[^。！？；…!?;\n]*[。！？；…!?;\n]+|[^。！？；…!?;\n]+$/g);
  return parts && parts.length > 0 ? parts : [text];
}

// 拼「所在小节」上下文（施工 §3 入参 sectionContext）：
// 从选中块往上找最近的标题作为节首，往下找下一个标题作为节尾，
// 把这一节内的文本拼起来并做长度上限截断。
const SECTION_MAX = 1200;
function buildSectionContext(blocks: ContentBlock[], index: number): string {
  const isHeading = (t: string) => t === 'h2' || t === 'h3';
  let start = 0;
  for (let i = index; i >= 0; i--) {
    if (isHeading(blocks[i].type)) {
      start = i;
      break;
    }
  }
  let end = blocks.length;
  for (let i = index + 1; i < blocks.length; i++) {
    if (isHeading(blocks[i].type)) {
      end = i;
      break;
    }
  }
  const text = blocks
    .slice(start, end)
    .map((b) => blockText(b))
    .filter(Boolean)
    .join('\n');
  return text.slice(0, SECTION_MAX);
}

// 简短时间格式：M-DD HH:mm。
function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Markdown 回答的样式（衬线、贴合阅读主题）。
const markdownStyles = {
  body: { fontFamily: serif, fontSize: 15.5, lineHeight: 27, color: Reader.inkBody },
  paragraph: { marginTop: 0, marginBottom: 12 },
  heading2: {
    fontFamily: serif,
    fontSize: 17,
    fontWeight: '600' as const,
    color: Reader.ink,
    marginTop: 8,
    marginBottom: 8,
  },
  heading3: {
    fontFamily: serif,
    fontSize: 15.5,
    fontWeight: '600' as const,
    color: Reader.ink,
    marginTop: 6,
    marginBottom: 6,
  },
  strong: { fontWeight: '700' as const, color: Reader.ink },
  bullet_list: { marginBottom: 8 },
  ordered_list: { marginBottom: 8 },
  list_item: { marginBottom: 4 },
  code_inline: {
    fontFamily: Fonts?.mono ?? 'monospace',
    backgroundColor: Reader.surface2,
    color: Reader.amberDeep,
    borderRadius: 4,
    paddingHorizontal: 4,
  },
  fence: {
    fontFamily: Fonts?.mono ?? 'monospace',
    backgroundColor: Reader.surface2,
    borderColor: Reader.line,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
  },
  link: { color: Reader.amberDeep },
};

// 快捷预设 chips（施工 §2.3）。本步先只把对应问法填进输入框。
const PRESET_CHIPS: { label: string; fill: string }[] = [
  { label: '展开讲讲', fill: '能把这一段展开讲讲吗？' },
  { label: '举个例子', fill: '能举一个具体例子吗？' },
  { label: '联系我的背景', fill: '结合我的背景，这个该怎么理解？' },
  { label: '太难了简单点', fill: '这段太难了，能用更简单的方式讲吗？' },
];

/** 渲染一个内容块的「视觉内容」（不含可点包裹）。 */
function BlockInner({ block }: { block: ContentBlock }) {
  const text = blockText(block);
  switch (block.type) {
    case 'guide':
      return <Text style={styles.guide}>{text}</Text>;
    case 'goals': {
      // 学习目标卡片（对应原型 rd-goals：标题 + 方框勾选项）
      const items: string[] = Array.isArray((block as any).items)
        ? (block as any).items
        : [];
      return (
        <View style={styles.goals}>
          <Text style={styles.goalsHeader}>学完本单元你将能够</Text>
          {items.map((it, i) => (
            <View key={i} style={styles.goalRow}>
              <View style={styles.goalBox} />
              <Text style={styles.goalText}>{it}</Text>
            </View>
          ))}
        </View>
      );
    }
    case 'h2':
      return <Text style={styles.h2}>{text}</Text>;
    case 'h3':
      return <Text style={styles.h3}>{text}</Text>;
    case 'para':
      return <Text style={styles.para}>{text}</Text>;
    case 'card':
      return (
        <View style={styles.card}>
          <Text style={styles.cardText}>{text}</Text>
        </View>
      );
    default:
      // 未知块类型：兜底渲染，至少不丢内容（方便日后扩展模板）。
      return (
        <View style={styles.card}>
          <Text style={styles.unknownTag}>[{block.type}]</Text>
          <Text style={styles.cardText}>{text || JSON.stringify(block)}</Text>
        </View>
      );
  }
}

/** 把一段文字渲染成「逐句可长按」的内联 spans（迭代 §6）。
 *  轻点任一句 → 选中整段（快捷方式）；长按某句 → 只选中那一句。 */
function SentenceSpans({
  text,
  index,
  selSentence,
  onSelect,
  onSelectSentence,
}: {
  text: string;
  index: number;
  selSentence: number | null;
  onSelect: (index: number) => void;
  onSelectSentence: (index: number, si: number, text: string) => void;
}) {
  const sentences = splitSentences(text);
  return (
    <>
      {sentences.map((s, si) => (
        <Text
          key={si}
          onPress={() => onSelect(index)}
          onLongPress={() => onSelectSentence(index, si, s.trim())}
          style={selSentence === si ? styles.sentenceActive : undefined}>
          {s}
        </Text>
      ))}
    </>
  );
}

/** 可点段落包裹（施工 §2.2 + 迭代 §6）：轻点整段高亮，长按选句精确提问。
 *  非可点块原样返回。 */
function Block({
  block,
  index,
  selected,
  selSentence,
  onSelect,
  onSelectSentence,
}: {
  block: ContentBlock;
  index: number;
  selected: boolean;
  selSentence: number | null;
  onSelect: (index: number) => void;
  onSelectSentence: (index: number, si: number, text: string) => void;
}) {
  if (!isSelectable(block.type)) {
    return <BlockInner block={block} />;
  }
  // 整段选中（非选句）才给外框高亮；选句时高亮落在那一句的底色上。
  const blockActive = selected && selSentence == null;
  const spans = (
    <SentenceSpans
      text={blockText(block)}
      index={index}
      selSentence={selected ? selSentence : null}
      onSelect={onSelect}
      onSelectSentence={onSelectSentence}
    />
  );
  if (block.type === 'card') {
    return (
      <View style={[styles.card, blockActive && styles.cardSelected]}>
        <Text style={styles.cardText}>{spans}</Text>
      </View>
    );
  }
  return (
    <View style={[styles.selWrap, blockActive && styles.selWrapActive]}>
      <Text style={styles.para}>{spans}</Text>
    </View>
  );
}

export default function UnitScreen() {
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  // 路径页点进来时设置的单元 id；未设置则回退到 SEED_UNIT_ID（独立打开 tab 也能用）。
  const currentUnitId = useCurrentUnitId();

  // ── 断点续学（跨端）：滚动时防抖写 anchor；「继续学习」带 anchor 进来则恢复位置。──
  const scrollRef = useRef<ScrollView>(null);
  const articleYRef = useRef(0); // article 容器在滚动内容里的 y
  const blockYRef = useRef<Record<number, number>>({}); // 各块相对 article 的 y
  const scrollYRef = useRef(0); // 当前滚动位置
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingAnchorRef = useRef<string | null>(null); // 本次打开待恢复的 anchor
  const restoredRef = useRef(false);

  const [loading, setLoading] = useState(true);
  const [unit, setUnit] = useState<Unit | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<
    'none' | 'no_credentials' | 'auth' | 'no_rows' | 'error'
  >('none');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // 单元生成（Step 2 §6.3）：未生成单元进入时触发。
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  // 固化失败的非阻塞提示（§6.4）：内容已生成可读，但没存进库。
  const [persistWarn, setPersistWarn] = useState(false);

  // 标记学完（Step 4 §6.4）。
  const [completing, setCompleting] = useState(false);
  const [feedback, setFeedback] = useState<{
    done: number;
    total: number;
    phaseCompletedTitle: string | null;
    unlockedPhaseTitle: string | null;
    nextUnitId: string | null;
    nextUnitTitle: string | null;
    spaceFinished: boolean;
  } | null>(null);

  // 交互态：选中的块 / 提问面板开关 / 问题输入 / 请求中 / 回答 / 错误。
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  // 迭代 §6：块内选中的句序号(null=整段)；selectedText 为精确选区文本。
  const [selSentence, setSelSentence] = useState<number | null>(null);
  const [selectedText, setSelectedText] = useState('');
  const [panelOpen, setPanelOpen] = useState(false);
  const [sheetRatio, setSheetRatio] = useState(SHEET_MID_RATIO);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  // 写入提问记录的状态（不阻塞阅读，仅作可视化反馈）。
  const [saveStatus, setSaveStatus] = useState<
    'idle' | 'saving' | 'saved' | 'failed'
  >('idle');
  // 当前实时回答落库后的 questions.id(举报用;未落库为 null)。
  const [answerQuestionId, setAnswerQuestionId] = useState<string | null>(null);
  // 举报弹层:被举报回答的 questions.id（'' 表示实时回答尚未落库,仍可举报）。
  const [reportTarget, setReportTarget] = useState<{ qid: string | null } | null>(
    null,
  );

  // 提问记录页（施工 §4）。
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [records, setRecords] = useState<QuestionRecord[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const closePanel = useCallback(() => setPanelOpen(false), []);

  const sheetMinRatio = SHEET_MIN_RATIO;
  const sheetMaxRatio = SHEET_MAX_RATIO;
  const sheetHeight = clamp(sheetRatio, sheetMinRatio, sheetMaxRatio) * windowHeight;

  const snapSheet = useCallback((ratio: number) => {
    const points = [SHEET_MIN_RATIO, SHEET_MID_RATIO, SHEET_MAX_RATIO];
    const next = points.reduce((best, p) =>
      Math.abs(p - ratio) < Math.abs(best - ratio) ? p : best,
    );
    setSheetRatio(next);
  }, []);

  const sheetPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dy) > 4,
        onPanResponderMove: (_, gesture) => {
          const next = sheetRatio - gesture.dy / windowHeight;
          setSheetRatio(clamp(next, sheetMinRatio, sheetMaxRatio));
        },
        onPanResponderRelease: (_, gesture) => {
          const projected = sheetRatio -
            (gesture.dy + gesture.vy * 120) / windowHeight;

          if (gesture.dy > windowHeight * 0.16 && gesture.vy > 0.35) {
            closePanel();
            return;
          }

          snapSheet(clamp(projected, sheetMinRatio, sheetMaxRatio));
        },
        onPanResponderTerminate: () => snapSheet(sheetRatio),
      }),
    [closePanel, sheetMaxRatio, sheetMinRatio, sheetRatio, snapSheet, windowHeight],
  );

  // 生成单元内容（§6.3）：未生成单元进入时调用。本步先在内存里渲染，
  // 写回固化是下一步（§6.4）。
  const runGeneration = useCallback(async (u: Unit) => {
    setGenerating(true);
    setGenError(null);
    setPersistWarn(false);
    // 清空内容，准备逐块填充（§6.6 流式）。
    setUnit((prev) =>
      prev && prev.id === u.id ? { ...prev, content: [] } : prev,
    );

    // 流式：每收到一个块就 append，逐段冒出。
    let r = await genUnitStream(u.space_id, u.id, (block) => {
      setUnit((prev) => {
        if (!prev || prev.id !== u.id) return prev;
        return { ...prev, content: [...(prev.content ?? []), block] };
      });
    });

    // 流式一个块都没拿到 → 回退一次性生成（兼容不支持流式的环境）。
    if (r.blocks.length === 0 && r.error !== null) {
      const one = await genUnit(u.space_id, u.id);
      if (one.error === null) {
        setUnit((prev) =>
          prev && prev.id === u.id
            ? { ...prev, content: one.content }
            : prev,
        );
        r = { blocks: one.content, error: null };
      }
    }

    setGenerating(false);

    if (r.blocks.length === 0) {
      setGenError(r.error ?? '内容生成失败，请稍后重试。');
      return;
    }

    // 有内容可读了，标记 learning。
    setUnit((prev) =>
      prev && prev.id === u.id ? { ...prev, status: 'learning' } : prev,
    );

    if (r.error === null) {
      // 完整 → 固化（§6.4）+ 底账。
      const p = await persistUnitContent(u.id, r.blocks);
      setPersistWarn(!p.ok);
      void logUnitGenerated(u.space_id, u.id);
    } else {
      // 流中断但已有部分块：不固化，提示下次重新生成（不丢已渲染内容）。
      setPersistWarn(true);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setSelectedIndex(null);
    setSelSentence(null);
    setSelectedText('');
    setGenError(null);
    // 本次打开的续学锚点（「继续学习」带进来则有值），恢复标志复位。
    pendingAnchorRef.current = consumePendingAnchor();
    restoredRef.current = false;
    blockYRef.current = {};

    // 1) 先确保以测试用户登录（Step 0 临时手段），这样读取才能通过 RLS。
    const auth = await ensureTestSession();
    if (!auth.ok) {
      setUnit(null);
      setEmail(null);
      setErrorKind(auth.error === 'NO_CREDENTIALS' ? 'no_credentials' : 'auth');
      setErrorMsg(auth.error === 'NO_CREDENTIALS' ? null : auth.error);
      setLoading(false);
      return;
    }
    setEmail(auth.email);

    // 2) 已登录，读单元：优先读路径页选中的单元，否则回退 SEED_UNIT_ID。
    const res = currentUnitId
      ? await fetchUnitById(currentUnitId)
      : await fetchUnitForReader();
    if (res.error === null) {
      setUnit(res.unit);
      setErrorKind('none');
      setErrorMsg(null);
      setLoading(false);
      // 3) content 为 null/空 → 未生成 → 触发生成（§2 第 3 步）。
      if (!res.unit.content || res.unit.content.length === 0) {
        void runGeneration(res.unit);
      }
      return;
    } else if (res.error === 'NO_ROWS') {
      setUnit(null);
      setErrorKind('no_rows');
      setErrorMsg(null);
    } else {
      setUnit(null);
      setErrorKind('error');
      setErrorMsg(res.error);
    }
    setLoading(false);
  }, [runGeneration, currentUnitId]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const blocks = useMemo(() => unit?.content ?? [], [unit?.content]);

  // 标题块（h2）在 content[] 里的序号 —— anchor 的取值域（与网页端一致）。
  const h2Indices = useMemo(
    () => blocks.map((b, i) => (b.type === 'h2' ? i : -1)).filter((i) => i >= 0),
    [blocks],
  );

  // 块 i 在滚动内容里的绝对 y。
  const blockAbsY = useCallback((i: number): number | null => {
    const by = blockYRef.current[i];
    if (by == null) return null;
    return articleYRef.current + by;
  }, []);

  // 当前视口顶部最近的 h2 序号（字符串），用作 anchor；没有则 null（视为从头）。
  const computeAnchor = useCallback((): string | null => {
    const top = scrollYRef.current + 80; // 视口顶部略下留白
    let cur: number | null = null;
    for (const i of h2Indices) {
      const y = blockAbsY(i);
      if (y != null && y <= top) cur = i;
    }
    return cur == null ? null : String(cur);
  }, [h2Indices, blockAbsY]);

  // 防抖写入断点（停止滚动约 1.5s）。仅在有内容、非生成中时记录。
  const scheduleSave = useCallback(() => {
    if (!unit || generating || blocks.length === 0) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void saveReadingProgress(unit.space_id, unit.id, computeAnchor());
    }, 1500);
  }, [unit, generating, blocks.length, computeAnchor]);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      scrollYRef.current = e.nativeEvent.contentOffset.y;
      scheduleSave();
    },
    [scheduleSave],
  );

  // 恢复续学位置：内容就绪且带 anchor 时，等首屏布局测量完再滚过去（重试几次兜底）。
  useEffect(() => {
    if (restoredRef.current) return;
    const anchor = pendingAnchorRef.current;
    if (!anchor || blocks.length === 0 || generating) return;
    const idx = Number(anchor);
    if (!Number.isFinite(idx)) {
      restoredRef.current = true;
      return;
    }
    let tries = 0;
    const tryScroll = () => {
      const y = blockAbsY(idx);
      if (y != null) {
        restoredRef.current = true;
        scrollRef.current?.scrollTo({ y: Math.max(y - 20, 0), animated: false });
        return;
      }
      if (++tries < 12) setTimeout(tryScroll, 120); // 等 onLayout 填好偏移
      else restoredRef.current = true;
    };
    const t = setTimeout(tryScroll, 120);
    return () => clearTimeout(t);
  }, [blocks.length, generating, blockAbsY]);

  // 离开单元页时冲一次最终位置（best-effort）。
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (unit && blocks.length > 0) {
        void saveReadingProgress(unit.space_id, unit.id, computeAnchor());
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unit?.id]);

  const selectedBlock =
    selectedIndex != null ? blocks[selectedIndex] : undefined;

  const clearSelection = () => {
    setSelectedIndex(null);
    setSelSentence(null);
    setSelectedText('');
  };

  // 轻点整段（快捷方式）：再次点同一段且当前是整段选中 → 取消。
  const onSelectBlock = (index: number) => {
    if (selectedIndex === index && selSentence == null) {
      clearSelection();
      return;
    }
    setSelectedIndex(index);
    setSelSentence(null);
    setSelectedText(blockText(blocks[index]));
  };

  // 长按某句（迭代 §6 主交互）：精确选中该句作为 selected_text。
  const onSelectSentence = (index: number, si: number, text: string) => {
    if (selectedIndex === index && selSentence === si) {
      clearSelection();
      return;
    }
    setSelectedIndex(index);
    setSelSentence(si);
    setSelectedText(text);
  };

  const openPanel = () => {
    setQuestion('');
    setAnswer(null);
    setAskError(null);
    setAsking(false);
    setSaveStatus('idle');
    setSheetRatio(SHEET_MID_RATIO);
    setPanelOpen(true);
  };

  const resetToInput = () => {
    setAnswer(null);
    setAskError(null);
    setQuestion('');
    setSaveStatus('idle');
  };

  // 发送提问 → 调 ai-task → 渲染回答（§6.3）→ 写入提问记录（§6.4）。
  const submitQuestion = useCallback(async () => {
    if (!unit || selectedIndex == null) return;
    const q = question.trim();
    if (!q || asking) return;

    setAsking(true);
    setAskError(null);
    setAnswer(null);
    setSaveStatus('idle');
    setAnswerQuestionId(null);

    const res = await askAI({
      spaceId: unit.space_id,
      unitId: unit.id,
      selectedText,
      sectionContext: buildSectionContext(blocks, selectedIndex),
      question: q,
    });

    setAsking(false);
    if (res.error !== null) {
      setAskError(res.error);
      return;
    }

    // 拿到回答先展示（不被写库阻塞，施工 §2.6）。
    setAnswer(res.answer);

    // 后台写入提问记录；失败只反馈、不影响阅读。
    setSaveStatus('saving');
    saveQuestion({
      spaceId: unit.space_id,
      unitId: unit.id,
      selectedText,
      question: q,
      answer: res.answer,
    }).then((r) => {
      setSaveStatus(r.ok ? 'saved' : 'failed');
      if (r.ok && r.id) setAnswerQuestionId(r.id);
    });
  }, [unit, selectedIndex, question, asking, selectedText, blocks]);

  // 打开提问记录页：每次打开都重新拉取，确保新提问能出现。
  const openRecords = useCallback(async () => {
    if (!unit) return;
    setExpandedId(null);
    setRecordsOpen(true);
    setRecordsLoading(true);
    const res = await fetchQuestions(unit.space_id);
    setRecords(res.rows);
    setRecordsLoading(false);
  }, [unit]);

  const closeRecords = () => setRecordsOpen(false);

  // 标记学完 → 写库 + 算完成反馈（§6.4）。
  const onMarkDone = async () => {
    if (!unit || completing) return;
    setCompleting(true);
    await markUnitDone(unit.id, unit.space_id, {
      phaseId: unit.phase_id,
      title: unit.title,
    });
    setUnit((prev) => (prev ? { ...prev, status: 'done' } : prev));

    const path = await fetchSpacePath(unit.space_id);
    const total = path.phases.reduce((n, p) => n + p.units.length, 0);
    const done = path.phases.reduce(
      (n, p) => n + p.units.filter((u) => u.status === 'done').length,
      0,
    );
    const myPhase =
      path.phases.find((p) => p.units.some((u) => u.id === unit.id)) ?? null;
    const phaseCompleted =
      !!myPhase &&
      myPhase.units.length > 0 &&
      myPhase.units.every((u) => u.status === 'done');

    let unlockedPhaseTitle: string | null = null;
    if (phaseCompleted && myPhase) {
      const sorted = [...path.phases].sort((a, b) => a.idx - b.idx);
      const i = sorted.findIndex((p) => p.id === myPhase.id);
      const nextPhase = sorted[i + 1];
      if (nextPhase && !nextPhase.units.every((u) => u.status === 'done')) {
        unlockedPhaseTitle = nextPhase.title;
      }
    }

    const next = findNextUnit(path.phases);
    const spaceFinished = total > 0 && done === total;

    setFeedback({
      done,
      total,
      phaseCompletedTitle: phaseCompleted ? (myPhase?.title ?? null) : null,
      unlockedPhaseTitle,
      nextUnitId: next?.id ?? null,
      nextUnitTitle: next?.title ?? null,
      spaceFinished,
    });
    setCompleting(false);
  };

  // 完成反馈里「继续下一个」→ 切到断点单元（单元页随 currentUnitId 变化自动重载）。
  const goNextUnit = () => {
    const id = feedback?.nextUnitId;
    setFeedback(null);
    if (id) setCurrentUnitId(id);
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <Pressable
        style={styles.backRow}
        hitSlop={8}
        onPress={() => router.back()}>
        <Text style={styles.backText}>‹ 返回</Text>
      </Pressable>
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        onScroll={onScroll}
        scrollEventThrottle={100}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + 150 },
        ]}>
        {loading && (
          <View style={styles.centerBox}>
            <ActivityIndicator color={Reader.amberDeep} />
            <Text style={styles.hint}>正在从 Supabase 读取单元…</Text>
          </View>
        )}

        {!loading && errorKind === 'no_credentials' && (
          <View style={styles.centerBox}>
            <Text style={styles.emptyTitle}>还没配测试账号</Text>
            <Text style={styles.emptyText}>
              在 .env 里填上 EXPO_PUBLIC_TEST_EMAIL / EXPO_PUBLIC_TEST_PASSWORD,
              App 才能以测试用户登录。
            </Text>
            <Text style={styles.emptyHint}>
              先在 Supabase 后台 Authentication → Users 建一个 Auto Confirm 用户,
              把邮箱密码填进 .env,然后重启 dev server。
            </Text>
          </View>
        )}

        {!loading && errorKind === 'auth' && (
          <View style={styles.centerBox}>
            <Text style={styles.emptyTitle}>登录失败</Text>
            <Text style={styles.emptyHint}>{errorMsg}</Text>
            <Text style={styles.emptyHint}>
              检查 .env 里的测试账号邮箱/密码是否正确、该用户是否已 Confirm。
            </Text>
          </View>
        )}

        {!loading && errorKind === 'no_rows' && (
          <View style={styles.centerBox}>
            <Text style={styles.emptyTitle}>读不到这条单元</Text>
            <Text style={styles.emptyText}>
              已登录{email ? `(${email})` : ''},但按 RLS 查不到这条单元。
              通常是因为这条单元所属的 space 不归当前测试用户所有。
            </Text>
            <Text style={styles.emptyHint}>
              {"在 SQL Editor 把种子 space 的 user_id 改成该测试用户的 UID\n(update spaces set user_id='<测试用户UID>'),或检查 SEED_UNIT_ID 是否填对。"}
            </Text>
          </View>
        )}

        {!loading && errorKind === 'error' && (
          <View style={styles.centerBox}>
            <Text style={styles.emptyTitle}>读取出错</Text>
            <Text style={styles.emptyHint}>{errorMsg}</Text>
          </View>
        )}

        {!loading && unit && (
          <View
            style={styles.article}
            onLayout={(e) => {
              articleYRef.current = e.nativeEvent.layout.y;
            }}>
            <View style={styles.articleHeader}>
              <Text style={styles.eyebrow}>
                单元学习{email ? ` · 已登录 ${email}` : ''}
              </Text>
              <Pressable onPress={openRecords} style={styles.recordsEntry}>
                <Text style={styles.recordsEntryText}>提问记录</Text>
              </Pressable>
            </View>
            <Text style={styles.title}>{unit.title ?? '(无标题单元)'}</Text>

            {persistWarn && !generating && !genError && (
              <Text style={styles.persistWarn}>
                内容已生成可阅读,但未能存入云端;下次进入会重新生成。
              </Text>
            )}

            {genError ? (
              <View style={styles.genBox}>
                <Text style={styles.emptyTitle}>生成失败</Text>
                <Text style={styles.emptyHint}>{genError}</Text>
                <Pressable
                  style={styles.retryBtn}
                  onPress={() => runGeneration(unit)}>
                  <Text style={styles.retryBtnText}>点此重试</Text>
                </Pressable>
              </View>
            ) : blocks.length > 0 ? (
              // 已有块：逐段渲染；仍在生成时底部挂一个「正在生成…」脚注。
              <>
                {blocks.map((block, i) => (
                  <View
                    key={i}
                    onLayout={(e) => {
                      blockYRef.current[i] = e.nativeEvent.layout.y;
                    }}>
                    <Block
                      block={block}
                      index={i}
                      selected={selectedIndex === i}
                      selSentence={selSentence}
                      onSelect={onSelectBlock}
                      onSelectSentence={onSelectSentence}
                    />
                  </View>
                ))}
                {generating ? (
                  <View style={styles.genFooter}>
                    <ActivityIndicator color={Reader.amberDeep} size="small" />
                    <Text style={styles.genFooterText}>正在生成…</Text>
                  </View>
                ) : (
                  <Text style={styles.tapHint}>
                    长按选中某句话即可精准问 AI（轻点整段也行）
                  </Text>
                )}
              </>
            ) : generating ? (
              // 还没有任何块：大 spinner。
              <View style={styles.genBox}>
                <ActivityIndicator color={Reader.amberDeep} />
                <Text style={styles.genTitle}>正在为你生成这一单元…</Text>
                <Text style={styles.genHint}>
                  AI 正在按你的学习目标和职业背景定制内容,内容会逐段出现。
                </Text>
              </View>
            ) : (
              <Text style={styles.emptyText}>
                这条单元的 content 为空(可能还没生成)。
              </Text>
            )}

            {blocks.length > 0 && !generating && !genError && (
              <View style={styles.markDoneWrap}>
                {unit.status === 'done' ? (
                  <Text style={styles.doneTag}>✓ 已学完本单元</Text>
                ) : (
                  <Pressable
                    disabled={completing}
                    style={[
                      styles.markDoneBtn,
                      completing && styles.markDoneBtnDisabled,
                    ]}
                    onPress={onMarkDone}>
                    <Text style={styles.markDoneText}>
                      {completing ? '正在标记…' : '✓ 标记学完'}
                    </Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>
        )}
      </ScrollView>

      {/* 选中某段后浮出的操作条（施工 §2.2） */}
      {selectedBlock && !panelOpen && (
        <View style={[styles.actionBar, { bottom: insets.bottom + 16 }]}>
          <View style={styles.actionQuoteWrap}>
            <Text style={styles.actionQuoteLabel}>已选中</Text>
            <Text style={styles.actionQuote} numberOfLines={1}>
              {selectedText}
            </Text>
          </View>
          <Pressable
            onPress={clearSelection}
            hitSlop={10}
            style={styles.actionClose}>
            <Text style={styles.actionCloseText}>×</Text>
          </Pressable>
          <Pressable onPress={openPanel} style={styles.askBtn}>
            <Text style={styles.askBtnText}>问 AI</Text>
          </Pressable>
        </View>
      )}

      {/* 提问面板：底部抽屉，支持拖拽调整高度 */}
      <Modal
        visible={panelOpen}
        transparent
        animationType="slide"
        onRequestClose={closePanel}>
        <View style={styles.modalRoot}>
          <Pressable style={styles.backdrop} onPress={closePanel} />
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            keyboardVerticalOffset={insets.top}
            pointerEvents="box-none"
            style={styles.sheetKeyboardWrap}>
            <View
              style={[
                styles.sheet,
                {
                  height: sheetHeight,
                  paddingBottom: insets.bottom + 16,
                },
              ]}>
              <View
                style={styles.sheetDragArea}
                {...sheetPanResponder.panHandlers}>
                <View style={styles.sheetHandle} />
              </View>

              <View style={styles.sheetHeader}>
                <Text style={styles.sheetTitle}>问 AI</Text>
                <Pressable onPress={closePanel} hitSlop={10}>
                  <Text style={styles.sheetClose}>关闭</Text>
                </Pressable>
              </View>

              {/* 引用被选中的段落（施工 §2.3） */}
              <View style={styles.quoteBox}>
                <Text style={styles.quoteText} numberOfLines={4}>
                  {selectedText}
                </Text>
              </View>

              {asking ? (
                <View style={styles.askingBox}>
                  <ActivityIndicator color={Reader.amberDeep} />
                  <Text style={styles.hint}>AI 正在思考…</Text>
                </View>
              ) : answer != null ? (
                <>
                  <ScrollView
                    style={styles.answerScroll}
                    contentContainerStyle={styles.answerInner}>
                    <Markdown style={markdownStyles}>{answer}</Markdown>
                  </ScrollView>
                  {saveStatus !== 'idle' && (
                    <Text
                      style={[
                        styles.saveNote,
                        saveStatus === 'failed' && styles.saveNoteFailed,
                      ]}>
                      {saveStatus === 'saving'
                        ? '正在存入提问记录…'
                        : saveStatus === 'saved'
                          ? '✓ 已存入提问记录'
                          : '未能存入提问记录（不影响阅读）'}
                    </Text>
                  )}
                  <Pressable style={styles.secondaryBtn} onPress={resetToInput}>
                    <Text style={styles.secondaryBtnText}>再问一个</Text>
                  </Pressable>
                  <Pressable
                    hitSlop={8}
                    style={styles.reportBtn}
                    onPress={() => setReportTarget({ qid: answerQuestionId })}>
                    <Text style={styles.reportText}>举报这条回答</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  {/* 快捷预设 chips */}
                  <View style={styles.chipsRow}>
                    {PRESET_CHIPS.map((c) => (
                      <Pressable
                        key={c.label}
                        onPress={() => setQuestion(c.fill)}
                        style={styles.chip}>
                        <Text style={styles.chipText}>{c.label}</Text>
                      </Pressable>
                    ))}
                  </View>

                  <TextInput
                    style={styles.input}
                    placeholder="输入你的问题…"
                    placeholderTextColor={Reader.inkFaint}
                    value={question}
                    onChangeText={setQuestion}
                    multiline
                  />

                  {askError && <Text style={styles.errorNote}>{askError}</Text>}

                  <Pressable
                    disabled={!question.trim()}
                    style={[
                      styles.sendBtn,
                      !question.trim() && styles.sendBtnDisabled,
                    ]}
                    onPress={submitQuestion}>
                    <Text style={styles.sendBtnText}>发送</Text>
                  </Pressable>
                </>
              )}
            </View>
          </KeyboardAvoidingView>
        </View>
      </Modal>

      {/* 提问记录页（施工 §4）：全屏覆盖，列表倒序，可展开看完整问答 */}
      <Modal
        visible={recordsOpen}
        animationType="slide"
        onRequestClose={closeRecords}>
        <View style={[styles.recordsRoot, { paddingTop: insets.top }]}>
          <View style={styles.recordsTopbar}>
            <Text style={styles.recordsTitle}>提问记录</Text>
            <Pressable onPress={closeRecords} hitSlop={10}>
              <Text style={styles.sheetClose}>关闭</Text>
            </Pressable>
          </View>

          {recordsLoading ? (
            <View style={styles.askingBox}>
              <ActivityIndicator color={Reader.amberDeep} />
              <Text style={styles.hint}>正在读取提问记录…</Text>
            </View>
          ) : records.length === 0 ? (
            <View style={styles.recordsEmpty}>
              <Text style={styles.emptyText}>
                还没有提问。读到不懂的地方，点段落问我。
              </Text>
            </View>
          ) : (
            <ScrollView
              contentContainerStyle={[
                styles.recordsList,
                { paddingBottom: insets.bottom + 24 },
              ]}>
              {records.map((rec) => {
                const expanded = expandedId === rec.id;
                return (
                  <Pressable
                    key={rec.id}
                    onPress={() =>
                      setExpandedId(expanded ? null : rec.id)
                    }
                    style={styles.recRow}>
                    <Text
                      style={styles.recQuestion}
                      numberOfLines={expanded ? undefined : 2}>
                      {rec.question}
                    </Text>

                    <View style={styles.recMeta}>
                      <Pressable
                        onPress={closeRecords}
                        hitSlop={6}
                        style={styles.recUnitTag}>
                        <Text style={styles.recUnitTagText}>
                          ↩ {rec.unit_title ?? '单元'}
                        </Text>
                      </Pressable>
                      <Text style={styles.recTime}>
                        {formatTime(rec.created_at)}
                      </Text>
                    </View>

                    {expanded && (
                      <View style={styles.recExpand}>
                        <View style={styles.quoteBox}>
                          <Text style={styles.quoteText} numberOfLines={3}>
                            {rec.selected_text}
                          </Text>
                        </View>
                        <Markdown style={markdownStyles}>{rec.answer}</Markdown>
                        <Pressable
                          hitSlop={8}
                          style={styles.reportBtn}
                          onPress={() => setReportTarget({ qid: rec.id })}>
                          <Text style={styles.reportText}>举报这条回答</Text>
                        </Pressable>
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </View>
      </Modal>

      {/* 举报 AI 回答(Stage 2 §2) */}
      <ReportSheet
        visible={reportTarget !== null}
        questionId={reportTarget?.qid ?? null}
        onClose={() => setReportTarget(null)}
      />

      {/* 完成反馈（§6.4）：进度 +1、阶段解锁/结业、继续下一个 */}
      <Modal visible={!!feedback} transparent animationType="fade">
        <View style={styles.fbBackdrop}>
          <View style={styles.fbCard}>
            <Text style={styles.fbTick}>✓</Text>
            <Text style={styles.fbTitle}>已学完本单元</Text>
            <Text style={styles.fbProgress}>
              进度 {feedback?.done ?? 0}/{feedback?.total ?? 0}
            </Text>

            {feedback?.spaceFinished ? (
              <Text style={styles.fbNote}>🎉 恭喜!你已学完整个空间。</Text>
            ) : feedback?.phaseCompletedTitle ? (
              <Text style={styles.fbNote}>
                「{feedback.phaseCompletedTitle}」完成
                {feedback.unlockedPhaseTitle
                  ? ` · 已解锁「${feedback.unlockedPhaseTitle}」`
                  : ''}
              </Text>
            ) : feedback?.nextUnitTitle ? (
              <Text style={styles.fbNote}>下一个:{feedback.nextUnitTitle}</Text>
            ) : null}

            <View style={styles.fbBtns}>
              {feedback?.nextUnitId && (
                <Pressable style={styles.fbPrimary} onPress={goNextUnit}>
                  <Text style={styles.fbPrimaryText}>继续下一个</Text>
                </Pressable>
              )}
              <Pressable
                style={styles.fbSecondary}
                onPress={() => {
                  setFeedback(null);
                  router.back();
                }}>
                <Text style={styles.fbSecondaryText}>返回</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Reader.paper },
  backRow: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 2 },
  backText: { fontFamily: sans, fontSize: 15, color: Reader.amberDeep, fontWeight: '600' },
  scroll: { flex: 1 },

  markDoneWrap: { marginTop: 28, alignItems: 'center' },
  markDoneBtn: {
    alignSelf: 'stretch',
    backgroundColor: Reader.ink,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  markDoneBtnDisabled: { opacity: 0.5 },
  markDoneText: { fontFamily: sans, fontSize: 16, fontWeight: '700', color: '#fff' },
  doneTag: {
    fontFamily: sans,
    fontSize: 15,
    fontWeight: '700',
    color: '#2E7D32',
    paddingVertical: 12,
  },

  // 完成反馈
  fbBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
  },
  fbCard: {
    backgroundColor: Reader.paper,
    borderRadius: 20,
    padding: 26,
    alignItems: 'center',
    gap: 8,
    maxWidth: 420,
    width: '100%',
  },
  fbTick: { fontSize: 40, color: Reader.amberDeep },
  fbTitle: { fontFamily: serif, fontSize: 20, fontWeight: '600', color: Reader.ink },
  fbProgress: { fontFamily: sans, fontSize: 14, color: Reader.inkSoft },
  fbNote: {
    fontFamily: sans,
    fontSize: 14,
    lineHeight: 21,
    color: Reader.amberDeep,
    textAlign: 'center',
    marginTop: 2,
  },
  fbBtns: { alignSelf: 'stretch', gap: 10, marginTop: 14 },
  fbPrimary: {
    backgroundColor: Reader.ink,
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: 'center',
  },
  fbPrimaryText: { fontFamily: sans, fontSize: 15, fontWeight: '700', color: '#fff' },
  fbSecondary: {
    borderWidth: 1,
    borderColor: Reader.line,
    backgroundColor: '#fff',
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: 'center',
  },
  fbSecondaryText: { fontFamily: sans, fontSize: 15, fontWeight: '600', color: Reader.inkBody },
  content: {
    paddingHorizontal: 22,
    paddingTop: 18,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  article: { paddingTop: 4 },
  articleHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 2,
  },
  recordsEntry: {
    borderWidth: 1,
    borderColor: Reader.line,
    backgroundColor: '#fff',
    borderRadius: 14,
    paddingVertical: 5,
    paddingHorizontal: 11,
  },
  recordsEntryText: {
    fontFamily: sans,
    fontSize: 12,
    fontWeight: '600',
    color: Reader.inkBody,
  },

  // 顶部小标签（sans）
  eyebrow: {
    fontFamily: sans,
    fontSize: 10.5,
    fontWeight: '600',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: Reader.inkFaint,
    marginBottom: 9,
  },
  // 单元标题（衬线，对应 rd-title）
  title: {
    fontFamily: serif,
    fontSize: 26,
    fontWeight: '600',
    lineHeight: 34,
    letterSpacing: 0.5,
    color: Reader.ink,
    marginBottom: 14,
  },
  // 导语（衬线，琥珀色左边线，对应 rd-guide）
  guide: {
    fontFamily: serif,
    fontSize: 15,
    lineHeight: 27,
    color: Reader.inkSoft,
    paddingLeft: 13,
    borderLeftWidth: 2.5,
    borderLeftColor: Reader.amberLine,
    marginBottom: 22,
  },
  // 学习目标卡片（对应原型 rd-goals）
  goals: {
    backgroundColor: Reader.surface2,
    borderWidth: 1,
    borderColor: Reader.line,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 15,
    marginTop: 6,
    marginBottom: 20,
  },
  goalsHeader: {
    fontFamily: sans,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    color: Reader.inkFaint,
    textTransform: 'uppercase',
    marginBottom: 10,
  },
  goalRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
    marginBottom: 9,
  },
  goalBox: {
    width: 15,
    height: 15,
    borderRadius: 5,
    borderWidth: 1.6,
    borderColor: Reader.amberLine,
    marginTop: 2,
  },
  goalText: {
    flex: 1,
    fontFamily: serif,
    fontSize: 13.5,
    lineHeight: 20,
    color: Reader.inkBody,
  },

  // 小标题（衬线，对应 rd-h2）
  h2: {
    fontFamily: serif,
    fontSize: 19,
    fontWeight: '600',
    lineHeight: 28,
    letterSpacing: 0.4,
    color: Reader.ink,
    marginTop: 18,
    marginBottom: 12,
  },
  h3: {
    fontFamily: serif,
    fontSize: 16,
    fontWeight: '600',
    lineHeight: 24,
    color: Reader.ink,
    marginTop: 12,
    marginBottom: 8,
  },
  // 正文（衬线，宽行距，对应 .para）
  para: {
    fontFamily: serif,
    fontSize: 16,
    lineHeight: 30,
    color: Reader.inkBody,
    marginBottom: 15,
  },
  // 卡片（浅底色，对应 rd-card）
  card: {
    backgroundColor: Reader.surface2,
    borderWidth: 1,
    borderColor: Reader.line,
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 15,
    marginTop: 4,
    marginBottom: 16,
  },
  cardText: {
    fontFamily: serif,
    fontSize: 15,
    lineHeight: 27,
    color: Reader.inkSoft,
  },
  unknownTag: {
    fontFamily: sans,
    fontSize: 11,
    color: Reader.inkFaint,
    marginBottom: 4,
  },

  // 可点段落包裹：透明边框占位以避免选中时布局跳动。
  selWrap: {
    marginHorizontal: -8,
    paddingHorizontal: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  selWrapActive: {
    backgroundColor: Reader.selBg,
    borderColor: Reader.selBorder,
  },
  // 长按选句高亮（迭代 §6）：内联底色，稍重于整段以示精确。
  sentenceActive: {
    backgroundColor: 'rgba(221,149,39,0.24)',
  },
  cardSelected: {
    borderWidth: 1,
    borderColor: Reader.selBorder,
  },
  tapHint: {
    fontFamily: sans,
    fontSize: 12,
    color: Reader.inkFaint,
    textAlign: 'center',
    marginTop: 18,
  },

  // 浮出操作条
  actionBar: {
    position: 'absolute',
    left: 16,
    right: 16,
    maxWidth: 760,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#2B2F39',
    borderRadius: 14,
    paddingVertical: 10,
    paddingLeft: 14,
    paddingRight: 10,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  actionQuoteWrap: { flex: 1 },
  actionQuoteLabel: {
    fontFamily: sans,
    fontSize: 10,
    color: 'rgba(255,255,255,0.55)',
    marginBottom: 1,
  },
  actionQuote: {
    fontFamily: serif,
    fontSize: 13,
    color: 'rgba(255,255,255,0.92)',
  },
  actionClose: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionCloseText: {
    fontFamily: sans,
    fontSize: 20,
    lineHeight: 22,
    color: 'rgba(255,255,255,0.7)',
  },
  askBtn: {
    backgroundColor: Reader.amberDeep,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 16,
  },
  askBtnText: {
    fontFamily: sans,
    fontSize: 14,
    fontWeight: '700',
    color: '#fff',
  },

  // 提问面板（bottom sheet）
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  sheetKeyboardWrap: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: Reader.paper,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 20,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
    overflow: 'hidden',
  },
  sheetDragArea: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 10,
    paddingBottom: 12,
  },
  sheetHandle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: Reader.line,
  },
  sheetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  sheetTitle: {
    fontFamily: serif,
    fontSize: 18,
    fontWeight: '600',
    color: Reader.ink,
  },
  sheetClose: { fontFamily: sans, fontSize: 14, color: Reader.inkSoft },
  quoteBox: {
    backgroundColor: Reader.surface2,
    borderLeftWidth: 2.5,
    borderLeftColor: Reader.amberLine,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 14,
  },
  quoteText: {
    fontFamily: serif,
    fontSize: 14,
    lineHeight: 24,
    color: Reader.inkSoft,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 14,
  },
  chip: {
    borderWidth: 1,
    borderColor: Reader.line,
    backgroundColor: '#fff',
    borderRadius: 16,
    paddingVertical: 7,
    paddingHorizontal: 13,
  },
  chipText: { fontFamily: sans, fontSize: 13, color: Reader.inkBody },
  input: {
    minHeight: 70,
    maxHeight: 130,
    borderWidth: 1,
    borderColor: Reader.line,
    borderRadius: 12,
    backgroundColor: '#fff',
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontFamily: sans,
    fontSize: 15,
    lineHeight: 22,
    color: Reader.inkBody,
    textAlignVertical: 'top',
  },
  errorNote: {
    fontFamily: sans,
    fontSize: 13,
    lineHeight: 19,
    color: '#B23B3B',
    marginTop: 10,
  },
  askingBox: {
    flex: 1,
    paddingVertical: 28,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  answerScroll: {
    flex: 1,
    marginTop: 2,
  },
  answerInner: {
    paddingBottom: 12,
  },
  saveNote: {
    fontFamily: sans,
    fontSize: 12,
    color: Reader.inkFaint,
    marginTop: 10,
  },
  saveNoteFailed: {
    color: '#B23B3B',
  },
  secondaryBtn: {
    borderWidth: 1,
    borderColor: Reader.line,
    backgroundColor: '#fff',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 12,
  },
  secondaryBtnText: {
    fontFamily: sans,
    fontSize: 14,
    fontWeight: '600',
    color: Reader.inkBody,
  },
  reportBtn: { alignSelf: 'center', marginTop: 10, paddingVertical: 4 },
  reportText: { fontFamily: sans, fontSize: 12.5, color: Reader.inkFaint, fontWeight: '600' },
  sendBtn: {
    backgroundColor: Reader.ink,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 12,
  },
  sendBtnDisabled: { opacity: 0.4 },
  sendBtnText: {
    fontFamily: sans,
    fontSize: 15,
    fontWeight: '700',
    color: '#fff',
  },

  // 提问记录页
  recordsRoot: { flex: 1, backgroundColor: Reader.paper },
  recordsTopbar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: Reader.line,
  },
  recordsTitle: {
    fontFamily: serif,
    fontSize: 19,
    fontWeight: '600',
    color: Reader.ink,
  },
  recordsEmpty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 40,
    paddingBottom: 60,
  },
  recordsList: {
    paddingHorizontal: 20,
    paddingTop: 8,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  recRow: {
    borderBottomWidth: 1,
    borderBottomColor: Reader.line,
    paddingVertical: 16,
  },
  recQuestion: {
    fontFamily: serif,
    fontSize: 16,
    lineHeight: 25,
    color: Reader.ink,
    marginBottom: 9,
  },
  recMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  recUnitTag: {
    backgroundColor: Reader.surface2,
    borderWidth: 1,
    borderColor: Reader.line,
    borderRadius: 12,
    paddingVertical: 3,
    paddingHorizontal: 9,
  },
  recUnitTagText: {
    fontFamily: sans,
    fontSize: 11.5,
    color: Reader.amberDeep,
  },
  recTime: {
    fontFamily: sans,
    fontSize: 11.5,
    color: Reader.inkFaint,
  },
  recExpand: {
    marginTop: 12,
  },

  persistWarn: {
    fontFamily: sans,
    fontSize: 12,
    lineHeight: 18,
    color: '#B0701A',
    backgroundColor: 'rgba(221,149,39,0.10)',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 11,
    marginBottom: 12,
  },

  // 流式生成时的底部脚注
  genFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 16,
    paddingVertical: 8,
  },
  genFooterText: {
    fontFamily: sans,
    fontSize: 13,
    color: Reader.inkFaint,
  },

  // 生成中 / 生成失败
  genBox: {
    paddingTop: 48,
    paddingBottom: 40,
    alignItems: 'center',
    gap: 12,
  },
  genTitle: {
    fontFamily: serif,
    fontSize: 17,
    fontWeight: '600',
    color: Reader.ink,
  },
  genHint: {
    fontFamily: sans,
    fontSize: 13,
    lineHeight: 20,
    color: Reader.inkFaint,
    textAlign: 'center',
    paddingHorizontal: 20,
  },
  retryBtn: {
    marginTop: 4,
    backgroundColor: Reader.ink,
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 22,
  },
  retryBtnText: {
    fontFamily: sans,
    fontSize: 14,
    fontWeight: '700',
    color: '#fff',
  },

  // 状态区
  centerBox: {
    paddingTop: 80,
    alignItems: 'center',
    gap: 12,
  },
  hint: { fontFamily: sans, fontSize: 14, color: Reader.inkSoft },
  emptyTitle: {
    fontFamily: serif,
    fontSize: 21,
    fontWeight: '600',
    color: Reader.ink,
  },
  emptyText: {
    fontFamily: serif,
    fontSize: 15,
    lineHeight: 26,
    color: Reader.inkSoft,
    textAlign: 'center',
  },
  emptyHint: {
    fontFamily: sans,
    fontSize: 13,
    lineHeight: 21,
    color: Reader.inkFaint,
    textAlign: 'center',
  },
});

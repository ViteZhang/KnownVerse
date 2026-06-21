// 确定性 markdown → 块数组解析器(施工《多格式入库与保真导入》§4)。
//
// 本期的「心脏」:纯规则、零 LLM、逐字保留正文。它只识别结构、切块,
// 绝不增删改写任何字句。输出块数组即 units.content 的格式。
//
// 质量铁律(验收必查,§4):
//   · 一个自然段 = 一个 para 块。严禁多段并块、严禁句中切断。
//     para 是「选词/点段问 AI」的可选取单位——颗粒度错了,灵魂功能就废。
//   · 解析按「空行」分段;连续多空行折叠;行内 markdown(粗体/链接/行内代码)
//     原样留在 para 文本里。
//
// 块映射(§4 表):
//   #/##/### 标题      → h2(本期所有层级统一 h2)
//   段落(空行分隔)     → para(一段一块)
//   > 引用块            → card
//   列表(有序/无序)    → para(整段列表一个 para,内部 markdown 原样)
//   ``` 代码块 / 表格   → para(原样保留 markdown,靠阅读页既有渲染)
//   guide / goals       → 不生成(AI 单元专属,导入内容不合成)

export type ImportBlock =
  | { type: 'h2'; text: string }
  | { type: 'para'; text: string }
  | { type: 'card'; text: string };

const RE_HEADING = /^(#{1,6})\s+(.*)$/;
const RE_FENCE = /^\s*(```|~~~)/;
const RE_QUOTE = /^\s*>/;
const RE_LIST = /^\s*([-*+]\s+|\d+[.)]\s+)/;
const RE_INDENT = /^\s+\S/; // 续行(列表项的延续/子项)

// 表格分隔行,如 |---|:--:|--- :判定第二行是否为 GFM 表头分隔。
function isTableDelimiter(line: string): boolean {
  const t = line.trim();
  return t.includes('|') && t.includes('-') && /^[\s|:-]+$/.test(t);
}

/**
 * 把一段 markdown 解析成块数组。逐字保真,只切块不改写。
 */
export function parseMarkdownToBlocks(md: string): ImportBlock[] {
  const lines = (md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: ImportBlock[] = [];
  let para: string[] = [];

  const flushPara = () => {
    if (para.length === 0) return;
    const text = para.join('\n').trim();
    if (text) blocks.push({ type: 'para', text });
    para = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // 空行:段落分隔。
    if (line.trim() === '') {
      flushPara();
      i++;
      continue;
    }

    // 标题 → h2(去掉前缀 # 与可能的闭合式 ## 尾)。
    const h = RE_HEADING.exec(line);
    if (h) {
      flushPara();
      const text = h[2].trim().replace(/\s+#+\s*$/, '').trim();
      if (text) blocks.push({ type: 'h2', text });
      i++;
      continue;
    }

    // 代码块 → para(连同 ``` 围栏一起原样保留,让阅读页 markdown 渲染成代码块)。
    const fence = RE_FENCE.exec(line);
    if (fence) {
      flushPara();
      const marker = fence[1];
      const buf = [line];
      i++;
      while (i < lines.length) {
        buf.push(lines[i]);
        const closed = new RegExp('^\\s*' + marker).test(lines[i]);
        i++;
        if (closed) break;
      }
      blocks.push({ type: 'para', text: buf.join('\n') });
      continue;
    }

    // 引用块 → card(逐行剥掉一个 '> ' 前缀,合成一张卡片)。
    if (RE_QUOTE.test(line)) {
      flushPara();
      const buf: string[] = [];
      while (i < lines.length && RE_QUOTE.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      const text = buf.join('\n').trim();
      if (text) blocks.push({ type: 'card', text });
      continue;
    }

    // 表格 → para(当前行含 |,且下一行是分隔行才算表格,避免把含 | 的散句误判)。
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableDelimiter(lines[i + 1])
    ) {
      flushPara();
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        buf.push(lines[i]);
        i++;
      }
      blocks.push({ type: 'para', text: buf.join('\n') });
      continue;
    }

    // 列表 → para(整段列表一个 para,标记与缩进子项原样保留)。
    if (RE_LIST.test(line)) {
      flushPara();
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim() !== '') {
        const l = lines[i];
        if (RE_LIST.test(l) || RE_INDENT.test(l)) {
          buf.push(l);
          i++;
        } else {
          break;
        }
      }
      blocks.push({ type: 'para', text: buf.join('\n') });
      continue;
    }

    // 普通正文行:累积进当前段落(同一自然段内的连续行不切断)。
    para.push(line);
    i++;
  }
  flushPara();

  return blocks;
}

/**
 * 顺手抽出前若干个标题(供 §5 骨架提议;输入极简、省 token)。
 * 优先 h2 块的文本;不足则回退空数组。
 */
export function extractHeadings(md: string, max = 6): string[] {
  const out: string[] = [];
  for (const b of parseMarkdownToBlocks(md)) {
    if (b.type === 'h2' && b.text) {
      out.push(b.text);
      if (out.length >= max) break;
    }
  }
  return out;
}

/** 取首个标题(用作单元默认标题的候选;没有则返回 null)。 */
export function firstHeading(md: string): string | null {
  for (const b of parseMarkdownToBlocks(md)) {
    if (b.type === 'h2' && b.text) return b.text;
  }
  return null;
}

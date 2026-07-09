// 解析器离线单测(施工 §4「先把输出打出来验,再接 UI」)。
// 跑:  ~/.deno/bin/deno test supabase/functions/import-content/parse.test.ts
import { assertEquals } from 'jsr:@std/assert@1';
import { extractHeadings, firstHeading, parseMarkdownToBlocks } from './parse.ts';

Deno.test('标题(各层级)统一映射为 h2,去掉 # 前缀', () => {
  const blocks = parseMarkdownToBlocks('# 一级\n\n## 二级\n\n### 三级');
  assertEquals(blocks, [
    { type: 'h2', text: '一级' },
    { type: 'h2', text: '二级' },
    { type: 'h2', text: '三级' },
  ]);
});

Deno.test('闭合式 atx 标题尾部 ## 被剥除', () => {
  const blocks = parseMarkdownToBlocks('## 标题 ##');
  assertEquals(blocks, [{ type: 'h2', text: '标题' }]);
});

Deno.test('质量铁律:一个自然段 = 一个 para 块', () => {
  const md = '第一段第一句。第一段第二句。\n\n第二段在这里。\n\n第三段。';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [
    { type: 'para', text: '第一段第一句。第一段第二句。' },
    { type: 'para', text: '第二段在这里。' },
    { type: 'para', text: '第三段。' },
  ]);
});

Deno.test('段内连续多行不切断,合为一个 para(保留换行)', () => {
  const md = '这是第一行\n这是第二行(同一段)\n\n另一段';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [
    { type: 'para', text: '这是第一行\n这是第二行(同一段)' },
    { type: 'para', text: '另一段' },
  ]);
});

Deno.test('连续多空行折叠,不产出空 para', () => {
  const md = '段一\n\n\n\n段二';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [
    { type: 'para', text: '段一' },
    { type: 'para', text: '段二' },
  ]);
});

Deno.test('引用块 → card,剥掉一个 > 前缀', () => {
  const md = '> 知行合一。\n> 心外无物。';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [{ type: 'card', text: '知行合一。\n心外无物。' }]);
});

Deno.test('无序列表整段作为一个 para,标记原样保留', () => {
  const md = '- 第一点\n- 第二点\n- 第三点';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [{ type: 'para', text: '- 第一点\n- 第二点\n- 第三点' }]);
});

Deno.test('有序列表整段一个 para', () => {
  const md = '1. 甲\n2. 乙\n3. 丙';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [{ type: 'para', text: '1. 甲\n2. 乙\n3. 丙' }]);
});

Deno.test('列表的缩进子项归入同一个列表 para', () => {
  const md = '- 父项\n  - 子项 a\n  - 子项 b\n- 第二父项';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [
    { type: 'para', text: '- 父项\n  - 子项 a\n  - 子项 b\n- 第二父项' },
  ]);
});

Deno.test('代码块连同围栏原样保留为一个 para', () => {
  const md = '```ts\nconst a = 1;\nconst b = 2;\n```';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [{ type: 'para', text: '```ts\nconst a = 1;\nconst b = 2;\n```' }]);
});

Deno.test('真表格(有分隔行)→ para 原样', () => {
  const md = '| 名 | 值 |\n| --- | --- |\n| a | 1 |\n| b | 2 |';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [
    { type: 'para', text: '| 名 | 值 |\n| --- | --- |\n| a | 1 |\n| b | 2 |' },
  ]);
});

Deno.test('散句里的单个 | 不被误判为表格', () => {
  const md = '管道符 a | b 只是行内符号,不是表格。';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [
    { type: 'para', text: '管道符 a | b 只是行内符号,不是表格。' },
  ]);
});

Deno.test('行内 markdown(粗体/链接/行内代码)原样留在 para 文本', () => {
  const md = '这是 **粗体** 和 [链接](http://x) 与 `code`。';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [
    { type: 'para', text: '这是 **粗体** 和 [链接](http://x) 与 `code`。' },
  ]);
});

Deno.test('混排:标题 + 段落 + 引用 + 列表 顺序与结构正确', () => {
  const md = [
    '# 心学笔记',
    '',
    '王阳明提出知行合一。这是核心命题。',
    '',
    '## 要点',
    '',
    '- 心即理',
    '- 致良知',
    '',
    '> 破山中贼易,破心中贼难。',
    '',
    '后世影响深远。',
  ].join('\n');
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [
    { type: 'h2', text: '心学笔记' },
    { type: 'para', text: '王阳明提出知行合一。这是核心命题。' },
    { type: 'h2', text: '要点' },
    { type: 'para', text: '- 心即理\n- 致良知' },
    { type: 'card', text: '破山中贼易,破心中贼难。' },
    { type: 'para', text: '后世影响深远。' },
  ]);
});

Deno.test('guide / goals 不被合成(导入内容只产 h2/para/card)', () => {
  const md = '# 标题\n\n正文。\n\n> 引用。';
  const types = parseMarkdownToBlocks(md).map((b) => b.type);
  assertEquals(types, ['h2', 'para', 'card']);
});

Deno.test('空输入 / 纯空白 → 空数组', () => {
  assertEquals(parseMarkdownToBlocks(''), []);
  assertEquals(parseMarkdownToBlocks('   \n\n  \n'), []);
});

Deno.test('CRLF 换行被归一', () => {
  const md = '段一\r\n\r\n段二';
  const blocks = parseMarkdownToBlocks(md);
  assertEquals(blocks, [
    { type: 'para', text: '段一' },
    { type: 'para', text: '段二' },
  ]);
});

Deno.test('extractHeadings 取前若干标题', () => {
  const md = '# A\n\n正文\n\n## B\n\n## C\n\n## D';
  assertEquals(extractHeadings(md, 2), ['A', 'B']);
  assertEquals(firstHeading(md), 'A');
  assertEquals(firstHeading('只有正文,没有标题'), null);
});

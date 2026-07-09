// Supabase Edge Function: import-content
// 多格式入库的「确定性」部分(抽取 + 解析 + 落库),施工《多格式入库与保真导入》§3/§6。
//
// 纪律:
// - 抽取走 service role 读取 Storage;App 端只上传、不解析(不信任客户端)。
// - 解析全确定性(parse.ts),零 LLM:本函数不调任何大模型。
// - source='imported' 的单元 status='learning',gen_unit 永不静默覆盖(§6 防覆盖)。
//
// 入参(POST JSON):
//   {
//     spaceId: string,
//     userId?: string,                 // 轻量归属校验(防误写他人空间;真正收口见下方注)
//     files:    [{ tempId, path, filename, format }],   // path=桶内对象路径 {uid}/{uuid}.ext
//     skeleton: { phases: [{ title, units: [{ tempId, unit_title }] }] }
//   }
// 返回:{ ok, createdPhases, createdUnits, skipped:[{filename,reason}] }
//
// 注:与 ai-task 一致,本期 verify_jwt=false(手测期);接 App 后应改 true 并校验
//     caller 拥有 spaceId(Step 5 收口)。这里已用 userId 做一次性归属一致性检查。

import { parseMarkdownToBlocks } from './parse.ts';

// 与 src/lib/import-config.ts 保持一致(改那边时同步这里)。
const IMPORT_MAX_UNITS_PER_SPACE = 50;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

const ENV = {
  url: () => Deno.env.get('SUPABASE_URL') ?? '',
  key: () => Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
};

// service-role REST 读。
async function sbRest(query: string): Promise<any[]> {
  const url = ENV.url();
  const key = ENV.key();
  if (!url || !key) return [];
  try {
    const resp = await fetch(`${url}/rest/v1/${query}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (!resp.ok) return [];
    return await resp.json();
  } catch {
    return [];
  }
}

// service-role REST 插入,返回新行(Prefer return=representation)。
async function sbInsert(table: string, rows: unknown): Promise<any[] | null> {
  const url = ENV.url();
  const key = ENV.key();
  if (!url || !key) return null;
  try {
    const resp = await fetch(`${url}/rest/v1/${table}`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify(rows),
    });
    if (!resp.ok) {
      console.error(`[import-content] 插入 ${table} 失败 ${resp.status}:`, await resp.text());
      return null;
    }
    return await resp.json();
  } catch (e) {
    console.error(`[import-content] 插入 ${table} 异常:`, e);
    return null;
  }
}

// 从 imports 桶下载对象的原始字节(service-role)。
async function downloadObject(path: string): Promise<Uint8Array | null> {
  const url = ENV.url();
  const key = ENV.key();
  if (!url || !key || !path) return null;
  try {
    const resp = await fetch(`${url}/storage/v1/object/imports/${path}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (!resp.ok) {
      console.error('[import-content] 下载失败', path, resp.status);
      return null;
    }
    return new Uint8Array(await resp.arrayBuffer());
  } catch (e) {
    console.error('[import-content] 下载异常', path, e);
    return null;
  }
}

// 抽取:把文件字节归一成 markdown 文本。本期支持 md/markdown/txt;docx 留待 S5。
function extractMarkdown(
  bytes: Uint8Array,
  format: string,
): { ok: true; md: string } | { ok: false; reason: string } {
  const fmt = (format ?? '').toLowerCase();
  if (fmt === 'md' || fmt === 'markdown' || fmt === 'txt') {
    // best-effort UTF-8(非 UTF-8 会出现替换字符,但不中断整批)。
    const md = new TextDecoder('utf-8').decode(bytes);
    if (!md.trim()) return { ok: false, reason: '空文件或抽不出文本' };
    return { ok: true, md };
  }
  if (fmt === 'docx') return { ok: false, reason: 'docx 抽取尚未上线(S5)' };
  return { ok: false, reason: `不支持的格式:${fmt}` };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  try {
    const body = await req.json().catch(() => ({}));
    const spaceId: string = body?.spaceId ?? '';
    const userId: string = body?.userId ?? '';
    const files: any[] = Array.isArray(body?.files) ? body.files : [];
    const skeleton = body?.skeleton ?? { phases: [] };
    const phasesIn: any[] = Array.isArray(skeleton?.phases) ? skeleton.phases : [];

    if (!spaceId) return json({ error: '缺少 spaceId' }, 400);
    if (files.length === 0) return json({ error: '没有要导入的文件' }, 400);
    if (phasesIn.length === 0) return json({ error: '缺少骨架(skeleton.phases)' }, 400);

    // 轻量归属校验:空间须存在;若带了 userId 则须为该空间 owner。
    const spaceRows = await sbRest(`spaces?select=user_id&id=eq.${spaceId}&limit=1`);
    if (!spaceRows[0]) return json({ error: '空间不存在' }, 404);
    if (userId && spaceRows[0].user_id !== userId) {
      return json({ error: '无权导入到该空间' }, 403);
    }

    // 闸门:单空间导入单元累计上限。
    const incoming = phasesIn.reduce(
      (n: number, p: any) => n + (Array.isArray(p?.units) ? p.units.length : 0),
      0,
    );
    const existingUnits = await sbRest(`units?select=id,idx,phase_id&space_id=eq.${spaceId}`);
    if (existingUnits.length + incoming > IMPORT_MAX_UNITS_PER_SPACE) {
      return json(
        {
          error: `超出单空间导入上限(最多 ${IMPORT_MAX_UNITS_PER_SPACE} 个单元),本次会到 ${existingUnits.length + incoming} 个。`,
        },
        400,
      );
    }

    // 1) 下载 + 抽取 + 解析,得到 tempId → 块数组 / 溯源。
    const parsed = new Map<
      string,
      { blocks: any[]; filename: string; format: string }
    >();
    const skipped: { filename: string; reason: string }[] = [];
    for (const f of files) {
      const tempId = String(f?.tempId ?? '');
      const filename = String(f?.filename ?? '未命名文件');
      const format = String(f?.format ?? '');
      const path = String(f?.path ?? '');
      if (!tempId || !path) {
        skipped.push({ filename, reason: '缺少 tempId 或 path' });
        continue;
      }
      const bytes = await downloadObject(path);
      if (!bytes) {
        skipped.push({ filename, reason: '文件读取失败' });
        continue;
      }
      const ex = extractMarkdown(bytes, format);
      if (!ex.ok) {
        skipped.push({ filename, reason: ex.reason });
        continue;
      }
      const blocks = parseMarkdownToBlocks(ex.md);
      if (blocks.length === 0) {
        skipped.push({ filename, reason: '解析后无内容' });
        continue;
      }
      parsed.set(tempId, { blocks, filename, format });
    }

    if (parsed.size === 0) {
      return json({ ok: false, error: '所有文件都无法导入', skipped }, 200);
    }

    // 2) 落库:导入阶段追加在既有阶段之后。
    const maxPhaseIdx = (await sbRest(`phases?select=idx&space_id=eq.${spaceId}&order=idx.desc&limit=1`))[0]?.idx ?? 0;
    const importedAt = new Date().toISOString();
    let phaseIdx = Number(maxPhaseIdx) || 0;
    let createdPhases = 0;
    let createdUnits = 0;
    const createdUnitIds: string[] = [];

    for (const p of phasesIn) {
      const unitsIn = (Array.isArray(p?.units) ? p.units : []).filter((u: any) =>
        parsed.has(String(u?.tempId ?? '')),
      );
      if (unitsIn.length === 0) continue; // 该阶段所有文件都被跳过,不建空阶段

      phaseIdx += 1;
      const phaseRows = await sbInsert('phases', {
        space_id: spaceId,
        idx: phaseIdx,
        title: String(p?.title ?? '导入内容'),
        // 导入(目录+内容)的阶段始终可读;路径页 computePhaseStatuses 会据「单元有内容」解锁。
        status: 'active',
      });
      const phaseId = phaseRows?.[0]?.id;
      if (!phaseId) {
        return json({ error: '建阶段失败', createdPhases, createdUnits, skipped }, 500);
      }
      createdPhases += 1;

      let unitIdx = 0;
      for (const u of unitsIn) {
        const tempId = String(u?.tempId ?? '');
        const got = parsed.get(tempId)!;
        unitIdx += 1;
        const unitRows = await sbInsert('units', {
          space_id: spaceId,
          phase_id: phaseId,
          idx: unitIdx,
          title: String(u?.unit_title ?? got.filename),
          status: 'learning', // 内容已在,非未生成 → 不触发 gen_unit
          source: 'imported',
          content: got.blocks,
          import_meta: {
            filename: got.filename,
            format: got.format,
            imported_at: importedAt,
          },
          generated_at: importedAt,
        });
        const unitId = unitRows?.[0]?.id;
        if (unitId) {
          createdUnits += 1;
          createdUnitIds.push(unitId);
          // 底账(尽力而为,§6)。失败不阻断。
          await sbInsert('learning_events', {
            user_id: spaceRows[0].user_id,
            space_id: spaceId,
            type: 'content_imported',
            payload: { unitId, filename: got.filename, format: got.format },
          });
        }
      }
    }

    return json({
      ok: createdUnits > 0,
      createdPhases,
      createdUnits,
      createdUnitIds,
      skipped,
    });
  } catch (err) {
    console.error('[import-content] 未处理异常:', err);
    return json({ error: '导入服务异常,请稍后再试。' }, 500);
  }
});

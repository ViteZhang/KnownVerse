// 客户端导入链路(施工《多格式入库与保真导入》§2)。
//
// 职责到此为止:选文件 → 闸门校验 → 上传到 imports 私有桶 → 调 import-content。
// 不在客户端解析内容(抽取/解析全在服务端 service-role,§3)。
//
// SDK 56 API(已对照官方文档):
//   · expo-document-picker: getDocumentAsync({ type, multiple, copyToCacheDirectory })
//     → { canceled, assets:[{ uri, name, size?, mimeType? }] }
//   · expo-file-system: new File(uri).bytes() → Uint8Array(读原始字节用于上传)
//
// ⚠️ 这两个是原生模块,故用「懒加载」:仅在用户真正发起导入时才 require,
//    避免登录/首页等普通路径在 eval 期触碰原生模块——若某个构建没装上对应 pod,
//    静态 import 会在加载首页时直接崩溃(登录即闪退)。懒加载下最坏只是导入按钮报错。

import {
  IMPORT_ALLOWED_EXTENSIONS,
  IMPORT_MAX_FILE_BYTES,
  IMPORT_MAX_FILES_PER_BATCH,
  formatBytes,
} from '@/lib/import-config';
import { supabase } from '@/lib/supabase';

export type PickedFile = {
  tempId: string;
  uri: string;
  filename: string;
  format: string; // md | markdown | txt | docx
  size: number;
};

export type ImportResult = {
  ok: boolean;
  createdPhases?: number;
  createdUnits?: number;
  createdUnitIds?: string[];
  skipped?: { filename: string; reason: string }[];
  error?: string;
};

const MIME: Record<string, string> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(name ?? '');
  return m ? m[1].toLowerCase() : '';
}

/**
 * 弹系统选择器选文件(多选)。type 用通配符,选后按扩展名校验,规避 .md 在
 * 部分平台被 MIME 过滤隐藏的问题;再据闸门做大小/数量友好拦截。
 * @returns { files } 或 { canceled } 或 { error }(已是可直接展示的中文文案)。
 */
export async function pickImportFiles(): Promise<{
  files?: PickedFile[];
  canceled?: boolean;
  error?: string;
}> {
  let DocumentPicker: typeof import('expo-document-picker');
  try {
    DocumentPicker = await import('expo-document-picker');
  } catch {
    return { error: '导入功能需要更新到最新版 App(缺少所需原生模块)。' };
  }
  const res = await DocumentPicker.getDocumentAsync({
    type: '*/*',
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (res.canceled) return { canceled: true };

  const assets = res.assets ?? [];
  if (assets.length === 0) return { canceled: true };
  if (assets.length > IMPORT_MAX_FILES_PER_BATCH) {
    return { error: `一次最多导入 ${IMPORT_MAX_FILES_PER_BATCH} 个文件。` };
  }

  const files: PickedFile[] = [];
  for (const a of assets) {
    const filename = a.name ?? '未命名文件';
    const ext = extOf(filename);
    if (!(IMPORT_ALLOWED_EXTENSIONS as readonly string[]).includes(ext)) {
      return { error: `「${filename}」不是支持的格式(仅 md / txt / docx)。` };
    }
    const size = a.size ?? 0;
    if (size > IMPORT_MAX_FILE_BYTES) {
      return {
        error: `「${filename}」太大(${formatBytes(size)}),单文件上限 ${formatBytes(IMPORT_MAX_FILE_BYTES)}。`,
      };
    }
    files.push({
      tempId: `f${files.length}_${Date.now()}`,
      uri: a.uri,
      filename,
      format: ext === 'markdown' ? 'md' : ext,
      size,
    });
  }
  return { files };
}

// 桶内对象名:用户命名空间下唯一即可(不依赖 Hermes 未必有的 crypto.randomUUID)。
function objectId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 上传一个文件到 imports/{uid}/{id}.{ext},返回桶内对象路径。 */
async function uploadOne(uid: string, f: PickedFile): Promise<string> {
  const { File } = await import('expo-file-system'); // 懒加载原生模块
  const bytes = await new File(f.uri).bytes(); // Uint8Array
  const objectPath = `${uid}/${objectId()}.${f.format}`;
  const { error } = await supabase.storage
    .from('imports')
    .upload(objectPath, bytes, {
      contentType: MIME[f.format] ?? 'application/octet-stream',
      upsert: false,
    });
  if (error) throw new Error(`上传「${f.filename}」失败:${error.message}`);
  return objectPath;
}

/**
 * 把选好的文件导入到某空间(S3:跳过 AI 骨架,1 文件 1 单元落进一个「导入内容」阶段)。
 * 上传 → 组装平铺骨架 → 调 import-content。
 */
export async function importFilesToSpace(
  spaceId: string,
  files: PickedFile[],
): Promise<ImportResult> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const uid = session?.user?.id;
  if (!uid) return { ok: false, error: '未登录,无法导入。' };
  if (files.length === 0) return { ok: false, error: '没有选择文件。' };

  // 1) 逐个上传到私有桶。
  const uploaded: { tempId: string; path: string; filename: string; format: string }[] =
    [];
  try {
    for (const f of files) {
      const path = await uploadOne(uid, f);
      uploaded.push({ tempId: f.tempId, path, filename: f.filename, format: f.format });
    }
  } catch (e: any) {
    return { ok: false, error: e?.message ?? '上传失败,请重试。' };
  }

  // 2) S3 平铺骨架:单个「导入内容」阶段,按上传顺序 1 文件 1 单元。
  const skeleton = {
    phases: [
      {
        title: '导入内容',
        units: uploaded.map((u) => ({
          tempId: u.tempId,
          unit_title: u.filename.replace(/\.[^.]+$/, ''),
        })),
      },
    ],
  };

  // 3) 调服务端抽取/解析/落库。
  const { data, error } = await supabase.functions.invoke('import-content', {
    body: { spaceId, userId: uid, files: uploaded, skeleton },
  });
  if (error) return { ok: false, error: error.message ?? '导入失败,请稍后再试。' };
  if (data?.error) return { ok: false, error: data.error };
  return data as ImportResult;
}

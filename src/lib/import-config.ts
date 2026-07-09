// 导入功能的成本闸门(施工 §1「成本闸门」)。
//
// 这里是「集中、可一键调」的开关:正式版放开 = 调大或注掉这几个数,
// 业务逻辑不散落到各模块。客户端用前两个做选文件/上传前的友好拦截;
// 单空间累计上限(IMPORT_MAX_UNITS_PER_SPACE)由 Edge Function `import-content`
// 在落库前校验——那边有一份同值常量,改这里时记得同步(已在该文件顶部注明)。

/** 单文件大小上限(字节)。超过则在上传前拦截,不静默失败。 */
export const IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024; // 2MB

/** 单次导入的文件数上限。 */
export const IMPORT_MAX_FILES_PER_BATCH = 10;

/** 单空间导入单元累计上限(防止把成本/单元数撑爆)。服务端兜底,这里仅作展示与前置提示。 */
export const IMPORT_MAX_UNITS_PER_SPACE = 50;

/** 本期允许导入的格式(MIME / 扩展名)。docx 在 S5 接入,先放开占位。 */
export const IMPORT_ALLOWED_EXTENSIONS = ['md', 'markdown', 'txt', 'docx'] as const;

/** 人类可读的大小,用于拦截文案。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

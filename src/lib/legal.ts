// 法务链接(Stage 2 §3):隐私政策 / 用户协议。集中放一处,托管好后替换真实地址即可。
//
// 两个商店都要求应用内能访问到隐私政策;注册环节要有同意提示。
// 下面是占位地址 —— 上架前必须替换成《上架物料清单》§8 托管后的真实 URL。
import { openBrowserAsync, WebBrowserPresentationStyle } from 'expo-web-browser';

export const LEGAL_LINKS = {
  // TODO(上架前替换):隐私政策托管地址。
  privacy: 'https://dreamerlab.cn/learnpath/privacy',
  // TODO(上架前替换):用户协议托管地址。
  terms: 'https://dreamerlab.cn/learnpath/terms',
} as const;

export type LegalLinkKey = keyof typeof LEGAL_LINKS;

/** 应用内浏览器打开法务链接(native 走 in-app browser,失败静默)。 */
export async function openLegalLink(key: LegalLinkKey): Promise<void> {
  try {
    await openBrowserAsync(LEGAL_LINKS[key], {
      presentationStyle: WebBrowserPresentationStyle.AUTOMATIC,
    });
  } catch {
    // 打开失败(无网络 / 不支持):静默,不阻塞。
  }
}

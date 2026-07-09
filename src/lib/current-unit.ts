// 跨屏共享「当前要打开的单元 id」。
// 路径页点单元时 setCurrentUnitId，单元 tab 用 useCurrentUnitId 读取并加载。
// （Step 4 接入正式导航后可由路由参数替代。）
//
// 跨端续学：可选带一个 pendingAnchor（单元内位置=标题块序号，与网页端一致）。
// 「继续学习」入口带 anchor 打开单元；单元页加载后 consumePendingAnchor() 取一次并滚动过去。
// 普通点单元不带 anchor（从头读）。
import { useSyncExternalStore } from 'react';

let currentId: string | null = null;
let pendingAnchor: string | null = null;
const listeners = new Set<() => void>();

export function setCurrentUnitId(id: string | null, anchor: string | null = null) {
  currentId = id;
  pendingAnchor = anchor;
  listeners.forEach((l) => l());
}

/** 取一次「续学锚点」并清空（只用于本次打开的滚动定位）。 */
export function consumePendingAnchor(): string | null {
  const a = pendingAnchor;
  pendingAnchor = null;
  return a;
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

function getSnapshot() {
  return currentId;
}

export function useCurrentUnitId(): string | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

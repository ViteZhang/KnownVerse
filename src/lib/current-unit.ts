// 跨屏共享「当前要打开的单元 id」。
// 路径页点单元时 setCurrentUnitId，单元 tab 用 useCurrentUnitId 读取并加载。
// （Step 4 接入正式导航后可由路由参数替代。）
import { useSyncExternalStore } from 'react';

let currentId: string | null = null;
const listeners = new Set<() => void>();

export function setCurrentUnitId(id: string | null) {
  currentId = id;
  listeners.forEach((l) => l());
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

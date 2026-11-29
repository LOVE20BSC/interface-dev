import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

/**
 * Node ≥ 25 自带实验性 WebStorage 全局（`localStorage` / `sessionStorage`）。没有传
 * `--localstorage-file` 时它是 `undefined`；而 vitest 的 jsdom 环境把 `window` 指向
 * `globalThis`，于是 Node 的这个 getter 遮蔽了 jsdom 自己的实现 —— 测试里
 * `window.localStorage.clear()` 直接抛 `Cannot read properties of undefined`
 * （默认环境 121 红，W-IF-09）。CI 用 Node 24，没有这个全局，jsdom 存储正常。
 *
 * 这里在 Node ≥ 25（且没有 `--localstorage-file` 后端）时直接绑定一个最小的内存版
 * `Storage`，让默认 `pnpm test` 在 Node ≥ 25 也能跑；Node 24（CI）完全不走这个分支，
 * jsdom 存储行为不变。不想依赖这层兜底时可显式
 * `NODE_OPTIONS=--no-experimental-webstorage`（ADR-0015 已记录该边界）。
 */
function memoryStorage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length(): number {
      return entries.size;
    },
    clear(): void {
      entries.clear();
    },
    getItem(key: string): string | null {
      return entries.get(String(key)) ?? null;
    },
    key(index: number): string | null {
      return [...entries.keys()][index] ?? null;
    },
    removeItem(key: string): void {
      entries.delete(String(key));
    },
    setItem(key: string, value: string): void {
      entries.set(String(key), String(value));
    },
  };
}

/** jsdom 存储可用时保持原样；Node ≥ 25 的 WebStorage 全局把它遮蔽时才补内存实现。 */
function bindMemoryStorage(name: 'localStorage' | 'sessionStorage'): void {
  try {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value: memoryStorage(),
    });
  } catch {
    // 只读的宿主全局：交给 NODE_OPTIONS=--no-experimental-webstorage，不阻塞测试启动。
  }
}

const NODE_MAJOR = Number.parseInt(process.versions.node.split('.')[0] ?? '', 10);
/** `--localstorage-file` 让 Node 的 WebStorage 有真实后端；此时它本身就是可用的 Storage。 */
const HAS_WEBSTORAGE_BACKING_FILE =
  (process.env.NODE_OPTIONS ?? '').includes('--localstorage-file') ||
  process.execArgv.some((arg) => arg.startsWith('--localstorage-file'));

if (typeof window !== 'undefined' && NODE_MAJOR >= 25 && !HAS_WEBSTORAGE_BACKING_FILE) {
  bindMemoryStorage('localStorage');
  bindMemoryStorage('sessionStorage');
}

afterEach(() => {
  cleanup();
});

if (typeof window !== 'undefined') {
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string): MediaQueryList =>
        ({
          matches: false,
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        }) as MediaQueryList,
    });
  }

  if (typeof window.ResizeObserver !== 'function') {
    class ResizeObserverMock {
      public observe(): void {}
      public unobserve(): void {}
      public disconnect(): void {}
    }
    Object.defineProperty(window, 'ResizeObserver', {
      writable: true,
      value: ResizeObserverMock,
    });
  }

  if (typeof window.HTMLElement.prototype.scrollIntoView !== 'function') {
    window.HTMLElement.prototype.scrollIntoView = () => {};
  }

  if (typeof window.scrollTo !== 'function') {
    window.scrollTo = vi.fn();
  }

  if (navigator.clipboard === undefined) {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  }
}

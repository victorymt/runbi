// ============================================================
// 组件测试的全局环境补丁。
// jsdom 只实现了 DOM 的一部分，组件里用到但 jsdom 没有的 API 在这里补齐。
// ============================================================

// IndexedDB：store 的持久化走 idb-keyval，jsdom 没有原生实现
import 'fake-indexeddb/auto'
import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'

// Sheet 聚焦输入框后会调用 scrollIntoView 把输入框滚到可视区，jsdom 没实现
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = function scrollIntoView() {}
}

// ResultCard / Dock 用了 requestAnimationFrame；jsdom 默认环境不保证有
if (typeof globalThis.requestAnimationFrame !== 'function') {
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
    setTimeout(() => cb(Date.now()), 0) as unknown as number) as typeof requestAnimationFrame
  globalThis.cancelAnimationFrame = ((id: number) => clearTimeout(id)) as typeof cancelAnimationFrame
}

// jsdom 的 window.confirm 是「未实现」的空函数（返回 undefined），
// 需要确认框的组件在各自用例里用 vi.spyOn(window, 'confirm') 覆盖。

afterEach(() => {
  cleanup()
})

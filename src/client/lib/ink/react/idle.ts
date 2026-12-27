"use client"

import * as React from "react"

export interface InkTextureScheduleValue {
  /** 是否允许当前渲染树注入纹理样式与 SVG 蒙版定义 */
  ready: boolean
  /** Provider 是否已统一管理全量纸纹注入，避免子组件重复挂载 */
  managedAllTiles: boolean
}

export const InkTextureScheduleContext = React.createContext<InkTextureScheduleValue>({
  ready: true,
  managedAllTiles: false,
})

export function useInkTextureSchedule(): InkTextureScheduleValue {
  return React.useContext(InkTextureScheduleContext)
}

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number
  cancelIdleCallback?: (handle: number) => void
}

/**
 * 在浏览器空闲时段调度回调；当环境不支持 requestIdleCallback 时自动降级为 setTimeout。
 */
export function scheduleIdle(callback: () => void, timeoutMs = 1500): () => void {
  if (typeof window === "undefined") {
    return () => {}
  }
  const win = window as IdleWindow
  if (typeof win.requestIdleCallback === "function") {
    const id = win.requestIdleCallback(() => callback(), { timeout: timeoutMs })
    return () => {
      if (typeof win.cancelIdleCallback === "function") {
        win.cancelIdleCallback(id)
      }
    }
  }
  const timer = globalThis.setTimeout(callback, 0)
  return () => {
    globalThis.clearTimeout(timer)
  }
}

export function useIdleReady(defer: boolean, suspended = false): boolean {
  const [ready, setReady] = React.useState(() => !defer && !suspended)

  React.useEffect(() => {
    if (suspended) {
      setReady(false)
      return
    }
    if (!defer) {
      setReady(true)
      return
    }
    let cancelled = false
    const cancel = scheduleIdle(() => {
      if (!cancelled) setReady(true)
    })
    return () => {
      cancelled = true
      cancel()
    }
  }, [defer, suspended])

  return !suspended && ready
}

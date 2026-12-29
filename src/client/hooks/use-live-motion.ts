"use client"

export function motionIsOff(el?: Element | null, providerReduced = false): boolean {
  if (providerReduced) return true
  if (typeof window === "undefined") return false
  const node = el ?? (typeof document !== "undefined" ? document.documentElement : null)
  if (node?.closest?.('[data-motion="reduced"]')) return true
  if (node && typeof window.getComputedStyle === "function" && window.getComputedStyle(node)?.getPropertyValue?.("--ll-motion")?.trim() === "0") return true
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false
}

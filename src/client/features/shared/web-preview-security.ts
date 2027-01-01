import type { InAppWebPreviewMode } from "./InAppWebPreviewDialog";

export const DEFAULT_TRUSTED_CONFERENCE_DOMAINS: readonly string[] = [
  "meeting.tencent.com",
  "voovmeeting.com",
  "zoom.us",
  "zoom.com.cn",
  "teams.microsoft.com",
  "meet.google.com",
  "meeting.dingtalk.com",
  "vc.feishu.cn",
  "meetings.feishu.cn",
  "meeting.feishu.cn",
  "webex.com",
  "meet.jit.si",
  "classin.com",
  "eeo.cn",
];

export const DEFAULT_TRUSTED_CHECKOUT_DOMAINS: readonly string[] = [
  "checkout.stripe.com",
  "pay.stripe.com",
  "billing.stripe.com",
  "openapi.alipay.com",
  "mapi.alipay.com",
  "excashier.alipay.com",
  "pay.weixin.qq.com",
  "wx.tenpay.com",
];

export type WebPreviewBlockReason =
  | "empty"
  | "invalid_url"
  | "unsupported_protocol"
  | "credentials_not_allowed"
  | "same_origin"
  | "private_or_ip_host"
  | "untrusted_conference_domain"
  | "untrusted_checkout_domain";

export interface InAppWebPreviewPolicyDecision {
  allowed: boolean;
  normalizedUrl: string;
  displayHost: string;
  origin: string;
  blockReason?: WebPreviewBlockReason;
  sandbox: string;
  allow: string;
}

export interface EvaluateWebPreviewOptions {
  currentOrigin?: string;
  trustedConferenceDomains?: readonly string[];
  trustedCheckoutDomains?: readonly string[];
}

const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const DOMAIN_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

let runtimeTrustedConferenceDomains: string[] = [...DEFAULT_TRUSTED_CONFERENCE_DOMAINS];
let runtimeTrustedCheckoutDomains: string[] = [...DEFAULT_TRUSTED_CHECKOUT_DOMAINS];

function isIpOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  // IPv6 literals appear with brackets or colons
  if (host.includes(":") || host.startsWith("[") || host.endsWith("]")) {
    return true;
  }
  if (IPV4_REGEX.test(host)) {
    return true;
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  return false;
}

export function normalizeTrustedDomain(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  if (value.includes("://")) {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
        return null;
      }
      value = parsed.hostname;
    } catch {
      return null;
    }
  } else {
    const slashIdx = value.search(/[/?#]/);
    if (slashIdx >= 0) {
      value = value.slice(0, slashIdx);
    }
    const colonIdx = value.indexOf(":");
    if (colonIdx >= 0) {
      value = value.slice(0, colonIdx);
    }
  }
  value = value.toLowerCase().trim().replace(/^\*\./, "").replace(/\.$/, "");
  if (!value || value.includes("*") || !value.includes(".") || isIpOrLocalHostname(value)) {
    return null;
  }
  const labels = value.split(".");
  if (labels.some((label) => !DOMAIN_LABEL_REGEX.test(label))) {
    return null;
  }
  return value;
}

export function normalizeTrustedDomainList(raw?: readonly string[] | null): string[] {
  if (!raw || raw.length === 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    const normalized = normalizeTrustedDomain(item);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

export function setTrustedPreviewDomains(policy: {
  trustedConferenceDomains?: readonly string[] | null;
  trustedCheckoutDomains?: readonly string[] | null;
}): void {
  const conference = normalizeTrustedDomainList(policy.trustedConferenceDomains);
  if (conference.length > 0) {
    runtimeTrustedConferenceDomains = conference;
  }
  const checkout = normalizeTrustedDomainList(policy.trustedCheckoutDomains);
  if (checkout.length > 0) {
    runtimeTrustedCheckoutDomains = checkout;
  }
}

export function getTrustedPreviewDomains(): {
  trustedConferenceDomains: readonly string[];
  trustedCheckoutDomains: readonly string[];
} {
  return {
    trustedConferenceDomains: runtimeTrustedConferenceDomains,
    trustedCheckoutDomains: runtimeTrustedCheckoutDomains,
  };
}

export function resetTrustedPreviewDomains(): void {
  runtimeTrustedConferenceDomains = [...DEFAULT_TRUSTED_CONFERENCE_DOMAINS];
  runtimeTrustedCheckoutDomains = [...DEFAULT_TRUSTED_CHECKOUT_DOMAINS];
}

function matchesTrustedDomain(hostname: string, allowlist: readonly string[]): boolean {
  const normalizedHost = hostname.toLowerCase().replace(/\.$/, "");
  for (const domain of allowlist) {
    if (normalizedHost === domain || normalizedHost.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}

function resolveCurrentOrigin(override?: string): string {
  if (override) {
    try {
      return new URL(override).origin;
    } catch {
      return override;
    }
  }
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "http://localhost";
}

export function evaluateInAppWebPreviewUrl(
  rawUrl: string,
  mode: InAppWebPreviewMode,
  options?: EvaluateWebPreviewOptions,
): InAppWebPreviewPolicyDecision {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      allowed: false,
      normalizedUrl: "",
      displayHost: "",
      origin: "",
      blockReason: "empty",
      sandbox: "",
      allow: "",
    };
  }

  const currentOrigin = resolveCurrentOrigin(options?.currentOrigin);
  let parsed: URL;
  try {
    parsed = new URL(trimmed, currentOrigin);
  } catch {
    return {
      allowed: false,
      normalizedUrl: trimmed,
      displayHost: trimmed,
      origin: "",
      blockReason: "invalid_url",
      sandbox: "",
      allow: "",
    };
  }

  const displayHost = parsed.host || trimmed;

  // 1. 协议校验：conference / checkout 强制 HTTPS；reference 仅允许 http: / https:
  if (mode === "conference" || mode === "checkout") {
    if (parsed.protocol !== "https:") {
      return {
        allowed: false,
        normalizedUrl: trimmed,
        displayHost,
        origin: parsed.origin,
        blockReason: "unsupported_protocol",
        sandbox: "",
        allow: "",
      };
    }
  } else if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      allowed: false,
      normalizedUrl: trimmed,
      displayHost,
      origin: parsed.origin,
      blockReason: "unsupported_protocol",
      sandbox: "",
      allow: "",
    };
  }

  // 2. 禁止 URL 凭据段（防止钓鱼混淆与凭据泄露）
  if (parsed.username || parsed.password) {
    return {
      allowed: false,
      normalizedUrl: trimmed,
      displayHost,
      origin: parsed.origin,
      blockReason: "credentials_not_allowed",
      sandbox: "",
      allow: "",
    };
  }

  // 3. 禁止将本站同源 URL 传入外部预览 iframe，彻底阻断沙箱逃逸面
  if (parsed.origin === currentOrigin) {
    return {
      allowed: false,
      normalizedUrl: trimmed,
      displayHost,
      origin: parsed.origin,
      blockReason: "same_origin",
      sandbox: "",
      allow: "",
    };
  }

  // 4. conference 与 checkout 模式禁止内网/IP 主机并强制命中受信任域名白名单
  if (mode === "conference") {
    if (isIpOrLocalHostname(parsed.hostname)) {
      return {
        allowed: false,
        normalizedUrl: trimmed,
        displayHost,
        origin: parsed.origin,
        blockReason: "private_or_ip_host",
        sandbox: "",
        allow: "",
      };
    }
    const conferenceDomains =
      options?.trustedConferenceDomains !== undefined
        ? normalizeTrustedDomainList(options.trustedConferenceDomains)
        : runtimeTrustedConferenceDomains;
    if (!matchesTrustedDomain(parsed.hostname, conferenceDomains)) {
      return {
        allowed: false,
        normalizedUrl: trimmed,
        displayHost,
        origin: parsed.origin,
        blockReason: "untrusted_conference_domain",
        sandbox: "",
        allow: "",
      };
    }
    return {
      allowed: true,
      normalizedUrl: parsed.toString(),
      displayHost,
      origin: parsed.origin,
      // 仅对通过白名单的受信任 HTTPS 会议源开放最小会议沙箱与绑定明确目标源的音视频权限（移除 display-capture）
      sandbox: "allow-scripts allow-same-origin allow-forms allow-modals",
      allow: `camera ${parsed.origin}; microphone ${parsed.origin}; fullscreen ${parsed.origin}; autoplay ${parsed.origin}`,
    };
  }

  if (mode === "checkout") {
    if (isIpOrLocalHostname(parsed.hostname)) {
      return {
        allowed: false,
        normalizedUrl: trimmed,
        displayHost,
        origin: parsed.origin,
        blockReason: "private_or_ip_host",
        sandbox: "",
        allow: "",
      };
    }
    const checkoutDomains =
      options?.trustedCheckoutDomains !== undefined
        ? normalizeTrustedDomainList(options.trustedCheckoutDomains)
        : runtimeTrustedCheckoutDomains;
    if (!matchesTrustedDomain(parsed.hostname, checkoutDomains)) {
      return {
        allowed: false,
        normalizedUrl: trimmed,
        displayHost,
        origin: parsed.origin,
        blockReason: "untrusted_checkout_domain",
        sandbox: "",
        allow: "",
      };
    }
    return {
      allowed: true,
      normalizedUrl: parsed.toString(),
      displayHost,
      origin: parsed.origin,
      // 仅对受信任支付网关域名渲染收银台，移除非必要媒体权限
      sandbox: "allow-scripts allow-same-origin allow-forms allow-modals",
      allow: "fullscreen",
    };
  }

  // 5. reference 模式：移除 allow-same-origin，仅保留最小化沙箱与 fullscreen 权限
  return {
    allowed: true,
    normalizedUrl: parsed.toString(),
    displayHost,
    origin: parsed.origin,
    sandbox: "allow-scripts allow-forms",
    allow: "fullscreen",
  };
}

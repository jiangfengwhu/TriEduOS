#!/usr/bin/env node
/**
 * 校验目标 HTTP(S) 端点的安全响应头存在、唯一且策略合规（去重与策略断言）。
 * 默认校验：X-Frame-Options、X-Content-Type-Options、Referrer-Policy、
 * Content-Security-Policy（含 'wasm-unsafe-eval' 与 blob:）、Strict-Transport-Security（含 max-age=）。
 *
 * 用法：
 *   node scripts/check-security-headers.mjs [url ...]
 *   SECURITY_HEADERS_URL=https://eduos.297782.xyz/api/health node scripts/check-security-headers.mjs
 */

import http from "node:http";
import https from "node:https";
import { resolve } from "node:path";

export const REQUIRED_UNIQUE_SECURITY_HEADERS = [
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
  "content-security-policy",
  "strict-transport-security",
];

/**
 * 统计原始 HTTP rawHeaders 数组中各响应头（忽略大小写）的出现次数与值列表。
 * @param {string[]} rawHeaders
 */
export function countRawHeaders(rawHeaders = []) {
  const counts = new Map();
  const values = new Map();
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const name = String(rawHeaders[i] ?? "").trim().toLowerCase();
    const val = String(rawHeaders[i + 1] ?? "").trim();
    if (!name) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
    if (!values.has(name)) {
      values.set(name, []);
    }
    values.get(name).push(val);
  }
  return { counts, values };
}

/**
 * 校验必需安全响应头是否全部存在且各自仅出现 1 次。
 * @param {string[]} rawHeaders
 * @param {string[]} requiredHeaders
 */
export function validateUniqueSecurityHeaders(
  rawHeaders,
  requiredHeaders = REQUIRED_UNIQUE_SECURITY_HEADERS,
) {
  const { counts, values } = countRawHeaders(rawHeaders);
  const details = [];
  const errors = [];

  for (const header of requiredHeaders) {
    const key = header.toLowerCase();
    const count = counts.get(key) || 0;
    const headerValues = values.get(key) || [];
    const ok = count === 1 && headerValues[0].length > 0;

    details.push({
      header: key,
      count,
      values: headerValues,
      ok,
    });

    if (count === 0) {
      errors.push(`缺少必需安全响应头：${key}（期望出现 1 次，实际 0 次）`);
    } else if (count > 1) {
      errors.push(
        `检测到重复安全响应头：${key}（期望出现 1 次，实际 ${count} 次，值=${JSON.stringify(headerValues)}）`,
      );
    } else if (headerValues[0].length === 0) {
      errors.push(`安全响应头值为空：${key}`);
    } else if (key === "content-security-policy") {
      const csp = headerValues[0];
      const cspErrors = [];
      if (!csp.includes("'wasm-unsafe-eval'")) {
        cspErrors.push("Content-Security-Policy 缺少 'wasm-unsafe-eval' 指令（影响本地 TinyASR/Piper WASM 引擎）");
      }
      if (!csp.includes("blob:")) {
        cspErrors.push("Content-Security-Policy 缺少 blob: 指令（影响站内 PDF.js 预览与本地 Web Worker）");
      }
      if (cspErrors.length > 0) {
        details[details.length - 1].ok = false;
        errors.push(...cspErrors);
      }
    } else if (key === "strict-transport-security") {
      const hsts = headerValues[0];
      const maxAgeMatch = /\bmax-age=(\d+)/i.exec(hsts);
      if (!maxAgeMatch || Number.parseInt(maxAgeMatch[1], 10) <= 0) {
        details[details.length - 1].ok = false;
        errors.push(
          `Strict-Transport-Security 缺少有效的 max-age= 正整数指令（实际值=${JSON.stringify(hsts)}）`,
        );
      }
    }
  }

  const permCount = counts.get("permissions-policy") || 0;
  const permValues = values.get("permissions-policy") || [];
  if (permCount > 1) {
    errors.push(
      `检测到重复安全响应头：permissions-policy（期望最多出现 1 次，实际 ${permCount} 次，值=${JSON.stringify(permValues)}）`,
    );
  } else if (permCount === 1 && /\bmicrophone=\(\s*\)/.test(permValues[0])) {
    errors.push(
      `Permissions-Policy 禁止了麦克风访问（microphone=()），请更新为 microphone=(self) 以支持本地语音输入`,
    );
  }

  return {
    ok: errors.length === 0,
    details,
    errors,
  };
}

export function fetchRawResponseHeaders(targetUrl, timeoutMs = 15000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const parsed = new URL(targetUrl);
    const client = parsed.protocol === "https:" ? https : http;
    const req = client.request(
      parsed,
      {
        method: "GET",
        timeout: timeoutMs,
        headers: {
          "User-Agent": "TriEduOS-Security-Header-Check/1.0",
          Accept: "application/json, text/html, */*",
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => {
          resolvePromise({
            statusCode: res.statusCode ?? 0,
            rawHeaders: res.rawHeaders ?? [],
          });
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error(`请求超时（>${timeoutMs}ms）：${targetUrl}`));
    });
    req.on("error", rejectPromise);
    req.end();
  });
}

export async function runSecurityHeaderCheck(argv = process.argv.slice(2), env = process.env) {
  const cliUrls = argv.filter((a) => !a.startsWith("-"));
  const targetUrls =
    cliUrls.length > 0
      ? cliUrls
      : [env.SECURITY_HEADERS_URL || "https://eduos.297782.xyz/api/health"];
  const timeoutMs = Number.parseInt(String(env.SECURITY_HEADERS_TIMEOUT_MS || "15000"), 10) || 15000;

  let overallExitCode = 0;
  let lastStatusCode = 0;
  let lastResult = null;

  for (const targetUrl of targetUrls) {
    console.log(`[security-headers] 正在探测安全响应头去重与策略合规性：${targetUrl}`);
    const { statusCode, rawHeaders } = await fetchRawResponseHeaders(targetUrl, timeoutMs);
    lastStatusCode = statusCode;

    if (statusCode < 200 || statusCode >= 400) {
      console.error(`[security-headers] 探测失败：HTTP ${statusCode} (${targetUrl})`);
      overallExitCode = 1;
      lastResult = null;
      continue;
    }

    const result = validateUniqueSecurityHeaders(rawHeaders);
    lastResult = result;
    for (const item of result.details) {
      const badge = item.ok ? "OK" : "FAIL";
      console.log(
        `  [${badge}] ${item.header}: count=${item.count}, values=${JSON.stringify(item.values)}`,
      );
    }

    if (!result.ok) {
      for (const err of result.errors) {
        console.error(`::error::[${targetUrl}] ${err}`);
      }
      overallExitCode = 1;
      continue;
    }

    console.log(
      `[security-headers] 安全响应头断言通过（${targetUrl}：${REQUIRED_UNIQUE_SECURITY_HEADERS.length} 项必需响应头均存在、唯一且策略合规）。`,
    );
  }

  return { exitCode: overallExitCode, statusCode: lastStatusCode, result: lastResult };
}

const isMainModule =
  typeof process !== "undefined" &&
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);

if (isMainModule) {
  runSecurityHeaderCheck()
    .then(({ exitCode }) => {
      process.exit(exitCode);
    })
    .catch((err) => {
      console.error(`[security-headers] 执行异常：${err?.message || err}`);
      process.exit(1);
    });
}

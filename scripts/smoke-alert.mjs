#!/usr/bin/env node
/**
 * TriEduOS 线上冒烟巡检与生产回滚统一告警及恢复闭环脚本
 *
 * 功能：
 *   1. 解析 trirole-smoke-report.json，提取运行时失败入口与摘要信息；
 *   2. 若配置 ALERT_WEBHOOK_URL，发送包含运行链接、失败入口、工件名称与摘要的结构化 JSON 告警；
 *   3. 无论是否配置 Webhook，均通过 GitHub Issues API 按去重标签（如 incident/live-smoke、incident/deploy-rollback）
 *      自动创建或追加评论到现有未关闭 Issue，避免每小时重复建单引发告警风暴；
 *   4. 当 --status recovered 时，若存在未关闭的同标签 Issue，自动追加恢复评论并关闭该 Issue。
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export function parseAlertCliArgs(argv = [], env = {}) {
  const opts = {
    status: "failure",
    source: "live-smoke-monitor",
    stage: "smoke",
    label: "incident/live-smoke",
    title: "",
    reportPath: "",
    artifacts: [],
    rollbackStatus: "",
    baseUrl: env.SMOKE_BASE_URL || "https://eduos.297782.xyz",
    webhookUrl: String(env.ALERT_WEBHOOK_URL ?? "").trim(),
    githubToken: String(env.GITHUB_TOKEN ?? "").trim(),
    repository: String(env.GITHUB_REPOSITORY ?? "").trim(),
    githubApiUrl: String(env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, ""),
    serverUrl: String(env.GITHUB_SERVER_URL ?? "https://github.com").replace(/\/+$/, ""),
    runId: String(env.GITHUB_RUN_ID ?? "").trim(),
    runNumber: String(env.GITHUB_RUN_NUMBER ?? "").trim(),
    workflowName: String(env.GITHUB_WORKFLOW ?? "").trim(),
    sha: String(env.GITHUB_SHA ?? "").trim(),
    refName: String(env.GITHUB_REF_NAME ?? "").trim(),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--status" && next) {
      opts.status = next;
      i += 1;
    } else if (arg === "--source" && next) {
      opts.source = next;
      i += 1;
    } else if (arg === "--stage" && next) {
      opts.stage = next.trim().toLowerCase() || "smoke";
      i += 1;
    } else if (arg === "--label" && next) {
      opts.label = next;
      i += 1;
    } else if (arg === "--title" && next) {
      opts.title = next;
      i += 1;
    } else if (arg === "--report" && next) {
      opts.reportPath = next;
      i += 1;
    } else if (arg === "--artifact" && next) {
      for (const name of next.split(",")) {
        const trimmed = name.trim();
        if (trimmed) opts.artifacts.push(trimmed);
      }
      i += 1;
    } else if (arg === "--rollback-status" && next) {
      opts.rollbackStatus = next;
      i += 1;
    } else if (arg === "--base-url" && next) {
      opts.baseUrl = next;
      i += 1;
    }
  }

  return opts;
}

export function loadSmokeReport(reportPath) {
  if (!reportPath) return null;
  const absPath = resolve(reportPath);
  if (!existsSync(absPath)) return null;
  try {
    return JSON.parse(readFileSync(absPath, "utf8"));
  } catch {
    return null;
  }
}

export function summarizeSmokeReport(report, stage = "smoke") {
  const normalizedStage = String(stage || "smoke").trim().toLowerCase() || "smoke";
  if (!report || typeof report !== "object") {
    let summaryLine = "未找到冒烟 JSON 报告（可能在前置凭据校验、部署切换或网络阶段失败）。";
    if (normalizedStage === "build") {
      summaryLine =
        "生产构建或 PostgreSQL 16 集成测试阶段失败，部署已阻断（尚未进入冒烟验收阶段），请优先查看 Actions 构建与测试日志。";
    } else if (normalizedStage === "deploy") {
      summaryLine =
        "裸机部署同步、服务重启或安全响应头/版本核验阶段失败（尚未进入冒烟验收阶段），请优先排查物理机部署与健康检查日志。";
    }
    return {
      hasReport: false,
      baseUrl: null,
      runtimeTotal: 0,
      runtimePassed: 0,
      runtimeFailed: 0,
      runtimePassRate: 0,
      failedEntries: [],
      summaryLine,
    };
  }

  const summary = report.summary || {};
  const entries = Array.isArray(report.entries) ? report.entries : [];
  const runtimeEntries = entries.filter((e) => e.role !== "auth");
  const runtimeTotal = summary.runtimeTotal ?? runtimeEntries.length;
  const runtimePassed =
    summary.runtimePassed ?? runtimeEntries.filter((e) => e.runtimePassed ?? e.passed).length;
  const runtimeFailed = summary.runtimeFailed ?? Math.max(0, runtimeTotal - runtimePassed);
  const runtimePassRate =
    summary.runtimePassRate ??
    (runtimeTotal > 0 ? Number(((runtimePassed / runtimeTotal) * 100).toFixed(1)) : 0);

  const failedEntries = runtimeEntries
    .filter((e) => !(e.runtimePassed ?? e.passed))
    .map((e) => {
      const reasons = [];
      if (e.navigationError) reasons.push(`导航异常: ${String(e.navigationError).slice(0, 140)}`);
      if (Array.isArray(e.pageErrors) && e.pageErrors.length > 0) {
        reasons.push(`pageerror(${e.pageErrors.length})`);
      }
      if (Array.isArray(e.consoleErrors) && e.consoleErrors.length > 0) {
        reasons.push(`console.error(${e.consoleErrors.length})`);
      }
      if (Array.isArray(e.http5xx) && e.http5xx.length > 0) {
        reasons.push(`HTTP 5xx(${e.http5xx.length})`);
      }
      if (e.errorBoundaryTriggered) {
        reasons.push("ErrorBoundary 触发");
      }
      return {
        entry: `${e.role}/${e.tabId}`,
        roleLabel: e.roleLabel || e.role,
        label: e.label || e.tabId,
        reasons: reasons.length > 0 ? reasons.join("；") : "运行时校验失败",
      };
    });

  const summaryLine =
    runtimeFailed === 0
      ? `运行时可用性通过 ${runtimePassed}/${runtimeTotal} (${runtimePassRate}%)，零运行时错误。`
      : `运行时可用性失败 ${runtimeFailed}/${runtimeTotal}（通过率 ${runtimePassRate}%），失败入口：${failedEntries
          .slice(0, 5)
          .map((f) => f.entry)
          .join(", ")}${failedEntries.length > 5 ? " 等" : ""}。`;

  return {
    hasReport: true,
    baseUrl: report.baseUrl || null,
    runtimeTotal,
    runtimePassed,
    runtimeFailed,
    runtimePassRate,
    failedEntries,
    summaryLine,
  };
}

export function buildRunUrl(opts) {
  if (opts.repository && opts.runId) {
    return `${opts.serverUrl}/${opts.repository}/actions/runs/${opts.runId}`;
  }
  return "";
}

export function buildAlertContent(opts, reportSummary) {
  const runUrl = buildRunUrl(opts);
  const targetUrl = reportSummary.baseUrl || opts.baseUrl || "https://eduos.297782.xyz";
  const isRecovered = opts.status === "recovered";
  const isDeploy = opts.source === "deploy-baremetal";
  const stage = String(opts.stage || "smoke").trim().toLowerCase() || "smoke";
  const isReverifyFailed = opts.rollbackStatus === "reverify-failed";
  const shortSha = opts.sha ? opts.sha.slice(0, 12) : "";

  const defaultTitle =
    stage === "build"
      ? isRecovered
        ? "[恢复] TriEduOS 生产构建与 PG16 集成测试已恢复绿灯"
        : "[P0 告警] TriEduOS 生产构建或 PG16 集成测试失败，部署已阻断"
      : stage === "deploy"
        ? isRecovered
          ? "[恢复] TriEduOS 裸机生产部署流程已恢复正常"
          : "[告警] TriEduOS 裸机生产部署流程异常失败（前置或切换阶段）"
        : isDeploy
          ? isReverifyFailed
            ? "[P0 告警] TriEduOS 生产自动回滚后复验失败，需立即人工介入"
            : "[告警] TriEduOS 生产发布后可用性冒烟失败并触发自动回滚"
          : "[告警] TriEduOS 每小时线上可用性巡检异常";

  const title = opts.title || defaultTitle;
  const severity = isRecovered ? "info" : isReverifyFailed || stage === "build" ? "critical" : "high";

  const effectiveSummaryLine =
    isRecovered && !reportSummary.hasReport && stage === "build"
      ? "生产构建与 PG16 集成测试已恢复绿灯。"
      : isRecovered && !reportSummary.hasReport && stage === "deploy"
        ? "裸机生产部署切换与核验门禁已恢复通过。"
        : reportSummary.summaryLine;

  const lines = [];
  if (isRecovered) {
    const recoveredHeading =
      stage === "build"
        ? "## ✅ 生产构建与 PG16 集成测试已恢复正常"
        : stage === "deploy"
          ? "## ✅ 裸机生产部署流程已恢复正常"
          : "## ✅ 线上可用性巡检已恢复正常";
    lines.push(recoveredHeading);
    lines.push("");
    lines.push(`- **来源工作流**：${opts.workflowName || opts.source}`);
    lines.push(`- **触发阶段**：\`${stage}\``);
    lines.push(`- **目标域名**：\`${targetUrl}\``);
    if (opts.runNumber || opts.runId) {
      lines.push(
        `- **恢复运行**：${opts.runNumber ? `#${opts.runNumber}` : opts.runId}${runUrl ? `（[查看 Actions 运行详情](${runUrl})）` : ""}`,
      );
    }
    if (shortSha) lines.push(`- **提交版本**：\`${shortSha}\``);
    lines.push(`- **校验摘要**：${effectiveSummaryLine}`);
    lines.push("");
    lines.push(
      stage === "build"
        ? "系统已确认生产构建与集成测试恢复通过，自动关闭本告警 Issue。"
        : stage === "deploy"
          ? "系统已确认裸机生产部署恢复通过，自动关闭本告警 Issue。"
          : "系统已确认线上可用性门禁恢复通过，自动关闭本告警 Issue。",
    );
  } else {
    const failureHeading =
      stage === "build"
        ? "## ❌ 生产构建与集成测试失败告警"
        : stage === "deploy"
          ? "## ❌ 裸机生产部署阶段失败告警"
          : isReverifyFailed
            ? "## 🚨 生产自动回滚复验失败（高危）"
            : "## ❌ 线上可用性门禁失败告警";
    lines.push(failureHeading);
    lines.push("");
    lines.push(`- **来源工作流**：${opts.workflowName || opts.source}`);
    lines.push(`- **触发阶段**：\`${stage}\``);
    lines.push(`- **目标域名**：\`${targetUrl}\``);
    if (opts.runNumber || opts.runId) {
      lines.push(
        `- **运行编号**：${opts.runNumber ? `#${opts.runNumber}` : opts.runId}${runUrl ? `（[查看 Actions 运行详情](${runUrl})）` : ""}`,
      );
    }
    if (shortSha) lines.push(`- **提交版本**：\`${shortSha}\``);
    if (opts.rollbackStatus) {
      const rollbackLabelMap = {
        succeeded: "已自动回滚至上一可用版本且回滚后可用性复验通过",
        "reverify-failed": "已触发自动回滚，但回滚后可用性复验依然失败，请立即排查！",
        failed: "自动回滚执行失败，请立即人工介入！",
      };
      lines.push(`- **回滚状态**：${rollbackLabelMap[opts.rollbackStatus] || opts.rollbackStatus}`);
    }
    if (opts.artifacts.length > 0) {
      lines.push(`- **排查工件**：${opts.artifacts.map((a) => `\`${a}\``).join("、")}`);
    }
    lines.push(`- **失败摘要**：${effectiveSummaryLine}`);

    if (reportSummary.failedEntries.length > 0) {
      lines.push("", "### 失败入口明细");
      for (const item of reportSummary.failedEntries.slice(0, 15)) {
        lines.push(`- \`${item.entry}\`（${item.roleLabel} / ${item.label}）：${item.reasons}`);
      }
    }
  }

  const markdown = `${lines.join("\n")}\n`;
  const plainText = [
    isRecovered ? `✅ [恢复] ${title}` : `❌ ${title}`,
    `阶段：${stage}`,
    `目标：${targetUrl}`,
    opts.runNumber ? `运行编号：#${opts.runNumber}` : null,
    runUrl ? `运行链接：${runUrl}` : null,
    opts.artifacts.length > 0 ? `工件：${opts.artifacts.join(", ")}` : null,
    `摘要：${effectiveSummaryLine}`,
  ]
    .filter(Boolean)
    .join("\n");

  const webhookPayload = {
    event: isRecovered ? "smoke_recovered" : "smoke_alert",
    severity,
    source: opts.source,
    stage,
    status: opts.status,
    title,
    text: plainText,
    baseUrl: targetUrl,
    runId: opts.runId || null,
    runNumber: opts.runNumber || null,
    runUrl: runUrl || null,
    sha: shortSha || null,
    rollbackStatus: opts.rollbackStatus || null,
    artifacts: opts.artifacts,
    summary: effectiveSummaryLine,
    runtimeTotal: reportSummary.runtimeTotal,
    runtimePassed: reportSummary.runtimePassed,
    runtimeFailed: reportSummary.runtimeFailed,
    failedEntries: reportSummary.failedEntries,
    timestamp: new Date().toISOString(),
  };

  return { title, markdown, webhookPayload };
}

async function githubRequest(fetchImpl, opts, path, init = {}) {
  const url = `${opts.githubApiUrl}${path}`;
  const res = await fetchImpl(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${opts.githubToken}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "TriEduOS-Smoke-Alert/1.0",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, text };
}

export async function dispatchSmokeAlert(opts, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const report = deps.report !== undefined ? deps.report : loadSmokeReport(opts.reportPath);
  const reportSummary = summarizeSmokeReport(report, opts.stage);
  const { title, markdown, webhookPayload } = buildAlertContent(opts, reportSummary);

  const outcome = {
    status: opts.status,
    webhookSent: false,
    webhookError: null,
    issueAction: "skipped",
    issueNumbers: [],
    issueError: null,
  };

  const isRecovered = opts.status === "recovered";

  // 1. GitHub Issue 去重创建 / 追加评论 / 恢复关闭
  if (opts.githubToken && opts.repository) {
    try {
      const encodedLabel = encodeURIComponent(opts.label);
      const listRes = await githubRequest(
        fetchImpl,
        opts,
        `/repos/${opts.repository}/issues?state=open&labels=${encodedLabel}&per_page=10`,
      );
      if (!listRes.ok) {
        throw new Error(`查询告警 Issue 失败（HTTP ${listRes.status}）：${listRes.text.slice(0, 200)}`);
      }
      const openIssues = (Array.isArray(listRes.json) ? listRes.json : []).filter(
        (item) => !item.pull_request,
      );

      if (isRecovered) {
        if (openIssues.length === 0) {
          outcome.issueAction = "noop-no-open-issue";
        } else {
          for (const issue of openIssues) {
            await githubRequest(
              fetchImpl,
              opts,
              `/repos/${opts.repository}/issues/${issue.number}/comments`,
              {
                method: "POST",
                body: JSON.stringify({ body: markdown }),
              },
            );
            const closeRes = await githubRequest(
              fetchImpl,
              opts,
              `/repos/${opts.repository}/issues/${issue.number}`,
              {
                method: "PATCH",
                body: JSON.stringify({ state: "closed" }),
              },
            );
            if (!closeRes.ok) {
              throw new Error(`关闭 Issue #${issue.number} 失败（HTTP ${closeRes.status}）`);
            }
            outcome.issueNumbers.push(issue.number);
          }
          outcome.issueAction = "closed";
        }
      } else if (openIssues.length > 0) {
        const targetIssue = openIssues[0];
        const commentRes = await githubRequest(
          fetchImpl,
          opts,
          `/repos/${opts.repository}/issues/${targetIssue.number}/comments`,
          {
            method: "POST",
            body: JSON.stringify({ body: markdown }),
          },
        );
        if (!commentRes.ok) {
          throw new Error(`追加告警评论失败（HTTP ${commentRes.status}）`);
        }
        outcome.issueAction = "commented";
        outcome.issueNumbers.push(targetIssue.number);
      } else {
        // 确保标签存在（若已存在返回 422，安全忽略）
        await githubRequest(fetchImpl, opts, `/repos/${opts.repository}/labels`, {
          method: "POST",
          body: JSON.stringify({
            name: opts.label,
            color: "d93f0b",
            description: "TriEduOS 线上巡检或生产回滚自动告警去重标签",
          }),
        }).catch(() => {});

        const createRes = await githubRequest(fetchImpl, opts, `/repos/${opts.repository}/issues`, {
          method: "POST",
          body: JSON.stringify({
            title,
            body: markdown,
            labels: [opts.label],
          }),
        });
        if (!createRes.ok) {
          throw new Error(`创建告警 Issue 失败（HTTP ${createRes.status}）：${createRes.text.slice(0, 200)}`);
        }
        outcome.issueAction = "created";
        if (createRes.json?.number) {
          outcome.issueNumbers.push(createRes.json.number);
        }
      }
    } catch (err) {
      outcome.issueError = err?.message || String(err);
      console.error(`[smoke-alert] GitHub Issue 同步异常：${outcome.issueError}`);
    }
  } else {
    console.warn("[smoke-alert] 未配置 GITHUB_TOKEN 或 GITHUB_REPOSITORY，跳过 GitHub Issue 告警同步。");
  }

  // 2. Webhook 通知（失败时始终发送；恢复时仅在确实关闭了未关闭告警 Issue 时发送，避免每小时正常巡检刷屏）
  const shouldSendWebhook =
    Boolean(opts.webhookUrl) && (!isRecovered || outcome.issueAction === "closed");

  if (shouldSendWebhook) {
    try {
      const res = await fetchImpl(opts.webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "TriEduOS-Smoke-Alert/1.0",
        },
        body: JSON.stringify(webhookPayload),
      });
      if (!res.ok) {
        throw new Error(`Webhook 返回非 2xx 状态码：HTTP ${res.status}`);
      }
      outcome.webhookSent = true;
    } catch (err) {
      outcome.webhookError = err?.message || String(err);
      console.error(`[smoke-alert] Webhook 发送失败：${outcome.webhookError}`);
    }
  }

  console.log(
    `[smoke-alert] 完成：status=${outcome.status}, issueAction=${outcome.issueAction}` +
      (outcome.issueNumbers.length > 0 ? ` (#${outcome.issueNumbers.join(", #")})` : "") +
      `, webhookSent=${outcome.webhookSent}`,
  );
  return outcome;
}

const isMainModule =
  typeof process !== "undefined" &&
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);

if (isMainModule) {
  const opts = parseAlertCliArgs(process.argv.slice(2), process.env);
  dispatchSmokeAlert(opts)
    .then((outcome) => {
      if (outcome.webhookError && outcome.issueError) {
        process.exit(1);
      }
      process.exit(0);
    })
    .catch((err) => {
      console.error(`[smoke-alert] 致命错误：${err?.message || err}`);
      process.exit(1);
    });
}

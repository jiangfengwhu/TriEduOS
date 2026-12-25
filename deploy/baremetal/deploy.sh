#!/usr/bin/env bash
# TriEduOS 无 Docker 物理机平滑部署脚本（eduos.297782.xyz，支持免编译预构建产物发布 & 可选本地构建）
#
# 推荐用法（物理机无需安装 Node.js / Go，由 GitHub Actions 同步产物后调用）：
#   ./deploy/baremetal/deploy.sh --artifact /opt/trieduos/staging/trieduos-server
#
# 可选本地构建模式（物理机已安装 Node.js 22 与 Go 时）：
#   ./deploy/baremetal/deploy.sh --build
#
# 可选环境变量覆盖：
#   APP_DIR=/opt/trieduos
#   APP_DOMAIN=eduos.297782.xyz
#   BIN_PATH=/opt/trieduos/trieduos-server
#   ARTIFACT_BIN=/opt/trieduos/staging/trieduos-server
#   BUILD_LOCAL=0
#   SERVICE_NAME=trieduos
#   HEALTH_URL=http://127.0.0.1:8787/api/health
#   HEALTH_RETRIES=20
#   HEALTH_INTERVAL=1
#   SKIP_NPM_CI=0
#   SKIP_RESTART=0

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_APP_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

APP_DIR="${APP_DIR:-${DEFAULT_APP_DIR}}"
APP_DOMAIN="${APP_DOMAIN:-eduos.297782.xyz}"
BIN_PATH="${BIN_PATH:-${APP_DIR}/trieduos-server}"
ARTIFACT_BIN="${ARTIFACT_BIN:-}"
BUILD_LOCAL="${BUILD_LOCAL:-0}"
SERVICE_NAME="${SERVICE_NAME:-trieduos}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8787/api/health}"
HEALTH_RETRIES="${HEALTH_RETRIES:-20}"
HEALTH_INTERVAL="${HEALTH_INTERVAL:-1}"
SKIP_NPM_CI="${SKIP_NPM_CI:-0}"
SKIP_RESTART="${SKIP_RESTART:-0}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --artifact)
      if [[ $# -lt 2 ]]; then
        echo "错误：--artifact 需要指定二进制文件路径" >&2
        exit 1
      fi
      ARTIFACT_BIN="$2"
      shift 2
      ;;
    --build)
      BUILD_LOCAL=1
      shift
      ;;
    --skip-restart)
      SKIP_RESTART=1
      shift
      ;;
    -h|--help)
      sed -n '2,20p' "$0"
      exit 0
      ;;
    *)
      echo "错误：未知参数 '$1'" >&2
      exit 1
      ;;
  esac
done

log() {
  printf '[%s] [deploy] %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    log "错误：未找到必需命令 '$1'"
    exit 1
  fi
}

log "开始部署 TriEduOS（工作目录：${APP_DIR}）"
mkdir -p "${APP_DIR}"
cd "${APP_DIR}"

if [[ "${BUILD_LOCAL}" == "1" ]]; then
  # 本地构建模式（可选）
  require_cmd node
  require_cmd npm
  require_cmd go

  if [[ "${SKIP_NPM_CI}" != "1" ]]; then
    log "安装前端依赖 (npm ci)..."
    npm ci
  fi

  log "构建前端静态资源 (npm run build:client)..."
  npm run build:client

  log "编译纯 Go 后端二进制 (CGO_ENABLED=0)..."
  TMP_BIN="${BIN_PATH}.new.$$"
  (
    cd "${APP_DIR}/server"
    GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "${TMP_BIN}" ./cmd/server
  )
  chmod 0755 "${TMP_BIN}"
  mv -f "${TMP_BIN}" "${BIN_PATH}"
  log "Go 二进制已本地构建并更新：${BIN_PATH}"
else
  # 默认免编译发布模式：原子切换由 CI 同步到物理机的预编译产物
  if [[ -z "${ARTIFACT_BIN}" && -f "${APP_DIR}/staging/trieduos-server" ]]; then
    ARTIFACT_BIN="${APP_DIR}/staging/trieduos-server"
  fi

  if [[ -n "${ARTIFACT_BIN}" ]]; then
    if [[ ! -f "${ARTIFACT_BIN}" ]]; then
      log "错误：预编译二进制不存在：${ARTIFACT_BIN}"
      exit 1
    fi
    TMP_BIN="${BIN_PATH}.new.$$"
    cp -f "${ARTIFACT_BIN}" "${TMP_BIN}"
    chmod 0755 "${TMP_BIN}"
    mv -f "${TMP_BIN}" "${BIN_PATH}"
    log "已原子切换预编译二进制：${ARTIFACT_BIN} -> ${BIN_PATH}"
  elif [[ ! -x "${BIN_PATH}" ]]; then
    log "错误：未找到可执行文件 ${BIN_PATH}，且未通过 --artifact 指定预编译产物（或使用 --build 本地构建）"
    exit 1
  else
    log "使用现有可执行文件：${BIN_PATH}"
  fi
fi

if [[ "${SKIP_RESTART}" == "1" ]]; then
  log "SKIP_RESTART=1，跳过 systemd 重启与健康检查"
  exit 0
fi

# 平滑重启 systemd 服务
require_cmd systemctl
require_cmd curl

if [[ "${EUID}" -eq 0 ]]; then
  SYSTEMCTL=(systemctl)
else
  SYSTEMCTL=(sudo systemctl)
fi

log "重新加载 systemd 并重启服务 ${SERVICE_NAME}..."
"${SYSTEMCTL[@]}" daemon-reload
"${SYSTEMCTL[@]}" restart "${SERVICE_NAME}"

# 轮询健康检查接口，验证 PostgreSQL (db:true) 与本地存储 (storage:true) 均就绪
log "等待健康检查就绪：${HEALTH_URL}"
for attempt in $(seq 1 "${HEALTH_RETRIES}"); do
  if response="$(curl -fsS --max-time 3 "${HEALTH_URL}" 2>/dev/null)"; then
    if [[ "${response}" == *'"db":true'* && "${response}" == *'"storage":true'* ]]; then
      log "健康检查通过（第 ${attempt} 次）：${response}"
      log "部署完成！（站点域名：https://${APP_DOMAIN}）"
      exit 0
    fi
    log "第 ${attempt} 次检查返回非就绪状态：${response}"
  else
    log "第 ${attempt}/${HEALTH_RETRIES} 次健康检查暂未就绪，${HEALTH_INTERVAL}s 后重试..."
  fi
  sleep "${HEALTH_INTERVAL}"
done

log "错误：服务在 ${HEALTH_RETRIES} 次重试后仍未通过健康检查，请查看日志：journalctl -u ${SERVICE_NAME} -n 50 --no-pager"
exit 1

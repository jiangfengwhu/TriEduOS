#!/usr/bin/env bash
# TriEduOS 无 Docker 物理机一键构建与平滑部署脚本
# 用法：
#   ./deploy/baremetal/deploy.sh
# 可选环境变量覆盖：
#   APP_DIR=/opt/trieduos
#   BIN_PATH=/opt/trieduos/bin/trieduos-server
#   SERVICE_NAME=trieduos
#   HEALTH_URL=http://127.0.0.1:8787/api/health
#   HEALTH_RETRIES=20
#   SKIP_NPM_CI=0
#   SKIP_RESTART=0

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_APP_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

APP_DIR="${APP_DIR:-${DEFAULT_APP_DIR}}"
BIN_DIR="${BIN_DIR:-${APP_DIR}/bin}"
BIN_PATH="${BIN_PATH:-${BIN_DIR}/trieduos-server}"
SERVICE_NAME="${SERVICE_NAME:-trieduos}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8787/api/health}"
HEALTH_RETRIES="${HEALTH_RETRIES:-20}"
HEALTH_INTERVAL="${HEALTH_INTERVAL:-1}"
SKIP_NPM_CI="${SKIP_NPM_CI:-0}"
SKIP_RESTART="${SKIP_RESTART:-0}"

log() {
  printf '[%s] [deploy] %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    log "错误：未找到必需命令 '$1'"
    exit 1
  fi
}

require_cmd node
require_cmd npm
require_cmd go

log "开始部署 TriEduOS（工作目录：${APP_DIR}）"
cd "${APP_DIR}"

# 1. 构建前端静态产物 (dist/client)
if [[ "${SKIP_NPM_CI}" != "1" ]]; then
  log "安装前端依赖 (npm ci)..."
  npm ci
fi

log "构建前端静态资源 (npm run build:client)..."
npm run build:client

# 2. 编译纯 Go 后端二进制（禁用 CGO，避免物理机 libc 依赖问题）
log "编译 Go + Gin 服务端二进制..."
mkdir -p "${BIN_DIR}"
TMP_BIN="${BIN_PATH}.new.$$"
(
  cd "${APP_DIR}/server"
  CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "${TMP_BIN}" ./cmd/server
)
chmod 0755 "${TMP_BIN}"

# 原子替换可执行文件
mv -f "${TMP_BIN}" "${BIN_PATH}"
log "Go 二进制已更新：${BIN_PATH}"

if [[ "${SKIP_RESTART}" == "1" ]]; then
  log "SKIP_RESTART=1，跳过 systemd 重启与健康检查"
  exit 0
fi

# 3. 平滑重启 systemd 服务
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

# 4. 轮询健康检查接口，验证 db 与 storage 均就绪
log "等待健康检查就绪：${HEALTH_URL}"
for attempt in $(seq 1 "${HEALTH_RETRIES}"); do
  if response="$(curl -fsS --max-time 3 "${HEALTH_URL}" 2>/dev/null)"; then
    if [[ "${response}" == *'"db":true'* && "${response}" == *'"storage":true'* ]]; then
      log "健康检查通过（第 ${attempt} 次）：${response}"
      log "部署完成！"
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

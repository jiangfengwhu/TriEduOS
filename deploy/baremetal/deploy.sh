#!/usr/bin/env bash
# TriEduOS 无 Docker 物理机平滑切换与健康检查脚本（物理机免装 Node.js / Go）
#
# 由 GitHub Actions (.github/workflows/deploy-baremetal.yml) 上传预编译产物后在物理机执行，
# 也可在物理机手动执行以完成平滑切换与服务重启。
#
# 可选环境变量覆盖：
#   APP_DIR=/opt/trieduos
#   BIN_PATH=/opt/trieduos/bin/trieduos-server
#   STAGED_BIN=/opt/trieduos/bin/trieduos-server.new
#   STAGED_CLIENT_DIR=/opt/trieduos/dist/client.staging
#   SERVICE_NAME=trieduos
#   HEALTH_URL=http://127.0.0.1:8787/api/health
#   HEALTH_RETRIES=20
#   HEALTH_INTERVAL=1
#   SKIP_RESTART=0

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_APP_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

APP_DIR="${APP_DIR:-${DEFAULT_APP_DIR}}"
BIN_DIR="${BIN_DIR:-${APP_DIR}/bin}"
BIN_PATH="${BIN_PATH:-${BIN_DIR}/trieduos-server}"
STAGED_BIN="${STAGED_BIN:-${BIN_PATH}.new}"
CLIENT_DIR="${CLIENT_DIR:-${APP_DIR}/dist/client}"
STAGED_CLIENT_DIR="${STAGED_CLIENT_DIR:-${APP_DIR}/dist/client.staging}"
SERVICE_NAME="${SERVICE_NAME:-trieduos}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8787/api/health}"
HEALTH_RETRIES="${HEALTH_RETRIES:-20}"
HEALTH_INTERVAL="${HEALTH_INTERVAL:-1}"
SKIP_RESTART="${SKIP_RESTART:-0}"

BACKUP_BIN="${BIN_PATH}.prev"
ROLLED_BACK=0

log() {
  printf '[%s] [deploy] %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    log "错误：未找到必需命令 '$1'"
    exit 1
  fi
}

log "开始执行物理机平滑部署（工作目录：${APP_DIR}）"
mkdir -p "${BIN_DIR}" "${APP_DIR}/dist"

# 1. 原子切换预编译 Go 二进制（保留上一版本用于失败自动回滚）
if [[ -f "${STAGED_BIN}" ]]; then
  chmod 0755 "${STAGED_BIN}"
  if [[ -f "${BIN_PATH}" ]]; then
    cp -f "${BIN_PATH}" "${BACKUP_BIN}"
  fi
  mv -f "${STAGED_BIN}" "${BIN_PATH}"
  log "已原子切换服务端二进制：${BIN_PATH}"
elif [[ ! -x "${BIN_PATH}" ]]; then
  log "错误：未找到可执行二进制 ${BIN_PATH} 或暂存二进制 ${STAGED_BIN}"
  exit 1
else
  log "未检测到暂存二进制 ${STAGED_BIN}，保留现有可执行文件：${BIN_PATH}"
fi

# 2. 平滑切换前端静态资源目录（dist/client）
if [[ -d "${STAGED_CLIENT_DIR}" ]]; then
  OLD_CLIENT_DIR="${CLIENT_DIR}.prev"
  rm -rf "${OLD_CLIENT_DIR}"
  if [[ -d "${CLIENT_DIR}" ]]; then
    mv "${CLIENT_DIR}" "${OLD_CLIENT_DIR}"
  fi
  mv "${STAGED_CLIENT_DIR}" "${CLIENT_DIR}"
  rm -rf "${OLD_CLIENT_DIR}"
  log "已切换前端静态资源目录：${CLIENT_DIR}"
fi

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

# 4. 轮询健康检查接口，验证 PostgreSQL (db) 与本地存储 (storage) 均就绪
log "等待健康检查就绪：${HEALTH_URL}"
for attempt in $(seq 1 "${HEALTH_RETRIES}"); do
  if response="$(curl -fsS --max-time 3 "${HEALTH_URL}" 2>/dev/null)"; then
    if [[ "${response}" == *'"db":true'* && "${response}" == *'"storage":true'* ]]; then
      log "健康检查通过（第 ${attempt} 次）：${response}"
      log "物理机部署完成！"
      exit 0
    fi
    log "第 ${attempt} 次检查返回非就绪状态：${response}"
  else
    log "第 ${attempt}/${HEALTH_RETRIES} 次健康检查暂未就绪，${HEALTH_INTERVAL}s 后重试..."
  fi
  sleep "${HEALTH_INTERVAL}"
done

# 若健康检查失败且存在上一版本二进制，自动回滚
if [[ -f "${BACKUP_BIN}" && "${ROLLED_BACK}" -eq 0 ]]; then
  ROLLED_BACK=1
  log "警告：新版本健康检查超时，正在自动回滚至上一版本二进制..."
  mv -f "${BACKUP_BIN}" "${BIN_PATH}"
  "${SYSTEMCTL[@]}" restart "${SERVICE_NAME}" || true
fi

log "错误：服务在 ${HEALTH_RETRIES} 次重试后仍未通过健康检查，请查看日志：journalctl -u ${SERVICE_NAME} -n 50 --no-pager"
exit 1

#!/usr/bin/env bash
# TriEduOS 无 Docker 物理机平滑部署与回滚脚本（eduos.297782.xyz，支持免编译预构建产物发布、发布前自动快照备份与 --rollback 一键回滚）
#
# 推荐用法（物理机无需安装 Node.js / Go，由 GitHub Actions 同步产物后调用）：
#   ./deploy/baremetal/deploy.sh --artifact /opt/trieduos/staging/trieduos-server --client-dir /opt/trieduos/staging/dist/client --migrations-dir /opt/trieduos/staging/migrations
#
# 一键回滚至上一可用版本（恢复 /opt/trieduos/backups/prev/ 中的二进制、dist/client 与 migrations 并复验 /api/health）：
#   ./deploy/baremetal/deploy.sh --rollback
#
# 可选本地构建模式（物理机已安装 Node.js 22 与 Go 时）：
#   ./deploy/baremetal/deploy.sh --build
#
# 可选环境变量覆盖：
#   APP_DIR=/opt/trieduos
#   APP_DOMAIN=eduos.297782.xyz
#   BIN_PATH=/opt/trieduos/trieduos-server
#   CLIENT_DIR=/opt/trieduos/dist/client
#   MIGRATIONS_DIR=/opt/trieduos/migrations
#   BACKUP_DIR=/opt/trieduos/backups/prev
#   ARTIFACT_BIN=/opt/trieduos/staging/trieduos-server
#   CLIENT_ARTIFACT_DIR=/opt/trieduos/staging/dist/client
#   MIGRATIONS_ARTIFACT_DIR=/opt/trieduos/staging/migrations
#   BUILD_LOCAL=0
#   ROLLBACK=0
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
CLIENT_DIR="${CLIENT_DIR:-${APP_DIR}/dist/client}"
MIGRATIONS_DIR="${MIGRATIONS_DIR:-${APP_DIR}/migrations}"
BACKUP_DIR="${BACKUP_DIR:-${APP_DIR}/backups/prev}"
ARTIFACT_BIN="${ARTIFACT_BIN:-}"
CLIENT_ARTIFACT_DIR="${CLIENT_ARTIFACT_DIR:-}"
MIGRATIONS_ARTIFACT_DIR="${MIGRATIONS_ARTIFACT_DIR:-}"
BUILD_LOCAL="${BUILD_LOCAL:-0}"
ROLLBACK="${ROLLBACK:-0}"
SERVICE_NAME="${SERVICE_NAME:-trieduos}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8787/api/health}"
HEALTH_RETRIES="${HEALTH_RETRIES:-20}"
HEALTH_INTERVAL="${HEALTH_INTERVAL:-1}"
SKIP_NPM_CI="${SKIP_NPM_CI:-0}"
SKIP_RESTART="${SKIP_RESTART:-0}"
BACKUP_CREATED=0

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
    --client-dir)
      if [[ $# -lt 2 ]]; then
        echo "错误：--client-dir 需要指定前端静态产物目录路径" >&2
        exit 1
      fi
      CLIENT_ARTIFACT_DIR="$2"
      shift 2
      ;;
    --migrations-dir)
      if [[ $# -lt 2 ]]; then
        echo "错误：--migrations-dir 需要指定数据库迁移脚本目录路径" >&2
        exit 1
      fi
      MIGRATIONS_ARTIFACT_DIR="$2"
      shift 2
      ;;
    --build)
      BUILD_LOCAL=1
      shift
      ;;
    --rollback)
      ROLLBACK=1
      shift
      ;;
    --skip-restart)
      SKIP_RESTART=1
      shift
      ;;
    -h|--help)
      sed -n '2,30p' "$0"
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

atomic_replace_dir() {
  local src_dir="$1"
  local dst_dir="$2"
  local parent_dir
  parent_dir="$(dirname "${dst_dir}")"
  mkdir -p "${parent_dir}"

  local tmp_new="${dst_dir}.new.$$"
  local tmp_old="${dst_dir}.old.$$"
  rm -rf "${tmp_new}" "${tmp_old}"
  cp -a "${src_dir}" "${tmp_new}"

  if [[ -d "${dst_dir}" ]]; then
    mv "${dst_dir}" "${tmp_old}"
  fi
  mv "${tmp_new}" "${dst_dir}"
  rm -rf "${tmp_old}"
}

backup_current_release() {
  if [[ ! -f "${BIN_PATH}" && ! -d "${CLIENT_DIR}" && ! -d "${MIGRATIONS_DIR}" ]]; then
    log "未检测到现有已部署版本（首次部署），跳过备份到 ${BACKUP_DIR}"
    BACKUP_CREATED=0
    return 0
  fi

  local backup_parent
  backup_parent="$(dirname "${BACKUP_DIR}")"
  mkdir -p "${backup_parent}"

  local tmp_backup="${BACKUP_DIR}.tmp.$$"
  local old_backup="${BACKUP_DIR}.old.$$"
  rm -rf "${tmp_backup}" "${old_backup}"
  mkdir -p "${tmp_backup}"

  if [[ -f "${BIN_PATH}" ]]; then
    cp -a "${BIN_PATH}" "${tmp_backup}/trieduos-server"
  fi
  if [[ -d "${CLIENT_DIR}" ]]; then
    mkdir -p "${tmp_backup}/dist"
    cp -a "${CLIENT_DIR}" "${tmp_backup}/dist/client"
  fi
  if [[ -d "${MIGRATIONS_DIR}" ]]; then
    cp -a "${MIGRATIONS_DIR}" "${tmp_backup}/migrations"
  fi
  printf 'backed_up_at=%s\nbin_path=%s\nclient_dir=%s\nmigrations_dir=%s\n' \
    "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "${BIN_PATH}" "${CLIENT_DIR}" "${MIGRATIONS_DIR}" \
    > "${tmp_backup}/backup-meta.txt"

  if [[ -d "${BACKUP_DIR}" ]]; then
    mv "${BACKUP_DIR}" "${old_backup}"
  fi
  mv "${tmp_backup}" "${BACKUP_DIR}"
  rm -rf "${old_backup}"
  BACKUP_CREATED=1
  log "已完成发布前快照备份：${BACKUP_DIR}"
}

restore_from_backup() {
  if [[ ! -d "${BACKUP_DIR}" ]]; then
    log "错误：未找到回滚备份目录：${BACKUP_DIR}"
    return 1
  fi
  if [[ ! -f "${BACKUP_DIR}/trieduos-server" ]]; then
    log "错误：回滚备份中缺少二进制文件：${BACKUP_DIR}/trieduos-server"
    return 1
  fi

  local tmp_bin="${BIN_PATH}.rollback.$$"
  cp -f "${BACKUP_DIR}/trieduos-server" "${tmp_bin}"
  chmod 0755 "${tmp_bin}"
  mv -f "${tmp_bin}" "${BIN_PATH}"
  log "已原子恢复上一版本二进制：${BACKUP_DIR}/trieduos-server -> ${BIN_PATH}"

  if [[ -d "${BACKUP_DIR}/dist/client" ]]; then
    atomic_replace_dir "${BACKUP_DIR}/dist/client" "${CLIENT_DIR}"
    log "已原子恢复上一版本前端静态资源：${BACKUP_DIR}/dist/client -> ${CLIENT_DIR}"
  else
    log "警告：备份目录中未包含 dist/client，跳过前端静态资源恢复"
  fi

  if [[ -d "${BACKUP_DIR}/migrations" ]]; then
    atomic_replace_dir "${BACKUP_DIR}/migrations" "${MIGRATIONS_DIR}"
    log "已原子恢复上一版本迁移目录：${BACKUP_DIR}/migrations -> ${MIGRATIONS_DIR}"
  else
    log "警告：备份目录中未包含 migrations，跳过迁移目录恢复"
  fi
  return 0
}

dump_service_logs() {
  if ! command -v journalctl >/dev/null 2>&1; then
    log "未找到 journalctl 命令，跳过服务日志输出"
    return 0
  fi
  log "输出最近 50 行服务诊断日志（journalctl -u ${SERVICE_NAME} -n 50 --no-pager）："
  if [[ "${EUID}" -eq 0 ]]; then
    journalctl -u "${SERVICE_NAME}" -n 50 --no-pager || true
  else
    sudo journalctl -u "${SERVICE_NAME}" -n 50 --no-pager || true
  fi
}

restart_and_verify_health() {
  local mode_label="$1"
  if [[ "${SKIP_RESTART}" == "1" ]]; then
    log "SKIP_RESTART=1，跳过 systemd 重启与健康检查"
    return 0
  fi

  require_cmd systemctl
  require_cmd curl

  if [[ "${EUID}" -eq 0 ]]; then
    SYSTEMCTL=(systemctl)
  else
    SYSTEMCTL=(sudo systemctl)
  fi

  log "重新加载 systemd 并重启服务 ${SERVICE_NAME}..."
  if ! "${SYSTEMCTL[@]}" daemon-reload; then
    log "错误：systemctl daemon-reload 失败"
    return 1
  fi
  if ! "${SYSTEMCTL[@]}" restart "${SERVICE_NAME}"; then
    log "错误：systemctl restart ${SERVICE_NAME} 失败"
    return 1
  fi

  log "等待健康检查就绪：${HEALTH_URL}"
  for attempt in $(seq 1 "${HEALTH_RETRIES}"); do
    if response="$(curl -fsS --max-time 3 "${HEALTH_URL}" 2>/dev/null)"; then
      if [[ "${response}" == *'"db":true'* && "${response}" == *'"storage":true'* ]]; then
        log "健康检查通过（第 ${attempt} 次）：${response}"
        log "${mode_label}完成！（站点域名：https://${APP_DOMAIN}）"
        return 0
      fi
      log "第 ${attempt} 次检查返回非就绪状态：${response}"
    else
      log "第 ${attempt}/${HEALTH_RETRIES} 次健康检查暂未就绪，${HEALTH_INTERVAL}s 后重试..."
    fi
    sleep "${HEALTH_INTERVAL}"
  done

  log "错误：服务在 ${HEALTH_RETRIES} 次重试后仍未通过健康检查，请查看日志：journalctl -u ${SERVICE_NAME} -n 50 --no-pager"
  return 1
}

mkdir -p "${APP_DIR}"
cd "${APP_DIR}"

if [[ "${ROLLBACK}" == "1" ]]; then
  log "开始回滚 TriEduOS（备份目录：${BACKUP_DIR}）"
  restore_from_backup || exit 1
  restart_and_verify_health "回滚"
  exit $?
fi

log "开始部署 TriEduOS（工作目录：${APP_DIR}）"

# 发布前自动快照备份当前运行版本（二进制、dist/client 与 migrations）
backup_current_release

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
  # 默认免编译发布模式：原子切换由 CI 同步到物理机的预构建产物
  if [[ -z "${CLIENT_ARTIFACT_DIR}" && -d "${APP_DIR}/staging/dist/client" ]]; then
    CLIENT_ARTIFACT_DIR="${APP_DIR}/staging/dist/client"
  fi

  if [[ -n "${CLIENT_ARTIFACT_DIR}" ]]; then
    if [[ ! -d "${CLIENT_ARTIFACT_DIR}" ]]; then
      log "错误：预构建前端产物目录不存在：${CLIENT_ARTIFACT_DIR}"
      exit 1
    fi
    atomic_replace_dir "${CLIENT_ARTIFACT_DIR}" "${CLIENT_DIR}"
    log "已原子切换前端静态资源：${CLIENT_ARTIFACT_DIR} -> ${CLIENT_DIR}"
  fi

  if [[ -z "${MIGRATIONS_ARTIFACT_DIR}" && -d "${APP_DIR}/staging/migrations" ]]; then
    MIGRATIONS_ARTIFACT_DIR="${APP_DIR}/staging/migrations"
  fi

  if [[ -n "${MIGRATIONS_ARTIFACT_DIR}" ]]; then
    if [[ ! -d "${MIGRATIONS_ARTIFACT_DIR}" ]]; then
      log "错误：数据库迁移产物目录不存在：${MIGRATIONS_ARTIFACT_DIR}"
      exit 1
    fi
    atomic_replace_dir "${MIGRATIONS_ARTIFACT_DIR}" "${MIGRATIONS_DIR}"
    log "已原子切换迁移目录：${MIGRATIONS_ARTIFACT_DIR} -> ${MIGRATIONS_DIR}"
  fi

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

if ! restart_and_verify_health "部署"; then
  dump_service_logs
  if [[ "${BACKUP_CREATED}" == "1" && -f "${BACKUP_DIR}/trieduos-server" ]]; then
    log "检测到可用历史快照，开始自动回滚至上一版本..."
    if restore_from_backup && restart_and_verify_health "自动回滚"; then
      log "自动回滚成功且 /api/health 恢复健康；本次部署仍以非零状态码退出以阻断异常发布。"
    else
      log "错误：自动回滚或回滚后 /api/health 复验失败，请立即人工介入排查！"
    fi
  else
    log "警告：未检测到可用历史快照（首次部署或备份缺失），无法执行自动回滚。"
  fi
  exit 1
fi

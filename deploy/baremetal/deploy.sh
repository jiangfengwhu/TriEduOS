#!/usr/bin/env bash
# TriEduOS 无 Docker 物理机平滑部署、多版本快照回滚与宿主机配置同步脚本（eduos.297782.xyz）
#
# 推荐用法（物理机无需安装 Node.js / Go，由 GitHub Actions 同步产物后调用）：
#   ./deploy/baremetal/deploy.sh --artifact /opt/trieduos/staging/trieduos-server --client-dir /opt/trieduos/staging/dist/client --migrations-dir /opt/trieduos/staging/migrations
#
# 一键回滚至上一可用版本（默认恢复 /opt/trieduos/backups/latest，兼容 prev）：
#   ./deploy/baremetal/deploy.sh --rollback
#
# 按快照标识指定回滚版本：
#   ./deploy/baremetal/deploy.sh --rollback release-20261226T034500Z
#   ./deploy/baremetal/deploy.sh --list-backups
#
# 仅执行宿主机配置幂等同步（Nginx / journald / logrotate）：
#   ./deploy/baremetal/deploy.sh --sync-host-configs-only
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
#   BACKUP_ROOT=/opt/trieduos/backups
#   BACKUP_KEEP=5
#   BACKUP_DIR=（兼容旧变量；显式指定且 ROLLBACK_TARGET 为空时可用于回滚）
#   ROLLBACK_TARGET=（指定回滚快照名称或目录路径）
#   ARTIFACT_BIN=/opt/trieduos/staging/trieduos-server
#   CLIENT_ARTIFACT_DIR=/opt/trieduos/staging/dist/client
#   MIGRATIONS_ARTIFACT_DIR=/opt/trieduos/staging/migrations
#   DEPLOY_TEMPLATE_DIR=/opt/trieduos/deploy/baremetal
#   SYNC_HOST_CONFIGS=1
#   NGINX_SITE_AVAILABLE=/etc/nginx/sites-available/trieduos.conf
#   NGINX_SITE_ENABLED=/etc/nginx/sites-enabled/trieduos.conf
#   NGINX_MAIN_CONF=/etc/nginx/nginx.conf
#   NGINX_CONF_D_DIR=/etc/nginx/conf.d
#   NGINX_LOG_DIR=/var/log/nginx
#   JOURNALD_CONF_TARGET=/etc/systemd/journald.conf.d/trieduos.conf
#   LOGROTATE_CONF_TARGET=/etc/logrotate.d/trieduos-nginx
#   LOGROTATE_USER=（可选，留空自动探测：www-data -> nginx -> root）
#   LOGROTATE_GROUP=（可选，留空自动探测：/var/log/nginx 属组 -> adm -> 用户同名组 -> root）
#   BUILD_LOCAL=0
#   ROLLBACK=0
#   SERVICE_NAME=trieduos
#   HEALTH_URL=http://127.0.0.1:8787/api/health
#   ONBOARDING_STATUS_URL=（可选，留空自动由 HEALTH_URL 推导 /api/schools/onboarding-status）
#   RECOVERY_STATUS_URL=（可选，留空自动由 HEALTH_URL 推导 /api/auth/recovery-status）
#   STRICT_ONBOARDING_GATE=0（设为 1 时，若 initialized=false 且 bootstrapEnabled=false 或状态不可达则阻断发布）
#   STRICT_MAIL_GATE=0（设为 1 时，若 mailConfigured=false 或 emailResetEnabled=false 或状态不可达则阻断发布）
#   EXPECTED_RELEASE_VERSION=（可选，设置后核验 /api/health 返回的 releaseVersion 一致性）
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
BACKUP_ROOT="${BACKUP_ROOT:-${APP_DIR}/backups}"
BACKUP_KEEP="${BACKUP_KEEP:-5}"
BACKUP_DIR_LEGACY="${BACKUP_DIR:-}"
ROLLBACK_TARGET="${ROLLBACK_TARGET:-}"
ARTIFACT_BIN="${ARTIFACT_BIN:-}"
CLIENT_ARTIFACT_DIR="${CLIENT_ARTIFACT_DIR:-}"
MIGRATIONS_ARTIFACT_DIR="${MIGRATIONS_ARTIFACT_DIR:-}"
DEPLOY_TEMPLATE_DIR="${DEPLOY_TEMPLATE_DIR:-${SCRIPT_DIR}}"
SYNC_HOST_CONFIGS="${SYNC_HOST_CONFIGS:-1}"
SYNC_HOST_CONFIGS_ONLY=0
LIST_BACKUPS=0

NGINX_SITE_EXPLICIT=0
if [[ -n "${NGINX_SITE_AVAILABLE:-}" || -n "${NGINX_SITE_ENABLED:-}" ]]; then
  NGINX_SITE_EXPLICIT=1
fi
NGINX_SITE_AVAILABLE="${NGINX_SITE_AVAILABLE:-/etc/nginx/sites-available/trieduos.conf}"
NGINX_SITE_ENABLED="${NGINX_SITE_ENABLED:-/etc/nginx/sites-enabled/trieduos.conf}"
NGINX_MAIN_CONF="${NGINX_MAIN_CONF:-/etc/nginx/nginx.conf}"
NGINX_CONF_D_DIR="${NGINX_CONF_D_DIR:-/etc/nginx/conf.d}"
NGINX_LOG_DIR="${NGINX_LOG_DIR:-/var/log/nginx}"
JOURNALD_CONF_TARGET="${JOURNALD_CONF_TARGET:-/etc/systemd/journald.conf.d/trieduos.conf}"
LOGROTATE_CONF_TARGET="${LOGROTATE_CONF_TARGET:-/etc/logrotate.d/trieduos-nginx}"
LOGROTATE_USER="${LOGROTATE_USER:-}"
LOGROTATE_GROUP="${LOGROTATE_GROUP:-}"

NGINX_BIN="${NGINX_BIN:-nginx}"
LOGROTATE_BIN="${LOGROTATE_BIN:-logrotate}"
SYSTEMCTL_BIN="${SYSTEMCTL_BIN:-systemctl}"
SUDO_BIN="${SUDO_BIN:-sudo}"
ID_BIN="${ID_BIN:-id}"
GETENT_BIN="${GETENT_BIN:-getent}"

BUILD_LOCAL="${BUILD_LOCAL:-0}"
ROLLBACK="${ROLLBACK:-0}"
SERVICE_NAME="${SERVICE_NAME:-trieduos}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8787/api/health}"
ONBOARDING_STATUS_URL="${ONBOARDING_STATUS_URL:-}"
RECOVERY_STATUS_URL="${RECOVERY_STATUS_URL:-}"
STRICT_ONBOARDING_GATE="${STRICT_ONBOARDING_GATE:-0}"
STRICT_MAIL_GATE="${STRICT_MAIL_GATE:-0}"
EXPECTED_RELEASE_VERSION="${EXPECTED_RELEASE_VERSION:-}"
HEALTH_RETRIES="${HEALTH_RETRIES:-20}"
HEALTH_INTERVAL="${HEALTH_INTERVAL:-1}"
SKIP_NPM_CI="${SKIP_NPM_CI:-0}"
SKIP_RESTART="${SKIP_RESTART:-0}"
BACKUP_CREATED=0
CREATED_SNAPSHOT_DIR=""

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
      if [[ $# -ge 2 && "$2" != --* ]]; then
        ROLLBACK_TARGET="$2"
        shift 2
      else
        shift
      fi
      ;;
    --rollback-version)
      if [[ $# -lt 2 ]]; then
        echo "错误：--rollback-version 需要指定快照标识" >&2
        exit 1
      fi
      ROLLBACK=1
      ROLLBACK_TARGET="$2"
      shift 2
      ;;
    --list-backups)
      LIST_BACKUPS=1
      shift
      ;;
    --sync-host-configs)
      SYNC_HOST_CONFIGS=1
      shift
      ;;
    --skip-host-config-sync)
      SYNC_HOST_CONFIGS=0
      shift
      ;;
    --sync-host-configs-only)
      SYNC_HOST_CONFIGS=1
      SYNC_HOST_CONFIGS_ONLY=1
      shift
      ;;
    --skip-restart)
      SKIP_RESTART=1
      shift
      ;;
    -h|--help)
      sed -n '2,46p' "$0"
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

migrate_legacy_prev_if_needed() {
  local legacy_prev="${BACKUP_ROOT}/prev"
  if [[ -d "${legacy_prev}" && ! -L "${legacy_prev}" ]]; then
    local migrated_name="release-00000000T000000Z-legacy-prev"
    local migrated_path="${BACKUP_ROOT}/${migrated_name}"
    if [[ -e "${migrated_path}" ]]; then
      migrated_name="release-00000000T000000Z-legacy-prev-$$"
      migrated_path="${BACKUP_ROOT}/${migrated_name}"
    fi
    mv "${legacy_prev}" "${migrated_path}"
    ln -sfn "${migrated_name}" "${BACKUP_ROOT}/prev"
    if [[ ! -e "${BACKUP_ROOT}/latest" ]]; then
      ln -sfn "${migrated_name}" "${BACKUP_ROOT}/latest"
    fi
    log "已将旧版单槽位备份目录迁移为多版本快照：${migrated_path}"
  fi
}

list_snapshot_dirs() {
  if [[ ! -d "${BACKUP_ROOT}" ]]; then
    return 0
  fi
  local entries=()
  local item
  shopt -s nullglob
  for item in "${BACKUP_ROOT}"/release-*; do
    if [[ -d "${item}" && ! -L "${item}" ]]; then
      entries+=("$(basename "${item}")")
    fi
  done
  shopt -u nullglob
  if [[ "${#entries[@]}" -gt 0 ]]; then
    printf '%s\n' "${entries[@]}" | sort -r
  fi
}

prune_old_backups() {
  local keep="${BACKUP_KEEP}"
  if ! [[ "${keep}" =~ ^[0-9]+$ ]] || [[ "${keep}" -lt 1 ]]; then
    keep=5
  fi

  local idx=0
  local snap
  while IFS= read -r snap; do
    [[ -z "${snap}" ]] && continue
    idx=$((idx + 1))
    if [[ "${idx}" -gt "${keep}" ]]; then
      rm -rf "${BACKUP_ROOT}/${snap}"
      log "已清理超额历史快照（保留最近 ${keep} 个）：${BACKUP_ROOT}/${snap}"
    fi
  done < <(list_snapshot_dirs)
}

backup_current_release() {
  if [[ ! -f "${BIN_PATH}" && ! -d "${CLIENT_DIR}" && ! -d "${MIGRATIONS_DIR}" ]]; then
    log "未检测到现有已部署版本（首次部署），跳过备份到 ${BACKUP_ROOT}"
    BACKUP_CREATED=0
    CREATED_SNAPSHOT_DIR=""
    return 0
  fi

  mkdir -p "${BACKUP_ROOT}"
  migrate_legacy_prev_if_needed

  local ts
  ts="$(date -u +'%Y%m%dT%H%M%SZ')"
  local snapshot_name="release-${ts}"
  local seq=1
  while [[ -e "${BACKUP_ROOT}/${snapshot_name}" ]]; do
    snapshot_name="$(printf 'release-%s-%02d' "${ts}" "${seq}")"
    seq=$((seq + 1))
  done

  local snapshot_dir="${BACKUP_ROOT}/${snapshot_name}"
  local tmp_backup="${BACKUP_ROOT}/.${snapshot_name}.tmp.$$"
  rm -rf "${tmp_backup}"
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
  backup_nginx_config_to_dir "${tmp_backup}"
  printf 'snapshot_id=%s\nbacked_up_at=%s\nbin_path=%s\nclient_dir=%s\nmigrations_dir=%s\nnginx_available=%s\nnginx_enabled=%s\n' \
    "${snapshot_name}" "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "${BIN_PATH}" "${CLIENT_DIR}" "${MIGRATIONS_DIR}" \
    "${RESOLVED_NGINX_AVAILABLE:-}" "${RESOLVED_NGINX_ENABLED:-}" \
    > "${tmp_backup}/backup-meta.txt"

  mv "${tmp_backup}" "${snapshot_dir}"
  ln -sfn "${snapshot_name}" "${BACKUP_ROOT}/latest"
  ln -sfn "${snapshot_name}" "${BACKUP_ROOT}/prev"

  BACKUP_CREATED=1
  CREATED_SNAPSHOT_DIR="${snapshot_dir}"
  log "已完成发布前多版本快照备份：${snapshot_dir}（latest/prev -> ${snapshot_name}）"

  prune_old_backups
}

resolve_rollback_dir() {
  local explicit_target="${1:-}"
  if [[ -n "${explicit_target}" ]]; then
    if [[ -d "${explicit_target}" ]]; then
      printf '%s\n' "${explicit_target}"
      return 0
    fi
    if [[ -d "${BACKUP_ROOT}/${explicit_target}" ]]; then
      printf '%s\n' "${BACKUP_ROOT}/${explicit_target}"
      return 0
    fi
    log "错误：指定的回滚快照不存在：${explicit_target}（查找目录：${BACKUP_ROOT}）"
    return 1
  fi

  if [[ -n "${BACKUP_DIR_LEGACY}" && -d "${BACKUP_DIR_LEGACY}" ]]; then
    printf '%s\n' "${BACKUP_DIR_LEGACY}"
    return 0
  fi

  if [[ -d "${BACKUP_ROOT}/latest" ]]; then
    printf '%s\n' "${BACKUP_ROOT}/latest"
    return 0
  fi

  if [[ -d "${BACKUP_ROOT}/prev" ]]; then
    printf '%s\n' "${BACKUP_ROOT}/prev"
    return 0
  fi

  local newest
  newest="$(list_snapshot_dirs | head -n 1 || true)"
  if [[ -n "${newest}" && -d "${BACKUP_ROOT}/${newest}" ]]; then
    printf '%s\n' "${BACKUP_ROOT}/${newest}"
    return 0
  fi

  log "错误：未找到可用的回滚快照目录（BACKUP_ROOT=${BACKUP_ROOT}）"
  return 1
}

restore_from_backup() {
  local target_dir="${1:-}"
  if [[ -z "${target_dir}" ]]; then
    target_dir="$(resolve_rollback_dir "${ROLLBACK_TARGET}")" || return 1
  fi

  if [[ ! -d "${target_dir}" ]]; then
    log "错误：未找到回滚备份目录：${target_dir}"
    return 1
  fi
  if [[ ! -f "${target_dir}/trieduos-server" ]]; then
    log "错误：回滚备份中缺少二进制文件：${target_dir}/trieduos-server"
    return 1
  fi

  local resolved_dir
  resolved_dir="$(cd "${target_dir}" && pwd -P)"
  log "正在从快照恢复：${resolved_dir}"

  local tmp_bin="${BIN_PATH}.rollback.$$"
  cp -f "${resolved_dir}/trieduos-server" "${tmp_bin}"
  chmod 0755 "${tmp_bin}"
  mv -f "${tmp_bin}" "${BIN_PATH}"
  log "已原子恢复上一版本二进制：${resolved_dir}/trieduos-server -> ${BIN_PATH}"

  if [[ -d "${resolved_dir}/dist/client" ]]; then
    atomic_replace_dir "${resolved_dir}/dist/client" "${CLIENT_DIR}"
    log "已原子恢复上一版本前端静态资源：${resolved_dir}/dist/client -> ${CLIENT_DIR}"
  else
    log "警告：备份目录中未包含 dist/client，跳过前端静态资源恢复"
  fi

  if [[ -d "${resolved_dir}/migrations" ]]; then
    atomic_replace_dir "${resolved_dir}/migrations" "${MIGRATIONS_DIR}"
    log "已原子恢复上一版本迁移目录：${resolved_dir}/migrations -> ${MIGRATIONS_DIR}"
  else
    log "警告：备份目录中未包含 migrations，跳过迁移目录恢复"
  fi

  restore_nginx_from_backup "${resolved_dir}" || return 1
  return 0
}

# --- 宿主机配置受控幂等同步（Nginx / journald / logrotate） ---

RESOLVED_NGINX_AVAILABLE=""
RESOLVED_NGINX_ENABLED=""

resolve_nginx_target_paths() {
  local target_available="${NGINX_SITE_AVAILABLE}"
  local target_enabled="${NGINX_SITE_ENABLED}"

  # 未显式指定 NGINX_SITE_AVAILABLE / NGINX_SITE_ENABLED 时，自动探测 RHEL/CentOS conf.d 布局
  if [[ "${NGINX_SITE_EXPLICIT}" == "0" && -f "${NGINX_MAIN_CONF}" && -d "${NGINX_CONF_D_DIR}" ]]; then
    local main_conf_content=""
    if [[ -r "${NGINX_MAIN_CONF}" ]]; then
      main_conf_content="$(cat "${NGINX_MAIN_CONF}" 2>/dev/null || true)"
    elif can_use_passwordless_sudo; then
      main_conf_content="$("${SUDO_BIN}" -n cat "${NGINX_MAIN_CONF}" 2>/dev/null || true)"
    fi

    if ! printf '%s\n' "${main_conf_content}" | grep -Eq '^[[:space:]]*[^#]*sites-enabled'; then
      local matched_files=()
      local preferred_target="${NGINX_CONF_D_DIR}/trieduos.conf"
      local preferred_matched=0
      local escaped_domain
      escaped_domain="$(printf '%s' "${APP_DOMAIN}" | sed 's/[.[*^$()+?{}|\\]/\\&/g')"

      shopt -s nullglob
      local conf_file
      for conf_file in "${NGINX_CONF_D_DIR}"/*.conf; do
        [[ -f "${conf_file}" ]] || continue
        local conf_content=""
        if [[ -r "${conf_file}" ]]; then
          conf_content="$(cat "${conf_file}" 2>/dev/null || true)"
        elif can_use_passwordless_sudo; then
          conf_content="$("${SUDO_BIN}" -n cat "${conf_file}" 2>/dev/null || true)"
        fi
        if printf '%s\n' "${conf_content}" | grep -Eq "^[[:space:]]*server_name[[:space:]]+([^;#]*[[:space:]])?${escaped_domain}([[:space:];]|$)"; then
          matched_files+=("${conf_file}")
          if [[ "${conf_file}" == "${preferred_target}" ]]; then
            preferred_matched=1
          fi
        fi
      done
      shopt -u nullglob

      if [[ "${preferred_matched}" == "1" ]]; then
        target_available="${preferred_target}"
      elif [[ "${#matched_files[@]}" -gt 0 ]]; then
        target_available="${matched_files[0]}"
      else
        target_available="${preferred_target}"
      fi
      target_enabled="${target_available}"
    fi
  fi

  RESOLVED_NGINX_AVAILABLE="${target_available}"
  RESOLVED_NGINX_ENABLED="${target_enabled}"
}

backup_nginx_config_to_dir() {
  local dest_dir="$1"
  resolve_nginx_target_paths
  local target_available="${RESOLVED_NGINX_AVAILABLE}"
  local target_enabled="${RESOLVED_NGINX_ENABLED}"

  local content=""
  local has_file=0
  if [[ -f "${target_available}" && -r "${target_available}" ]]; then
    has_file=1
    content="$(cat "${target_available}" 2>/dev/null || true)"
  elif can_use_passwordless_sudo && "${SUDO_BIN}" -n test -f "${target_available}" 2>/dev/null; then
    has_file=1
    content="$("${SUDO_BIN}" -n cat "${target_available}" 2>/dev/null || true)"
  fi

  if [[ "${has_file}" != "1" ]]; then
    return 0
  fi

  mkdir -p "${dest_dir}/nginx"
  printf '%s\n' "${content}" > "${dest_dir}/nginx/site.conf"
  printf 'NGINX_BACKUP_AVAILABLE=%q\nNGINX_BACKUP_ENABLED=%q\n' \
    "${target_available}" "${target_enabled}" > "${dest_dir}/nginx/meta.env"
  log "已将当前生效 Nginx 站点配置快照备份至快照目录：${target_available} -> ${dest_dir}/nginx/site.conf"
}

restore_nginx_from_backup() {
  local resolved_dir="$1"
  local snapshot_conf="${resolved_dir}/nginx/site.conf"
  if [[ ! -f "${snapshot_conf}" ]]; then
    log "提示：备份目录中未包含 Nginx 站点配置快照（${snapshot_conf}），跳过 Nginx 配置回滚"
    return 0
  fi

  resolve_nginx_target_paths
  local target_available="${RESOLVED_NGINX_AVAILABLE}"
  local target_enabled="${RESOLVED_NGINX_ENABLED}"
  if [[ -f "${resolved_dir}/nginx/meta.env" ]]; then
    local NGINX_BACKUP_AVAILABLE=""
    local NGINX_BACKUP_ENABLED=""
    # shellcheck disable=SC1090
    source "${resolved_dir}/nginx/meta.env"
    if [[ -n "${NGINX_BACKUP_AVAILABLE}" ]]; then
      target_available="${NGINX_BACKUP_AVAILABLE}"
    fi
    if [[ -n "${NGINX_BACKUP_ENABLED}" ]]; then
      target_enabled="${NGINX_BACKUP_ENABLED}"
    fi
  fi

  local need_priv=1
  if can_write_path_directly "${target_available}" && can_write_path_directly "${target_enabled}"; then
    need_priv=0
  elif ! can_use_passwordless_sudo; then
    log "警告：当前账号对 ${target_available} 无写权限且无免密 sudo，跳过回滚 Nginx 配置（请检查 sudoers 白名单）"
    return 0
  fi

  local backup_avail=""
  local backup_enabled=""
  local had_avail=0
  local had_enabled_file=0

  run_priv_cmd "${need_priv}" mkdir -p "$(dirname "${target_available}")" "$(dirname "${target_enabled}")"

  if run_priv_cmd "${need_priv}" test -f "${target_available}" 2>/dev/null; then
    had_avail=1
    backup_avail="${target_available}.rollback-bak.$$"
    run_priv_cmd "${need_priv}" cp -a "${target_available}" "${backup_avail}"
  fi

  if [[ "${target_enabled}" != "${target_available}" ]]; then
    if run_priv_cmd "${need_priv}" test -f "${target_enabled}" 2>/dev/null && ! run_priv_cmd "${need_priv}" test -L "${target_enabled}" 2>/dev/null; then
      had_enabled_file=1
      backup_enabled="${target_enabled}.rollback-bak.$$"
      run_priv_cmd "${need_priv}" cp -a "${target_enabled}" "${backup_enabled}"
    fi
  fi

  run_priv_cmd "${need_priv}" install -m 0644 "${snapshot_conf}" "${target_available}"
  if [[ "${target_enabled}" != "${target_available}" ]]; then
    run_priv_cmd "${need_priv}" ln -sfn "${target_available}" "${target_enabled}"
  fi

  if ! command -v "${NGINX_BIN}" >/dev/null 2>&1; then
    log "错误：未找到 ${NGINX_BIN} 命令，无法执行 nginx -t 预校验！已恢复原 Nginx 配置以策安全（绝不重载）。"
    if [[ "${had_avail}" == "1" ]]; then
      run_priv_cmd "${need_priv}" mv -f "${backup_avail}" "${target_available}"
    else
      run_priv_cmd "${need_priv}" rm -f "${target_available}"
    fi
    if [[ "${had_enabled_file}" == "1" ]]; then
      run_priv_cmd "${need_priv}" mv -f "${backup_enabled}" "${target_enabled}"
    fi
    return 1
  fi

  local nginx_test_output=""
  if ! nginx_test_output="$(run_priv_cmd "${need_priv}" "${NGINX_BIN}" -t 2>&1)"; then
    log "错误：回滚 Nginx 配置后 nginx -t 预校验失败！立即恢复当前可运行配置并中止 Nginx 重载。"
    if [[ -n "${nginx_test_output}" ]]; then
      log "nginx -t 校验失败详情："
      printf '%s\n' "${nginx_test_output}" >&2
    fi
    if [[ "${had_avail}" == "1" ]]; then
      run_priv_cmd "${need_priv}" mv -f "${backup_avail}" "${target_available}"
    else
      run_priv_cmd "${need_priv}" rm -f "${target_available}"
    fi
    if [[ "${had_enabled_file}" == "1" ]]; then
      run_priv_cmd "${need_priv}" mv -f "${backup_enabled}" "${target_enabled}"
    fi
    return 1
  fi

  if [[ "${SKIP_RESTART}" != "1" ]] && command -v "${SYSTEMCTL_BIN}" >/dev/null 2>&1; then
    if ! run_priv_cmd "${need_priv}" "${SYSTEMCTL_BIN}" reload nginx; then
      log "错误：回滚 Nginx 配置后 systemctl reload nginx 失败，请立即检查 Nginx 状态！"
      return 1
    fi
    log "已恢复快照 Nginx 站点配置、通过 nginx -t 预校验并平滑重载：${snapshot_conf} -> ${target_available}"
  else
    log "已恢复快照 Nginx 站点配置并通过 nginx -t 预校验（SKIP_RESTART=${SKIP_RESTART}，跳过 systemctl reload nginx）：${snapshot_conf} -> ${target_available}"
  fi

  [[ -n "${backup_avail}" ]] && run_priv_cmd "${need_priv}" rm -f "${backup_avail}" || true
  [[ -n "${backup_enabled}" ]] && run_priv_cmd "${need_priv}" rm -f "${backup_enabled}" || true
  return 0
}

can_write_path_directly() {
  local target_path="$1"
  local parent_dir
  parent_dir="$(dirname "${target_path}")"
  if [[ "${EUID}" -eq 0 ]]; then
    return 0
  fi
  if [[ -e "${target_path}" ]]; then
    [[ -w "${target_path}" && -w "${parent_dir}" ]]
    return $?
  fi
  while [[ ! -d "${parent_dir}" && "${parent_dir}" != "/" ]]; do
    parent_dir="$(dirname "${parent_dir}")"
  done
  [[ -w "${parent_dir}" ]]
}

can_use_passwordless_sudo() {
  if [[ "${EUID}" -eq 0 ]]; then
    return 0
  fi
  command -v "${SUDO_BIN}" >/dev/null 2>&1 && "${SUDO_BIN}" -n true >/dev/null 2>&1
}

run_priv_cmd() {
  local need_priv="$1"
  shift
  if [[ "${need_priv}" == "0" || "${EUID}" -eq 0 ]]; then
    "$@"
  else
    "${SUDO_BIN}" -n "$@"
  fi
}

files_differ() {
  local src="$1"
  local dst="$2"
  local need_priv="$3"
  if [[ "${need_priv}" == "0" || "${EUID}" -eq 0 ]]; then
    if [[ ! -f "${dst}" ]]; then
      return 0
    fi
    ! cmp -s "${src}" "${dst}"
    return $?
  fi
  if ! "${SUDO_BIN}" -n test -f "${dst}" 2>/dev/null; then
    return 0
  fi
  ! "${SUDO_BIN}" -n cmp -s "${src}" "${dst}" 2>/dev/null
}

sync_nginx_config() {
  local src="${DEPLOY_TEMPLATE_DIR}/nginx-trieduos.conf"
  if [[ ! -f "${src}" ]]; then
    log "警告：未找到 Nginx 模板 ${src}，跳过 Nginx 配置同步"
    return 0
  fi

  local target_available="${NGINX_SITE_AVAILABLE}"
  local target_enabled="${NGINX_SITE_ENABLED}"

  # 未显式指定 NGINX_SITE_AVAILABLE / NGINX_SITE_ENABLED 时，自动探测 RHEL/CentOS conf.d 布局
  if [[ "${NGINX_SITE_EXPLICIT}" == "0" && -f "${NGINX_MAIN_CONF}" && -d "${NGINX_CONF_D_DIR}" ]]; then
    local main_conf_content=""
    if [[ -r "${NGINX_MAIN_CONF}" ]]; then
      main_conf_content="$(cat "${NGINX_MAIN_CONF}" 2>/dev/null || true)"
    elif can_use_passwordless_sudo; then
      main_conf_content="$("${SUDO_BIN}" -n cat "${NGINX_MAIN_CONF}" 2>/dev/null || true)"
    fi

    if ! printf '%s\n' "${main_conf_content}" | grep -Eq '^[[:space:]]*[^#]*sites-enabled'; then
      local matched_files=()
      local preferred_target="${NGINX_CONF_D_DIR}/trieduos.conf"
      local preferred_matched=0
      local escaped_domain
      escaped_domain="$(printf '%s' "${APP_DOMAIN}" | sed 's/[.[*^$()+?{}|\\]/\\&/g')"

      shopt -s nullglob
      local conf_file
      for conf_file in "${NGINX_CONF_D_DIR}"/*.conf; do
        [[ -f "${conf_file}" ]] || continue
        local conf_content=""
        if [[ -r "${conf_file}" ]]; then
          conf_content="$(cat "${conf_file}" 2>/dev/null || true)"
        elif can_use_passwordless_sudo; then
          conf_content="$("${SUDO_BIN}" -n cat "${conf_file}" 2>/dev/null || true)"
        fi
        if printf '%s\n' "${conf_content}" | grep -Eq "^[[:space:]]*server_name[[:space:]]+([^;#]*[[:space:]])?${escaped_domain}([[:space:];]|$)"; then
          matched_files+=("${conf_file}")
          if [[ "${conf_file}" == "${preferred_target}" ]]; then
            preferred_matched=1
          fi
        fi
      done
      shopt -u nullglob

      if [[ "${preferred_matched}" == "1" ]]; then
        target_available="${preferred_target}"
      elif [[ "${#matched_files[@]}" -gt 0 ]]; then
        target_available="${matched_files[0]}"
      else
        target_available="${preferred_target}"
      fi
      target_enabled="${target_available}"
      log "检测到 RHEL/conf.d Nginx 配置布局（${NGINX_MAIN_CONF} 未包含 sites-enabled），目标同步路径：${target_available}"
    fi
  fi

  local need_priv=1
  if can_write_path_directly "${target_available}" && can_write_path_directly "${target_enabled}"; then
    need_priv=0
  elif ! can_use_passwordless_sudo; then
    log "警告：当前账号对 ${target_available} 无写权限且无免密 sudo，跳过 Nginx 配置同步（未静默忽略，请配置最小权限 sudoers 白名单：install/cp/ln/rm/nginx -t/systemctl reload nginx）"
    return 0
  fi

  # 渲染临时配置文件：若宿主机目标配置已包含 ssl_certificate / ssl_certificate_key，保留原证书路径
  local rendered_src
  rendered_src="$(mktemp)"
  local existing_ssl_cert=""
  local existing_ssl_key=""
  if run_priv_cmd "${need_priv}" test -f "${target_available}" 2>/dev/null; then
    local existing_conf=""
    existing_conf="$(run_priv_cmd "${need_priv}" cat "${target_available}" 2>/dev/null || true)"
    existing_ssl_cert="$(printf '%s\n' "${existing_conf}" | awk '/^[[:space:]]*ssl_certificate[[:space:]]+/ { sub(/^[[:space:]]*ssl_certificate[[:space:]]+/, ""); sub(/[[:space:]]*;.*$/, ""); print; exit }')"
    existing_ssl_key="$(printf '%s\n' "${existing_conf}" | awk '/^[[:space:]]*ssl_certificate_key[[:space:]]+/ { sub(/^[[:space:]]*ssl_certificate_key[[:space:]]+/, ""); sub(/[[:space:]]*;.*$/, ""); print; exit }')"
  fi

  awk -v ssl_cert="${existing_ssl_cert}" -v ssl_key="${existing_ssl_key}" '
    ssl_cert != "" && /^[[:space:]]*ssl_certificate[[:space:]]+/ {
      match($0, /^[[:space:]]*/)
      print substr($0, 1, RLENGTH) "ssl_certificate     " ssl_cert ";"
      next
    }
    ssl_key != "" && /^[[:space:]]*ssl_certificate_key[[:space:]]+/ {
      match($0, /^[[:space:]]*/)
      print substr($0, 1, RLENGTH) "ssl_certificate_key " ssl_key ";"
      next
    }
    { print }
  ' "${src}" > "${rendered_src}"

  if [[ -n "${existing_ssl_cert}" || -n "${existing_ssl_key}" ]]; then
    log "已保留宿主机现有 TLS 证书配置（ssl_certificate=${existing_ssl_cert:-模板默认}，ssl_certificate_key=${existing_ssl_key:-模板默认}）"
  fi

  local link_needs_update=0
  if [[ "${target_enabled}" != "${target_available}" ]]; then
    local current_link=""
    if [[ "${need_priv}" == "0" || "${EUID}" -eq 0 ]]; then
      if [[ ! -L "${target_enabled}" ]]; then
        link_needs_update=1
      else
        current_link="$(readlink "${target_enabled}" || true)"
        [[ "${current_link}" != "${target_available}" ]] && link_needs_update=1
      fi
    else
      if ! "${SUDO_BIN}" -n test -L "${target_enabled}" 2>/dev/null; then
        link_needs_update=1
      else
        current_link="$("${SUDO_BIN}" -n readlink "${target_enabled}" 2>/dev/null || true)"
        [[ "${current_link}" != "${target_available}" ]] && link_needs_update=1
      fi
    fi
  fi

  if ! files_differ "${rendered_src}" "${target_available}" "${need_priv}" && [[ "${link_needs_update}" == "0" ]]; then
    rm -f "${rendered_src}"
    log "Nginx 配置未变化（${target_available}），跳过同步与重载"
    return 0
  fi

  log "检测到 Nginx 配置变更，准备备份并预校验同步：${src} -> ${target_available}"
  local backup_avail=""
  local backup_enabled=""
  local had_avail=0
  local had_enabled_file=0

  run_priv_cmd "${need_priv}" mkdir -p "$(dirname "${target_available}")" "$(dirname "${target_enabled}")"

  if run_priv_cmd "${need_priv}" test -f "${target_available}" 2>/dev/null; then
    had_avail=1
    backup_avail="${target_available}.bak.$$"
    run_priv_cmd "${need_priv}" cp -a "${target_available}" "${backup_avail}"
  fi

  if [[ "${target_enabled}" != "${target_available}" ]]; then
    if run_priv_cmd "${need_priv}" test -f "${target_enabled}" 2>/dev/null && ! run_priv_cmd "${need_priv}" test -L "${target_enabled}" 2>/dev/null; then
      had_enabled_file=1
      backup_enabled="${target_enabled}.bak.$$"
      run_priv_cmd "${need_priv}" cp -a "${target_enabled}" "${backup_enabled}"
    fi
  fi

  run_priv_cmd "${need_priv}" install -m 0644 "${rendered_src}" "${target_available}"
  rm -f "${rendered_src}"
  if [[ "${target_enabled}" != "${target_available}" ]]; then
    run_priv_cmd "${need_priv}" ln -sfn "${target_available}" "${target_enabled}"
  fi

  if ! command -v "${NGINX_BIN}" >/dev/null 2>&1; then
    log "警告：未找到 ${NGINX_BIN} 命令，跳过 nginx -t 校验与重载（已恢复原配置以策安全）"
    if [[ "${had_avail}" == "1" ]]; then
      run_priv_cmd "${need_priv}" mv -f "${backup_avail}" "${target_available}"
    else
      run_priv_cmd "${need_priv}" rm -f "${target_available}"
    fi
    if [[ "${had_enabled_file}" == "1" ]]; then
      run_priv_cmd "${need_priv}" mv -f "${backup_enabled}" "${target_enabled}"
    fi
    return 1
  fi

  local nginx_test_output=""
  if ! nginx_test_output="$(run_priv_cmd "${need_priv}" "${NGINX_BIN}" -t 2>&1)"; then
    log "错误：nginx -t 预校验失败！立即恢复原 Nginx 配置并中止同步（绝不执行 reload）。"
    if [[ -n "${nginx_test_output}" ]]; then
      log "nginx -t 校验失败详情："
      printf '%s\n' "${nginx_test_output}" >&2
    fi
    if [[ "${had_avail}" == "1" ]]; then
      run_priv_cmd "${need_priv}" mv -f "${backup_avail}" "${target_available}"
    else
      run_priv_cmd "${need_priv}" rm -f "${target_available}"
    fi
    if [[ "${had_enabled_file}" == "1" ]]; then
      run_priv_cmd "${need_priv}" mv -f "${backup_enabled}" "${target_enabled}"
    fi
    return 1
  fi

  if [[ "${SKIP_RESTART}" != "1" ]] && command -v "${SYSTEMCTL_BIN}" >/dev/null 2>&1; then
    if ! run_priv_cmd "${need_priv}" "${SYSTEMCTL_BIN}" reload nginx; then
      log "错误：systemctl reload nginx 失败，请立即检查 Nginx 状态！"
      return 1
    fi
    log "Nginx 配置预校验通过并已完成平滑重载（systemctl reload nginx）"
  else
    log "Nginx 配置预校验通过（SKIP_RESTART=${SKIP_RESTART}，跳过 systemctl reload nginx）"
  fi

  [[ -n "${backup_avail}" ]] && run_priv_cmd "${need_priv}" rm -f "${backup_avail}" || true
  [[ -n "${backup_enabled}" ]] && run_priv_cmd "${need_priv}" rm -f "${backup_enabled}" || true
  return 0
}

sync_journald_config() {
  local src="${DEPLOY_TEMPLATE_DIR}/journald-trieduos.conf"
  if [[ ! -f "${src}" ]]; then
    log "警告：未找到 journald 模板 ${src}，跳过 journald 配置同步"
    return 0
  fi

  local need_priv=1
  if can_write_path_directly "${JOURNALD_CONF_TARGET}"; then
    need_priv=0
  elif ! can_use_passwordless_sudo; then
    log "警告：当前账号对 ${JOURNALD_CONF_TARGET} 无写权限且无免密 sudo，跳过 journald 配置同步（请配置最小权限 sudoers 白名单：install/systemctl restart systemd-journald）"
    return 0
  fi

  if ! files_differ "${src}" "${JOURNALD_CONF_TARGET}" "${need_priv}"; then
    log "journald 配置未变化（${JOURNALD_CONF_TARGET}），跳过同步"
    return 0
  fi

  log "检测到 journald 配置变更，正在写入：${src} -> ${JOURNALD_CONF_TARGET}"
  run_priv_cmd "${need_priv}" mkdir -p "$(dirname "${JOURNALD_CONF_TARGET}")"
  run_priv_cmd "${need_priv}" install -m 0644 "${src}" "${JOURNALD_CONF_TARGET}"

  if [[ "${SKIP_RESTART}" != "1" ]] && command -v "${SYSTEMCTL_BIN}" >/dev/null 2>&1; then
    if ! run_priv_cmd "${need_priv}" "${SYSTEMCTL_BIN}" restart systemd-journald; then
      log "警告：systemctl restart systemd-journald 执行失败，请检查宿主机 systemd 状态"
      return 1
    fi
    log "journald 配置已更新并重启 systemd-journald"
  else
    log "journald 配置已更新（SKIP_RESTART=${SKIP_RESTART}，跳过 systemctl restart systemd-journald）"
  fi
  return 0
}

sync_logrotate_config() {
  local src="${DEPLOY_TEMPLATE_DIR}/logrotate-trieduos-nginx.conf"
  if [[ ! -f "${src}" ]]; then
    log "警告：未找到 logrotate 模板 ${src}，跳过 logrotate 配置同步"
    return 0
  fi

  local need_priv=1
  if can_write_path_directly "${LOGROTATE_CONF_TARGET}"; then
    need_priv=0
  elif ! can_use_passwordless_sudo; then
    log "警告：当前账号对 ${LOGROTATE_CONF_TARGET} 无写权限且无免密 sudo，跳过 logrotate 配置同步（请配置最小权限 sudoers 白名单：install/logrotate -d）"
    return 0
  fi

  # 按宿主机系统账号自动探测 logrotate 用户与用户组（支持 LOGROTATE_USER / LOGROTATE_GROUP 显式覆盖）
  local lr_user="${LOGROTATE_USER}"
  if [[ -z "${lr_user}" ]]; then
    if "${ID_BIN}" -u www-data >/dev/null 2>&1; then
      lr_user="www-data"
    elif "${ID_BIN}" -u nginx >/dev/null 2>&1; then
      lr_user="nginx"
    else
      lr_user="root"
    fi
  fi

  local lr_group="${LOGROTATE_GROUP}"
  if [[ -z "${lr_group}" && -d "${NGINX_LOG_DIR}" ]]; then
    local log_dir_group=""
    log_dir_group="$(stat -c '%G' "${NGINX_LOG_DIR}" 2>/dev/null || true)"
    if [[ -n "${log_dir_group}" && "${log_dir_group}" != "root" && "${log_dir_group}" != "UNKNOWN" ]] && "${GETENT_BIN}" group "${log_dir_group}" >/dev/null 2>&1; then
      lr_group="${log_dir_group}"
    fi
  fi
  if [[ -z "${lr_group}" ]]; then
    if "${GETENT_BIN}" group adm >/dev/null 2>&1; then
      lr_group="adm"
    elif "${GETENT_BIN}" group "${lr_user}" >/dev/null 2>&1; then
      lr_group="${lr_user}"
    else
      lr_group="root"
    fi
  fi

  local rendered_src
  rendered_src="$(mktemp)"
  awk -v lr_user="${lr_user}" -v lr_group="${lr_group}" '
    /^[[:space:]]*su[[:space:]]+www-data[[:space:]]+adm[[:space:]]*$/ {
      match($0, /^[[:space:]]*/)
      print substr($0, 1, RLENGTH) "su " lr_user " " lr_group
      next
    }
    /^[[:space:]]*create[[:space:]]+0640[[:space:]]+www-data[[:space:]]+adm[[:space:]]*$/ {
      match($0, /^[[:space:]]*/)
      print substr($0, 1, RLENGTH) "create 0640 " lr_user " " lr_group
      next
    }
    { print }
  ' "${src}" > "${rendered_src}"

  if ! files_differ "${rendered_src}" "${LOGROTATE_CONF_TARGET}" "${need_priv}"; then
    rm -f "${rendered_src}"
    log "logrotate 配置未变化（${LOGROTATE_CONF_TARGET}，su ${lr_user} ${lr_group}），跳过同步"
    return 0
  fi

  log "检测到 logrotate 配置变更，正在备份、写入并预校验（su ${lr_user} ${lr_group}）：${src} -> ${LOGROTATE_CONF_TARGET}"
  local backup_lr=""
  local had_lr=0
  run_priv_cmd "${need_priv}" mkdir -p "$(dirname "${LOGROTATE_CONF_TARGET}")"

  if run_priv_cmd "${need_priv}" test -f "${LOGROTATE_CONF_TARGET}" 2>/dev/null; then
    had_lr=1
    backup_lr="${LOGROTATE_CONF_TARGET}.bak.$$"
    run_priv_cmd "${need_priv}" cp -a "${LOGROTATE_CONF_TARGET}" "${backup_lr}"
  fi

  run_priv_cmd "${need_priv}" install -m 0644 "${rendered_src}" "${LOGROTATE_CONF_TARGET}"
  rm -f "${rendered_src}"

  if command -v "${LOGROTATE_BIN}" >/dev/null 2>&1; then
    local lr_output=""
    if ! lr_output="$(run_priv_cmd "${need_priv}" "${LOGROTATE_BIN}" -d "${LOGROTATE_CONF_TARGET}" 2>&1)"; then
      log "错误：logrotate -d 校验失败！立即恢复原 logrotate 配置并中止同步。"
      if [[ -n "${lr_output}" ]]; then
        log "logrotate -d 校验失败详情："
        printf '%s\n' "${lr_output}" >&2
      fi
      if [[ "${had_lr}" == "1" ]]; then
        run_priv_cmd "${need_priv}" mv -f "${backup_lr}" "${LOGROTATE_CONF_TARGET}"
      else
        run_priv_cmd "${need_priv}" rm -f "${LOGROTATE_CONF_TARGET}"
      fi
      return 1
    fi
    log "logrotate 配置已更新并通过 logrotate -d 校验"
  else
    log "警告：未找到 ${LOGROTATE_BIN} 命令，已写入 ${LOGROTATE_CONF_TARGET} 但未能执行 logrotate -d 校验"
  fi

  [[ -n "${backup_lr}" ]] && run_priv_cmd "${need_priv}" rm -f "${backup_lr}" || true
  return 0
}

sync_host_configs() {
  if [[ "${SYNC_HOST_CONFIGS}" != "1" ]]; then
    log "SYNC_HOST_CONFIGS=${SYNC_HOST_CONFIGS}，跳过宿主机配置同步"
    return 0
  fi

  log "开始受控幂等同步宿主机配置（模板目录：${DEPLOY_TEMPLATE_DIR}）..."
  if ! sync_nginx_config; then
    log "错误：Nginx 配置同步或 nginx -t 校验失败，已恢复原配置并中止宿主机配置同步！"
    return 1
  fi
  if ! sync_journald_config; then
    log "错误：journald 配置同步失败，中止宿主机配置同步！"
    return 1
  fi
  if ! sync_logrotate_config; then
    log "错误：logrotate 配置同步或校验失败，已恢复原配置并中止宿主机配置同步！"
    return 1
  fi

  log "宿主机配置同步检查完成。"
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
    "${SUDO_BIN}" -n journalctl -u "${SERVICE_NAME}" -n 50 --no-pager || true
  fi
}

extract_json_bool() {
  local payload="$1"
  local key="$2"
  if printf '%s' "${payload}" | grep -Eq "\"${key}\"[[:space:]]*:[[:space:]]*true"; then
    printf 'true'
  elif printf '%s' "${payload}" | grep -Eq "\"${key}\"[[:space:]]*:[[:space:]]*false"; then
    printf 'false'
  else
    printf 'unknown'
  fi
}

check_onboarding_cold_start_gate() {
  local status_url="${ONBOARDING_STATUS_URL}"
  if [[ -z "${status_url}" ]]; then
    if [[ "${HEALTH_URL}" == */api/health ]]; then
      status_url="${HEALTH_URL%/api/health}/api/schools/onboarding-status"
    else
      status_url="http://127.0.0.1:8787/api/schools/onboarding-status"
    fi
  fi

  local recovery_url="${RECOVERY_STATUS_URL}"
  if [[ -z "${recovery_url}" ]]; then
    if [[ "${HEALTH_URL}" == */api/health ]]; then
      recovery_url="${HEALTH_URL%/api/health}/api/auth/recovery-status"
    else
      recovery_url="http://127.0.0.1:8787/api/auth/recovery-status"
    fi
  fi

  local onboarding_resp=""
  local recovery_resp=""
  local initialized="unknown"
  local bootstrap_enabled="unknown"
  local mail_configured="unknown"
  local email_reset_enabled="unknown"
  local gate_failed=0

  if onboarding_resp="$(curl -fsS --max-time 3 "${status_url}" 2>/dev/null)"; then
    initialized="$(extract_json_bool "${onboarding_resp}" "initialized")"
    bootstrap_enabled="$(extract_json_bool "${onboarding_resp}" "bootstrapEnabled")"
    mail_configured="$(extract_json_bool "${onboarding_resp}" "mailConfigured")"
  else
    log "告警：未能获取建校冷启动状态（${status_url}）。"
    if [[ "${STRICT_ONBOARDING_GATE}" == "1" || "${STRICT_MAIL_GATE}" == "1" ]]; then
      gate_failed=1
    fi
  fi

  if recovery_resp="$(curl -fsS --max-time 3 "${recovery_url}" 2>/dev/null)"; then
    email_reset_enabled="$(extract_json_bool "${recovery_resp}" "emailResetEnabled")"
  else
    log "告警：未能获取邮件找回密码就绪状态（${recovery_url}）。"
    if [[ "${STRICT_MAIL_GATE}" == "1" ]]; then
      gate_failed=1
    fi
  fi

  log "冷启动与邮件就绪摘要：initialized=${initialized}, bootstrapEnabled=${bootstrap_enabled}, mailConfigured=${mail_configured}, emailResetEnabled=${email_reset_enabled}"

  if [[ "${initialized}" == "false" && "${bootstrap_enabled}" == "false" ]]; then
    log "告警：检测到生产实例尚未初始化正式学校且建校入口已锁定（initialized=false, bootstrapEnabled=false）。请在 /etc/trieduos/trieduos.env 中配置 SCHOOL_BOOTSTRAP_TOKEN 并重启服务（systemctl restart ${SERVICE_NAME}）以开放首次建校。"
    if [[ "${STRICT_ONBOARDING_GATE}" == "1" ]]; then
      log "错误：已开启 STRICT_ONBOARDING_GATE=1，冷启动建校锁定阻断本次部署。"
      gate_failed=1
    fi
  fi

  if [[ "${mail_configured}" == "false" || "${email_reset_enabled}" == "false" ]]; then
    log "告警：检测到邮件通道或邮箱找回密码未就绪（mailConfigured=${mail_configured}, emailResetEnabled=${email_reset_enabled}）。请在 /etc/trieduos/trieduos.env 中补齐 MAIL_PROVIDER、MAIL_FROM、MAIL_FROM_NAME、APP_BASE_URL 及 SMTP_*（或 RESEND_API_KEY）并重启服务。"
    if [[ "${STRICT_MAIL_GATE}" == "1" ]]; then
      log "错误：已开启 STRICT_MAIL_GATE=1，邮件通道未就绪阻断本次部署。"
      gate_failed=1
    fi
  fi

  if [[ "${gate_failed}" -ne 0 ]]; then
    return 1
  fi
  return 0
}

restart_and_verify_health() {
  local mode_label="$1"
  if [[ "${SKIP_RESTART}" == "1" ]]; then
    log "SKIP_RESTART=1，跳过 systemd 重启与健康检查"
    return 0
  fi

  require_cmd "${SYSTEMCTL_BIN}"
  require_cmd curl

  if [[ "${EUID}" -eq 0 ]]; then
    SYSTEMCTL=("${SYSTEMCTL_BIN}")
  else
    SYSTEMCTL=("${SUDO_BIN}" "${SYSTEMCTL_BIN}")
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
        if [[ -n "${EXPECTED_RELEASE_VERSION}" ]]; then
          if ! printf '%s' "${response}" | grep -Fq "\"releaseVersion\":\"${EXPECTED_RELEASE_VERSION}\"" \
            && ! printf '%s' "${response}" | grep -Eq "\"releaseVersion\"[[:space:]]*:[[:space:]]*\"${EXPECTED_RELEASE_VERSION}\""; then
            log "错误：健康检查返回的 releaseVersion 与期望构建版本不一致（期望=${EXPECTED_RELEASE_VERSION}，响应=${response}）"
            return 1
          fi
        fi
        log "健康检查通过（第 ${attempt} 次）：${response}"
        if ! check_onboarding_cold_start_gate; then
          return 1
        fi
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

if [[ "${LIST_BACKUPS}" == "1" ]]; then
  migrate_legacy_prev_if_needed
  latest_target=""
  if [[ -L "${BACKUP_ROOT}/latest" ]]; then
    latest_target="$(readlink "${BACKUP_ROOT}/latest" || true)"
  fi
  log "可用历史快照列表（BACKUP_ROOT=${BACKUP_ROOT}，latest=${latest_target:-无}）："
  list_snapshot_dirs
  exit 0
fi

if [[ "${SYNC_HOST_CONFIGS_ONLY}" == "1" ]]; then
  sync_host_configs
  exit $?
fi

if [[ "${ROLLBACK}" == "1" ]]; then
  migrate_legacy_prev_if_needed
  log "开始回滚 TriEduOS（BACKUP_ROOT=${BACKUP_ROOT}，target=${ROLLBACK_TARGET:-latest}）"
  restore_from_backup || exit 1
  restart_and_verify_health "回滚"
  exit $?
fi

log "开始部署 TriEduOS（工作目录：${APP_DIR}）"

# 发布前自动多版本快照备份当前运行版本（二进制、dist/client 与 migrations）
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
  if [[ "${BACKUP_CREATED}" == "1" && -n "${CREATED_SNAPSHOT_DIR}" && -f "${CREATED_SNAPSHOT_DIR}/trieduos-server" ]]; then
    log "检测到可用历史快照（${CREATED_SNAPSHOT_DIR}），开始自动回滚至上一版本..."
    if restore_from_backup "${CREATED_SNAPSHOT_DIR}" && restart_and_verify_health "自动回滚"; then
      log "自动回滚成功且 /api/health 恢复健康；本次部署仍以非零状态码退出以阻断异常发布。"
    else
      log "错误：自动回滚或回滚后 /api/health 复验失败，请立即人工介入排查！"
    fi
  else
    log "警告：未检测到可用历史快照（首次部署或备份缺失），无法执行自动回滚。"
  fi
  exit 1
fi

# 核心应用健康就绪后，执行受控幂等宿主机配置同步（Nginx / journald / logrotate）
if ! sync_host_configs; then
  log "错误：核心服务已就绪，但宿主机配置同步校验失败（已自动回退失败配置），请排查模板语法或宿主机权限！"
  exit 1
fi

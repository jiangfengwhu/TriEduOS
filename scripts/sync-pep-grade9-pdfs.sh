#!/usr/bin/env bash
# TriEduOS 离线批量预热脚本：下载全部 27 本人教版初三（九年级）高清 PDF 教材
# 目标目录：${TRIEDUOS_STORAGE_DIR:-data/storage}/builtin-textbooks/<textbook_id>.pdf
# 特性：幂等、断点跳过、%PDF- 魔数校验、临时文件原子替换、生成 .meta.json

set -euo pipefail

STORAGE_DIR="${TRIEDUOS_STORAGE_DIR:-data/storage}"
TARGET_DIR="${STORAGE_DIR%/}/builtin-textbooks"
MIRROR_BASE_URL="${TEXTBOOK_PDF_MIRROR_BASE_URL:-}"
GDRIVE_BASE_URL="${TEXTBOOK_GDRIVE_BASE_URL:-https://drive.usercontent.google.com/download}"
FORCE_SYNC=0

for arg in "$@"; do
  case "${arg}" in
    --force|-f)
      FORCE_SYNC=1
      ;;
    --help|-h)
      echo "Usage: $0 [--force]"
      echo "  TRIEDUOS_STORAGE_DIR  Base storage directory (default: data/storage)"
      echo "  --force, -f           Re-download even if a valid cached PDF already exists"
      exit 0
      ;;
    *)
      echo "Unknown option: ${arg}" >&2
      exit 1
      ;;
  esac
done

if ! command -v curl >/dev/null 2>&1; then
  echo "Error: curl is required to download textbook PDFs." >&2
  exit 1
fi

mkdir -p "${TARGET_DIR}"

# Format: textbook_id|gdrive_file_id|filename|expected_size
BOOKS=(
  "tb_pep_g9_chinese_1|1jDVtdZ7Yy0ntrLYPGNgY4_H3CEfqDAbp|义务教育教科书·语文_九年级上册（2022版课标修订）.pdf|16905079"
  "tb_pep_g9_chinese_2|1RPTJUOEwcREZvauvJpoCCcU3JiI9rIHa|义务教育教科书·语文_九年级下册.pdf|19716405"
  "tb_pep_g9_math_1|1dX5P7Vj58HNR6B6ik7ipRFzMQ8eb9uef|义务教育教科书·数学_九年级上册（2022版课标修订）.pdf|17284611"
  "tb_pep_g9_math_2|1VOQibE5G1VVVJxJHPHZ_AMKm0aUsfFa1|义务教育教科书·数学_九年级下册.pdf|10269933"
  "tb_pep_g9_english_1|19mOhhD5UsJBhrKMJnxohOFiAhqj8I7Zz|义务教育教科书·英语_九年级上册（2022版课标修订）.pdf|22859697"
  "tb_pep_g9_physics_all|14NypWGeoq8fdrp_T1SkeSAgveOmIOwL_|义务教育教科书·物理_九年级全一册（2022版课标修订）.pdf|26794457"
  "tb_pep_g9_chemistry_1|10OAZtKW7A38ZD27xovyhOLeOctxjuo5U|义务教育教科书·化学_九年级上册（2022版课标修订）.pdf|22372171"
  "tb_pep_g9_chemistry_2|1ME6FyUE_1uotxCtbdXlAVTlm107q-86P|义务教育教科书·化学_九年级下册（2022版课标修订）.pdf|13874922"
  "tb_pep_g9_history_1|1Mtl8yQIPeP_jx3yllMu5wClgEIn7zmGK|义务教育教科书·世界历史_九年级上册（2022版课标修订）.pdf|29930557"
  "tb_pep_g9_history_2|1AjxYdsEnB1Rb7-KJBWYwHh3O1grchHYo|义务教育教科书·世界历史_九年级下册.pdf|18044217"
  "tb_pep_g9_morality_1|1hSv1j3Y3K8ZzUUH5xoTK4wSNUkpf8iIw|义务教育教科书·道德与法治_九年级上册（2022版课标修订）.pdf|12795217"
  "tb_pep_g9_morality_2|1fHsRXeQYRkgjTtGzVWws5yafr8YDYJCf|义务教育教科书·道德与法治_九年级下册.pdf|11990165"
  "tb_pep_g9_japanese_all|19YH1fZMRl5_cq9JArk9CWO5TBb3TQumB|义务教育教科书·日语_九年级全一册（2022版课标修订）.pdf|23419587"
  "tb_pep_g9_russian_1|1vHDEslcTHVN-CciEgo2SA9Kyf_0K4RxT|义务教育教科书·俄语_九年级上册（2022版课标修订）.pdf|9749474"
  "tb_pep_g9_russian_all|1V08HSNIw9biH3jR5soknfTexa5tvxpzP|义务教育教科书·俄语_九年级全一册.pdf|17577874"
  "tb_pep_g9_art_fine_1|1ko8OSjsS2TC-D3iFXol3Gh9toP8CS6jm|义务教育教科书·美术_九年级上册（2022版课标修订）.pdf|15247173"
  "tb_pep_g9_art_fine_2|1_o2jKIyJtAu2nZyZUyjJw88Fp5xFzYaC|义务教育教科书·美术_九年级下册.pdf|17504088"
  "tb_pep_g9_music_staff_1|1XnZ85Ua6njfYqp-tHKWzhLfVk9b-yqdq|义务教育教科书·音乐（五线谱）_九年级上册（2022版课标修订）.pdf|33133768"
  "tb_pep_g9_music_staff_2|10kdTrX-pX3JQuIvbU0_ty_893rROi14k|义务教育教科书·音乐（五线谱）_九年级下册.pdf|6266138"
  "tb_pep_g9_music_jianpu_1|1B8-IuPBPDTSTCnOpdY645IFSfzLHm8nq|义务教育教科书·音乐（简谱）_九年级上册（2022版课标修订）.pdf|32996700"
  "tb_pep_g9_music_jianpu_2|1AgUobvzisuMo6H3Fv7yk046KEyC1cD4l|义务教育教科书·音乐（简谱）_九年级下册.pdf|6386641"
  "tb_pep_g9_art_film_1|1ESK2x-S8-W51NPDzYaKKJvsXecP3WxT9|义务教育教科书·艺术·影视（含数字媒体艺术）_九年级上册（2022版课标修订）.pdf|23250542"
  "tb_pep_g9_art_film_2|1DDQp9Jyr3O6Rx3oGDKzbfM8yFuZXngWW|义务教育教科书·艺术·影视（含数字媒体艺术）_九年级下册（2022版课标修订）.pdf|26389573"
  "tb_pep_g9_art_drama_1|1-vhLUAqoQRNvf7fga8TWvjUSan3jTh8b|义务教育教科书·艺术·戏剧_九年级上册（2022版课标修订）.pdf|32265921"
  "tb_pep_g9_art_drama_2|1ExVFfbHgAQnr9qxaTPVMoyF0s3ikxODc|义务教育教科书·艺术·戏剧_九年级下册（2022版课标修订）.pdf|21024787"
  "tb_pep_g9_art_dance_1|1efXF_JqyQNvUY-inEdf6k31XII849pxE|义务教育教科书·艺术·舞蹈_九年级上册（2022版课标修订）.pdf|20039710"
  "tb_pep_g9_art_dance_2|1U8ztmDhHuH1OtDnH37QppzlGunPAPW_4|义务教育教科书·艺术·舞蹈_九年级下册（2022版课标修订）.pdf|30206516"
)

has_pdf_magic() {
  local filepath="$1"
  [ -s "${filepath}" ] || return 1
  local magic
  magic="$(head -c 5 "${filepath}" 2>/dev/null || true)"
  [ "${magic}" = "%PDF-" ]
}

file_size_bytes() {
  local filepath="$1"
  if stat -c%s "${filepath}" >/dev/null 2>&1; then
    stat -c%s "${filepath}"
  else
    stat -f%z "${filepath}"
  fi
}

write_meta_json() {
  local textbook_id="$1"
  local filename="$2"
  local size_bytes="$3"
  local meta_path="$4"
  local uploaded_at
  uploaded_at="$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")"
  local escaped_name
  escaped_name="${filename//\\/\\\\}"
  escaped_name="${escaped_name//\"/\\\"}"

  cat > "${meta_path}" <<EOF
{"key":"builtin-textbooks/${textbook_id}.pdf","category":"textbook-docs","filename":"${escaped_name}","size":${size_bytes},"contentType":"application/pdf","uploadedAt":"${uploaded_at}"}
EOF
}

total="${#BOOKS[@]}"
downloaded=0
skipped=0
failed=0

echo "Syncing ${total} PEP Grade 9 textbooks into ${TARGET_DIR} ..."

for entry in "${BOOKS[@]}"; do
  IFS='|' read -r tb_id gdrive_id filename expected_size <<< "${entry}"
  dest_file="${TARGET_DIR}/${tb_id}.pdf"
  meta_file="${dest_file}.meta.json"

  if [ "${FORCE_SYNC}" -eq 0 ] && has_pdf_magic "${dest_file}"; then
    actual_size="$(file_size_bytes "${dest_file}")"
    if [ ! -s "${meta_file}" ]; then
      write_meta_json "${tb_id}" "${filename}" "${actual_size}" "${meta_file}"
    fi
    echo "[SKIP] ${tb_id} (${actual_size} bytes)"
    skipped=$((skipped + 1))
    continue
  fi

  tmp_file="$(mktemp "${TARGET_DIR}/.sync-${tb_id}.XXXXXX")"
  if [ -n "${MIRROR_BASE_URL}" ]; then
    url="${MIRROR_BASE_URL%/}/${tb_id}.pdf"
  else
    url="${GDRIVE_BASE_URL}?id=${gdrive_id}&export=download&confirm=t"
  fi
  echo "[DOWN] ${tb_id} -> ${filename} (expected ${expected_size} bytes)"

  if curl -fsSL --retry 3 --retry-delay 2 --max-time 300 -o "${tmp_file}" "${url}"; then
    if has_pdf_magic "${tmp_file}"; then
      actual_size="$(file_size_bytes "${tmp_file}")"
      chmod 0640 "${tmp_file}" 2>/dev/null || true
      mv -f "${tmp_file}" "${dest_file}"
      write_meta_json "${tb_id}" "${filename}" "${actual_size}" "${meta_file}"
      echo "[ OK ] ${tb_id} (${actual_size} bytes)"
      downloaded=$((downloaded + 1))
    else
      echo "[FAIL] ${tb_id}: downloaded file failed %PDF- magic header check" >&2
      rm -f "${tmp_file}"
      failed=$((failed + 1))
    fi
  else
    echo "[FAIL] ${tb_id}: curl download failed" >&2
    rm -f "${tmp_file}"
    failed=$((failed + 1))
  fi
done

echo "Done. total=${total} downloaded=${downloaded} skipped=${skipped} failed=${failed}"
if [ "${failed}" -gt 0 ]; then
  exit 1
fi

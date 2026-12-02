#!/usr/bin/env bash
# 每日備份 es-console 的 Mongo（操作紀錄是稽核依據）。由 cron 呼叫，見 README.md「備份」。
#   ES_CONSOLE_DIR      部署目錄（預設 /srv/esapp/es-console）
#   ES_CONSOLE_BACKUP   備份目錄（預設 /srv/esapp/backups/es-console，放在 docker volume 以外）
#   ES_CONSOLE_KEEP     保留份數（預設 14）
# 還原：
#   docker compose -p es-console exec -T mongo mongorestore --archive --gzip --drop < <檔案>
set -euo pipefail
DIR=${ES_CONSOLE_DIR:-/srv/esapp/es-console}
OUT=${ES_CONSOLE_BACKUP:-/srv/esapp/backups/es-console}
KEEP=${ES_CONSOLE_KEEP:-14}

umask 077
mkdir -p "$OUT"
f="$OUT/es_console-$(date +%F-%H%M).archive.gz"
tmp="$f.partial"
cd "$DIR"
docker compose -p es-console exec -T mongo mongodump --archive --gzip --quiet > "$tmp"
# 太小代表沒有 dump 到資料（mongo 沒起來、空輸出），保留 .partial 方便查，並以非 0 結束讓 cron 記錄
size=$(wc -c < "$tmp" | tr -d " ")
if [ "$size" -lt 100 ]; then echo "$(date '+%FT%T%z') 備份異常：$tmp 只有 $size bytes" >&2; exit 1; fi
mv "$tmp" "$f"
# 保留最新 KEEP 份（依檔名時間排序），其餘刪除
ls -1t "$OUT"/es_console-*.archive.gz 2>/dev/null | tail -n +"$((KEEP + 1))" | xargs -r rm -f --
echo "$(date '+%FT%T%z') ok $f ($size bytes)"

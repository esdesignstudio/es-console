#!/usr/bin/env bash
# 網站監測從 Studio Core 搬到 Console 的切換工具（在本機跑，透過 ssh 連兩台主機）。
#
#   deploy/monitor-sync.sh plan      # 唯讀：列出匯入會新增、更新、刪除哪些項目
#   deploy/monitor-sync.sh import    # 以 Studio Core 為準，整份對齊到 Console（會先問一次）
#   deploy/monitor-sync.sh compare   # 唯讀：比對兩邊每個項目最近一次檢查的狀態
#
# import 前先在 Console 主機跑一次 deploy/backup-mongo.sh，要退回時才有東西可還原。
# 切換通知之後就不要再 import：那時以 Console 為準，再匯入會蓋掉同事在 Console 的修改。
# Studio Core 只讀不寫。資料庫密碼用容器自己的環境變數，不會印出來。
set -euo pipefail

SC_HOST=${SC_HOST:-ss-sit}
SC_MONGO=${SC_MONGO:-studio-core-mongodb}
CONSOLE_HOST=${CONSOLE_HOST:-ss-uat}
CONSOLE_MONGO=${CONSOLE_MONGO:-es-console-mongo-1}
MODE=${1:-}
case "$MODE" in plan | import | compare) ;; *) sed -n '2,11p' "$0"; exit 1 ;; esac

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# 測試時 HOST=local 直接用本機 docker
on() { local host=$1; shift; if [ "$host" = local ]; then bash -c "$*"; else ssh "$host" "$*"; fi; }
sc_mongosh() { on "$SC_HOST" "docker exec -i $SC_MONGO sh -c 'exec mongosh --quiet --norc \${MONGO_INITDB_ROOT_USERNAME:+-u \"\$MONGO_INITDB_ROOT_USERNAME\" -p \"\$MONGO_INITDB_ROOT_PASSWORD\" --authenticationDatabase admin} studio-core --file /dev/stdin'"; }
console_mongosh() { on "$CONSOLE_HOST" "docker exec -i $CONSOLE_MONGO mongosh --quiet --norc es_console --file /dev/stdin"; }

# 每個項目一份：關聯轉成字串，附上最近一次檢查（compare 用）
cat > "$TMP/export.js" <<'JS'
const str = v => (v ? String(v) : null)
const rows = db.monitoredsites.find().sort({ _id: 1 }).toArray().map((s) => {
  const l = db.healthchecklogs.find({ siteId: s._id }).sort({ checkedAt: -1 }).limit(1).toArray()[0]
  return {
    _id: String(s._id), name: s.name, url: s.url, enabled: s.enabled !== false, category: s.category || 'other',
    projectId: str(s.projectId), customerId: str(s.customerId), notes: s.notes || '', createdBy: str(s.createdBy),
    createdAt: s.createdAt || new Date(), updatedAt: s.updatedAt || new Date(),
    last: l ? { status: l.status, httpStatus: l.httpStatus || 0, error: l.error || '', checkedAt: l.checkedAt } : null,
  }
})
print('BEGIN' + JSON.stringify(rows))
JS
sc_mongosh < "$TMP/export.js" | sed -n 's/^BEGIN//p' > "$TMP/sites.json"
# 讀不到時絕對不能當成「Studio Core 沒有項目」而把 Console 清空
python3 - "$TMP/sites.json" <<'PY'
import json, sys
rows = json.load(open(sys.argv[1]))
if not rows: sys.exit('Studio Core 讀到 0 個監控項目，停止（怕誤刪 Console 的資料）')
print(f'Studio Core：{len(rows)} 個監控項目')
PY

{ printf 'const rows = '; cat "$TMP/sites.json"; printf ';\nconst MODE = "%s";\n' "$MODE"; cat <<'JS'
const FIELDS = ['name', 'url', 'enabled', 'category', 'projectId', 'customerId', 'notes']
const incoming = new Map(rows.map(r => [r._id, r]))
const current = new Map(db.monitoredsites.find().toArray().map(s => [String(s._id), s]))
const label = s => `${s.name}（${s.url}）`
if (MODE === 'compare') {
  let same = 0
  for (const r of rows.filter(r => r.enabled)) {
    const l = db.healthchecklogs.find({ siteId: ObjectId(r._id), source: 'scheduled' }).sort({ checkedAt: -1 }).limit(1).toArray()[0]
    const show = x => (x ? `${x.status} ${x.httpStatus || ''} ${x.error || ''}`.trim() + ` @${new Date(x.checkedAt).toISOString().slice(5, 16)}` : '沒有紀錄')
    if (l && r.last && l.status === r.last.status) { same++; continue }
    print(`不同  ${label(r)}\n      Studio Core：${show(r.last)}\n      Console：    ${show(l)}`)
  }
  print(`相同 ${same}／啟用中 ${rows.filter(r => r.enabled).length}（時間是 UTC）`)
}
else {
  const added = rows.filter(r => !current.has(r._id))
  const changed = rows.filter(r => current.has(r._id) && FIELDS.some(f => (current.get(r._id)[f] ?? null) !== (r[f] ?? null)))
  const removed = [...current.values()].filter(s => !incoming.has(String(s._id)))
  for (const [t, list] of [['新增', added], ['更新', changed], ['刪除', removed]]) for (const s of list) print(`${t}  ${label(s)}`)
  print(`新增 ${added.length}、更新 ${changed.length}、刪除 ${removed.length}、不變 ${rows.length - added.length - changed.length}`)
  if (MODE === 'import') {
    for (const r of rows) {
      const { _id, last, ...doc } = r
      db.monitoredsites.replaceOne({ _id: ObjectId(_id) }, { ...doc, createdAt: new Date(doc.createdAt), updatedAt: new Date(doc.updatedAt) }, { upsert: true })
    }
    const gone = removed.map(s => s._id)
    db.healthchecklogs.deleteMany({ siteId: { $in: gone } })
    db.monitoredsites.deleteMany({ _id: { $in: gone } })
    print(`完成。Console 現在有 ${db.monitoredsites.countDocuments()} 個監控項目`)
  }
}
JS
} > "$TMP/apply.js"

if [ "$MODE" = import ] && [ "${YES:-}" != 1 ]; then
  sed 's/^const MODE = "import"/const MODE = "plan"/' "$TMP/apply.js" | console_mongosh
  printf '以上會寫進 %s 的 Console。輸入 yes 繼續：' "$CONSOLE_HOST"
  read -r answer
  [ "$answer" = yes ] || { echo '已取消'; exit 1; }
fi
console_mongosh < "$TMP/apply.js"

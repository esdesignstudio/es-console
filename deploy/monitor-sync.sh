#!/usr/bin/env bash
# 網站監測從 Studio Core 搬到 Console 的切換工具（在本機跑，透過 ssh 連兩台主機）。
#
#   deploy/monitor-sync.sh plan      # 唯讀：列出匯入會新增、更新、刪除哪些項目
#   deploy/monitor-sync.sh import    # 以 Studio Core 為準，整份對齊到 Console（會先問一次）
#   deploy/monitor-sync.sh compare   # 唯讀：比對兩邊每個項目最近一次檢查的狀態
#   deploy/monitor-sync.sh history-plan  # 唯讀：列出會搬多少筆舊檢查紀錄
#   deploy/monitor-sync.sh history       # 把舊檢查紀錄搬到 Console，並把保留期限改成 1 年（會先問一次）
#
# import、history 前先在 Console 主機跑一次 deploy/backup-mongo.sh，要退回時才有東西可還原。
# 切換通知之後就不要再 import：那時以 Console 為準，再匯入會蓋掉同事在 Console 的修改。
# Studio Core 只讀不寫。資料庫密碼用容器自己的環境變數，不會印出來。
set -euo pipefail

SC_HOST=${SC_HOST:-ss-sit}
SC_MONGO=${SC_MONGO:-studio-core-mongodb}
CONSOLE_HOST=${CONSOLE_HOST:-ss-uat}
CONSOLE_MONGO=${CONSOLE_MONGO:-es-console-mongo-1}
MODE=${1:-}
case "$MODE" in plan | import | compare | history-plan | history) ;; *) sed -n '2,14p' "$0"; exit 1 ;; esac

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# 測試時 HOST=local 直接用本機 docker
on() { local host=$1; shift; if [ "$host" = local ]; then bash -c "$*"; else ssh "$host" "$*"; fi; }
sc_mongosh() { on "$SC_HOST" "docker exec -i $SC_MONGO sh -c 'exec mongosh --quiet --norc \${MONGO_INITDB_ROOT_USERNAME:+-u \"\$MONGO_INITDB_ROOT_USERNAME\" -p \"\$MONGO_INITDB_ROOT_PASSWORD\" --authenticationDatabase admin} studio-core --file /dev/stdin'"; }
console_mongosh() { on "$CONSOLE_HOST" "docker exec -i $CONSOLE_MONGO mongosh --quiet --norc es_console --file /dev/stdin"; }

if [ "$MODE" = history-plan ] || [ "$MODE" = history ]; then
  STAGING=healthchecklogs_sc_import
  # 只搬 Console 第一次排程檢查那一分鐘之前的，並行期間兩邊都有的不重複
  echo 'const f = db.healthchecklogs.find({ source: "scheduled" }).sort({ checkedAt: 1 }).limit(1).toArray()[0]
    const m = db.monitorimports.findOne({ _id: "studio-core-history" })
    const cut = m ? m.before : f && new Date(Math.floor(f.checkedAt / 60000) * 60000)
    print("BEGIN" + JSON.stringify({ before: cut || null, ids: db.monitoredsites.distinct("_id").map(String) }))' \
    | console_mongosh | sed -n 's/^BEGIN//p' > "$TMP/scope.json"
  python3 - "$TMP/scope.json" <<'PY'
import json, sys
s = json.load(open(sys.argv[1]))
if not s['ids'] or not s['before']: sys.exit('Console 還沒有監控項目或排程檢查紀錄，先 import 並等第一輪檢查')
PY
  { printf 'const scope = '; cat "$TMP/scope.json"; printf ';\nconst MODE = "%s";\n' "$MODE"; cat <<'JS'
const q = { siteId: { $in: scope.ids.map(i => ObjectId(i)) }, checkedAt: { $lt: new Date(scope.before) } }
const KEEP = ['siteId', 'url', 'checkedAt', 'status', 'httpStatus', 'responseMs', 'redirectCount', 'finalUrl', 'server', 'title', 'error']
if (MODE === 'history') db.healthchecklogs.find(q).forEach((l) => {
  const d = { _id: l._id, source: 'scheduled' }
  for (const k of KEEP) if (l[k] !== undefined && l[k] !== null) d[k] = l[k]
  print('ROW' + EJSON.stringify(d, { relaxed: false }))
})
const n = s => db.healthchecklogs.countDocuments({ ...q, ...s })
const edge = (d) => {
  const l = db.healthchecklogs.find(q).sort({ checkedAt: d }).limit(1).toArray()[0]
  return l ? l.checkedAt.toISOString().slice(0, 16) : '—'
}
print('COUNT' + n({}))
print(`INFO要搬 ${n({})} 筆（異常 ${n({ status: 'down' })}、警告 ${n({ status: 'warning' })}），${edge(1)} 到 ${edge(-1)}（UTC）；沒有對應監控項目而不搬 ${db.healthchecklogs.countDocuments({ checkedAt: q.checkedAt, siteId: { $nin: q.siteId.$in } })} 筆`)
JS
  } > "$TMP/history-export.js"
  if [ "$MODE" = history ] && [ "${YES:-}" != 1 ]; then
    sed 's/^const MODE = "history"/const MODE = "history-plan"/' "$TMP/history-export.js" | sc_mongosh | sed -n 's/^INFO//p'
    printf '以上會寫進 %s 的 Console，並把保留期限改成 1 年。輸入 yes 繼續：' "$CONSOLE_HOST"
    read -r answer
    [ "$answer" = yes ] || { echo '已取消'; exit 1; }
  fi
  sc_mongosh < "$TMP/history-export.js" > "$TMP/out"
  sed -n 's/^INFO//p' "$TMP/out"
  [ "$MODE" = history ] || exit 0
  sed -n 's/^ROW//p' "$TMP/out" > "$TMP/rows.json"
  want=$(sed -n 's/^COUNT//p' "$TMP/out"); got=$(wc -l < "$TMP/rows.json" | tr -d ' ')
  [ -n "$want" ] && [ "$want" -gt 0 ] && [ "$want" = "$got" ] || { echo "讀到 $got 筆，應該是 ${want:-?} 筆，停止（Console 沒有改動）"; exit 1; }
  # 先放暫存集合，筆數對了才併進正式的
  gzip -c "$TMP/rows.json" | on "$CONSOLE_HOST" "gunzip | docker exec -i $CONSOLE_MONGO mongoimport --quiet --db es_console --collection $STAGING --drop"
  { printf 'const want = %s, before = new Date(%s), S = "%s";\n' "$want" "$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["before"]))' "$TMP/scope.json")" "$STAGING"; cat <<'JS'
const staged = db[S].countDocuments()
if (staged !== want) { db[S].drop(); print(`暫存只有 ${staged} 筆，應該是 ${want} 筆，停止（正式紀錄沒有改動）`); quit(1) }
// 先延長期限再併入，不然超過 30 天的會馬上被刪
const YEAR = 60 * 60 * 24 * 365
db.runCommand({ collMod: 'healthchecklogs', index: { keyPattern: { checkedAt: 1 }, expireAfterSeconds: YEAR } })
const ttl = db.healthchecklogs.getIndexes().find(i => i.key.checkedAt === 1 && Object.keys(i.key).length === 1)?.expireAfterSeconds
if (ttl !== YEAR) { db[S].drop(); print(`保留期限沒有改成功（${ttl}），停止（正式紀錄沒有改動）`); quit(1) }
// 記住切點，之後重跑才不會因為搬來的紀錄而算出更早的切點
db.monitorimports.updateOne({ _id: 'studio-core-history' }, { $set: { before, at: new Date(), count: want } }, { upsert: true })
const old = db.healthchecklogs.countDocuments()
db[S].aggregate([{ $merge: { into: 'healthchecklogs', on: '_id', whenMatched: 'keepExisting', whenNotMatched: 'insert' } }])
db[S].drop()
const now = db.healthchecklogs.countDocuments()
print(`完成。新增 ${now - old} 筆，Console 現在有 ${now} 筆檢查紀錄，保留 ${ttl / 86400} 天`)
JS
  } | console_mongosh
  exit
fi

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

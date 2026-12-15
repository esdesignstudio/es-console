#!/usr/bin/env bash
# 在本機 build 映像、只把映像傳到 ss-uat，主機不 build。
#
# 為什麼：ss-uat 跟二十幾個客戶容器共用，4GB swap 平常就快滿；在主機上 build 會吃光記憶體、
# 卡在換頁，console 與同機的站台好幾分鐘回不了話（2026-12-15 部署時 nginx 回 504）。
#
# 用法（在 es-console 根目錄，工作目錄要是乾淨的，部署的就是目前的 HEAD）：
#   deploy/deploy.sh            # build → 傳映像 → 換容器 → 等 healthy
#   deploy/deploy.sh rollback   # 換回上一版映像（es-console-app:prev）
#
# 需要：本機 Docker（Apple 晶片會用 buildx 跨平台 build linux/amd64）、ssh 別名 ss-uat。
# 只動本專案：不 prune、不碰別的容器。主機的 .env 不會被覆蓋。
set -euo pipefail

HOST=${DEPLOY_HOST:-ss-uat}
DIR=/srv/esapp/es-console
IMAGE=es-console-app
COMPOSE="docker compose -p es-console"

remote_wait_healthy() {
  ssh "$HOST" "for i in \$(seq 1 60); do s=\$(docker inspect -f '{{.State.Health.Status}}' es-console-app-1 2>/dev/null); [ \"\$s\" = healthy ] && break; sleep 3; done; echo \"app: \$s\"; [ \"\$s\" = healthy ]"
}

if [ "${1:-}" = rollback ]; then
  ssh "$HOST" "set -e; cd $DIR; docker image inspect $IMAGE:prev >/dev/null; docker tag $IMAGE:prev $IMAGE:latest; $COMPOSE up -d --no-build app"
  remote_wait_healthy
  exit
fi

cd "$(dirname "$0")/.."
if [ -n "$(git status --porcelain)" ]; then
  echo "工作目錄有沒 commit 的改動，先 commit 再部署（部署的是 HEAD）。" >&2
  exit 1
fi
SHA=$(git rev-parse --short HEAD)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

echo "▶ build $IMAGE:$SHA（linux/amd64，本機）"
# 從 git archive build，跟主機原本的做法一樣只帶 commit 進去的檔案
git archive --format=tar HEAD | (mkdir "$TMP/src" && tar x -C "$TMP/src")
docker buildx build --platform linux/amd64 -t "$IMAGE:$SHA" --load "$TMP/src"

echo "▶ 傳映像到 $HOST"
docker save "$IMAGE:$SHA" | gzip -1 | ssh "$HOST" 'gunzip | nice -n 10 docker load'

echo "▶ 更新主機上的 compose 與部署檔（.env 保留）"
git archive --format=tar.gz HEAD | ssh "$HOST" "cd $DIR && tar xzf - --exclude=.env"

echo "▶ 換容器（舊版留成 $IMAGE:prev 可回滾）"
ssh "$HOST" "set -e; cd $DIR
  OLD_PREV=\$(docker image inspect -f '{{.Id}}' $IMAGE:prev 2>/dev/null || true)
  docker image inspect $IMAGE:latest >/dev/null 2>&1 && docker tag $IMAGE:latest $IMAGE:prev
  docker tag $IMAGE:$SHA $IMAGE:latest
  docker rmi $IMAGE:$SHA >/dev/null
  $COMPOSE up -d --no-build app
  # 再上一版的映像已經沒有標籤，刪掉免得越積越多（還有容器在用就會刪不掉，略過）
  [ -n \"\$OLD_PREV\" ] && docker rmi \"\$OLD_PREV\" >/dev/null 2>&1 || true"

if ! remote_wait_healthy; then
  echo "新版沒有變成 healthy。要換回上一版：deploy/deploy.sh rollback" >&2
  exit 1
fi
ssh "$HOST" "curl -s -o /dev/null -w '/healthz %{http_code}\n' http://127.0.0.1:9650/healthz"
echo "✔ 已部署 $SHA"

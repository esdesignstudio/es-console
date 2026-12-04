#!/bin/sh
# es-console 網頁轉 Figma：瀏覽器 sidecar 的網路層出口封鎖（ss-uat，sudo 由 Les 執行）。
# 頁面層的 SSRF 檢查擋不住 Chromium 內的 Worker WebSocket 與 DNS rebinding，所以 sidecar 不准連內網、本機、
# link-local（含雲端 metadata）與 docker 各網段；只放行上游 DNS 與自己的 subnet（app 連進來的回應）。
# 照 studio-core 在 ss-sit 用的腳本改的（2026-10-27），subnet 換成 es-console 的。
#
# 安裝（一次）：
#   sudo install -m 755 deploy/browser-egress.sh /usr/local/sbin/es-console-browser-egress.sh
#   sudo install -m 644 deploy/es-console-browser-egress.service /etc/systemd/system/
#   sudo systemctl daemon-reload && sudo systemctl enable --now es-console-browser-egress.service
# 重跑腳本會先清空自己的 chain，可重複執行。不要用 iptables-persistent 存檔（會連 Docker 自己的規則一起存）。
set -e
SRC=172.31.251.10          # browser 容器固定 IP（docker-compose.yml 的 ipv4_address）
SUBNET=172.31.251.0/24     # es-console-browser-net
RESOLVER=192.168.50.1      # ss-uat 容器的上游 DNS（/run/systemd/resolve/resolv.conf，2026-12-04 確認）
iptables -N ESC_BROWSER_FWD 2>/dev/null || iptables -F ESC_BROWSER_FWD
iptables -A ESC_BROWSER_FWD -d $SUBNET -j RETURN
iptables -A ESC_BROWSER_FWD -d $RESOLVER -p udp --dport 53 -j RETURN
iptables -A ESC_BROWSER_FWD -d $RESOLVER -p tcp --dport 53 -j RETURN
for NET in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8 169.254.0.0/16 100.64.0.0/10; do
  iptables -A ESC_BROWSER_FWD -d $NET -j DROP
done
iptables -C DOCKER-USER -s $SRC -j ESC_BROWSER_FWD 2>/dev/null || iptables -I DOCKER-USER -s $SRC -j ESC_BROWSER_FWD
# DOCKER-USER 只過濾轉送流量；連 host 自己的位址（含公網 IP）走 INPUT
iptables -N ESC_BROWSER_IN 2>/dev/null || iptables -F ESC_BROWSER_IN
iptables -A ESC_BROWSER_IN -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
iptables -A ESC_BROWSER_IN -j DROP
iptables -C INPUT -s $SRC -j ESC_BROWSER_IN 2>/dev/null || iptables -I INPUT -s $SRC -j ESC_BROWSER_IN

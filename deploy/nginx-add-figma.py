#!/usr/bin/env python3
"""console.e-s.tw 的 nginx 加上網頁轉 Figma 需要的設定（ss-uat，sudo 由 Les 執行一次；可重複執行）。

  sudo python3 deploy/nginx-add-figma.py

做三件事（已經有就跳過）：
  1. 檔案最上面加兩個 limit_req_zone（外掛 API 限流）
  2. 443 server 的 `location / {` 前面加 /api/figma-plugin/ 的兩個 location：對外開放（不套 IP 白名單），
     每個請求由 app 驗 Bearer 外掛 token
  3. `location /` 的 `deny all;` 後面加 client_max_body_size 101m（上傳 HTML 一次最多 100MB；仍只限白名單）
先備份成 .bak-figma，`nginx -t` 失敗就還原；成功才 reload。白名單 IP 不動、也不會印出來。
"""
import shutil, subprocess, sys

CONF = '/etc/nginx/sites-available/console.e-s.tw'
ZONES = """# es-console：Figma 外掛 API 限流（一般請求 50 次/秒，換 token 每分鐘 10 次）
limit_req_zone $binary_remote_addr zone=console_figma_plugin:10m rate=50r/s;
limit_req_zone $binary_remote_addr zone=console_figma_exchange:10m rate=10r/m;
"""
PLUGIN = """    # es-console：Figma 外掛 API，從使用者電腦上的 Figma 呼叫（在家也能用），不套 IP 白名單；app 驗 Bearer 外掛 token
    location = /api/figma-plugin/exchange {
        limit_req zone=console_figma_exchange burst=5 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9650;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
    location /api/figma-plugin/ {
        limit_req zone=console_figma_plugin burst=300 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9650;
        proxy_read_timeout 60s;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

"""
BODY = "\n        client_max_body_size 101m;   # es-console：網頁轉 Figma 上傳 HTML（一次最多 100MB）"

s = open(CONF).read()
orig = s
if 'zone=console_figma_plugin' not in s:
    s = ZONES + '\n' + s
if 'location /api/figma-plugin/' not in s:
    i = s.find('    location / {')
    if i < 0 or 'listen 443' not in s:
        sys.exit('找不到 443 server 的 `location / {`，請手動改（見 deploy/nginx-console.conf）')
    s = s[:i] + PLUGIN + s[i:]
if 'client_max_body_size 101m' not in s:
    j = s.find('deny all;', s.find('    location / {'))
    if j < 0:
        sys.exit('location / 裡找不到 deny all;，請手動改')
    j += len('deny all;')
    s = s[:j] + BODY + s[j:]
if s == orig:
    print('已經是最新設定，不用改'); sys.exit(0)

shutil.copy2(CONF, CONF + '.bak-figma')
open(CONF, 'w').write(s)
t = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
if t.returncode != 0:
    shutil.copy2(CONF + '.bak-figma', CONF)
    sys.exit('nginx -t 失敗，已還原：\n' + t.stderr)
subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
print('已更新並 reload nginx（備份：' + CONF + '.bak-figma）')

#!/usr/bin/env python3
"""console.e-s.tw 的 nginx 加上臘腸狗 MCP 需要的設定（ss-uat，sudo 由 Les 執行一次；可重複執行）。

  sudo python3 deploy/nginx-add-dcsn.py

做兩件事（已經有就跳過）：
  1. 檔案最上面加三個 limit_req_zone（console_mcp、console_oauth_token、console_oauth_register）
  2. 443 server 的 `location / {` 前面加：
     - 對外開放：/mcp、/.well-known/oauth-*、/oauth/token、/oauth/register（app 驗 token，nginx 限流）
     - 上傳區 /api/dcsn/drops：仍只限白名單，allow 規則從現有 `location /` 照抄，body 上限 201m
/oauth/authorize、/dcsn/*、/api/dcsn/* 其他路徑不加，繼續走 `location /` 的白名單。
先備份成 .bak-dcsn，`nginx -t` 失敗就還原；成功才 reload。白名單 IP 不動、也不會印出來。
"""
import re, shutil, subprocess, sys

CONF = '/etc/nginx/sites-available/console.e-s.tw'
ZONES = """# es-console：臘腸狗 MCP 限流（/mcp 每個 IP 20 次/秒；換 token 每分鐘 30 次；動態註冊每分鐘 5 次）
limit_req_zone $binary_remote_addr zone=console_mcp:10m rate=20r/s;
limit_req_zone $binary_remote_addr zone=console_oauth_token:10m rate=30r/m;
limit_req_zone $binary_remote_addr zone=console_oauth_register:10m rate=5r/m;
"""
PROXY = """        proxy_pass http://127.0.0.1:9650;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
"""
PUBLIC = """    # es-console：臘腸狗 MCP，claude.ai 從雲端連進來，不套 IP 白名單；每個請求由 app 驗 token
    location = /mcp {
        limit_req zone=console_mcp burst=40 nodelay;
        limit_req_status 429;
        client_max_body_size 10m;
        proxy_read_timeout 120s;
""" + PROXY + """    }
    location ^~ /.well-known/oauth- {
        limit_req zone=console_mcp burst=40 nodelay;
        limit_req_status 429;
        proxy_read_timeout 30s;
""" + PROXY + """    }
    location = /oauth/token {
        limit_req zone=console_oauth_token burst=10 nodelay;
        limit_req_status 429;
        proxy_read_timeout 30s;
""" + PROXY + """    }
    location = /oauth/register {
        limit_req zone=console_oauth_register burst=3 nodelay;
        limit_req_status 429;
        proxy_read_timeout 30s;
""" + PROXY + """    }
    # /oauth/authorize（授權頁）刻意不開放，繼續走 location / 的白名單。

"""

s = open(CONF).read()
orig = s
if 'zone=console_mcp' not in s:
    s = ZONES + '\n' + s
if 'location = /mcp' not in s:
    i = s.find('    location / {')
    if 'listen 443' not in s or i < 0:
        sys.exit('找不到 443 server 的 `location / {`，請手動改（見 deploy/nginx-console.conf）')
    # 從 location / 照抄 allow/deny（白名單 IP 不寫進 repo）
    block = s[i:s.find('}', i)]
    rules = re.findall(r'^\s*(?:allow|deny)\s+[^;]+;', block, re.M)
    if not rules or not rules[-1].strip().startswith('deny'):
        sys.exit('location / 裡找不到 allow/deny 白名單，請手動改')
    drops = ('    # es-console：臘腸狗上傳區，仍只限白名單；一次最多 10 檔 × 20MB\n'
             '    location = /api/dcsn/drops {\n'
             + ''.join('        ' + r.strip() + '\n' for r in rules)
             + '        client_max_body_size 201m;\n'
             + '        proxy_read_timeout 120s;\n'
             + PROXY + '    }\n\n')
    s = s[:i] + PUBLIC + drops + s[i:]
if s == orig:
    print('已經是最新設定，不用改'); sys.exit(0)

shutil.copy2(CONF, CONF + '.bak-dcsn')
open(CONF, 'w').write(s)
t = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
if t.returncode != 0:
    shutil.copy2(CONF + '.bak-dcsn', CONF)
    sys.exit('nginx -t 失敗，已還原：\n' + t.stderr)
subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
print('已更新並 reload nginx（備份：' + CONF + '.bak-dcsn）')

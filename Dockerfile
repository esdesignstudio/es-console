# es-console 正式映像：deps（node_modules）→ build（.output）→ runtime（只帶 .output）。
ARG NODE_VERSION=24

# ─── deps ──────────────────────────────────────────────
FROM node:${NODE_VERSION}-alpine AS deps
ENV CI=1 NUXT_TELEMETRY_DISABLED=1
# 用 corepack 取 package.json 的 packageManager 指定的 pnpm 版本
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
# --ignore-scripts：postinstall 的 `nuxt prepare` 需要原始碼，build 階段的 `nuxt build` 會自己 prepare。
RUN pnpm install --frozen-lockfile --ignore-scripts

# ─── build ─────────────────────────────────────────────
FROM node:${NODE_VERSION}-alpine AS build
ENV CI=1 NUXT_TELEMETRY_DISABLED=1 NODE_ENV=production
RUN corepack enable
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm build

# ─── runtime ───────────────────────────────────────────
FROM node:${NODE_VERSION}-alpine AS runtime
RUN apk add --no-cache tini
WORKDIR /app
COPY --from=build --chown=node:node /app/.output ./.output
# 網頁轉 Figma 的擷取檔目錄（compose 掛 named volume；先建好並交給 node，新 volume 才會是 node 可寫）
RUN mkdir -p /app/uploads && chown node:node /app/uploads
ENV NODE_ENV=production \
    NITRO_HOST=0.0.0.0 \
    NITRO_PORT=3000 \
    NUXT_TELEMETRY_DISABLED=1 \
    TZ=Asia/Taipei
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz | grep -qx ok || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", ".output/server/index.mjs"]

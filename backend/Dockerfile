# MeetMind 后端镜像
#
# 三个阶段：
#   deps    只装依赖，供 migrate 服务复用（含 prisma CLI）
#   builder 生成 Prisma Client 并编译 TypeScript
#   runtime 只带运行期产物，非 root 运行
#
# 基础镜像可用构建参数替换为国内源：
#   docker build --build-arg NODE_IMAGE=docker.m.daocloud.io/library/node:24-alpine .
ARG NODE_IMAGE=node:24-alpine

# ---------- 依赖 ----------
FROM ${NODE_IMAGE} AS deps

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma
COPY prisma7.config.ts ./

# 官方源在国内经常几十分钟拉不完（2026-11-04 实测卡了 59 分钟，
# 把 2C2G 的机器拖到 SSH 都连不上）。用 --registry 写在命令里，
# 不改全局 .npmrc，缓存失效条件也更明确。
RUN npm ci --registry=https://registry.npmmirror.com

# ---------- 构建 ----------
FROM deps AS builder

COPY tsconfig*.json nest-cli.json ./
COPY src ./src

# prisma generate 只需 schema，不需要真实连库；
# 但 prisma7.config.ts 通过 env() 读取 DATABASE_URL，缺失会直接报错，
# 因此这里给一个构建期占位串（不会跨阶段传递到 runtime）。
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build?schema=public"

RUN npx prisma generate --config prisma7.config.ts && npm run build

# 裁掉 devDependencies，运行期只留生产依赖
RUN npm prune --omit=dev

# ---------- 运行 ----------
FROM ${NODE_IMAGE} AS runtime

WORKDIR /app

ENV TZ=Asia/Shanghai
ENV NODE_ENV=production
EXPOSE 3000

# wget 用于容器健康检查。
#
# Alpine 官方源（dl-cdn.alpinelinux.org）在国内多数云主机上不可达，
# 直接 apk add 会挂在网络超时上，构建卡死在 runtime 阶段。
# 先切到腾讯云镜像源；海外环境可删掉这段 sed 换回官方源。
RUN sed -i s@dl-cdn.alpinelinux.org@mirrors.cloud.tencent.com@g /etc/apk/repositories \
    && apk add --no-cache tzdata wget ffmpeg

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma7.config.ts ./
COPY scripts/check-recording.mjs ./scripts/check-recording.mjs

RUN mkdir -p /app/uploads \
    && addgroup -S app && adduser -S app -G app \
    && chown -R app:app /app

USER app

# 迁移不在启动命令里执行：由 compose 的 migrate 服务先跑完，
# 避免多副本同时迁移，也让 runtime 镜像不需要 prisma CLI。
#
# 入口用 cluster.js 而不是 main.js：APP_WORKERS>1 时它会 fork 多个 worker
# （2 核机器能吃满两个核）；默认 1，行为与直接跑 main.js 完全一致。
CMD ["node", "dist/cluster.js"]

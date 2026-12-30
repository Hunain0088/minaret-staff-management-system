# Cloud version: website and API in one container. Used by Railway (railway.json) and Render (render.yaml). For a server inside the school see docs/INSTALLATION.md.
FROM node:22-alpine3.23 AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend ./
RUN npm run build && rm -f dist/connect.*

FROM node:22-alpine3.23 AS api
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY backend/prisma.config.ts backend/tsconfig.json backend/tsconfig.build.json ./
COPY backend/prisma ./prisma
COPY backend/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine3.23
# The backup programs may be newer than the database, never older.
RUN apk add --no-cache postgresql18-client ca-certificates su-exec tini tzdata
ENV NODE_ENV=production NODE_OPTIONS="--enable-source-maps --max-old-space-size=180"
WORKDIR /app
COPY --from=api /app/node_modules ./node_modules
COPY --from=api /app/dist ./dist
COPY --from=api /app/prisma ./prisma
COPY backend/assets ./assets
COPY backend/package.json backend/prisma.config.ts ./
COPY --from=web /web/dist ./web
COPY --chmod=755 backend/start-cloud.sh ./start-cloud.sh
EXPOSE 10000
# Starts as root only to hand over the storage folder; the program itself runs as the user "node".
ENTRYPOINT ["/sbin/tini", "--", "/app/start-cloud.sh"]
CMD ["node", "dist/cloud/main.js"]

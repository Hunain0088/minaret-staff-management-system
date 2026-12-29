FROM node:22-alpine3.23 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginx:1.28-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY nginx/msms-proxy.inc /etc/nginx/conf.d/msms-proxy.inc
COPY --chmod=755 nginx/25-ipv6.sh /docker-entrypoint.d/25-ipv6.sh
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -q --no-check-certificate -O /dev/null https://127.0.0.1/theme.js || exit 1

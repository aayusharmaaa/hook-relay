# One Dockerfile, three targets: `server` (api, worker, receiver), `web-build`, `web`.

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/receiver/package.json apps/receiver/
COPY apps/web/package.json apps/web/
# --ignore-scripts skips mongodb-memory-server's binary download, which only tests need.
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM deps AS server
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/worker ./apps/worker
COPY apps/receiver ./apps/receiver
ENV NODE_ENV=production
USER node
# The command is set per service in docker-compose.yml.

FROM deps AS web-build
ARG VITE_API_URL=http://localhost:3001
ARG VITE_RECEIVER_URL=http://localhost:4000
ARG VITE_RECEIVER_INTERNAL_URL=http://receiver:4000
ENV VITE_API_URL=$VITE_API_URL VITE_RECEIVER_URL=$VITE_RECEIVER_URL VITE_RECEIVER_INTERNAL_URL=$VITE_RECEIVER_INTERNAL_URL
COPY tsconfig.base.json ./
COPY apps/web ./apps/web
RUN npm run build -w @hookrelay/web

FROM nginx:1.27-alpine AS web
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/apps/web/dist /usr/share/nginx/html

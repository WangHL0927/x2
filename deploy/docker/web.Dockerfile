FROM node:26-bookworm-slim AS build
WORKDIR /app/console

COPY console/ ./
RUN npm ci && npm run build

FROM nginx:1.30.8-alpine
COPY --from=build /app/console/dist/ /usr/share/nginx/html/
COPY deploy/docker/nginx.conf /etc/nginx/conf.d/default.conf

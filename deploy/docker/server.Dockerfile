FROM node:26-bookworm-slim
WORKDIR /app/server

COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server/ ./

USER node
ENV HOST=0.0.0.0 PORT=18787
CMD ["sh", "-c", "node src/shared/migrate.ts && exec node src/main.ts"]

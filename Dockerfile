FROM node:22-bookworm-slim AS client
WORKDIR /src
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY --from=client /src/dist ./public
ENV PORT=8080
ENV STATIC_DIR=/app/public
ENV DATABASE_WRITE_URL=postgres://directory:directory@postgres-primary:5432/directory
ENV DATABASE_READ_URL=postgres://directory:directory@postgres-replica:5432/directory
ENV REDIS_URL=redis://redis:6379
EXPOSE 8080
CMD ["node", "src/index.js"]

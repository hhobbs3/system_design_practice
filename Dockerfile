FROM node:22-bookworm-slim AS client
WORKDIR /src
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# Origin image: the built JS, CSS, and images. nginx.conf is the TTL and CORS.
FROM nginx:1.27-alpine AS origin
COPY origin/nginx.conf /etc/nginx/nginx.conf
RUN sed -i 's/\r$//' /etc/nginx/nginx.conf
COPY --from=client /src/dist/assets /usr/share/nginx/html/assets
COPY --from=client /src/dist/images /usr/share/nginx/html/images
RUN mkdir -p /usr/share/nginx/html/images/photos \
    && chown nginx:nginx /usr/share/nginx/html/images/photos

FROM node:22-bookworm-slim AS web
WORKDIR /app
ENV NODE_ENV=production
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY --from=client /src/dist/index.html /src/dist/favicon.svg ./public/
ENV PORT=8080
ENV STATIC_DIR=/app/public
ENV DATABASE_WRITE_URL=postgres://directory:directory@postgres-primary:5432/directory
ENV DATABASE_READ_URL=postgres://directory:directory@postgres-replica:5432/directory
ENV REDIS_URL=redis://redis:6379
ENV SESSION_STORE=redis
EXPOSE 8080
CMD ["node", "src/index.js"]

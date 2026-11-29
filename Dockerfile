# DM Gallery - production container
FROM node:22-bookworm-slim

LABEL org.opencontainers.image.title="DM Gallery" \
      org.opencontainers.image.description="Private, login-only tag gallery" \
      org.opencontainers.image.version="1.2.0"

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4173 \
    GALLERY_ROOT=/data/library \
    GALLERY_DATA_DIR=/data/app

WORKDIR /app

# Install production dependencies first for better layer caching.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js reset-password.mjs ./
COPY lib ./lib
COPY public ./public
COPY README.md PORTAINER.md ./
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /data/app /data/library

EXPOSE 4173
VOLUME ["/data"]

# /login is public even before setup, so it is a valid readiness check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4173/login').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "server.js"]

# Multi-stage production Dockerfile for NovaCart Digital India Platform
FROM node:24-alpine AS base
WORKDIR /app
ENV NODE_ENV=production

# Copy only application runtime files (zero external dependencies)
COPY package.json ./
COPY src ./src
COPY public ./public

RUN addgroup -S novacart && adduser -S novacart -G novacart \
    && mkdir -p /app/data && chown -R novacart:novacart /app

USER novacart
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]

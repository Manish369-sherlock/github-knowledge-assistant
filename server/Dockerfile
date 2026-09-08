# syntax=docker/dockerfile:1
# ----------------------------------------------------
# Stage 1: Build TypeScript Application
# ----------------------------------------------------
FROM node:20-bookworm-slim AS builder

WORKDIR /app

# Install all dependencies (including devDependencies for TypeScript compiler)
COPY package*.json ./
RUN npm ci

# Copy TypeScript config and source code
COPY tsconfig.json ./
COPY src ./src

# Build compiled JavaScript into dist/
RUN npm run build

# ----------------------------------------------------
# Stage 2: Production Minimal Runtime
# ----------------------------------------------------
FROM node:20-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    PORT=4000

# Install production-only dependencies
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy compiled files from builder
COPY --from=builder /app/dist ./dist

# Create storage directory for vector store partitions and grant non-root permissions
RUN mkdir -p /app/data && chown -R node:node /app

# Run as non-root user for security compliance
USER node

# Default port for API
EXPOSE 4000

# Declare persistent storage mount point for vector partitions
VOLUME ["/app/data"]

# Lightweight container healthcheck using Node 20 built-in fetch
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:4000/api/health').then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))"

# Start Express server
CMD ["node", "dist/server.js"]

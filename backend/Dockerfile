FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Playwright's bundled Chromium needs glibc + a set of system libs that
# Alpine (musl) doesn't have -- this is why the runner stage moved off
# Alpine, unlike the builder stage above (which only compiles TypeScript
# and never launches a browser). --with-deps installs both the browser
# binary and its OS-level dependencies in one pass.
RUN npx playwright install --with-deps chromium
COPY --from=builder /app/dist ./dist
EXPOSE 4000
CMD ["node", "dist/index.js"]

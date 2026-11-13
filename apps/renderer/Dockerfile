# Isolated Chromium for HTML designs. Must match playwright-core in package.json
# exactly: Playwright's client and server refuse mismatched versions.
FROM mcr.microsoft.com/playwright:v1.62.1-noble

WORKDIR /app
# Only the renderer itself: nothing of the app (source, .env, uploads) goes in.
COPY package.json flags.mjs server.mjs ./
# No lockfile here (the repo is pnpm); versions are pinned exactly in package.json.
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

USER pwuser
ENV NODE_ENV=production
EXPOSE 3100
CMD ["node", "server.mjs"]

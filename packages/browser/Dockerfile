FROM node:24.22.1-trixie-slim@sha256:89c5244bc22a9bc3287d89ebc7e49b9cb5bb84cd40e6175ac3421d5a9f68b95a
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl fonts-liberation fonts-noto-cjk fonts-noto-color-emoji libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0t64 libgtk-3-0t64 libnspr4 libnss3 libnss3-tools libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 libxshmfence1 patch && rm -rf /var/lib/apt/lists/*
ARG BROWSE_URL=https://executor.sh/browse/releases/0.2.7/executor-browse-linux.tar.gz
ARG BROWSE_SHA256=d1682c8eb3ebdf08e94dbff214df8741c6e948ff625361ad7f5caff7688cf2a6
RUN curl --proto '=https' --proto-redir '=https' -fsSL "$BROWSE_URL" -o /tmp/browse.tgz \
  && echo "$BROWSE_SHA256  /tmp/browse.tgz" | sha256sum -c - \
  && mkdir /opt/browse && tar xzf /tmp/browse.tgz --strip-components=1 --no-same-owner -C /opt/browse && rm /tmp/browse.tgz \
  && chown root:root /opt/browse/chrome-sandbox && chmod 4755 /opt/browse/chrome-sandbox
WORKDIR /srv/browser
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
# external: npm does not apply Bun's patchedDependencies, and src/http-cache.ts needs this one.
COPY patches ./patches
RUN patch -p1 --batch --forward --fuzz=0 -d node_modules/playwright-core < patches/playwright-core@1.63.0.patch \
  && grep -q _interceptionCacheDisabled node_modules/playwright-core/lib/coreBundle.js
COPY src ./src
ENV EXECUTOR_BROWSE_BIN=/opt/browse/executor-browse PORT=8080 BROWSER_CONTAINER=1
EXPOSE 8080
RUN install -d -m 0700 -o node -g node /srv/browser/state
USER node
CMD ["node","src/main.ts"]

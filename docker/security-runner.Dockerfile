FROM node:24-bookworm-slim

# Build as pinory-security-runner:local, then save the image in Settings > Permissions.
# Install Linux dependencies in the image instead of binding Windows node_modules.
WORKDIR /pinory
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 chromium tigervnc-standalone-server tigervnc-common xfwm4 xfce4-settings xfdesktop4 xfce4-panel dbus-x11 xauth x11-utils x11-xserver-utils x11-xkb-utils fonts-dejavu-core fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-lock.yaml .npmrc ./
COPY patches ./patches
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate \
    && pnpm install --prod --frozen-lockfile --ignore-scripts \
    && mkdir -p /workspace /pinory/runtime \
    && chmod 1777 /workspace \
    && groupadd --gid 65532 pinory \
    && useradd --uid 65532 --gid 65532 --home-dir /tmp --no-create-home pinory
USER 65532:65532
WORKDIR /workspace

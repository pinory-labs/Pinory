FROM node:22-bookworm-slim AS pinory-dependencies

WORKDIR /pinory
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY scripts/pnpm.mjs ./scripts/pnpm.mjs
RUN node scripts/pnpm.mjs install --prod --frozen-lockfile --ignore-scripts

FROM debian:bookworm-slim

# Build as pinory-security-runner:local, then save the image in Settings > Permissions.
# Keep the image limited to system libraries and Pinory's own JavaScript dependencies.
WORKDIR /pinory
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libatomic1 chromium tigervnc-standalone-server tigervnc-common xfwm4 xfce4-settings xfdesktop4 xfce4-panel dbus-x11 xauth x11-utils x11-xserver-utils x11-xkb-utils fonts-dejavu-core fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/* \
    # Chromium's Debian dependencies may install a system python helper. The
    # extension Python runtime still comes from Pinory's external runtime
    # mount; do not fail the sandbox image build over a package dependency.
COPY --from=pinory-dependencies /pinory/node_modules ./node_modules
RUN mkdir -p /workspace /pinory/runtime /pinory/worker \
    && chmod 1777 /workspace \
    && groupadd --gid 65532 pinory \
    && useradd --uid 65532 --gid 65532 --home-dir /tmp --no-create-home pinory
USER 65532:65532
WORKDIR /workspace

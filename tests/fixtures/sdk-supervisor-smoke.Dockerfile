FROM docker.m.daocloud.io/library/node:22-bookworm-slim

LABEL io.pinory.supervisor="5"
WORKDIR /pinory

# The SDK's own MCP server dependency belongs to the Runner image; the test
# extension's direct zod dependency is installed from its package lock.
RUN npm install --no-save --omit=dev --ignore-scripts --no-audit --no-fund @modelcontextprotocol/server@2.3.1 zod@4.3.6
RUN apt-get update && apt-get install -y --no-install-recommends bash bubblewrap util-linux rclone fuse3 && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /workspace /pinory/runtime /pinory/worker /pinory/data /pinory/packages /pinory/shared /pinory/global-agent /pinory/system /pinory/resources /pinory/docs /pinory/global-skills /pinory/extension-runtime /pinory/sdk /pinory/userdata && chmod 1777 /workspace

WORKDIR /workspace

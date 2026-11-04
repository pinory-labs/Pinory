FROM docker.m.daocloud.io/library/node:22-bookworm-slim

LABEL io.pinory.supervisor="4"

RUN apt-get update \
    && apt-get install -y --no-install-recommends bash bubblewrap util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /workspace /pinory/runtime /pinory/worker /pinory/data /pinory/packages \
      /pinory/shared /pinory/global-agent /pinory/system /pinory/resources /pinory/docs \
      /pinory/global-skills /pinory/extension-runtime /pinory/sdk /pinory/userdata \
    && chmod 1777 /workspace

WORKDIR /workspace

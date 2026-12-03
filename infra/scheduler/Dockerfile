FROM node:24-bookworm-slim
ARG PANDA_RELEASE_SHA=unknown
ENV PANDA_RELEASE_SHA=${PANDA_RELEASE_SHA}
WORKDIR /opt/panda-scheduler
COPY jobs.json recovery-jobs.json schedule.mjs runner.mjs status.mjs diagnostics.mjs control.mjs health.mjs ./
RUN mkdir -m 0700 /state && chown node:node /state
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node","health.mjs"]
CMD ["node", "runner.mjs"]

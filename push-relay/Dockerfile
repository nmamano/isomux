# The notification relay (push-relay/README.md). Build it from the repository root.
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d
WORKDIR /app
COPY shared/web-push.ts ./shared/web-push.ts
COPY push-relay ./push-relay
USER bun
EXPOSE 8080
# Any answer will do. Not /health: that one asks Apple and Google.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:8080/').then(() => process.exit(0), () => process.exit(1))"]
CMD ["bun", "push-relay/main.ts", "/config/config.json"]

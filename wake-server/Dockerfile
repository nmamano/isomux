# The wake-up server for iPhone notifications (README.md). No packages.
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d
WORKDIR /app
COPY wake-server/server.ts wake-server/wake.ts wake-server/address.ts wake-server/limits.ts wake-server/apple.ts ./wake-server/
USER bun
EXPOSE 3000 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:3001').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["bun", "wake-server/server.ts", "/keys", "0.0.0.0:3000", "0.0.0.0:3001"]

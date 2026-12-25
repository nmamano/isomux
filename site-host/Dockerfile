# isomux.com, self-hosted: site/ served by site-host/server.ts. Built by
# .github/workflows/site-image.yml after `bun run build:demo`,
# `bun run build:docs` and site-host/version-assets.ts; this image never builds
# the site.
# Run: docker run --rm --read-only --cap-drop ALL -p 127.0.0.1:3000:3000 \
#        --env-file <root-only file with ANTHROPIC_API_KEY, DISCORD_WEBHOOK_URL> isomux-site
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d
WORKDIR /app
COPY node_modules/path-to-regexp-6 ./node_modules/path-to-regexp-6
COPY node_modules/highlight.js ./node_modules/highlight.js
COPY site-routes.json middleware.ts ./
COPY api ./api
COPY site-host/server.ts ./site-host/server.ts
COPY site-host/blog.ts ./site-host/blog.ts
COPY site-host/deploy/egress-proxy.ts ./site-host/deploy/egress-proxy.ts
COPY site ./site
USER bun
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:3000/robots.txt').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["bun", "site-host/server.ts"]

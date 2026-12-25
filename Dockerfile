# Tripwire's live API and the analysts' desk (PRD P6). How to run them is in docs/running.md.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/engine/package.json packages/engine/
COPY packages/dashboard/package.json packages/dashboard/
RUN npm ci
COPY packages packages
RUN npm run build && npm run build -w @tripwire/engine

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/engine/package.json packages/engine/
COPY packages/dashboard/package.json packages/dashboard/
RUN npm ci --omit=dev -w @tripwire/engine && npm cache clean --force
COPY --from=build /app/packages/engine/dist packages/engine/dist
COPY --from=build /app/packages/dashboard/dist packages/dashboard/dist
# From inside a container, "this computer only" is nobody. Who reaches it is up to the ports that are published.
ENV TRIPWIRE_HOST=0.0.0.0
USER node
EXPOSE 8788 8789
HEALTHCHECK --interval=10s --timeout=3s --start-period=60s --start-interval=1s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8788/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Not npm start: npm wouldn't pass on the signal to stop.
CMD ["node", "packages/engine/dist/live/serve.js"]

FROM node:24-bookworm-slim AS build
ENV NEXT_TELEMETRY_DISABLED=1 HTMART_STANDALONE=1
WORKDIR /src/web
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN mkdir -p public && npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=8080
WORKDIR /app/cloud
COPY cloud/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY cloud/*.mjs ./
COPY cloud/schema.sql ./
COPY poc/ /app/poc/
COPY --from=build /src/web/.next/standalone /app/web/
COPY --from=build /src/web/.next/static /app/web/.next/static/
COPY --from=build --chown=node:node /src/web/public /app/web/public/
USER node
CMD ["node","start.mjs"]

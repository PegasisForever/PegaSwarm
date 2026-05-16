FROM node:24-bookworm-slim AS builder

WORKDIR /app

RUN corepack enable

COPY . .

RUN yarn install --immutable
RUN yarn build

FROM node:24-bookworm-slim AS runtime

WORKDIR /app

COPY --from=builder /app/apps/backend/.output /app/apps/backend/.output

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

HEALTHCHECK --interval=1s --timeout=1s --start-period=1s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/trpc/hello').then(r => { if (!r.ok) throw new Error('HTTP '+r.status) })"

CMD ["node", "/app/apps/backend/.output/server/index.mjs"]

FROM node:24-alpine AS base
WORKDIR /app
RUN corepack enable

FROM base AS deps
COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn ./.yarn
COPY apps/backend/package.json apps/backend/
COPY packages/contracts/package.json packages/contracts/
RUN yarn workspaces focus @pegaswarm/backend @pegaswarm/contracts

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/backend/node_modules ./apps/backend/node_modules
COPY --from=deps /app/packages/contracts/node_modules ./packages/contracts/node_modules
COPY package.json yarn.lock tsconfig.base.json ./
COPY packages/contracts ./packages/contracts
COPY apps/backend ./apps/backend
WORKDIR /app/apps/backend
RUN yarn prisma generate
RUN yarn build

FROM node:24-alpine AS runner
WORKDIR /app/apps/backend
ENV NODE_ENV=production
COPY --from=build /app/apps/backend/.output ./.output
COPY --from=build /app/apps/backend/package.json ./
# Prisma CLI + engines + schema for `prisma migrate deploy` at startup.
# Prisma is hoisted to the workspace-root node_modules under yarn nodeLinker.
COPY --from=build /app/apps/backend/prisma ./prisma
COPY --from=build /app/node_modules/prisma /app/node_modules/prisma
COPY --from=build /app/node_modules/@prisma /app/node_modules/@prisma
EXPOSE 3000 3001
CMD ["sh", "-c", "node /app/node_modules/prisma/build/index.js migrate deploy && exec node .output/server/index.mjs"]

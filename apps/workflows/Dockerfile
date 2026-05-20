FROM node:24-alpine AS base
WORKDIR /app
RUN corepack enable

FROM base AS deps
COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn ./.yarn
COPY apps/workflows/package.json apps/workflows/
COPY packages/contracts/package.json packages/contracts/
RUN yarn workspaces focus @pegaswarm/workflows @pegaswarm/contracts

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/workflows/node_modules ./apps/workflows/node_modules
COPY --from=deps /app/packages/contracts/node_modules ./packages/contracts/node_modules
COPY package.json yarn.lock tsconfig.base.json ./
COPY packages/contracts ./packages/contracts
COPY apps/workflows ./apps/workflows
WORKDIR /app/apps/workflows
RUN yarn build

FROM node:24-alpine AS runner
WORKDIR /app/apps/workflows
ENV NODE_ENV=production
COPY --from=build /app/apps/workflows/.output ./.output
COPY --from=build /app/apps/workflows/package.json ./
EXPOSE 3002
CMD ["node", ".output/server/index.mjs"]

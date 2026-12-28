FROM --platform=$BUILDPLATFORM node:22.23-alpine AS deps
WORKDIR /app
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS builder
WORKDIR /app
ENV DATABASE_URL="postgresql://evolvia:evolvia@postgres:5432/evolvia?schema=public"
COPY prisma ./prisma
RUN npm run prisma:validate
RUN npm run prisma:generate
RUN find node_modules/.prisma/client -maxdepth 1 \
      -name 'libquery_engine-linux-musl-arm64-openssl-3.0.x.so.node' \
      -print -quit | grep -q .
COPY nest-cli.json tsconfig.json ./
COPY src ./src
COPY tests ./tests
RUN npm run typecheck
RUN npm run build
RUN apk add --no-cache poppler-utils
RUN npm run test:unit
RUN npm prune --omit=dev && npm cache clean --force

FROM node:22.23-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY scripts/verify-confirmation-inbox.mjs ./scripts/verify-confirmation-inbox.mjs
RUN node -e "import('./scripts/verify-confirmation-inbox.mjs')"
COPY prisma ./prisma
COPY scripts/verify-sandbox-refund.mjs ./scripts/verify-sandbox-refund.mjs
RUN node --input-type=module -e "import { verifySandboxRefund } from './scripts/verify-sandbox-refund.mjs'; if (typeof verifySandboxRefund !== 'function') process.exit(1)"
COPY scripts/verify-sandbox-nfse.mjs ./scripts/verify-sandbox-nfse.mjs
RUN node --input-type=module -e "import { verifySandboxNfse } from './scripts/verify-sandbox-nfse.mjs'; if (typeof verifySandboxNfse !== 'function') process.exit(1)"
COPY scripts/verify-sandbox-evidence.mjs ./scripts/verify-sandbox-evidence.mjs
RUN node --input-type=module -e "import { inspectSandboxEvidenceConfig } from './scripts/verify-sandbox-evidence.mjs'; if (typeof inspectSandboxEvidenceConfig !== 'function') process.exit(1)"
COPY public-origin-entrypoint.sh ./public-origin-entrypoint.sh
EXPOSE 4000
ENTRYPOINT ["sh", "/app/public-origin-entrypoint.sh"]
CMD ["node", "dist/main.js"]

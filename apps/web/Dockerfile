FROM --platform=$BUILDPLATFORM node:22.23-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=optional --no-audit --no-fund

FROM deps AS builder
WORKDIR /app
ARG EVOLVIA_API_INTERNAL_URL=http://api:4000
ENV EVOLVIA_API_INTERNAL_URL=$EVOLVIA_API_INTERNAL_URL
# Páginas estáticas gravam canonical e metadataBase no build. Sem estes
# argumentos a imagem nasce com http://localhost:3000, mesmo que o contêiner
# receba a URL pública depois.
ARG EVOLVIA_PUBLIC_BASE_URL=http://localhost:3000
ARG EVOLVIA_PUBLIC_INDEXING=0
ENV EVOLVIA_PUBLIC_BASE_URL=$EVOLVIA_PUBLIC_BASE_URL
ENV EVOLVIA_PUBLIC_INDEXING=$EVOLVIA_PUBLIC_INDEXING
COPY . .
RUN npm run typecheck
RUN npm run build

FROM node:22.23-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
RUN addgroup --system --gid 1001 nodejs \
 && adduser --system --uid 1001 nextjs
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]

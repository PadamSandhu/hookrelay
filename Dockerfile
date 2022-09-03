FROM node:18-alpine AS builder
WORKDIR /app
COPY package.json tsconfig.json tsconfig.server.json next.config.js ./
RUN npm install --no-package-lock
COPY src ./src
COPY scripts ./scripts
RUN npm run build

FROM node:18-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/next.config.js ./
EXPOSE 4100 3000
CMD ["node", "dist/src/server/index.js"]

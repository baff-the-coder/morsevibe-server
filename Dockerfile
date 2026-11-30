FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js session.js protocol.js devices.js morse.js game.js chessengine.js config.js ./
COPY public ./public

ENV NODE_ENV=production
ENV PORT=8765
ENV OPEN_BROWSER=false

EXPOSE 8765

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/healthz >/dev/null || exit 1

CMD ["node", "server.js"]

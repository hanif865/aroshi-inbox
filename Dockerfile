FROM node:20-slim

# better-sqlite3 needs build tools to compile its native addon
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY . .

# persistent SQLite lives here (mount a volume)
RUN mkdir -p /app/data
ENV DB_PATH=/app/data/inbox.db
ENV PORT=8080
EXPOSE 8080

CMD ["node", "src/server.js"]

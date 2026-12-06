FROM node:22-alpine

RUN apk add --no-cache git
WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY . .
RUN mkdir -p /app/sessions_seed && cp -r /app/sessions/* /app/sessions_seed/ 2>/dev/null || true

CMD ["sh", "-c", "mkdir -p /app/sessions && if [ ! -f /app/sessions/creds.json ] && [ -d /app/sessions_seed ]; then cp -r /app/sessions_seed/* /app/sessions/ 2>/dev/null || true; fi && exec node index.js"]

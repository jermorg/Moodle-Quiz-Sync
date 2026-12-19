FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY index.js tokens.example.json ./

RUN mkdir -p /app/data && chown -R node:node /app

CMD ["node", "index.js"]
FROM node:20-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY server.js game-engine.js uno_party_motion.html ./

ENV PORT=7860
EXPOSE 7860

CMD ["npm", "start"]

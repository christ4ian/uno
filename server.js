'use strict';

const crypto = require('crypto');
const http = require('http');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');
const {
  MAX_PLAYERS,
  BOT_NAMES,
  DEFAULT_RULES,
  createPlayer,
  newState,
  start,
  action,
  projection,
  botAction,
  pushLog
} = require('./game-engine');

const PORT = process.env.PORT || 3000;
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BOT_DELAY_BASE_MS = 1350;
const BOT_DELAY_JITTER_MS = 650;
const DISCONNECT_GRACE_MS = 10000;
const EMPTY_ROOM_TTL_MS = 120000;

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 20000,
  pingTimeout: 25000
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size });
});

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'uno_party_motion.html'));
});

/** @type {Map<string, object>} */
const rooms = new Map();

function randomId(prefix = 'p') {
  return prefix + '_' + crypto.randomBytes(6).toString('hex');
}

function generateRoomCode() {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return randomId('R').slice(0, 6).toUpperCase();
}

function clearTimers(roomObj) {
  if (roomObj.botTimer) {
    clearTimeout(roomObj.botTimer);
    roomObj.botTimer = null;
  }
  if (roomObj.cleanupTimer) {
    clearTimeout(roomObj.cleanupTimer);
    roomObj.cleanupTimer = null;
  }
  for (const t of roomObj.graceTimers.values()) clearTimeout(t);
  roomObj.graceTimers.clear();
}

function deleteRoom(code) {
  const roomObj = rooms.get(code);
  if (!roomObj) return;
  clearTimers(roomObj);
  rooms.delete(code);
}

function broadcastState(roomObj) {
  const s = roomObj.state;
  s.rev++;
  for (const p of s.players) {
    if (p.bot && !p.connected) continue;
    const sock = roomObj.sockets.get(p.id);
    if (sock && sock.connected) {
      sock.emit('room_state', {
        state: projection(s, p.id),
        id: p.id,
        room: roomObj.code,
        token: p.token
      });
    }
  }
  scheduleBot(roomObj);
}

function scheduleBot(roomObj) {
  if (roomObj.botTimer) {
    clearTimeout(roomObj.botTimer);
    roomObj.botTimer = null;
  }
  const s = roomObj.state;
  if (s.phase !== 'game') return;
  const current = s.players[s.turn];
  if (!current || !current.bot) return;

  roomObj.botTimer = setTimeout(() => {
    roomObj.botTimer = null;
    if (s.phase !== 'game') return;
    const p = s.players[s.turn];
    if (!p || p.id !== current.id || !p.bot) return;

    if (s.catchable && s.catchable !== p.id && Math.random() < 0.65) {
      action(s, p.id, { type: 'catch' });
    }
    const err = action(s, p.id, botAction(s, p));
    if (!err) {
      broadcastState(roomObj);
    }
  }, BOT_DELAY_BASE_MS + Math.random() * BOT_DELAY_JITTER_MS);
}

function appendBot(s) {
  const used = new Set(s.players.map(p => p.name));
  const botName = BOT_NAMES.find(x => !used.has('Bot ' + x));
  const name = 'Bot ' + (botName || s.players.length + 1);
  s.players.push(createPlayer(randomId('bot'), name, true));
}

function transferHostIfNeeded(roomObj, leavingId) {
  const s = roomObj.state;
  if (s.hostId !== leavingId) return;
  const nextHost = s.players.find(p => p.id !== leavingId && p.connected && !p.bot);
  if (nextHost) {
    s.hostId = nextHost.id;
    pushLog(s, nextHost.name + ' sekarang menjadi pembuat ruang.');
  }
}

function checkEmptyRoom(roomObj) {
  const hasConnectedHuman = roomObj.state.players.some(p => p.connected && !p.bot);
  if (!hasConnectedHuman && !roomObj.cleanupTimer) {
    roomObj.cleanupTimer = setTimeout(() => {
      deleteRoom(roomObj.code);
    }, EMPTY_ROOM_TTL_MS);
  }
}

function handleLeave(socket, explicitLeave = false) {
  const { roomCode, playerId } = socket.data || {};
  if (!roomCode || !playerId) return;

  const roomObj = rooms.get(roomCode);
  if (!roomObj) return;

  const currentSock = roomObj.sockets.get(playerId);
  if (currentSock && currentSock.id !== socket.id) {
    // Player already reconnected on a newer socket.
    return;
  }

  roomObj.sockets.delete(playerId);
  socket.leave(roomCode);
  socket.data.roomCode = null;
  socket.data.playerId = null;

  const s = roomObj.state;
  const p = s.players.find(x => x.id === playerId);
  if (!p) return;

  if (s.phase === 'lobby' || explicitLeave) {
    if (s.phase === 'lobby') {
      transferHostIfNeeded(roomObj, playerId);
      s.players = s.players.filter(x => x.id !== playerId);
      if (!s.players.some(x => !x.bot)) {
        deleteRoom(roomCode);
        return;
      }
      broadcastState(roomObj);
      return;
    }
    // Explicit leave mid-game: immediately convert to bot & migrate host.
    p.connected = false;
    p.bot = true;
    transferHostIfNeeded(roomObj, playerId);
    pushLog(s, p.name + ' keluar; digantikan bot.');
    checkEmptyRoom(roomObj);
    broadcastState(roomObj);
    return;
  }

  // Unexpected disconnect mid-game: allow grace period to reconnect.
  p.connected = false;
  transferHostIfNeeded(roomObj, playerId);
  broadcastState(roomObj);
  checkEmptyRoom(roomObj);

  const timer = setTimeout(() => {
    roomObj.graceTimers.delete(playerId);
    if (!rooms.has(roomCode)) return;
    if (!p.connected && !p.bot) {
      p.bot = true;
      pushLog(s, p.name + ' terputus; digantikan bot.');
      broadcastState(roomObj);
    }
  }, DISCONNECT_GRACE_MS);

  roomObj.graceTimers.set(playerId, timer);
}

io.on('connection', socket => {
  socket.on('create_room', ({ name } = {}) => {
    handleLeave(socket, true);
    const code = generateRoomCode();
    const hostId = randomId('p');
    const token = randomId('tok');
    const host = createPlayer(hostId, name || 'Pemain 1', false, token);
    const roomObj = {
      code,
      state: newState(host),
      sockets: new Map([[hostId, socket]]),
      graceTimers: new Map(),
      botTimer: null,
      cleanupTimer: null
    };
    rooms.set(code, roomObj);
    socket.data.roomCode = code;
    socket.data.playerId = hostId;
    socket.join(code);
    broadcastState(roomObj);
  });

  socket.on('join_room', ({ code, name, token } = {}) => {
    const cleanCode = String(code || '').trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(cleanCode)) {
      socket.emit('room_reject', { message: 'Masukkan kode ruang 6 karakter.' });
      return;
    }
    const roomObj = rooms.get(cleanCode);
    if (!roomObj) {
      socket.emit('room_reject', { message: 'Ruang tidak ditemukan.' });
      return;
    }

    const s = roomObj.state;

    // Check reconnect by token
    if (token) {
      const existing = s.players.find(p => p.token && p.token === token);
      if (existing) {
        if (roomObj.cleanupTimer) {
          clearTimeout(roomObj.cleanupTimer);
          roomObj.cleanupTimer = null;
        }
        const grace = roomObj.graceTimers.get(existing.id);
        if (grace) {
          clearTimeout(grace);
          roomObj.graceTimers.delete(existing.id);
        }
        existing.connected = true;
        existing.bot = false;
        roomObj.sockets.set(existing.id, socket);
        socket.data.roomCode = cleanCode;
        socket.data.playerId = existing.id;
        socket.join(cleanCode);
        pushLog(s, existing.name + ' terhubung kembali.');
        broadcastState(roomObj);
        return;
      }
    }

    if (s.phase !== 'lobby' || s.players.length >= MAX_PLAYERS) {
      socket.emit('room_reject', { message: 'Ruang penuh atau permainan sudah dimulai.' });
      return;
    }

    if (roomObj.cleanupTimer) {
      clearTimeout(roomObj.cleanupTimer);
      roomObj.cleanupTimer = null;
    }

    const playerId = randomId('p');
    const newToken = randomId('tok');
    const p = createPlayer(playerId, name || 'Tamu', false, newToken);
    s.players.push(p);
    roomObj.sockets.set(playerId, socket);
    socket.data.roomCode = cleanCode;
    socket.data.playerId = playerId;
    socket.join(cleanCode);
    broadcastState(roomObj);
  });

  socket.on('lobby_action', (payload = {}) => {
    const { roomCode, playerId } = socket.data || {};
    const roomObj = rooms.get(roomCode);
    if (!roomObj) return;
    const s = roomObj.state;
    if (s.hostId !== playerId) {
      socket.emit('room_error', { message: 'Hanya pembuat ruang yang bisa mengubah pengaturan.' });
      return;
    }

    const { type } = payload;
    if (type === 'add_bot' && s.phase === 'lobby' && s.players.length < MAX_PLAYERS) {
      appendBot(s);
    } else if (type === 'fill_bots' && s.phase === 'lobby') {
      while (s.players.length < MAX_PLAYERS) appendBot(s);
    } else if (type === 'clear_bots' && s.phase === 'lobby') {
      s.players = s.players.filter(p => !p.bot);
    } else if (type === 'remove_player' && s.phase === 'lobby') {
      const targetId = payload.targetId;
      if (targetId && targetId !== s.hostId) {
        const target = s.players.find(p => p.id === targetId);
        if (target) {
          s.players = s.players.filter(p => p.id !== targetId);
          const targetSock = roomObj.sockets.get(targetId);
          if (targetSock) {
            targetSock.emit('room_reject', { message: 'Kamu dikeluarkan dari ruang oleh pembuat ruang.' });
            roomObj.sockets.delete(targetId);
            targetSock.leave(roomCode);
          }
        }
      }
    } else if (type === 'set_rule' && s.phase === 'lobby') {
      const { key, value } = payload;
      if (Object.prototype.hasOwnProperty.call(DEFAULT_RULES, key)) {
        s.rules[key] = value;
        if (key === 'stack' && value) s.rules.challenge = false;
        if (key === 'challenge' && value) s.rules.stack = false;
      }
    } else if (type === 'reset_rules' && s.phase === 'lobby') {
      s.rules = { ...DEFAULT_RULES };
    } else if (type === 'begin') {
      const err = start(s);
      if (err) {
        socket.emit('room_error', { message: err });
        return;
      }
    } else if (type === 'back_lobby') {
      if (roomObj.botTimer) {
        clearTimeout(roomObj.botTimer);
        roomObj.botTimer = null;
      }
      s.phase = 'lobby';
      s.turn = 0;
      s.players.forEach(p => {
        p.hand = [];
        p.rank = 0;
      });
      s.pending = null;
      s.winner = null;
      s.ranks = [];
      s.discard = [];
      s.draw = [];
      s.catchable = null;
    }

    broadcastState(roomObj);
  });

  socket.on('game_action', (act = {}) => {
    const { roomCode, playerId } = socket.data || {};
    const roomObj = rooms.get(roomCode);
    if (!roomObj) return;
    const err = action(roomObj.state, playerId, act);
    if (err) {
      socket.emit('room_error', { message: err });
      return;
    }
    broadcastState(roomObj);
  });

  socket.on('leave_room', () => handleLeave(socket, true));
  socket.on('disconnect', () => handleLeave(socket, false));
});

server.listen(PORT, () => {
  console.log(`UNO! Party server running on http://localhost:${PORT}`);
});

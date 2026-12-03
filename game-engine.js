'use strict';

const COLORS = ['red', 'yellow', 'green', 'blue'];
const CL = { red: 'Merah', yellow: 'Kuning', green: 'Hijau', blue: 'Biru' };
const MAX_PLAYERS = 15;
const BOT_NAMES = [
  'Luna', 'Nova', 'Pixel', 'Echo', 'Milo', 'Orion', 'Zara',
  'Atlas', 'Nala', 'Cosmo', 'Kira', 'Vega', 'Sora', 'Rio'
];
const DEFAULT_RULES = {
  cards: 7,
  stack: false,
  drawUntil: false,
  forcePlay: false,
  sevenZero: false,
  challenge: true,
  unoPenalty: true
};

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function deck(copies = 1) {
  const a = [];
  let i = 0;
  const add = (c, v) => a.push({ id: ++i, c, v });
  for (let copy = 0; copy < copies; copy++) {
    for (const c of COLORS) {
      add(c, '0');
      for (const v of ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'skip', 'reverse', '+2']) {
        add(c, v);
        add(c, v);
      }
    }
    for (let n = 0; n < 4; n++) {
      add('wild', 'wild');
      add('wild', '+4');
    }
  }
  return shuffle(a);
}

function createPlayer(id, name, bot = false, token = null) {
  return {
    id,
    name: String(name).trim().slice(0, 20) || 'Pemain',
    bot,
    token,
    hand: [],
    connected: true,
    rank: 0
  };
}

function newState(host) {
  return {
    phase: 'lobby',
    hostId: host.id,
    players: [host],
    rules: { ...DEFAULT_RULES },
    turn: 0,
    dir: 1,
    draw: [],
    discard: [],
    color: null,
    debt: 0,
    debtType: null,
    drawn: null,
    called: null,
    catchable: null,
    pending: null,
    winner: null,
    ranks: [],
    log: [],
    rev: 0,
    events: [],
    eventSeq: 0,
    round: 0
  };
}

function pushEvent(s, e) {
  s.events.push({ ...e, seq: ++s.eventSeq });
  s.events = s.events.slice(-70);
}

function pushLog(s, t) {
  s.log.unshift(t);
  s.log = s.log.slice(0, 24);
}

function activePlayers(s) {
  return s.players.filter(p => !p.rank);
}

function nextIndex(s, i = s.turn, n = 1) {
  if (!activePlayers(s).length) return i;
  while (n-- > 0) {
    do {
      i = (i + s.dir + s.players.length) % s.players.length;
    } while (s.players[i].rank);
  }
  return i;
}

function topCard(s) {
  return s.discard[s.discard.length - 1];
}

function take(s, p, n, reason = 'draw') {
  const got = [];
  for (let i = 0; i < n; i++) {
    if (!s.draw.length && s.discard.length > 1) {
      const top = s.discard.pop();
      s.draw = shuffle(s.discard);
      s.discard = [top];
    }
    if (!s.draw.length) break;
    const c = s.draw.pop();
    p.hand.push(c);
    got.push(c);
  }
  if (got.length && reason !== 'deal') {
    pushEvent(s, {
      kind: 'draw',
      actor: p.id,
      cards: got,
      count: got.length,
      reason,
      remaining: p.hand.length,
      deck: s.draw.length,
      debtBefore: s.debt
    });
  }
  return got;
}

function advance(s, n = 1) {
  s.turn = nextIndex(s, s.turn, n);
  s.drawn = null;
  s.called = null;
}

function legal(s, p, c) {
  if (s.phase !== 'game' || s.pending || s.players[s.turn].id !== p.id) return false;
  if (s.debt) return s.rules.stack && (c.v === s.debtType || (s.debtType === '+2' && c.v === '+4'));
  if (s.drawn != null && s.drawn !== c.id) return false;
  if (c.v === '+4' && !s.rules.challenge && !s.rules.stack && p.hand.some(x => x.c === s.color)) {
    return false;
  }
  return c.c === 'wild' || c.c === s.color || c.v === topCard(s).v;
}

function finishPlayer(s, id) {
  const p = s.players.find(x => x.id === id);
  if (!p || p.rank || s.phase !== 'game') return;
  p.rank = s.ranks.length + 1;
  s.ranks.push(id);
  if (p.rank === 1) s.winner = id;
  pushLog(s, p.name + ' meraih peringkat ' + p.rank + '!');
  pushEvent(s, { kind: 'rank', actor: id, rank: p.rank });
  if (s.catchable === id) s.catchable = null;
  const remaining = activePlayers(s);
  if (remaining.length === 1) {
    const last = remaining[0];
    last.rank = s.ranks.length + 1;
    s.ranks.push(last.id);
    pushLog(s, last.name + ' berada di peringkat ' + last.rank + '.');
    pushEvent(s, { kind: 'rank', actor: last.id, rank: last.rank, last: true });
    s.phase = 'end';
    s.pending = null;
    s.debt = 0;
    s.debtType = null;
    s.drawn = null;
    s.called = null;
    s.catchable = null;
  } else if (s.players[s.turn].rank) {
    advance(s);
  }
}

function deckCopies(n, cards) {
  return Math.max(n > 10 ? 2 : 1, Math.ceil((n * cards + 40) / 108));
}

function start(s) {
  if (s.players.length < 2 || s.players.length > MAX_PLAYERS) {
    return 'Jumlah pemain harus 2–15 orang.';
  }
  s.phase = 'game';
  s.round++;
  s.events = [];
  s.draw = deck(deckCopies(s.players.length, s.rules.cards));
  s.discard = [];
  s.turn = 0;
  s.dir = 1;
  s.debt = 0;
  s.debtType = null;
  s.drawn = null;
  s.called = null;
  s.catchable = null;
  s.pending = null;
  s.winner = null;
  s.ranks = [];
  s.log = [];
  for (const p of s.players) {
    p.rank = 0;
    p.hand = [];
    take(s, p, s.rules.cards, 'deal');
  }
  const c = s.draw.findIndex(x => x.c !== 'wild' && /^\d$/.test(x.v));
  s.discard.push(s.draw.splice(c, 1)[0]);
  s.color = topCard(s).c;
  pushLog(s, 'Ronde dimulai! ' + s.players[0].name + ' bermain dulu.');
  return null;
}

function settleWin(s) {
  if (s.phase !== 'game') return;
  const p = s.players.find(x => !x.rank && x.hand.length === 0);
  if (p) finishPlayer(s, p.id);
}

function cardName(c) {
  return (
    ({ skip: 'Skip', reverse: 'Reverse', wild: 'Wild', '+2': '+2', '+4': 'Wild +4' }[c.v] || c.v) +
    (c.c === 'wild' ? '' : ' ' + CL[c.c])
  );
}

function points(c) {
  return c.c === 'wild' ? 50 : /^\d$/.test(c.v) ? +c.v : 20;
}

function action(s, id, a) {
  const p = s.players.find(x => x.id === id);
  if (!p || p.rank || s.phase !== 'game' || !a || typeof a.type !== 'string') {
    return 'Aksi tidak tersedia.';
  }
  const turn = s.players[s.turn];
  const own = turn.id === id;

  if (a.type === 'uno') {
    if (p.hand.length === 1 && s.catchable === id) {
      s.catchable = null;
      pushLog(s, p.name + ' berteriak UNO!');
      pushEvent(s, { kind: 'uno', actor: id });
      return null;
    }
    if (own && !s.pending && p.hand.length === 2) {
      s.called = id;
      pushLog(s, p.name + ' siap UNO!');
      pushEvent(s, { kind: 'uno', actor: id });
      return null;
    }
    return 'UNO bisa dipanggil saat kartu tersisa 2 sebelum bermain atau tepat setelah tersisa 1.';
  }

  if (a.type === 'catch') {
    const target = s.players.find(x => x.id === s.catchable);
    if (!s.rules.unoPenalty || !target || target.id === id || target.hand.length !== 1) {
      return 'Tidak ada UNO yang bisa ditangkap.';
    }
    pushEvent(s, { kind: 'catch', actor: id, target: target.id });
    const n = take(s, target, 2, 'uno').length;
    s.catchable = null;
    pushLog(s, p.name + ' menangkap ' + target.name + '! +' + n + ' kartu.');
    return null;
  }

  if (!own) return 'Belum giliranmu.';

  if (s.pending) {
    const q = s.pending;
    if (q.kind === 'challenge' && (a.type === 'challenge' || a.type === 'accept')) {
      const offender = s.players.find(x => x.id === q.offender);
      s.pending = null;
      s.catchable = null;
      if (a.type === 'challenge' && q.illegal) {
        pushEvent(s, { kind: 'challenge', actor: id, target: offender.id, success: true });
        take(s, offender, 4, 'challenge');
        pushLog(s, p.name + ' berhasil menantang! ' + offender.name + ' mengambil 4 kartu.');
        s.drawn = null;
        s.called = null;
        settleWin(s);
        return null;
      }
      const count = a.type === 'challenge' ? 6 : 4;
      pushEvent(s, {
        kind: a.type === 'challenge' ? 'challenge' : 'accept',
        actor: id,
        target: offender.id,
        success: false
      });
      take(s, p, count, 'penalty');
      pushLog(
        s,
        p.name +
          (a.type === 'challenge' ? ' gagal menantang' : ' menerima Wild +4') +
          ' dan mengambil ' +
          count +
          ' kartu.'
      );
      advance(s);
      settleWin(s);
      return null;
    }
    if (q.kind === 'swap' && a.type === 'swap') {
      const t = s.players.find(x => x.id === a.target && x.id !== id && !x.rank);
      if (!t) return 'Pilih pemain lain.';
      [p.hand, t.hand] = [t.hand, p.hand];
      pushEvent(s, {
        kind: 'swap',
        actor: id,
        target: t.id,
        remaining: p.hand.length,
        targetRemaining: t.hand.length,
        transfers: [
          { from: id, to: t.id, count: t.hand.length },
          { from: t.id, to: id, count: p.hand.length }
        ],
        hands: { [id]: p.hand.slice(), [t.id]: t.hand.slice() }
      });
      s.pending = null;
      s.catchable = null;
      pushLog(s, p.name + ' bertukar kartu dengan ' + t.name + '.');
      advance(s);
      settleWin(s);
      return null;
    }
    return 'Selesaikan pilihan terlebih dahulu.';
  }

  if (a.type === 'pass') {
    if (s.debt) return 'Selesaikan penalti terlebih dahulu.';
    if (s.drawn == null) return 'Ambil kartu terlebih dahulu.'
    if (s.rules.forcePlay) return 'Kartu yang dapat dimainkan wajib dimainkan.';
    s.catchable = null;
    pushLog(s, p.name + ' melewati giliran.');
    pushEvent(s, { kind: 'pass', actor: id });
    advance(s);
    return null;
  }

  if (a.type === 'draw') {
    if (!s.debt && s.drawn != null) return 'Mainkan kartu baru atau lewati giliran.'
    s.catchable = null;
    if (s.debt) {
      const count = take(s, p, s.debt, 'penalty').length;
      pushLog(s, p.name + ' mengambil ' + count + ' kartu penalti.');
      s.debt = 0;
      s.debtType = null;
      advance(s);
      return null;
    }
    let n = 0;
    let last = null;
    const got = [];
    do {
      last = take(s, p, 1, 'deal')[0];
      if (!last) break;
      n++;
      got.push(last);
      if (legal(s, p, last)) break;
    } while (s.rules.drawUntil);

    if (got.length) {
      pushEvent(s, {
        kind: 'draw',
        actor: id,
        cards: got,
        count: got.length,
        reason: 'draw',
        remaining: p.hand.length,
        deck: s.draw.length,
        playable: legal(s, p, last)
      });
    } else {
      pushEvent(s, { kind: 'pass', actor: id });
    }
    pushLog(s, p.name + ' mengambil ' + n + ' kartu.');
    if (last && legal(s, p, last)) {
      s.drawn = last.id;
      return null;
    }
    advance(s);
    return null;
  }

  if (a.type !== 'play') return 'Aksi tidak dikenal.';
  const c = p.hand.find(x => x.id === a.card);
  if (!c || !legal(s, p, c)) return 'Kartu ini tidak bisa dimainkan.';
  if (c.c === 'wild' && !COLORS.includes(a.color)) return 'Pilih warna.';

  const previousColor = s.color;
  const debtBefore = s.debt;
  const illegal4 = c.v === '+4' && p.hand.some(x => x.c === s.color);
  if (c.v === '+4' && !s.rules.challenge && !s.rules.stack && illegal4) {
    return 'Wild +4 hanya boleh jika tidak memiliki kartu berwarna aktif.';
  }

  s.catchable = null;
  p.hand = p.hand.filter(x => x.id !== c.id);
  s.discard.push(c);
  s.color = c.c === 'wild' ? a.color : c.c;
  pushEvent(s, {
    kind: 'play',
    actor: id,
    card: c,
    color: s.color,
    previousColor,
    remaining: p.hand.length,
    debtBefore,
    debtAfter: c.v === '+2' || c.v === '+4' ? debtBefore + (c.v === '+2' ? 2 : 4) : 0,
    stacking: s.rules.stack,
    target: s.players[nextIndex(s)].id
  });
  pushLog(s, p.name + ' memainkan ' + cardName(c) + (c.c === 'wild' ? ' → ' + CL[s.color] : ''));

  if (p.hand.length === 1 && s.rules.unoPenalty && s.called !== id) {
    s.catchable = id;
  }
  s.called = null;
  s.drawn = null;

  if (c.v === '+4' && s.rules.challenge && !s.rules.stack) {
    s.pending = { kind: 'challenge', offender: id, illegal: illegal4 };
    advance(s);
    return null;
  }

  const out = p.hand.length === 0;
  const done = () => {
    if (out) finishPlayer(s, id);
    return null;
  };

  if (c.v === '+2' || c.v === '+4') {
    const n = c.v === '+2' ? 2 : 4;
    if (s.rules.stack) {
      s.debt += n;
      s.debtType = c.v;
      advance(s);
    } else {
      const t = s.players[nextIndex(s)];
      take(s, t, n, 'penalty');
      pushEvent(s, { kind: 'skip', actor: t.id });
      pushLog(s, t.name + ' mengambil ' + n + ' kartu dan dilewati.');
      advance(s, 2);
    }
    return done();
  }

  if (c.v === 'skip') {
    pushEvent(s, { kind: 'skip', actor: s.players[nextIndex(s)].id });
    pushLog(s, s.players[nextIndex(s)].name + ' dilewati.');
    advance(s, 2);
    return done();
  }

  if (c.v === 'reverse') {
    const previous = s.players[nextIndex(s)].id;
    s.dir *= -1;
    pushEvent(s, { kind: 'reverse', actor: id, dir: s.dir, previous });
    const revEvent = s.events[s.events.length - 1];
    const two = activePlayers(s).length === 2;
    if (two) pushEvent(s, { kind: 'skip', actor: s.players[nextIndex(s)].id });
    advance(s, two ? 2 : 1);
    done();
    revEvent.next = s.phase === 'game' ? s.players[s.turn].id : null;
    revEvent.two = two;
    pushLog(
      s,
      'Arah berbalik: ' +
        (s.dir === 1 ? 'nomor kursi naik' : 'nomor kursi turun') +
        (revEvent.next ? ' · Berikutnya ' + s.players[s.turn].name : '')
    );
    return null;
  }

  if (out) {
    advance(s);
    return done();
  }

  if (s.rules.sevenZero && c.v === '7') {
    s.pending = { kind: 'swap' };
    return null;
  }

  if (s.rules.sevenZero && c.v === '0') {
    const active = activePlayers(s);
    const hands = active.map(x => x.hand);
    active.forEach((x, i) => {
      x.hand = hands[(i - s.dir + active.length) % active.length];
    });
    s.catchable = null;
    pushEvent(s, {
      kind: 'rotate',
      actor: id,
      dir: s.dir,
      transfers: active.map((x, i) => ({
        from: x.id,
        to: active[(i + s.dir + active.length) % active.length].id,
        count: hands[i].length
      })),
      counts: active.map(x => ({ id: x.id, count: x.hand.length })),
      hands: Object.fromEntries(active.map(x => [x.id, x.hand.slice()]))
    });
    pushLog(s, 'Semua tangan berpindah mengikuti arah permainan.');
    advance(s);
    return null;
  }

  advance(s);
  return null;
}

function projection(s, id) {
  const p = s.players.find(x => x.id === id);
  return {
    phase: s.phase,
    hostId: s.hostId,
    players: s.players.map(x => ({
      id: x.id,
      name: x.name,
      bot: x.bot,
      connected: x.connected,
      count: x.hand.length,
      rank: x.rank || 0
    })),
    rules: { ...s.rules },
    turn: s.turn,
    dir: s.dir,
    color: s.color,
    top: topCard(s),
    deckCount: s.draw.length,
    debt: s.debt,
    debtType: s.debtType,
    drawn: s.drawn,
    called: s.called,
    catchable: s.catchable,
    pending: s.pending ? { kind: s.pending.kind, offender: s.pending.offender } : null,
    winner: s.winner,
    ranks: s.ranks.slice(),
    log: s.log.slice(),
    rev: s.rev,
    round: s.round,
    eventSeq: s.eventSeq,
    events: s.events.map(e => {
      if (e.kind === 'draw') {
        return {
          ...e,
          cards: e.actor === id ? e.cards : undefined,
          playable: e.actor === id ? e.playable : undefined
        };
      }
      if (e.kind === 'swap' || e.kind === 'rotate') {
        const { hands, ...pub } = e;
        return { ...pub, received: hands?.[id], recipient: id };
      }
      return e;
    }),
    hand: p ? p.hand.map(c => ({ ...c })) : [],
    playable: p
      ? p.hand
          .filter(
            c =>
              legal(s, p, c) &&
              !(c.v === '+4' && !s.rules.challenge && !s.rules.stack && p.hand.some(x => x.c === s.color))
          )
          .map(c => c.id)
      : [],
    score:
      s.phase === 'end'
        ? s.players
            .filter(x => x.id !== s.winner)
            .reduce((n, x) => n + x.hand.reduce((a, c) => a + points(c), 0), 0)
        : 0
  };
}

function botAction(s, p) {
  if (s.pending) {
    if (s.pending.kind === 'challenge') {
      return { type: Math.random() < 0.25 ? 'challenge' : 'accept' };
    }
    return {
      type: 'swap',
      target: s.players
        .filter(x => x.id !== p.id && !x.rank)
        .sort((a, b) => a.hand.length - b.hand.length)[0].id
    };
  }
  const cs = p.hand.filter(
    c =>
      legal(s, p, c) &&
      !(c.v === '+4' && !s.rules.challenge && !s.rules.stack && p.hand.some(x => x.c === s.color))
  );
  if (!cs.length) return { type: s.debt || s.drawn == null ? 'draw' : 'pass' };
  cs.sort((a, b) => (a.c === 'wild' ? 1 : 0) - (b.c === 'wild' ? 1 : 0));
  const c = cs[0];
  if (p.hand.length === 2 && s.called !== p.id) return { type: 'uno' };
  const color = COLORS.slice().sort(
    (a, b) => p.hand.filter(x => x.c === b).length - p.hand.filter(x => x.c === a).length
  )[0];
  return { type: 'play', card: c.id, color };
}

module.exports = {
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
};

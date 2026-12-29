// One room = one JSON text in the database. Every phone changes it with a transaction, so no phone has to stay on for the others.
// room: {v, host: id, members: [{id, name}], setup: {goal, judge, storyPoints}, started: ms, s: game or null}; members[i] is s.players[i].
const Net = (() => {
  const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ', DAY = 864e5, WORDS = new Set(['points', 'time', 'deck', 'quit', 'dice', 'collect', 'table', 'assign', 'result', 'end', 'asso', 'story', 'self']);
  const available = typeof FIREBASE_URL === 'string' && FIREBASE_URL !== '';
  let db, loading, ref = null, offset = 0;
  const code = t => { const c = String(t).toUpperCase().replace(/[^A-Z]/g, ''); return c.length === 5 && [...c].every(l => LETTERS.includes(l)) ? c : null; };
  const script = src => new Promise((ok, no) => { const e = document.createElement('script'); e.src = src; e.onload = ok; e.onerror = () => { e.remove(); no(new Error('offline')); }; document.head.append(e); });

  function load(onLine) {
    return loading ||= (async () => {
      await script('firebase/firebase-app-compat.js'); await script('firebase/firebase-database-compat.js');
      firebase.initializeApp({ databaseURL: FIREBASE_URL });
      db = firebase.database();
      db.ref('.info/serverTimeOffset').on('value', v => { offset = v.val() || 0; });
      db.ref('.info/connected').on('value', v => onLine(v.val() === true));
      // Phones drop the connection in standby without noticing: start a new one on return.
      document.addEventListener('visibilitychange', () => { if (!document.hidden && ref) { db.goOffline(); db.goOnline(); } });
    })().catch(e => { loading = null; throw e; });
  }

  // Anyone who knows the code can write to the room, so nothing from it is trusted: only known words, plain keys and valid cards pass.
  function parse(raw) {
    try {
      const r = JSON.parse(raw.s), n = r.members.length, int = (v, max) => Number.isInteger(v) && v >= 0 && v < max;
      const walk = v => v === null || typeof v === 'boolean' || Number.isFinite(v) || (typeof v === 'string' ? WORDS.has(v) : typeof v === 'object' && Object.entries(v).every(([k, x]) => /^\w{1,12}$/.test(k) && walk(x)));
      const { members, host, s, ...rest } = r;
      if (r.v !== 1 || !walk(rest) || n < 1 || n > 5 || !members.every(m => typeof m.id === 'string' && typeof m.name === 'string' && m.name.trim() && m.name.length <= 14)) return null;
      if (!int(r.setup.judge, n) || !['points', 'time'].includes(r.setup.goal.type) || !int(r.setup.goal.value, 100)) return null;
      if (s) {
        const { players, ...g } = s, cards = [...s.deck, ...s.table, ...s.plays.flatMap(x => x.cards), ...players.flatMap(p => [...p.hand, ...p.won]), ...(s.open === null ? [] : [s.open]), ...(s.result?.rows || []).map(x => x.card)];
        if (!walk(g) || !walk(players.map(p => [p.hand, p.won])) || players.length !== n || !cards.every(c => int(c, CARDS.length)) || !int(s.judge, n)) return null;
        if (![...s.plays.map(x => x.p), ...(s.result?.rows || []).flatMap(x => [x.owner, x.guess])].every(p => int(p, n))) return null;
        players.forEach((p, i) => { p.name = members[i].name; });
      }
      return r;
    } catch { return null; }
  }
  const pack = r => ({ s: JSON.stringify(r), t: firebase.database.ServerValue.TIMESTAMP });
  const within = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('offline')), 12000))]);

  async function create(room, old) {
    if (old) db.ref('rooms/' + old).remove().catch(() => { });
    for (let i = 0; i < 5; i++) {
      const c = [...crypto.getRandomValues(new Uint32Array(5))].map(n => LETTERS[n % LETTERS.length]).join('');
      const r = await within(db.ref('rooms/' + c).transaction(raw => raw && raw.t > Date.now() + offset - DAY ? undefined : pack(room), undefined, false));
      if (r.committed) return c;
    }
    throw new Error('full');
  }
  const get = async c => { const v = (await within(db.ref('rooms/' + c).get())).val(); return v && v.t > Date.now() + offset - DAY ? parse(v) : null; };
  function watch(c, fn, fail) { unwatch(); ref = db.ref('rooms/' + c); ref.on('value', v => fn(v.exists() ? parse(v.val()) : null), fail); }
  function unwatch() { ref?.off(); ref = null; }
  // change(room) edits the newest room, or returns false when the step no longer fits, e.g. because someone else was faster.
  async function act(c, change) {
    const r = await within(db.ref('rooms/' + c).transaction(raw => {
      if (raw === null) return null;
      const room = parse(raw);
      return !room || change(room) === false ? undefined : pack(room);
    }, undefined, false));
    return r.committed && r.snapshot.exists();
  }
  const remove = c => db.ref('rooms/' + c).remove();
  return { available, code, load, create, get, watch, unwatch, act, remove, now: () => Date.now() + offset };
})();

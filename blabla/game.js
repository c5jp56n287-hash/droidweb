// The rules, without any drawing. The whole state is plain JSON, so it can be saved after every step.
const Game = (() => {
  const HAND = 5, KINDS = ['asso', 'story', 'self'];
  const shuffle = (a, rnd = Math.random) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  // goal: {type: 'points', value: n} or {type: 'time', value: minutes}
  function create({ names, judge = 0, goal, storyPoints = 1, cards }, rnd) {
    const deck = shuffle([...Array(cards).keys()], rnd);
    return { v: 1, players: names.map(name => ({ name, hand: deck.splice(0, HAND), won: [] })), deck, judge, goal, storyPoints, elapsed: 0, round: 1, phase: 'dice', kind: null, open: null, plays: [], turn: 0, table: [], guess: {}, result: null };
  }
  // Everyone but the judge, starting to the judge's left.
  const others = s => s.players.map((_, i) => (s.judge + 1 + i) % s.players.length).slice(0, -1);
  const need = s => s.kind === 'story' ? 2 : 1;

  function roll(s, rnd = Math.random) {
    if (s.phase !== 'dice') return;
    s.kind = KINDS[Math.floor(rnd() * 3)];
    s.open = s.kind === 'self' ? null : s.deck.shift();
    s.plays = []; s.turn = 0; s.guess = {}; s.result = null; s.phase = 'intro';
  }
  const start = s => { if (s.phase === 'intro') s.phase = 'pass'; };
  const take = s => { if (s.phase === 'pass') s.phase = 'pick'; };
  // The phone goes back one step, e.g. when the wrong person tapped.
  const putBack = s => { if (s.phase === 'pick') s.phase = 'pass'; };
  const picker = s => others(s)[s.turn];

  function play(s, cards, rnd) {
    const p = picker(s), hand = s.players[p].hand;
    if (s.phase !== 'pick' || cards.length !== need(s) || new Set(cards).size !== cards.length || !cards.every(c => hand.includes(c))) return false;
    s.players[p].hand = hand.filter(c => !cards.includes(c));
    s.plays.push({ p, cards });
    if (++s.turn < others(s).length) s.phase = 'pass';
    else if (s.kind === 'self') { s.table = shuffle(s.plays.map(x => x.cards[0]), rnd); s.phase = 'passJudge'; }
    else s.phase = 'table';
    return true;
  }
  const judgeTakes = s => { if (s.phase === 'passJudge') s.phase = 'assign'; };

  function award(s, winner) {
    if (s.phase !== 'table' || !s.plays.some(x => x.p === winner)) return false;
    const won = [s.open];
    if (s.kind === 'story' && s.storyPoints === 2) won.push(s.deck.shift());
    s.players[winner].won.push(...won);
    finish(s, { winner, gains: { [winner]: won.length } });
    return true;
  }
  // One card per player and one player per card: a new choice takes over the old one.
  function assign(s, card, p) {
    for (const c in s.guess) if (s.guess[c] === p) delete s.guess[c];
    s.guess[card] = p;
  }
  function reveal(s) {
    if (s.phase !== 'assign' || s.table.some(c => s.guess[c] === undefined)) return false;
    const gains = {}, rows = s.table.map(card => {
      const owner = s.plays.find(x => x.cards[0] === card).p, guess = s.guess[card], hit = owner === guess;
      if (hit) for (const p of [s.judge, owner]) { s.players[p].won.push(s.deck.shift()); gains[p] = (gains[p] || 0) + 1; }
      return { card, owner, guess, hit };
    });
    finish(s, { rows, gains });
    return true;
  }
  function finish(s, result) {
    s.result = result; s.phase = 'result';
    s.deck.push(...shuffle(s.plays.flatMap(x => x.cards)));       // played cards go under the pile
    for (const p of s.players) while (p.hand.length < HAND) p.hand.push(s.deck.shift());
    s.over = isOver(s);
  }
  function isOver(s) {
    if (s.goal.type === 'points' && Math.max(...s.players.map(p => p.won.length)) >= s.goal.value) return 'points';
    if (s.goal.type === 'time' && s.elapsed >= s.goal.value * 60) return 'time';
    return s.deck.length < 2 * s.players.length ? 'deck' : null;  // too few cards left for another round
  }
  function next(s) {
    if (s.phase !== 'result') return;
    s.over = s.over || isOver(s);
    if (s.over) { s.phase = 'end'; return; }
    s.judge = (s.judge + 1) % s.players.length; s.round++; s.phase = 'dice'; s.kind = s.open = null;
  }
  const quit = s => { s.over = 'quit'; s.phase = 'end'; };
  const winners = s => { const m = Math.max(...s.players.map(p => p.won.length)); return m ? s.players.map((p, i) => i).filter(i => s.players[i].won.length === m) : []; };
  return { create, others, need, roll, start, take, putBack, picker, play, judgeTakes, award, assign, reveal, next, quit, winners, KINDS };
})();
if (typeof module !== 'undefined') module.exports = Game;

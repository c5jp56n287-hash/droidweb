// node tools/test.mjs : plays many random games and checks the rules after every step.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url), G = require('../game.js'), { CARDS } = require('../cards.js');
const pick = a => a[Math.floor(Math.random() * a.length)], ends = {}, kinds = {};
for (let n = 0; n < 3000; n++) {
  const count = 3 + n % 3, storyPoints = 1 + n % 2, goal = n % 4 ? { type: 'points', value: pick([3, 5, 10, 99]) } : { type: 'time', value: 10 };
  const s = G.create({ names: [...'ABCDE'].slice(0, count), judge: n % count, goal, storyPoints, cards: CARDS.length });
  const check = () => {
    const all = [...s.deck, ...s.players.flatMap(p => [...p.hand, ...p.won])];
    if (['pass', 'pick', 'passJudge', 'assign', 'table'].includes(s.phase)) all.push(...s.plays.flatMap(p => p.cards));
    if (s.open !== null && !['result', 'end'].includes(s.phase)) all.push(s.open);
    assert.equal(all.length, CARDS.length); assert.equal(new Set(all).size, CARDS.length); assert(!all.includes(undefined));
  };
  while (s.phase !== 'end') {
    const judge = s.judge, before = s.players.map(p => p.won.length);
    G.roll(s); check(); kinds[s.kind] = (kinds[s.kind] || 0) + 1; G.start(s);
    while (s.phase === 'pass') {
      G.take(s); const p = G.picker(s); assert.notEqual(p, judge);
      const h = s.players[p].hand; assert.equal(h.length, 5);
      assert(!G.play(s, h.slice(0, G.need(s) + 1))); assert(!G.play(s, [s.deck[0]]));
      assert(G.play(s, h.slice(0, G.need(s)))); check();
    }
    assert.equal(s.plays.length, count - 1);
    if (s.kind === 'self') {
      G.judgeTakes(s); assert(!G.reveal(s));
      const ps = G.others(s); s.table.forEach((c, i) => G.assign(s, c, ps[i])); G.reveal(s);
      const hits = s.result.rows.filter(r => r.hit).length;
      assert.equal(s.players[judge].won.length - before[judge], hits);
      for (const r of s.result.rows) assert.equal(s.players[r.owner].won.length - before[r.owner], r.hit ? 1 : 0);
    } else {
      assert(!G.award(s, judge)); const w = pick(G.others(s)); G.award(s, w);
      assert.equal(s.players[w].won.length - before[w], s.kind === 'story' ? storyPoints : 1);
    }
    check(); s.players.forEach(p => assert.equal(p.hand.length, 5));
    s.elapsed += 60; G.next(s); if (s.phase !== 'end') assert.equal(s.judge, (judge + 1) % count);
  }
  ends[s.over] = (ends[s.over] || 0) + 1; assert(G.winners(s).length);
}
// Everyone on their own phone, and people leaving at any moment.
let left = 0;
for (let n = 0; n < 2000; n++) {
  const s = G.create({ names: [...'ABCDE'].slice(0, 3 + n % 3), judge: 0, goal: { type: 'points', value: 6 }, storyPoints: 2, cards: CARDS.length });
  const check = () => {
    const all = [...s.deck, ...s.players.flatMap(p => [...p.hand, ...p.won])];
    if (['collect', 'assign', 'table'].includes(s.phase)) { all.push(...s.plays.flatMap(p => p.cards)); if (s.open !== null) all.push(s.open); }
    assert.equal(new Set(all).size, CARDS.length); assert.equal(all.length, CARDS.length); assert(s.judge >= 0 && s.judge < s.players.length);
  };
  while (s.phase !== 'end') {
    if (Math.random() < .03) {
      const p = Math.floor(Math.random() * s.players.length), name = i => s.players[i].name, count = s.players.length, from = s.phase === 'result' ? (s.judge + 1) % count : s.judge, want = name(from === p ? (p + 1) % count : from);
      G.leave(s, p); left++; assert.equal(name(s.judge), want); if (s.phase !== 'end') { assert.equal(s.phase, 'dice'); s.players.forEach(p => assert.equal(p.hand.length, 5)); }
    } else if (s.phase === 'dice') { G.roll(s); G.together(s); }
    else if (s.phase === 'collect') {
      assert(!G.playAs(s, s.judge, s.players[s.judge].hand.slice(0, G.need(s))));
      const p = pick(G.others(s).filter(i => !s.plays.some(x => x.p === i)));
      assert(G.playAs(s, p, s.players[p].hand.slice(0, G.need(s))));
    } else if (s.phase === 'table') { assert.deepEqual(s.plays.map(x => x.p), G.others(s)); G.award(s, pick(G.others(s))); }
    else if (s.phase === 'assign') { const o = G.others(s); s.table.forEach((c, i) => G.assign(s, c, o[i])); assert(G.reveal(s)); }
    else G.next(s);
    check();
  }
}
console.log('OK', ends, kinds, left + 'x jemand gegangen');

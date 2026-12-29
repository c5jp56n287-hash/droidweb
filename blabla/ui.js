{
  const $ = q => document.querySelector(q), app = $('#app'), top_ = $('#top'), zoom = $('#zoom'), menu = $('#menu');
  const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('blabla-' + k)); } catch { return null; } },
    set(k, v) { try { v === null ? localStorage.removeItem('blabla-' + k) : localStorage.setItem('blabla-' + k, JSON.stringify(v)); } catch { } },
  };
  const COLORS = ['#ff8a5c', '#7ee0ff', '#ffe066', '#b6f07c', '#e3a8ff'];
  const KIND = {
    asso: { name: 'Assoziation', icon: 'puzzle-piece', color: '#ffc928', how: 'Legt eine Handkarte, die zur offenen Karte passt. Danach erklärt ihr die Verbindung. Die beste Erklärung gewinnt.', pick: 'Welche Karte passt dazu?' },
    story: { name: 'Geschichte', icon: 'open-book', color: '#4fd0b0', how: 'Wählt 2 Handkarten und erzählt damit eine Geschichte rund um die offene Karte. Die beste Geschichte gewinnt.', pick: 'Wähle 2 Karten für deine Geschichte' },
    self: { name: 'Selbstporträt', icon: 'mirror', color: '#ff8fae', how: 'Legt verdeckt die Karte ab, die euch am besten beschreibt. Dann wird geraten, welche Karte zu wem gehört.', pick: 'Welche Karte beschreibt dich am besten?' },
  };
  const icon = n => `<svg viewBox="0 0 32 32" aria-hidden="true">${ICONS[n]}</svg>`;
  const zoomIcon = '<svg viewBox="0 0 16 16" fill="none" stroke="#191c4a" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="6.5" cy="6.5" r="4.5"/><path d="m10 10 4 4"/></svg>';
  const setupDefaults = { names: ['', '', ''], judge: 0, goal: { type: 'points', value: 5 }, time: 20, points: 5, storyPoints: 1 };

  let s = store.get('game'), setup = { ...setupDefaults, ...store.get('setup') };
  if (s?.v !== 1) s = null;
  if (s?.phase === 'pick') s.phase = 'pass';              // after a restart never show a hand straight away
  if (s?.phase === 'assign') s.phase = 'passJudge';
  let picked = [], active = null, rolling = false, home = true, last = '';

  const P = i => s.players[i], name = i => esc(P(i).name);
  const who = (i, big = '') => `<span class="who ${big}" style="--p:${COLORS[i]}" aria-hidden="true">${esc([...P(i).name][0].toUpperCase())}</span>`;
  const slot = (id, { act = '', on = false, badge = '', big = true } = {}) => `<div class="slot ${on ? 'on' : ''}">${badge ? `<span class="n">${badge}</span>` : ''}<button class="card" data-a="${act || 'zoom'}" data-id="${id}" ${act ? `aria-pressed="${on}"` : ''}>${cardSvg(id)}</button>${act && big ? `<button class="zoom" data-a="zoom" data-id="${id}" aria-label="Karte groß ansehen">${zoomIcon}</button>` : ''}</div>`;
  const go = (a, text, off) => `<button class="go" data-a="${a}" ${off ? 'disabled' : ''}>${text}</button>`;
  const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' und ' + a.at(-1);
  const points = n => n === 1 ? '1 Punkt' : n + ' Punkte';

  const SCREENS = {
    home() {
      return ['home', `<div class="hero">${[0, 5, 11].map(i => slot(i)).join('')}</div><h1 class="title">Bla Bla Bla</h1>
        ${s && s.phase !== 'end' ? `<div class="set">${go('resume', 'Weiterspielen')}<p class="sub" style="text-align:center">Runde ${s.round} mit ${list(s.players.map(p => esc(p.name)))}</p></div>` : ''}
        <section class="set"><h2>Wer spielt mit?</h2><p class="sub" style="margin:0 0 12px">Tragt euch so ein, wie ihr im Kreis sitzt. Die Krone bekommt, wer am ältesten ist und deshalb zuerst Richter wird.</p>
        <div role="radiogroup" aria-label="Wer ist am ältesten?">${setup.names.map((n, i) => `<div class="row"><button class="old" data-a="old" data-id="${i}" role="radio" aria-checked="${setup.judge === i}" aria-label="Spieler ${i + 1} ist am ältesten">${icon('crown')}</button><input id="name-${i}" data-name="${i}" value="${esc(n)}" placeholder="Name ${i + 1}" maxlength="14" autocomplete="off" autocapitalize="words" enterkeyhint="next" aria-label="Name ${i + 1}">${setup.names.length > 3 ? `<button class="del" data-a="del" data-id="${i}" aria-label="Spieler ${i + 1} entfernen">×</button>` : ''}</div>`).join('')}</div>
        ${setup.names.length < 5 ? '<button class="link" data-a="add">Noch jemand spielt mit</button>' : ''}</section>
        <section class="set"><h2>Wann ist Schluss?</h2>
        <div class="seg" role="radiogroup" aria-label="Spielende"><button role="radio" data-a="goal" data-id="points" aria-checked="${setup.goal.type === 'points'}">Nach Punkten</button><button role="radio" data-a="goal" data-id="time" aria-checked="${setup.goal.type === 'time'}">Nach Zeit</button></div>
        <div class="step"><button data-a="less" aria-label="Weniger">−</button><output>${setup.goal.type === 'points' ? points(setup.points) : setup.time + ' Minuten'}</output><button data-a="more" aria-label="Mehr">+</button></div></section>
        <section class="set"><h2>Was zählt die beste Geschichte?</h2>
        <div class="seg" role="radiogroup" aria-label="Punkte für die Geschichte">${[1, 2].map(n => `<button role="radio" data-a="story" data-id="${n}" aria-checked="${setup.storyPoints === n}">${points(n)}</button>`).join('')}</div></section>
        <div class="set" style="text-align:center"><button class="link" data-a="menu">Spielregeln lesen</button></div>
        <div class="foot"><p id="err" role="alert" style="text-align:center"></p>${go('new', s && s.phase !== 'end' ? 'Neues Spiel starten' : 'Spiel starten')}</div>`];
    },
    dice() {
      const faces = [['asso', 'rotateY(0deg)'], ['story', 'rotateY(90deg)'], ['self', 'rotateY(180deg)'], ['asso', 'rotateY(270deg)'], ['story', 'rotateX(90deg)'], ['self', 'rotateX(-90deg)']];
      return ['home', `<div class="mid"><div><h1>${name(s.judge)} würfelt</h1><p class="sub">und ist in dieser Runde Richter.</p></div>
        <button class="dice" data-a="roll" aria-label="Würfeln"><div class="cube">${faces.map(([k, t]) => `<i style="background:${KIND[k].color};transform:${t} translateZ(75px)">${icon(KIND[k].icon)}</i>`).join('')}</div></button></div>
        <div class="foot">${go('roll', 'Würfeln')}</div>`];
    },
    intro() {
      const k = KIND[s.kind];
      return [s.kind, `<div class="mid"><div class="sym pop">${icon(k.icon)}</div><div><h1>${k.name}</h1><p class="sub">${k.how}</p></div>
        ${s.open === null ? '' : `<div class="open" style="margin-top:0">${slot(s.open)}</div>`}</div>
        <div class="foot">${go('start', 'Los geht’s')}</div>`];
    },
    pass: () => handover(Game.picker(s), s.kind === 'self' ? 'Du wählst geheim deine Karte. Alle anderen schauen weg.' : 'Du wählst aus deinen Handkarten. Alle anderen schauen weg.', 'take'),
    passJudge: () => handover(s.judge, 'Alle Karten liegen gemischt bereit. Jetzt ordnest du sie zu.', 'judge'),
    pick() {
      const n = Game.need(s), p = Game.picker(s);
      return [s.kind, `<h1 style="font-size:26px">${KIND[s.kind].pick}</h1>
        ${s.open === null ? '' : `<div class="open s">${slot(s.open)}</div>`}
        <div class="hand">${P(p).hand.map(c => slot(c, { act: 'pick', on: picked.includes(c), badge: picked.includes(c) ? (n > 1 ? picked.indexOf(c) + 1 : '✓') : '' })).join('')}</div>
        <div class="foot">${go('play', picked.length === n ? 'Verdeckt ablegen' : n > 1 ? `${picked.length} von 2 gewählt` : 'Tippe eine Karte an', picked.length !== n)}</div>`];
    },
    table() {
      const story = s.kind === 'story';
      return [s.kind, `<h1 style="font-size:28px">${story ? 'Erzählt eure Geschichten' : 'Erklärt eure Karten'}</h1><p class="sub">Legt das Handy in die Mitte. Reihum ${story ? 'erzählt' : 'erklärt'} ihr, dann wählt ${name(s.judge)} ${story ? 'die beste Geschichte' : 'die beste Erklärung'}.</p>
        <div class="open t">${slot(s.open)}</div>
        <div class="plays">${s.plays.map(x => `<div class="play ${active === x.p ? 'on' : ''}"><button class="lab" data-a="winner" data-id="${x.p}" aria-pressed="${active === x.p}">${who(x.p)}<span>${name(x.p)}</span></button><div class="cs">${x.cards.map(c => slot(c)).join('')}</div></div>`).join('')}</div>
        <div class="foot">${go('award', active === null ? `${name(s.judge)}: Tippe auf einen Namen` : `${name(active)} gewinnt`, active === null)}</div>`];
    },
    assign() {
      const done = s.table.every(c => s.guess[c] !== undefined), used = Object.values(s.guess);
      return ['self', `<h1 style="font-size:28px">Wem gehört welche Karte?</h1><p class="sub">Tippe eine Karte an und dann den Namen, der dazu passt.</p>
        <div class="plays self">${s.table.map(c => `<div class="play ${active === c ? 'cur' : ''}">${slot(c, { act: 'card' })}<button class="lab" data-a="card" data-id="${c}">${s.guess[c] === undefined ? '<span>Noch offen</span>' : who(s.guess[c]) + `<span>${name(s.guess[c])}</span>`}</button></div>`).join('')}</div>
        <div class="foot"><div class="chips">${Game.others(s).map(p => `<button class="chip ${used.includes(p) ? 'used' : ''}" data-a="assign" data-id="${p}">${who(p)}${name(p)}</button>`).join('')}</div>${go('reveal', 'Auflösen', !done)}</div>`];
    },
    result() {
      const r = s.result, gains = Object.entries(r.gains), next = (s.judge + 1) % s.players.length;
      const text = r.rows ? (gains.length ? `${r.rows.filter(x => x.hit).length} von ${r.rows.length} erkannt` : 'Niemand wurde erkannt') : `${name(r.winner)} gewinnt die Runde`;
      const winPlay = !r.rows && s.plays.find(x => x.p === r.winner);
      return [s.kind, `<div class="mid"><h1>${text}</h1>
        ${r.rows ? `<div class="plays self" style="padding:0">${r.rows.map(x => `<div class="play ${x.hit ? 'on' : ''}">${slot(x.card)}<div class="lab">${who(x.owner)}<span>${name(x.owner)}</span></div><small style="padding:0 0 4px">${x.hit ? 'Erkannt!' : `Geraten: ${name(x.guess)}`}</small></div>`).join('')}</div>`
        : `<div class="pop" style="width:min(19vh,40vw,190px)">${slot(s.open)}</div><p class="gain">${points(r.gains[r.winner])} für ${winPlay.cards.length > 1 ? 'die beste Geschichte' : 'die beste Erklärung'}</p>`}
        ${r.rows && gains.length ? `<p class="gain">${list(gains.map(([p, n]) => `${name(p)} +${n}`))}</p>` : ''}${board()}</div>
        <div class="foot">${go('next', s.over ? 'Zum Endstand' : `Nächste Runde: ${name(next)}`)}</div>`];
    },
    end() {
      const w = Game.winners(s), why = { points: 'Die Zielpunktzahl ist erreicht.', time: 'Die Spielzeit ist um.', deck: 'Der Kartenstapel ist fast leer.', quit: 'Ihr habt das Spiel beendet.' }[s.over];
      return ['home', `<div class="mid"><div class="sym pop">${icon('trophy')}</div><div><h1>${w.length ? `${list(w.map(name))} ${w.length > 1 ? 'gewinnen gemeinsam' : 'gewinnt'}` : 'Keine Punkte, aber viel Bla Bla'}</h1><p class="sub">${why}</p></div>${board()}</div>
        ${s.players.map((p, i) => p.won.length ? `<section class="won"><h2>${who(i)}${esc(p.name)}</h2><div class="all">${p.won.map(c => slot(c)).join('')}</div></section>` : '').join('')}
        <div class="foot">${go('again', 'Nochmal mit allen')}<button class="link" data-a="home">Zum Start</button></div>`];
    },
  };
  const handover = (p, text, act) => [s.kind, `<div class="mid">${who(p, 'big pop')}<div><h1>Gib das Handy an ${name(p)}</h1><p class="sub">${text}</p></div></div><div class="foot">${go(act, `Ich bin ${name(p)}`)}</div>`];
  function board() {
    const max = Math.max(1, s.goal.type === 'points' ? s.goal.value : 0, ...s.players.map(p => p.won.length));
    return `<div class="board">${s.players.map((p, i) => ({ p, i })).sort((a, b) => b.p.won.length - a.p.won.length).map(({ p, i }) => `<div>${who(i)}<span>${esc(p.name)}</span><span class="bar" style="--p:${COLORS[i]};padding:0">${p.won.length ? `<i style="width:${p.won.length / max * 100}%"></i>` : ''}</span><b>${p.won.length}</b></div>`).join('')}</div>`;
  }
  const status = () => s.goal.type === 'points' ? `Ziel: ${s.goal.value}` : s.elapsed >= s.goal.value * 60 ? 'Letzte Runde' : `Noch ${Math.ceil(s.goal.value - s.elapsed / 60)} Min.`;

  function render() {
    const view = home || !s ? 'home' : s.phase, [color, html] = SCREENS[view]();
    document.body.dataset.c = color;
    $('meta[name=theme-color]').content = getComputedStyle(document.body).getPropertyValue('--bg').trim();
    top_.hidden = view === 'home' || view === 'end';
    if (!top_.hidden) top_.innerHTML = `<div class="pts">${s.players.map((p, i) => `<span class="pt" aria-label="${esc(p.name)}: ${points(p.won.length)}">${who(i)}<b>${p.won.length}</b></span>`).join('')}</div><span id="status">${status()}</span><button data-a="menu" aria-label="Menü"><svg viewBox="0 0 20 20" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M2 4h16M2 10h16M2 16h16"/></svg></button>`;
    app.innerHTML = html;
    const key = view + (s ? s.round + '-' + s.turn : '');
    if (key !== last) { last = key; scrollTo(0, 0); app.focus({ preventScroll: true }); }
  }
  const save = () => { store.set('game', s); store.set('setup', setup); };
  function newGame(names, judge) {
    s = Game.create({ names, judge, goal: { type: setup.goal.type, value: setup.goal.type === 'points' ? setup.points : setup.time }, storyPoints: setup.storyPoints, cards: CARDS.length });
    home = false; picked = []; active = null; keepAwake();
  }

  let asked = false;
  function openMenu() {
    asked = false;
    menu.innerHTML = `<h1>So geht’s</h1>
      <p class="sub">Alle haben 5 Karten. Reihum ist jemand Richter und würfelt eins von drei Spielen. Das Handy wandert im Kreis.</p>
      ${Game.KINDS.map(k => `<h2>${icon(KIND[k].icon)}${KIND[k].name}</h2><p>${KIND[k].how} ${{ asso: 'Das gibt 1 Punkt.', story: 'Das gibt 1 oder 2 Punkte, wie ihr es am Anfang festlegt.', self: 'Für jeden Treffer bekommen der Richter und die erkannte Person je 1 Punkt.' }[k]}</p>`).join('')}
      <h2>Ende</h2><p>Nach jeder Runde füllen alle auf 5 Karten auf, und der Nächste wird Richter. Ist die Punktzahl oder die Zeit erreicht, endet das Spiel nach der laufenden Runde. Bei Gleichstand gewinnt ihr gemeinsam.</p>
      <button class="x main" data-a="close">${home ? 'Verstanden' : 'Weiterspielen'}</button>${home ? '' : '<button class="x" data-a="home">Zum Start (Spiel bleibt gespeichert)</button><button class="x" data-a="quit">Spiel beenden und auswerten</button>'}
      <p style="font-size:13px;margin-top:16px">Bildsymbole: Fluent Emoji von Microsoft (MIT-Lizenz). Schrift: Grandstander (Open Font License).</p>`;
    menu.showModal(); menu.scrollTop = 0;
  }

  const ACT = {
    zoom(id) { zoom.innerHTML = `<button class="card" data-a="close" aria-label="Schließen">${cardSvg(id)}</button>`; zoom.showModal(); return false; },
    close() { zoom.close(); menu.close(); return false; },
    menu() { openMenu(); return false; },
    home() { menu.close(); home = true; },
    quit(_, el) { if (!asked) { asked = true; el.textContent = 'Wirklich beenden? Nochmal tippen'; return false; } menu.close(); Game.quit(s); },
    resume() { home = false; keepAwake(); },
    old(id) { setup.judge = id; },
    del(id) { setup.names.splice(id, 1); if (setup.judge >= id && setup.judge > 0 && (setup.judge > id || setup.judge === setup.names.length)) setup.judge--; },
    add() { setup.names.push(''); setTimeout(() => $(`#name-${setup.names.length - 1}`)?.focus()); },
    goal(_, el) { setup.goal.type = el.dataset.id; },
    less() { setup.goal.type === 'points' ? setup.points = Math.max(1, setup.points - 1) : setup.time = Math.max(5, setup.time - 5); },
    more() { setup.goal.type === 'points' ? setup.points = Math.min(20, setup.points + 1) : setup.time = Math.min(90, setup.time + 5); },
    story(n) { setup.storyPoints = n; },
    new() {
      const names = setup.names.map(n => n.trim()), empty = names.indexOf(''), low = names.map(n => n.toLowerCase());
      if (empty >= 0) { $('#err').textContent = 'Bitte tragt alle Namen ein.'; $(`#name-${empty}`).focus(); return false; }
      if (new Set(low).size < low.length) { $('#err').textContent = 'Zwei Namen sind gleich. Macht sie bitte unterscheidbar.'; return false; }
      newGame(names, setup.judge);
    },
    again() { newGame(s.players.map(p => p.name), (s.judge + 1) % s.players.length); },
    roll() {
      if (rolling) return false;
      rolling = true; Game.roll(s); save();
      const still = matchMedia('(prefers-reduced-motion:reduce)').matches;
      const [x, y] = { asso: [0, 0], story: [0, -90], self: [0, -180] }[s.kind];
      $('.cube').style.transform = `rotateX(${x + 720}deg) rotateY(${y + 1080}deg)`;
      navigator.vibrate?.(60); $('.go').disabled = true;
      setTimeout(() => { rolling = false; if (!home) render(); }, still ? 0 : 2100);
      return false;
    },
    start() { Game.start(s); },
    take() { picked = []; Game.take(s); },
    pick(c) {
      if (picked.includes(c)) picked = picked.filter(x => x !== c);
      else if (Game.need(s) === 1) picked = [c];
      else if (picked.length < 2) picked.push(c);
    },
    play() { Game.play(s, picked); picked = []; active = null; },
    judge() { Game.judgeTakes(s); active = s.table.find(c => s.guess[c] === undefined) ?? null; },
    winner(p) { active = p; },
    award() { Game.award(s, active); active = null; },
    card(c) { active = c; },
    assign(p) { if (active === null) return false; Game.assign(s, active, p); active = s.table.find(c => s.guess[c] === undefined) ?? active; },
    reveal() { Game.reveal(s); active = null; },
    next() { Game.next(s); },
  };
  document.addEventListener('click', e => {
    if (e.target === zoom || e.target === menu) return e.target.close();
    const el = e.target.closest('[data-a]');
    if (!el || el.disabled || (rolling && !el.closest('dialog') && el.dataset.a !== 'menu')) return;
    if (ACT[el.dataset.a](+el.dataset.id, el) !== false) { save(); render(); }
  });
  document.addEventListener('input', e => { if (e.target.dataset.name) { setup.names[e.target.dataset.name] = e.target.value; $('#err').textContent = ''; store.set('setup', setup); } });
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset?.name) { const n = $(`#name-${+e.target.dataset.name + 1}`); n ? n.focus() : e.target.blur(); } });

  // Playing time only runs while the game is on screen.
  let tick = Date.now();
  setInterval(() => {
    const now = Date.now(), d = (now - tick) / 1000; tick = now;
    if (!s || home || s.phase === 'end' || document.hidden || d > 5) return;
    s.elapsed += d;
    const el = $('#status'); if (el && el.textContent !== status()) { el.textContent = status(); store.set('game', s); }
  }, 1000);
  async function keepAwake() { try { await navigator.wakeLock?.request('screen'); } catch { } }
  document.addEventListener('visibilitychange', () => { if (document.hidden) store.set('game', s); else if (s && !home) keepAwake(); });

  render();
  if (location.protocol === 'https:' && window === window.top) navigator.serviceWorker?.register('sw.js').catch(() => { });
}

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
  let picked = [], active = null, rolling = false, home = true, last = '', shown = '';

  // Several phones: `online` is {code, room}; then `s` is the game inside the room, and changes go through Net.
  let online = null, joining = null, busy = false, linked = Net.available ? Net.code(location.hash.slice(1)) : null, introSeen = '';
  let myId = store.get('id');
  if (!myId) store.set('id', myId = [...crypto.getRandomValues(new Uint32Array(3))].map(n => n.toString(36)).join(''));
  if (linked) setup.mode = 'many';
  const many = () => Net.available && setup.mode === 'many';
  const me = () => online.room.members.findIndex(m => m.id === myId);
  const mine = p => !online || p === me();
  const isHost = () => online.room.host === myId;
  const introKey = () => online.room.started + '-' + s.round;

  const P = i => s.players[i], name = i => esc(P(i).name);
  const badge = (n, i, big = '') => `<span class="who ${big}" style="--p:${COLORS[i]}" aria-hidden="true">${esc([...n.trim()][0].toUpperCase())}</span>`;
  const who = (i, big) => badge(P(i).name, i, big);
  const hold = t => `<p class="hold">${t}</p>`;
  const slot = (id, { act = '', on = false, badge = '', big = true } = {}) => `<div class="slot ${on ? 'on' : ''}">${badge ? `<span class="n">${badge}</span>` : ''}<button class="card" data-a="${act || 'zoom'}" data-id="${id}" ${act ? `aria-pressed="${on}"` : ''}>${cardSvg(id)}</button>${act && big ? `<button class="zoom" data-a="zoom" data-id="${id}" aria-label="Karte groß ansehen">${zoomIcon}</button>` : ''}</div>`;
  const go = (a, text, off) => `<button class="go" data-a="${a}" ${off ? 'disabled' : ''}>${text}</button>`;
  const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' und ' + a.at(-1);
  const points = n => n === 1 ? '1 Punkt' : n + ' Punkte';

  const options = () => `<section class="set"><h2>Wann ist Schluss?</h2>
        <div class="seg" role="radiogroup" aria-label="Spielende"><button role="radio" data-a="goal" data-id="points" aria-checked="${setup.goal.type === 'points'}">Nach Punkten</button><button role="radio" data-a="goal" data-id="time" aria-checked="${setup.goal.type === 'time'}">Nach Zeit</button></div>
        <div class="step"><button data-a="less" aria-label="Weniger">−</button><output>${setup.goal.type === 'points' ? points(setup.points) : setup.time + ' Minuten'}</output><button data-a="more" aria-label="Mehr">+</button></div></section>
        <section class="set"><h2>Was zählt die beste Geschichte?</h2>
        <div class="seg" role="radiogroup" aria-label="Punkte für die Geschichte">${[1, 2].map(n => `<button role="radio" data-a="story" data-id="${n}" aria-checked="${setup.storyPoints === n}">${points(n)}</button>`).join('')}</div></section>`;

  const SCREENS = {
    home() {
      return ['home', `<div class="hero">${[0, 5, 11].map(i => slot(i)).join('')}</div><h1 class="title">Bla Bla Bla</h1>
        ${Net.available ? `<div class="set"><div class="seg" role="radiogroup" aria-label="Spielweise"><button role="radio" data-a="mode" data-id="one" aria-checked="${!many()}">Ein Handy für alle</button><button role="radio" data-a="mode" data-id="many" aria-checked="${many()}">Jeder am eigenen</button></div></div>` : ''}
        ${many() ? homeMany() : `
        ${s && s.phase !== 'end' ? `<div class="set">${go('resume', 'Weiterspielen')}<p class="sub" style="text-align:center">Runde ${s.round} mit ${list(s.players.map(p => esc(p.name)))}</p></div>` : ''}
        <section class="set"><h2>Wer spielt mit?</h2><p class="sub" style="margin:0 0 12px">Tragt euch so ein, wie ihr im Kreis sitzt. Die Krone bekommt, wer am ältesten ist und deshalb zuerst Richter wird.</p>
        <div role="radiogroup" aria-label="Wer ist am ältesten?">${setup.names.map((n, i) => `<div class="row"><button class="old" data-a="old" data-id="${i}" role="radio" aria-checked="${setup.judge === i}" aria-label="Spieler ${i + 1} ist am ältesten">${icon('crown')}</button><input id="name-${i}" data-name="${i}" value="${esc(n)}" placeholder="Name ${i + 1}" maxlength="14" autocomplete="off" autocapitalize="words" enterkeyhint="next" aria-label="Name ${i + 1}">${setup.names.length > 3 ? `<button class="del" data-a="del" data-id="${i}" aria-label="Spieler ${i + 1} entfernen">×</button>` : ''}</div>`).join('')}</div>
        ${setup.names.length < 5 ? '<button class="link" data-a="add">Noch jemand spielt mit</button>' : ''}</section>
        ${options()}
        <div class="set" style="text-align:center"><button class="link" data-a="menu">Spielregeln lesen</button></div>
        <div class="foot"><p id="err" role="alert" style="text-align:center"></p>${go('new', s && s.phase !== 'end' ? 'Neues Spiel starten' : 'Spiel starten')}</div>`}`];
    },
    dice() {
      const faces = [['asso', 'rotateY(0deg)'], ['story', 'rotateY(90deg)'], ['self', 'rotateY(180deg)'], ['asso', 'rotateY(270deg)'], ['story', 'rotateX(90deg)'], ['self', 'rotateX(-90deg)']];
      return ['home', `<div class="mid"><div><h1>${online && mine(s.judge) ? 'Du würfelst' : name(s.judge) + ' würfelt'}</h1><p class="sub">und ${online && mine(s.judge) ? 'bist' : 'ist'} in dieser Runde Richter.</p></div>
        <button class="dice" data-a="roll" aria-label="Würfeln" ${mine(s.judge) ? '' : 'disabled'}><div class="cube">${faces.map(([k, t]) => `<i style="background:${KIND[k].color};transform:${t} translateZ(75px)">${icon(KIND[k].icon)}</i>`).join('')}</div></button></div>
        <div class="foot">${mine(s.judge) ? go('roll', 'Würfeln') : hold(`Warte auf ${name(s.judge)}`)}</div>`];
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
      const n = Game.need(s), p = online ? me() : Game.picker(s);
      return [s.kind, `<h1 style="font-size:26px">${KIND[s.kind].pick}</h1>
        ${s.open === null ? '' : `<div class="open s">${slot(s.open)}</div>`}
        <div class="hand">${P(p).hand.map(c => slot(c, { act: 'pick', on: picked.includes(c), badge: picked.includes(c) ? (n > 1 ? picked.indexOf(c) + 1 : '✓') : '' })).join('')}</div>
        <div class="foot">${go('play', picked.length === n ? 'Verdeckt ablegen' : n > 1 ? `${picked.length} von 2 gewählt` : 'Tippe eine Karte an', picked.length !== n)}</div>`];
    },
    table() {
      const story = s.kind === 'story', judge = mine(s.judge), lab = judge ? 'button' : 'div';
      return [s.kind, `<h1 style="font-size:28px">${story ? 'Erzählt eure Geschichten' : 'Erklärt eure Karten'}</h1><p class="sub">${online ? '' : 'Legt das Handy in die Mitte. '}Reihum ${story ? 'erzählt' : 'erklärt'} ihr, dann ${online && judge ? 'wählst du' : `wählt ${name(s.judge)}`} ${story ? 'die beste Geschichte' : 'die beste Erklärung'}.</p>
        <div class="open t">${slot(s.open)}</div>
        <div class="plays">${s.plays.map(x => `<div class="play ${active === x.p ? 'on' : ''}"><${lab} class="lab" ${judge ? `data-a="winner" data-id="${x.p}" aria-pressed="${active === x.p}"` : ''}>${who(x.p)}<span>${name(x.p)}</span></${lab}><div class="cs">${x.cards.map(c => slot(c)).join('')}</div></div>`).join('')}</div>
        <div class="foot">${judge ? go('award', active === null ? `${online ? '' : name(s.judge) + ': '}Tippe auf einen Namen` : `${name(active)} gewinnt`, active === null) : hold(`${name(s.judge)} entscheidet`)}</div>`];
    },
    assign() {
      if (!mine(s.judge)) return ['self', `<h1 style="font-size:28px">Wem gehört welche Karte?</h1><p class="sub">${name(s.judge)} ordnet die Karten gerade zu. Nichts verraten!</p>
        <div class="plays self">${s.table.map(c => `<div class="play">${slot(c)}</div>`).join('')}</div><div class="foot">${hold(`Warte auf ${name(s.judge)}`)}</div>`];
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
        <div class="foot">${s.over ? go('next', 'Zum Endstand') : !online ? go('next', `Nächste Runde: ${name(next)}`) : mine(next) ? go('next', 'Nächste Runde: Du würfelst') : hold(`Gleich würfelt ${name(next)}`)}</div>`];
    },
    connect: () => ['home', `<div class="mid"><h1>Verbinde mit Runde ${online.code}</h1></div><div class="foot"><button class="link" data-a="away">Abbrechen</button></div>`],
    seats: () => ['home', `<div class="mid"><div><h1>Das Spiel läuft schon</h1><p class="sub">Warst du schon dabei? Dann tippe auf deinen Namen und spiel hier weiter.</p></div><div class="chips">${joining.room.members.map((m, i) => `<button class="chip" data-a="seat" data-id="${i}">${badge(m.name, i)}${esc(m.name)}</button>`).join('')}</div><p class="sub">Neue können bei der nächsten Partie einsteigen.</p></div><div class="foot"><button class="link" data-a="noseat">Zurück</button></div>`],
    room() {
      const r = online.room, host = isHost(), n = r.members.length;
      return ['home', `<div class="mid" style="flex:none;gap:10px"><h1 style="font-size:28px">Eure Runde</h1><p class="code">${online.code}</p><button class="chip" data-a="share" style="padding:4px 22px 0">Freunde einladen</button></div>
        <section class="set"><h2>Wer spielt mit?</h2><p class="sub" style="margin:0 0 12px">${host ? 'Gib der ältesten Person die Krone. Sie wird zuerst Richter.' : 'Wer die Krone hat, wird zuerst Richter.'}</p>
        ${r.members.map((m, i) => `<div class="row m">${host ? `<button class="old" data-a="old" data-id="${i}" role="radio" aria-checked="${r.setup.judge === i}" aria-label="${esc(m.name)} fängt an">${icon('crown')}</button>` : `<span class="old" role="img" aria-checked="${r.setup.judge === i}" aria-label="${r.setup.judge === i ? 'Fängt an' : ''}">${icon('crown')}</span>`}${badge(m.name, i)}<span>${esc(m.name)}${m.id === myId ? ' (du)' : ''}</span>${host && m.id !== myId ? `<button class="del" data-a="kick" data-id="${i}" aria-label="${esc(m.name)} entfernen">×</button>` : ''}</div>`).join('')}
        ${n < 3 ? `<div class="row"><div class="free">${n === 2 ? 'Noch eine Person fehlt' : 'Noch 2 Personen fehlen'}</div></div>` : ''}</section>
        ${host ? options() : `<section class="set"><h2>So spielt ihr</h2><p>${r.setup.goal.type === 'points' ? `Bis ${points(r.setup.goal.value)}` : `${r.setup.goal.value} Minuten`}, die beste Geschichte zählt ${points(r.setup.storyPoints === 2 ? 2 : 1)}.</p></section>`}
        <div class="set" style="text-align:center"><button class="link" data-a="menu">Spielregeln und Runde verlassen</button></div>
        <div class="foot">${host ? go('begin', n < 3 ? 'Ihr braucht mindestens 3' : `Zu ${['dritt', 'viert', 'fünft'][n - 3]} starten`, n < 3) : hold(`${esc((r.members.find(m => m.id === r.host) || r.members[0]).name)} startet das Spiel`)}</div>`];
    },
    wait() {
      const judge = mine(s.judge);
      return [s.kind, `<div class="mid"><div><h1>${judge ? 'Alle wählen ihre Karten' : s.kind === 'story' ? 'Deine Karten liegen' : 'Deine Karte liegt'}</h1><p class="sub">${judge ? 'Du bist Richter und legst selbst keine Karte.' : 'Gleich geht es weiter.'}</p></div>
        ${s.open === null ? '' : `<div class="open s" style="margin:0">${slot(s.open)}</div>`}
        <div class="state">${Game.others(s).map(p => `<div>${who(p)}<span>${name(p)}</span><span>${s.plays.some(x => x.p === p) ? 'fertig' : 'wählt noch'}</span></div>`).join('')}</div></div>`];
    },
    end() {
      const w = Game.winners(s), why = { points: 'Die Zielpunktzahl ist erreicht.', time: 'Die Spielzeit ist um.', deck: 'Der Kartenstapel ist fast leer.', quit: 'Ihr habt das Spiel beendet.' }[s.over];
      return ['home', `<div class="mid"><div class="sym pop">${icon('trophy')}</div><div><h1>${w.length ? `${list(w.map(name))} ${w.length > 1 ? 'gewinnen gemeinsam' : 'gewinnt'}` : 'Keine Punkte, aber viel Bla Bla'}</h1><p class="sub">${why}</p></div>${board()}</div>
        ${s.players.map((p, i) => p.won.length ? `<section class="won"><h2>${who(i)}${esc(p.name)}</h2><div class="all">${p.won.map(c => slot(c)).join('')}</div></section>` : '').join('')}
        <div class="foot">${online ? `${go('lobby', 'Nochmal spielen')}<button class="link" data-a="leave">Runde verlassen</button>` : `${go('again', 'Nochmal mit allen')}<button class="link" data-a="home">Zum Start</button>`}</div>`];
    },
  };
  function homeMany() {
    const room = store.get('room');
    return `${room && !linked ? `<div class="set">${go('rejoin', 'Zurück in Runde ' + esc(room))}</div>` : ''}
      <section class="set"><h2>Wie heißt du?</h2><div class="row"><input id="me" data-field="me" value="${esc(setup.me || '')}" placeholder="Dein Name" maxlength="14" autocomplete="off" autocapitalize="words" aria-label="Dein Name"></div></section>
      ${linked ? `<section class="set"><h2>Du bist eingeladen</h2><p class="code">${linked}</p><button class="link" data-a="unlink">Andere Runde</button></section>`
      : `<section class="set"><h2>Mitspielen</h2><p class="sub" style="margin:0 0 12px">Gib den Code ein, den du bekommen hast.</p><div class="row"><input id="code" data-field="code" value="${esc(setup.code || '')}" placeholder="Code" maxlength="5" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" aria-label="Code der Runde"><button class="chip" data-a="join">Mitspielen</button></div></section>`}
      <p class="sub" style="font-size:15px">Namen und Spielstand laufen über Google Firebase. Spitznamen reichen. Wer den Code kennt, kann mitspielen.</p>
      <div class="set" style="text-align:center"><button class="link" data-a="menu">Spielregeln lesen</button></div>
      <div class="foot"><p id="err" role="alert" style="text-align:center"></p>${linked ? go('join', 'Mitspielen') : go('create', 'Neue Runde eröffnen')}</div>`;
  }
  const handover = (p, text, act) => [s.kind, `<div class="mid">${who(p, 'big pop')}<div><h1>Gib das Handy an ${name(p)}</h1><p class="sub">${text}</p></div></div><div class="foot">${go(act, `Ich bin ${name(p)}`)}</div>`];
  function board() {
    const max = Math.max(1, s.goal.type === 'points' ? s.goal.value : 0, ...s.players.map(p => p.won.length));
    return `<div class="board">${s.players.map((p, i) => ({ p, i })).sort((a, b) => b.p.won.length - a.p.won.length).map(({ p, i }) => `<div>${who(i)}<span>${esc(p.name)}</span><span class="bar" style="--p:${COLORS[i]};padding:0">${p.won.length ? `<i style="width:${p.won.length / max * 100}%"></i>` : ''}</span><b>${p.won.length}</b></div>`).join('')}</div>`;
  }
  const elapsed = () => online ? (Net.now() - online.room.started) / 1000 : s.elapsed;
  const status = () => s.goal.type === 'points' ? `Ziel: ${s.goal.value}` : elapsed() >= s.goal.value * 60 ? 'Letzte Runde' : `Noch ${Math.ceil(s.goal.value - elapsed() / 60)} Min.`;
  function current() {
    if (!online) return joining ? 'seats' : home || !s ? 'home' : s.phase;
    if (!online.room) return 'connect';
    if (!s) return 'room';
    if (s.phase !== 'collect') return s.phase;
    return introSeen !== introKey() ? 'intro' : mine(s.judge) || s.plays.some(x => x.p === me()) ? 'wait' : 'pick';
  }

  function render() {
    const view = current(), [color, html] = SCREENS[view](), game = !['home', 'seats', 'connect', 'room', 'end'].includes(view);
    document.body.dataset.c = color;
    $('meta[name=theme-color]').content = getComputedStyle(document.body).getPropertyValue('--bg').trim();
    top_.hidden = !game;
    if (!top_.hidden) top_.innerHTML = `<div class="pts">${s.players.map((p, i) => `<span class="pt" aria-label="${esc(p.name)}: ${points(p.won.length)}">${who(i)}<b>${p.won.length}</b></span>`).join('')}</div><span id="status">${status()}</span><button data-a="menu" aria-label="Menü"><svg viewBox="0 0 20 20" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M2 4h16M2 10h16M2 16h16"/></svg></button>`;
    if (html !== shown) app.innerHTML = shown = html;         // unchanged: leave it, a finger may be on it
    const key = view + (s ? s.round + '-' + s.turn : '');
    if (key !== last) { last = key; scrollTo(0, 0); app.focus({ preventScroll: true }); }
  }
  const save = () => { if (!online) store.set('game', s); store.set('setup', setup); };
  function newGame(names, judge) {
    s = Game.create({ names, judge, goal: { type: setup.goal.type, value: setup.goal.type === 'points' ? setup.points : setup.time }, storyPoints: setup.storyPoints, cards: CARDS.length });
    home = false; picked = []; active = null; keepAwake();
  }

  // The dice on screen turns to the result, then the next screen follows.
  function animate() {
    rolling = true;
    const still = matchMedia('(prefers-reduced-motion:reduce)').matches;
    const [x, y] = { asso: [0, 0], story: [0, -90], self: [0, -180] }[s.kind];
    $('.cube').style.transform = `rotateX(${x + 720}deg) rotateY(${y + 1080}deg)`;
    navigator.vibrate?.(60); { const b = $('.go'); if (b) b.disabled = true; }
    setTimeout(() => { rolling = false; render(); }, still ? 0 : 2100);
  }

  let asked = '';
  const sure = (key, el, text = 'Wirklich? Nochmal tippen') => { if (asked === key) return true; asked = key; el.textContent = text; return false; };
  function openMenu() {
    asked = '';
    menu.innerHTML = `<h1>So geht’s</h1>
      <p class="sub">Alle haben 5 Karten. Reihum ist jemand Richter und würfelt eins von drei Spielen. ${many() ? 'Jeder sieht die eigenen Karten auf dem eigenen Handy.' : 'Das Handy wandert im Kreis.'}</p>
      ${Game.KINDS.map(k => `<h2>${icon(KIND[k].icon)}${KIND[k].name}</h2><p>${KIND[k].how} ${{ asso: 'Das gibt 1 Punkt.', story: 'Das gibt 1 oder 2 Punkte, wie ihr es am Anfang festlegt.', self: 'Für jeden Treffer bekommen der Richter und die erkannte Person je 1 Punkt.' }[k]}</p>`).join('')}
      <h2>Ende</h2><p>Nach jeder Runde füllen alle auf 5 Karten auf, und der Nächste wird Richter. Ist die Punktzahl oder die Zeit erreicht, endet das Spiel nach der laufenden Runde. Bei Gleichstand gewinnt ihr gemeinsam.</p>
      <button class="x main" data-a="close">${home && !online ? 'Verstanden' : 'Weiterspielen'}</button>${online ? menuMany() : home ? '' : '<button class="x" data-a="home">Zum Start (Spiel bleibt gespeichert)</button><button class="x" data-a="quit">Spiel beenden und auswerten</button>'}
      <p style="font-size:13px;margin-top:16px">Bildsymbole: Fluent Emoji von Microsoft (MIT-Lizenz). Schrift: Grandstander (Open Font License).</p>`;
    menu.showModal(); menu.scrollTop = 0;
  }

  /* ---- several phones ---- */
  let noteTimer, offTimer;
  function note(text, ms = 5000) { const n = $('#note'); clearTimeout(noteTimer); n.textContent = text; n.hidden = !text; if (text && ms) noteTimer = setTimeout(() => { n.hidden = true; }, ms); }
  const onLine = up => { clearTimeout(offTimer); if (up) { if ($('#note').dataset.off) note(''); delete $('#note').dataset.off; } else offTimer = setTimeout(() => { if (online) { $('#note').dataset.off = 1; note('Keine Verbindung. Ich versuche es weiter.', 0); } }, 4000); };
  async function net(job) {
    if (busy) return;
    busy = true; document.body.classList.add('busy');
    try { await Net.load(onLine); await job(); } catch (e) { note(e.message === 'offline' ? 'Keine Verbindung zum Internet. Versuch es gleich nochmal.' : 'Das hat nicht geklappt. Versuch es nochmal.'); }
    busy = false; document.body.classList.remove('busy');
  }
  const myName = () => { const n = (setup.me || '').trim(); if (!n) { $('#err').textContent = 'Bitte trag deinen Namen ein.'; $('#me').focus(); } return n; };
  const roomSetup = () => ({ goal: { type: setup.goal.type, value: setup.goal.type === 'points' ? setup.points : setup.time }, storyPoints: setup.storyPoints });

  async function createRoom(n) {
    const c = await Net.create({ v: 1, host: myId, members: [{ id: myId, name: n }], setup: { ...roomSetup(), judge: 0 }, started: 0, s: null }, store.get('own'));
    store.set('own', c); enter(c);
  }
  async function joinRoom(c, n) {
    const err = t => { const e = $('#err'); if (e) e.textContent = t; }, room = await Net.get(c);
    if (!room) return err('Diese Runde gibt es nicht. Stimmt der Code?');
    if (room.members.some(m => m.id === myId)) return enter(c);
    if (room.s?.phase === 'end') return err('Die Partie ist gerade vorbei. Sobald jemand „Nochmal spielen“ tippt, kannst du dazukommen.');
    if (room.s) { joining = { code: c, room }; return render(); }
    let why = 'Das hat nicht geklappt. Versuch es nochmal.';
    const ok = await Net.act(c, r => {
      if (r.s) { why = 'Das Spiel hat gerade angefangen.'; return false; }
      if (r.members.length >= 5) { why = 'Die Runde ist schon voll. Mehr als 5 geht nicht.'; return false; }
      if (r.members.some(m => m.name.toLowerCase() === n.toLowerCase())) { why = `${n} gibt es in der Runde schon. Nimm einen anderen Namen.`; return false; }
      r.members.push({ id: myId, name: n });
    });
    ok ? enter(c) : err(why);
  }
  async function takeSeat(i) {
    const { code, room } = joining, old = room.members[i].id;
    const ok = await Net.act(code, r => {
      const m = r.members.find(x => x.id === old); if (!m) return false;
      if (r.host === old) r.host = myId;
      m.id = myId;
    });
    if (ok) { joining = null; enter(code); } else note('Der Platz ist nicht mehr frei.');
  }
  async function enter(code) {
    online = { code, room: null }; s = null; joining = null; linked = null; introSeen = '';
    store.set('room', code); history.replaceState(null, '', '#' + code); render(); keepAwake();
    try { await Net.load(onLine); if (online?.code === code) Net.watch(code, update, () => exit('Die Runde ist nicht erreichbar.')); }
    catch { exit('Keine Verbindung zum Internet.', true); }
  }
  // Back to the start screen; the game on one phone is still there.
  function exit(text, keep) {
    Net.unwatch(); online = null; rolling = false; home = true; if (!keep) store.set('room', null);
    zoom.close(); menu.close(); history.replaceState(null, '', location.pathname);
    s = store.get('game'); if (s?.v !== 1) s = null;
    if (s?.phase === 'pick') s.phase = 'pass'; if (s?.phase === 'assign') s.phase = 'passJudge';
    picked = []; active = null; render(); if (text) note(text);
  }
  const stage = () => s ? s.round + s.phase : '';
  function update(room) {
    if (!online) return;
    if (!room) return exit('Diese Runde gibt es nicht mehr.');
    if (!room.members.some(m => m.id === myId)) return exit('Du bist nicht mehr in der Runde.');
    const before = stage(), guess = s?.guess, onDice = online.room && s?.phase === 'dice', round = s?.round;
    online.room = room; s = room.s;
    if (stage() !== before) { picked = []; active = null; if (s?.phase === 'assign' && mine(s.judge)) active = s.table[0]; }
    else if (s?.phase === 'assign') s.guess = guess;          // the judge's choice stays on this phone until "Auflösen"
    if (!isHost()) { const { goal, storyPoints } = room.setup; setup.goal.type = goal.type; setup[goal.type === 'points' ? 'points' : 'time'] = goal.value; setup.storyPoints = storyPoints === 2 ? 2 : 1; }
    if (rolling) return;
    if (onDice && s?.phase === 'collect' && s.round === round) animate(); else render();
  }
  // A step only counts if the room is still where this phone saw it.
  function step(change) {
    const at = stage();
    net(() => Net.act(online.code, r => {
      const i = r.members.findIndex(m => m.id === myId);
      if (!r.s || r.s.round + r.s.phase !== at || i < 0) return false;
      r.s.elapsed = Math.max(0, (Net.now() - r.started) / 1000);
      return change(r.s, i);
    }));
    return false;
  }
  function dropMember(r, id) {
    const i = r.members.findIndex(m => m.id === id); if (i < 0) return false;
    if (r.s?.phase === 'end') r.members[i].id = '';           // stays in the final score, is gone in the next game
    else {
      if (r.s) Game.leave(r.s, i);
      r.members.splice(i, 1);
      if (r.setup.judge > i || r.setup.judge >= r.members.length) r.setup.judge = Math.max(0, r.setup.judge - 1);
    }
    if (r.host === id) r.host = r.members.find(m => m.id)?.id || '';
  }
  const menuMany = () => `<h2>Runde ${online.code}</h2>${s && s.phase !== 'end' ? `<p style="margin-bottom:10px">Musste jemand weg? Dann nehmt die Person heraus. Die angefangene Runde beginnt neu.</p>${online.room.members.map((m, i) => m.id === myId ? '' : `<div class="row m">${badge(m.name, i)}<span>${esc(m.name)}</span><button class="x" data-a="kick" data-id="${i}">Entfernen</button></div>`).join('')}` : ''}<button class="x" data-a="leave">Runde verlassen</button>`;
  // The host's settings show at once and are sent along.
  const setting = a => (id, el) => { ACT[a](id, el); const next = roomSetup(); Net.act(online.code, r => { if (r.s || r.host !== myId) return false; Object.assign(r.setup, next); }).catch(() => { }); };
  const ONLINE = {
    goal: setting('goal'), less: setting('less'), more: setting('more'), story: setting('story'),
    old(i) { net(() => Net.act(online.code, r => { if (r.s || i >= r.members.length) return false; r.setup.judge = i; })); return false; },
    async share() {
      const url = location.origin + location.pathname + '#' + online.code, text = `Spiel mit uns Bla Bla Bla! Code: ${online.code}`;
      try { if (navigator.share) return void await navigator.share({ title: 'Bla Bla Bla', text, url }); await navigator.clipboard.writeText(`${text} ${url}`); note('Einladung kopiert. Füg sie in eine Nachricht ein.'); }
      catch (e) { if (e.name !== 'AbortError') note(url, 15000); }
    },
    begin() {
      net(() => Net.act(online.code, r => {
        if (r.s || r.members.length < 3) return false;
        r.s = Game.create({ names: r.members.map(m => m.name), ...r.setup, cards: CARDS.length }); r.started = Net.now();
      })); return false;
    },
    lobby() {
      net(() => Net.act(online.code, r => {
        if (r.s?.phase !== 'end') return false;
        let j = r.s.judge; do j = (j + 1) % r.members.length; while (!r.members[j].id);
        const next = r.members[j]; r.s = null; r.members = r.members.filter(m => m.id); r.setup.judge = r.members.indexOf(next);
      })); return false;
    },
    kick(i, el) {
      const id = online.room.members[i]?.id; if (s && !sure('kick' + i, el, 'Wirklich?')) return false;
      menu.close(); if (id) net(() => Net.act(online.code, r => dropMember(r, id))); return false;
    },
    leave(_, el) {
      if (s?.phase !== 'end' && !sure('leave', el)) return false;
      const code = online.code, last = online.room.members.filter(m => m.id).length < 2;
      net(async () => { last ? await Net.remove(code) : await Net.act(code, r => dropMember(r, myId)); if (online) exit(); }); return false;
    },
    away() { exit('', true); return false; },
    roll: () => step(g => { if (g.phase !== 'dice') return false; Game.roll(g); Game.together(g); }),
    start() { introSeen = introKey(); },
    play() { const cards = [...picked]; return step((g, i) => Game.playAs(g, i, cards)); },
    award() { const w = active; return step((g, i) => i === g.judge && Game.award(g, w)); },
    reveal() { const guess = { ...s.guess }; return step((g, i) => { if (i !== g.judge) return false; g.guess = guess; return Game.reveal(g); }); },
    next: () => step(g => Game.next(g)),
  };

  const ACT = {
    zoom(id) { zoom.innerHTML = `<button class="card" data-a="close" aria-label="Schließen">${cardSvg(id)}</button>`; zoom.showModal(); return false; },
    close() { zoom.close(); menu.close(); return false; },
    menu() { openMenu(); return false; },
    home() { menu.close(); home = true; },
    quit(_, el) { if (!sure('quit', el)) return false; menu.close(); Game.quit(s); },
    resume() { home = false; keepAwake(); },
    old(id) { setup.judge = id; },
    del(id) { setup.names.splice(id, 1); if (setup.judge >= id && setup.judge > 0 && (setup.judge > id || setup.judge === setup.names.length)) setup.judge--; },
    add() { setup.names.push(''); setTimeout(() => $(`#name-${setup.names.length - 1}`)?.focus()); },
    goal(_, el) { setup.goal.type = el.dataset.id; },
    less() { setup.goal.type === 'points' ? setup.points = Math.max(1, setup.points - 1) : setup.time = Math.max(5, setup.time - 5); },
    more() { setup.goal.type === 'points' ? setup.points = Math.min(20, setup.points + 1) : setup.time = Math.min(90, setup.time + 5); },
    story(n) { setup.storyPoints = n; },
    mode(_, el) { setup.mode = el.dataset.id; },
    unlink() { linked = null; history.replaceState(null, '', location.pathname); },
    create() { const n = myName(); if (n) net(() => createRoom(n)); return false; },
    join() {
      const n = myName(), c = linked || Net.code(setup.code || ''); if (!n) return false;
      if (!c) { $('#err').textContent = 'Der Code hat 5 Buchstaben.'; $('#code').focus(); return false; }
      net(() => joinRoom(c, n)); return false;
    },
    rejoin() { enter(store.get('room')); return false; },
    seat(i) { net(() => takeSeat(i)); return false; },
    noseat() { joining = null; },
    new() {
      const names = setup.names.map(n => n.trim()), empty = names.indexOf(''), low = names.map(n => n.toLowerCase());
      if (empty >= 0) { $('#err').textContent = 'Bitte tragt alle Namen ein.'; $(`#name-${empty}`).focus(); return false; }
      if (new Set(low).size < low.length) { $('#err').textContent = 'Zwei Namen sind gleich. Macht sie bitte unterscheidbar.'; return false; }
      newGame(names, setup.judge);
    },
    again() { newGame(s.players.map(p => p.name), (s.judge + 1) % s.players.length); },
    roll() {
      if (rolling) return false;
      Game.roll(s); save(); animate();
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
    const a = el.dataset.a, f = online && Object.hasOwn(ONLINE, a) ? ONLINE[a] : ACT[a];
    if (f(+el.dataset.id, el) !== false) { save(); render(); }
  });
  document.addEventListener('input', e => { if (e.target.dataset.name) { setup.names[e.target.dataset.name] = e.target.value; $('#err').textContent = ''; store.set('setup', setup); } });
  document.addEventListener('input', e => { if (e.target.dataset.field) { setup[e.target.dataset.field] = e.target.value; $('#err').textContent = ''; store.set('setup', setup); } });
  addEventListener('hashchange', () => { const c = Net.available && Net.code(location.hash.slice(1)); if (c && !online) { linked = c; joining = null; home = true; setup.mode = 'many'; render(); } });
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset?.name) { const n = $(`#name-${+e.target.dataset.name + 1}`); n ? n.focus() : e.target.blur(); } });

  // Playing time only runs while the game is on screen.
  let tick = Date.now();
  setInterval(() => {
    const now = Date.now(), d = (now - tick) / 1000; tick = now;
    if (!s || (home && !online) || s.phase === 'end' || document.hidden || d > 5) return;
    if (!online) s.elapsed += d;
    const el = $('#status'); if (el && el.textContent !== status()) { el.textContent = status(); save(); }
  }, 1000);
  async function keepAwake() { try { await navigator.wakeLock?.request('screen'); } catch { } }
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); else if (online || (s && !home)) keepAwake(); });

  render();
  if (Net.available && store.get('room') && (!linked || linked === store.get('room'))) enter(store.get('room'));
  if (location.protocol === 'https:' && window === window.top) navigator.serviceWorker?.register('sw.js').catch(() => { });
}

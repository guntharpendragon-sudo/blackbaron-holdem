/* BlackBaron Hold'em — standalone app.
   Solo vs CPU; progress syncs to Supabase when connected (js/supabase.js),
   localStorage otherwise. Authoritative multiplayer is a later phase. */
(function () {
  const { s, save, netWorth, rank, log, creditHouse, checkTokens } = window.BBState;
  const { REGULARS, TOKEN_DEFS, OUTFITS, ACCESSORIES } = window.BBData;
  const E = window.BBEngine;
  const app = document.getElementById("app");
  const $ = sel => app.querySelector(sel);
  const money = n => "$" + Math.round(n).toLocaleString();
  const esc = t => String(t == null ? "" : t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let view = "home", sheet = null, banner = null, timers = [];

  function toast(msg) {
    const t = document.getElementById("toast");
    if (!t) return;
    t.textContent = msg; t.className = "show";
    t.onclick = () => { t.className = ""; };
    setTimeout(() => { t.className = ""; }, 4200);
  }
  function later(fn, ms) { const id = setTimeout(fn, ms); timers.push(id); return id; }
  function clearTimers() { timers.forEach(clearTimeout); timers = []; }
  function announceTokens() {
    checkTokens().forEach(t => toast("🏅 Token: " + t.label + " " + t.goal + " — +" + money(t.reward)));
  }
  function cardHTML(c, cls) {
    if (!c) return '<div class="card back ' + (cls || "") + '"></div>';
    const suits = { s: "♠", h: "♥", d: "♦", c: "♣" };
    const ranks = { 11: "J", 12: "Q", 13: "K", 14: "A" };
    const red = c.s === "h" || c.s === "d";
    return '<div class="card ' + (red ? "red" : "") + " " + (cls || "") + '"><b>' + (ranks[c.r] || c.r) + "</b><span>" + suits[c.s] + "</span></div>";
  }

  /* ---------- shell ---------- */
  function shell(inner, dockActive) {
    app.innerHTML =
      '<div class="shell"><header class="topbar"><div class="brand">♠ BlackBaron <span>Hold\'em</span></div>' +
      '<div class="balance">' + money(s.cash + s.bank) + "<small>" + esc(rank()) + " · cap " + money(s.capEarned) + "/$2,000</small></div></header>" +
      inner +
      '<nav class="dock">' +
      [["home", "🏠 Home"], ["table", "♠ Hold'em"], ["bank", "🏦 Bank"]].map(([v, label]) =>
        '<button data-dock="' + v + '" class="' + (dockActive === v ? "active" : "") + '">' + label + "</button>").join("") +
      "</nav>" + (sheet ? sheetHTML() : "") + "</div>";
    app.querySelectorAll("[data-dock]").forEach(b => b.onclick = () => {
      window.BBSound.click();
      if (b.dataset.dock === "bank") { openSheet("bank"); return; }
      if (b.dataset.dock === "table") { sitDown(); return; }
      leaveTable(false); view = "home"; render();
    });
    bindSheet();
  }
  function render() {
    if (!s.name) return renderClaim();
    if (view === "table") return renderTable();
    renderHome();
  }

  function renderClaim() {
    const cloudNote = window.BBCloud ? window.BBCloud.statusNote : "Local only";
    app.innerHTML = '<div class="shell"><div class="home"><div class="hero-card"><h1>♠ BlackBaron Hold\'em</h1>' +
      "<p>The Baron's lounge. Five-handed Hold'em, a $2,500 stake, and regulars who remember.</p>" +
      '<input class="input" id="claim-name" maxlength="16" placeholder="Player name (max 16)">' +
      '<input class="input" id="claim-tag" maxlength="3" placeholder="3-letter tag, e.g. WOT" style="text-transform:uppercase">' +
      '<button class="btn gold" id="claim-go">Take your seat</button>' +
      '<p><small>' + esc(cloudNote) + "</small></p>" +
      '<hr><p><b>🔑 Already have an account?</b></p>' +
      '<input class="input" id="restore-code" maxlength="17" placeholder="Player code, e.g. BB-3F9A-77C1-0D2E" style="text-transform:uppercase">' +
      '<button class="btn" id="restore-go">Restore my progress</button>' +
      '<p><small>Restoring replaces any guest progress on this device.</small></p>' +
      "</div></div></div>";
    $("#claim-go").onclick = async () => {
      const name = $("#claim-name").value.trim(), tag = $("#claim-tag").value.trim().toUpperCase();
      if (!name || tag.length !== 3) return toast("Name plus a 3-letter tag, please.");
      const btn = $("#claim-go"); btn.disabled = true; btn.textContent = "Claiming…";
      if (window.BBCloud && window.BBCloud.status !== "local" && window.BBCloud.status !== "error") {
        const res = await window.BBCloud.claim(name, tag);
        if (res.ok) {
          log("account", "Claimed " + s.name + " [" + s.tag + "]", 2500); save();
          if (res.playerCode) toast("🔑 Player code (save it!): " + res.playerCode);
          render(); return;
        }
        if (/name_or_tag_taken/.test(res.error || "")) {
          btn.disabled = false; btn.textContent = "Take your seat";
          return toast("That name or tag is taken. Pick another, or restore with your player code.");
        }
        toast("Cloud claim failed — playing locally, progress stays on this device.");
      }
      s.name = name; s.tag = tag; log("account", "Claimed " + name + " [" + tag + "]", 2500); save(); render();
    };
    $("#restore-go").onclick = async () => {
      const code = $("#restore-code").value.trim();
      if (!code) return toast("Paste your player code first.");
      const btn = $("#restore-go"); btn.disabled = true; btn.textContent = "Restoring…";
      const res = window.BBCloud ? await window.BBCloud.restore(code) : { ok: false, error: "offline" };
      if (res.ok) {
        toast("Welcome back, " + s.name + " [" + s.tag + "]" + (res.playerCode ? " — new player code: " + res.playerCode : ""));
        render(); return;
      }
      btn.disabled = false; btn.textContent = "Restore my progress";
      toast(/too_many/.test(res.error || "") ? "Too many tries — wait an hour."
        : /code_not_found|invalid_code/.test(res.error || "") ? "That code doesn't match any account."
        : "Restore unavailable right now (cloud unreachable).");
    };
  }

  /* ---------- home ---------- */
  function scratchReadyIn() { return Math.max(0, s.scratchAt + 6 * 3600e3 - Date.now()); }
  function fmtWait(ms) { const h = Math.floor(ms / 3600e3), m = Math.floor(ms % 3600e3 / 60e3); return h + "h " + m + "m"; }
  function renderHome() {
    const rows = [
      ["play", "♠ Play Hold'em", s.mode === "humans" ? "Humans only" : "CPU + Humans", "Dividend in " + s.dividendIn + " hands (+$250)"],
      ["tourney", "🏆 Tournaments", "3 events", "Baron's Bounty · Midnight · Championship"],
      ["exchange", "📈 BlackBaron Exchange", money(netWorth()) + " net worth", "12 listings"],
      ["ledger", "📰 The BlackBaron Ledger", s.ledger[0] ? esc(s.ledger[0].text) : "No stories yet", ""],
      ["circuit", "🎩 Members' Circuit", s.circuit + " pts", "Season progress"],
      ["tokens", "🏅 Poker Tokens", Object.keys(s.tokens).length + "/60", "Tiered cash rewards"],
      ["scratch", "🎟 Scratch Ticket", scratchReadyIn() ? "Ready in " + fmtWait(scratchReadyIn()) : "Ready now", s.goldenTickets + " golden"],
      ["slots", "🎰 Slots", "", "Weighted payouts"],
      ["friends", "👥 Friends & Rooms", s.friends.length + " friends", "Private rooms 9 seats"],
      ["bank", "🏦 Bank / ATM", money(s.cash) + " cash · " + money(s.bank) + " bank", money(s.entertainment) + " entertainment"],
      ["profile", "🪪 Member Profile", esc(s.profile.title), esc(s.profile.motto || "Set your motto")],
      ["wardrobe", "👔 Wardrobe", esc(s.wardrobe.outfit), esc(s.wardrobe.accessory)],
      ["story", "📖 The BlackBaron Story", "House lore", "Regulars & rivalries"],
      ["music", "🎵 Music & Sound", window.BBSound.prefs.on ? "On" : "Off", "Chips & ambience"],
      ["help", "❓ How to Play", "", "Rules & economy"]
    ];
    shell('<main class="home"><section class="hero-card"><h2>' + esc(s.name) + " [" + esc(s.tag) + "]</h2>" +
      "<p>" + esc(rank()) + " · Net worth " + money(netWorth()) + " · Cash " + money(s.cash) + " · Bank " + money(s.bank) +
      " · Entertainment " + money(s.entertainment) + "</p>" +
      (s.coolerHands ? '<p class="badge">🧊 In the Cooler: ' + s.coolerHands + " hands</p>" : "") +
      '<p><small>' + esc(window.BBCloud ? window.BBCloud.statusNote : "Local only") + "</small></p></section>" +
      '<section class="regulars">' + REGULARS.map((r, i) =>
        '<button class="regular" data-regular="' + i + '"><span class="avatar">🎩</span><b>[' + r.tag + "]</b><small>" + esc(r.name) + "</small></button>").join("") + "</section>" +
      '<section class="rows">' + rows.map(([id, title, right, sub]) =>
        '<button class="row" data-row="' + id + '"><span><b>' + title + "</b><small>" + sub + '</small></span><span class="badge">' + right + "</span></button>").join("") +
      "</section></main>", "home");
    app.querySelectorAll("[data-regular]").forEach(b => b.onclick = () => openSheet("regular:" + b.dataset.regular));
    app.querySelectorAll("[data-row]").forEach(b => b.onclick = () => {
      const id = b.dataset.row;
      if (id === "play") return sitDown();
      openSheet(id);
    });
  }

  /* ---------- poker table ---------- */
  const CPU_SEATS = [0, 1, 2, 3];
  let G = null;
  function newSeat(name, tag, isHero, stack) {
    return { name, tag, isHero: !!isHero, stack, hole: [], bet: 0, folded: false, allIn: false, acted: false, lastAction: "", regular: null };
  }
  function sitDown() {
    if (s.cash < 200 && !G) { toast("You need $200 cash to sit. ATM relief is in Bank."); openSheet("bank"); return; }
    if (!G) {
      const buy = Math.min(s.buyIn || 500, s.cash);
      s.cash -= buy; save();
      G = { seats: [newSeat(s.name, s.tag, true, buy)], button: 0, handNo: 0, seated: true, sessionBuyIn: buy, recentNet: [], event: null };
      CPU_SEATS.forEach(i => { const seat = newSeat(REGULARS[i].name, REGULARS[i].tag, false, 500); seat.regular = REGULARS[i]; G.seats.push(seat); });
    }
    G.seated = true; view = "table"; sheet = null;
    renderTable();
    if (!G.hand) later(startHand, 600);
  }
  function leaveTable(cashOut) {
    if (!G) return;
    clearTimers();
    if (cashOut !== false) {
      const hero = G.seats[0];
      const profit = hero.stack - G.sessionBuyIn;
      if (profit > 0) { const r = creditHouse(profit, "Table cash-out profit"); s.cash += G.sessionBuyIn; toast("Cashed out " + money(hero.stack) + (r.overflow ? " (" + money(r.overflow) + " to entertainment over cap)" : "")); }
      else { s.cash += hero.stack; toast("Cashed out " + money(hero.stack)); }
      log("poker", "Left table", hero.stack); save(); G = null;
    }
  }
  function activeSeats() { return G.seats.filter(x => !x.folded && (x.hole.length || x.allIn)); }
  function potTotal() { return G.hand.pot + G.seats.reduce((a, x) => a + x.bet, 0); }
  function postBlind(seat, amt) {
    const pay = Math.min(amt, seat.stack);
    seat.stack -= pay; seat.bet += pay; if (!seat.stack) seat.allIn = true;
    window.BBSound.chip(pay);
  }
  function startHand() {
    if (!G || !G.seated || view !== "table") return;
    if (s.mode === "humans") { banner = "👥 Humans only: waiting for a second human (realtime multiplayer not live yet). Switch mode in the lobby row to play CPU now."; renderTable(); return; }
    const hero = G.seats[0];
    if (hero.stack < 10) {
      const top = Math.min(500, s.cash);
      if (top < 10) { banner = "Out of chips and cash. ATM relief is in Bank."; renderTable(); return; }
      s.cash -= top; hero.stack += top; G.sessionBuyIn += top; save(); toast("Topped up " + money(top));
    }
    G.seats.forEach((seat, i) => { if (i && seat.stack < 100) seat.stack = 500; });
    G.handNo++;
    G.button = (G.button + 1) % G.seats.length;
    const deck = E.shuffle(E.createDeck());
    G.seats.forEach(seat => { seat.hole = [deck.pop(), deck.pop()]; seat.bet = 0; seat.folded = false; seat.allIn = false; seat.acted = false; seat.lastAction = ""; });
    if (s.coolerHands > 0) { hero.folded = true; hero.lastAction = "Cooler"; s.coolerHands--; save(); }
    G.hand = { deck, board: [], pot: 0, street: "preflop", currentBet: 0, toAct: -1, over: false, heroStartStack: hero.stack, winners: [] };
    G.event = G.handNo % 3 === 0 ? ["bounty", "dividend", "favour"][(G.handNo / 3 - 1) % 3] : null;
    if (G.event === "bounty") banner = "🎯 Baron's bounty hand — $50 on [" + G.seats[1 + (G.handNo % 4)].tag + "]. Win while they lose chips to claim it.";
    if (G.event === "dividend") banner = "🎩 Double-dividend hand — dividend pays $250 this hand if due.";
    if (G.event === "favour") banner = "🃏 Baron's Favour will fall on the flop.";
    const n = G.seats.length;
    postBlind(G.seats[(G.button + 1) % n], 5);
    postBlind(G.seats[(G.button + 2) % n], 10);
    G.hand.currentBet = 10;
    G.seats.forEach(() => window.BBSound.card());
    s.stats.hands++; s.dividendIn--;
    if (s.dividendIn <= 0) {
      s.dividendIn = 12; s.stats.dividends++;
      creditHouse(250, "Baron's dividend");
      banner = "🎩 Baron's dividend: +$250 (12 hands played).";
      window.BBSound.win();
    }
    save(); announceTokens();
    advanceToNextActor((G.button + 3) % n);
  }
  function nextIndex(i) { return (i + 1) % G.seats.length; }
  function canAct(seat) { return !seat.folded && !seat.allIn && seat.hole.length; }
  function bettingClosed() {
    const live = G.seats.filter(x => !x.folded);
    if (live.length <= 1) return true;
    return live.every(x => x.allIn || (x.acted && x.bet === G.hand.currentBet));
  }
  function advanceToNextActor(from) {
    if (!G.hand || G.hand.over) return;
    if (activeSeats().length <= 1) return endHand();
    if (bettingClosed()) return nextStreet();
    let i = from;
    for (let k = 0; k < G.seats.length; k++) {
      const seat = G.seats[i];
      if (canAct(seat) && !(seat.acted && seat.bet === G.hand.currentBet)) break;
      i = nextIndex(i);
    }
    G.hand.toAct = i;
    renderTable();
    const seat = G.seats[i];
    if (seat.isHero) startHeroTimer();
    else later(() => cpuAct(i), 750 + Math.random() * 650);
  }
  let heroDeadline = 0, heroTimerId = null;
  function startHeroTimer() {
    heroDeadline = Date.now() + 30000;
    clearInterval(heroTimerId);
    heroTimerId = setInterval(() => {
      const el = document.getElementById("turn-timer");
      const left = Math.max(0, Math.ceil((heroDeadline - Date.now()) / 1000));
      if (el) el.textContent = left + "s";
      if (left <= 0) {
        clearInterval(heroTimerId);
        const hero = G.seats[0], toCall = G.hand.currentBet - hero.bet;
        heroAction(toCall > 0 ? "fold" : "check");
      }
    }, 500);
  }
  function applyAction(seat, action, raiseTo) {
    const toCall = Math.max(0, G.hand.currentBet - seat.bet);
    seat.acted = true;
    if (action === "fold") { seat.folded = true; seat.lastAction = "fold"; }
    else if (action === "check") { seat.lastAction = "check"; window.BBSound.check(); }
    else if (action === "call") {
      const pay = Math.min(toCall, seat.stack);
      seat.stack -= pay; seat.bet += pay; if (!seat.stack) seat.allIn = true;
      seat.lastAction = "call " + money(pay); window.BBSound.chip(pay);
    } else if (action === "raise") {
      const target = Math.min(raiseTo, seat.bet + seat.stack);
      const pay = target - seat.bet;
      seat.stack -= pay; seat.bet = target; if (!seat.stack) seat.allIn = true;
      if (target > G.hand.currentBet) {
        G.hand.currentBet = target;
        G.seats.forEach(x => { if (x !== seat && canAct(x)) x.acted = false; });
        seat.acted = true;
      }
      seat.lastAction = (toCall ? "raise to " : "bet ") + money(target); window.BBSound.chip(pay);
    }
    G.hand.status = seat.name + " [" + seat.tag + "]: " + seat.lastAction + ". Pot " + money(potTotal()) + ".";
  }
  function heroAction(action, raiseTo) {
    clearInterval(heroTimerId);
    if (!G.hand || G.hand.toAct !== 0) return;
    applyAction(G.seats[0], action, raiseTo);
    renderTable();
    later(() => advanceToNextActor(1), 350);
  }
  function cpuAct(i) {
    if (!G || !G.hand || G.hand.over || G.hand.toAct !== i || view !== "table") return;
    const seat = G.seats[i], toCall = Math.max(0, G.hand.currentBet - seat.bet);
    let eq = 0.4;
    try { eq = E.equityMonteCarlo(seat.hole, G.hand.board, Math.max(1, activeSeats().length - 1), 220); } catch (e) {}
    const aggression = seat.tag === "CHN" ? 0.16 : seat.tag === "BOB" ? -0.1 : 0;
    const potOdds = toCall ? toCall / (potTotal() + toCall) : 0;
    let action;
    if (eq > 0.72 + aggression && seat.stack > toCall + 20 && Math.random() < 0.75) action = "raise";
    else if (toCall === 0) action = eq > 0.58 + aggression && Math.random() < 0.6 ? "raise" : "check";
    else if (eq + aggression + 0.06 >= potOdds || toCall <= 10) action = "call";
    else action = "fold";
    const raiseTo = G.hand.currentBet + Math.max(20, Math.round(potTotal() / 2 / 10) * 10);
    applyAction(seat, action, raiseTo);
    renderTable();
    later(() => advanceToNextActor(nextIndex(i)), 350);
  }
  function collectBets() {
    G.hand.pot += G.seats.reduce((a, x) => a + x.bet, 0);
    G.seats.forEach(x => { x.bet = 0; x.acted = false; });
    G.hand.currentBet = 0;
  }
  function nextStreet() {
    collectBets();
    const h = G.hand;
    const live = G.seats.filter(x => !x.folded);
    if (live.length <= 1) return endHand();
    if (h.street === "preflop") { h.street = "flop"; h.board = [h.deck.pop(), h.deck.pop(), h.deck.pop()]; if (G.event === "favour") { const f = [25, 50, 100][Math.floor(Math.random() * 3)]; banner = "🃏 Baron's Favour: +" + money(f) + " if you win this hand."; h.favour = f; } }
    else if (h.street === "flop") { h.street = "turn"; h.board.push(h.deck.pop()); }
    else if (h.street === "turn") { h.street = "river"; h.board.push(h.deck.pop()); }
    else return endHand();
    window.BBSound.card();
    if (live.every(x => x.allIn)) { renderTable(); return later(nextStreet, 1100); }
    advanceToNextActor(nextIndex(G.button));
  }
  function endHand() {
    collectBets();
    const h = G.hand; h.over = true; h.toAct = -1;
    while (h.board.length < 5 && G.seats.filter(x => !x.folded).length > 1) h.board.push(h.deck.pop());
    const live = G.seats.filter(x => !x.folded);
    let winners = live, bestName = "";
    if (live.length > 1) {
      let best = -Infinity;
      live.forEach(seat => { seat.eval = E.evaluate(seat.hole.concat(h.board)); if (seat.eval.score > best) best = seat.eval.score; });
      winners = live.filter(seat => seat.eval.score === best);
      bestName = winners[0].eval.name;
    }
    const share = Math.floor(h.pot / winners.length);
    winners.forEach(w => { w.stack += share; });
    h.winners = winners.map(w => w.tag);
    const hero = G.seats[0], heroWon = winners.includes(hero);
    const net = hero.stack - h.heroStartStack;
    s.stats.biggestPot = Math.max(s.stats.biggestPot, h.pot);
    if (heroWon) {
      s.stats.wins++; s.stats.streak++; s.stats.bestStreak = Math.max(s.stats.bestStreak, s.stats.streak);
      if (live.length > 1) s.stats.showdownWins++; else s.stats.foldWins++;
      if (h.favour) creditHouse(h.favour, "Baron's Favour");
      if (G.event === "bounty") creditHouse(50, "Baron's bounty");
      window.BBSound.win();
    } else { s.stats.streak = 0; if (!hero.folded) window.BBSound.lose(); }
    G.recentNet.push(net); G.recentNet = G.recentNet.slice(-6);
    const hotRun = G.recentNet.reduce((a, b) => a + Math.max(0, b), 0);
    if (hotRun >= 1500 && !s.coolerHands) {
      s.coolerHands = 3; G.recentNet = [];
      banner = "🧊 The Cooler! Won " + money(hotRun) + " inside 6 hands — miss 3 hands, spin the escape wheel, or pay $150/day.";
    }
    h.status = winners.map(w => w.name + " [" + w.tag + "]").join(" & ") + " take" + (winners.length > 1 ? "" : "s") + " " + money(h.pot) + (bestName ? " with " + bestName : "") + ".";
    s.circuit += heroWon ? 10 : 2;
    log("poker", h.status, net); save(); announceTokens();
    renderTable();
    if (G.seated) later(startHand, 3400);
  }

  function seatHTML(seat, i) {
    const h = G.hand;
    const showCards = h && (seat.isHero || (h.over && !seat.folded));
    const pos = ["UTG", "CO", "BTN", "SB", "BB"][(i - G.button + 7) % 5] || "";
    const spots = ["", "left:15%;top:25%", "left:38%;top:13%", "left:62%;top:13%", "left:85%;top:25%"];
    return '<div class="seat seat-' + i + (h && h.toAct === i ? " active" : "") + (seat.folded ? " folded" : "") + '" style="' + spots[i] + '">' +
      '<span class="avatar">' + (seat.isHero ? "🎩" : "🕴") + "</span>" +
      '<span class="seat-cards">' + (seat.hole.length ? seat.hole.map(c => cardHTML(showCards ? c : null, "mini")).join("") : "") + "</span>" +
      '<button class="plate" data-plate="' + i + '">[' + seat.tag + "]<small>" + money(seat.stack) + (seat.bet ? " · bet " + money(seat.bet) : "") + "</small></button>" +
      '<span class="badge">' + pos + (seat.lastAction ? " · " + esc(seat.lastAction) : "") + "</span></div>";
  }
  function renderTable() {
    const hero = G.seats[0], h = G.hand;
    const board = h ? h.board : [];
    const toCall = h ? Math.max(0, h.currentBet - hero.bet) : 0;
    const myTurn = h && !h.over && h.toAct === 0;
    let equity = "";
    if (h && hero.hole.length && !hero.folded) {
      try { equity = Math.round(E.equityMonteCarlo(hero.hole, board, Math.max(1, activeSeats().length - 1), 260) * 100) + "%"; } catch (e) {}
    }
    const handName = h && board.length >= 3 && hero.hole.length ? E.bestHandName(hero.hole.concat(board)) : "";
    const minRaise = h ? h.currentBet + 10 : 20, maxRaise = hero.bet + hero.stack;
    shell('<main class="table-screen">' +
      (banner ? '<button class="banner" id="banner">' + esc(banner) + "<small>tap to close</small></button>" : "") +
      '<section class="table-scene"><div class="felt">' +
      G.seats.slice(1).map((seat, k) => seatHTML(seat, k + 1)).join("") +
      '<div class="dealer">🎩<small>Dealer Dee</small></div>' +
      '<div class="pot">🪙 ' + money(h ? potTotal() : 0) + "</div>" +
      '<div class="board-row">' + [0, 1, 2, 3, 4].map(i => board[i] ? cardHTML(board[i], h && h.over ? "win" : "") : '<div class="card slot"></div>').join("") + "</div>" +
      '<div class="status-line">' + esc(h && h.status ? h.status : "Dealer auto-deals while seated. Get up to stop.") + "</div>" +
      "</div></section>" +
      '<section class="hero-row"><div class="atm-send"><button class="btn ghost" id="atm">🏦 ATM</button><button class="btn ghost" id="send">🍺 Send</button></div>' +
      '<div class="hero-cards">' + (hero.hole.length ? hero.hole.map(c => cardHTML(c, hero.folded ? "muck" : "")).join("") : cardHTML(null) + cardHTML(null)) + "</div>" +
      '<div class="hero-meta"><b>[' + s.tag + "]</b> " + money(hero.stack) + "<small>" + esc(handName) + (equity ? " · " + equity : "") + "</small>" +
      '<button class="btn ghost" id="getup">Get up</button></div></section>' +
      '<section class="actions">' +
      (myTurn ?
        '<div class="action-btns"><span class="badge" id="turn-timer">30s</span>' +
        '<button class="btn" id="act-fold">Fold</button>' +
        (toCall ? '<button class="btn gold" id="act-call">Call ' + money(Math.min(toCall, hero.stack)) + "</button>"
                : '<button class="btn gold" id="act-check">Check</button>') +
        '<button class="btn red" id="act-raise">' + (toCall ? "Raise" : "Bet") + ' <span id="raise-amt">' + money(Math.min(minRaise, maxRaise)) + "</span></button></div>" +
        '<div class="slider-row"><button class="btn ghost" id="raise-minus">−</button>' +
        '<input type="range" id="raise-slider" min="' + Math.min(minRaise, maxRaise) + '" max="' + maxRaise + '" step="10" value="' + Math.min(minRaise, maxRaise) + '">' +
        '<button class="btn ghost" id="raise-plus">+</button>' +
        [ ["Min", minRaise], ["½ Pot", h.currentBet + potTotal() / 2], ["Pot", h.currentBet + potTotal()], ["All-in", maxRaise] ]
          .map(([label, v]) => '<button class="btn ghost" data-size="' + Math.round(Math.min(maxRaise, Math.max(minRaise, v))) + '">' + label + "</button>").join("") +
        "</div>"
        : '<div class="action-btns"><span class="badge">' + (s.coolerHands ? "🧊 Cooler: " + s.coolerHands + " hands" : h && h.over ? "Next hand dealing…" : "Waiting…") + "</span>" +
          '<button class="btn ghost" id="mode-toggle">' + (s.mode === "humans" ? "👥 Humans only" : "🤖+👥 CPU + Humans") + "</button>" +
          (s.coolerHands ? '<button class="btn gold" id="cooler-spin">🎡 Escape wheel</button><button class="btn" id="cooler-pay">Pay $150</button>' : "") +
          "</div>") +
      "</section></main>", "table");
    const b = $("#banner"); if (b) b.onclick = () => { banner = null; renderTable(); };
    $("#atm").onclick = () => openSheet("bank");
    $("#send").onclick = () => openSheet("send");
    $("#getup").onclick = () => { leaveTable(true); view = "home"; render(); };
    app.querySelectorAll("[data-plate]").forEach(p => p.onclick = () => {
      const seat = G.seats[+p.dataset.plate];
      if (seat.isHero) openSheet("profile");
      else openSheet("regular:" + REGULARS.findIndex(r => r.tag === seat.tag));
    });
    const mt = $("#mode-toggle");
    if (mt) mt.onclick = () => { s.mode = s.mode === "humans" ? "cpu-humans" : "humans"; save(); banner = null; renderTable(); if (s.mode !== "humans" && (!G.hand || G.hand.over)) later(startHand, 500); };
    const spin = $("#cooler-spin");
    if (spin) spin.onclick = () => {
      if (Math.random() < 0.25) { s.coolerHands = 0; toast("🎡 The wheel frees you from the Cooler!"); }
      else toast("🎡 The wheel says: stay cool.");
      save(); renderTable();
    };
    const pay = $("#cooler-pay");
    if (pay) pay.onclick = () => {
      if (s.cash < 150) return toast("Need $150 cash.");
      s.cash -= 150; s.coolerHands = 0; log("cooler", "Paid Cooler release", -150); save(); renderTable();
    };
    if (myTurn) {
      const slider = $("#raise-slider"), amt = $("#raise-amt");
      const sync = () => { amt.textContent = money(+slider.value); };
      slider.oninput = sync;
      $("#raise-minus").onclick = () => { slider.value = Math.max(+slider.min, +slider.value - 10); sync(); };
      $("#raise-plus").onclick = () => { slider.value = Math.min(+slider.max, +slider.value + 10); sync(); };
      app.querySelectorAll("[data-size]").forEach(x => x.onclick = () => { slider.value = x.dataset.size; sync(); });
      $("#act-fold").onclick = () => heroAction("fold");
      const call = $("#act-call"), check = $("#act-check");
      if (call) call.onclick = () => heroAction("call");
      if (check) check.onclick = () => heroAction("check");
      $("#act-raise").onclick = () => heroAction("raise", +slider.value);
    }
  }

  /* ---------- sheets ---------- */
  function openSheet(id) { sheet = id; render(); }
  function closeSheet() { sheet = null; render(); }
  function sheetHTML() {
    return '<div class="sheet-wrap" id="sheet-wrap"><div class="sheet"><button class="btn ghost" id="sheet-close">✕ Close</button>' + sheetBody(sheet) + "</div></div>";
  }
  function bindSheet() {
    const c = $("#sheet-close"); if (c) c.onclick = closeSheet;
    const w = $("#sheet-wrap"); if (w) w.onclick = e => { if (e.target === w) closeSheet(); };
    if (sheet) bindSheetBody(sheet);
  }
  function sheetBody(id) {
    if (id.startsWith("regular:")) {
      const r = REGULARS[+id.split(":")[1]] || REGULARS[0];
      return '<div class="profile-card"><span class="avatar big">🎩</span><h2>' + esc(r.name) + " [" + r.tag + "]</h2><p><i>" + esc(r.epithet) + "</i></p><p>" + esc(r.bio) + '</p><p>“' + esc(r.line) + '”</p><p><small>Rival: ' + esc(r.rival) + '</small></p><button class="btn gold" id="challenge">Challenge at the table</button></div>';
    }
    switch (id) {
      case "bank": return "<h2>🏦 Bank / ATM</h2><p>Cash " + money(s.cash) + " · Bank " + money(s.bank) + " · Entertainment " + money(s.entertainment) + " (non-transferable)</p>" +
        '<input class="input" id="atm-amt" type="number" value="200" min="10" step="10">' +
        '<div class="grid"><button class="btn gold" id="atm-deposit">Deposit to bank</button><button class="btn" id="atm-withdraw">Withdraw</button>' +
        '<button class="btn ghost" id="atm-relief">Relief $200 (under $50)</button><button class="btn ghost" id="atm-code">Player code</button></div>' +
        "<h3>Loans</h3><p>5% fee, 20% of winnings garnished. Player-to-player loans need the Supabase backend; local ledger: " + s.loans.length + ".</p>" +
        '<div class="grid"><button class="btn ghost" id="loan-demo">Record a $500 loan offer</button></div>';
      case "send": return "<h2>🍺 Send</h2><p>Treats and table talk.</p><div class='grid'>" +
        ["🍺 Beer $5", "🥃 Whisky $15", "🍾 Champagne $50", "👏 Nice hand", "😤 Really?", "🎩 Respect"].map((t, i) =>
          '<button class="tile" data-treat="' + i + '">' + t + "</button>").join("") + "</div>";
      case "exchange": return "<h2>📈 BlackBaron Exchange</h2><p>Shared market ticks every 10s in the hosted game; here it ticks while this sheet is open.</p>" +
        s.stocks.map(st => '<div class="row"><span><b>' + esc(st.name) + "</b><small>" + st.ticker + " · own " + (s.holdings[st.ticker] || 0) + '</small></span><span class="badge">' + money(st.price) +
          '</span><button class="btn gold" data-buy="' + st.ticker + '">Buy</button><button class="btn ghost" data-sell="' + st.ticker + '">Sell</button></div>').join("");
      case "tourney": return "<h2>🏆 Tournaments</h2>" +
        [["Baron's Bounty", 50, 250], ["Midnight Sit-and-Go", 100, 500], ["Midnight Championship", 250, 2350]].map(([n, e, p], i) =>
          '<div class="row"><span><b>' + n + "</b><small>Entry " + money(e) + " · pool " + money(p) + '</small></span><button class="btn gold" data-tourney="' + i + '">Enter</button></div>').join("") +
        '<div id="tourney-play"></div>';
      case "ledger": return "<h2>📰 The BlackBaron Ledger</h2>" + (s.ledger.length ?
        s.ledger.map(l => '<div class="ledger-item"><b>' + esc(l.text) + "</b><small>" + new Date(l.at).toLocaleString() + (l.amount ? " · " + money(l.amount) : "") + "</small></div>").join("") :
        "<p>No stories yet. Play a hand.</p>");
      case "circuit": return "<h2>🎩 Members' Circuit</h2><p>" + s.circuit + " points. Earn points at the table, in tournaments, and on the Exchange.</p>" +
        '<div class="token-grid">' + ["Baron's Gate", "Velvet Rope", "Cigar Lounge", "Baron's Purse", "Vault Dividend", "High-Roller Lounge", "BlackBaron Throne"].map((t, i) =>
          '<div class="token ' + (s.circuit >= (i + 1) * 50 ? "unlocked" : "") + '">' + t + "<small>" + (i + 1) * 50 + " pts</small></div>").join("") + "</div>";
      case "tokens": {
        const stats = Object.assign({}, s.stats, { netWorth: netWorth(), streak: s.stats.bestStreak });
        return "<h2>🏅 Poker Tokens</h2><p>" + Object.keys(s.tokens).length + "/60 unlocked. Every unlock pays cash once.</p><div class='token-grid'>" +
          TOKEN_DEFS.map(t => '<div class="token ' + (s.tokens[t.id] ? "unlocked" : "") + '"><b>' + t.tier + "</b> " + esc(t.label) + " " + t.goal +
            "<small>" + Math.min(stats[t.stat] || 0, t.goal) + "/" + t.goal + " · pays " + money(t.reward) + "</small></div>").join("") + "</div>";
      }
      case "scratch": return "<h2>🎟 Scratch Ticket</h2><p>" + (scratchReadyIn() ? "Next ticket in " + fmtWait(scratchReadyIn()) + "." : "A ticket is ready.") +
        " Golden tickets: " + s.goldenTickets + " (every 8 scratches, pays $100–$1,500).</p>" +
        '<button class="btn gold" id="scratch-go" ' + (scratchReadyIn() && !s.goldenTickets ? "disabled" : "") + ">" + (s.goldenTickets ? "Scratch golden ticket" : "Scratch") + "</button><div id='scratch-result'></div>";
      case "slots": return "<h2>🎰 Slots</h2><p>Bet $10. Pairs pay, triples pay big.</p><div class='hero-cards' id='slot-reels'>" +
        [0, 1, 2].map(() => '<div class="card"><b>♠</b></div>').join("") + "</div><button class='btn gold' id='slots-go'>Spin $10</button><div id='slots-result'></div>";
      case "friends": return "<h2>👥 Friends & Rooms</h2><p>Private rooms and friend invites arrive with realtime multiplayer; the leaderboard below is live from the cloud.</p>" +
        '<input class="input" id="room-name" placeholder="Room name"><button class="btn gold" id="room-create">Create room code</button><div id="room-result"></div>' +
        "<h3>🏆 Leaderboard</h3><div id='cloud-board'><div class='row'><span><b>" + esc(s.name) + " [" + s.tag + "]</b></span><span class='badge'>" + money(netWorth()) + "</span></div></div>" +
        REGULARS.map(r => '<div class="row"><span>' + esc(r.name) + " [" + r.tag + "]</span><span class='badge'>regular</span></div>").join("");
      case "profile": return '<div class="profile-card"><span class="avatar big">🎩</span><h2>' + esc(s.name) + " [" + s.tag + "]</h2>" +
        "<p>" + esc(s.profile.crest) + " " + esc(s.profile.title) + " · " + esc(rank()) + "</p><p><i>" + esc(s.profile.motto) + "</i></p>" +
        "<p>Favourite hand: " + esc(s.profile.favouriteHand) + " · Frame: " + esc(s.profile.frame) + " · Backdrop: " + esc(s.profile.backdrop) + "</p>" +
        "<p>Hands " + s.stats.hands + " · Wins " + s.stats.wins + " · Biggest pot " + money(s.stats.biggestPot) + "</p></div>" +
        '<input class="input" id="prof-title" maxlength="32" placeholder="Title / epithet" value="' + esc(s.profile.title) + '">' +
        '<input class="input" id="prof-motto" maxlength="80" placeholder="Motto" value="' + esc(s.profile.motto) + '">' +
        '<input class="input" id="prof-hand" maxlength="12" placeholder="Favourite hand" value="' + esc(s.profile.favouriteHand) + '">' +
        '<div class="grid">' + ["Gold", "Obsidian", "Velvet", "Ivory"].map(f => '<button class="tile" data-frame="' + f + '">' + f + " frame</button>").join("") + "</div>" +
        '<button class="btn gold" id="prof-save">Save profile</button>';
      case "wardrobe": return "<h2>👔 Wardrobe</h2><p>Current: " + esc(s.wardrobe.outfit) + " · " + esc(s.wardrobe.colour) + " · " + esc(s.wardrobe.accessory) + "</p><div class='grid'>" +
        OUTFITS.map(o => '<button class="tile" data-outfit="' + esc(o) + '">' + esc(o) + "</button>").join("") + "</div><h3>Accessories</h3><div class='grid'>" +
        ACCESSORIES.map(a => '<button class="tile" data-acc="' + esc(a) + '">' + esc(a) + "</button>").join("") + "</div><h3>Colours</h3><div class='grid'>" +
        ["Black", "Gold", "Burgundy", "Emerald", "Navy", "Ivory"].map(c => '<button class="tile" data-colour="' + c + '">' + c + "</button>").join("") + "</div>";
      case "story": return "<h2>📖 The BlackBaron Story</h2><p>Baron Black opened the lounge with one gold chip, a fireplace, and a rule: the house remembers. " +
        "Every twelve hands the Baron's dividend falls. Win too hot and the Cooler cools you. Now and then, a Favour card lands on the flop.</p>" +
        REGULARS.map(r => '<div class="ledger-item"><b>' + esc(r.name) + " [" + r.tag + "] — " + esc(r.epithet) + "</b><small>" + esc(r.bio) + " Rival: " + esc(r.rival) + ".</small></div>").join("");
      case "music": {
        const p = window.BBSound.prefs;
        return "<h2>🎵 Music & Sound</h2><div class='grid'>" +
          '<button class="tile" id="snd-on">Sound: ' + (p.on ? "on" : "off") + "</button>" +
          '<button class="tile" id="snd-amb">Ambience: ' + (p.ambience ? "on" : "off") + "</button>" +
          '<button class="tile" id="snd-test">Test the chips</button></div>' +
          '<label>Chip volume <input type="range" id="snd-chipvol" min="0" max="100" value="' + Math.round(p.chipVol * 100) + '"></label>';
      }
      case "help": return "<h2>❓ How to Play</h2><p>Five-handed no-limit Hold'em, blinds $5/$10, dealer auto-deals while seated — Get up to stop. 30s turn timer.</p>" +
        "<p>Start $2,500. House earnings cap $2,000/day; overflow becomes non-transferable entertainment winnings. Four balances: cash, bank, net worth, entertainment.</p>" +
        "<p>Baron's dividend $250 every 12 hands. Win $1,500+ inside 6 hands and the Cooler takes you for 3 hands — escape wheel or $150/day. Scratch every 6 hours; every 8th is golden ($100–$1,500).</p>" +
        "<p>Loans: 5% fee, 20% of winnings garnished. Ranks: Broke, Working Class, Middle Class, Wealthy, the Baron.</p>";
      default: return "<h2>BlackBaron</h2>";
    }
  }

  function bindSheetBody(id) {
    const on = (sel, fn) => { const el = $(sel); if (el) el.onclick = fn; };
    if (id.startsWith("regular:")) { on("#challenge", () => { sheet = null; sitDown(); }); return; }
    if (id === "bank") {
      const amt = () => Math.max(0, Math.floor(+($("#atm-amt").value || 0)));
      on("#atm-deposit", () => { const a = Math.min(amt(), s.cash); s.cash -= a; s.bank += a; log("bank", "Deposited", a); save(); render(); });
      on("#atm-withdraw", () => { const a = Math.min(amt(), s.bank); s.bank -= a; s.cash += a; log("bank", "Withdrew", a); save(); render(); });
      on("#atm-relief", () => {
        if (s.cash + s.bank >= 50) return toast("Relief is for bankrolls under $50.");
        creditHouse(200, "ATM relief"); render();
      });
      on("#atm-code", async () => {
        if (window.BBCloud && window.BBCloud.online) {
          const res = await window.BBCloud.mintCode();
          if (res.ok) return toast("🔑 New player code (save it, old one is dead): " + res.playerCode);
          return toast("Could not mint a code — cloud unreachable.");
        }
        toast("Player codes need the cloud account. Claim while connected first.");
      });
      on("#loan-demo", () => {
        s.loans.push({ amount: 500, fee: 25, garnish: 0.2, at: Date.now(), status: "offer-recorded-local" });
        s.stats.loansSettled++; log("loan", "Loan offer recorded ($500, 5% fee, 20% garnish)", 500); save(); announceTokens(); render();
      });
    }
    if (id === "send") app.querySelectorAll("[data-treat]").forEach(b => b.onclick = () => {
      const costs = [5, 15, 50, 0, 0, 0], cost = costs[+b.dataset.treat];
      if (cost && s.cash < cost) return toast("Not enough cash.");
      s.cash -= cost; save(); window.BBSound.chip(cost || 10);
      toast("Sent: " + b.textContent); render();
    });
    if (id === "exchange") {
      const trade = (ticker, dir) => {
        const st = s.stocks.find(x => x.ticker === ticker);
        if (dir > 0) { if (s.cash < st.price) return toast("Not enough cash."); s.cash -= st.price; s.holdings[ticker] = (s.holdings[ticker] || 0) + 1; }
        else { if (!s.holdings[ticker]) return toast("You own none."); s.holdings[ticker]--; s.cash += st.price; }
        s.stats.stockTrades++; log("exchange", (dir > 0 ? "Bought " : "Sold ") + ticker, st.price); save(); announceTokens(); render();
      };
      app.querySelectorAll("[data-buy]").forEach(b => b.onclick = () => trade(b.dataset.buy, 1));
      app.querySelectorAll("[data-sell]").forEach(b => b.onclick = () => trade(b.dataset.sell, -1));
      later(() => {
        if (sheet !== "exchange") return;
        s.stocks.forEach(st => { st.price = Math.max(3, Math.round(st.price * (1 + (Math.random() - 0.48) * 0.06))); st.history.push(st.price); });
        save(); render();
      }, 10000);
    }
    if (id === "tourney") app.querySelectorAll("[data-tourney]").forEach(b => b.onclick = () => {
      const events = [["Baron's Bounty", 50, 250], ["Midnight Sit-and-Go", 100, 500], ["Midnight Championship", 250, 2350]];
      const [name, entry, pool] = events[+b.dataset.tourney];
      if (s.cash < entry) return toast("Need " + money(entry) + " entry.");
      s.cash -= entry; save();
      let stack = 1000, villain = 1000, hand = 0;
      const box = $("#tourney-play");
      const playHand = () => {
        hand++;
        const blind = 10 * Math.pow(2, Math.floor((hand - 1) / 3));
        const deck = E.shuffle(E.createDeck());
        const hole = [deck.pop(), deck.pop()], board = [deck.pop(), deck.pop(), deck.pop()];
        let eq = 0.5; try { eq = E.equityMonteCarlo(hole, board, 1, 300); } catch (e) {}
        box.innerHTML = "<h3>" + name + " — hand " + hand + ", blinds " + money(blind) + "/" + money(blind * 2) + "</h3>" +
          "<p>Your stack " + money(stack) + " · Villain " + money(villain) + " · Pool " + money(pool) + "</p>" +
          '<div class="hero-cards">' + hole.map(c => cardHTML(c)).join("") + "</div>" +
          '<div class="board-row">' + board.map(c => cardHTML(c)).join("") + "</div>" +
          "<p>Equity ~" + Math.round(eq * 100) + "%</p><div class='grid'>" +
          '<button class="btn" id="t-fold">Fold</button><button class="btn gold" id="t-call">Call</button><button class="btn red" id="t-allin">All-in</button></div>';
        const resolve = stake => {
          const win = Math.random() < eq;
          if (win) { stack += stake; villain -= stake; } else { stack -= stake; villain += stake; }
          window.BBSound.chip(stake);
          if (villain <= 0) {
            s.stats.tournaments++; s.circuit += 50;
            creditHouse(pool, name + " winner");
            if (name.includes("Championship")) s.goldenTickets++;
            log("tourney", "Won " + name, pool); save(); announceTokens();
            box.innerHTML = "<h3>🏆 Trophy! You win " + name + " — " + money(pool) + "</h3>";
            return;
          }
          if (stack <= 0) { log("tourney", "Eliminated from " + name, -entry); save(); box.innerHTML = "<h3>Eliminated from " + name + ".</h3>"; return; }
          playHand();
        };
        $("#t-fold").onclick = () => { stack -= blind; villain += blind; if (stack <= 0) { box.innerHTML = "<h3>Eliminated.</h3>"; save(); return; } playHand(); };
        $("#t-call").onclick = () => resolve(Math.min(stack, villain, blind * 4));
        $("#t-allin").onclick = () => resolve(Math.min(stack, villain));
      };
      playHand();
    });
    if (id === "scratch") on("#scratch-go", () => {
      let prize;
      if (s.goldenTickets > 0) { s.goldenTickets--; prize = [100, 250, 500, 1000, 1500][Math.floor(Math.random() * 5)]; }
      else {
        if (scratchReadyIn()) return;
        s.scratchAt = Date.now(); s.scratchCount++; s.stats.scratches++;
        if (s.scratchCount % 8 === 0) { s.goldenTickets++; toast("🎟 Golden ticket earned!"); }
        prize = [0, 0, 10, 25, 50, 100][Math.floor(Math.random() * 6)];
      }
      if (prize) creditHouse(prize, "Scratch ticket");
      log("scratch", "Scratch prize", prize); save(); announceTokens();
      $("#scratch-result").innerHTML = "<h3>" + (prize ? "🎉 " + money(prize) : "No prize this time.") + "</h3>";
      window.BBSound.chip(prize || 10);
    });
    if (id === "slots") on("#slots-go", () => {
      if (s.cash < 10) return toast("Need $10.");
      s.cash -= 10;
      const syms = ["♠", "♥", "♦", "♣", "🎩", "🪙"];
      const reels = [0, 1, 2].map(() => syms[Math.floor(Math.random() * syms.length)]);
      $("#slot-reels").innerHTML = reels.map(r => '<div class="card"><b>' + r + "</b></div>").join("");
      let prize = 0;
      if (reels[0] === reels[1] && reels[1] === reels[2]) prize = reels[0] === "🎩" ? 500 : 150;
      else if (reels[0] === reels[1] || reels[1] === reels[2] || reels[0] === reels[2]) prize = 20;
      if (prize) creditHouse(prize, "Slots");
      log("slots", "Slots " + reels.join(" "), prize - 10); save();
      $("#slots-result").innerHTML = "<h3>" + (prize ? "🎉 " + money(prize) : "No win.") + "</h3>";
      window.BBSound.chip(prize || 10);
    });
    if (id === "friends") {
      on("#room-create", () => {
        const code = Math.random().toString(36).slice(2, 8).toUpperCase();
        $("#room-result").innerHTML = "<p>Room code <b>" + code + "</b> — joining arrives with realtime multiplayer.</p>";
      });
      if (window.BBCloud) window.BBCloud.leaderboard(10).then(rows => {
        const box = $("#cloud-board");
        if (!box || !rows || !rows.length) return;
        box.innerHTML = rows.map((r, i) =>
          '<div class="row"><span>' + (i + 1) + ". <b>" + esc(r.name) + " [" + esc(r.tag) + "]</b></span><span class='badge'>" + money(r.net_worth) + "</span></div>").join("");
      });
    }
    if (id === "profile") {
      app.querySelectorAll("[data-frame]").forEach(b => b.onclick = () => { s.profile.frame = b.dataset.frame; save(); render(); });
      on("#prof-save", () => {
        const clean = t => t.replace(/\b(fuck|shit|bitch)\b/gi, "•••");
        s.profile.title = clean($("#prof-title").value.trim() || "Member");
        s.profile.motto = clean($("#prof-motto").value.trim());
        s.profile.favouriteHand = $("#prof-hand").value.trim();
        save(); toast("Profile saved."); render();
      });
    }
    if (id === "wardrobe") {
      app.querySelectorAll("[data-outfit]").forEach(b => b.onclick = () => { s.wardrobe.outfit = b.dataset.outfit; save(); render(); });
      app.querySelectorAll("[data-acc]").forEach(b => b.onclick = () => { s.wardrobe.accessory = b.dataset.acc; save(); render(); });
      app.querySelectorAll("[data-colour]").forEach(b => b.onclick = () => { s.wardrobe.colour = b.dataset.colour; save(); render(); });
    }
    if (id === "music") {
      on("#snd-on", () => { window.BBSound.set({ on: !window.BBSound.prefs.on }); render(); });
      on("#snd-amb", () => { const on2 = !window.BBSound.prefs.ambience; window.BBSound.set({ ambience: on2 }); if (on2) window.BBSound.startAmbience(); render(); });
      on("#snd-test", () => window.BBSound.chip(500));
      const v = $("#snd-chipvol"); if (v) v.oninput = () => window.BBSound.set({ chipVol: +v.value / 100 });
    }
  }

  document.addEventListener("pointerdown", () => window.BBSound.startAmbience(), { once: true });
  render(); // local first — never block the table on the network
  if (window.BBCloud) {
    window.BBCloud.init(() => { if (view !== "table") render(); }).then(() => {
      if (view !== "table") render();
    });
  }
})();

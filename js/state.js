/* BlackBaron local state + game data. Supabase replaces persistence in phase 2;
   the shape here mirrors supabase/migrations/0001_init.sql. */
(function () {
  const KEY = "blackbaron-v1";
  const REGULARS = [
    { name: "Baron Black", tag: "BAR", epithet: "The House", bio: "Founded the lounge on a single gold chip and a longer memory. Respects a shown bluff more than a shown winner.", line: "The house remembers.", rival: "Velvet Mae" },
    { name: "Velvet Mae", tag: "MAE", epithet: "The Needle", bio: "Sings Tuesdays, needles everyone nightly. Folds like a rumour and raises like a verdict.", line: "Darling, that fold had a tell.", rival: "Baron Black" },
    { name: "Vault Bob", tag: "BOB", epithet: "The Lock", bio: "Ex-bank guard. Counts chips twice, trusts people once, and never chases a draw he cannot price.", line: "Vault's shut.", rival: "Chancey Noir" },
    { name: "Monocle Pete", tag: "PET", epithet: "The Professor", bio: "Quotes odds at breakfast. His monocle has seen every bad beat since the lounge opened.", line: "The maths, my friend, the maths.", rival: "Obsidian Rex" },
    { name: "Chancey Noir", tag: "CHN", epithet: "The Gambler", bio: "Believes fortune favours the seated. Will call to see, then make seeing expensive.", line: "One more card. Always one more.", rival: "Vault Bob" },
    { name: "Baroness Vera", tag: "VER", epithet: "The Blade", bio: "Inherited a title and earned the table. Polite, precise, and utterly without mercy on the river.", line: "How unfortunate for you.", rival: "Midnight Kate" },
    { name: "Obsidian Rex", tag: "REX", epithet: "The Stone", bio: "Says little, bets less, wins quietly. The regulars check the door when Rex raises.", line: "…", rival: "Monocle Pete" },
    { name: "Midnight Kate", tag: "KAT", epithet: "The Closer", bio: "Arrives at midnight, leaves with the room's respect and usually its money.", line: "It's my hour now.", rival: "Baroness Vera" }
  ];
  const STOCKS = [
    ["Baron Grand Casino", "RRR", 142], ["Midnight Felt Gaming", "CDC", 88], ["Velvet Rope Hotels", "SLF", 64],
    ["Cigar Lounge Co", "VLT", 37], ["High-Roller Airlines", "BDH", 121], ["Obsidian Motors", "PPP", 203],
    ["Baroness Reserve Spirits", "BWW", 56], ["Ivory Chip Atelier", "THT", 29], ["Gilded Vault Bank", "GVB", 176],
    ["Obsidian Security", "OBX", 94], ["Noir Cabaret", "NOIR", 41], ["Baroness Yachts", "BYT", 158]
  ].map(([name, ticker, price]) => ({ name, ticker, price, history: [price] }));
  const TIERS = ["Bronze", "Silver", "Gold", "Platinum", "BlackBaron"];
  const TIER_REWARD = [25, 100, 400, 2000, 10000];
  const TOKEN_DEFS = [];
  const tokenKinds = [
    ["hands", "Hands played", [1, 25, 100, 500, 2500]], ["wins", "Hands won", [1, 10, 50, 250, 1000]],
    ["showdownWins", "Showdown wins", [1, 5, 25, 100, 500]], ["foldWins", "Wins by fold", [1, 5, 25, 100, 500]],
    ["biggestPot", "Biggest pot $", [100, 500, 1000, 5000, 25000]], ["streak", "Best win streak", [2, 3, 5, 7, 10]],
    ["tournaments", "Tournament wins", [1, 2, 3, 5, 10]], ["scratches", "Scratch tickets", [1, 4, 8, 25, 100]],
    ["stockTrades", "Exchange trades", [1, 5, 20, 50, 200]], ["loansSettled", "Loans settled", [1, 2, 5, 10, 25]],
    ["netWorth", "Net worth $", [3000, 10000, 50000, 100000, 250000]], ["dividends", "Dividends collected", [1, 3, 10, 25, 100]]
  ];
  tokenKinds.forEach(([stat, label, goals], k) => goals.forEach((goal, t) =>
    TOKEN_DEFS.push({ id: stat + "-" + t, stat, label, goal, tier: TIERS[t], reward: TIER_REWARD[t] * (k % 3 === 0 ? 2 : 1) })));
  const OUTFITS = ["Baron tailcoat", "Midnight tux", "Evening gown", "Pirate", "Knight", "Soldier", "Banker", "Doctor", "Chef", "Pilot", "Cowboy", "Wizard", "Astronaut", "Detective", "Athlete", "Royal"];
  const ACCESSORIES = ["Top hat", "Monocle", "Eyepatch", "Shield", "Briefcase", "Stethoscope", "Magic wand", "Sword", "Gold bowtie", "Cane", "Rose"];
  function today() { return new Date().toISOString().slice(0, 10); }
  function defaults() {
    return {
      name: "", tag: "", cash: 2500, bank: 0, entertainment: 0,
      capDate: today(), capEarned: 0, dividendIn: 12, coolerHands: 0,
      scratchAt: 0, scratchCount: 0, goldenTickets: 0,
      stats: { hands: 0, wins: 0, showdownWins: 0, foldWins: 0, biggestPot: 0, streak: 0, bestStreak: 0, tournaments: 0, scratches: 0, stockTrades: 0, loansSettled: 0, dividends: 0 },
      holdings: {}, stocks: JSON.parse(JSON.stringify(STOCKS)), tokens: {}, ledger: [],
      circuit: 0, profile: { title: "Member", motto: "", favouriteHand: "A♠ K♠", frame: "Gold", crest: "♠", backdrop: "Lounge", showcase: [] },
      wardrobe: { outfit: "Baron tailcoat", colour: "Black", accessory: "Top hat" },
      loans: [], friends: [], playerCodeHash: "", mode: "cpu-humans", buyIn: 500
    };
  }
  let s;
  try { s = Object.assign(defaults(), JSON.parse(localStorage.getItem(KEY) || "{}")); }
  catch (e) { s = defaults(); }
  s.stats = Object.assign(defaults().stats, s.stats || {});
  s.profile = Object.assign(defaults().profile, s.profile || {});
  if (!Array.isArray(s.stocks) || s.stocks.length !== 12) s.stocks = JSON.parse(JSON.stringify(STOCKS));
  function save() {
    localStorage.setItem(KEY, JSON.stringify(s));
    if (window.BBCloud) window.BBCloud.queueSave();
  }
  function netWorth() {
    const stockVal = Object.entries(s.holdings).reduce((sum, [t, n]) => {
      const st = s.stocks.find(x => x.ticker === t); return sum + (st ? st.price * n : 0);
    }, 0);
    return Math.round(s.cash + s.bank + stockVal);
  }
  function rank() {
    const n = netWorth();
    if (n >= 250000) return "the Baron"; if (n >= 50000) return "Wealthy";
    if (n >= 10000) return "Middle Class"; if (n >= 1000) return "Working Class"; return "Broke";
  }
  function log(kind, text, amount) {
    s.ledger.unshift({ at: Date.now(), kind, text, amount: amount || 0 });
    s.ledger = s.ledger.slice(0, 120);
  }
  /* House money: $2,000/day cap, overflow to entertainment winnings. */
  function creditHouse(amount, label) {
    if (s.capDate !== today()) { s.capDate = today(); s.capEarned = 0; }
    const room = Math.max(0, 2000 - s.capEarned);
    const toCash = Math.min(room, amount), overflow = amount - toCash;
    s.cash += toCash; s.entertainment += overflow; s.capEarned += toCash;
    log("house", label + (overflow ? " (+" + overflow + " entertainment over cap)" : ""), amount);
    save(); return { toCash, overflow };
  }
  function checkTokens() {
    const fresh = [];
    const stats = Object.assign({}, s.stats, { netWorth: netWorth(), streak: s.stats.bestStreak });
    TOKEN_DEFS.forEach(t => {
      if (!s.tokens[t.id] && (stats[t.stat] || 0) >= t.goal) {
        s.tokens[t.id] = Date.now(); fresh.push(t);
        creditHouse(t.reward, "Token unlocked: " + t.label + " " + t.goal);
      }
    });
    if (fresh.length) save();
    return fresh;
  }
  window.BBState = { s, save, netWorth, rank, log, creditHouse, checkTokens, today };
  window.BBData = { REGULARS, STOCKS, TIERS, TOKEN_DEFS, OUTFITS, ACCESSORIES };
})();

/* BlackBaron cloud sync (Phase 2).
   Anonymous Supabase sign-in + progress save/load via RPCs from
   supabase/migrations/0002_progress.sql. Every failure path falls back to
   localStorage solo play — the game must never block on the network. */
(function () {
  const cfg = window.BB_CONFIG || {};
  let client = null;
  let status = "local"; // local | connecting | cloud | unclaimed | error
  let statusNote = "Local only";
  let applyingRemote = false;
  let saveTimer = null;
  let saveInFlight = false;
  let saveDirty = false;
  let onChange = null;

  function setStatus(next, note) {
    status = next;
    statusNote = note || next;
    if (onChange) { try { onChange(status, statusNote); } catch (e) {} }
  }
  function configured() {
    return !!(cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase && window.supabase.createClient);
  }

  async function ensureSession() {
    const { data } = await client.auth.getSession();
    if (data && data.session) return data.session;
    const { data: anon, error } = await client.auth.signInAnonymously();
    if (error) throw error;
    return anon.session;
  }

  /* Merge a get_my_progress() payload into local state. Server wins. */
  function applyRemote(payload) {
    if (!payload) return false;
    const s = window.BBState.s;
    applyingRemote = true;
    try {
      const prog = payload.progress && typeof payload.progress === "object" ? payload.progress : {};
      const keepStocks = s.stocks;
      Object.keys(prog).forEach(k => { if (k !== "playerCodeHash") s[k] = prog[k]; });
      if (!Array.isArray(s.stocks) || s.stocks.length !== 12) s.stocks = keepStocks;
      s.name = payload.name || s.name;
      s.tag = payload.tag || s.tag;
      if (payload.profile && Object.keys(payload.profile).length) s.profile = Object.assign({}, s.profile, payload.profile);
      if (payload.stats && Object.keys(payload.stats).length) s.stats = Object.assign({}, s.stats, payload.stats);
      if (typeof payload.cash === "number") s.cash = payload.cash;
      if (typeof payload.bank === "number") s.bank = payload.bank;
      if (typeof payload.entertainment === "number") s.entertainment = payload.entertainment;
      if (payload.daily_earned_on) {
        s.capDate = String(payload.daily_earned_on).slice(0, 10);
        s.capEarned = payload.daily_earned || 0;
      }
      if (payload.tokens && Object.keys(payload.tokens).length) s.tokens = Object.assign({}, payload.tokens, s.tokens);
      if (payload.holdings && Object.keys(payload.holdings).length) s.holdings = payload.holdings;
      s.cloudProfileId = payload.profile_id || s.cloudProfileId || "";
      window.BBState.save();
    } finally { applyingRemote = false; }
    return true;
  }

  async function loadRemote() {
    const { data, error } = await client.rpc("get_my_progress");
    if (error) throw error;
    return data; // null when this auth user has no profile yet
  }

  async function init(changeCb) {
    onChange = changeCb || onChange;
    if (!configured()) { setStatus("local", "Local only (no Supabase config)"); return status; }
    setStatus("connecting", "Connecting to cloud…");
    try {
      client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
      await ensureSession();
      const payload = await loadRemote();
      if (payload) {
        applyRemote(payload);
        setStatus("cloud", "☁ Progress saved to cloud");
      } else {
        setStatus("unclaimed", "☁ Connected — claim a name to save progress");
      }
    } catch (e) {
      client = null;
      const msg = String((e && e.message) || e);
      setStatus("error", /anonymous/i.test(msg)
        ? "Local only (enable Anonymous sign-ins in Supabase)"
        : "Local only (cloud unreachable)");
    }
    return status;
  }

  function snapshot() {
    const s = window.BBState.s;
    const copy = JSON.parse(JSON.stringify(s));
    delete copy.playerCodeHash;
    copy.ledger = (copy.ledger || []).slice(0, 60);
    return copy;
  }

  async function saveNow() {
    if (!client || status !== "cloud") return false;
    if (saveInFlight) { saveDirty = true; return false; }
    saveInFlight = true;
    try {
      const { error } = await client.rpc("save_progress", { p_progress: snapshot() });
      if (error) throw error;
      setStatus("cloud", "☁ Progress saved to cloud");
      return true;
    } catch (e) {
      setStatus("error", "Cloud save failed — progress kept on this device");
      return false;
    } finally {
      saveInFlight = false;
      if (saveDirty) { saveDirty = false; queueSave(800); }
    }
  }

  function queueSave(delay) {
    if (applyingRemote || !client || status !== "cloud") return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, typeof delay === "number" ? delay : 1500);
  }

  /* Claim name/tag in the cloud. Returns {ok, playerCode} or {ok:false,error}.
     On success local progress is pushed up, so an existing local bankroll
     migrates instead of resetting to the $2,500 claim grant. */
  async function claim(name, tag) {
    if (!client) return { ok: false, error: "offline" };
    try {
      await ensureSession();
      const { data, error } = await client.rpc("claim_account", { p_name: name, p_tag: tag });
      if (error) {
        if (/already_claimed/.test(error.message || "")) {
          const payload = await loadRemote();
          if (payload) { applyRemote(payload); setStatus("cloud", "☁ Progress saved to cloud"); return { ok: true, restored: true }; }
        }
        return { ok: false, error: error.message || "claim_failed" };
      }
      const s = window.BBState.s;
      const hadLocalProgress = s.stats && (s.stats.hands > 0 || s.cash !== 2500 || s.bank > 0);
      s.name = data.name; s.tag = data.tag; s.cloudProfileId = data.profile_id;
      if (!hadLocalProgress) { s.cash = data.cash; s.bank = data.bank; s.entertainment = data.entertainment; }
      window.BBState.save();
      setStatus("cloud", "☁ Progress saved to cloud");
      await saveNow();
      return { ok: true, playerCode: data.player_code };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  async function restore(code) {
    if (!client) {
      if (!configured()) return { ok: false, error: "offline" };
      client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
    }
    try {
      await ensureSession();
      const { data, error } = await client.rpc("restore_with_code", { p_code: String(code || "").trim().toUpperCase() });
      if (error) return { ok: false, error: error.message || "restore_failed" };
      if (data && data.progress) applyRemote(data.progress);
      setStatus("cloud", "☁ Progress saved to cloud");
      return { ok: true, playerCode: data && data.player_code };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  async function mintCode() {
    if (!client || status !== "cloud") return { ok: false, error: "offline" };
    try {
      const { data, error } = await client.rpc("mint_player_code");
      if (error) return { ok: false, error: error.message || "mint_failed" };
      return { ok: true, playerCode: data.player_code };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  async function leaderboard(limit) {
    if (!client) return null;
    try {
      const { data, error } = await client.from("leaderboard")
        .select("name,tag,net_worth,cash,bank")
        .order("net_worth", { ascending: false })
        .limit(limit || 10);
      if (error) return null;
      return data;
    } catch (e) { return null; }
  }

  window.addEventListener("beforeunload", () => { if (saveTimer) { clearTimeout(saveTimer); saveNow(); } });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && saveTimer) { clearTimeout(saveTimer); saveNow(); }
  });

  window.BBCloud = {
    init, claim, restore, mintCode, leaderboard, queueSave, saveNow,
    get status() { return status; },
    get statusNote() { return statusNote; },
    get online() { return status === "cloud"; }
  };
})();

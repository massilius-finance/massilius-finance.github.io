// Massilius — espace membres : connexion Discord réservée au serveur + tableau de bord perso.
(() => {
  const C = window.MASSILIUS_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  const GATE = ["v-setup", "v-login", "v-check", "v-denied", "v-error"];
  function show(v) {
    GATE.forEach((id) => ($(id).hidden = id !== v));
    $("gate").hidden = v === "v-app";
    $("v-app").hidden = v !== "v-app";
    $("tabs").hidden = v !== "v-app";
  }

  if (!C.SUPABASE_URL || !C.SUPABASE_ANON_KEY || !window.supabase) return show("v-setup");
  const sb = window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY);
  const here = location.origin + location.pathname;
  if (C.DISCORD_INVITE) { $("invite").href = C.DISCORD_INVITE; $("invite").hidden = false; }

  // ---------- petits outils ----------
  // Construit un élément sans jamais interpréter de HTML venu des données (anti-injection).
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "href") { if (/^https?:\/\//i.test(v)) el.href = v; }
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
    return el;
  }
  const ext = (href, label, cls) => h("a", { href, target: "_blank", rel: "noopener noreferrer", class: cls }, label);
  let toastT;
  function toast(msg, err) {
    const t = $("toast"); t.textContent = msg; t.className = "toast" + (err ? " err" : ""); t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2600);
  }
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
  const dayMinus = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
  const num = (x) => Number(x).toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
  const sc = (s) => (s >= 60 ? "s-hi" : s >= 40 ? "s-mid" : "s-lo");

  // ---------- connexion ----------
  const login = () => sb.auth.signInWithOAuth({
    provider: "discord", options: { scopes: "identify guilds.members.read", redirectTo: here } });
  $("login").onclick = login;
  $("retry").onclick = async () => { await sb.auth.signOut(); login(); };
  $("err-retry").onclick = () => location.reload();
  $("logout").onclick = async () => { await sb.auth.signOut(); location.replace(here); };
  function fail(msg) { $("err").textContent = msg; show("v-error"); }

  async function verify(session) {
    if (!session.provider_token) return; // jeton Discord dispo seulement juste après la connexion
    show("v-check");
    const { error } = await sb.functions.invoke("verify-member", { body: { provider_token: session.provider_token } });
    if (error) {
      let detail = error.message || String(error);
      try { const b = await error.context.json(); if (b && b.error) detail = b.error; } catch (_) {}
      throw new Error("Vérification Discord impossible : " + detail);
    }
  }

  let ME = null;
  async function enter(session) {
    try {
      await verify(session);
      const { data: p, error } = await sb.from("profiles").select("*").eq("id", session.user.id).single();
      if (error) throw error;
      $("who").hidden = false;
      $("who-name").textContent = p.username || "membre";
      if (p.avatar_url) $("who-avatar").src = p.avatar_url; else $("who-avatar").hidden = true;
      const fresh = p.checked_at && Date.now() - new Date(p.checked_at).getTime() < 7 * 864e5;
      if (!p.is_member || !fresh) return show("v-denied");
      ME = session.user.id;
      await loadAll();
      await loadReports();
      show("v-app");
      prices();
      presence(session.user.id);
    } catch (e) { fail(e.message || String(e)); }
  }

  let entered = null;
  sb.auth.onAuthStateChange((evt, session) => {
    if (evt === "SIGNED_OUT" || !session) { entered = null; return show("v-login"); }
    if (entered === session.user.id) return;
    entered = session.user.id;
    setTimeout(() => enter(session), 0);
  });

  // =====================================================================
  //  « En ligne en ce moment » : nombre de membres avec le site ouvert.
  //  Chaque membre s'annonce sur un canal temps réel ; le compteur
  //  n'est affiché qu'à l'admin. On ne diffuse qu'un battement anonyme,
  //  dédoublonné par compte (plusieurs onglets = 1 personne).
  // =====================================================================
  let onlineChan = null;
  function presence(uid) {
    if (onlineChan) return;
    onlineChan = sb.channel("online", { config: { presence: { key: uid } } });
    const refresh = () => {
      // Visible par tous les membres : c'est juste un nombre, rien de personnel.
      const n = Object.keys(onlineChan.presenceState()).length;
      $("online").hidden = false;
      $("online-n").textContent = n;
    };
    onlineChan.on("presence", { event: "sync" }, refresh)
      .on("presence", { event: "join" }, refresh)
      .on("presence", { event: "leave" }, refresh)
      .subscribe((status) => { if (status === "SUBSCRIBED") onlineChan.track({ at: Date.now() }); });
    addEventListener("beforeunload", () => { try { onlineChan.untrack(); } catch (_) {} });
  }

  // =====================================================================
  //  Tableau de bord perso
  // =====================================================================
  const S = { opps: [], tracks: new Map(), dones: [], gains: [], settings: { minutes_per_day: 20, min_score: 45 }, meta: {} };
  const FREE = { free: "100 % gratuit", catch: "Gratuit avec condition", paid: "Payant" };
  const TOKEN = { live: "Token en circulation", confirmed: "Token annoncé", none: "Pas de token", nft: "NFT", closed: "Terminé" };
  const POT = { 1: "spéculatif", 2: "moyen", 3: "élevé" };
  const TIPS = [
    "Utilise un wallet dédié aux airdrops, séparé de tout ce qui a de la valeur.",
    "Ne passe que par le site officiel ou le compte X vérifié du projet, jamais par un lien reçu en DM.",
    "Un « checker » ou « claim » hors du domaine officiel = arnaque dans 99 % des cas.",
    "Si on te demande de payer pour débloquer des gains gratuits, c'est une arnaque.",
    "Un seul compte par personne : le multi-compte est détecté (anti-Sybil) et te fait perdre l'airdrop.",
    "Fais un petit retrait test dès que tu atteins le seuil d'un faucet, avant d'y passer plus de temps.",
  ];
  const MIN = { faucet: 5, airdrop: 5, discovery: 10 };

  async function loadAll() {
    const [o, t, d, g, s, m] = await Promise.all([
      sb.from("opportunities").select("id,type,name,score,flags,data,detail,active").eq("active", true),
      sb.from("tracks").select("opp_id,state,since"),
      sb.from("dones").select("opp_id,day").gte("day", dayMinus(today(), 400)),
      sb.from("gains").select("id,at,amount,currency,source,usd").order("at", { ascending: false }),
      sb.from("settings").select("minutes_per_day,min_score").maybeSingle(),
      sb.from("meta").select("key,value"),
    ]);
    for (const r of [o, t, d, g, s, m]) if (r.error) throw r.error;
    S.opps = o.data; S.dones = d.data; S.gains = g.data;
    S.tracks = new Map(t.data.map((x) => [x.opp_id, x.state]));
    if (s.data) S.settings = s.data;
    S.meta = Object.fromEntries(m.data.map((x) => [x.key, x.value]));
    renderAll();
    await loadWallets();
  }

  const stateOf = (id) => S.tracks.get(id) || "";
  const doneToday = () => new Set(S.dones.filter((d) => d.day === today()).map((d) => d.opp_id));
  function streak() {
    const days = new Set(S.dones.map((d) => d.day));
    let d = today(), n = 0;
    if (!days.has(d)) d = dayMinus(d, 1);
    while (days.has(d)) { n++; d = dayMinus(d, 1); }
    return n;
  }
  const linkFor = (o) => o.type === "airdrop" ? (o.detail?.official_site || o.data?.url || "") : (o.data?.review || "");

  function plan() {
    const budget = S.settings.minutes_per_day, done = doneToday(), tasks = [];
    let used = 0;
    const tracked = S.opps.filter((o) => stateOf(o.id) === "joined")
      .sort((a, b) => (a.type !== "faucet") - (b.type !== "faucet") || (b.score || 0) - (a.score || 0));
    for (const o of tracked) {
      const m = o.type === "faucet" ? MIN.faucet : MIN.airdrop;
      tasks.push({ o, kind: "suivi", min: m, done: done.has(o.id),
        what: o.type === "faucet" ? "Réclame / fais 1-2 offres, retire dès le seuil" : "Quêtes du jour + vérifie les annonces officielles" });
      used += m;
    }
    const fresh = S.opps.filter((o) => o.type === "airdrop" && !stateOf(o.id) && !scamFor(o) && o.data?.free_level === "free"
      && (o.score || 0) >= S.settings.min_score).sort((a, b) => (b.score || 0) - (a.score || 0));
    let disc = 0;
    for (const o of fresh) {
      if (used + MIN.discovery > budget && disc >= 1) break;
      tasks.push({ o, kind: "découverte", min: MIN.discovery, what: "Lis la fiche, vérifie le site officiel, puis Suivre ou Ignorer" });
      used += MIN.discovery; disc++;
    }
    if (!tracked.some((o) => o.type === "faucet")) {
      S.opps.filter((o) => o.type === "faucet" && !stateOf(o.id) && !scamFor(o)).sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 2)
        .forEach((o) => tasks.push({ o, kind: "découverte", min: MIN.discovery, what: "Site qui paie en crypto (vérifié) : inscris-toi, puis Suivre" }));
    }
    return { tasks, used, budget };
  }

  // ---------- actions (écrites directement dans TA base, protégée par la RLS) ----------
  async function setState(o, state) {
    const r = state
      ? await sb.from("tracks").upsert({ user_id: ME, opp_id: o.id, state })
      : await sb.from("tracks").delete().eq("opp_id", o.id);
    if (r.error) return toast("Erreur : " + r.error.message, true);
    state ? S.tracks.set(o.id, state) : S.tracks.delete(o.id);
    toast(state === "joined" ? `${o.name} : suivi` : state === "ignored" ? `${o.name} : ignoré` : `${o.name} : retiré`);
    renderAll();
  }
  async function toggleDone(o, isDone) {
    const day = today();
    const r = isDone
      ? await sb.from("dones").delete().eq("opp_id", o.id).eq("day", day)
      : await sb.from("dones").upsert({ user_id: ME, opp_id: o.id, day });
    if (r.error) return toast("Erreur : " + r.error.message, true);
    S.dones = isDone ? S.dones.filter((d) => !(d.opp_id === o.id && d.day === day)) : [...S.dones, { opp_id: o.id, day }];
    if (!isDone) toast(`✅ ${o.name} fait · série : ${streak()} jour(s)`);
    renderAll();
  }

  function stateButtons(o) {
    const st = stateOf(o.id);
    if (st === "joined") return [h("button", { class: "btn ghost", onclick: () => setState(o, null) }, "Ne plus suivre")];
    if (st === "ignored") return [h("button", { class: "btn ghost", onclick: () => setState(o, null) }, "Restaurer")];
    return [h("button", { class: "btn pink", onclick: () => setState(o, "joined") }, "Suivre"),
            h("button", { class: "btn ghost", onclick: () => setState(o, "ignored") }, "Ignorer")];
  }

  // ---------- rendu ----------
  function renderAll() { renderTasks(); renderOpps(); renderFaucets(); renderSide(); }

  function renderTasks() {
    const p = plan();
    $("jour-aside").textContent = `${p.used} min sur ${p.budget}`;
    $("k-min").textContent = p.used;
    $("tasks").replaceChildren(...p.tasks.map((t) => h("article", { class: "card task" + (t.done ? " done" : "") },
      h("div", { class: "card-head" }, h("span", { class: "kind" }, t.kind), h("span", { class: "dur" }, `${t.min} min`)),
      h("h3", {}, t.o.name), scamBox(t.o), h("p", {}, t.what),
      h("div", { class: "card-foot" },
        ext(linkFor(t.o), "Ouvrir", "btn"),
        h("span", { class: "acts" }, t.kind === "suivi"
          ? h("button", { class: t.done ? "btn ghost" : "btn pink", onclick: () => toggleDone(t.o, t.done) }, t.done ? "Annuler" : "Fait")
          : stateButtons(t.o))))));
    $("tasks-empty").hidden = p.tasks.length > 0;
  }

  function oppCard(o) {
    const d = o.data || {}, det = o.detail || {}, g = det.glance || {}, s = o.score || 0, st = stateOf(o.id);
    const facts = [["Status", "Statut"], ["Deadline", "Échéance"], ["Cost", "Coût"]].filter(([k]) => g[k])
      .map(([k, l]) => h("li", {}, h("b", {}, l), g[k]));
    const links = [d.url && ext(d.url, "Fiche"), det.official_site && ext(det.official_site, "Site officiel"), det.official_x && ext(det.official_x, "X")];
    return h("article", { class: "card" + (st ? " " + st : "") },
      h("div", { class: "card-head" }, h("span", { class: "badge " + sc(s) }, s),
        h("div", {}, h("h3", {}, o.name, st === "joined" && h("span", { class: "pill" }, "suivi")),
          h("span", { class: "mut" }, [d.kind, d.chain].filter(Boolean).join(" · ")))),
      h("div", { class: "tags" }, h("span", {}, FREE[d.free_level] || ""), h("span", {}, "Potentiel " + (POT[d.potential] || POT[1])),
        h("span", {}, TOKEN[d.token] || d.token || "")),
      scamBox(o),
      h("p", {}, d.desc || ""),
      facts.length && h("ul", { class: "facts" }, facts),
      (o.flags || []).length && h("ul", { class: "flags" }, o.flags.map((f) => h("li", {}, f))),
      h("div", { class: "card-foot" }, h("span", { class: "links" }, links), h("span", { class: "acts" }, stateButtons(o))));
  }

  function renderOpps() {
    const t = $("q").value.toLowerCase(), f = $("f").value, k = $("sort").value, hide = $("hide-ignored").checked;
    let list = S.opps.filter((o) => o.type === "airdrop").filter((o) => {
      const d = o.data || {}, st = stateOf(o.id);
      if (hide && st === "ignored" && f !== "all") return false;
      if (f === "joined" ? st !== "joined" : f !== "all" && d.free_level !== f) return false;
      return [o.name, d.kind, d.desc, d.chain].join(" ").toLowerCase().includes(t);
    });
    list.sort(k === "name" ? (a, b) => a.name.localeCompare(b.name)
      : k === "pot" ? (a, b) => (b.data?.potential || 1) - (a.data?.potential || 1) || (b.score || 0) - (a.score || 0)
      : (a, b) => (b.score || 0) - (a.score || 0));
    $("count").textContent = `${list.length} affichés`;
    $("opps").replaceChildren(...list.map(oppCard));
  }
  ["q", "f", "sort", "hide-ignored"].forEach((id) => $(id).addEventListener(id === "q" ? "input" : "change", renderOpps));

  function renderFaucets() {
    const gen = (S.meta.faucets_generated || "").slice(0, 10);
    $("fau-src").textContent = "Données : FreeCrypto.world (CC BY 4.0)" + (gen ? `, générées le ${gen}.` : ".");
    const list = S.opps.filter((o) => o.type === "faucet").sort((a, b) => (b.score || 0) - (a.score || 0));
    $("fau").replaceChildren(...list.map((o) => {
      const d = o.data || {}, s = o.score || 0, st = stateOf(o.id);
      return h("article", { class: "card" + (st ? " " + st : "") },
        h("div", { class: "card-head" }, h("span", { class: "badge " + sc(s) }, s),
          h("div", {}, h("h3", {}, o.name, st === "joined" && h("span", { class: "pill" }, "suivi")),
            h("span", { class: "mut" }, (d.coins || []).join(", ")))),
        scamBox(o),
        h("ul", { class: "facts" }, h("li", {}, h("b", {}, "Retrait mini"), d.minWithdrawal || "—"),
          h("li", {}, h("b", {}, "Paiement vérifié"), d.withdrawalConfirmed || "—")),
        (o.flags || []).length && h("ul", { class: "flags" }, o.flags.map((f) => h("li", {}, f))),
        h("div", { class: "card-foot" }, h("span", { class: "links" }, ext(d.review, "Avis + preuves")), h("span", { class: "acts" }, stateButtons(o))));
    }));
  }

  function renderSide() {
    const air = S.opps.filter((o) => o.type === "airdrop"), free = air.filter((o) => o.data?.free_level === "free");
    $("k-free").textContent = free.length;
    $("k-hi").textContent = free.filter((o) => (o.score || 0) >= 60).length;
    $("k-fau").textContent = S.opps.filter((o) => o.type === "faucet" && (o.score || 0) >= 50).length;
    $("k-joined").textContent = [...S.tracks.values()].filter((v) => v === "joined").length;
    $("k-streak").textContent = streak();
    const d0 = new Date(today() + "T12:00:00Z");
    $("tip").textContent = TIPS[Math.floor(d0.getTime() / 864e5) % TIPS.length];
    const alerts = S.opps.filter((o) => stateOf(o.id) === "joined" || (o.score || 0) >= 60)
      .flatMap((o) => (o.flags || []).filter((f) => f.startsWith("⏰")).map((f) => `${o.name} — ${f}`));
    $("alerts-box").hidden = !alerts.length;
    $("alerts").replaceChildren(...alerts.map((a) => h("div", { class: "alert" }, a)));
    if (S.meta.last_scan) $("meta").textContent = "Dernier scan · " + new Date(S.meta.last_scan).toLocaleString("fr-FR",
      { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).replace(" ", " à ");
    $("s-min").value = S.settings.minutes_per_day;
    $("s-score").value = S.settings.min_score;
    renderGains();
  }

  // ---------- réglages ----------
  $("s-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const row = { user_id: ME, minutes_per_day: Math.min(240, Math.max(5, +$("s-min").value || 20)),
      min_score: Math.min(100, Math.max(0, +$("s-score").value || 0)), updated_at: new Date().toISOString() };
    const { error } = await sb.from("settings").upsert(row);
    if (error) return toast("Erreur : " + error.message, true);
    S.settings = row; renderAll(); toast("Réglages enregistrés");
  });

  // ---------- gains ----------
  $("g-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const amount = parseFloat($("g-amount").value.replace(",", "."));
    const usdRaw = $("g-usd").value.trim();
    const usd = usdRaw ? parseFloat(usdRaw.replace(",", ".")) : null;
    const currency = $("g-cur").value.trim().toUpperCase();
    if (!(amount > 0) || !currency || (usdRaw && !(usd >= 0))) return toast("Montant ou valeur invalide", true);
    const { data, error } = await sb.from("gains")
      .insert({ user_id: ME, amount, currency, source: $("g-source").value.trim() || null, usd })
      .select("id,at,amount,currency,source,usd").single();
    if (error) return toast("Erreur : " + error.message, true);
    S.gains.unshift(data); ev.target.reset(); renderGains(); toast(`💰 ${num(amount)} ${currency} noté`);
  });
  async function delGain(g) {
    if (!confirm(`Supprimer le gain ${num(g.amount)} ${g.currency} ?`)) return;
    const { error } = await sb.from("gains").delete().eq("id", g.id);
    if (error) return toast("Erreur : " + error.message, true);
    S.gains = S.gains.filter((x) => x.id !== g.id); renderGains();
  }

  // ---------- cours en direct ----------
  const IDS = { BTC: "bitcoin", SATS: "bitcoin", ETH: "ethereum", SOL: "solana", USDT: "tether", USDC: "usd-coin", USD: "tether",
    DOGE: "dogecoin", LTC: "litecoin", BNB: "binancecoin", TRX: "tron", XRP: "ripple", DASH: "dash", TON: "the-open-network",
    POL: "polygon-ecosystem-token" };
  const BIN = { bitcoin: "BTCUSDT", ethereum: "ETHUSDT", solana: "SOLUSDT", dogecoin: "DOGEUSDT", litecoin: "LTCUSDT",
    binancecoin: "BNBUSDT", tron: "TRXUSDT", ripple: "XRPUSDT", dash: "DASHUSDT", "the-open-network": "TONUSDT",
    "polygon-ecosystem-token": "POLUSDT" };
  let P = {}, priceSrc = "";
  const fmtUsd = (v) => v == null ? "—" : "$" + v.toLocaleString("fr-FR", { minimumFractionDigits: v < 10 ? 3 : 2, maximumFractionDigits: v < 10 ? 4 : 2 });
  async function fromGecko() {
    const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=" + [...new Set(Object.values(IDS))].join(",") + "&vs_currencies=usd&include_24hr_change=true");
    if (!r.ok) throw new Error(r.status);
    const d = await r.json(), o = {};
    for (const k in d) o[k] = { usd: d[k].usd, chg: d[k].usd_24h_change };
    return o;
  }
  async function fromBinance() {
    const r = await fetch("https://api.binance.com/api/v3/ticker/24hr?symbols=" + encodeURIComponent(JSON.stringify(Object.values(BIN))));
    if (!r.ok) throw new Error(r.status);
    const o = { tether: { usd: 1, chg: 0 }, "usd-coin": { usd: 1, chg: 0 } };
    for (const t of await r.json()) { const id = Object.keys(BIN).find((k) => BIN[k] === t.symbol); o[id] = { usd: +t.lastPrice, chg: +t.priceChangePercent }; }
    return o;
  }
  const usdOf = (g) => { const id = IDS[g.currency]; if (id && P[id]) return g.amount * (g.currency === "SATS" ? 1e-8 : 1) * P[id].usd; return g.usd != null ? +g.usd : null; };
  function renderPrices() {
    for (const [id, el] of [["bitcoin", "btc"], ["ethereum", "eth"], ["solana", "sol"]]) {
      const p = P[id], v = $("p-" + el), c = $("c-" + el);
      if (!p) { v.textContent = "—"; c.textContent = ""; continue; }
      v.textContent = fmtUsd(p.usd);
      const ch = p.chg || 0;
      c.textContent = (ch >= 0 ? "▲ +" : "▼ ") + ch.toFixed(2) + " % 24 h";
      c.className = "chg " + (ch >= 0 ? "up" : "down");
    }
    $("src").replaceChildren(h("span", { class: "live" + (priceSrc ? "" : " off") }),
      priceSrc ? `${priceSrc} · ${new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : "hors ligne");
  }
  function renderGains() {
    const usdt = P.tether ? P.tether.usd : 1, btc = P.bitcoin ? P.bitcoin.usd : null;
    let tot = 0, unk = 0;
    S.gains.forEach((g) => { const u = usdOf(g); if (u == null) unk++; else tot += u; });
    $("g-usdt").textContent = (tot / usdt).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    $("g-btc").textContent = btc ? (tot / btc).toFixed(8) : "—";
    $("g-unk").textContent = unk ? `${unk} gain(s) sans prix connu : indique leur valeur en $` : "";
    $("g-list").replaceChildren(...S.gains.slice(0, 10).map((g) => {
      const u = usdOf(g);
      return h("li", {}, h("span", { class: "lbl" }, `${num(g.amount)} ${g.currency}` + (g.source ? ` · ${g.source}` : "")),
        h("span", { class: "v" }, u == null ? "?" : `≈ ${(u / usdt).toFixed(2)} USDT`),
        h("button", { class: "x", title: "Supprimer", onclick: () => delGain(g) }, "×"));
    }));
  }
  let priceTimer;
  async function prices() {
    try { P = await fromGecko(); priceSrc = "CoinGecko"; }
    catch (e) { try { P = await fromBinance(); priceSrc = "Binance"; } catch (e2) { priceSrc = ""; } }
    renderPrices(); renderGains(); renderWallets();
    clearTimeout(priceTimer); priceTimer = setTimeout(prices, 60000);
  }
  // =====================================================================
  //  Wallets : liaison par signature (message texte), soldes en lecture seule, relevés, dons
  //  Règle : on ne demande JAMAIS d'« approve », de « permit » ni de « setApprovalForAll ».
  // =====================================================================
  const W = { list: [], bal: new Map(), snaps: [], evm: new Map(), sol: null, loading: false };

  const EVM = [
    { id: "eth", name: "Ethereum", chainId: 1, rpc: "https://ethereum-rpc.publicnode.com", native: "ETH",
      tokens: [["USDC", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", 6], ["USDT", "0xdAC17F958D2ee523a2206206994597C13D831ec7", 6]] },
    { id: "base", name: "Base", chainId: 8453, rpc: "https://base-rpc.publicnode.com", native: "ETH",
      tokens: [["USDC", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 6]] },
    { id: "arb", name: "Arbitrum", chainId: 42161, rpc: "https://arbitrum-one-rpc.publicnode.com", native: "ETH",
      tokens: [["USDC", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", 6], ["USDT", "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", 6]] },
    { id: "op", name: "Optimism", chainId: 10, rpc: "https://optimism-rpc.publicnode.com", native: "ETH",
      tokens: [["USDC", "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", 6]] },
    { id: "bsc", name: "BNB Chain", chainId: 56, rpc: "https://bsc-rpc.publicnode.com", native: "BNB",
      tokens: [["USDT", "0x55d398326f99059fF775485246999027B3197955", 18], ["USDC", "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", 18]] },
    { id: "pol", name: "Polygon", chainId: 137, rpc: "https://polygon-bor-rpc.publicnode.com", native: "POL",
      tokens: [["USDC", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", 6], ["USDT", "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", 6]] },
  ];
  const SOL_RPC = "https://solana-rpc.publicnode.com";
  const SOL_TOKENS = [["USDC", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"], ["USDT", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]];
  const short = (a) => a.length > 14 ? a.slice(0, 6) + "…" + a.slice(-4) : a;
  const fromUnits = (hex, dec) => { const v = BigInt(hex || "0x0"); const d = 10n ** BigInt(dec); return Number(v / d) + Number(v % d) / Number(d); };

  // ----- détection des wallets installés (EIP-6963 + secours) -----
  window.addEventListener("eip6963:announceProvider", (e) => {
    const { info, provider } = e.detail || {};
    if (info && provider && !W.evm.has(info.uuid)) { W.evm.set(info.uuid, { info, provider }); renderProviders(); }
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  setTimeout(() => {
    if (!W.evm.size && window.ethereum) W.evm.set("legacy", { info: { name: "Wallet du navigateur", icon: "" }, provider: window.ethereum });
    W.sol = window.phantom?.solana || window.solflare || (window.solana?.isPhantom ? window.solana : null) || window.solana || null;
    renderProviders();
  }, 400);

  function renderProviders() {
    const btns = [...W.evm.values()].map(({ info, provider }) =>
      h("button", { class: "btn", onclick: () => linkEvm(provider) },
        /^data:image\//.test(info.icon || "") && h("img", { src: info.icon, alt: "" }), info.name + " (EVM)"));
    if (W.sol) btns.push(h("button", { class: "btn", onclick: () => linkSol(W.sol) }, "Phantom / Solana"));
    $("w-providers").replaceChildren(...btns);
    $("w-none").hidden = btns.length > 0;
  }

  const msgFor = (chain, address) => [
    "Massilius — lier ce wallet à mon compte",
    `Compte : ${ME}`, `Adresse : ${address}`, `Réseau : ${chain}`, `Date : ${new Date().toISOString()}`,
    "Cette signature est gratuite et n'autorise aucune transaction."].join("\n");

  async function sendLink(chain, address, message, signature) {
    const { data, error } = await sb.functions.invoke("link-wallet", { body: { chain, address, message, signature } });
    if (error) {
      let detail = error.message;
      try { const b = await error.context.json(); if (b?.error) detail = b.error; } catch (_) {}
      throw new Error(detail);
    }
    toast(`Wallet ${short(data.address)} lié`);
    await loadWallets();
  }

  async function linkEvm(provider) {
    try {
      const [address] = await provider.request({ method: "eth_requestAccounts" });
      const message = msgFor("evm", address);
      const hex = "0x" + [...new TextEncoder().encode(message)].map((b) => b.toString(16).padStart(2, "0")).join("");
      const signature = await provider.request({ method: "personal_sign", params: [hex, address] });
      await sendLink("evm", address, message, signature);
    } catch (e) { toast(e?.code === 4001 ? "Signature refusée" : "Erreur : " + (e.message || e), true); }
  }
  async function linkSol(p) {
    try {
      const r = await p.connect();
      const address = (r?.publicKey || p.publicKey).toString();
      const message = msgFor("solana", address);
      const out = await p.signMessage(new TextEncoder().encode(message), "utf8");
      const sig = out.signature || out;
      await sendLink("solana", address, message, btoa(String.fromCharCode(...sig)));
    } catch (e) { toast(e?.code === 4001 ? "Signature refusée" : "Erreur : " + (e.message || e), true); }
  }

  async function unlink(w) {
    if (!confirm(`Retirer le wallet ${short(w.address)} de ton compte ? (ça ne touche pas au wallet lui-même)`)) return;
    const { error } = await sb.from("wallets").delete().eq("chain", w.chain).eq("address", w.address);
    if (error) return toast("Erreur : " + error.message, true);
    await loadWallets();
  }

  // ----- soldes (lecture publique de la blockchain) -----
  async function rpc(url, method, params) {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const j = await r.json();
    if (j.error) throw new Error(j.error.message);
    return j.result;
  }
  async function evmBalances(addr) {
    const pad = addr.toLowerCase().replace("0x", "").padStart(64, "0");
    const out = [];
    await Promise.all(EVM.map(async (c) => {
      try {
        const nat = fromUnits(await rpc(c.rpc, "eth_getBalance", [addr, "latest"]), 18);
        if (nat > 0) out.push({ chain: c.name, sym: c.native, amount: nat });
        for (const [sym, tok, dec] of c.tokens) {
          const v = fromUnits(await rpc(c.rpc, "eth_call", [{ to: tok, data: "0x70a08231" + pad }, "latest"]), dec);
          if (v > 0) out.push({ chain: c.name, sym, amount: v });
        }
      } catch (_) { out.push({ chain: c.name, sym: "?", amount: 0, err: true }); }
    }));
    return out;
  }
  // Solana : les serveurs publics gratuits refusent de lister les tokens d'un wallet.
  // On calcule donc l'adresse du compte USDC/USDT du wallet (compte « associé », standard) et on lit ce compte.
  const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const b58dec = (str) => { let n = 0n; for (const c of str) { const i = B58.indexOf(c); if (i < 0) throw new Error("adresse"); n = n * 58n + BigInt(i); }
    const out = []; while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
    for (const c of str) { if (c === "1") out.unshift(0); else break; } while (out.length < 32) out.unshift(0); return new Uint8Array(out); };
  const b58enc = (b) => { let n = 0n; for (const x of b) n = n * 256n + BigInt(x); let str = "";
    while (n > 0n) { str = B58[Number(n % 58n)] + str; n /= 58n; } for (const x of b) { if (x === 0) str = "1" + str; else break; } return str; };
  // Le point (32 octets) est-il sur la courbe ed25519 ? Calcul local, sans bibliothèque externe :
  // x² = (y² - 1) / (d·y² + 1) doit avoir une racine carrée modulo p (critère d'Euler).
  const ED_P = 2n ** 255n - 19n;
  const modPow = (b, e) => { let r = 1n; b %= ED_P; while (e > 0n) { if (e & 1n) r = r * b % ED_P; b = b * b % ED_P; e >>= 1n; } return r; };
  const ED_D = (ED_P - 121665n) * modPow(121666n, ED_P - 2n) % ED_P;
  function onCurve(b) {
    let y = 0n;
    for (let i = 31; i >= 0; i--) y = (y << 8n) + BigInt(i === 31 ? b[i] & 0x7f : b[i]);
    if (y >= ED_P) return false;
    const y2 = y * y % ED_P, u = (y2 - 1n + ED_P) % ED_P, v = (ED_D * y2 + 1n) % ED_P;
    const x2 = u * modPow(v, ED_P - 2n) % ED_P;
    if (x2 === 0n) return (b[31] & 0x80) === 0;
    return modPow(x2, (ED_P - 1n) / 2n) === 1n;
  }
  async function ataOf(owner, mint) {
    const TOKEN = b58dec("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), ATA = b58dec("ATokenGPvbdKxjYZDzt3yvmJ8MBo1Kc4tM8ZQvS3d4NG");
    const tail = new TextEncoder().encode("ProgramDerivedAddress");
    for (let bump = 255; bump >= 0; bump--) {
      const parts = [b58dec(owner), TOKEN, b58dec(mint), new Uint8Array([bump]), ATA, tail];
      const buf = new Uint8Array(parts.reduce((a, x) => a + x.length, 0)); let o = 0;
      for (const x of parts) { buf.set(x, o); o += x.length; }
      const hsh = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
      if (!onCurve(hsh)) return b58enc(hsh);
    }
  }
  async function solBalances(addr) {
    const out = [];
    try {
      const lam = await rpc(SOL_RPC, "getBalance", [addr]);
      if (lam.value > 0) out.push({ chain: "Solana", sym: "SOL", amount: lam.value / 1e9 });
      for (const [sym, mint] of SOL_TOKENS) {
        const acc = await rpc(SOL_RPC, "getAccountInfo", [await ataOf(addr, mint), { encoding: "jsonParsed" }]);
        const v = acc?.value?.data?.parsed?.info?.tokenAmount?.uiAmount || 0;
        if (v > 0) out.push({ chain: "Solana", sym, amount: v });
      }
    } catch (_) { out.push({ chain: "Solana", sym: "?", amount: 0, err: true }); }
    return out;
  }
  const PRICE_ID = { ETH: "ethereum", BNB: "binancecoin", POL: "polygon-ecosystem-token", SOL: "solana", USDC: "usd-coin", USDT: "tether" };
  const usdBal = (b) => b.sym === "USDC" || b.sym === "USDT" ? b.amount : (P[PRICE_ID[b.sym]]?.usd ?? null) != null ? b.amount * P[PRICE_ID[b.sym]].usd : null;

  async function loadWallets() {
    const [w, s] = await Promise.all([
      sb.from("wallets").select("chain,address,label,verified_at").order("verified_at"),
      sb.from("wallet_snapshots").select("day,usd").order("day"),
    ]);
    if (w.error || s.error) return toast("Erreur wallets : " + (w.error || s.error).message, true);
    W.list = w.data; W.snaps = s.data;
    renderWallets();
    W.loading = true;
    await Promise.all(W.list.map(async (x) => W.bal.set(x.address, x.chain === "evm" ? await evmBalances(x.address) : await solBalances(x.address))));
    W.loading = false;
    renderWallets();
    snapshot();
  }

  function walletTotal() {
    let tot = 0, ok = true;
    for (const x of W.list) for (const b of W.bal.get(x.address) || []) { const u = usdBal(b); if (u == null) ok = false; else tot += u; }
    return { tot, ok };
  }

  async function snapshot() {
    if (!W.list.length || !P.ethereum) return; // on attend les cours pour un relevé juste
    const { tot, ok } = walletTotal();
    if (!ok) return;
    const day = today(), usd = Math.round(tot * 100) / 100;
    const { error } = await sb.from("wallet_snapshots").upsert({ user_id: ME, day, usd });
    if (!error) { W.snaps = W.snaps.filter((x) => x.day !== day).concat({ day, usd }); renderChart(); }
  }

  function renderWallets() {
    if (!ME) return;
    const usdt = P.tether ? P.tether.usd : 1, btc = P.bitcoin?.usd;
    const { tot } = walletTotal();
    $("w-usdt").textContent = W.list.length ? (tot / usdt).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
    $("w-btc").textContent = W.list.length && btc ? (tot / btc).toFixed(8) : "—";
    $("w-upd").textContent = W.loading ? "lecture des soldes…" : W.list.length ? `${W.list.length} wallet(s)` : "";
    $("w-list").replaceChildren(...W.list.map((x) => {
      const bals = W.bal.get(x.address);
      return h("article", { class: "card" },
        h("div", { class: "card-head" }, h("span", { class: "badge s-hi" }, x.chain === "evm" ? "EVM" : "SOL"),
          h("div", {}, h("h3", {}, x.label || (x.chain === "evm" ? "Wallet EVM" : "Wallet Solana")),
            h("span", { class: "addr" }, x.address))),
        !bals ? h("p", { class: "mut" }, "Lecture des soldes…")
          : h("ul", { class: "bal" }, bals.length ? bals.map((b) => h("li", {},
              h("span", {}, b.err ? `${b.chain} : indisponible` : `${num(b.amount)} ${b.sym} · ${b.chain}`),
              h("span", {}, b.err ? "" : (() => { const u = usdBal(b); return u == null ? "?" : `≈ ${(u / usdt).toFixed(2)} USDT`; })())))
              : h("li", {}, h("span", { class: "mut" }, "Aucun solde sur les réseaux suivis"))),
        h("div", { class: "card-foot" },
          h("span", { class: "links" }, x.chain === "evm" ? ext("https://debank.com/profile/" + x.address, "Tout voir (DeBank)")
            : ext("https://solscan.io/account/" + x.address, "Tout voir (Solscan)")),
          h("button", { class: "btn ghost", onclick: () => unlink(x) }, "Retirer")));
    }));
    renderChart();
  }

  function renderChart() {
    const svg = $("w-chart"), pts = W.snaps.slice(-90);
    svg.replaceChildren();
    if (pts.length < 2) {
      $("w-delta").textContent = W.list.length ? "La courbe apparaît après 2 jours de relevés." : "Lie un wallet pour suivre sa valeur.";
      return;
    }
    const vals = pts.map((p) => +p.usd), mn = Math.min(...vals), mx = Math.max(...vals), span = mx - mn || 1;
    const xy = vals.map((v, i) => [(i / (vals.length - 1)) * 400, 100 - ((v - mn) / span) * 90]);
    const ns = "http://www.w3.org/2000/svg", line = document.createElementNS(ns, "polyline"), area = document.createElementNS(ns, "polygon");
    line.setAttribute("points", xy.map((p) => p.join(",")).join(" "));
    line.setAttribute("fill", "none"); line.setAttribute("stroke", "#f1d58a"); line.setAttribute("stroke-width", "2");
    area.setAttribute("points", "0,110 " + xy.map((p) => p.join(",")).join(" ") + " 400,110");
    area.setAttribute("fill", "rgba(201,162,74,.15)");
    svg.append(area, line);
    const d = vals[vals.length - 1] - vals[0], pc = vals[0] ? (d / vals[0]) * 100 : 0;
    $("w-delta").textContent = `${d >= 0 ? "▲ +" : "▼ "}${d.toFixed(2)} $ (${pc.toFixed(1)} %) depuis le ${pts[0].day.split("-").reverse().join("/")}`;
    $("w-delta").className = d >= 0 ? "up" : "down";
  }

  // ----- dons : simple transfert lancé et validé par le membre -----
  function renderDonate() {
    const rows = [];
    const evmTo = (C.DONATE_EVM || "").trim(), solTo = (C.DONATE_SOLANA || "").trim();
    const copy = (a) => h("button", { class: "btn ghost", onclick: async () => { await navigator.clipboard.writeText(a); toast("Adresse copiée"); } }, "Copier");
    if (/^0x[0-9a-fA-F]{40}$/.test(evmTo)) {
      const sel = h("select", {}, EVM.map((c) => h("option", { value: c.id }, `${c.name} (${c.native})`)));
      const amt = h("input", { placeholder: "Montant", inputmode: "decimal" });
      rows.push(h("div", { class: "drow" }, h("b", {}, "EVM"), h("span", { class: "addr" }, evmTo), copy(evmTo)),
        h("div", { class: "drow" }, sel, amt, h("button", { class: "btn pink", onclick: () => donateEvm(evmTo, sel.value, amt.value) }, "Faire un don")));
    }
    if (solTo) rows.push(h("div", { class: "drow" }, h("b", {}, "Solana"), h("span", { class: "addr" }, solTo), copy(solTo)));
    $("d-body").replaceChildren(...(rows.length ? rows : [h("p", { class: "mut" }, "Les adresses de dons ne sont pas encore configurées.")]));
  }
  async function donateEvm(to, chainKey, raw) {
    const c = EVM.find((x) => x.id === chainKey), amount = parseFloat(String(raw).replace(",", "."));
    if (!(amount > 0)) return toast("Indique un montant", true);
    const ent = [...W.evm.values()][0];
    if (!ent) return toast("Aucun wallet EVM détecté", true);
    if (!confirm(`Don de ${amount} ${c.native} sur ${c.name}\nvers ${to}\n\nTon wallet va te demander de confirmer. Continuer ?`)) return;
    try {
      const p = ent.provider;
      const [from] = await p.request({ method: "eth_requestAccounts" });
      await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + c.chainId.toString(16) }] });
      const wei = BigInt(Math.round(amount * 1e9)) * 10n ** 9n;
      // Transfert natif simple : pas de données, pas d'autorisation de dépense.
      await p.request({ method: "eth_sendTransaction", params: [{ from, to, value: "0x" + wei.toString(16) }] });
      toast("Merci pour ton don 🙏");
    } catch (e) { toast(e?.code === 4001 ? "Don annulé" : "Erreur : " + (e.message || e), true); }
  }
  renderDonate();

  // =====================================================================
  //  Signalements d'arnaques : les membres signalent, seul l'admin valide
  // =====================================================================
  const R = { list: [], admin: false, all: [] };
  const KIND = { site: "Site web", token: "Token / contrat", discord: "Serveur Discord", x: "Compte X",
                 telegram: "Telegram", autre: "Autre" };
  const STATUS = { pending: "En attente", confirmed: "Confirmé", rejected: "Rejeté" };
  const frDate = (iso) => (iso || "").slice(0, 10).split("-").reverse().join("/");
  const hostOf = (u) => {
    try { return new URL(/^[a-z]+:\/\//i.test(u) ? u : "https://" + u).hostname.replace(/^www\./, "").toLowerCase(); }
    catch (_) { return ""; }
  };
  const confirmed = () => R.list.filter((r) => r.status === "confirmed");
  // Un projet est signalé si son site officiel est sur un domaine confirmé, ou si son nom correspond exactement.
  function scamFor(o) {
    const host = hostOf(o.detail?.official_site || ""), name = (o.name || "").trim().toLowerCase();
    return confirmed().find((r) => (r.domain && host && (host === r.domain || host.endsWith("." + r.domain)))
      || r.target.trim().toLowerCase() === name);
  }
  function scamBox(o) {
    const r = scamFor(o);
    return r && h("div", { class: "scam" }, h("b", {}, "⚠️ Signalé comme arnaque par la commu"), " — ", r.reason);
  }

  async function loadReports() {
    const [res, adm] = await Promise.all([
      sb.from("reports").select("id,created_at,target,domain,kind,reason,evidence,status,admin_note,reviewed_at")
        .order("created_at", { ascending: false }).limit(500),
      sb.rpc("is_admin"),
    ]);
    if (res.error) { console.warn(res.error); return; }
    R.list = res.data; R.admin = adm.data === true;
    if (R.admin) {
      const a = await sb.rpc("admin_reports");
      R.all = a.error ? [] : a.data;
      adminStats();
    }
    renderReports(); renderTasks(); renderOpps(); renderFaucets();
  }

  // Chiffres de la communauté (totaux, admin uniquement). Silencieux si la
  // fonction admin_stats() n'est pas encore créée côté Supabase.
  async function adminStats() {
    const { data, error } = await sb.rpc("admin_stats");
    const s = Array.isArray(data) ? data[0] : data;
    if (error || !s) return;
    $("admin-box").hidden = false;
    $("a-members").textContent = s.members;
    $("a-week").textContent = s.online_week;
    $("a-today").textContent = s.active_today;
    $("a-farming").textContent = s.farming;
  }

  function reportCard(r) {
    return h("article", { class: "card rep" },
      h("div", { class: "card-head" }, h("span", { class: "badge s-lo" }, "!"),
        h("div", {}, h("h3", {}, r.target), h("span", { class: "mut" }, `${KIND[r.kind] || r.kind} · confirmé le ${frDate(r.reviewed_at || r.created_at)}`))),
      h("p", {}, r.reason),
      r.admin_note && h("p", { class: "mut" }, "Note de l'admin : " + r.admin_note),
      r.evidence && h("div", { class: "card-foot" }, h("span", { class: "links" }, ext(r.evidence, "Preuve"))));
  }

  function renderReports() {
    const list = confirmed(), q = $("r-q").value.trim().toLowerCase();
    const shown = list.filter((r) => [r.target, r.reason, r.domain].join(" ").toLowerCase().includes(q));
    $("r-count").textContent = `${list.length} arnaque${list.length > 1 ? "s" : ""} confirmée${list.length > 1 ? "s" : ""}`;
    $("r-list").replaceChildren(...(shown.length ? shown.map(reportCard)
      : [h("p", { class: "mut" }, list.length ? "Aucun résultat." : "Aucune arnaque confirmée pour l'instant.")]));
    // mes signalements pas encore publiés (en attente / rejetés)
    const mine = R.admin ? [] : R.list.filter((r) => r.status !== "confirmed");
    $("r-mine-box").hidden = !mine.length;
    $("r-mine").replaceChildren(...mine.map((r) => h("li", {},
      h("span", {}, h("b", {}, r.target), " — ", h("span", { class: "st-" + r.status }, STATUS[r.status]),
        r.admin_note ? h("span", { class: "mut" }, " · " + r.admin_note) : ""),
      r.status === "pending" && h("button", { class: "btn ghost", onclick: () => delReport(r.id) }, "Retirer"))));
    renderAdmin();
  }
  $("r-q").addEventListener("input", renderReports);

  $("r-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const row = { target: $("r-target").value.trim(), kind: $("r-kind").value, reason: $("r-reason").value.trim(),
                  evidence: $("r-evidence").value.trim() || null };
    if (row.target.length < 3) return toast("Indique le site, le projet ou le compte", true);
    if (row.reason.length < 10) return toast("Explique un peu plus (10 caractères minimum)", true);
    if (row.evidence && !/^https?:\/\//i.test(row.evidence)) return toast("La preuve doit être un lien https://", true);
    const { error } = await sb.from("reports").insert(row);
    if (error) return toast(error.message.includes("signalements") ? error.message : "Envoi impossible : " + error.message, true);
    e.target.reset();
    toast("Merci ! Ton signalement sera vérifié avant publication.");
    loadReports();
  });

  async function delReport(id) {
    const { error } = await sb.from("reports").delete().eq("id", id);
    if (error) return toast("Erreur : " + error.message, true);
    loadReports();
  }

  // ----- panneau admin (visible seulement pour toi) -----
  async function review(id, status, note) {
    const { error } = await sb.from("reports").update({ status, admin_note: (note || "").trim() || null }).eq("id", id);
    if (error) return toast("Erreur : " + error.message, true);
    toast(status === "confirmed" ? "Arnaque confirmée et publiée" : status === "rejected" ? "Signalement rejeté" : "Remis en attente");
    loadReports();
  }
  function renderAdmin() {
    $("r-admin").hidden = !R.admin;
    if (!R.admin) return;
    const pend = R.all.filter((r) => r.status === "pending");
    $("r-admin-count").textContent = `${pend.length} en attente`;
    $("r-admin-list").replaceChildren(...(R.all.length ? R.all.map((r) => {
      const note = h("input", { placeholder: "Note (facultatif, visible par l'auteur)", maxlength: "300", value: r.admin_note || "" });
      const acts = r.status === "pending"
        ? [h("button", { class: "btn pink", onclick: () => review(r.id, "confirmed", note.value) }, "Confirmer"),
           h("button", { class: "btn ghost", onclick: () => review(r.id, "rejected", note.value) }, "Rejeter")]
        : [h("button", { class: "btn ghost", onclick: () => review(r.id, r.status === "confirmed" ? "rejected" : "confirmed", note.value) },
             r.status === "confirmed" ? "Dépublier" : "Confirmer")];
      acts.push(h("button", { class: "btn ghost", onclick: () => confirm("Supprimer définitivement ce signalement ?") && delReport(r.id) }, "Supprimer"));
      return h("article", { class: "card rep" + (r.status === "pending" ? "" : " ignored") },
        h("div", { class: "card-head" }, h("span", { class: "st-" + r.status }, STATUS[r.status]),
          h("div", {}, h("h3", {}, r.target), h("span", { class: "mut" }, `${KIND[r.kind] || r.kind} · par ${r.reporter || "?"} · ${frDate(r.created_at)}`))),
        h("p", {}, r.reason),
        r.evidence && h("p", {}, ext(r.evidence, "Preuve : " + r.evidence.slice(0, 60))),
        note,
        h("div", { class: "card-foot" }, h("span", {}), h("span", { class: "acts" }, acts)));
    }) : [h("p", { class: "mut" }, "Aucun signalement.")]));
  }
})();

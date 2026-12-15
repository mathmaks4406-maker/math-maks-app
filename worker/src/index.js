// API тренажёра Math Maks: прогресс учеников, таблица лидеров и админка.
// Все запросы подписаны Telegram (initData) и проверяются токеном бота.
import { DurableObject } from "cloudflare:workers";
import { DIFF } from "./diff.js";

const enc = new TextEncoder();
const TZ = 5 * 3600e3, DAY = 86400e3, XPB = { e: 10, m: 20, h: 30 };
const dayOf = ts => Math.floor((ts + TZ) / DAY);
// 1970-01-01 — четверг: (день + 3) % 7 === 0 для понедельника
const weekStart = ts => { const d = dayOf(ts); return (d - (d + 3) % 7) * DAY - TZ; };
const monthStart = ts => { const d = new Date(ts + TZ); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - TZ; };

async function hmac(key, data) {
  const k = await crypto.subtle.importKey("raw", typeof key === "string" ? enc.encode(key) : key,
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}
const hex = b => [...b].map(x => x.toString(16).padStart(2, "0")).join("");

// Проверка подписи Telegram Mini App: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
async function checkInitData(initData, botToken) {
  if (!initData || !botToken) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get("hash");
  if (!hash) return null;
  p.delete("hash");
  const dcs = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const secret = await hmac("WebAppData", botToken);
  if (hex(await hmac(secret, dcs)) !== hash) return null;
  const authDate = Number(p.get("auth_date") || 0);
  if (Date.now() / 1000 - authDate > 30 * 24 * 3600) return null;
  try { return JSON.parse(p.get("user")); } catch { return null; }
}

function cors(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}
const json = (env, data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...cors(env) } });

// Бот-тренажёр (@MathMaks_SAT_bot) без своего сервера: Telegram шлёт сюда апдейты (webhook),
// на любое сообщение в личке отвечаем приветствием и кнопкой Mini App.
const WELCOME = "👋 Привет! Это <b>Math Maks</b> — тренажёр SAT Math.\n\n" +
  "1925 реальных задач College Board по всем разделам, проверка ответа и разбор на русском. Формулы как в Bluebook, черновик, подсказки, тест как на экзамене.\n\n" +
  "<b>Как пользоваться:</b>\n" +
  "1. Нажми «🚀 Открыть тренажёр» ниже (или кнопку «Тренажёр» слева от поля ввода).\n" +
  "2. Впиши имя — под ним сохранятся прогресс и место в рейтинге.\n" +
  "3. Выбери раздел и тему, решай и смотри разбор.\n\n" +
  "Задача дня и приёмы SAT Math — в канале @Math_Maks";

async function hookSecret(token) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(token)))).slice(0, 40);
}

async function telegramHook(req, env) {
  if (!env.BOT_TOKEN_SAT || req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== await hookSecret(env.BOT_TOKEN_SAT))
    return new Response("forbidden", { status: 403 });
  let upd;
  try { upd = await req.json(); } catch { return new Response("ok"); }
  const tg = (m, b) => fetch(`https://api.telegram.org/bot${env.BOT_TOKEN_SAT}/${m}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
  // призовой фонд: оплата звёздами самому боту (только админ), чтобы бот мог дарить подарки лучшим
  if (upd.pre_checkout_query) { await tg("answerPreCheckoutQuery", { pre_checkout_query_id: upd.pre_checkout_query.id, ok: true }); return new Response("ok"); }
  const msg = upd.message;
  const admins = String(env.ADMIN_IDS || "").split(/[,\s]+/).filter(Boolean).map(Number);
  if (msg && msg.successful_payment) { await tg("sendMessage", { chat_id: msg.chat.id, text: `✅ Призовой фонд пополнен на ${msg.successful_payment.total_amount} ⭐` }); return new Response("ok"); }
  const fund = msg && msg.text && msg.text.match(/^\/fund(?:@\w+)?\s*(\d+)?/);
  if (fund && admins.includes(msg.from && msg.from.id)) {
    const n = Math.max(1, Math.min(100000, Number(fund[1] || 0)));
    if (!fund[1]) { await tg("sendMessage", { chat_id: msg.chat.id, text: "Пополнить призовой фонд: /fund 1000 (число звёзд). Подарок 3 мес. Premium = 1000 ⭐." }); return new Response("ok"); }
    await tg("sendInvoice", { chat_id: msg.chat.id, title: "Призовой фонд Math Maks", description: `${n} ⭐ на подарки лучшим ученикам недели`, payload: "fund", currency: "XTR", prices: [{ label: "Фонд", amount: n }] });
    return new Response("ok");
  }
  if (msg && msg.chat && msg.chat.type === "private") {
    await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN_SAT}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: msg.chat.id, text: WELCOME, parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: "🚀 Открыть тренажёр", web_app: { url: env.TRAINER_URL } }]] } }),
    });
  }
  return new Response("ok");
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(env) });
    const url = new URL(req.url);
    if (req.method === "POST" && url.pathname === "/tg/hook") return telegramHook(req, env);
    if (req.method !== "POST" || !url.pathname.startsWith("/api/")) return json(env, { ok: true, service: "math-maks-api" });
    let body;
    try { body = await req.json(); } catch { return json(env, { error: "bad json" }, 400); }
    const user = await checkInitData(body.initData, env.BOT_TOKEN) || await checkInitData(body.initData, env.BOT_TOKEN_SAT);
    if (!user || !user.id) return json(env, { error: "unauthorized" }, 401);
    const admins = String(env.ADMIN_IDS || "").split(/[,\s]+/).filter(Boolean).map(Number);
    const stub = env.BOARD.get(env.BOARD.idFromName("main"));
    const res = await stub.handle(url.pathname, body, { id: user.id, username: user.username || "", first: user.first_name || "" },
      admins.includes(user.id));
    return json(env, res, res && res.error ? 400 : 200);
  },
};

export class Board extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.env = env;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users(
      uid INTEGER PRIMARY KEY, name TEXT, username TEXT, hidden INTEGER DEFAULT 0,
      created INTEGER, last INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS results(
      uid INTEGER, task INTEGER, n INTEGER, ok INTEGER, last INTEGER, PRIMARY KEY(uid, task))`);
    // журнал попыток — для рейтинга за неделю
    this.sql.exec(`CREATE TABLE IF NOT EXISTS attempts(uid INTEGER, task INTEGER, ok INTEGER, ts INTEGER)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS attempts_ts ON attempts(ts)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS attempts_u ON attempts(uid, task, ts)`);
    try { this.sql.exec(`ALTER TABLE users ADD COLUMN streak INTEGER DEFAULT 0`); } catch (e) {}
    // победители недель (топ-3) и выданные им подарки
    this.sql.exec(`CREATE TABLE IF NOT EXISTS weekwin(week INTEGER, place INTEGER, uid INTEGER, xp INTEGER, gift TEXT DEFAULT '', PRIMARY KEY(week, uid))`);
  }

  upsertUser(u, name) {
    const now = Date.now();
    const nm = String(name || u.first || "Ученик").replace(/\s+/g, " ").trim().slice(0, 30) || "Ученик";
    this.sql.exec(`INSERT INTO users(uid, name, username, created, last) VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(uid) DO UPDATE SET name = CASE WHEN ? THEN excluded.name ELSE name END, username = excluded.username, last = excluded.last`,
      u.id, nm, u.username, now, now, String(name || "").trim() ? 1 : 0);
  }

  // Лига. Очки (XP) за неделю/месяц считаются по журналу попыток:
  //  · задача даёт XP один раз за период: Easy 10, Medium 20, Hard 30;
  //  · верно с первой попытки — полностью; верно после ошибки — половина и только на следующий день или позже
  //    (подсмотрел ответ и сразу ввёл — очков нет);
  //  · не больше 150 задач в день идут в зачёт.
  // Неделя — с понедельника 00:00 по Ташкенту, месяц — с 1-го числа. За всё время — по таблице results.
  scoreRange(a, b, all) {
    const rows = (all || this.sql.exec(`SELECT uid, task, ok, ts FROM attempts ORDER BY uid, task, ts`).toArray()).filter(r => r.ts < b);
    const res = {}; let i = 0;
    while (i < rows.length) {
      const uid = rows[i].uid, task = rows[i].task, first = rows[i]; let j = i, hit = null;
      while (j < rows.length && rows[j].uid === uid && rows[j].task === task) {
        const r = rows[j];
        if (!hit && r.ok && r.ts >= a) {
          if (r === first) hit = { ts: r.ts, half: false };
          else if (dayOf(r.ts) > dayOf(first.ts)) hit = { ts: r.ts, half: true };
        }
        j++;
      }
      if (hit) (res[uid] ||= []).push({ task, ...hit });
      i = j;
    }
    const out = {};
    for (const [uid, list] of Object.entries(res)) {
      list.sort((x, y) => x.ts - y.ts); const perDay = {}; let xp = 0, solved = 0;
      for (const h of list) { const d = dayOf(h.ts); perDay[d] = (perDay[d] || 0) + 1; if (perDay[d] > 150) continue;
        const base = XPB[DIFF[h.task]] || 10; xp += h.half ? base / 2 : base; solved++; }
      out[uid] = { uid: Number(uid), xp: Math.round(xp), solved };
    }
    return out;
  }
  allTime() {
    const rows = this.sql.exec(`SELECT uid, task, n, ok FROM results WHERE ok > 0`).toArray(), out = {};
    for (const r of rows) { const o = out[r.uid] ||= { uid: r.uid, xp: 0, solved: 0 }; const base = XPB[DIFF[r.task]] || 10; o.xp += r.ok >= r.n ? base : base / 2; o.solved++; }
    for (const o of Object.values(out)) o.xp = Math.round(o.xp);
    return out;
  }
  rank(map, byUid, meId, limit = 50) {
    const visible = Object.values(map).filter(r => byUid[r.uid] && !byUid[r.uid].hidden && r.xp > 0)
      .map(r => ({ ...r, name: byUid[r.uid].name || "Ученик" }))
      .sort((a, b) => b.xp - a.xp || b.solved - a.solved || a.name.localeCompare(b.name, "ru") || a.uid - b.uid);
    let place = 0;
    visible.forEach((r, i) => { if (i === 0 || r.xp !== visible[i - 1].xp) place = i + 1; r.place = place; });
    const row = r => ({ place: r.place, name: r.name, xp: r.xp, solved: r.solved, tries: r.solved, streak: byUid[r.uid].streak || 0, me: r.uid === meId });
    const mine = visible.find(r => r.uid === meId);
    return { top: visible.slice(0, limit).map(row), me: mine ? row(mine) : null, total: visible.length, raw: visible };
  }
  // итоги прошлой недели фиксируются один раз (топ-3), чтобы приз нельзя было «переиграть»
  closeWeek(prevStart, byUid) {
    if (this.sql.exec(`SELECT 1 FROM weekwin WHERE week = ? LIMIT 1`, prevStart).toArray().length) return;
    const r = this.rank(this.scoreRange(prevStart, prevStart + 7 * DAY), byUid, 0);
    const top = r.raw.filter(x => x.place <= 3);
    if (!top.length) { this.sql.exec(`INSERT OR IGNORE INTO weekwin(week, place, uid, xp) VALUES(?, 0, 0, 0)`, prevStart); return; }
    for (const x of top) this.sql.exec(`INSERT OR IGNORE INTO weekwin(week, place, uid, xp) VALUES(?, ?, ?, ?)`, prevStart, x.place, x.uid, x.xp);
  }
  board(meId) {
    const users = this.sql.exec(`SELECT uid, name, hidden, streak FROM users`).toArray();
    const byUid = Object.fromEntries(users.map(r => [r.uid, r]));
    const now = Date.now(), ws = weekStart(now), ms = monthStart(now);
    const rows = this.sql.exec(`SELECT uid, task, ok, ts FROM attempts ORDER BY uid, task, ts`).toArray();
    const week = this.rank(this.scoreRange(ws, now + 1, rows), byUid, meId), month = this.rank(this.scoreRange(ms, now + 1, rows), byUid, meId), all = this.rank(this.allTime(), byUid, meId);
    const prevWeek = this.scoreRange(ws - 7 * DAY, ws, rows);
    this.closeWeek(ws - 7 * DAY, byUid);
    const lastWin = this.sql.exec(`SELECT place, uid, xp FROM weekwin WHERE week = ? AND place > 0 ORDER BY place, xp DESC`, ws - 7 * DAY).toArray()
      .map(w => ({ place: w.place, name: byUid[w.uid] ? byUid[w.uid].name : "Ученик", xp: w.xp, me: w.uid === meId }));
    // «Лучший рост недели»: кто прибавил больше всех XP относительно прошлой недели — шанс и для новичков
    const wkMap = Object.fromEntries(week.raw.map(r => [r.uid, r]));
    const growth = week.raw.map(r => ({ uid: r.uid, name: r.name, d: r.xp - ((prevWeek[r.uid] || {}).xp || 0), now: r.xp }))
      .filter(r => r.d > 0).sort((a, b) => b.d - a.d || b.now - a.now || a.uid - b.uid).slice(0, 3)
      .map(r => ({ name: r.name, d: r.d, me: r.uid === meId }));
    const strip = x => { delete x.raw; return x; };
    return { v: 2, top: all.top, me: all.me, total: all.total, week: week.top, meWeek: week.me, weekTotal: week.total,
      month: month.top, meMonth: month.me, monthTotal: month.total, weekEnd: ws + 7 * DAY, monthEnd: monthStart(ms + 32 * DAY),
      prize: String((this.env && this.env.PRIZE_TEXT) || ""), lastWin, growth,
      myGrowth: { now: wkMap[meId] ? wkMap[meId].xp : 0, prev: (prevWeek[meId] || {}).xp || 0 } };
  }

  async handle(path, body, u, isAdmin) {
    if (path === "/api/sync") {
      this.upsertUser(u, body.name);
      // Формат записи от приложения: id:n:ok:last[:day[:st]]. С 03.11 приложение шлёт 5–6 частей,
      // а сервер принимал ровно 4 — поэтому новые решения в общий рейтинг не попадали. Берём первые 4.
      // Значения не уменьшаем: если ученик открывал тренажёр из двух ботов, сохраняется лучшее.
      const done = String(body.done || "").split(";").slice(0, 2500);
      for (const x of done) {
        const p = x.split(":").slice(0, 4).map(Number);
        if (p.length !== 4 || !(p[0] > 0) || p.some(v => !Number.isFinite(v))) continue;
        const n = Math.min(Math.max(p[1], 0), 999), ok = Math.min(Math.max(p[2], 0), 999), last = p[3] ? 1 : 0;
        this.sql.exec(`INSERT INTO results(uid, task, n, ok, last) VALUES(?, ?, ?, ?, ?)
          ON CONFLICT(uid, task) DO UPDATE SET n = MAX(n, excluded.n), ok = MAX(ok, excluded.ok),
            last = CASE WHEN excluded.n >= n THEN excluded.last ELSE last END
          WHERE excluded.n > n OR excluded.ok > ok OR (excluded.n = n AND excluded.last != last)`,
          u.id, p[0], n, ok, last);
      }
      const ev = Array.isArray(body.ev) ? body.ev.slice(0, 300) : [];
      const now = Date.now();
      for (const e of ev) {
        if (!Array.isArray(e) || !(e[0] > 0) || !Number.isFinite(e[2])) continue;
        // одна и та же попытка могла прийти дважды (связь оборвалась после записи) — не дублируем
        const ts = Math.min(Number(e[2]), now), task = Number(e[0]);
        this.sql.exec(`INSERT INTO attempts(uid, task, ok, ts) SELECT ?, ?, ?, ?
          WHERE NOT EXISTS (SELECT 1 FROM attempts WHERE uid = ? AND task = ? AND ts = ?)`, u.id, task, e[1] ? 1 : 0, ts, u.id, task, ts);
      }
      if (Number.isFinite(body.streak)) this.sql.exec(`UPDATE users SET streak = ? WHERE uid = ?`, Math.max(0, Math.min(9999, Number(body.streak))), u.id);
      const out = { ...this.board(u.id), admin: isAdmin };
      // при первом обмене за сессию отдаём ученику его же результаты с сервера: приложение
      // дольёт задачи, которых нет на этом устройстве (другой бот, сбой хранилища Telegram)
      if (body.full) out.mine = this.sql.exec(`SELECT task, n, ok, last FROM results WHERE uid = ?`, u.id).toArray()
        .map(r => `${r.task}:${r.n}:${r.ok}:${r.last}`).join(";");
      return out;
    }
    if (path === "/api/board") return { ...this.board(u.id), admin: isAdmin };

    if (!isAdmin) return { error: "forbidden" };
    if (path === "/api/admin/users") {
      const users = this.sql.exec(`SELECT uid, name, username, hidden, created, last, streak FROM users ORDER BY last DESC`).toArray();
      const res = this.sql.exec(`SELECT uid, task, n, ok, last FROM results`).toArray();
      const by = {};
      for (const r of res) (by[r.uid] ||= []).push([r.task, r.n, r.ok, r.last]);
      return { users: users.map(x => ({ ...x, results: by[x.uid] || [] })) };
    }
    if (path === "/api/admin/prizes") {
      const users = Object.fromEntries(this.sql.exec(`SELECT uid, name, username FROM users`).toArray().map(r => [r.uid, r]));
      const wins = this.sql.exec(`SELECT week, place, uid, xp, gift FROM weekwin WHERE place > 0 ORDER BY week DESC, place LIMIT 12`).toArray()
        .map(w => ({ ...w, name: users[w.uid] ? users[w.uid].name : "?", username: users[w.uid] ? users[w.uid].username : "" }));
      let stars = null, gifts = [];
      const T = this.env && this.env.BOT_TOKEN_SAT;
      if (T) {
        try { const r = await (await fetch(`https://api.telegram.org/bot${T}/getMyStarBalance`)).json(); if (r.ok) stars = r.result.amount; } catch (e) {}
        try { const r = await (await fetch(`https://api.telegram.org/bot${T}/getAvailableGifts`)).json(); if (r.ok) gifts = r.result.gifts.map(g => ({ id: g.id, stars: g.star_count, emoji: g.sticker && g.sticker.emoji || "🎁" })).sort((a, b) => a.stars - b.stars).slice(0, 12); } catch (e) {}
      }
      return { wins, stars, gifts };
    }
    if (path === "/api/admin/gift") {
      // отправляет подарок только по нажатию Макса в админке; звёзды списываются с баланса бота
      const T = this.env && this.env.BOT_TOKEN_SAT, uid = Number(body.uid), week = Number(body.week);
      if (!T || !uid) return { error: "no token" };
      const text = String(body.text || "Приз Math Maks за лигу недели 🏆").slice(0, 120);
      const req = body.premium ? ["giftPremiumSubscription", { user_id: uid, month_count: 3, star_count: 1000, text }] : ["sendGift", { user_id: uid, gift_id: String(body.gift_id), text }];
      const r = await (await fetch(`https://api.telegram.org/bot${T}/${req[0]}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req[1]) })).json();
      if (!r.ok) return { error: r.description || "telegram error" };
      this.sql.exec(`UPDATE weekwin SET gift = ? WHERE week = ? AND uid = ?`, body.premium ? "Premium 3 мес." : "Подарок " + (body.label || ""), week, uid);
      return { ok: true };
    }
    if (path === "/api/admin/hide") {
      this.sql.exec(`UPDATE users SET hidden = ? WHERE uid = ?`, body.hidden ? 1 : 0, Number(body.uid));
      return { ok: true };
    }
    if (path === "/api/admin/rename") {
      this.sql.exec(`UPDATE users SET name = ? WHERE uid = ?`, String(body.name || "").slice(0, 30), Number(body.uid));
      return { ok: true };
    }
    if (path === "/api/admin/delete") {
      this.sql.exec(`DELETE FROM results WHERE uid = ?`, Number(body.uid));
      this.sql.exec(`DELETE FROM attempts WHERE uid = ?`, Number(body.uid));
      this.sql.exec(`DELETE FROM users WHERE uid = ?`, Number(body.uid));
      return { ok: true };
    }
    return { error: "unknown" };
  }
}

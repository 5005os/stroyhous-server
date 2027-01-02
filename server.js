// ===== StroyHous backend server =====
// Node.js + Express + PostgreSQL
// API для магазина: товары, заказы, категории, пользователи, фото, чат

const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
require('dotenv').config();
const Catalog = require('./catalog-core');

const app = express();
app.set('trust proxy', 'loopback');   // настоящий IP клиента приходит от Caddy
app.disable('x-powered-by');
// доступ к API — только с наших сайтов (и с локальной разработки); остальным браузер запретит
const ALLOW_ORIGIN = (process.env.CORS_ORIGINS ||
  'https://stroyhous.ru,https://www.stroyhous.ru,https://sellerstroyhous.ru,https://www.sellerstroyhous.ru')
  .split(',').map(s => s.trim()).filter(Boolean);
app.use(cors({
  origin(origin, cb) {
    if (!origin || ALLOW_ORIGIN.includes(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return cb(null, true);
    cb(null, false);   // не наш сайт — без заголовка CORS, браузер не пустит (это не блокировка обычных запросов)
  }
}));
// заголовки безопасности (на случай, если кто-то откроет API как страницу или во фрейме)
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');   // фото из чата грузятся и на sellerstroyhous.ru
  if (req.secure || (req.get('x-forwarded-proto') || '').split(',')[0] === 'https')
    res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
});
app.use(express.json({ limit: '10mb' }));

// большие ответы (список товаров) сжимаем — в 5–10 раз меньше трафика
app.use((req, res, next) => {
  if (!/\bgzip\b/.test(req.get('accept-encoding') || '')) return next();
  const json = res.json.bind(res);
  res.json = body => {
    const buf = Buffer.from(JSON.stringify(body));
    if (buf.length < 8192) return json(body);
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Content-Encoding', 'gzip');
    res.set('Vary', 'Accept-Encoding');
    return res.send(zlib.gzipSync(buf, { level: 6 }));
  };
  next();
});

// ---- База данных ----
// DB_NAME/DB_USER/DB_PASS обязательны — берутся из .env, без дефолтов
if (!process.env.DB_PASS) {
  console.error('DB_PASS не задан в .env — сервер остановлен');
  process.exit(1);
}
// время в базе (created_at без часового пояса) пишем и читаем в поясе этого компьютера —
// иначе, если у базы и сервера пояса разные, время заказов и сообщений «съезжает»
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
const TZ_OK = /^[\w/+-]+$/.test(TZ) && fs.existsSync(path.join('/usr/share/zoneinfo', TZ));
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'stroyhous',
  user: process.env.DB_USER || 'shopuser',
  password: process.env.DB_PASS,
  port: 5432,
  ...(TZ_OK ? { options: `-c TimeZone=${TZ}` } : {})
});

// таблица входов клиентов (создаётся сама; если база ещё не поднялась — повтор)
async function initDb() {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS sessions (
      token_hash text PRIMARY KEY,
      phone text NOT NULL,
      created_at timestamp NOT NULL DEFAULT now()
    )`);
    await pool.query('CREATE INDEX IF NOT EXISTS sessions_phone ON sessions (phone)');
    // откуда заказ (сайт, чат с ИИ, админка) и пожелания клиента
    try {
      await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT ''");
      await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS note text NOT NULL DEFAULT ''");
    } catch (e) { console.error('Заказы: не добавились колонки source/note —', e.message); }
    const oc = await pool.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name='orders' AND column_name IN ('source','note')");
    ORDER_META = oc.rows[0].n === 2;
    if (assistant) await assistant.init();
    cleanupChat();
  } catch (e) {
    console.error('База недоступна, повтор через 10 с —', e.message);
    setTimeout(initDb, 10000);
  }
}

// ---- Авторизация админки ----
// ADMIN_KEY задаётся в .env сервера; админ-панель шлёт его в заголовке x-admin-key
const ADMIN_KEY = process.env.ADMIN_KEY;
if (!ADMIN_KEY) {
  console.error('ADMIN_KEY не задан в .env — сервер остановлен');
  process.exit(1);
}
const isAdmin = req => req.get('x-admin-key') === ADMIN_KEY;
function requireAdmin(req, res, next) {
  if (!isAdmin(req)) return res.status(401).json({ error: 'unauthorized' });
  next();
}

// ---- Вход клиентов ----
// После входа или регистрации клиент получает ключ (token) и шлёт его
// в заголовке Authorization: Bearer <token>. По ключу сервер знает номер.
const hashToken = t => crypto.createHash('sha256').update(t).digest('hex');
async function newSession(phone) {
  const token = crypto.randomBytes(24).toString('hex');
  await pool.query('INSERT INTO sessions (token_hash, phone) VALUES ($1,$2)', [hashToken(token), phone]);
  return token;
}
// кто делает запрос: { admin: true } | { phone } | null
async function identify(req) {
  if (isAdmin(req)) return { admin: true };
  const m = (req.get('authorization') || '').match(/^Bearer ([a-f0-9]{48})$/i);
  if (!m) return null;
  const r = await pool.query(
    "SELECT phone FROM sessions WHERE token_hash=$1 AND created_at > now() - interval '365 days'",
    [hashToken(m[1].toLowerCase())]
  );
  return r.rows.length ? { phone: r.rows[0].phone } : null;
}
const NEED_LOGIN = { error: 'Войдите заново', relogin: true };

// ---- Мелкие помощники ----
function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10) d = '7' + d;
  return d;
}
// текст от клиента: без < > (чтобы не подсунуть код в админку) и не длиннее max
const clean = (s, max) => String(s == null ? '' : s).replace(/[<>]/g, '').trim().slice(0, max);

// простое ограничение частоты запросов: не больше max за windowMs
const hits = new Map();
// За Cloudflare настоящий IP приходит в CF-Connecting-IP; за Caddy — в req.ip. Берём лучший.
function clientIp(req) {
  const cf = String(req.get('cf-connecting-ip') || '').trim();
  return cf || req.ip || 'unknown';
}
function limited(key, max, windowMs) {
  const now = Date.now();
  let h = hits.get(key);
  if (!h || now - h.t > windowMs) { h = { t: now, n: 0 }; hits.set(key, h); }
  h.n++;
  if (hits.size > 20000) for (const [k, v] of hits) if (now - v.t > 3600e3) hits.delete(k);
  return h.n > max;
}
const TOO_MANY = { error: 'Слишком много попыток. Подождите немного и попробуйте снова' };

// ---- Папка для фото ----
const UPLOAD_DIR = process.env.UPLOAD_DIR || '/var/www/stroyhous/uploads';
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// раздаём загруженные фото как статику (неделю браузер берёт их из кэша)
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d' }));

// настройка загрузки файлов
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = (path.extname(file.originalname) || '.jpg').toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6) || '.jpg';
    const name = Date.now() + '-' + crypto.randomBytes(4).toString('hex') + ext;
    cb(null, name);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024 }, // 8 МБ на фото
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp|gif|heic|heif)$/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Только изображения'));
  }
});

// =========================================================
//                      ТОВАРЫ
// =========================================================
// В базе фото хранятся с боевым адресом. Если сайт открыт локально (запрос пришёл
// на localhost), отдаём локальные ссылки, чтобы фото работали и без интернета.
const PUBLIC_ORIGIN = process.env.PUBLIC_ORIGIN || 'https://api.stroyhous.ru';
const isLocalReq = req => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.get('host') || '');
const toPublic = imgs => (imgs || []).map(u => typeof u === 'string' ? u.replace(/^https?:\/\/(localhost|127\.0\.0\.1):\d+/, PUBLIC_ORIGIN) : u);
const toLocal = (req, imgs) => (imgs || []).map(u => typeof u === 'string' ? u.split(PUBLIC_ORIGIN).join(`${req.protocol}://${req.get('host')}`) : u);
const localUrl = (req, u) => (u && isLocalReq(req)) ? toLocal(req, [u])[0] : u;

// Каталог для сайта собирается из базы один раз и хранится в памяти:
// описания разобраны на разделы, дубли убраны, размеры и цвета собраны в группы.
// После изменения товаров в админке собирается заново.
let catalogCache = null, catalogBuilding = null;
function invalidateCatalog() { catalogCache = null; }
async function getCatalog() {
  if (catalogCache && Date.now() - catalogCache.at < 10 * 60e3) return catalogCache;
  if (catalogBuilding) return catalogBuilding;
  catalogBuilding = (async () => {
    const r = await pool.query('SELECT * FROM products ORDER BY created_at DESC, id DESC');
    const cat = Catalog.build(r.rows);
    const list = cat.items.map(p => Catalog.lite(cat, p));
    const json = Buffer.from(JSON.stringify(list));
    catalogCache = {
      cat, list, at: Date.now(),
      gz: zlib.gzipSync(json, { level: 9 }),
      etag: '"c' + crypto.createHash('sha1').update(json).digest('hex').slice(0, 20) + '"'
    };
    return catalogCache;
  })();
  try { return await catalogBuilding; } finally { catalogBuilding = null; }
}

// список товаров для витрины (коротко, без описаний)
app.get('/api/catalog', async (req, res) => {
  try {
    const c = await getCatalog();
    res.set('Cache-Control', 'no-cache');
    if (isLocalReq(req)) return res.json(c.list.map(p => Object.assign({}, p, { image: localUrl(req, p.image) })));
    res.set('ETag', c.etag);
    if (req.get('if-none-match') === c.etag) return res.status(304).end();
    if (/\bgzip\b/.test(req.get('accept-encoding') || '')) {
      res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' });
      return res.send(c.gz);
    }
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.send(Buffer.from(JSON.stringify(c.list)));
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// карточка товара: разделы описания, характеристики, варианты, похожие
app.get('/api/products/:id', async (req, res) => {
  try {
    const c = await getCatalog();
    const d = Catalog.details(c.cat, String(req.params.id));
    if (!d) return res.status(404).json({ error: 'Товар не найден' });
    d.similar = Catalog.similar(c.cat, d.id, 12).map(id => Catalog.lite(c.cat, c.cat.byId[id]));
    if (isLocalReq(req)) {
      d.images = toLocal(req, d.images);
      if (d.variants) d.variants.members.forEach(m => { m.image = localUrl(req, m.image); });
      d.similar.forEach(s => { s.image = localUrl(req, s.image); });
    }
    res.json(d);
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// полный список (для админки)
app.get('/api/products', async (req, res) => {
  try {
    const r = await pool.query('SELECT * FROM products ORDER BY created_at DESC');
    if (isLocalReq(req)) r.rows.forEach(p => { p.images = toLocal(req, p.images); });
    res.json(r.rows);
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

app.post('/api/products', requireAdmin, async (req, res) => {
  try {
    const { name, categories, description, images, price, weight, in_stock } = req.body;
    const r = await pool.query(
      `INSERT INTO products (name, categories, description, images, price, weight, in_stock)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [name, categories || [], description || '', toPublic(images), price || 0, weight || 0, in_stock || 0]
    );
    invalidateCatalog();
    res.json(r.rows[0]);
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

app.put('/api/products/:id', requireAdmin, async (req, res) => {
  try {
    const { name, categories, description, images, price, weight, in_stock } = req.body;
    const r = await pool.query(
      `UPDATE products SET name=$1, categories=$2, description=$3, images=$4, price=$5, weight=$6, in_stock=$7
       WHERE id=$8 RETURNING *`,
      [name, categories || [], description || '', toPublic(images), price || 0, weight || 0, in_stock || 0, req.params.id]
    );
    invalidateCatalog();
    res.json(r.rows[0]);
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

app.delete('/api/products/:id', requireAdmin, async (req, res) => {
  try {
    await pool.query('DELETE FROM products WHERE id=$1', [req.params.id]);
    invalidateCatalog();
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// =========================================================
//                      ЗАГРУЗКА ФОТО
// =========================================================
// админка — фото товаров; клиент (после входа) — фото в чат
app.post('/api/upload', async (req, res, next) => {
  try {
    const who = await identify(req);
    if (!who) return res.status(401).json(NEED_LOGIN);
    if (!who.admin && limited('up:' + who.phone, 30, 3600e3)) return res.status(429).json(TOO_MANY);
    next();
  } catch (e) { console.error(e); res.status(500).json({ error: 'server' }); }
}, (req, res) => {
  upload.single('photo')(req, res, err => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Фото больше 8 МБ' : 'Можно загрузить только фото' });
    if (!req.file) return res.status(400).json({ error: 'нет файла' });
    // ссылка на фото — через домен сервера
    res.json({ url: '/uploads/' + req.file.filename });
  });
});

// =========================================================
//                      КАТЕГОРИИ
// =========================================================
app.get('/api/categories', async (req, res) => {
  try {
    const r = await pool.query('SELECT list FROM categories WHERE id=1');
    res.json(r.rows[0] ? r.rows[0].list : []);
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

app.put('/api/categories', requireAdmin, async (req, res) => {
  try {
    // колонка list — jsonb: передаём JSON-строку (массив JS pg отправил бы в формате {..} и база его не примет)
    const raw = Array.isArray(req.body.list) ? req.body.list : [];
    const list = [...new Set(raw.map(c => String(c || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 2000);
    await pool.query(
      `INSERT INTO categories (id, list) VALUES (1, $1::jsonb)
       ON CONFLICT (id) DO UPDATE SET list = $1::jsonb`,
      [JSON.stringify(list)]
    );
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// =========================================================
//                      ЗАКАЗЫ
// =========================================================
// админка видит все заказы (или одного клиента по ?phone=), клиент — только свои
app.get('/api/orders', async (req, res) => {
  try {
    const who = await identify(req);
    if (!who) return res.status(401).json(NEED_LOGIN);
    let q = 'SELECT * FROM orders';
    const params = [];
    const phone = who.admin ? (req.query.phone ? normPhone(req.query.phone) : '') : who.phone;
    if (phone) { q += ' WHERE phone=$1'; params.push(phone); }
    q += ' ORDER BY created_at DESC';
    const r = await pool.query(q, params);
    res.json(r.rows);
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// новый заказ (с сайта, из чата с ИИ-помощником или из админки).
// Цены и сумму считает сервер по каталогу — снаружи берём только какие товары и сколько.
let ORDER_META = false;   // есть ли в таблице orders колонки source и note (их добавляет initDb)
async function createOrder({ phone, items: rawItems, delivery: rawDelivery, address: rawAddress, name: rawName, comment, source }) {
  const { cat } = await getCatalog();
  const items = [];
  for (const it of (Array.isArray(rawItems) ? rawItems : []).slice(0, 200)) {
    const id = String((it && it.id) || '');
    const p = cat.byId[cat.alias[id] || id];
    const qty = Math.floor(Number(it && it.qty));
    if (!p || !(qty >= 1 && qty <= 100000)) continue;
    const same = items.find(x => x.id === p.id);
    if (same) { same.qty += qty; continue; }
    items.push({ id: p.id, name: p.name, price: p.price, qty, unit: p.unit, emoji: '📦' });
  }
  if (!items.length) return { error: 'В корзине нет товаров из каталога. Обновите страницу' };
  const total = Math.round(items.reduce((s, i) => s + i.price * i.qty, 0) * 100) / 100;

  const u = await pool.query('SELECT name FROM users WHERE phone=$1', [phone]);
  const name = clean((u.rows[0] && u.rows[0].name) || rawName, 80);
  const delivery = rawDelivery === 'Курьером' ? 'Курьером' : 'Самовывоз';
  const address = delivery === 'Курьером' ? clean(rawAddress, 300) : '';
  if (delivery === 'Курьером' && !address) return { error: 'Напишите адрес доставки' };

  const cols = ['name', 'phone', 'items', 'total', 'delivery', 'address'];
  const vals = [name, phone, JSON.stringify(items), total, delivery, address];
  if (ORDER_META) { cols.push('source', 'note'); vals.push(clean(source, 20), clean(comment, 500)); }
  const r = await pool.query(
    `INSERT INTO orders (${cols.join(', ')}, status, status_order, paid, paid_cash)
     VALUES (${vals.map((_, i) => '$' + (i + 1)).join(',')},'Новый',-1,false,false) RETURNING *`,
    vals
  );
  return { order: r.rows[0] };
}

app.post('/api/orders', async (req, res) => {
  try {
    const who = await identify(req);
    if (!who) return res.status(401).json(NEED_LOGIN);
    const phone = who.admin ? normPhone(req.body.phone) : who.phone;
    if (!phone) return res.status(400).json({ error: 'Нет телефона' });
    if (!who.admin && limited('ord:' + phone, 20, 3600e3)) return res.status(429).json(TOO_MANY);
    const r = await createOrder({
      phone, items: req.body.items, delivery: req.body.delivery, address: req.body.address,
      name: req.body.name, comment: req.body.comment, source: who.admin ? 'admin' : 'site'
    });
    if (r.error) return res.status(400).json({ error: r.error });
    res.json(r.order);
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// обновление заказа (статус, оплата, состав)
app.put('/api/orders/:id', requireAdmin, async (req, res) => {
  try {
    const fields = req.body;
    const allowed = ['status', 'status_order', 'paid', 'paid_cash', 'items', 'total', 'delivery_cost', 'pay_type'];
    const sets = [];
    const vals = [];
    let i = 1;
    for (const k of allowed) {
      if (k in fields) {
        sets.push(`${k}=$${i}`);
        vals.push(k === 'items' ? JSON.stringify(fields[k]) : fields[k]);
        i++;
      }
    }
    if (!sets.length) return res.json({ ok: true });
    vals.push(req.params.id);
    const r = await pool.query(`UPDATE orders SET ${sets.join(', ')} WHERE id=$${i} RETURNING *`, vals);
    res.json(r.rows[0]);
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// =========================================================
//                      ПОЛЬЗОВАТЕЛИ
// =========================================================
// Telegram-бот: выдаёт код подтверждения номера (см. tgbot.js)
const bot = require('./tgbot').createBot(pool);
bot.start();
// входящие сообщения от Telegram (режим webhook)
app.post('/api/tg-webhook', bot.webhook);

// сайт узнаёт, нужен ли код и как называется бот
app.get('/api/tg-bot', (req, res) => {
  res.json({ enabled: bot.state.enabled, username: bot.state.username });
});

// регистрация по телефону+паролю; если бот включён — нужен код из Telegram.
// повторная регистрация на тот же номер перезаписывает пароль —
// это и есть способ восстановить доступ, если пароль забыт
app.post('/api/register', async (req, res) => {
  try {
    if (limited('reg:' + clientIp(req), 30, 3600e3)) return res.status(429).json(TOO_MANY);
    const phone = normPhone(req.body.phone);
    const name = clean(req.body.name, 80);
    const password = String(req.body.password || '');
    if (phone.length !== 11 || !password.trim()) return res.status(400).json({ error: 'Заполните поля' });
    if (password.length > 200) return res.status(400).json({ error: 'Слишком длинный пароль' });
    if (bot.state.enabled) {
      const v = await bot.verify(phone, req.body.code);
      if (!v.ok) return res.status(400).json({ error: v.error });
    }
    const hash = await bcrypt.hash(password, 10);
    await pool.query(
      `INSERT INTO users (phone, name, password) VALUES ($1,$2,$3)
       ON CONFLICT (phone) DO UPDATE SET name=$2, password=$3`,
      [phone, name, hash]
    );
    // новый пароль — старые входы на других устройствах больше не действуют
    await pool.query('DELETE FROM sessions WHERE phone=$1', [phone]);
    const token = await newSession(phone);
    res.json({ ok: true, user: { phone, name }, token });
  } catch (e) { console.error(e); res.status(500).json({ error: 'server' }); }
});

// вход по паролю
app.post('/api/login', async (req, res) => {
  try {
    const phone = normPhone(req.body.phone);
    if (limited('login:' + clientIp(req), 30, 900e3) || limited('login:' + phone, 10, 900e3)) return res.status(429).json(TOO_MANY);
    const r = await pool.query('SELECT phone, name, password FROM users WHERE phone=$1', [phone]);
    if (!r.rows.length) return res.status(404).json({ error: 'Номер не зарегистрирован' });
    const ok = await bcrypt.compare(String(req.body.password || ''), r.rows[0].password);
    if (!ok) return res.status(401).json({ error: 'Неверный пароль' });
    const token = await newSession(phone);
    res.json({ ok: true, user: { phone: r.rows[0].phone, name: r.rows[0].name }, token });
  } catch (e) { console.error(e); res.status(500).json({ error: 'server' }); }
});

app.post('/api/logout', async (req, res) => {
  try {
    const m = (req.get('authorization') || '').match(/^Bearer ([a-f0-9]{48})$/i);
    if (m) await pool.query('DELETE FROM sessions WHERE token_hash=$1', [hashToken(m[1].toLowerCase())]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'server' }); }
});

// данные пользователя — только свои (или админка)
app.get('/api/user/:phone', async (req, res) => {
  try {
    const who = await identify(req);
    const phone = normPhone(req.params.phone);
    if (!who || (!who.admin && who.phone !== phone)) return res.status(401).json(NEED_LOGIN);
    const r = await pool.query('SELECT phone, name FROM users WHERE phone=$1', [phone]);
    res.json(r.rows[0] || null);
  } catch (e) { console.error(e); res.status(500).json({ error: 'server' }); }
});

// обновить профиль
app.put('/api/user/:phone', async (req, res) => {
  try {
    const who = await identify(req);
    const phone = normPhone(req.params.phone);
    if (!who || (!who.admin && who.phone !== phone)) return res.status(401).json(NEED_LOGIN);
    const name = clean(req.body.name, 80);
    if (!name) return res.status(400).json({ error: 'Имя не может быть пустым' });
    await pool.query('UPDATE users SET name=$1 WHERE phone=$2', [name, phone]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'server' }); }
});

// =========================================================
//                      ОПЛАТА ЮKASSA
// =========================================================
// Документация: https://yookassa.ru/developers
// Ключи в .env: YOOKASSA_SHOP_ID и YOOKASSA_SECRET
const yooAuth = () => {
  const shopId = process.env.YOOKASSA_SHOP_ID, secret = process.env.YOOKASSA_SECRET;
  return shopId && secret ? 'Basic ' + Buffer.from(`${shopId}:${secret}`).toString('base64') : null;
};

// создание платежа — клиент нажал "Оплатить онлайн"
app.post('/api/pay/create', async (req, res) => {
  try {
    const auth = yooAuth();
    if (!auth) return res.status(500).json({ error: 'ЮKassa не настроена' });
    const who = await identify(req);
    if (!who) return res.status(401).json(NEED_LOGIN);

    const orderId = req.body.orderId;
    if (!orderId) return res.status(400).json({ error: 'Нет заказа' });

    // берём заказ из базы (сумму — с сервера, не с клиента, для безопасности)
    const r = await pool.query('SELECT * FROM orders WHERE id=$1', [orderId]);
    if (!r.rows.length) return res.status(404).json({ error: 'Заказ не найден' });
    const order = r.rows[0];
    if (!who.admin && order.phone !== who.phone) return res.status(404).json({ error: 'Заказ не найден' });
    if (order.paid) return res.status(400).json({ error: 'Заказ уже оплачен' });
    // платить можно только подтверждённый заказ с оплатой онлайн (не новый, не отменённый, не «при получении»)
    if (order.status === 'Отменён' || Number(order.status_order) !== 0 || order.pay_type === 'cash' || order.paid_cash) {
      return res.status(400).json({ error: 'Этот заказ сейчас нельзя оплатить онлайн' });
    }

    // ключ идемпотентности — чтобы не создать платёж дважды
    const idemKey = crypto.randomBytes(16).toString('hex');
    const payment = {
      amount: { value: Number(order.total).toFixed(2), currency: 'RUB' },
      capture: true,
      confirmation: {
        type: 'redirect',
        // куда вернуть клиента после оплаты
        return_url: 'https://stroyhous.ru'
      },
      description: `Заказ №${order.id} StroyHous`,
      metadata: { orderId: String(order.id) }
    };

    const resp = await fetch('https://api.yookassa.ru/v3/payments', {
      method: 'POST',
      headers: { 'Authorization': auth, 'Idempotence-Key': idemKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(payment)
    });
    const data = await resp.json();
    if (!resp.ok) { console.error('ЮKassa error', data); return res.status(500).json({ error: 'Ошибка создания платежа' }); }

    // сохраняем id платежа в заказ
    await pool.query('UPDATE orders SET payment_id=$1 WHERE id=$2', [data.id, order.id]);

    // отдаём клиенту ссылку на оплату
    res.json({ url: data.confirmation.confirmation_url });
  } catch (e) { console.error(e); res.status(500).json({ error: 'server' }); }
});

// webhook — ЮKassa сообщает об оплате. Уведомлению на слово не верим:
// спрашиваем платёж у самой ЮKassa и сверяем номер заказа и сумму.
app.post('/api/pay/webhook', async (req, res) => {
  try {
    const auth = yooAuth();
    const ev = req.body || {};
    const pid = ev.object && ev.object.id;
    if (!auth || ev.event !== 'payment.succeeded' || !pid) return res.status(200).json({ ok: true });
    const resp = await fetch('https://api.yookassa.ru/v3/payments/' + encodeURIComponent(pid), { headers: { Authorization: auth } });
    const pay = await resp.json();
    if (!resp.ok || pay.status !== 'succeeded' || !pay.paid) return res.status(200).json({ ok: true });
    const orderId = pay.metadata && pay.metadata.orderId;
    const o = await pool.query('SELECT total, payment_id FROM orders WHERE id=$1', [orderId]);
    if (!o.rows.length || o.rows[0].payment_id !== pay.id) return res.status(200).json({ ok: true });
    if (Math.abs(Number(pay.amount && pay.amount.value) - Number(o.rows[0].total)) > 0.01) {
      console.error('ЮKassa: сумма не совпала с заказом', orderId);
      return res.status(200).json({ ok: true });
    }
    // помечаем заказ оплаченным онлайн, двигаем на Сборку
    await pool.query(
      `UPDATE orders SET paid=true, paid_cash=false, status='Сборка', status_order=1 WHERE id=$1`,
      [orderId]
    );
    res.status(200).json({ ok: true });
  } catch (e) { console.error(e); res.status(200).json({ ok: true }); }
});

// проверка статуса оплаты заказа (клиент опрашивает после возврата)
app.get('/api/pay/status/:orderId', async (req, res) => {
  try {
    const r = await pool.query('SELECT paid, status, status_order FROM orders WHERE id=$1', [req.params.orderId]);
    if (!r.rows.length) return res.status(404).json({ error: 'не найден' });
    res.json(r.rows[0]);
  } catch (e) { console.error(e); res.status(500).json({ error: 'server' }); }
});

// ===== ИИ-помощник в чате (GigaChat, см. ai.js) =====
// Если файлов ИИ нет (старая установка) — сервер работает как раньше, без ИИ.
let assistant = null;
try {
  // своя модель (Ollama на этом Mac) — если выбрана в «Настроить ИИ»; иначе GigaChat по ключу
  const P = String(process.env.AI_PROVIDER || '').toLowerCase();
  const llm = P === 'local' || (!P && process.env.LOCAL_LLM_MODEL) ? require('./llm-local').createLocalLLM() : require('./gigachat').createGigaChat();
  assistant = require('./ai').createAssistant({ pool, getCatalog, Catalog, createOrder, gigachat: llm });
  assistant.register(app, { requireAdmin, identify, normPhone, NEED_LOGIN });
} catch (e) { console.error('ИИ-помощник не загружен:', e.message); assistant = null; }

// ===== ЧАТ клиент <-> админ (и ИИ-помощник) =====
// клиент читает и пишет только в свой чат; писать «от менеджера» может только админка
const IMAGE_RE = /^\/uploads\/[\w.-]+$/;
app.get('/api/messages/:phone', async (req, res) => {
  try {
    const who = await identify(req);
    const phone = normPhone(req.params.phone);
    if (!who || (!who.admin && who.phone !== phone)) return res.status(401).json(NEED_LOGIN);
    const r = await pool.query('SELECT * FROM messages WHERE phone=$1 ORDER BY created_at ASC', [phone]);
    res.json(r.rows);
  } catch (e) { console.error(e); res.status(500).json({ error: 'server' }); }
});

app.post('/api/messages', async (req, res) => {
  try {
    const who = await identify(req);
    if (!who) return res.status(401).json(NEED_LOGIN);
    const phone = who.admin ? normPhone(req.body.phone) : who.phone;
    const sender = who.admin ? (req.body.sender === 'client' ? 'client' : 'admin') : 'client';
    if (!who.admin && limited('msg:' + phone, 30, 60e3)) return res.status(429).json(TOO_MANY);
    const text = clean(req.body.text, 2000);
    let image = String(req.body.image || '');
    if (image.indexOf(PUBLIC_ORIGIN + '/uploads/') === 0) image = image.slice(PUBLIC_ORIGIN.length);
    if (image && !who.admin && !IMAGE_RE.test(image)) image = '';
    if (!phone) return res.status(400).json({ error: 'нет данных' });
    if (!text && !image) return res.status(400).json({ error: 'пустое сообщение' });
    let name = clean(req.body.name, 80);
    if (!who.admin) {
      const u = await pool.query('SELECT name FROM users WHERE phone=$1', [phone]);
      if (u.rows.length && u.rows[0].name) name = clean(u.rows[0].name, 80);
    }
    const r = await pool.query(
      'INSERT INTO messages (phone, sender, text, image, client_name, created_at) VALUES ($1,$2,$3,$4,$5,now()) RETURNING *',
      [phone, sender, text, image, name]
    );
    res.json(r.rows[0]);
    if (assistant) assistant.onMessage(phone, sender);   // ИИ ответит клиенту; если написал менеджер — ИИ замолчит
  } catch (e) { console.error(e); res.status(500).json({ error: 'server' }); }
});

app.get('/api/chats', requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT DISTINCT ON (phone) phone, client_name, text, image, sender, created_at
      FROM messages
      ORDER BY phone, created_at DESC
    `);
    const chats = r.rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    if (assistant) await assistant.decorateChats(chats).catch(e => console.error('ИИ-помощник:', e.message));
    res.json(chats);
  } catch (e) { console.error(e); res.status(500).json({ error: 'server' }); }
});

async function cleanupChat() {
  try {
    const old = await pool.query("SELECT image FROM messages WHERE image != '' AND created_at < now() - interval '10 days'");
    old.rows.forEach(row => {
      if (row.image && row.image.indexOf('/uploads/') >= 0) {
        const fname = path.basename(row.image.split('/uploads/')[1] || '');
        if (fname) fs.unlink(path.join(UPLOAD_DIR, fname), () => {});
      }
    });
    await pool.query("UPDATE messages SET image='' WHERE image != '' AND created_at < now() - interval '10 days'");
    await pool.query("DELETE FROM messages WHERE created_at < now() - interval '3 months'");
    await pool.query("DELETE FROM sessions WHERE created_at < now() - interval '365 days'");
  } catch (e) { console.error('cleanup error', e.message); }
}
setInterval(cleanupChat, 6 * 60 * 60 * 1000);
initDb();   // создаёт таблицы и сразу чистит старое

// каталог собираем заранее, чтобы первый посетитель не ждал
setTimeout(() => getCatalog().catch(e => console.error('каталог:', e.message)), 1000);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`StroyHous server on port ${PORT}`));

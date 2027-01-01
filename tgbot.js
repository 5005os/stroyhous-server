// ===== Telegram-бот для подтверждения номера телефона =====
// Клиент пишет боту /start → нажимает «Отправить мой номер» → бот присылает код.
// Код вводится на сайте при регистрации. Telegram сам гарантирует, что номер
// принадлежит этому аккаунту (проверяем, что контакт — свой, а не пересланный).
//
// Настройки в .env:
//   TG_BOT_TOKEN=...        токен от @BotFather. Без него бот выключен,
//                           а регистрация работает по-старому, без кода.
//   TG_BOT_USERNAME=...     имя бота без @ (для кнопки на сайте)
//   TG_MODE=polling|webhook как бот получает сообщения:
//     polling (по умолчанию) — сервер сам опрашивает api.telegram.org;
//     webhook — Telegram сам присылает сообщения на POST /api/tg-webhook,
//               а бот отвечает прямо в ответе на этот запрос. Исходящий доступ
//               к api.telegram.org не нужен (если провайдер его блокирует).
//   TG_WEBHOOK_SECRET=...   обязателен для webhook: тот же secret_token, что
//                           указан в setWebhook. Запросы без него отклоняются.
//   TG_API_IP=...           адрес api.telegram.org, если провайдер подменяет его
//                           в DNS (например 149.154.167.220). Можно несколько
//                           через запятую: при обрыве бот переходит к следующему.
//                           Имя сервера и проверка сертификата — api.telegram.org.

const crypto = require('crypto');
const https = require('https');

const CODE_TTL_MIN = 10;   // код действует 10 минут
const MAX_TRIES = 5;       // попыток ввода одного кода

function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10) d = '7' + d;
  return d;
}

function sameSecret(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Запрос к Telegram Bot API. apiIp — подключиться к этому адресу вместо того,
// что вернул DNS. Каждый запрос — новое соединение.
function tgRequest(token, method, body, { apiIp, timeoutMs = 30000 } = {}) {
  const data = JSON.stringify(body || {});
  const opts = {
    hostname: 'api.telegram.org',
    path: `/bot${token}/${method}`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    agent: false,
    timeout: timeoutMs
  };
  if (apiIp) opts.lookup = (host, o, cb) => (o && o.all) ? cb(null, [{ address: apiIp, family: 4 }]) : cb(null, apiIp, 4);
  return new Promise((resolve, reject) => {
    const req = https.request(opts, res => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', c => { buf += c; });
      res.on('end', () => {
        let j;
        try { j = JSON.parse(buf); } catch { return reject(new Error(`${method}: ответ ${res.statusCode}`)); }
        if (!j.ok) return reject(Object.assign(new Error(`${method}: ${j.description}`), { api: true }));
        resolve(j.result);
      });
    });
    req.on('timeout', () => req.destroy(new Error(`${method}: нет ответа`)));
    req.on('error', reject);
    req.end(data);
  });
}

function createBot(pool) {
  const TOKEN = process.env.TG_BOT_TOKEN;
  const MODE = (process.env.TG_MODE || 'polling').trim().toLowerCase() === 'webhook' ? 'webhook' : 'polling';
  const SECRET = (process.env.TG_WEBHOOK_SECRET || '').trim();
  const state = { enabled: !!TOKEN, username: (process.env.TG_BOT_USERNAME || '').trim(), mode: MODE };
  const API_IPS = (process.env.TG_API_IP || '').split(',').map(s => s.trim()).filter(Boolean);
  let ipIdx = 0;
  async function tg(method, body, timeoutMs) {
    const apiIp = API_IPS.length ? API_IPS[ipIdx % API_IPS.length] : undefined;
    try { return await tgRequest(TOKEN, method, body, { apiIp, timeoutMs }); }
    catch (e) { if (!e.api) ipIdx++; throw e; }   // сеть подвела — в следующий раз другой адрес
  }

  async function initDb() {
    await pool.query(`CREATE TABLE IF NOT EXISTS tg_codes (
      phone text PRIMARY KEY,
      code text NOT NULL,
      chat_id bigint NOT NULL,
      tries integer NOT NULL DEFAULT 0,
      created_at timestamp NOT NULL DEFAULT now()
    )`);
  }

  // Ответ бота описывается как вызов Telegram API: { method, ...параметры }.
  // В polling его отправляет сервер, в webhook — он уходит в ответе Telegram.
  const askContact = chatId => ({
    method: 'sendMessage',
    chat_id: chatId,
    text: 'Здравствуйте! Это бот магазина StroyHous.\n\nЧтобы получить код для регистрации на сайте, нажмите кнопку «📱 Отправить мой номер» внизу.',
    reply_markup: {
      keyboard: [[{ text: '📱 Отправить мой номер', request_contact: true }]],
      resize_keyboard: true,
      one_time_keyboard: true
    }
  });

  async function handle(m) {
    const chatId = m.chat.id;
    if (m.contact) {
      // контакт должен быть свой, а не чужой пересланный
      if (!m.from || m.contact.user_id !== m.from.id) {
        return { method: 'sendMessage', chat_id: chatId, text: 'Пожалуйста, отправьте свой номер кнопкой «📱 Отправить мой номер».' };
      }
      const phone = normPhone(m.contact.phone_number);
      const code = String(crypto.randomInt(100000, 1000000));
      await pool.query(
        `INSERT INTO tg_codes (phone, code, chat_id, tries, created_at) VALUES ($1,$2,$3,0,now())
         ON CONFLICT (phone) DO UPDATE SET code=$2, chat_id=$3, tries=0, created_at=now()`,
        [phone, code, chatId]
      );
      return {
        method: 'sendMessage',
        chat_id: chatId,
        parse_mode: 'HTML',
        text: `Ваш код для сайта StroyHous:\n\n<b>${code}</b>\n\nНомер: +${phone}\nКод действует ${CODE_TTL_MIN} минут. Никому его не сообщайте.`,
        reply_markup: { remove_keyboard: true }
      };
    }
    // /start и любое другое сообщение — просим номер
    return askContact(chatId);
  }

  async function poll() {
    let offset = 0;
    for (;;) {
      try {
        const ups = await tg('getUpdates', { offset, timeout: 30, allowed_updates: ['message'] }, 45000);
        for (const u of ups) {
          offset = u.update_id + 1;
          if (!u.message) continue;
          handle(u.message)
            .then(reply => { if (reply) { const { method, ...params } = reply; return tg(method, params); } })
            .catch(e => console.error('tg bot:', e.message));
        }
      } catch (e) {
        console.error('tg poll:', e.message);
        await new Promise(r => setTimeout(r, 5000));
      }
    }
  }

  // Express-обработчик POST /api/tg-webhook (режим webhook)
  async function webhook(req, res) {
    if (!TOKEN || MODE !== 'webhook') return res.status(404).end();
    if (!SECRET || !sameSecret(req.get('x-telegram-bot-api-secret-token'), SECRET)) return res.status(401).end();
    try {
      const m = req.body && req.body.message;
      const reply = m ? await handle(m) : null;
      if (reply) return res.json(reply);
    } catch (e) { console.error('tg webhook:', e.message); }
    res.status(200).end();
  }

  // проверка кода с сайта; при успехе код удаляется (одноразовый)
  async function verify(phone, code) {
    phone = normPhone(phone);
    const r = await pool.query(
      `SELECT code, tries, created_at > now() - interval '${CODE_TTL_MIN} minutes' AS fresh FROM tg_codes WHERE phone=$1`, [phone]);
    if (!r.rows.length) return { ok: false, error: 'Сначала получите код в Telegram-боте' };
    const row = r.rows[0];
    if (!row.fresh) return { ok: false, error: 'Код устарел. Получите новый в боте' };
    if (row.tries >= MAX_TRIES) return { ok: false, error: 'Слишком много попыток. Получите новый код в боте' };
    if (String(code || '').trim() !== row.code) {
      await pool.query('UPDATE tg_codes SET tries=tries+1 WHERE phone=$1', [phone]);
      return { ok: false, error: 'Неверный код' };
    }
    await pool.query('DELETE FROM tg_codes WHERE phone=$1', [phone]);
    return { ok: true };
  }

  async function start() {
    if (!TOKEN) { console.log('TG_BOT_TOKEN не задан — регистрация без кода'); return; }
    try { await initDb(); }
    catch (e) {   // база ещё не поднялась (например, сразу после включения Мака)
      console.error('Telegram-бот: база недоступна, повтор через 10 с —', e.message);
      setTimeout(start, 10000);
      return;
    }
    if (MODE === 'webhook') {
      if (!SECRET) console.error('TG_MODE=webhook, но TG_WEBHOOK_SECRET не задан — сообщения от Telegram не принимаются');
      else console.log(`Telegram-бот${state.username ? ' @' + state.username : ''}: режим webhook, жду сообщения на /api/tg-webhook`);
      return;
    }
    try {
      const me = await tg('getMe');
      state.username = me.username;
      await tg('deleteWebhook', {});
      console.log(`Telegram-бот @${me.username} запущен`);
    } catch (e) { console.error('Telegram-бот не запустился:', e.message); }
    poll();
  }

  return { state, verify, start, webhook, normPhone, api: tg };
}

module.exports = { createBot, tgRequest };

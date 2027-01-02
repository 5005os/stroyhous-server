// ===== GigaChat (Сбер): модель для ИИ-помощника в чате магазина =====
// Ключ авторизации GIGACHAT_AUTH_KEY лежит в .env — его вводит владелец
// через «Настроить ИИ» на Mac mini. По ключу сервер получает токен (живёт 30 минут)
// и с ним спрашивает модель.
//
// Сертификаты серверов GigaChat выданы российским центром сертификации Минцифры
// (Russian Trusted Root CA). Ему доверяем ТОЛЬКО в запросах к GigaChat —
// остальной сервер (ЮKassa, Telegram) проверяет сертификаты как обычно.
'use strict';
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const os = require('os');

// Russian Trusted Root CA. Отпечаток SHA-256 сверен с копией на Госуслугах
// (gu-st.ru/content/Other/doc/russian_trusted_root_ca.cer)
const ROOT_CA_SHA256 = 'D2:6D:2D:02:31:B7:C3:9F:92:CC:73:85:12:BA:54:10:35:19:E4:40:5D:68:B5:BD:70:3E:97:88:CA:8E:CF:31';
const ROOT_CA = `-----BEGIN CERTIFICATE-----
MIIFwjCCA6qgAwIBAgICEAAwDQYJKoZIhvcNAQELBQAwcDELMAkGA1UEBhMCUlUx
PzA9BgNVBAoMNlRoZSBNaW5pc3RyeSBvZiBEaWdpdGFsIERldmVsb3BtZW50IGFu
ZCBDb21tdW5pY2F0aW9uczEgMB4GA1UEAwwXUnVzc2lhbiBUcnVzdGVkIFJvb3Qg
Q0EwHhcNMjIwMzAxMjEwNDE1WhcNMzIwMjI3MjEwNDE1WjBwMQswCQYDVQQGEwJS
VTE/MD0GA1UECgw2VGhlIE1pbmlzdHJ5IG9mIERpZ2l0YWwgRGV2ZWxvcG1lbnQg
YW5kIENvbW11bmljYXRpb25zMSAwHgYDVQQDDBdSdXNzaWFuIFRydXN0ZWQgUm9v
dCBDQTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoCggIBAMfFOZ8pUAL3+r2n
qqE0Zp52selXsKGFYoG0GM5bwz1bSFtCt+AZQMhkWQheI3poZAToYJu69pHLKS6Q
XBiwBC1cvzYmUYKMYZC7jE5YhEU2bSL0mX7NaMxMDmH2/NwuOVRj8OImVa5s1F4U
zn4Kv3PFlDBjjSjXKVY9kmjUBsXQrIHeaqmUIsPIlNWUnimXS0I0abExqkbdrXbX
YwCOXhOO2pDUx3ckmJlCMUGacUTnylyQW2VsJIyIGA8V0xzdaeUXg0VZ6ZmNUr5Y
Ber/EAOLPb8NYpsAhJe2mXjMB/J9HNsoFMBFJ0lLOT/+dQvjbdRZoOT8eqJpWnVD
U+QL/qEZnz57N88OWM3rabJkRNdU/Z7x5SFIM9FrqtN8xewsiBWBI0K6XFuOBOTD
4V08o4TzJ8+Ccq5XlCUW2L48pZNCYuBDfBh7FxkB7qDgGDiaftEkZZfApRg2E+M9
G8wkNKTPLDc4wH0FDTijhgxR3Y4PiS1HL2Zhw7bD3CbslmEGgfnnZojNkJtcLeBH
BLa52/dSwNU4WWLubaYSiAmA9IUMX1/RpfpxOxd4Ykmhz97oFbUaDJFipIggx5sX
ePAlkTdWnv+RWBxlJwMQ25oEHmRguNYf4Zr/Rxr9cS93Y+mdXIZaBEE0KS2iLRqa
OiWBki9IMQU4phqPOBAaG7A+eP8PAgMBAAGjZjBkMB0GA1UdDgQWBBTh0YHlzlpf
BKrS6badZrHF+qwshzAfBgNVHSMEGDAWgBTh0YHlzlpfBKrS6badZrHF+qwshzAS
BgNVHRMBAf8ECDAGAQH/AgEEMA4GA1UdDwEB/wQEAwIBhjANBgkqhkiG9w0BAQsF
AAOCAgEAALIY1wkilt/urfEVM5vKzr6utOeDWCUczmWX/RX4ljpRdgF+5fAIS4vH
tmXkqpSCOVeWUrJV9QvZn6L227ZwuE15cWi8DCDal3Ue90WgAJJZMfTshN4OI8cq
W9E4EG9wglbEtMnObHlms8F3CHmrw3k6KmUkWGoa+/ENmcVl68u/cMRl1JbW2bM+
/3A+SAg2c6iPDlehczKx2oa95QW0SkPPWGuNA/CE8CpyANIhu9XFrj3RQ3EqeRcS
AQQod1RNuHpfETLU/A2gMmvn/w/sx7TB3W5BPs6rprOA37tutPq9u6FTZOcG1Oqj
C/B7yTqgI7rbyvox7DEXoX7rIiEqyNNUguTk/u3SZ4VXE2kmxdmSh3TQvybfbnXV
4JbCZVaqiZraqc7oZMnRoWrXRG3ztbnbes/9qhRGI7PqXqeKJBztxRTEVj8ONs1d
WN5szTwaPIvhkhO3CO5ErU2rVdUr89wKpNXbBODFKRtgxUT70YpmJ46VVaqdAhOZ
D9EUUn4YaeLaS8AjSF/h7UkjOibNc4qVDiPP+rkehFWM66PVnP1Msh93tc+taIfC
EYVMxjh8zNbFuoc7fzvvrFILLe7ifvEIUqSVIC/AzplM/Jxw7buXFeGP1qVCBEHq
391d/9RAfaZ12zkwFsl+IKwE/OZxW8AHa9i1p4GO0YSNuczzEm4=
-----END CERTIFICATE-----`;
let caOk = false;
try { caOk = new crypto.X509Certificate(ROOT_CA).fingerprint256 === ROOT_CA_SHA256; } catch (e) { caOk = false; }

const SCOPES = ['GIGACHAT_API_PERS', 'GIGACHAT_API_B2B', 'GIGACHAT_API_CORP'];
const SCOPE_NAME = { GIGACHAT_API_PERS: 'физлицо', GIGACHAT_API_B2B: 'компания, пакет токенов', GIGACHAT_API_CORP: 'компания, оплата по факту' };
// по порядку: если у модели кончились токены или её нет в тарифе — берём следующую
const DEFAULT_MODELS = ['GigaChat-2-Max', 'GigaChat-2-Pro', 'GigaChat-2', 'GigaChat'];

const cleanKey = k => String(k == null ? '' : k).replace(/^\s*Basic\s+/i, '').replace(/\s+/g, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));

class GigaError extends Error {
  constructor(message, status, code) { super(message); this.status = status || 0; this.code = code || ''; }
}

// понятная причина ошибки — её видит владелец в админке
function describe(status, json, text, auth) {
  const m = String((json && (json.message || json.error_description || json.error)) || text || '').replace(/\s+/g, ' ').slice(0, 160);
  if (status === 401 || (auth && status === 400)) return 'ключ не подходит — запустите «Настроить ИИ» и вставьте ключ заново';
  if (status === 400) return 'модель не приняла запрос' + (m ? ': ' + m : '');
  if (status === 402) return 'закончились токены — пополните пакет в личном кабинете GigaChat';
  if (status === 403) return 'эта модель недоступна в вашем тарифе';
  if (status === 404) return 'модель не найдена';
  if (status === 413) return 'слишком длинный запрос';
  if (status === 422) return 'модель не приняла запрос' + (m ? ': ' + m : '');
  if (status === 429) return 'слишком много запросов — подождите минуту';
  if (status >= 500) return 'сервер GigaChat временно не отвечает';
  return 'ошибка ' + status + (m ? ': ' + m : '');
}

const agent = new https.Agent({ keepAlive: true, maxSockets: 8, ca: [ROOT_CA] });

// GIGACHAT_DIRECT=1 — к GigaChat идём напрямую через домашний интернет, мимо VPN
// на этом компьютере (через зарубежный VPN Сбер отвечает плохо). Адрес берём
// каждый раз заново: он может смениться после перезагрузки роутера.
function directAddress() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets).filter(n => /^en\d+$/.test(n)).sort()) {
    for (const a of nets[name] || []) if (a.family === 'IPv4' && !a.internal && !/^169\.254\./.test(a.address)) return a.address;
  }
  return '';
}

function request(url, { method = 'GET', headers = {}, body = null, timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new GigaError('неверный адрес GigaChat', 0, 'url')); }
    const plain = u.protocol === 'http:';
    // без шифрования — только подставной сервер на этом же компьютере (для проверки)
    if (plain && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) return reject(new GigaError('GigaChat: нужен https', 0, 'url'));
    const buf = body == null ? null : Buffer.from(body);
    const opts = {
      method, hostname: u.hostname, port: u.port || (plain ? 80 : 443), path: u.pathname + u.search,
      headers: Object.assign({}, headers, buf ? { 'Content-Length': buf.length } : {})
    };
    if (!plain) {
      opts.agent = agent;
      const la = process.env.GIGACHAT_DIRECT === '1' ? directAddress() : '';
      if (la) { opts.localAddress = la; opts.family = 4; }
    }
    const req = (plain ? http : https).request(opts, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new GigaError('GigaChat не ответил вовремя', 0, 'timeout')));
    req.on('error', e => reject(e instanceof GigaError ? e : new GigaError('нет связи с GigaChat (' + (e.code || e.message) + ')', 0, 'net')));
    if (buf) req.write(buf);
    req.end();
  });
}

// очередь: к модели одновременно уходит не больше slots запросов, остальные ждут своей
// очереди (но не дольше waitMs — тогда понятный отказ «занят другими чатами»)
function makeQueue(slots, waitMs) {
  let busy = 0;
  const queue = [];
  return {
    slots,
    take() {
      if (busy < slots) { busy++; return Promise.resolve(); }
      return new Promise((resolve, reject) => {
        const w = { resolve, timer: setTimeout(() => {
          const i = queue.indexOf(w); if (i >= 0) queue.splice(i, 1);
          reject(new GigaError('ИИ-помощник занят другими чатами — попробуйте чуть позже', 429, 'busy'));
        }, waitMs) };
        queue.push(w);
      });
    },
    free() { const w = queue.shift(); if (w) { clearTimeout(w.timer); w.resolve(); } else busy--; },
    waiting: () => queue.length
  };
}

function createGigaChat(opt) {
  opt = opt || {};
  const env = process.env;
  const cfg = {
    key: cleanKey(opt.key != null ? opt.key : env.GIGACHAT_AUTH_KEY),
    scope: opt.scope || env.GIGACHAT_SCOPE || SCOPES[0],
    oauthUrl: opt.oauthUrl || env.GIGACHAT_OAUTH_URL || 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth',
    baseUrl: String(opt.baseUrl || env.GIGACHAT_BASE_URL || 'https://api.giga.chat/v1').replace(/\/+$/, ''),
    models: (opt.models || (env.GIGACHAT_MODEL ? env.GIGACHAT_MODEL.split(',') : DEFAULT_MODELS)).map(s => String(s).trim()).filter(Boolean)
  };
  let token = '', tokenExp = 0, tokenP = null;
  const down = new Map();   // модель → до какого времени её не пробуем
  const state = { model: '', lastError: '', lastErrorAt: 0, lastOkAt: 0 };
  const fail = e => { state.lastError = e.message; state.lastErrorAt = Date.now(); return e; };

  // у физлиц Сбер отвечает на запросы по одному («в одном потоке»): остальные чаты ждут
  // своей очереди здесь, а не получают отказ. Платный доступ — GIGACHAT_CONCURRENCY=2…16.
  const q = makeQueue(Math.max(1, Math.min(16, Number(opt.concurrency || env.GIGACHAT_CONCURRENCY) || 1)), Number(opt.queueWaitMs) || 90000);

  async function getToken(force) {
    if (!cfg.key) throw new GigaError('GigaChat не подключён: нет ключа', 0, 'nokey');
    if (!caOk) throw fail(new GigaError('повреждён сертификат Минцифры в gigachat.js — обновите сервер', 0, 'ca'));
    if (!force && token && Date.now() < tokenExp - 60e3) return token;
    if (tokenP) return tokenP;
    tokenP = (async () => {
      const r = await request(cfg.oauthUrl, {
        method: 'POST',
        headers: {
          'Authorization': 'Basic ' + cfg.key,
          'RqUID': crypto.randomUUID(),
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json'
        },
        body: 'scope=' + encodeURIComponent(cfg.scope),
        timeoutMs: 20000
      });
      if (r.status !== 200 || !r.json || !r.json.access_token) throw new GigaError(describe(r.status, r.json, r.text, true), r.status, 'oauth');
      token = String(r.json.access_token);
      let exp = Number(r.json.expires_at) || 0;
      if (exp && exp < 1e12) exp *= 1000;   // пришло в секундах
      tokenExp = exp || Date.now() + 25 * 60e3;
      return token;
    })();
    try { return await tokenP; }
    catch (e) { throw fail(e instanceof GigaError ? e : new GigaError(e.message, 0, 'net')); }
    finally { tokenP = null; }
  }

  async function send(method, path, body, timeoutMs) {
    let r = null, renewed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const t = await getToken(false);
      await q.take();
      let netErr = null;
      try {
        r = await request(cfg.baseUrl + path, {
          method,
          headers: Object.assign({ 'Authorization': 'Bearer ' + t, 'Accept': 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}),
          body: body ? JSON.stringify(body) : null,
          timeoutMs
        });
      } catch (e) { netErr = e; }
      finally { q.free(); }
      if (netErr) {
        if (attempt === 0) { await sleep(1500); continue; }
        throw fail(netErr instanceof GigaError ? netErr : new GigaError(netErr.message, 0, 'net'));
      }
      if (r.status === 401 && !renewed) { renewed = true; token = ''; continue; }   // токен устарел — берём новый
      if ((r.status === 429 || r.status >= 500) && attempt < 2) { await sleep(attempt ? 4000 : 1500); continue; }
      return r;
    }
    return r;
  }

  // ответ модели; если у модели нет токенов (402) или она не в тарифе — следующая по списку
  async function chat(body, { timeoutMs = 60000 } = {}) {
    const now = Date.now();
    const models = cfg.models.filter(m => !(down.get(m) > now));
    if (!models.length) throw fail(new GigaError(state.lastError || 'модели GigaChat недоступны', 402, 'down'));
    let err = null;
    for (const model of models) {
      const r = await send('POST', '/chat/completions', Object.assign({}, body, { model }), timeoutMs);
      if (r.status === 200 && r.json && Array.isArray(r.json.choices) && r.json.choices.length) {
        state.model = model; state.lastOkAt = Date.now(); state.lastError = '';
        return r.json;
      }
      err = new GigaError(describe(r.status, r.json, r.text), r.status, 'api');
      if (r.status === 402 || r.status === 403 || r.status === 404) { down.set(model, Date.now() + 3600e3); continue; }
      break;   // другая модель тут не поможет
    }
    throw fail(err);
  }

  async function listModels() {
    const r = await send('GET', '/models', null, 20000);
    if (r.status !== 200 || !r.json) throw fail(new GigaError(describe(r.status, r.json, r.text), r.status, 'api'));
    return (r.json.data || []).map(m => m && m.id).filter(Boolean);
  }

  return {
    kind: 'gigachat', label: 'GigaChat', history: 30,
    configured: () => !!cfg.key,
    chat, listModels, getToken, state,
    info: () => ({ provider: 'gigachat', scope: cfg.scope, models: cfg.models.slice(), slots: q.slots, waiting: q.waiting() })
  };
}

module.exports = { createGigaChat, makeQueue, cleanKey, SCOPES, SCOPE_NAME, GigaError };

// ---------- проверка ключа для «Настроить ИИ» ----------
// node gigachat.js check   — ключ приходит через stdin (в списке процессов его не видно).
// Пробует все виды доступа, печатает SCOPE=… и MODEL=… (в stdout), пояснения — в stderr.
if (require.main === module && process.argv[2] === 'check') {
  const say = s => process.stderr.write(s + '\n');
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { input += d; });
  process.stdin.on('end', async () => {
    const key = cleanKey(input);
    if (!key) { say('✖ Ключ пустой'); process.exit(1); }
    // пробуем все виды доступа; сетевые ошибки и «слишком много запросов» — повод пойти напрямую
    async function attempt(direct) {
      process.env.GIGACHAT_DIRECT = direct ? '1' : '';
      let err = '', viaNet = false;
      for (const scope of SCOPES) {
        const g = createGigaChat({ key, scope });
        try {
          try { await g.getToken(true); }
          catch (e) { if (e.status !== 429) throw e; await sleep(5000); await g.getToken(true); }   // частые попытки — подождём
        }
        catch (e) {
          err = e.message;
          if (e.code === 'net' || e.code === 'timeout' || e.status === 429 || e.status >= 500) { viaNet = true; break; }
          if (e.code === 'ca') break;
          continue;
        }
        say('✔ Ключ подошёл (' + SCOPE_NAME[scope] + ')');
        try {
          const r = await g.chat({ messages: [{ role: 'user', content: 'Ответь одним словом: привет' }], max_tokens: 20 }, { timeoutMs: 40000 });
          const t = String((r.choices[0].message || {}).content || '').replace(/\s+/g, ' ').slice(0, 60);
          say('✔ Модель ' + g.state.model + ' отвечает: ' + t);
          return { ok: true, scope, model: g.state.model };
        } catch (e) { return { ok: false, err: 'ключ подошёл, но модель не ответила: ' + e.message, viaNet: e.code === 'net' || e.code === 'timeout' }; }
      }
      return { ok: false, err: err || 'ключ не подошёл', viaNet };
    }
    let r = await attempt(false);
    let direct = false;
    if (!r.ok && r.viaNet && directAddress()) {
      say('… через VPN не вышло, пробую напрямую через домашний интернет');
      await sleep(3000);
      const r2 = await attempt(true);
      if (r2.ok || !r2.viaNet) { r = r2; direct = r2.ok; }
    }
    if (!r.ok) { say('✖ ' + r.err); process.exit(1); }
    process.stdout.write('SCOPE=' + r.scope + '\nMODEL=' + r.model + '\nDIRECT=' + (direct ? '1' : '') + '\n');
    process.exit(0);
  });
}

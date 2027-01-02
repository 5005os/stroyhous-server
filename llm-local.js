// ===== Своя модель на этом Mac (через Ollama) — для ИИ-помощника в чате =====
// Тот же интерфейс, что у gigachat.js: chat(body) принимает запрос в формате GigaChat
// (functions, function_call, role:'function') и отдаёт ответ в том же формате, а внутри
// разговаривает с Ollama (tools, tool_calls, role:'tool').
// Ollama слушает только этот компьютер (127.0.0.1:11434): переписка никуда не уходит.
'use strict';
const http = require('http');
const crypto = require('crypto');
const { GigaError, makeQueue } = require('./gigachat');

const DEFAULT_URL = 'http://127.0.0.1:11434';

function request(url, { method = 'GET', body = null, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new GigaError('неверный адрес модели', 0, 'url')); }
    if (u.protocol !== 'http:') return reject(new GigaError('адрес модели должен начинаться с http://', 0, 'url'));
    const buf = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      method, hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search,
      headers: Object.assign({ 'Accept': 'application/json' }, buf ? { 'Content-Type': 'application/json', 'Content-Length': buf.length } : {})
    }, res => {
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
    req.setTimeout(timeoutMs, () => req.destroy(new GigaError('модель не ответила вовремя', 0, 'timeout')));
    req.on('error', e => reject(e instanceof GigaError ? e : new GigaError('модель на этом Mac не запущена (' + (e.code || e.message) + ') — откройте «Настроить ИИ»', 0, 'net')));
    if (buf) req.write(buf);
    req.end();
  });
}

const THINK = /<think>[\s\S]*?<\/think>/gi;
// function_call: { name } — модель обязана заполнить эту функцию: просим у Ollama ответ строго
// по схеме её параметров (format) — небольшие модели так ошибаются гораздо реже
const forcedFn = body => body.function_call && typeof body.function_call === 'object' && body.function_call.name
  ? (body.functions || []).find(f => f.name === body.function_call.name) || null : null;
const TOOL_TAG = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/i;

function createLocalLLM(opt) {
  opt = opt || {};
  const env = process.env;
  const cfg = {
    url: String(opt.url || env.LOCAL_LLM_URL || DEFAULT_URL).replace(/\/+$/, ''),
    model: String(opt.model != null ? opt.model : (env.LOCAL_LLM_MODEL || '')).trim(),
    keepAlive: String(opt.keepAlive || env.LOCAL_LLM_KEEP_ALIVE || '24h'),   // держать модель в памяти: первый ответ без ожидания загрузки
    numCtx: Math.max(4096, Number(opt.numCtx || env.LOCAL_LLM_CTX) || 8192),
    minTimeoutMs: Number(opt.minTimeoutMs) || 240000                          // медленный Mac + загрузка модели
  };
  const state = { model: '', lastError: '', lastErrorAt: 0, lastOkAt: 0 };
  const fail = e => { state.lastError = e.message; state.lastErrorAt = Date.now(); return e; };
  // модель на одном компьютере думает над одним ответом за раз — остальные чаты ждут очереди
  const q = makeQueue(Math.max(1, Math.min(8, Number(opt.concurrency || env.LOCAL_LLM_CONCURRENCY) || 1)), Number(opt.queueWaitMs) || 180000);
  let caps = null;

  // что умеет модель: вызывать функции (обязательно) и «думать вслух» (выключаем — так быстрее)
  async function capabilities() {
    if (caps) return caps;
    const r = await request(cfg.url + '/api/show', { method: 'POST', body: { model: cfg.model }, timeoutMs: 20000 });
    if (r.status === 404) throw new GigaError(`модель ${cfg.model} не скачана — откройте «Настроить ИИ»`, 404, 'nomodel');
    if (r.status !== 200 || !r.json) throw new GigaError('Ollama ответила ошибкой ' + r.status, r.status, 'api');
    const list = Array.isArray(r.json.capabilities) ? r.json.capabilities : null;
    caps = { tools: list ? list.includes('tools') : true, thinking: list ? list.includes('thinking') : false };
    return caps;
  }

  function toOllama(body, c) {
    const messages = [];
    for (const m of body.messages || []) {
      if (m.role === 'function') {
        messages.push({ role: 'tool', tool_name: m.name, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) });
      } else if (m.role === 'assistant' && m.function_call) {
        messages.push({ role: 'assistant', content: m.content || '', tool_calls: [{ function: { name: m.function_call.name, arguments: m.function_call.arguments || {} } }] });
      } else {
        messages.push({ role: m.role, content: String(m.content == null ? '' : m.content) });
      }
    }
    const out = {
      model: cfg.model, messages, stream: false, keep_alive: cfg.keepAlive,
      options: { temperature: body.temperature != null ? body.temperature : 0.2, num_ctx: cfg.numCtx, num_predict: body.max_tokens || 700 }
    };
    const forced = forcedFn(body);
    const fns = forced || body.function_call === 'none' ? [] : (body.functions || []);
    if (fns.length) out.tools = fns.map(f => ({ type: 'function', function: { name: f.name, description: f.description || '', parameters: f.parameters || { type: 'object', properties: {} } } }));
    if (forced) out.format = forced.parameters && typeof forced.parameters === 'object' ? forced.parameters : { type: 'object' };
    if (c.thinking) out.think = false;
    return out;
  }

  function fromOllama(j, body) {
    const m = j.message || {};
    const names = new Set((body.functions || []).map(f => f.name));
    const forced = forcedFn(body);
    let call = null;
    const tc = !forced && Array.isArray(m.tool_calls) ? m.tool_calls.find(t => t && t.function && t.function.name) : null;
    if (tc) call = { name: String(tc.function.name), arguments: tc.function.arguments };
    let content = String(m.content || '').replace(THINK, '').trim();
    if (forced) {   // ответ — JSON с параметрами функции
      const s = content.replace(/^```(?:json)?\s*|\s*```$/g, '');
      let a = null;
      try { a = JSON.parse(s); } catch (e) { const mm = s.match(/\{[\s\S]*\}/); if (mm) { try { a = JSON.parse(mm[0]); } catch (e2) { a = null; } } }
      if (a && typeof a === 'object' && !Array.isArray(a)) call = { name: forced.name, arguments: a };
    }
    // бывает, что модель пишет вызов функции текстом — разбираем сами
    if (!call && !forced && body.function_call !== 'none') {
      const t = content.match(TOOL_TAG);
      const raw = t ? t[1] : (/^\{[\s\S]*"name"[\s\S]*\}$/.test(content) ? content : '');
      if (raw) {
        try {
          const o = JSON.parse(raw);
          if (o && names.has(o.name)) call = { name: o.name, arguments: o.arguments || o.parameters || {} };
        } catch (e) { /* не вызов */ }
      }
    }
    if (call && typeof call.arguments === 'string') { try { call.arguments = JSON.parse(call.arguments); } catch (e) { call.arguments = {}; } }
    const pt = j.prompt_eval_count || 0, ct = j.eval_count || 0;
    const usage = { prompt_tokens: pt, completion_tokens: ct, total_tokens: pt + ct };
    if (call) {
      return { model: j.model || cfg.model, usage, choices: [{ index: 0, finish_reason: 'function_call',
        message: { role: 'assistant', content: '', function_call: { name: call.name, arguments: call.arguments && typeof call.arguments === 'object' ? call.arguments : {} }, functions_state_id: crypto.randomUUID() } }] };
    }
    content = content.replace(/<\/?tool_call>/gi, '').trim();
    return { model: j.model || cfg.model, usage, choices: [{ index: 0, finish_reason: j.done_reason === 'length' ? 'length' : 'stop', message: { role: 'assistant', content } }] };
  }

  async function chat(body, { timeoutMs = 60000 } = {}) {
    if (!cfg.model) throw fail(new GigaError('своя модель не выбрана — откройте «Настроить ИИ»', 0, 'nokey'));
    let c;
    try { c = await capabilities(); } catch (e) { throw fail(e); }
    if (!c.tools) throw fail(new GigaError(`модель ${cfg.model} не умеет вызывать функции — нужна другая (откройте «Настроить ИИ»)`, 0, 'notools'));
    const payload = toOllama(body, c);
    await q.take();
    let r = null, err = null;
    try { r = await request(cfg.url + '/api/chat', { method: 'POST', body: payload, timeoutMs: Math.max(timeoutMs, cfg.minTimeoutMs) }); }
    catch (e) { err = e; }
    finally { q.free(); }
    if (err) { caps = null; throw fail(err); }
    if (r.status !== 200 || !r.json || !r.json.message) {
      if (r.status === 404) caps = null;
      const why = (r.json && r.json.error) || r.text || ('ошибка ' + r.status);
      throw fail(new GigaError('своя модель: ' + String(why).slice(0, 200), r.status, 'api'));
    }
    state.model = cfg.model; state.lastOkAt = Date.now(); state.lastError = '';
    return fromOllama(r.json, body);
  }

  async function listModels() {
    const r = await request(cfg.url + '/api/tags', { timeoutMs: 15000 });
    if (r.status !== 200 || !r.json) throw fail(new GigaError('Ollama ответила ошибкой ' + r.status, r.status, 'api'));
    return (r.json.models || []).map(m => m && m.name).filter(Boolean);
  }

  return {
    kind: 'local', label: 'своя модель ' + (cfg.model || '—'), history: 16,
    configured: () => !!cfg.model,
    chat, listModels, state,
    info: () => ({ provider: 'local', model: cfg.model, slots: q.slots, waiting: q.waiting() })
  };
}

module.exports = { createLocalLLM };

// ---------- проверка для «Настроить ИИ» ----------
// node llm-local.js check <модель> — Ollama запущена, модель есть, умеет вызывать функции,
// отвечает по-русски. Заодно загружает модель в память. Пояснения — в stderr, итог MODEL=… — в stdout.
if (require.main === module && process.argv[2] === 'check') {
  const say = s => process.stderr.write(s + '\n');
  const model = String(process.argv[3] || process.env.LOCAL_LLM_MODEL || '').trim();
  (async () => {
    if (!model) { say('✖ Не указана модель'); process.exit(1); }
    const llm = createLocalLLM({ model, minTimeoutMs: 600000 });
    const fn = [{ name: 'search_products', description: 'Найти товары в каталоге магазина стройматериалов. Возвращает названия и цены.', parameters: { type: 'object', properties: { query: { type: 'string', description: 'Что ищет клиент' } }, required: ['query'] } }];
    const t0 = Date.now();
    const sys = { role: 'system', content: 'Ты помощник магазина стройматериалов. Цены узнавай только через функцию search_products. Отвечай по-русски, коротко.' };
    const ask = { role: 'user', content: 'Сколько стоит цемент М500 50 кг?' };
    const r1 = await llm.chat({ messages: [sys, ask], functions: fn, function_call: 'auto', temperature: 0.1, max_tokens: 200 }, { timeoutMs: 600000 });
    const m1 = r1.choices[0].message;
    if (!m1.function_call || m1.function_call.name !== 'search_products') { say('✖ Модель не вызвала поиск товара — для магазина она не подойдёт. Ответ: ' + String(m1.content || '').slice(0, 120)); process.exit(1); }
    say(`✔ Модель вызывает функции (поиск: «${m1.function_call.arguments.query || ''}»)`);
    const res = { items: [{ id: 1, name: 'Цемент М500 Д0 50 кг', price: 520, unit: 'шт' }] };
    const r2 = await llm.chat({ messages: [sys, ask, { role: 'assistant', content: '', function_call: m1.function_call, functions_state_id: m1.functions_state_id }, { role: 'function', name: 'search_products', content: JSON.stringify(res) }], functions: fn, function_call: 'auto', temperature: 0.1, max_tokens: 200 }, { timeoutMs: 600000 });
    const text = String(r2.choices[0].message.content || '');
    if (!/520/.test(text)) { say('✖ Модель не назвала цену из каталога. Ответ: ' + text.slice(0, 160)); process.exit(1); }
    say(`✔ Ответ модели (${Math.round((Date.now() - t0) / 1000)} с): ${text.replace(/\s+/g, ' ').slice(0, 140)}`);
    process.stdout.write('MODEL=' + model + '\n');
  })().catch(e => { say('✖ ' + e.message); process.exit(1); });
}

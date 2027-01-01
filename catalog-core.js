// ===== Каталог: разбор описаний и группировка товаров =====
// Общий код для сервера (require) и сайта (<script src="catalog-core.js">).
// Копия этого файла лежит в репозитории магазина — меняйте обе одинаково.
//
// Описание товара в базе — один текст с разделами <b>Описание</b>,
// <b>Варианты и исполнения</b>, <b>Характеристики</b> и др. Здесь он
// разбирается на части, а товары одной серии (разные размеры, цвета,
// фасовки) собираются в группы, чтобы на сайте переключаться между ними.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CatalogCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const JUNK = [
    /^Сертификаты$/i,
    /^Техлист$/i,                       // подпись ссылки на файл, самой ссылки нет
    /^Внимание! Цвет, характеристики и комплектация товаров/i
  ];
  // характеристики, которые не показываем как выбор варианта, если есть другой
  const DEPENDENT = /^(Вес|Масса|Количество в упаковке|Площадь в упаковке|Объем в упаковке|Объём в упаковке)/i;

  // ---------- нормализация текста для поиска и сравнения ----------
  function norm(s) {
    return String(s || '').toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[x×*]/g, 'х')           // латинская x и знак умножения → русская х
      .replace(/(\d),(\d)/g, '$1.$2')   // 1,5 → 1.5
      .replace(/\s+/g, ' ')
      .trim();
  }

  function kv(lines) {
    const out = [], seen = {};
    for (const l of lines) {
      const m = l.replace(/^•\s*/, '').match(/^([^:]{1,60}):\s*(.+)$/);
      if (!m) continue;
      const k = m[1].trim(), v = m[2].trim();
      if (seen[k]) continue;
      seen[k] = 1;
      out.push([k, v]);
    }
    return out;
  }

  // ---------- разбор описания ----------
  // → { text: [{title, lines}], specs: [[ключ, значение]], vars: [[ключ, значение]] }
  function parseDescription(desc) {
    desc = String(desc || '').replace(/\r/g, '');
    const parts = [];
    const re = /<b>([^<]{1,80})<\/b>/g;
    let m, last = 0, title = 'Описание';
    while ((m = re.exec(desc))) {
      parts.push({ title, body: desc.slice(last, m.index) });
      title = m[1].trim();
      last = re.lastIndex;
    }
    parts.push({ title, body: desc.slice(last) });

    const res = { text: [], specs: [], vars: [] };
    for (const p of parts) {
      const lines = p.body.replace(/<[^>]*>/g, '').split('\n')
        .map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
        .filter(l => !JUNK.some(r => r.test(l.replace(/^•\s*/, ''))))
        .filter(l => norm(l.replace(/^•\s*/, '')) !== norm(p.title));   // строка повторяет заголовок раздела
      if (!lines.length) continue;
      if (/^Характеристики$/i.test(p.title)) res.specs.push(...kv(lines));
      else if (/^Варианты/i.test(p.title)) res.vars.push(...kv(lines));
      else {
        const prev = res.text.find(t => t.title === p.title);
        if (prev) prev.lines.push(...lines); else res.text.push({ title: p.title, lines });
      }
    }
    return res;
  }

  // ---------- единица, за которую указана цена ----------
  function detectUnit(name, text) {
    const n = norm(name);
    if (/\((м2|м²)\)/.test(n)) return 'м²';
    if (/\((м3|м³)\)/.test(n)) return 'м³';
    const all = norm(text.map(t => t.lines.join('\n')).join('\n'));
    const m = all.match(/цена указана за\s*1\s*(погонный метр|пог|метр|кг|шт|м2|м²|м3|м³|тонн|т\b)/);
    if (m) {
      const u = m[1];
      if (/пог|метр/.test(u)) return 'м';
      if (u === 'кг') return 'кг';
      if (/м2|м²/.test(u)) return 'м²';
      if (/м3|м³/.test(u)) return 'м³';
      if (/^т/.test(u)) return 'т';
    }
    return 'шт';
  }

  // ---------- «основа» названия: без размеров, фасовки и скобок ----------
  const UNITS = '(?:мм|см|м|мкм|кг|г|гр|л|мл|м2|м3|м²|м³|шт|т|в|вт|квт|а|мм2|кв\\.м)';
  const DIM_RE = new RegExp('(^|\\s)[\\d.]+(?:\\s*х\\s*[\\d.]+)+\\s*' + UNITS + '?\\.?(?=\\s|$)', 'g');
  const NUM_RE = new RegExp('(^|\\s)-?[\\d.]+\\s*' + UNITS + '?\\.?(?=\\s|$)', 'g');
  function stem(name) {
    let s = norm(name).replace(/\([^)]*\)/g, ' ').replace(/[,;]/g, ' ');
    for (let i = 0; i < 2; i++) s = s.replace(DIM_RE, ' ').replace(NUM_RE, ' ');
    return s.replace(/\s[-–]\s/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // ---------- полный разбор одного товара ----------
  function prepare(p) {
    const d = parseDescription(p.description);
    const images = (p.images || []).filter(u => u && String(u).trim());
    return {
      id: String(p.id),
      name: String(p.name || '').trim(),
      cats: (p.categories || []).slice(),
      price: Number(p.price) || 0,
      weight: Number(p.weight) || 0,
      stock: p.in_stock == null ? 0 : Number(p.in_stock),
      images,
      unit: detectUnit(p.name || '', d.text),
      text: d.text,
      specs: d.specs,
      vars: d.vars,
      created: p.created_at || null,
      _raw: String(p.description || '')
    };
  }

  // ---------- сборка каталога ----------
  // products — строки из базы. Возвращает { items, byId, alias, families }.
  // items — товары без архивных и без точных дублей (дубль = тот же товар
  // в другой папке каталога: у главного объединяются категории).
  function build(products) {
    const all = (products || []).map(prepare).filter(p => p.stock !== -1 && p.name);

    // 1) точные дубли → один товар
    const alias = {}, byKey = {}, items = [];
    for (const p of all) {
      const key = norm(p.name) + '|' + p.price + '|' + p._raw.length + '|' + p._raw.slice(0, 400);
      const main = byKey[key];
      if (main) {
        alias[p.id] = main.id;
        (main.alts = main.alts || []).push(p.id);
        for (const c of p.cats) if (!main.cats.includes(c)) main.cats.push(c);
        continue;
      }
      byKey[key] = p;
      items.push(p);
    }
    const byId = {};
    for (const p of items) byId[p.id] = p;

    // 2) группы: одна основная категория + одинаковая основа названия
    const groups = {};
    for (const p of items) {
      const k = (p.cats[0] || '') + '|' + stem(p.name);
      (groups[k] = groups[k] || []).push(p);
    }
    const families = {};
    let fid = 0;
    for (const k in groups) {
      const members = groups[k];
      if (members.length < 2) continue;
      const dims = familyDims(members);
      if (!dims.length) continue;
      const id = 'f' + (++fid);
      const labels = dims[0] === 'Вариант' ? nameDiffs(members) : null;
      families[id] = { id, dims, labels, members: sortMembers(members, dims, labels).map(m => m.id) };
      for (const m of members) m.family = id;
    }
    for (const p of items) delete p._raw;
    return { items, byId, alias, families };
  }

  function tidy(s) {
    s = String(s).replace(/\s+/g, ' ').replace(/^[-–,;\s]+|[-–,;\s]+$/g, '').trim();
    if ((s.match(/\(/g) || []).length !== (s.match(/\)/g) || []).length) s = s.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
    const inner = s.match(/^\(([^()]*)\)$/);
    return inner ? inner[1].trim() : s;
  }

  // порядок вариантов: по числам в значениях (8, 10, 12 мм), иначе по цене
  function numOf(v) {
    const m = norm(v).match(/-?[\d.]+/);
    return m ? parseFloat(m[0]) : NaN;
  }
  function sortMembers(members, dims, labels) {
    const val = (m, k) => k === 'Вариант' ? (labels && labels[m.id]) || m.name : valueOf(m, k) || '';
    return members.slice().sort((a, b) => {
      for (const k of dims) {
        const x = val(a, k), y = val(b, k);
        const nx = numOf(x), ny = numOf(y);
        if (!isNaN(nx) && !isNaN(ny) && nx !== ny) return nx - ny;
        if (x !== y) return x.localeCompare(y, 'ru');
      }
      return a.price - b.price;
    });
  }

  // значения характеристики у товара: сначала «Варианты», потом «Характеристики»
  function valueOf(p, key) {
    for (const [k, v] of p.vars) if (k === key) return v;
    for (const [k, v] of p.specs) if (k === key) return v;
    return null;
  }

  // По каким характеристикам различаются товары группы.
  // Берём самый короткий набор, который различает всех: сначала характеристики,
  // заполненные у всех товаров, и не «зависимые» (вес, количество в упаковке).
  // Если значения не видны в названиях (у профиля «10 мм» в названии, а в
  // характеристиках ширина 23), подписываем варианты тем, чем отличаются названия.
  function familyDims(members) {
    const keys = [];
    for (const m of members) for (const [k] of m.vars) if (!keys.includes(k)) keys.push(k);
    if (!keys.length) for (const m of members) for (const [k, v] of m.specs) if (!keys.includes(k) && v.length <= 40) keys.push(k);
    const info = keys.map((k, i) => {
      const vals = members.map(m => valueOf(m, k));
      return { k, i, complete: vals.every(v => v), dep: DEPENDENT.test(k), n: new Set(vals.map(v => v || '')).size };
    }).filter(x => x.n > 1);
    info.sort((a, b) => (b.complete - a.complete) || (a.dep - b.dep) || (a.i - b.i));
    let dims = [];
    for (const x of info) {
      dims.push(x.k);
      if (distinct(members, dims)) break;
    }
    if (dims.length && distinct(members, dims)) {
      // лишние (без которых всё равно различимо) убираем
      for (const k of dims.slice()) {
        const rest = dims.filter(d => d !== k);
        if (rest.length && distinct(members, rest)) dims = rest;
      }
      // восстановить исходный порядок характеристик
      dims.sort((a, b) => keys.indexOf(a) - keys.indexOf(b));
      if (dims.some(k => /^(Цвет|Оттенок)/i.test(k))) return dims.slice(0, 3);
      const labels = nameDiffs(members);
      const visible = members.filter(m => dims.some(k => inName(m, valueOf(m, k)))).length;
      if (labels && visible * 2 < members.length) return ['Вариант'];
      if (dims.every(k => members.every(m => valueOf(m, k)))) return dims.slice(0, 3);
      if (labels) return ['Вариант'];
      return dims.slice(0, 3);
    }
    return nameDiffs(members) ? ['Вариант'] : [];
  }
  function distinct(members, dims) {
    const seen = new Set();
    for (const m of members) {
      const sig = dims.map(k => valueOf(m, k) || '').join('\u0001');
      if (seen.has(sig)) return false;
      seen.add(sig);
    }
    return true;
  }
  // видно ли значение характеристики в названии товара
  function inName(m, v) {
    if (!v) return false;
    const n = ' ' + norm(m.name).replace(/[()]/g, ' ') + ' ';
    const num = norm(v).match(/^-?[\d.]+/);
    if (num) return new RegExp('(^|[^\\d.])' + num[0].replace(/\./g, '\\.') + '(?![\\d])').test(n);
    return n.includes(norm(v));
  }
  // чем отличаются названия: убираем общие слова в начале и в конце
  function nameDiffs(members) {
    const toks = members.map(m => m.name.replace(/\s+/g, ' ').trim().split(' '));
    const same = (a, b) => norm(a) === norm(b);
    let pre = 0, suf = 0;
    const minLen = Math.min(...toks.map(t => t.length));
    while (pre < minLen && toks.every(t => same(t[pre], toks[0][pre]))) pre++;
    while (suf < minLen - pre && toks.every(t => same(t[t.length - 1 - suf], toks[0][toks[0].length - 1 - suf]))) suf++;
    // единица после отличающейся части (… 2,7 л, … 5 кг) — добавляем к подписи
    const unitTok = suf > 0 ? toks[0][toks[0].length - suf] : '';
    const unit = /^(мм|см|м|мкм|кг|г|гр|л|мл|м2|м3|м²|м³|шт|т)[.,]?$/i.test(unitTok) ? ' ' + unitTok.replace(/[.,]$/, '') : '';
    let labels = toks.map(t => {
      const l = tidy(t.slice(pre, t.length - suf).join(' '));
      return /\d$/.test(l) ? l + unit : l;
    });
    // без скобок короче — если подписи всё ещё различаются
    const short = labels.map(l => tidy(l.replace(/\([^)]*\)/g, ' ')));
    if (short.every(Boolean) && new Set(short.map(norm)).size === short.length) labels = short;
    if (labels.some(l => !l || l.length > 40)) return null;
    if (new Set(labels.map(norm)).size !== labels.length) return null;
    const out = {};
    members.forEach((m, i) => { out[m.id] = labels[i]; });
    return out;
  }

  // карточка товара для сайта: разделы, характеристики, варианты
  function details(cat, id) {
    const p = cat.byId[cat.alias[id] || id];
    if (!p) return null;
    const out = {
      id: p.id, name: p.name, cats: p.cats, price: p.price, unit: p.unit,
      weight: p.weight, stock: p.stock, images: p.images,
      text: p.text, specs: p.specs, variants: null
    };
    const f = p.family && cat.families[p.family];
    if (f) {
      out.variants = {
        dims: f.dims,
        members: f.members.map(mid => {
          const m = cat.byId[mid];
          const values = {};
          for (const k of f.dims) values[k] = k === 'Вариант' ? ((f.labels && f.labels[m.id]) || m.name) : (valueOf(m, k) || '—');
          return { id: m.id, name: m.name, price: m.price, unit: m.unit, stock: m.stock, image: m.images[0] || '', values };
        })
      };
    }
    return out;
  }

  // похожие товары: та же категория, не из той же группы, ближе по цене
  function similar(cat, id, limit) {
    const p = cat.byId[cat.alias[id] || id];
    if (!p) return [];
    const c = p.cats[0] || '';
    const seenFam = new Set(p.family ? [p.family] : []);
    const list = cat.items
      .filter(x => x.id !== p.id && x.cats.includes(c) && x.price > 0)
      .sort((a, b) => Math.abs(Math.log((a.price || 1) / (p.price || 1))) - Math.abs(Math.log((b.price || 1) / (p.price || 1))));
    const out = [];
    for (const x of list) {
      if (x.family) { if (seenFam.has(x.family)) continue; seenFam.add(x.family); }
      out.push(x.id);
      if (out.length >= (limit || 12)) break;
    }
    return out;
  }

  // короткая запись товара для списка на сайте
  // family — id группы, frep — этот товар показывается карточкой группы в каталоге,
  // fsize — сколько вариантов, fdim — главная характеристика (Цвет, Толщина…),
  // fmin — самая низкая цена в группе
  function lite(cat, p) {
    const f = p.family && cat.families[p.family];
    const o = {
      id: p.id, name: p.name, cats: p.cats, price: p.price, unit: p.unit,
      weight: p.weight, stock: p.stock, image: p.images[0] || ''
    };
    if (p.alts) o.alt = p.alts;   // старые номера этого товара (дубли) — для корзин и ссылок
    if (f) {
      o.family = f.id;
      o.frep = f.members[0] === p.id;
      o.fsize = f.members.length;
      o.fdim = f.dims[0];
      o.fmin = Math.min(...f.members.map(id => cat.byId[id].price).filter(x => x > 0).concat([p.price || 0]).filter(x => x > 0)) || p.price;
    }
    return o;
  }

  return { norm, stem, parseDescription, detectUnit, prepare, build, details, similar, lite, valueOf };
});

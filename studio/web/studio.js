/* AI Вёрстка — помощник и файлы на сервере внутри программы вёрстки.
 *
 * Панель в браузере разговаривает с моделью через api/assistant.php, а действия
 * выполняет в самом редакторе через window.aiindesign (apps/designcraft-web/src/web/bridge.rs):
 * те же методы, что у десктопного канала управления (crates/ui-egui/src/control.rs).
 * Файлы хранятся на вашем сервере (api/files.php), у каждого пользователя свои.
 * Шрифты: метрически совместимые открытые шрифты из папки fonts/ и шрифты организации с сервера.
 *
 * Без сборщиков и зависимостей: один файл, подключается из index.html.
 */
(() => {
  'use strict';

  const CFG = Object.assign({
    api: 'api/assistant.php',
    files: 'api/files.php',
    fonts: 'fonts/manifest.json',
    homeUrl: '../',
    labels: 'studio/ru-labels.json',
    autosaveSeconds: 60,       // автосохранение на сервер файла, который там уже лежит (0 — выключить)
    maxSteps: 50,              // шагов подряд в «Сделай» по умолчанию (в панели: шестерёнка → 10…без ограничений)
    screenshotMax: 1280,       // длинная сторона снимка экрана для модели, px
    openOnStart: false,
    filesOnStart: true,
    aiMaxChars: 60000,         // сколько символов выделенного текста (не больше) отправлять для «ИИ у выделения»
  }, window.STUDIO_CONFIG || {});
  // Страница сборки лежит в b/<номер>/ (studio/build/versioned.sh); адреса из настроек — от папки приложения.
  const fromRoot = (p) => { try { return new URL(p, window.STUDIO_ROOT || document.baseURI).href; } catch { return p; } };
  CFG.api = fromRoot(CFG.api);
  CFG.files = CFG.files ? fromRoot(CFG.files) : CFG.files;
  // Домик ведёт в панель управления ('../' — прежнее значение из старых настроек).
  CFG.homeUrl = fromRoot(!CFG.homeUrl || CFG.homeUrl === '../' ? '/dashboard' : CFG.homeUrl);
  // Редактор сам читает адрес домика из настроек.
  window.STUDIO_CONFIG = Object.assign(window.STUDIO_CONFIG || {}, { homeUrl: CFG.homeUrl });

  const READ_TOOLS = new Set(['find_commands', 'get_state', 'read_text', 'frame_details', 'look_at_screen']);
  // Никогда: файлы (их делает панель), служебное и интерфейс, печать, сценарии, внешние связи, шрифты.
  const DENY = /^(app\.|ui\.|help\.|window\.|file\.|font\.|print\.|script|book\.|package\.|library\.|links\.(relink|update|embed)|edit\.(paste|copy|cut)\b)/i;
  // Только после подтверждения пользователя.
  const CONFIRM = /^(edit\.clear|layout\.pages\.delete|layout\.parents\.delete|layout\.alternate\.delete|style\.(paragraph|character|object|cell|table)\.delete|story\.setText|find\.change|text\.delete|object\.pathfinder|type\.createOutlines|layout\.removeOverrides)/i;
  const MM = 72 / 25.4;      // пунктов в миллиметре
  const mm = (pt) => (typeof pt === 'number' ? Math.round((pt / MM) * 10) / 10 : pt);

  // Редактор открывает ссылки через window.open. Кнопка «Все приложения» в его шапке ведёт на адрес-метку
  // (studio/build/prepare.py) — по нему уходим на главную; наружу, в интернет, программа не ходит.
  const HOME_MARK = 'https://studio.invalid/home';
  // Раньше редактор сам выбирал пики; единицы по умолчанию — миллиметры. Один раз, до запуска редактора.
  try {
    if (!localStorage.getItem('aiindesign.mm')) {
      const saved = localStorage.getItem('designcraft.prefs');
      if (saved) localStorage.setItem('designcraft.prefs', saved.replace(/"(horizontalUnits|verticalUnits)":"picas"/g, '"$1":"millimeters"'));
      localStorage.setItem('aiindesign.mm', '1');
    }
  } catch { /* приватный режим */ }
  const nativeOpen = window.open.bind(window);
  window.open = function (url, ...rest) {
    const u = String(url || '');
    if (/studio\.invalid\/bug|storytold\/[\w-]+\/issues/i.test(u)) { fbOpen('bug'); return null; }
    if (u.startsWith(HOME_MARK)) { location.href = (window.STUDIO_CONFIG && window.STUDIO_CONFIG.homeUrl) || '../'; return null; }
    if (/^(https?:)?\/\//i.test(u) && !u.startsWith(location.origin)) return null;
    return nativeOpen(url, ...rest);
  };

  // ------------------------------------------------------------------ мост к редактору
  const VC = () => window.aiindesign;
  const PC = {
    ready: () => !!(VC() && typeof VC().request === 'function'),
    async call(method, params) {
      if (!PC.ready()) throw new Error('Редактор ещё загружается');
      return VC().request(method, params ?? {});
    },
    exec(id, params) {
      const p = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
      return PC.call('engine.execute', { command: id, params: p });
    },
  };
  // Для своих скриптов и отладки из консоли: await aiindesignStudio.exec('layout.pages.insert', {count: 1})
  window.aiindesignStudio = { call: PC.call, exec: PC.exec };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const withTimeout = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(what + ': нет ответа'); })]);
  const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…[обрезано]' : s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem('aiindesign.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('aiindesign.' + k, JSON.stringify(v)); } catch { /* приватный режим */ } },
  };

  // ------------------------------------------------------------------ русские названия
  let L = { text: {}, id: {} };
  const labelsLoaded = fetch(CFG.labels).then((r) => (r.ok ? r.json() : L)).then((j) => { L = j; }).catch(() => {});
  function ru(label) {
    if (!label) return '';
    if (L.text[label]) return L.text[label];
    const bare = label.replace(/…$/, '');
    if (bare !== label && L.text[bare]) return L.text[bare] + '…';
    return label;
  }
  const menuOf = (c) => String(c.location || c.menu || '').split('›').map((x) => x.trim()).filter(Boolean);
  const ruName = (c) => L.id[c.id] || ru(c.label);
  const ruPath = (c) => [...menuOf(c).map(ru), ruName(c)].join(' › ');

  // ------------------------------------------------------------------ поиск команд
  let catalog = null;
  let catalogAt = 0;
  async function commands() {
    if (!catalog || Date.now() - catalogAt > 30000) {
      const r = await PC.call('engine.commands');
      catalog = Array.isArray(r) ? r : (r && Array.isArray(r.commands) ? r.commands : []);
      catalogAt = Date.now();
    }
    return catalog;
  }
  // Частые просьбы → слова, которыми такие команды называются.
  const SYN = [
    [/страниц/, 'page pages'], [/добав\S* страниц|нов\S* страниц/, 'insert pages'], [/удал\S* страниц/, 'delete pages'], [/разворот/, 'spread'],
    [/мастер|шаблон\S* страниц|родительск/, 'parent parents'], [/пол[яеи]\b|поля страниц/, 'margins columns'], [/колонк|столбц/, 'columns gutter'],
    [/размер страниц|формат|а4|а5|а3/, 'page size document setup'], [/вылет|обрез/, 'bleed slug document setup'], [/направляющ|сетк/, 'guides grid'],
    [/рамк|фрейм/, 'frame'], [/текстов\S* (рамк|фрейм|блок)/, 'text frame'], [/картин|изображен|рисун|фото/, 'place graphic image fit'], [/вписа|подогна/, 'fit fitting'],
    [/обтекан/, 'text wrap'], [/связ\S* (рамк|фрейм)|перетек|цепоч/, 'thread text frames'], [/переполн|не влез/, 'overset fit'],
    [/шрифт|гарнитур/, 'font character fontFamily'], [/кегль|размер шрифта/, 'size character'], [/интерлиньяж|межстроч/, 'leading character'],
    [/трекинг|разрядк|кернинг/, 'tracking kerning character'], [/выравн\S* текст|по центру|по ширине|по левому|по правому/, 'align paragraph'],
    [/отступ|красн\S* строк/, 'indent paragraph'], [/буквиц/, 'drop cap paragraph'], [/перенос/, 'hyphenation hyphenate'],
    [/стил\S* абзац|абзацн\S* стил/, 'paragraph style'], [/символьн\S* стил|стил\S* символ/, 'character style'], [/стил\S* объект/, 'object style'], [/стил/, 'style'],
    [/цвет|образец|образц/, 'swatch color fill'], [/заливк/, 'fill swatch'], [/обводк|контур|линия/, 'stroke'], [/прозрачн|непрозрачн/, 'opacity effects'],
    [/тен[ьи]/, 'drop shadow effects'], [/скругл|угл/, 'corner options'], [/выравн\S* объект|распредел/, 'align distribute'], [/групп/, 'group'],
    [/на передний|на задний|порядок/, 'arrange front back'], [/сло[йия]/, 'layer'], [/таблиц/, 'table'], [/список|маркир|нумерац/, 'bullets numbering list'],
    [/номер\S* страниц|колонтитул/, 'page number marker section numbering'], [/оглавлен|содержан/, 'table of contents toc'], [/сноск/, 'footnote'],
    [/найти/, 'find'], [/замен/, 'change find'], [/орфограф|правопис/, 'spelling'], [/qr/, 'qr code'], [/отмен/, 'undo'], [/масштаб/, 'zoom view'],
  ];
  const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
  async function findCommands(query) {
    const all = await commands();
    await labelsLoaded;
    const q = norm(query).trim();
    if (!q) return { results: [], hint: 'Пустой запрос' };
    const terms = new Set(q.split(/[^\p{L}\p{N}.]+/u).filter((t) => t.length > 1));
    for (const [re, words] of SYN) if (re.test(q)) words.split(' ').forEach((w) => terms.add(w));
    const scored = [];
    for (const c of all) {
      if (DENY.test(c.id)) continue;
      const name = norm(ruName(c));
      const en = norm(c.label);
      const path = norm(menuOf(c).map(ru).join(' ') + ' ' + menuOf(c).join(' '));
      const id = norm(c.id);
      let s = 0;
      if (name === q || en === q) s += 20;
      else if (name.includes(q) || en.includes(q)) s += 10;
      for (const t of terms) {
        if (name.includes(t)) s += name.startsWith(t) ? 7 : 5;
        if (en.includes(t)) s += en.startsWith(t) ? 6 : 4;
        if (id.includes(t)) s += 3;
        if (path.includes(t)) s += 1;
      }
      if (s > 0) scored.push([s + (c.params && c.params !== '{}' ? 1 : 0), c]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    const results = scored.slice(0, 10).map(([, c]) => ({
      id: c.id,
      name: ruName(c),
      menu: ruPath(c),
      shortcut: c.shortcut || undefined,
      params: c.params && c.params !== '{}' ? clip(String(c.params), 600) : undefined,
    }));
    return results.length ? { results } : { results: [], hint: 'Ничего не найдено. Попробуй другие слова, можно по-английски (например: frame, page, style, margins, swatch, columns).' };
  }

  // ------------------------------------------------------------------ состояние и снимок экрана
  // Байтовые смещения движка (UTF-8) ↔ строки JavaScript (UTF-16).
  const ENC = new TextEncoder();
  const DEC = new TextDecoder();
  const sliceBytes = (text, from, to) => DEC.decode(ENC.encode(String(text || '')).slice(from, to));
  const byteLen = (text) => ENC.encode(String(text || '')).length;
  // Рамка кратко: что это, где (мм от левого верхнего угла её страницы), какой текст.
  function itemSummary(it, page) {
    const b = Array.isArray(it.bounds) ? it.bounds : [0, 0, 0, 0];
    const x0 = page ? b[0] - page.bounds[0] : b[0];
    const o = { id: it.id, kind: it.kind, x: mm(x0), y: mm(b[1]), w: mm(b[2] - b[0]), h: mm(b[3] - b[1]) };
    if (it.name) o.name = it.name;
    if (it.story != null) o.story = it.story;
    if (it.fill) o.fill = it.fill;
    if (it.locked) o.locked = true;
    if (it.hidden) o.hidden = true;
    if (Array.isArray(it.children)) o.children = it.children.length;
    return o;
  }
  // Страница, на которой лежит рамка (по её центру по горизонтали).
  function pageOf(pages, it) {
    const b = it.bounds || [0, 0, 0, 0];
    const cx = (b[0] + b[2]) / 2;
    return pages.find((p) => cx >= p.bounds[0] && cx <= p.bounds[2]) || pages[0];
  }
  // Текущая публикация: имя, сохранена ли, страницы и рамки кратко, тексты, стили, выделение.
  async function snapshot() {
    const state = {};
    try {
      const d = await PC.call('document.inspect');
      state.title = d.title;
      state.unsaved = !!d.dirty;
      state.onServer = !!d.path && Files.isServer(d.path);
      state.pageCount = d.pageCount;
      if (d.settings) state.pageMm = { width: mm(d.settings.pageWidth), height: mm(d.settings.pageHeight), facing: !!d.settings.facingPages };
      const stories = new Map((d.stories || []).map((st) => [st.id, st]));
      const pages = [];
      state.pages = [];
      for (const sp of d.spreads || []) {
        for (const pg of sp.pages || []) pages.push({ ...pg, spread: sp.index });
        for (const pg of sp.pages || []) {
          const items = (sp.items || []).filter((it) => pageOf(sp.pages, it) === pg);
          state.pages.push({
            n: pg.index + 1, name: pg.name, spread: sp.index, parent: pg.parent || undefined,
            margins: pg.margins ? { top: mm(pg.margins.top), bottom: mm(pg.margins.bottom), inside: mm(pg.margins.inside), outside: mm(pg.margins.outside) } : undefined,
            columns: pg.columns > 1 ? pg.columns : undefined,
            items: items.slice(0, 30).map((it) => {
              const o = itemSummary(it, pg);
              const st = it.story != null ? stories.get(it.story) : null;
              if (st) { o.text = clip(String(st.preview || ''), 60); if (st.overset) o.overset = true; }
              return o;
            }),
          });
          if (state.pages.length >= 40) break;
        }
        if (state.pages.length >= 40) { state.more = `ещё страниц: ${d.pageCount - 40}`; break; }
      }
      state.paragraphStyles = (d.paragraphStyles || []).slice(0, 40);
      state.characterStyles = (d.characterStyles || []).slice(0, 30);
      state.swatches = (d.swatches || []).slice(0, 30);
      const sel = d.selection || {};
      if (sel.text) {
        state.textSelection = { story: sel.text.story, anchor: sel.text.anchor, focus: sel.text.focus };
        try {
          const st = await PC.exec('story.get', { story: sel.text.story });
          const [a, f] = [Math.min(sel.text.anchor, sel.text.focus), Math.max(sel.text.anchor, sel.text.focus)];
          if (f > a) state.textSelection.text = clip(sliceBytes(st.text, a, f), 300);
        } catch { /* не важно */ }
      }
      if (Array.isArray(sel.items) && sel.items.length) state.selectedItems = sel.items;
      if (d.tool) state.tool = d.tool;
    } catch (e) {
      state.note = 'Публикация не открыта (начальный экран). Можно создать новую: Файл › Создать › Документ.';
    }
    return state;
  }
  // Тексты публикации: все истории (или одна) целиком, с номерами абзацев.
  async function readText(storyId) {
    const d = await PC.call('document.inspect');
    const list = (d.stories || []).filter((st) => storyId == null || st.id === Number(storyId));
    if (storyId != null && !list.length) throw new Error(`Нет истории ${storyId}. Список — в get_state (story у текстовых рамок).`);
    const out = [];
    let size = 0;
    for (const st of list) {
      const full = await PC.exec('story.get', { story: st.id });
      const paras = String(full.text || '').split('\n');
      const head = `=== История ${st.id} (рамки ${(full.frames || []).join(', ')}${full.overset != null ? `; не помещается: ${full.oversetChars} симв.` : ''}) ===`;
      const body = paras.map((t, i) => `[${i}] ${t}`).join('\n');
      size += head.length + body.length;
      out.push(head + '\n' + body);
      if (size > 24000) { out.push('…дальше — read_text {story: N} для каждой истории'); break; }
    }
    return { stories: (d.stories || []).length, text: clip(out.join('\n\n'), 26000) };
  }
  // Одна рамка подробно: границы, обводка, заливка, текст её истории.
  async function frameDetails(id) {
    const d = await PC.call('document.inspect');
    for (const sp of d.spreads || []) {
      const it = (sp.items || []).find((x) => x.id === Number(id));
      if (!it) continue;
      const o = { ...itemSummary(it, pageOf(sp.pages, it)), spread: sp.index, page: (pageOf(sp.pages, it) || {}).index + 1, stroke: it.stroke, columns: it.columns };
      if (it.story != null) {
        const st = await PC.exec('story.get', { story: it.story });
        o.text = clip(String(st.text || ''), 4000);
        o.lines = st.lines;
        if (st.overset != null) o.oversetChars = st.oversetChars;
      }
      return o;
    }
    throw new Error(`Нет рамки ${id}. Список рамок — в get_state.`);
  }

  function downscale(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, CFG.screenshotMax / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * k));
        c.height = Math.max(1, Math.round(img.height * k));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.75).split(',')[1]);
      };
      img.onerror = () => reject(new Error('не удалось прочитать снимок'));
      img.src = src;
    });
  }
  async function screenshot() {
    if (!PC.ready()) return null;
    try {
      const r = await withTimeout(VC().screenshot(), 9000, 'снимок');
      const b64 = r && (r.png || r.pngBase64 || r.data);
      if (typeof b64 === 'string' && b64.length > 100) return await downscale('data:image/png;base64,' + b64);
    } catch { /* ниже */ }
    return null;
  }

  // ------------------------------------------------------------------ интерфейс
  const ICON = {
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>',
    spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>',
    bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>',
    hand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4l6 6-9 9H5v-6z"/><path d="M12.5 5.5l6 6"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    palette: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22a10 10 0 1 1 10-10c0 2.8-2.2 4-4 4h-2.2a2 2 0 0 0-1.4 3.4A1.6 1.6 0 0 1 12 22z"/><circle cx="7.5" cy="10.5" r="1.2"/><circle cx="12" cy="7.5" r="1.2"/><circle cx="16.5" cy="10.5" r="1.2"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>',
    // Мозг — контур из набора Tabler Icons (MIT), нарисованный градиентом #st-brain-grad.
    brain: '<svg class="st-brain-svg" viewBox="0 0 24 24" fill="none" stroke="url(#st-brain-grad)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 13a3.5 3.5 0 0 0 -3.5 3.5v1a3.5 3.5 0 0 0 7 0v-1.8"/><path d="M8.5 13a3.5 3.5 0 0 1 3.5 3.5v1a3.5 3.5 0 0 1 -7 0v-1.8"/><path d="M17.5 16a3.5 3.5 0 0 0 0 -7h-.5"/><path d="M19 9.3v-2.8a3.5 3.5 0 0 0 -7 0"/><path d="M6.5 16a3.5 3.5 0 0 1 0 -7h.5"/><path d="M5 9.3v-2.8a3.5 3.5 0 0 1 7 0v10"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    layout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>',
    bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3l-8 11h6l-1 7 8-11h-6z"/></svg>',
  };
  // Живой контур: мозг градиентом и три точки на орбите, пока помощник работает.
  const BRAIN = `${ICON.brain}<b class="st-orbit" aria-hidden="true"><i></i><i></i><i></i></b>`;

  const root = document.createElement('div');
  root.id = 'studio-root';
  root.dataset.theme = 'light';
  root.innerHTML = `
    <svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="st-brain-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8fa2ff"/><stop offset=".55" stop-color="#9b7cf0"/><stop offset="1" stop-color="#ff77c6"/></linearGradient></defs></svg>
    <div class="st-veil" aria-hidden="true"></div>
    <div class="st-drop" aria-hidden="true"><span>Отпустите, чтобы открыть в редакторе</span></div>
    <aside class="st-panel" aria-label="Помощник">
      <div class="st-top"><b>AI Вёрстка</b><button type="button" class="st-ver" data-ref="ver" hidden><i></i><span></span></button><button type="button" class="st-home" data-ref="homeBtn" title="В панель управления" aria-label="Домой, в панель управления"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8 1.9 11.6h2.9v8.2c0 .7.5 1.2 1.2 1.2h4v-6.2h4V21h4c.7 0 1.2-.5 1.2-1.2v-8.2h2.9z"/></svg></button></div>
      <header class="st-head">
        <div class="st-logo st-brain st-raised-sm" aria-hidden="true">${BRAIN}</div>
        <div class="st-title"><b>Помощник</b><small data-ref="sub">Загрузка редактора…</small></div>
        <button class="st-icon-btn" data-ref="galleryBtn" title="Быстрые задачи: страницы, рамки, колонки, экспорт…" aria-label="Быстрые задачи">${ICON.layout}</button>
        <button class="st-icon-btn" data-ref="filesBtn" title="Мои файлы (на сервере)" aria-label="Мои файлы">${ICON.folder}</button>
        <button class="st-icon-btn" data-ref="barBtn" title="Быстрая строка (Ctrl+Shift+Пробел)" aria-label="Быстрая строка">${ICON.bolt}</button>
        <div class="st-theme-wrap">
          <button class="st-icon-btn" data-ref="theme" title="Тема оформления" aria-label="Тема оформления" aria-haspopup="menu" aria-expanded="false">${ICON.palette}</button>
          <div class="st-theme-menu" data-ref="themeMenu" role="menu" hidden></div>
        </div>
        <button class="st-icon-btn" data-ref="hide" title="Свернуть панель" aria-label="Свернуть панель">${ICON.close}</button>
      </header>
      <div class="st-seg st-pressed" role="group" aria-label="Режим помощника">
        <button data-mode="advice" aria-pressed="true">${ICON.bulb}Совет</button>
        <button data-mode="act" aria-pressed="false">${ICON.hand}Сделай</button>
      </div>
      <div class="st-mode-hint" data-ref="hint"></div>
      <div class="st-log" data-ref="log" role="log" aria-live="polite"></div>
      <div class="st-composer">
        <div class="st-input st-pressed">
          <button class="st-icon-btn" data-ref="eye" aria-pressed="true" title="Показывать помощнику экран" aria-label="Показывать помощнику экран">${ICON.eye}</button>
          <textarea data-ref="input" rows="1" placeholder="Спросите или попросите…" aria-label="Сообщение помощнику"></textarea>
          <button class="st-send" data-ref="send" title="Отправить (Enter)" aria-label="Отправить">${ICON.send}</button>
        </div>
        <div class="st-foot"><span>Ctrl+Z — отменить</span><span class="st-agent-wrap"><button data-ref="agentBtn" title="Сколько шагов подряд делать и спрашивать ли перед удалением" aria-haspopup="menu" aria-expanded="false">${ICON.gear}Настройки</button><span class="st-theme-menu st-agent-menu" data-ref="agentMenu" role="menu" hidden></span></span><button data-ref="clear">Новый разговор</button></div>
      </div>
    </aside>
    <div class="st-files" data-ref="files" role="dialog" aria-modal="true" aria-label="Мои файлы" hidden>
      <div class="st-files-box">
        <header class="st-files-head">
          <b>Мои публикации</b><small data-ref="filesWho"></small>
          <button class="st-icon-btn" data-ref="filesClose" title="Закрыть (Esc)" aria-label="Закрыть">${ICON.x}</button>
        </header>
        <div class="st-files-tools">
          <input data-ref="filesSearch" type="search" placeholder="Поиск по имени" aria-label="Поиск по имени">
          <button class="st-mini" data-ref="filesNew">Новая публикация</button>
          <button class="st-mini" data-ref="filesUpload" title=".designcraft, .idml, .indd, .indt">С компьютера…</button>
        </div>
        <div class="st-files-list" data-ref="filesList"></div>
        <footer class="st-files-foot">
          <span data-ref="filesCurrent"></span>
          <button class="st-mini" data-ref="filesSaveAs">Сохранить как…</button>
          <button class="st-mini primary" data-ref="filesSave">Сохранить</button>
        </footer>
      </div>
    </div>
    <div class="st-files st-gallery" data-ref="gallery" role="dialog" aria-modal="true" aria-label="Быстрые задачи" hidden>
      <div class="st-files-box st-gallery-box">
        <header class="st-files-head">
          <b>Быстрые задачи</b>
          <small>В одно нажатие. Действуют на текущую страницу или на всю публикацию.</small>
          <button class="st-icon-btn" data-ref="galleryClose" title="Закрыть (Esc)" aria-label="Закрыть">${ICON.x}</button>
        </header>
        <div class="st-gpane"><div class="st-gtasks" data-ref="gTasks"></div></div>
      </div>
    </div>
    <div class="st-ask" data-ref="ask" role="dialog" aria-modal="true" hidden>
      <form class="st-ask-box">
        <b data-ref="askTitle"></b>
        <input data-ref="askInput" type="text" maxlength="120">
        <small data-ref="askNote"></small>
        <div class="st-row"><button type="button" class="st-mini" data-ref="askCancel">Отмена</button><button type="submit" class="st-mini primary" data-ref="askOk">OK</button></div>
      </form>
    </div>
    <button type="button" class="st-fab-home" data-ref="fabHome" title="В панель управления" aria-label="Домой, в панель управления"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8 1.9 11.6h2.9v8.2c0 .7.5 1.2 1.2 1.2h4v-6.2h4V21h4c.7 0 1.2-.5 1.2-1.2v-8.2h2.9z"/></svg></button>
    <button class="st-fab st-brain" data-ref="fab" title="Помощник" aria-label="Открыть помощника">${BRAIN}<span class="st-badge" aria-hidden="true"></span></button>
    <div class="st-bar" data-ref="bar" role="dialog" aria-label="Быстрая строка помощника">
      <div class="st-bar-answer" data-ref="barAnswer"></div>
      <div class="st-bar-row">
        <button class="st-bar-mode" data-ref="barMode" title="Режим: Совет или Сделай"></button>
        <input data-ref="barInput" type="text" placeholder="Что написать или поправить? Enter — отправить, Esc — закрыть" aria-label="Запрос помощнику">
        <button class="st-send" data-ref="barSend" aria-label="Отправить">${ICON.send}</button>
      </div>
    </div>`;
  const $ = (name) => root.querySelector(`[data-ref="${name}"]`);
  $('homeBtn').onclick = $('fabHome').onclick = () => { location.href = CFG.homeUrl; };
  const log = $('log');
  const input = $('input');

  // Клавиши, набранные в панели, не должны доходить до редактора (иначе «B» выберет кисть).
  for (const type of ['keydown', 'keyup', 'keypress', 'paste', 'copy', 'cut']) {
    root.addEventListener(type, (e) => e.stopPropagation());
  }
  // Окно с именем закрылось: клавиатура снова у редактора.
  function backToEditor() {
    setTimeout(() => {
      const a = document.activeElement;
      if (a && a !== document.body && !root.contains(a)) return;
      const c = [...document.querySelectorAll('canvas')].filter((x) => !root.contains(x)).sort((x, y) => y.clientWidth * y.clientHeight - x.clientWidth * x.clientHeight)[0];
      if (!c) return;
      if (c.tabIndex < 0 && !c.hasAttribute('tabindex')) c.tabIndex = 0;
      c.focus({ preventScroll: true });
    }, 0);
  }
  // Щелчок по редактору возвращает ему клавиатуру: иначе Delete, Ctrl+Z и горячие клавиши попадали в поле помощника.
  document.addEventListener('pointerdown', (e) => {
    const c = e.target;
    if (!(c instanceof HTMLCanvasElement) || root.contains(c) || !root.contains(document.activeElement)) return;
    document.activeElement.blur();
    if (c.tabIndex < 0 && !c.hasAttribute('tabindex')) c.tabIndex = 0;
    c.focus({ preventScroll: true });
  }, true);

  let mode = store.get('mode2', CFG.defaultMode === 'advice' ? 'advice' : 'act');
  let attachScreen = store.get('eye', true);
  let busy = false;
  let stopRequested = false;
  let convo = [];

  const HINTS = {
    advice: 'Объясняю и подсказываю, ничего не меняю в публикации.',
    act: 'Делаю сам: добавляю страницы и рамки, пишу и правлю текст, настраиваю стили, поля и колонки. Всё отменяется Ctrl+Z.',
  };
  // Модель видит всю переписку. Если раньше она писала «я в режиме Совет», то по инерции продолжает
  // так отвечать и после переключения. Поэтому смена режима отмечается прямо в разговоре,
  // а каждое сообщение пользователя несёт текущий режим.
  const MODE_NOTE = {
    act: '[Режим переключён на «Сделай». Теперь ты сам выполняешь просьбы инструментами (read_text, run_command, add_text_frame…). Всё, что ты раньше писал про режим «Совет», больше не действует.]',
    advice: '[Режим переключён на «Совет». Теперь только объясняй и подсказывай, ничего не меняй в публикации.]',
  };
  const MODE_TAG = {
    act: '[Режим сейчас: «Сделай» — выполни это сам, инструментами]',
    advice: '[Режим сейчас: «Совет» — объясни, как сделать, ничего не меняя]',
  };
  function setMode(m) {
    const next = m === 'act' ? 'act' : 'advice';
    if (next !== mode && convo.length) convo.push({ role: 'user', content: MODE_NOTE[next] });
    mode = next;
    store.set('mode2', mode);
    root.querySelectorAll('.st-seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    $('hint').textContent = HINTS[mode];
    const bm = root.querySelector('[data-ref="barMode"]');
    if (bm) bm.textContent = mode === 'act' ? 'Сделай' : 'Совет';
  }
  function setEye(on) {
    attachScreen = !!on;
    store.set('eye', attachScreen);
    $('eye').setAttribute('aria-pressed', String(attachScreen));
    $('eye').title = attachScreen ? 'Помощник видит экран' : 'Помощник не видит экран';
  }
  function setOpen(open) {
    root.classList.toggle('open', open);
    document.body.classList.toggle('studio-open', open);
    setTimeout(syncBackdrop, 60);
    setTimeout(syncBackdrop, 400);
    store.set('open', open);
    // eframe подхватывает новый размер canvas на следующем кадре
    window.dispatchEvent(new Event('resize'));
    if (open) { setTimeout(() => input.focus(), 200); root.classList.remove('has-hints'); }
  }
  function setBusy(on) {
    busy = on;
    root.classList.toggle('busy', on);
    $('send').innerHTML = on ? ICON.stop : ICON.send;
    $('send').title = on ? 'Остановить' : 'Отправить (Enter)';
  }
  function scroll() { log.scrollTop = log.scrollHeight; }

  function format(text) {
    // Строки списка «- …» / «* …» — с точкой; короткая строка, оканчивающаяся двоеточием, — заголовок.
    text = text.trim().split('\n').map((line) => {
      const li = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
      if (li) return '\u0001' + (/^\s*\d/.test(line) ? line.trim().match(/^\d+[.)]/)[0] + ' ' : '• ') + li[1] + '\u0002';
      const head = line.match(/^\s*(?:#{1,4}\s*)?\**([^*:]{2,60}):\**\s*$/);
      if (head) return '\u0003' + head[1] + ':\u0004';
      return line.replace(/^#{1,4}\s+/, '');
    }).join('\n').replace(/\u0002\n/g, '\u0002');  // пункт списка — блок: перенос после него лишний
    let h = esc(text);
    h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    h = h.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
    h = h.replace(/\((Ctrl|Shift|Alt|Cmd|⌘|⇧|⌥)([^)\n]{0,24})\)/g, '(<kbd>$1$2</kbd>)');
    // «Изображение › Коррекция › Кривые» — путь в меню
    // Сегменты — слова через одиночные пробелы: конечный пробел не должен «съедать» разделитель.
    const C = '[^\\s›«»"():.,!?;<>&]';
    const word = `${C}+`;
    const path = new RegExp(`([А-ЯЁA-Z]${C}*(?: ${word}){0,2}(?: › ${word}(?: ${word}){0,3}){1,4})`, 'g');
    h = h.replace(path, '<span class="st-path">$1</span>');
    h = h.replace(/\u0001/g, '<span class="st-li">').replace(/\u0002/g, '</span>')
      .replace(/\u0003/g, '<span class="st-h">').replace(/\u0004/g, '</span>');
    return h;
  }
  function add(el) { log.querySelector('.st-empty')?.remove(); log.appendChild(el); scroll(); return el; }
  function msg(cls, html) { const d = document.createElement('div'); d.className = 'st-msg ' + cls; d.innerHTML = html; return add(d); }
  function typing(on) {
    log.querySelector('.st-typing')?.remove();
    if (on) { const t = document.createElement('div'); t.className = 'st-typing st-raised-sm'; t.innerHTML = '<i></i><i></i><i></i>'; add(t); }
  }

  const ACTION_TEXT = {
    find_commands: (a) => ['Ищу команду', a.query],
    get_state: () => ['Смотрю публикацию', ''],
    read_text: (a) => ['Читаю текст', a.story != null ? 'история ' + a.story : 'все истории'],
    frame_details: (a) => ['Смотрю рамку', a.id != null ? String(a.id) : ''],
    add_text_frame: (a) => ['Добавляю текстовую рамку', a.page ? 'на странице ' + a.page : ''],
    look_at_screen: () => ['Смотрю на экран', ''],
    undo: (a) => ['Отменяю', `${a.steps || 1} шаг(а)`],
  };
  function card(name, args, label) {
    const d = document.createElement('div');
    const [title, detail] = label || (ACTION_TEXT[name] ? ACTION_TEXT[name](args) : [name, '']);
    d.className = 'st-act' + (READ_TOOLS.has(name) ? ' read' : '');
    d.innerHTML = `<span class="st-dot"></span><div class="st-act-text"><b>${esc(title)}</b>${detail ? `<small>${esc(detail)}</small>` : ''}</div>`;
    return add(d);
  }
  // Ошибки редактора приходят по-английски: человеку — словами, модели — как есть.
  function ruError(text) {
    const t = String(text || '');
    if (/no (active |open )?(document|drawing|workbook|presentation|project|session)|document (is )?not open/i.test(t)) return 'Сначала откройте файл';
    if (/no (active )?selection|nothing (is )?selected|needs a selection/i.test(t)) return 'Сначала нужно что-то выделить';
    if (/is disabled|not available|unavailable|cannot run now/i.test(t)) return 'Эта команда сейчас недоступна';
    if (/invalid param|missing param|unknown param|must be|expected/i.test(t) && !/[а-яё]/i.test(t)) return 'Не подошли настройки команды, пробую иначе';
    if (/unknown command|no such command|not found/i.test(t) && !/[а-яё]/i.test(t)) return 'Такой команды нет, ищу другую';
    return t;
  }
  function cardResult(d, ok, error, undoable) {
    if (!ok) {
      d.classList.add('fail');
      const s = d.querySelector('small') || d.querySelector('.st-act-text').appendChild(document.createElement('small'));
      s.textContent = ruError(error);
      s.title = String(error || '');
      return;
    }
    if (undoable) {
      const b = document.createElement('button');
      b.className = 'st-mini';
      b.textContent = 'Отменить';
      b.onclick = async () => {
        b.disabled = true;
        const steps = typeof undoable === 'number' ? undoable : 1;
        try { for (let i = 0; i < steps; i++) await PC.exec('edit.undo'); b.textContent = 'Отменено'; } catch (e) { b.textContent = 'Не вышло'; b.title = e.message; }
      };
      d.appendChild(b);
    }
  }
  // ------------------------------------------------------------------ настройки помощника
  // Сколько шагов подряд делать в «Сделай» (потом — кнопка «Продолжить») и спрашивать ли перед
  // удалением, закрытием, сбросом. Хранятся в этом браузере; меню — «Настройки» внизу панели.
  const STEP_CHOICES = [10, 30, 50, 100, 0]; // 0 — без ограничений
  const stepSetting = () => { const v = Number(store.get('agentSteps', CFG.maxSteps)); return Number.isFinite(v) && v >= 0 ? v : CFG.maxSteps; };
  const agentSteps = () => (stepSetting() > 0 ? stepSetting() : Infinity);
  const askBeforeRisky = () => store.get('agentConfirm', true) !== false;
  function renderAgentMenu() {
    const menu = $('agentMenu');
    if (!menu) return;
    const cur = stepSetting();
    menu.innerHTML = '<div class="st-menu-title">Шагов подряд в «Сделай»</div>'
      + STEP_CHOICES.map((n) => `<button role="menuitemradio" aria-checked="${n === cur}" data-steps="${n}">${n ? n : 'Без ограничений'}</button>`).join('')
      + '<hr><label class="st-menu-check"><input type="checkbox" data-k="agentConfirm"' + (askBeforeRisky() ? ' checked' : '') + '><span>Спрашивать перед удалением, закрытием и сбросом</span></label>'
      + '<label class="st-menu-check"><input type="checkbox" data-k="agentLook"' + (store.get('agentLook', true) ? ' checked' : '') + '><span>Смотреть на результат после каждой серии шагов (если включён «глаз»)</span></label>'
      + (typeof window.queryLocalFonts === 'function' ? '<button class="st-mini" data-fonts>Подключить шрифты моего компьютера</button>' : '');
    const fontsBtn = menu.querySelector('[data-fonts]');
    if (fontsBtn) fontsBtn.onclick = () => WebFonts.local().then(fontsChanged);
    menu.querySelectorAll('[data-steps]').forEach((b) => { b.onclick = () => { store.set('agentSteps', Number(b.dataset.steps)); renderAgentMenu(); }; });
    menu.querySelectorAll('input[data-k]').forEach((c) => { c.onchange = () => store.set(c.dataset.k, c.checked); });
  }
  function toggleAgentMenu(open) {
    const menu = $('agentMenu');
    if (!menu) return;
    const show = open == null ? menu.hidden : open;
    if (show) renderAgentMenu();
    menu.hidden = !show;
    $('agentBtn').setAttribute('aria-expanded', String(show));
  }
  function initAgentMenu() {
    const btn = $('agentBtn');
    if (!btn) return;
    btn.onclick = (e) => { e.stopPropagation(); toggleAgentMenu(); };
    document.addEventListener('pointerdown', (e) => {
      const menu = $('agentMenu');
      if (menu && !menu.hidden && !menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) toggleAgentMenu(false);
    }, true);
  }
  let allowAllThisTurn = false;
  let autoAllowNoted = false;
  function confirmAction(text) {
    if (!askBeforeRisky() || allowAllThisTurn) {
      if (!autoAllowNoted) {
        autoAllowNoted = true;
        msg('note', 'Необратимые действия выполняю без вопроса — так выбрано. Вернуть вопросы: «Настройки» внизу панели. Отменить шаг — Ctrl+Z.');
      }
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const d = document.createElement('div');
      d.className = 'st-confirm st-raised';
      d.innerHTML = `<p>${esc(text)}</p>`
        + '<label class="st-confirm-check"><input type="checkbox"> Больше не спрашивать (вернуть — «Настройки» внизу панели)</label>'
        + '<div class="st-row"><button class="st-mini danger" data-a="no">Не надо</button>'
        + '<button class="st-mini" data-a="all" title="Не спрашивать до конца этой просьбы">Разрешать всё в этой задаче</button>'
        + '<button class="st-mini" data-a="yes">Разрешить</button></div>';
      add(d);
      d.querySelectorAll('button').forEach((b) => {
        b.onclick = () => {
          const yes = b.dataset.a !== 'no';
          if (yes && d.querySelector('input').checked) store.set('agentConfirm', false);
          if (b.dataset.a === 'all') allowAllThisTurn = true;
          d.remove();
          resolve(yes);
        };
      });
    });
  }

  function showEmpty() {
    log.innerHTML = `<div class="st-empty">
      <h3>Чем помочь?</h3>
      <p>Спросите, где найти функцию в AI Вёрстка, или попросите сверстать, переписать или оформить страницы за вас.</p>
      <button class="st-mini primary st-start-tpl">Быстрые задачи</button>
      <div class="st-chips">
        <button class="st-chip" data-act="1">Сверстай листовку А4: заголовок, текст в две колонки, место под фото. Тема: </button>
        <button class="st-chip" data-act="1">Проверь орфографию во всех текстовых рамках и исправь ошибки</button>
        <button class="st-chip" data-act="1">Поставь поля 20 мм и две колонки с промежутком 5 мм на всех страницах</button>
        <button class="st-chip">Кратко перескажи публикацию</button>
        <button class="st-chip">Как связать текстовые рамки, чтобы текст перетекал?</button>
      </div></div>`;
    const st = log.querySelector('.st-start-tpl');
    if (st) st.onclick = () => Gallery.show(true);
    log.querySelectorAll('.st-chip').forEach((c) => {
      c.onclick = () => {
        if (c.dataset.act) setMode('act');
        input.value = c.textContent;
        if (/:\s*$/.test(c.textContent)) { autosize(); input.focus(); input.setSelectionRange(input.value.length, input.value.length); return; }
        send();
      };
    });
  }

  // ------------------------------------------------------------------ инструменты для модели
  async function commandById(id) {
    const c = (await commands()).find((x) => x.id === id);
    if (!c) throw new Error(`Нет команды «${id}». Найди нужную через find_commands.`);
    if (DENY.test(id)) throw new Error('Эту команду помощнику выполнять нельзя (файлы, интерфейс и служебное делает панель или сам пользователь).');
    return c;
  }
  const short = (v) => (v === undefined || v === null ? { ok: true } : { ok: true, result: v });
  const trimJson = (v, n) => JSON.parse(clip(JSON.stringify(v), n).replace(/…\[обрезано\]$/, '') || 'null');

  // Текстовая рамка на странице: координаты в мм от левого верхнего угла страницы, текст, стиль абзаца.
  async function addTextFrame(a) {
    const d = await PC.call('document.inspect');
    const pages = [];
    for (const sp of d.spreads || []) for (const pg of sp.pages || []) pages.push({ ...pg, spread: sp.index });
    if (!pages.length) throw new Error('В публикации нет страниц');
    const n = Math.max(1, Math.min(pages.length, parseInt(a.page, 10) || 1));
    const pg = pages[n - 1];
    const num = (v, dflt) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
    const m = pg.margins || { top: 36, bottom: 36, inside: 36, outside: 36 };
    const pw = pg.bounds[2] - pg.bounds[0], ph = pg.bounds[3] - pg.bounds[1];
    const left = Math.min(m.inside ?? 36, m.outside ?? 36);
    const x = num(a.x, mm(left)) * MM, y = num(a.y, mm(m.top ?? 36)) * MM;
    const w = num(a.width, mm(pw - 2 * left)) * MM, h = num(a.height, mm(ph / 3)) * MM;
    if (!(w > 1 && h > 1)) throw new Error('Ширина и высота рамки должны быть больше нуля (мм)');
    const rect = [pg.bounds[0] + x, y, pg.bounds[0] + x + w, y + h].map((v) => Math.round(v * 100) / 100);
    const p = { spread: pg.spread, rect, content: 'text' };
    if (a.text) p.text = String(a.text);
    const r = await PC.exec('frame.create', p);
    let steps = 1;
    const id = r && (r.id ?? (Array.isArray(r.ids) ? r.ids[0] : undefined));
    if (a.paragraphStyle && r && r.story != null) {
      try {
        await PC.exec('text.select', { story: r.story, anchor: 0, focus: byteLen(String(a.text || '')) });
        await PC.exec('style.paragraph.apply', { name: String(a.paragraphStyle) });
        steps++;
      } catch (e) { return { ok: true, id, story: r.story, steps, warning: 'Рамка создана, но стиль не применён: ' + e.message }; }
    }
    return { ok: true, id, story: r && r.story, steps };
  }

  async function runTool(name, args) {
    if (mode !== 'act' && !READ_TOOLS.has(name)) {
      return { ok: false, error: 'Сейчас режим «Совет»: действия выключены. Объясни пользователю, как сделать это самому, или предложи переключиться в «Сделай».' };
    }
    switch (name) {
      case 'find_commands': {
        const d = card(name, args);
        const r = await findCommands(String(args.query || ''));
        cardResult(d, true);
        return r;
      }
      case 'get_state': {
        card(name, args);
        return await snapshot();
      }
      case 'read_text': {
        const d = card(name, args);
        try { const r = await readText(args.story); cardResult(d, true); return r; } catch (e) { cardResult(d, false, e.message); return { ok: false, error: e.message }; }
      }
      case 'frame_details': {
        const d = card(name, args);
        try { const r = await frameDetails(args.id); cardResult(d, true); return short(trimJson(r, 6000)); } catch (e) { cardResult(d, false, e.message); return { ok: false, error: e.message }; }
      }
      case 'look_at_screen': {
        const d = card(name, args);
        const img = await screenshot();
        cardResult(d, !!img, 'Снимок не получился');
        return img ? { ok: true, note: 'Снимок приложен следующим сообщением.', __image: img } : { ok: false, error: 'Снимок экрана не получился' };
      }
      case 'run_command': {
        const c = await commandById(String(args.id || ''));
        if (CONFIRM.test(c.id) && !(await confirmAction(`Помощник хочет выполнить «${ruPath(c)}». Разрешить?`))) {
          card(name, args, ['Пропущено пользователем', ruPath(c)]).classList.add('fail');
          return { ok: false, error: 'Пользователь не разрешил это действие. Не повторяй его, спроси, как поступить.' };
        }
        const d = card(name, args, ['Выполняю', ruPath(c)]);
        root.classList.add('acting');
        try {
          const r = await PC.exec(c.id, args.params && typeof args.params === 'object' ? args.params : null);
          cardResult(d, true, '', !/^(select|selection\.|document\.(inspect|list|history)|story\.get|find\.(find|next)|text\.(select|place|move|exit|extend)|view\.|[a-z]+\.list\b)/.test(c.id) && !/\.list$/.test(c.id));
          return short(r && typeof r === 'object' ? trimJson(r, 3000) : r);
        } catch (e) {
          cardResult(d, false, e.message);
          return { ok: false, error: e.message, params_doc: c.params ? clip(String(c.params), 800) : undefined };
        } finally {
          root.classList.remove('acting');
        }
      }
      case 'add_text_frame': {
        const d = card(name, args);
        root.classList.add('acting');
        try { const r = await addTextFrame(args); cardResult(d, true, '', r.steps || true); delete r.steps; return r; }
        catch (e) { cardResult(d, false, e.message); return { ok: false, error: e.message }; }
        finally { root.classList.remove('acting'); }
      }
      case 'undo': {
        const n = Math.max(1, Math.min(20, parseInt(args.steps, 10) || 1));
        const d = card(name, { steps: n });
        try { for (let i = 0; i < n; i++) await PC.exec('edit.undo'); cardResult(d, true); return { ok: true }; } catch (e) { cardResult(d, false, e.message); return { ok: false, error: e.message }; }
      }
      default:
        return { ok: false, error: `Инструмента «${name}» нет. Доступны только: ${TOOL_NAMES.join(', ')}. Кликов по координатам нет: найди команду через find_commands и выполни её run_command.` };
    }
  }

  // Модель иногда пишет вызов инструмента текстом вместо tool_calls — подхватываем его.
  const TOOL_NAMES = ['find_commands', 'get_state', 'read_text', 'frame_details', 'look_at_screen', 'run_command', 'add_text_frame', 'undo'];
  function inlineCalls(text) {
    if (!text || !/[{[]/.test(text)) return [];
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return [];
    try {
      const o = JSON.parse(m[0]);
      const list = Array.isArray(o) ? o : [o];
      return list
        .filter((x) => x && TOOL_NAMES.includes(x.name))
        .map((x) => ({ function: { name: x.name, arguments: x.arguments || x.parameters || {} } }));
    } catch { return []; }
  }

  // ------------------------------------------------------------------ разговор с моделью
  // Память разговора. У модели ограниченный контекст (CTX токенов, сервер сообщает его при запуске);
  // если история не влезает, сервер модели молча отрезает её начало — вместе с задачей, и помощник
  // начинает ходить по кругу. Поэтому прошлые просьбы уходят сжато (просьба и итог, без шагов и
  // снимков), текущая — целиком; если и она не влезает, сначала сокращаются старые результаты шагов,
  // потом выпадают самые ранние шаги, но сама просьба остаётся всегда.
  let CTX = 32768;
  let turnStart = 0;
  const AUTO_STATE = /\n\n\[Состояние [^\]]*— автоматически\][\s\S]*$/;
  const AUTO_MSG = /^\[(Снимок экрана|Состояние|Подсказка панели)[^\]]*автоматически\]/;
  const plainText = (t) => String(t || '').replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '').replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/<?function=[\w.-]+>[\s\S]*?(<\/function>|$)/g, '').replace(/<\/?tool_call>/g, '').trim();
  const sizeOf = (m) => String(m.content || '').length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0) + (m.images ? m.images.length * 3500 : 0);
  function outgoing() {
    const start = Math.min(Math.max(0, turnStart), convo.length);
    const older = [];
    // Что сделано по прошлой просьбе, дописывается к следующему сообщению человека: свои слова модель повторяет
    // как образец, и вместо вызова инструмента начинала писать «[Сделано: …]».
    const journal = [];
    let carry = '';
    const closeJournal = () => { if (journal.length) carry = '[Журнал панели — автоматически. По прошлой просьбе выполнено: ' + clip(journal.join('; '), 900) + ']\n\n'; journal.length = 0; };
    for (const m of convo.slice(0, start)) {
      if (m.role === 'tool') continue;
      if (m.role === 'user') {
        if (AUTO_MSG.test(String(m.content || ''))) continue;
        closeJournal();
        older.push({ role: 'user', content: carry + clip(String(m.content || '').replace(AUTO_STATE, ''), 1500) });
        carry = '';
      } else if (m.role === 'assistant') {
        const text = plainText(m.content);
        const acts = (m.tool_calls || []).map(callBrief).filter(Boolean);
        if (acts.length) journal.push(...acts);
        const line = text ? clip(text, 1200) : '';
        if (!line) continue;
        const last = older[older.length - 1];
        if (last && last.role === 'assistant') last.content = squeeze(last.content + '\n' + line, 5000);
        else older.push({ role: 'assistant', content: line });
      }
    }
    closeJournal();
    const recent = older.slice(-16);
    while (recent.length && recent[0].role !== 'user') recent.shift();
    const now = convo.slice(start).map((m) => ({ ...m }));
    if (carry && now[0] && now[0].role === 'user') now[0].content = carry + now[0].content;
    const out = recent.concat(now);
    // Только последний снимок экрана: картинки тяжёлые.
    let images = 0;
    for (let i = out.length - 1; i >= 0; i--) {
      if (!out[i].images) continue;
      if (images >= 1) delete out[i].images; else images += out[i].images.length;
    }
    const budget = Math.max(12000, Math.round(CTX * 2.6) - 27500);
    let total = out.reduce((n, m) => n + sizeOf(m), 0);
    let task = out.length - (convo.length - start); // где в out начинается текущая просьба
    // 1) прошлые просьбы, начиная с самых старых
    while (total > budget && task > 0) {
      total -= sizeOf(out.shift());
      task--;
      while (task > 0 && out[0].role !== 'user') { total -= sizeOf(out.shift()); task--; }
    }
    // 2) старые результаты шагов и устаревшие состояния текущей просьбы
    for (let i = task + 1; total > budget && i < out.length - 6; i++) {
      const m = out[i];
      if ((m.role === 'tool' || AUTO_MSG.test(String(m.content || ''))) && String(m.content || '').length > 400) {
        total -= sizeOf(m);
        m.content = clip(String(m.content), 300);
        delete m.images;
        total += sizeOf(m);
      }
    }
    // 3) самые ранние шаги текущей просьбы (целыми группами: ответ модели и результаты его шагов)
    let dropped = 0;
    while (total > budget && out.length - (task + 1) > 8) {
      let end = task + 2;
      while (end < out.length - 8 && out[end].role !== 'assistant') end++;
      const removed = out.splice(task + 1, end - (task + 1));
      if (!removed.length) break;
      dropped += removed.length;
      total -= removed.reduce((n, m) => n + sizeOf(m), 0);
    }
    if (dropped) {
      out.splice(task + 1, 0, { role: 'user', content: `[Ранние шаги этой просьбы (${dropped} сообщ.) убраны, чтобы уместиться в память модели. Что уже сделано — смотри по последнему состоянию.]` });
      if (out[task + 2] && out[task + 2].role === 'tool') out.splice(task + 2, 0, { role: 'assistant', content: '[продолжаю]' });
    }
    return out;
  }

  // Запрос к серверу помощника. Если сервер не принимает запрос со снимком экрана (nginx по
  // умолчанию берёт не больше 1 МБ и при большем просто обрывает соединение — браузер пишет
  // «Failed to fetch»), запрос повторяется без снимка, и дальше снимки не отправляются.
  const BODY_LIMIT = 900 * 1024;
  let imagesBlocked = false;
  const withoutImages = (payload) => ({ ...payload, messages: payload.messages.map((m) => { const { images, ...rest } = m; void images; return rest; }) });
  const hasImages = (payload) => payload.messages.some((m) => m.images && m.images.length);
  function tellImagesBlocked() {
    if (imagesBlocked) return;
    imagesBlocked = true;
    msg('note', 'Сервер не принял запрос со снимком экрана, поэтому помощник отвечает без него. ' +
      'Чтобы он видел экран, добавьте в nginx для api/assistant.php строку <code>client_max_body_size 20m;</code> (готовый блок — в nginx.conf.example).');
  }
  async function explainNoAnswer(seconds) {
    try {
      const r = await fetch(CFG.api, { credentials: 'same-origin', cache: 'no-store' });
      if (r.ok) {
        const when = seconds >= 1 ? ` через ${Math.round(seconds)} с` : ' сразу';
        const why = seconds >= 45
          ? 'Похоже, сервер не дождался модели: для api/assistant.php нужна строка fastcgi_read_timeout 200s; (и такой же таймаут у прокси перед сервером, если он есть).'
          : 'Обычно так бывает, когда запрос больше, чем разрешает сервер (client_max_body_size 20m; для api/assistant.php), или его блокирует защита сервера.';
        return `Сервер оборвал соединение${when} и ничего не ответил, хотя сам помощник доступен. ${why} Готовый блок — в nginx.conf.example.`;
      }
      return `Сервер помощника ответил «${r.status}». Проверьте, что PHP обрабатывает файлы в папке api/.`;
    } catch {
      return 'Нет связи с сервером помощника: страница не может достучаться до api/assistant.php. Проверьте подключение и обновите страницу.';
    }
  }
  async function postApi(payload) {
    const post = (p) => fetch(CFG.api, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
    if (imagesBlocked && hasImages(payload)) payload = withoutImages(payload);
    if (hasImages(payload) && JSON.stringify(payload).length > BODY_LIMIT) payload = withoutImages(payload);
    let r;
    const t0 = performance.now();
    const took = () => (performance.now() - t0) / 1000;
    try {
      r = await post(payload);
    } catch (e) {
      console.warn('AI Вёрстка: запрос к помощнику оборвался', e);
      if (!hasImages(payload)) throw new Error(await explainNoAnswer(took()));
      try { r = await post(withoutImages(payload)); } catch { throw new Error(await explainNoAnswer(took())); }
      tellImagesBlocked();
      return r;
    }
    if (r.status === 413 && hasImages(payload)) {
      r = await post(withoutImages(payload));
      tellImagesBlocked();
    }
    return r;
  }
  async function readAnswer(r) {
    let j;
    try { j = await r.json(); } catch {
      if (r.status === 413) throw new Error('Сервер не принял такой большой запрос (413). Нужна строка client_max_body_size 20m; в nginx — см. nginx.conf.example.');
      if (r.status === 502 || r.status === 504) throw new Error(`Сервер не дождался ответа модели (${r.status}). Нужна строка fastcgi_read_timeout 200s; в nginx — см. nginx.conf.example.`);
      throw new Error(`Сервер помощника ответил не JSON (HTTP ${r.status}). Проверьте, что PHP работает в папке api/.`);
    }
    return j;
  }
  // Шлюз модели не передаёт инструменты штатно (вызовы приходят текстом) — запоминаем это.
  // Только на время этой страницы: один случайный вызов текстом не должен навсегда менять способ общения.
  let textTools = false;
  async function ask() {
    const r = await postApi({ mode, messages: outgoing(), textTools });
    const j = await readAnswer(r);
    if (j && j.ok && j.textTools) textTools = true;
    if (!j.ok) {
      const e = new Error(j.error || 'Ошибка помощника');
      e.noVision = !!j.noVision;
      throw e;
    }
    return j;
  }

  async function send(fromBar) {
    if (busy) { stopRequested = true; return; }
    const field = typeof fromBar === 'string' ? null : input;
    const text = (typeof fromBar === 'string' ? fromBar : input.value).trim();
    if (!text) return;
    if (field) { field.value = ''; autosize(); }
    setBusy(true);
    stopRequested = false;
    allowAllThisTurn = false;
    autoAllowNoted = false;
    const resume = mode === 'act' && convo.length > turnStart && turnEnd !== '' && turnEnd !== 'done' && text.length < 90 && CONTINUE_RE.test(text);
    const unfinished = !resume && convo.length > 0 && turnEnd !== '' && turnEnd !== 'done';
    if (!resume) seen = new Map();
    msg('user', esc(text));
    try {
      let state = null;
      let image = null;
      if (PC.ready()) {
        state = await snapshot().catch((e) => ({ error: e.message }));
        if (attachScreen) image = await screenshot();
      }
      if (!resume) turnStart = convo.length;
      convo.push({
        role: 'user',
        content: MODE_TAG[mode] + '\n' + text + (resume ? RESUME_NOTE : unfinished ? UNFINISHED_NOTE : '') + '\n\n[Состояние редактора — автоматически]\n' + clip(JSON.stringify(state ?? { note: 'Редактор ещё загружается' }), 4000),
        ...(image ? { images: [image] } : {}),
      });
      await runSteps();
    } catch (e) {
      turnFailed(e);
    } finally {
      turnDone();
    }
  }
  // Продолжить ту же просьбу после остановки по числу шагов (без нового сообщения).
  async function continueTurn() {
    if (busy) return;
    setBusy(true);
    stopRequested = false;
    try { await runSteps(); } catch (e) { turnFailed(e); } finally { turnDone(); }
  }
  function turnFailed(e) {
    typing(false);
    if (e.noVision) setEye(false);
    const [text, more] = String(e.message || e).split('\n\nПодробности: ');
    msg('err', esc(text) + (more ? `<details><summary>Подробности для разработчика</summary><div>${esc(more)}</div></details>` : ''));
  }
  function turnDone() {
    typing(false);
    setBusy(false);
    root.classList.remove('acting');
    updateBarAnswer();
  }
  // Повторы считаются за всю просьбу, в том числе после «Продолжить».
  let seen = new Map();
  // Чем закончилась последняя просьба: '' — её не было, 'done' — модель закончила сама, 'limit' — кончились шаги,
  // 'stopped' — остановил человек, 'open' — оборвалась ошибкой. После всего, кроме 'done', «продолжи» — это
  // та же просьба: модель должна видеть свои прошлые шаги, иначе она начинает заново поверх сделанного.
  let turnEnd = '';
  const CONTINUE_RE = /^\s*(ну[ ,]+)?(да[ ,]+)?(продолж|дальше|далее|ещ[её]\b|доделай|доделывай|закончи|заверши|давай|continue|go on|keep going)/i;
  const RESUME_NOTE = '\n\n[Это продолжение той же просьбы: её начало и твои шаги — выше. Всё сделанное уже в документе (состояние ниже). '
    + 'Не начинай заново и не повторяй сделанное: сверь состояние с просьбой и выполни только то, что осталось.]';
  const UNFINISHED_NOTE = '\n\n[Прошлая просьба была прервана на полпути. Всё, что ты успел сделать, осталось в документе — оно в состоянии ниже. '
    + 'Если новая просьба с ней связана, продолжай с того, что есть; уже сделанное заново не создавай.]';
  const callBrief = (c) => {
    const f = (c && c.function) || {};
    if (!f.name || READ_TOOLS.has(f.name)) return '';
    let a = f.arguments;
    if (typeof a === 'string') { try { a = JSON.parse(a || '{}'); } catch { a = {}; } }
    const args = clip(JSON.stringify(a || {}), 170);
    return f.name === 'run_command' ? args : f.name + ' ' + args;
  };
  const squeeze = (t, max) => (t.length > max ? t.slice(0, Math.round(max * 0.25)) + '\n…[часть шагов опущена]…\n' + t.slice(-Math.round(max * 0.7)) : t);
  // Последние ответы модели как есть — прикладываются к сообщению об ошибке, чтобы было видно, что пошло не так.
  const agentTrace = [];
  const noteTrace = (j, calls) => {
    agentTrace.push({ t: new Date().toISOString().slice(11, 19), finish: j.finish || '', ...(j.broken ? { broken: true } : {}), ...(j.debug ? { debug: clip(String(j.debug), 600) } : {}), text: clip(String(j.rawText || (j.message || {}).content || ''), 700), calls: calls.map((c) => clip(((c.function || {}).name || '') + ' ' + JSON.stringify((c.function || {}).arguments || {}), 300)) });
    if (agentTrace.length > 12) agentTrace.shift();
  };
  // Модель иногда вместо действия пишет человеку «код» или только обещает сделать. Возвращает, что ей ответить.
  const ASKED_CODE = /код|скрипт|json|python|питон|макрос|script|html|css|svg|sql|vba|формул|lisp|лисп|выражени/i;
  const NUDGE = '[Подсказка панели — автоматически] ';
  const turnAsk = () => String((convo[turnStart] || {}).content || '').replace(AUTO_STATE, '');
  const looksCode = (t) => /```[\s\S]*?(```|$)/.test(t) || /^\s*[[{][\s\S]*"[\w.-]+"\s*:/m.test(t);
  function nudgeFor(j, content) {
    if (!content && j.finish !== 'length' && !j.broken) return NUDGE + 'Ответ пришёл пустым: ни вызова инструмента, ни текста. Выполни просьбу: вызови нужный инструмент; если всё уже сделано — напиши итог одной фразой.';
    if (j.finish === 'length') return NUDGE + 'Твой ответ не поместился и оборвался. Раздели работу на части: один короткий вызов инструмента за раз, без длинных списков и пояснений.';
    if (j.broken) return NUDGE + 'Вызов инструмента написан с ошибкой и не выполнен. Вызови его ещё раз штатно: одно имя инструмента и правильные параметры, без пояснений вокруг.';
    if (content && !/[а-яё]/i.test(content) && /[а-яё]/i.test(turnAsk())) return NUDGE + 'Пользователь этого не поймёт. Если собирался вызвать инструмент — вызови его штатно; если задача выполнена — напиши итог одной фразой по-русски.';
    if (mode === 'act' && looksCode(content) && !ASKED_CODE.test(turnAsk())) return NUDGE + 'Пользователь не просил код и не сможет им воспользоваться. Сделай это сам инструментами (run_command) или, если задача уже выполнена, заверши одной фразой без кода.';
    return '';
  }
  // «Сейчас добавлю лучи…» — и ни одного вызова: обещание без дела.
  const promised = (t) => mode === 'act' && !/\?\s*$/.test(t) && /(^|[.!\n]\s*)(сейчас|теперь|далее|затем|приступаю|начинаю|начн[уё]|продолжаю|продолжу|перехожу|добавляю|добавлю|создаю|создам|рисую|нарисую|делаю|сделаю|исправляю|исправлю|выполняю|выполню)(?![а-яё])[^.!?\n]*[.…:!]*\s*$/i.test(t);

  async function runSteps() {
    const limit = agentSteps();
    let nudges = 0;
    let promiseNudged = false;
    turnEnd = 'open';
    for (let step = 0; ; step++) {
      if (stopRequested) { turnEnd = 'stopped'; msg('bot', 'Остановлено.'); break; }
      if (step >= limit) {
        turnEnd = 'limit';
        const d = msg('note', `Сделал ${limit} шагов подряд и остановился (так задано: «Настройки» внизу панели). Нажмите кнопку или напишите «продолжи» — продолжу с этого места. `);
        const b = document.createElement('button');
        b.className = 'st-mini';
        b.textContent = 'Продолжить';
        b.onclick = () => { b.disabled = true; continueTurn(); };
        d.appendChild(b);
        break;
      }
      typing(true);
      const j = await ask();
      typing(false);
        const m = j.message || {};
        let calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
        let content = (m.content || '').replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '').replace(/<think>[\s\S]*?<\/think>/g, '')
          .replace(/<?function=[\w.-]+>[\s\S]*?(<\/function>|$)/g, '').replace(/<\/?tool_call>/g, '').trim();
        if (!calls.length) {
          calls = inlineCalls(content);
          if (calls.length) content = content.replace(/\{[\s\S]*\}/, '').trim();
        }
        content = content.replace(/\[(?:Сделано|Смотрел|Журнал панели)[^\]\n]*(?:\]|$)/gm, '').trim();
        noteTrace(j, calls);
        if (calls.length) nudges = 0;
        else {
          const hint = nudgeFor(j, content);
          if (hint) {
            nudges += 1;
            // Непонятный ответ человеку не показываем: он не для него.
            if (nudges <= 3) {
              convo.push({ role: 'assistant', content: clip(m.content || '', 1200) });
              convo.push({ role: 'user', content: hint });
              continue;
            }
            const d = msg('note', 'Модель несколько раз ответила непонятными командами вместо действия, поэтому я остановился. Всё сделанное осталось в документе. ');
            const b = document.createElement('button');
            b.className = 'st-mini';
            b.textContent = 'Попробовать ещё раз';
            b.onclick = () => { b.disabled = true; continueTurn(); };
            d.appendChild(b);
            break;
          }
          if (content && !promiseNudged && promised(content)) {
            promiseNudged = true;
            msg('bot', format(content));
            convo.push({ role: 'assistant', content: m.content || '' });
            convo.push({ role: 'user', content: NUDGE + 'Ты написал, что сделаешь, но инструмент не вызвал. Вызови его сейчас. Если всё уже готово — заверши одной фразой.' });
            continue;
          }
        }
        // «Сделай», а модель всё равно ответила как в «Совете» — одна попытка её поправить.
        if (mode === 'act' && !calls.length && step === 0 && /режим\S*\s*«?Совет/i.test(content)) {
          convo.push({ role: 'assistant', content: m.content || '' });
          convo.push({ role: 'user', content: MODE_NOTE.act + ' Выполни просьбу сейчас.' });
          continue;
        }
        convo.push({ role: 'assistant', content: m.content || '', ...(calls.length ? { tool_calls: calls } : {}) });
        if (content) msg('bot', format(content));
        if (!calls.length) { turnEnd = 'done'; break; }
        let pendingImage = null;
        let acted = false;
        for (const c of calls) {
          if (stopRequested) break;
          const fname = c.function && c.function.name;
          let a = (c.function && c.function.arguments) || {};
          if (typeof a === 'string') { try { a = JSON.parse(a || '{}'); } catch { a = {}; } }
          if (a && Array.isArray(a.params) && !a.params.length) a.params = {};
          const sig = fname + ' ' + JSON.stringify(a || {});
          const times = (seen.get(sig) || 0) + 1;
          seen.set(sig, times);
          let result;
          try { result = await runTool(fname, a || {}); } catch (e) { result = { ok: false, error: e.message || String(e) }; }
          if (result && result.__image) { pendingImage = result.__image; delete result.__image; }
          const reading = READ_TOOLS.has(fname);
          if (!reading) acted = true;
          // Одно и то же действие по кругу — подсказываем модели остановиться и проверить результат.
          if (times >= (reading ? 4 : 3)) {
            const warning = `Ты уже ${times} раз(а) вызывал ${fname} с теми же параметрами. Не повторяй. `
              + (reading ? 'Всё нужное уже получено — действуй или заверши ответ.' : 'Проверь результат (get_state или look_at_screen) и переходи к следующей части задачи; если задача выполнена — заверши её коротким итогом.');
            result = (result && typeof result === 'object' && !Array.isArray(result)) ? { ...result, warning } : { result, warning };
          }
          convo.push({ role: 'tool', tool_name: fname, content: clip(JSON.stringify(result ?? { ok: true }), 6000) });
        }
        // После действий — свежее состояние документа (и снимок, если помощнику можно смотреть
        // на экран): модель видит, что уже сделано, и не рисует одно и то же заново.
        if (acted && !stopRequested && PC.ready()) {
          const st = await snapshot().catch(() => null);
          if (!pendingImage && attachScreen && store.get('agentLook', true)) pendingImage = await screenshot().catch(() => null);
          convo.push({
            role: 'user',
            content: '[Состояние после этих шагов — автоматически]\n' + clip(JSON.stringify(st ?? {}), 3500) + (pendingImage ? '\n(снимок экрана приложен)' : ''),
            ...(pendingImage ? { images: [pendingImage] } : {}),
          });
        } else if (pendingImage) {
          convo.push({ role: 'user', content: '[Снимок экрана после действий — прислан автоматически]', images: [pendingImage] });
        }
    }
  }

  // ------------------------------------------------------------------ быстрая строка
  // Ctrl+Shift+Пробел: поле внизу над холстом. Ответ всплывает над ним; вся история — в панели.
  const bar = $('bar');
  const barInput = $('barInput');
  const barAnswer = $('barAnswer');
  function setBar(open) {
    root.classList.toggle('bar-open', open);
    if (open) { setTimeout(() => barInput.focus(), 30); updateBarAnswer(); }
  }
  function updateBarAnswer() {
    if (!root.classList.contains('bar-open')) return;
    if (busy) { barAnswer.innerHTML = '<div class="st-typing"><i></i><i></i><i></i></div>'; barAnswer.hidden = false; return; }
    const last = [...log.querySelectorAll('.st-msg.bot, .st-msg.err')].pop();
    if (!last || !barSent) { barAnswer.hidden = true; return; }
    barAnswer.hidden = false;
    barAnswer.innerHTML = `<div class="st-bar-text ${last.classList.contains('err') ? 'err' : ''}">${last.innerHTML}</div><button class="st-link" data-a="panel">Открыть в панели</button>`;
    barAnswer.querySelector('[data-a="panel"]').onclick = () => { setBar(false); setOpen(true); };
  }
  let barSent = false;
  async function sendFromBar() {
    const text = barInput.value.trim();
    if (!text || busy) return;
    barInput.value = '';
    barSent = true;
    const done = send(text);
    updateBarAnswer();
    await done;
    updateBarAnswer();
  }
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && e.shiftKey && (e.ctrlKey || e.metaKey) && !e.altKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      setBar(!root.classList.contains('bar-open'));
    }
  }, true);

  // ------------------------------------------------------------------ сообщения и перетаскивание
  function setBadge(on) { root.classList.toggle('has-hints', on); }
  function toast(text, error) {
    let t = root.querySelector('.st-toast');
    if (!t) { t = document.createElement('div'); t.className = 'st-toast'; root.appendChild(t); }
    t.textContent = text;
    t.classList.toggle('err', !!error);
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 3200);
  }

  // Файлы, брошенные на страницу, редактор принимает сам. Брошенные на панель помощника или край
  // страницы браузер открыл бы вместо редактора — передаём их редактору.
  const isFileDrag = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  let dropHideTimer = 0;
  function showDrop(on) {
    root.classList.toggle('dropping', on);
    clearTimeout(dropHideTimer);
    if (on) dropHideTimer = setTimeout(() => root.classList.remove('dropping'), 400);
  }
  window.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    const canvas = document.getElementById('designcraft_canvas');
    if (canvas && e.target === canvas) return;
    e.preventDefault();
    showDrop(true);
  });
  window.addEventListener('drop', async (e) => {
    showDrop(false);
    if (!isFileDrag(e)) return;
    const canvas = document.getElementById('designcraft_canvas');
    if (canvas && e.target === canvas) return;
    e.preventDefault();
    const f = [...e.dataTransfer.files][0];
    if (!f || !PC.ready()) return;
    try { toast('Открываю ' + f.name); await VC().open(f.name, new Uint8Array(await f.arrayBuffer())); Files.forget(); }
    catch (err) { toast('Не удалось открыть ' + f.name + ': ' + (err.message || err), true); }
  });

  // ------------------------------------------------------------------ файлы на сервере
  // Новая пустая публикация (А4, мм) — в новой вкладке редактора.
  async function newDocument() {
    await PC.exec('file.new');
  }
  const fmtSize = (n) => (n < 1024 ? n + ' Б' : n < 1048576 ? Math.round(n / 1024) + ' КБ' : (n / 1048576).toFixed(1).replace('.', ',') + ' МБ');
  const fmtDate = (t) => {
    if (!t) return '';
    const d = new Date(t * 1000), now = new Date();
    const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return 'сегодня, ' + time;
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' }) + ', ' + time;
  };
  const DOC_EXT = /\.(designcraft|idml|indd|indt)$/i;
  // Родной формат: сохраняет всё. IDML, INDD и INDT открываются, а сохраняются рядом в .designcraft.
  const NATIVE = '.designcraft';

  // ------------------------------------------------------------------ сохранение на этот компьютер
  // Chrome и Edge дают выбрать папку и потом писать в тот же файл; остальные браузеры скачивают файл в «Загрузки».
  const Disk = (() => {
    const files = new Map(); // документ → файл на диске, выбранный человеком
    const key = (n) => String(n || '').split(/[\\/]/).pop().replace(/\.[a-z0-9]{2,12}$/i, '').trim().toLowerCase();
    function download(name, bytes) {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    async function write(h, bytes) { const w = await h.createWritable(); await w.write(bytes); await w.close(); }
    return {
      knows: (n) => files.has(key(n)),
      forget: (n) => files.delete(key(n)),
      // Спрашивает папку и имя. Возвращает имя файла или null, если человек передумал.
      async saveAs(name, bytes) {
        if (typeof window.showSaveFilePicker === 'function') {
          let h = null;
          try { h = await window.showSaveFilePicker({ suggestedName: name }); } catch (e) {
            if (e && e.name === 'AbortError') return null;
            h = null; // браузер не дал выбрать папку — скачиваем
          }
          if (h) {
            await write(h, bytes);
            files.set(key(h.name), h);
            files.set(key(name), h); // в окне браузера имя могли поменять, а вкладка редактора помнит прежнее
            toast(`Сохранено на компьютер: «${h.name}». Ctrl+S теперь сохраняет в этот же файл.`);
            return h.name;
          }
        }
        download(name, bytes);
        toast(`Файл «${name}» скачан. Он в папке загрузок браузера.`);
        return name;
      },
      // Повторное сохранение в тот же файл.
      async save(name, bytes, quiet) {
        const h = files.get(key(name));
        await write(h, bytes);
        if (!quiet) toast(`Сохранено на компьютер: «${h.name}»`);
        return h.name;
      },
    };
  })();

  // Окно с одним полем: имя файла. Возвращает имя или null (Отмена). С where = true окно ещё спрашивает,
  // куда сохранить: имя — «Мои файлы» на сервере, { disk: имя } — этот компьютер.
  const PLACE_KEY = 'studio-save-place';
  const PLACE_ICONS = {
    disk: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
    server: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.3A3.9 3.9 0 0 1 17.5 18z"/></svg>',
  };
  function askName(title, value, note, where) {
    return new Promise((resolve) => {
      const box = $('ask');
      const form = box.querySelector('form');
      const field = $('askInput');
      const ok = $('askOk');
      let places = form.querySelector('.st-places');
      if (!places) {
        places = document.createElement('div');
        places.className = 'st-places';
        places.innerHTML = `
          <button type="button" data-place="disk">${PLACE_ICONS.disk}<span><b>На компьютер</b><small>${typeof window.showSaveFilePicker === 'function' ? 'папку выберете сами' : 'в папку загрузок'}</small></span></button>
          <button type="button" data-place="server">${PLACE_ICONS.server}<span><b>В «Мои публикации»</b><small>на сервере, видны с любого устройства</small></span></button>`;
        form.querySelector('.st-row').before(places);
      }
      const alt = form.querySelector('[data-ref="askAlt"]');
      if (alt) alt.hidden = true;
      $('askTitle').textContent = title;
      $('askNote').textContent = where ? '' : (note || '');
      places.hidden = !where;
      ok.hidden = !!where;
      field.hidden = where === 'place';
      let last = 'disk';
      try { last = localStorage.getItem(PLACE_KEY) || last; } catch { /* память браузера закрыта */ }
      for (const b of places.children) b.classList.toggle('primary', b.dataset.place === last);
      field.value = value || '';
      box.hidden = false;
      // Выделено имя без расширения: его обычно и меняют.
      setTimeout(() => { if (where === 'place') { (places.querySelector('.primary') || places.firstElementChild).focus(); return; } field.focus(); const dot = field.value.lastIndexOf('.'); field.setSelectionRange(0, dot > 0 ? dot : field.value.length); }, 30);
      const done = (v) => { box.hidden = true; backToEditor(); form.onsubmit = null; places.onclick = null; $('askCancel').onclick = null; box.onkeydown = null; resolve(v); };
      const pick = (place) => {
        const name = field.value.trim();
        if (!name) { field.focus(); return; }
        if (!where) { done(name); return; }
        try { localStorage.setItem(PLACE_KEY, place); } catch { /* не запомнится */ }
        done(place === 'disk' ? { disk: name } : name);
      };
      form.onsubmit = (e) => { e.preventDefault(); pick(last); };
      places.onclick = (e) => { const b = e.target.closest('[data-place]'); if (b) pick(b.dataset.place); };
      $('askCancel').onclick = () => done(null);
      box.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(null); } };
    });
  }

  // Копия в браузере, если сохранить на сервер не вышло (нет связи, сервер не принял файл).
  const Recovery = (() => {
    const open = () => new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('нет IndexedDB')); return; }
      const r = indexedDB.open('aiindesign', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('recovery');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const run = async (mode, fn) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('recovery', mode);
        const req = fn(tx.objectStore('recovery'));
        tx.oncomplete = () => { db.close(); resolve(req && req.result); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      });
    };
    return {
      put: (v) => run('readwrite', (s) => s.put(v, 'last')).catch(() => {}),
      get: () => run('readonly', (s) => s.get('last')).catch(() => null),
      clear: () => run('readwrite', (s) => s.delete('last')).catch(() => {}),
    };
  })();

  const Files = (() => {
    let list = [];
    let server = null;        // имя открытой публикации на сервере (с расширением), если она оттуда
    const known = new Set();  // имена файлов на сервере, открытые или сохранённые здесь
    let dirty = false;
    let saveAsNext = false;   // «Сохранить как» из панели
    let quietNext = false;    // автосохранение
    let saving = false;
    const api = (q) => CFG.files + (q ? '?' + q : '');
    async function json(r) {
      let j = null;
      try { j = await r.json(); } catch { /* ниже */ }
      if (!j) throw new Error(r.status === 413 ? 'Файл слишком большой для сервера: увеличьте client_max_body_size в nginx и post_max_size в PHP.' : `Сервер ответил ${r.status}: проверьте, что PHP обрабатывает api/files.php.`);
      if (!j.ok) { const e = new Error(j.error || 'Ошибка сервера'); e.exists = !!j.exists; e.login = !!j.login; throw e; }
      return j;
    }
    async function refresh() {
      const j = await json(await fetch(api(''), { credentials: 'same-origin', cache: 'no-store' }));
      list = Array.isArray(j.files) ? j.files : [];
      $('filesWho').textContent = j.user && j.user !== 'local' ? 'на сервере · пользователь ' + j.user : 'на сервере';
      return list;
    }
    const stem = (n) => String(n || '').replace(DOC_EXT, '');
    const extOf = () => NATIVE;
    const nativeName = (n) => stem(n) + NATIVE;
    // Путь документа в редакторе — имя его файла на сервере (панель ставит его через file.saveAs).
    async function setPath(name) { await PC.exec('file.saveAs', { path: name }); }
    function render() {
      const q = norm($('filesSearch').value).trim();
      const rows = list.filter((f) => !q || norm(f.name).includes(q));
      const box = $('filesList');
      if (!list.length) { box.innerHTML = '<p class="st-files-empty">Здесь будут ваши публикации. Сохраните открытую публикацию кнопкой «Сохранить» или Ctrl+S. Открыть можно файлы .designcraft, .idml, .indd и .indt.</p>'; return; }
      if (!rows.length) { box.innerHTML = '<p class="st-files-empty">Ничего не найдено.</p>'; return; }
      box.innerHTML = rows.map((f, i) => `<div class="st-file" data-i="${i}" tabindex="0">
          <span class="st-file-icon">${ICON.file}</span>
          <span class="st-file-name">${esc(f.name)}</span>
          <span class="st-file-meta">${esc(fmtDate(f.modified))} · ${esc(fmtSize(f.size))}</span>
          <span class="st-file-acts"><button class="st-link" data-a="down" title="Скачать на компьютер">Скачать</button><button class="st-link" data-a="rename">Переименовать</button><button class="st-link danger" data-a="delete">Удалить</button></span>
        </div>`).join('');
      box.querySelectorAll('.st-file').forEach((row) => {
        const f = rows[+row.dataset.i];
        row.onclick = (e) => { if (!e.target.closest('button')) load(f.name); };
        row.onkeydown = (e) => { if (e.key === 'Enter') load(f.name); };
        row.querySelector('[data-a="down"]').onclick = () => {
          const a = document.createElement('a');
          a.href = api('action=load&name=' + encodeURIComponent(f.name));
          a.download = f.name;
          document.body.appendChild(a);
          a.click();
          a.remove();
        };
        row.querySelector('[data-a="rename"]').onclick = () => rename(f.name);
        row.querySelector('[data-a="delete"]').onclick = () => remove(f.name);
      });
    }
    function updateFoot() {
      $('filesCurrent').textContent = server ? `Открыт «${server}»` + (dirty ? ' · есть изменения' : '') : (dirty ? 'Публикация ещё не сохранена на сервере' : '');
    }
    async function show(on = true) {
      $('files').hidden = !on;
      if (!on) return;
      $('filesList').innerHTML = '<p class="st-files-empty">Загружаю список…</p>';
      updateFoot();
      try { await refresh(); render(); } catch (e) { $('filesList').innerHTML = `<p class="st-files-empty err">${esc(e.message)}</p>`; }
      setTimeout(() => $('filesSearch').focus(), 30);
    }
    async function load(name) {
      try {
        // Уже открыта в редакторе — просто перейти на её вкладку.
        try {
          const ui = await PC.call('ui.inspect');
          const i = (ui.documents || []).findIndex((d) => d.title === nativeName(name) && !d.preview);
          if (i >= 0 && known.has(nativeName(name))) { await PC.exec('file.activate', { index: i }); server = nativeName(name); show(false); return; }
        } catch { /* откроем заново */ }
        toast('Открываю «' + name + '»…');
        const r = await fetch(api('action=load&name=' + encodeURIComponent(name)), { credentials: 'same-origin', cache: 'no-store' });
        if (!r.ok) await json(r);
        const bytes = new Uint8Array(await r.arrayBuffer());
        const before = await docCount();
        await VC().open(name, bytes);
        show(false);
        // Документ открывается на следующем кадре; потом ему ставится имя его файла на сервере.
        for (let i = 0; i < 100 && (await docCount()) <= before; i++) await sleep(100);
        if ((await docCount()) <= before) throw new Error('редактор не открыл файл (подробности — в строке состояния)');
        const native = nativeName(name);
        await setPath(native).catch(() => {});
        server = native;
        known.add(native);
        if (native !== name) toast(`Открыт «${name}». Сохраняться будет рядом, как «${native}» (родной формат). IDML — Файл › Экспорт IDML.`);
      } catch (e) { toast('Не удалось открыть: ' + e.message, true); }
    }
    async function docCount() {
      try { const ui = await PC.call('ui.inspect'); return Array.isArray(ui.documents) ? ui.documents.length : 0; } catch { return 0; }
    }
    async function upload(name, bytes, overwrite) {
      const r = await fetch(api('action=save&name=' + encodeURIComponent(name) + (overwrite ? '&overwrite=1' : '')), {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
      });
      return json(r);
    }
    // Сохранение из редактора (Ctrl+S, Файл › Сохранить, «Сохранить как»): публикация приходит сюда.
    async function onSave(detail) {
      const quiet = quietNext;
      const asked = saveAsNext || !!detail.saveAs;
      quietNext = false;
      saveAsNext = false;
      const bytes = detail.bytes;
      // Путь документа — имя файла на сервере, если он оттуда открыт или туда сохранён (setPath).
      const path = String(detail.path || '');
      if (!asked && path && Disk.knows(path)) {
        try { await Disk.save(path, bytes, quiet); Recovery.clear(); return; } catch (e) { Disk.forget(path); console.warn('Файл на диске', e); }
      }
      let name = !asked && path && known.has(path) ? path : null;
      let overwrite = !!name;
      try {
        saving = true;
        if (!name) {
          if (quiet) return;
          const suggest = nativeName(path || detail.name || 'Публикация');
          name = await askName('Сохранить как', suggest, '', true);
          if (name && name.disk) {
            const put = await Disk.saveAs(nativeName(name.disk), bytes);
            if (!put) { dirty = true; return; }
            await setPath(put).catch(() => {});
            Recovery.clear();
            return;
          }
          if (!name) { dirty = true; return; }
          name = nativeName(name.trim());
          if (!list.length) await refresh().catch(() => {});
          if (list.some((f) => f.name === name) && name !== server && !window.confirm(`Публикация «${name}» уже есть. Заменить её?`)) { dirty = true; return; }
          overwrite = true;
        }
        const r = await upload(name, bytes, overwrite);
        await setPath(r.name).catch(() => {});
        server = r.name;
        known.add(r.name);
        Disk.forget(r.name);
        Recovery.clear();
        if (!quiet) toast('Сохранено: «' + r.name + '»');
        if (!$('files').hidden) { await refresh().catch(() => {}); render(); updateFoot(); }
      } catch (e) {
        Recovery.put({ name: name || detail.name, data: bytes, time: Date.now() });
        if (e.login) toast('Войдите в систему, чтобы сохранять публикации на сервере. Копия осталась в браузере.', true);
        else toast((quiet ? 'Автосохранение не удалось: ' : 'Не удалось сохранить: ') + e.message + '. Копия осталась в браузере.', true);
      } finally { saving = false; }
    }
    async function save(saveAs) {
      if (!PC.ready()) return;
      saveAsNext = !!saveAs;
      try { await PC.exec(saveAs ? 'app.saveDialog' : 'app.save'); } catch (e) { saveAsNext = false; toast('Не удалось сохранить: ' + e.message, true); }
    }
    async function rename(name) {
      const to0 = await askName('Переименовать', name);
      if (!to0 || to0 === name) return;
      const to = DOC_EXT.test(to0) ? to0 : to0 + extOf(name);
      try {
        await json(await fetch(api('action=rename'), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, to }) }));
        if (known.has(name)) { known.delete(name); known.add(to); }
        if (server === name) { server = to; await setPath(to).catch(() => {}); }
        await refresh(); render(); updateFoot();
      } catch (e) { toast('Не удалось переименовать: ' + e.message, true); }
    }
    async function remove(name) {
      if (!window.confirm(`Удалить «${name}»? Файл уйдёт в корзину на сервере.`)) return;
      try {
        await json(await fetch(api('action=delete'), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }));
        if (server === name) server = null;
        await refresh(); render();
      } catch (e) { toast('Не удалось удалить: ' + e.message, true); }
    }
    function pickLocal() {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.designcraft,.idml,.indd,.indt';
      input.onchange = async () => {
        const f = input.files && input.files[0];
        if (!f) return;
        try { await VC().open(f.name, new Uint8Array(await f.arrayBuffer())); server = null; show(false); toast('Открыта «' + f.name + '». Сохраните её (Ctrl+S), чтобы она появилась в «Моих файлах».'); }
        catch (e) { toast('Не удалось открыть ' + f.name + ': ' + e.message, true); }
      };
      input.click();
    }
    async function offerRecovery() {
      const r = await Recovery.get();
      if (!r || !r.data) return;
      const when = new Date(r.time).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      const d = msg('note', `Публикацию «${esc(r.name)}» от ${esc(when)} не удалось сохранить на сервер — её копия осталась в браузере. ` +
        '<span class="st-row"><button class="st-mini" data-a="open">Открыть копию</button><button class="st-mini danger" data-a="drop">Удалить копию</button></span>');
      d.querySelector('[data-a="open"]').onclick = async () => {
        try { await VC().open(r.name, r.data); server = null; d.remove(); toast('Копия открыта. Сохраните её (Ctrl+S).'); }
        catch (e) { toast('Не удалось открыть копию: ' + e.message, true); }
      };
      d.querySelector('[data-a="drop"]').onclick = () => { Recovery.clear(); d.remove(); };
      setOpen(true);
    }
    // Раз в autosaveSeconds: публикация, которая уже лежит на сервере, сохраняется туда сама.
    async function tick() {
      for (;;) {
        await sleep(Math.max(15, CFG.autosaveSeconds || 60) * 1000);
        if (!CFG.autosaveSeconds || document.hidden || !PC.ready() || saving || !server || !dirty) continue;
        if (VC().wantsKeyboard && VC().wantsKeyboard() === false) { /* ок */ }
        quietNext = true;
        await PC.exec('app.save').catch(() => { quietNext = false; });
      }
    }
    function start() {
      // (studio/bridge/studio_bridge.rs спрашивает window.STUDIO_SAVES; экспорт в PDF, IDML, картинки скачивается.)
      window.STUDIO_SAVES = (path, bytes) => {
        const name = String(path || '').split(/[\\/]/).pop();
        // Публикация (свой формат и IDML) — в «Мои файлы»; PDF, картинки и прочий экспорт — на компьютер.
        if (!(bytes instanceof Uint8Array) || !/\.(designcraft|idml)$/i.test(name)) return false;
        window.dispatchEvent(new CustomEvent('aiindesign:save', { detail: { name, path: String(path), saveAs: false, bytes: bytes.slice() } }));
        return true;
      };
      window.addEventListener('aiindesign:save', (e) => onSave(e.detail || {}));
      window.addEventListener('aiindesign:dirty', (e) => { dirty = !!(e.detail && e.detail.dirty); if (!$('files').hidden) updateFoot(); });
      $('filesBtn').onclick = () => show(true);
      $('filesClose').onclick = () => show(false);
      $('files').addEventListener('pointerdown', (e) => { if (e.target === $('files')) show(false); });
      $('files').addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('ask').hidden) { e.preventDefault(); show(false); } });
      $('filesSearch').addEventListener('input', render);
      $('filesNew').onclick = async () => { try { await newDocument(); server = null; show(false); } catch (e) { toast(e.message, true); } };
      $('filesUpload').onclick = pickLocal;
      $('filesSave').onclick = () => save(false);
      $('filesSaveAs').onclick = () => save(true);
      // Браузер не должен предлагать «Сохранить страницу как…».
      window.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S' || e.code === 'KeyS')) e.preventDefault(); }, true);
      offerRecovery();
      tick();
      if (CFG.filesOnStart) refresh().then((l) => { if (l.length) show(true); }).catch(() => {});
    }
    return { start, show, save, stem, current: () => server, ext: () => extOf(server), forget: () => { server = null; }, isServer: (p) => known.has(p) };
  })();

  // ------------------------------------------------------------------ шрифты
  // Метрически совместимые открытые шрифты (fonts/manifest.json: Liberation вместо Times New Roman, Arial
  // и Courier New, Carlito вместо Calibri, Caladea вместо Cambria) и шрифты организации с сервера
  // (api/files.php?action=fonts): текст в рамках переносится по тем же размерам букв, с какими его сверстали.
  const Fonts = (() => {
    let loaded = 0;
    async function add(name, url) {
      const r = await fetch(url, { credentials: 'same-origin' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const res = await VC().addFont(name, new Uint8Array(await r.arrayBuffer()));
      if (res && res.faces) loaded += res.faces;
    }
    async function start() {
      // Сначала шрифты организации (настоящие гарнитуры), потом открытые двойники.
      try {
        const j = await (await fetch(CFG.files + '?action=fonts', { credentials: 'same-origin', cache: 'no-store' })).json();
        for (const f of (j && j.ok && j.fonts) || []) {
          await add(f.name, CFG.files + '?action=font&name=' + encodeURIComponent(f.name)).catch((e) => console.warn('AI Вёрстка: шрифт ' + f.name, e));
        }
      } catch { /* нет входа или сервера — только двойники */ }
      try {
        const m = await (await fetch(CFG.fonts, { cache: 'no-cache' })).json();
        for (const f of (m && m.fonts) || []) {
          await add(f.file, 'fonts/' + encodeURIComponent(f.file)).catch((e) => console.warn('AI Вёрстка: шрифт ' + f.file, e));
        }
      } catch { /* сборка без шрифтов */ }
      try {
        if (typeof window.queryLocalFonts === 'function' && (await navigator.permissions.query({ name: 'local-fonts' })).state === 'granted') loaded += (await WebFonts.local(true)).length;
      } catch { /* браузер без доступа к шрифтам */ }
      // Открытые документы перекомпонуются с новыми шрифтами.
      if (loaded) await PC.exec('font.reload').catch(() => {});
      return loaded;
    }
    // Шрифты, установленные на компьютере пользователя (Chrome и Edge, адрес https://; браузер спросит разрешение).
    // Берутся только гарнитуры, которых не хватает открытой публикации: шрифты остаются в этой вкладке и на
    // сервер не отправляются.
    async function fromComputer() {
      if (typeof window.queryLocalFonts !== 'function') {
        throw new Error('Этот браузер не даёт сайту шрифты компьютера. Откройте программу в Chrome или Edge по адресу https://, либо положите шрифты на сервер (папка шрифтов организации).');
      }
      const list = await PC.exec('font.list', {});
      const missing = new Set((Array.isArray(list) ? list : []).filter((f) => f && f.missing && f.family).map((f) => String(f.family).toLowerCase()));
      if (!missing.size) return { missing: 0, added: 0, families: [] };
      let fonts;
      try { fonts = await window.queryLocalFonts(); }
      catch { throw new Error('Браузер не разрешил доступ к шрифтам. Разрешите его в значке слева от адреса страницы и повторите.'); }
      const before = loaded;
      const got = new Set();
      for (const f of fonts) {
        if (!missing.has(String(f.family).toLowerCase())) continue;
        try {
          const blob = await f.blob();
          const res = await VC().addFont(f.postscriptName || f.fullName || f.family, new Uint8Array(await blob.arrayBuffer()));
          if (res && res.faces) { loaded += res.faces; got.add(f.family); }
          else got.add(f.family);
        } catch (e) { console.warn('AI Вёрстка: шрифт ' + f.fullName, e); }
      }
      if (got.size) await PC.exec('font.reload').catch(() => {});
      return { missing: missing.size, added: loaded - before, families: [...got], notFound: [...missing].filter((m) => ![...got].some((g) => g.toLowerCase() === m)) };
    }
    return { start, fromComputer, faces: () => loaded };
  })();

  // ------------------------------------------------------------------ быстрые задачи и новые публикации
  const needDoc = async () => {
    let n = 0;
    try { const ui = await PC.call('ui.inspect'); n = Array.isArray(ui.documents) ? ui.documents.length : 0; } catch { /* ниже */ }
    if (!n) throw new Error('Сначала откройте или создайте публикацию.');
  };
  // Быстрые задачи: те, что делаются командами, — сразу; остальные — через помощника (! — сделать, ? — объяснить).
  const page = async () => { await needDoc(); return currentPage(); };
  const TASKS = [
    ['Страницы', [
      ['Добавить страницу', 'После текущей', async () => { const n = await page(); await PC.exec('layout.pages.insert', { count: 1, after: n - 1 }); }],
      ['Добавить разворот', 'Две страницы в конец', async () => { await needDoc(); await PC.exec('layout.pages.insert', { count: 2 }); }],
      ['Поля 20 мм', 'На всех страницах', async () => { await needDoc(); await PC.exec('layout.marginsAndColumns', { margins: Math.round(20 * MM * 100) / 100 }); }],
      ['Две колонки', 'Промежуток 5 мм, на всех страницах', async () => { await needDoc(); await PC.exec('layout.marginsAndColumns', { columns: 2, gutter: Math.round(5 * MM * 100) / 100 }); }],
      ['Три колонки', 'Промежуток 5 мм, на всех страницах', async () => { await needDoc(); await PC.exec('layout.marginsAndColumns', { columns: 3, gutter: Math.round(5 * MM * 100) / 100 }); }],
    ]],
    ['Шрифты', [
      ['Шрифты с этого компьютера', 'Недостающие в публикации — из установленных (Chrome, Edge)', async () => {
        await needDoc();
        const r = await Fonts.fromComputer();
        if (!r.missing) { toast('В публикации нет недостающих шрифтов.'); return; }
        if (!r.families.length) { toast('На этом компьютере нет нужных шрифтов: ' + r.notFound.join(', '), true); return; }
        toast('Подключено: ' + r.families.join(', ') + (r.notFound && r.notFound.length ? '. Не найдено: ' + r.notFound.join(', ') : ''));
      }],
    ]],
    ['Рамки', [
      ['Текстовая рамка', 'По полям текущей страницы', async () => { const n = await page(); const r = await addTextFrame({ page: n, text: 'Текст' }); if (r.id != null) await PC.exec('selection.set', { ids: [r.id] }).catch(() => {}); }],
      ['Заголовок', 'Рамка сверху текущей страницы', async () => { const n = await page(); const r = await addTextFrame({ page: n, height: 30, text: 'Заголовок' }); if (r.id != null) await PC.exec('selection.set', { ids: [r.id] }).catch(() => {}); }],
      ['Рамка под картинку', 'Половина страницы, потом Файл › Поместить', async () => {
        const n = await page();
        const d = await PC.call('document.inspect');
        const pages = []; for (const sp of d.spreads || []) for (const pg of sp.pages || []) pages.push({ ...pg, spread: sp.index });
        const pg = pages[n - 1] || pages[0];
        const m = pg.margins || { top: 36, inside: 36, outside: 36 };
        const l = Math.min(m.inside ?? 36, m.outside ?? 36);
        const w = pg.bounds[2] - pg.bounds[0];
        const r = await PC.exec('frame.create', { spread: pg.spread, rect: [pg.bounds[0] + l, m.top ?? 36, pg.bounds[2] - l, (m.top ?? 36) + (w - 2 * l) * 0.66], content: 'graphic' });
        if (r && r.id != null) await PC.exec('selection.set', { ids: [r.id] }).catch(() => {});
      }],
      ['Текст-заполнитель', 'В выбранную текстовую рамку', async () => { await needDoc(); await PC.exec('type.fillWithPlaceholder'); }],
    ]],
    ['Файл', [
      ['Сохранить на сервер', 'Ctrl+S', async () => { await Files.save(false); }],
      ['Сохранить как…', 'Под другим именем в «Моих публикациях»', async () => { await Files.save(true); }],
      ['Скачать PDF', 'Все страницы, для печати', async () => { await needDoc(); await PC.exec('app.exportPdf'); }],
      ['Скачать IDML', 'Для обмена с InDesign', async () => { await needDoc(); await PC.exec('app.exportIdml'); }],
      ['Новая публикация', 'А4, миллиметры', async () => { await newDocument(); Files.forget(); }],
    ]],
    ['Попросить помощника', [
      ['Листовка на тему', 'Заголовок, текст, место под фото', '!Сверстай на текущей странице листовку: крупный заголовок, подзаголовок, текст в две колонки и рамку под фото. Тема: '],
      ['Буклет', 'Несколько страниц с текстом', '!Сделай буклет на 4 страницы: обложка с заголовком, затем страницы с подзаголовками и текстом. Тема: '],
      ['Проверить текст', 'Опечатки, ошибки, повторы', '?Проверь текст всех рамок на опечатки, грамматические ошибки и повторы. Перечисли найденное с номерами страниц.'],
      ['Исправить ошибки', 'Во всех текстовых рамках', '!Исправь орфографические и пунктуационные ошибки во всех текстовых рамках, больше ничего не меняй. Перечисли исправления.'],
      ['Текст не влезает', 'Сократить переполненные рамки', '!Найди текстовые рамки, текст которых не помещается (overset), и сократи их текст, чтобы он влез, сохранив смысл.'],
      ['Кратко пересказать', 'О чём публикация', '?Кратко перескажи публикацию: о чём она, главные мысли.'],
      ['Перевести на английский', 'Весь текст рамок', '!Переведи текст всех текстовых рамок на английский, сохранив деление на абзацы.'],
    ]],
  ];
  const Gallery = (() => {
    function show(on = true) {
      $('gallery').hidden = !on;
      if (on) renderTasks();
    }
    function renderTasks() {
      $('gTasks').innerHTML = TASKS.map(([group, items], gi) => `<section><h4>${esc(group)}</h4><div>${items.map(([n, d], i) => `<button class="st-task" data-g="${gi}" data-i="${i}"><b>${esc(n)}</b><small>${esc(d)}</small></button>`).join('')}</div></section>`).join('');
      $('gTasks').querySelectorAll('.st-task').forEach((b) => {
        const [, , run] = TASKS[+b.dataset.g][1][+b.dataset.i];
        b.onclick = async () => {
          if (typeof run === 'string') {
            show(false);
            setOpen(true);
            setMode(run.startsWith('?') ? 'advice' : 'act');
            const text = run.replace(/^[!?]/, '');
            input.value = text;
            if (/[.:]\s*$/.test(text) && text.endsWith(': ')) { autosize(); input.focus(); input.setSelectionRange(text.length, text.length); }
            else send();
            return;
          }
          b.disabled = true;
          try { await run(); show(false); toast('Готово: ' + b.querySelector('b').textContent + '. Ctrl+Z — отменить.'); }
          catch (e) { toast(e.message, true); }
          finally { b.disabled = false; }
        };
      });
    }
    function start() {
      $('galleryBtn').onclick = () => show(true);
      $('galleryClose').onclick = () => show(false);
      $('gallery').addEventListener('pointerdown', (e) => { if (e.target === $('gallery')) show(false); });
      $('gallery').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); show(false); } });
    }
    return { start, show };
  })();

  // ------------------------------------------------------------------ ИИ у выделения
  // Кнопка «ИИ» у выделенного текста и «ИИ-помощник…» в контекстном меню текста присылают
  // событие aiindesign:ai; Ctrl+Alt+Пробел открывает то же меню над страницей. Модель видит текст всей
  // публикации (большой — частями, см. api/context.php), а работает с выделенным: текстом, фигурами
  // или — если выделен только курсор или рамка — с текстом этой рамки. Результат не попадает в
  // публикацию сам: его можно заменить, вставить после, поставить новой рамкой или скопировать.
  const AI_MENU = [
    ['Текст', [['improve', 'Улучшить текст'], ['fix_grammar', 'Исправить ошибки'], ['shorten', 'Сократить'], ['fit_frame', 'Сократить, чтобы влез в рамку'], ['rephrase', 'Переформулировать'], ['simplify', 'Упростить'], ['expand', 'Развернуть']]],
    ['Заголовки', [['title', 'Варианты заголовка'], ['subtitle', 'Варианты подзаголовка'], ['lead', 'Лид-абзац']]],
    ['Стиль', [['formalize', 'Деловой'], ['casualize', 'Разговорный'], ['marketing', 'Рекламный']]],
    ['Перевод', [['translate_ru', 'На русский'], ['translate_en', 'На английский'], ['translate_be', 'На белорусский'], ['translate_de', 'На немецкий'], ['translate_fr', 'На французский'], ['translate_es', 'На испанский'], ['translate_zh', 'На китайский']]],
    ['Проверка', [['check_spelling', 'Орфография и пунктуация'], ['check_style', 'Стиль и повторы'], ['check_facts', 'Что проверить']]],
    ['Публикация', [['summarize', 'Краткое содержание'], ['key_points', 'Главные мысли'], ['explain', 'Объяснить']]],
  ];
  // Эти операции переписывают текст: главная кнопка результата — «Заменить».
  const AI_REWRITES = /^(improve|fix_grammar|shorten|fit_frame|rephrase|simplify|expand|formalize|casualize|marketing|translate_|custom)/;
  const AI_LABEL = Object.fromEntries(AI_MENU.flatMap((g) => g[1]));

  // Markdown модели → простой HTML: абзацы, подзаголовки, списки, таблицы, полужирный и курсив.
  function mdToHtml(md) {
    const inline = (s) => esc(s)
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(«])\*([^*\s][^*\n]*?)\*(?=[\s.,;:!?)»]|$)/g, '$1<i>$2</i>')
      .replace(/`([^`\n]+)`/g, '$1');
    const out = [];
    let list = null;
    let rows = null;
    const close = () => {
      if (list) { out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; }
      if (rows) {
        const [head, ...body] = rows;
        const cells = (r, t) => r.map((c) => `<${t}>${inline(c)}</${t}>`).join('');
        out.push(`<table border="1" style="border-collapse:collapse"><thead><tr>${cells(head, 'th')}</tr></thead><tbody>${body.map((r) => `<tr>${cells(r, 'td')}</tr>`).join('')}</tbody></table>`);
        rows = null;
      }
    };
    for (const raw of String(md).replace(/\r/g, '').split('\n')) {
      const line = raw.trimEnd();
      let m;
      if (/^\s*\|.*\|\s*$/.test(line)) {
        if (list) close();
        if (/^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes('-')) continue; // строка-разделитель
        rows = rows || [];
        rows.push(line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
      } else if ((m = line.match(/^\s*[-*•–]\s+(.*)$/))) {
        if (rows || (list && list.tag !== 'ul')) close();
        list = list || { tag: 'ul', items: [] };
        list.items.push(m[1]);
      } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
        if (rows || (list && list.tag !== 'ol')) close();
        list = list || { tag: 'ol', items: [] };
        list.items.push(m[1]);
      } else if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
        close();
        const level = Math.min(4, Math.max(2, m[1].length));
        out.push(`<h${level}>${inline(m[2].replace(/#+\s*$/, ''))}</h${level}>`);
      } else if (!line.trim()) {
        close();
      } else {
        close();
        out.push(`<p>${inline(line.trim())}</p>`);
      }
    }
    close();
    return out.join('');
  }
  const mdPlain = (md) => String(md).replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/^#{1,6}\s+/gm, '').trim();
  const mdStructured = (md) => /^\s*([-*•–]\s|\d+[.)]\s|#{1,6}\s|\|)/m.test(md);
  // Строки результата без разметки Markdown: «- пункт» → «пункт», «# Заголовок» → «Заголовок».
  const mdLines = (md) => mdPlain(md).split('\n').map((l) => l.replace(/^\s*(?:[-*•–]|\d+[.)])\s+/, '').trim()).filter(Boolean);

  const ai = { pop: null, sel: null, op: null, custom: '', result: '', abort: null };

  function aiClose() {
    if (ai.abort) ai.abort.abort();
    ai.abort = null;
    ai.pop?.remove();
    ai.pop = null;
  }
  function aiPlace(x, y) {
    const pop = ai.pop;
    const w = pop.offsetWidth; const h = pop.offsetHeight;
    const left = Math.max(8, Math.min(x, window.innerWidth - w - 8));
    const top = y + h + 8 <= window.innerHeight ? y : Math.max(8, Math.min(y - h - 12, window.innerHeight - h - 8));
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }
  const SCOPE_TEXT = { range: 'Выделено', story: 'Текст рамки', doc: 'Публикация' };
  // Что выделено: фрагмент текста (range), текст рамки с курсором или выбранной рамки (story),
  // ничего (doc — работаем с публикацией целиком). Смещения — байты UTF-8, как у движка.
  async function aiSelection() {
    const d = await PC.call('document.inspect');
    const sel = d.selection || {};
    const storyOf = async (id) => { const st = await PC.exec('story.get', { story: id }); return st; };
    if (sel.text && sel.text.story != null && !sel.text.cell) {
      const st = await storyOf(sel.text.story);
      const a = Math.min(sel.text.anchor, sel.text.focus), f = Math.max(sel.text.anchor, sel.text.focus);
      const total = byteLen(st.text);
      if (f > a) return { scope: 'range', story: st.id ?? sel.text.story, start: a, end: f, text: sliceBytes(st.text, a, f), storyText: st.text, total, overset: st.oversetChars };
      return { scope: 'story', story: st.id ?? sel.text.story, start: 0, end: total, text: String(st.text || ''), storyText: st.text, total, overset: st.oversetChars, frames: st.frames };
    }
    const ids = Array.isArray(sel.items) ? sel.items : [];
    if (ids.length === 1) {
      for (const sp of d.spreads || []) {
        const it = (sp.items || []).find((x) => x.id === ids[0]);
        if (it && it.story != null) {
          const st = await storyOf(it.story);
          const total = byteLen(st.text);
          return { scope: 'story', story: it.story, start: 0, end: total, text: String(st.text || ''), storyText: st.text, total, overset: st.oversetChars, frames: st.frames };
        }
      }
    }
    return { scope: 'doc', text: '' };
  }
  // Весь текст публикации — контекст для модели (большой сервер отдаёт частями, см. api/context.php).
  async function documentText() {
    const d = await PC.call('document.inspect');
    const parts = [];
    let size = 0;
    for (const st of d.stories || []) {
      const full = await PC.exec('story.get', { story: st.id }).catch(() => null);
      const t = String((full && full.text) || '').trim();
      if (!t) continue;
      parts.push(t);
      size += t.length;
      if (size > 400000) break;
    }
    return parts.join('\n\n');
  }
  async function aiOpen(x, y) {
    aiClose();
    if (!PC.ready()) return;
    let sel;
    try { sel = await aiSelection(); } catch { toast('Сначала откройте или создайте публикацию.', true); return; }
    sel.text = String(sel.text || '').slice(0, CFG.aiMaxChars || 60000);
    ai.sel = sel;
    const text = sel.text.trim();
    const words = text ? text.split(/\s+/).length : 0;
    const what = SCOPE_TEXT[sel.scope] || 'Публикация';
    const pop = document.createElement('div');
    pop.className = 'st-ai-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'ИИ-помощник');
    const over = sel.overset ? ` · не помещается: ${sel.overset} симв.` : '';
    pop.innerHTML = `
      <div class="st-ai-head">
        <span class="st-ai-mark">${ICON.spark}</span>
        <input class="st-ai-input" type="text" placeholder="${sel.scope === 'doc' ? 'Что сделать с публикацией?' : 'Что сделать с текстом?'}" aria-label="Свой запрос или поиск по меню" autocomplete="off">
        <button class="st-ai-x" title="Закрыть (Esc)" aria-label="Закрыть">${ICON.x}</button>
      </div>
      <div class="st-ai-scope">${text ? `${esc(what)}: <b>${esc(text.length > 70 ? text.slice(0, 70) + '…' : text)}</b> · ${words} ${plural(words, 'слово', 'слова', 'слов')}${esc(over)}` : 'Текст не выбран — работаю с публикацией целиком. Чтобы править текст, выделите его или выберите текстовую рамку.'}</div>
      <div class="st-ai-body"></div>
      <div class="st-ai-foot">Enter — свой запрос · Esc — закрыть · Ctrl+Alt+Пробел — открыть над страницей</div>`;
    root.appendChild(pop);
    ai.pop = pop;
    const input = pop.querySelector('.st-ai-input');
    pop.querySelector('.st-ai-x').onclick = aiClose;
    input.addEventListener('input', () => aiMenu(input.value));
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); aiClose(); }
      if (e.key === 'Enter' && input.value.trim()) { e.preventDefault(); aiRun('custom', input.value.trim()); }
      if (e.key === 'ArrowDown') { e.preventDefault(); pop.querySelector('.st-ai-item')?.focus(); }
    });
    pop.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); aiClose(); }
      const items = [...pop.querySelectorAll('.st-ai-item')];
      const i = items.indexOf(document.activeElement);
      if (i >= 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault(); e.stopPropagation();
        (items[i + (e.key === 'ArrowDown' ? 1 : -1)] || (e.key === 'ArrowUp' ? input : items[i])).focus();
      }
    });
    aiMenu('');
    ai.anchor = [x, y];
    aiPlace(x, y);
    input.focus();
  }
  function plural(n, one, few, many) {
    const d = n % 10; const h = n % 100;
    return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
  }
  function aiMenu(query) {
    const body = ai.pop?.querySelector('.st-ai-body');
    if (!body) return;
    const q = query.trim().toLowerCase();
    const noText = !(ai.sel && ai.sel.text && ai.sel.text.trim());
    const groups = AI_MENU
      .map(([g, items]) => [g, items.filter(([id, label]) => (!q || label.toLowerCase().includes(q) || g.toLowerCase().includes(q)) && !(noText && (AI_REWRITES.test(id) || id === 'title' || id === 'subtitle' || id === 'lead')) && !(id === 'fit_frame' && !(ai.sel && ai.sel.overset)))])
      .filter((g) => g[1].length);
    body.innerHTML = groups.length
      ? groups.map(([g, items]) => `<div class="st-ai-group"><div class="st-ai-gt">${esc(g)}</div><div class="st-ai-items">${items.map(([id, label]) => `<button class="st-ai-item" data-op="${id}">${esc(label)}</button>`).join('')}</div></div>`).join('')
      : `<button class="st-ai-item st-ai-custom" data-op="custom">${ICON.send}<span>Выполнить: «${esc(query.trim())}»</span></button>`;
    body.querySelectorAll('.st-ai-item').forEach((b) => {
      b.onclick = () => (b.dataset.op === 'custom' ? aiRun('custom', query.trim()) : aiRun(b.dataset.op, ''));
    });
    if (ai.anchor) aiPlace(...ai.anchor);
  }
  // Что можно сделать с результатом: [действие, подпись, главное?].
  function aiActions(op) {
    const sel = ai.sel || {};
    const has = !!(sel.text || '').trim();
    const acts = [];
    if (AI_REWRITES.test(op) && has) acts.push(['replace', sel.scope === 'range' ? 'Заменить выделенное' : 'Заменить текст рамки', true]);
    if (sel.scope !== 'doc') acts.push(['insertAfter', sel.scope === 'range' ? 'Вставить после выделенного' : 'Добавить в конец рамки', !acts.length]);
    acts.push(['newFrame', 'Новой текстовой рамкой', !acts.length]);
    return acts;
  }
  async function aiRun(op, custom) {
    if (!ai.pop) return;
    ai.op = op; ai.custom = custom;
    const body = ai.pop.querySelector('.st-ai-body');
    const title = op === 'custom' ? custom : (AI_LABEL[op] || op);
    body.innerHTML = `<div class="st-ai-res"><div class="st-ai-rt">${esc(title)}</div><div class="st-ai-wait"><div class="st-typing"><i></i><i></i><i></i></div><span>Думаю над текстом…</span><button class="st-mini" data-a="stop">Отменить</button></div></div>`;
    ai.pop.querySelector('.st-ai-foot').hidden = true;
    body.querySelector('[data-a="stop"]').onclick = () => { ai.abort?.abort(); aiMenu(ai.pop.querySelector('.st-ai-input').value); ai.pop.querySelector('.st-ai-foot').hidden = false; };
    aiPlace(...ai.anchor);
    let doc = '';
    try { doc = await documentText(); } catch { /* без контекста */ }
    const sel = ai.sel || {};
    let extra = '';
    if (op === 'fit_frame' && sel.overset) {
      const now = [...String(sel.storyText || '')].length;
      const fits = Math.max(1, now - sel.overset);
      const target = sel.scope === 'range' ? Math.max(1, [...sel.text].length - sel.overset) : fits;
      extra = `Текст должен поместиться в рамку: не длиннее ${Math.floor(target * 0.97)} символов с пробелами (сейчас ${[...sel.text].length}; в рамку помещается около ${fits} символов всего текста рамки). Сохрани деление на абзацы.`;
    }
    ai.abort = new AbortController();
    const payload = { mode: 'text', op: op === 'custom' ? '' : op, custom: op === 'custom' ? custom : '', extra, selection: sel.text || '', document: doc };
    let j;
    try {
      const r = await fetch(CFG.api, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: ai.abort.signal });
      j = await readAnswer(r);
    } catch (e) {
      if (e.name === 'AbortError') return;
      j = { ok: false, error: e.message };
    }
    ai.abort = null;
    if (!ai.pop) return;
    if (!j || !j.ok) {
      body.innerHTML = `<div class="st-ai-res"><div class="st-ai-rt">${esc(title)}</div><p class="st-ai-err">${esc((j && j.error) || 'Модель не ответила.')}</p><div class="st-ai-acts"><button class="st-mini" data-a="back">Назад</button><button class="st-mini" data-a="again">Ещё раз</button></div></div>`;
    } else {
      ai.result = String(j.message?.content || '').trim();
      const ctxNote = j.context === 'windowed' ? 'публикация большая: учтены начало, заголовки и текст вокруг' : 'учтена вся публикация';
      const acts = aiActions(op);
      body.innerHTML = `<div class="st-ai-res">
        <div class="st-ai-rt">${esc(title)}<small>${esc(ctxNote)}</small></div>
        <div class="st-ai-out">${mdToHtml(ai.result) || '<p>(пустой ответ)</p>'}</div>
        <div class="st-ai-acts">
          ${acts.map(([a, label, main]) => `<button class="st-mini ${main ? 'primary' : ''}" data-a="${a}">${esc(label)}</button>`).join('')}
          <button class="st-mini" data-a="copy">Копировать</button>
          <button class="st-mini" data-a="again" title="Другой вариант">Ещё вариант</button>
          <button class="st-mini" data-a="back">Назад</button>
        </div></div>`;
    }
    body.querySelectorAll('[data-a]').forEach((b) => { b.onclick = () => aiAction(b.dataset.a); });
    aiPlace(...ai.anchor);
    body.querySelector('.primary, [data-a="again"]')?.focus();
  }
  // Текст результата для рамки: без разметки Markdown, абзацы — строками.
  const frameText = (md) => mdPlain(md).split('\n').map((l) => l.replace(/^\s*(?:[-*•–])\s+/, '• ').trimEnd()).join('\n').replace(/\n{2,}/g, '\n').trim();
  async function currentPage() {
    try { const ui = await PC.call('ui.inspect'); return Number.isInteger(ui.currentPage) ? ui.currentPage + 1 : 1; } catch { return 1; }
  }
  async function aiAction(a) {
    if (a === 'back') { aiMenu(ai.pop.querySelector('.st-ai-input').value); ai.pop.querySelector('.st-ai-foot').hidden = false; return; }
    if (a === 'again') { aiRun(ai.op, ai.custom); return; }
    if (a === 'copy') {
      const text = mdPlain(ai.result);
      try { await navigator.clipboard.writeText(text); } catch {
        const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
        try { document.execCommand('copy'); } catch { /* нет доступа к буферу */ }
        t.remove();
      }
      toast('Скопировано');
      return;
    }
    const sel = ai.sel || {};
    const text = frameText(ai.result);
    try {
      if (a === 'replace') {
        // Текст мог измениться, пока модель думала: заменяем, только если он на месте.
        const st = await PC.exec('story.get', { story: sel.story });
        if (sliceBytes(st.text, sel.start, sel.end) !== String(sel.storyText ? sliceBytes(sel.storyText, sel.start, sel.end) : sel.text)) {
          throw new Error('текст в рамке изменился, пока модель думала. Выделите его ещё раз');
        }
        await PC.exec('story.replaceRange', { story: sel.story, start: sel.start, end: sel.end, text });
      } else if (a === 'insertAfter') {
        const st = await PC.exec('story.get', { story: sel.story });
        const end = Math.min(sel.end, byteLen(st.text));
        await PC.exec('story.replaceRange', { story: sel.story, start: end, end, text: (end > 0 ? '\n' : '') + text });
      } else if (a === 'newFrame') {
        const r = await addTextFrame({ page: await currentPage(), text });
        if (r && r.id != null) await PC.exec('selection.set', { ids: [r.id] }).catch(() => {});
      }
      aiClose();
      toast('Готово. Отменить — Ctrl+Z');
    } catch (e) {
      toast('Не получилось: ' + e.message, true);
    }
  }
  window.addEventListener('aiindesign:ai', (e) => {
    const c = document.getElementById('designcraft_canvas');
    const r = c ? c.getBoundingClientRect() : { left: 0, top: 0 };
    const d = e.detail || {};
    aiOpen(r.left + (Number(d.x) || 0), r.top + (Number(d.y) || 0));
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && e.altKey && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const c = document.getElementById('designcraft_canvas');
      const r = c ? c.getBoundingClientRect() : { left: 0, top: 0, width: 800, height: 600 };
      aiOpen(r.left + Math.max(40, r.width / 2 - 200), r.top + Math.max(80, r.height / 4));
    }
  }, true);
  document.addEventListener('pointerdown', (e) => { if (ai.pop && !ai.pop.contains(e.target) && !ai.abort) aiClose(); }, true);

  // ------------------------------------------------------------------ тема
  // Тема редактора: фирменная (по умолчанию), светлая или тёмная. Панель — в тон.
  const THEMES = [['brand', 'Фирменная'], ['light', 'Светлая'], ['dark', 'Тёмная']];
  const systemDark = () => !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  function applyPanelTheme(themeId) {
    root.dataset.theme = themeId === 'brand' ? 'brand' : (themeId === 'dark' || (themeId === 'system' && systemDark()) ? 'dark' : 'light');
    document.documentElement.classList.toggle('studio-brand', themeId === 'brand');
    renderThemeMenu(themeId);
  }
  const syncBackdrop = () => {};
  function renderThemeMenu(current) {
    const menu = $('themeMenu');
    if (!menu) return;
    menu.innerHTML = THEMES.map((t) => `<button role="menuitemradio" aria-checked="${t[0] === current}" data-theme-id="${t[0]}">${esc(t[1])}</button>`).join('');
    menu.querySelectorAll('button').forEach((b) => { b.onclick = () => { toggleThemeMenu(false); setTheme(b.dataset.themeId); }; });
  }
  function toggleThemeMenu(open) {
    const menu = $('themeMenu');
    if (!menu) return;
    const show = open == null ? menu.hidden : open;
    menu.hidden = !show;
    $('theme').setAttribute('aria-expanded', String(show));
  }
  async function setTheme(themeId) {
    applyPanelTheme(themeId);
    store.set('theme', themeId);
    // Фирменная: панель и рамка страницы в цветах Dewiar, сам редактор — тёмный.
    if (PC.ready()) await PC.exec('window.brightness', { brightness: themeId === 'brand' ? 'dark' : themeId }).catch(() => {});
  }
  // Тема, которая сейчас в редакторе, как бы её ни выбрали (Окно › Яркость интерфейса, список в панели).
  async function watchTheme() {
    for (;;) {
      if (!document.hidden && PC.ready()) {
        try {
          const ui = await PC.call('ui.inspect');
          const id = ui && ui.ui && ui.ui.brightness;
          // Brand, Light, Dark; средние яркости InDesign панель показывает светлой или тёмной.
          if (typeof id === 'string') {
            const b = id.toLowerCase();
            const dark = b.includes('dark') || b === 'highcontrast';
            applyPanelTheme(dark && store.get('theme', 'brand') === 'brand' ? 'brand' : (dark ? 'dark' : 'light'));
          }
          // Заголовок вкладки браузера — имя публикации (окно браузера редактор сам не переименует).
          const docs = (ui && Array.isArray(ui.documents)) ? ui.documents : [];
          const cur = docs.length ? docs[docs.length - 1] : null;
          let doc = null;
          // Без открытых документов не спрашиваем: редактор написал бы ошибку в строке состояния.
          if (docs.length) { try { doc = await PC.call('document.inspect'); } catch { /* начальный экран */ } }
          const t = doc ? doc.title : (cur && cur.title);
          const dirty = doc ? doc.dirty : (cur && cur.dirty);
          // Для автосохранения «Моих файлов»: есть ли несохранённые изменения.
          window.dispatchEvent(new CustomEvent('aiindesign:dirty', { detail: { dirty: !!dirty } }));
          document.title = t ? `${t}${dirty ? ' •' : ''} — AI Вёрстка` : 'AI Вёрстка';
        } catch { /* не важно */ }
      }
      await sleep(2000);
    }
  }

  // ------------------------------------------------------------------ версия программы
  // Номер сборки — рядом с названием. Зелёная точка — открыта последняя сборка с сервера; если там уже новее,
  // номер превращается в кнопку «обновить».
  const Version = (() => {
    const mine = Number(document.documentElement.dataset.build) || 0;
    let date = '';
    let newest = mine;
    let asked = 0;
    const b = $('ver');
    function paint() {
      if (!mine) return;
      const old = newest > mine;
      b.hidden = false;
      b.classList.toggle('old', old);
      b.querySelector('span').textContent = old ? `${mine} → ${newest} обновить` : String(mine);
      b.title = old ? `Открыта сборка ${mine}, на сервере уже ${newest}. Нажмите, чтобы обновить страницу.` : `Сборка ${mine}${date ? ' от ' + date : ''}. Это последняя сборка на сервере.`;
      b.setAttribute('aria-label', b.title);
      $('fab').title = `AI Вёрстка, сборка ${mine}. Открыть помощника`;
    }
    async function check() {
      if (Date.now() - asked < 60000) return;
      asked = Date.now();
      try {
        const r = await fetch(fromRoot('index.php'), { cache: 'no-store', credentials: 'same-origin' });
        const m = r.ok && /data-build="(\d+)"/.exec(await r.text());
        if (m) { newest = Math.max(mine, Number(m[1])); paint(); }
      } catch { /* нет связи: проверим в другой раз */ }
    }
    b.onclick = () => {
      if (newest > mine) location.reload();
      else { asked = 0; check().then(() => { if (newest <= mine) toast(b.title); }); }
    };
    paint();
    fetch('studio/version.json', { cache: 'no-store' }).then((v) => (v.ok ? v.json() : null)).then((v) => { if (v && v.date) { date = String(v.date).split('-').reverse().join('.'); paint(); } }).catch(() => {});
    setTimeout(check, 4000);
    setInterval(check, 600000);
    window.addEventListener('focus', check);
    return { mine };
  })();

  async function status() {
    try {
      const r = await fetch(CFG.api, { credentials: 'same-origin' });
      const j = await r.json();
      if (j.ok) {
        if (Number(j.ctx) > 0) CTX = Number(j.ctx);
        if (j.source) $('sub').title = 'Откуда взята модель: ' + j.source;
        $('sub').textContent = 'Модель: ' + j.model;
      }
      else $('sub').textContent = j.login ? 'Нужно войти в систему' : (j.error || 'Нет связи с помощником');
    } catch {
      $('sub').textContent = 'Нет связи с сервером помощника';
    }
  }

  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(160, input.scrollHeight) + 'px'; }

  function mount() {
    document.body.appendChild(root);
    root.querySelectorAll('.st-seg button').forEach((b) => { b.onclick = () => setMode(b.dataset.mode); });
    $('eye').onclick = () => setEye(!attachScreen);
    initAgentMenu();
    $('hide').onclick = () => setOpen(false);
    $('fab').onclick = () => { setOpen(true); setBadge(false); };
    $('send').onclick = () => send();
    $('barBtn').onclick = () => setBar(!root.classList.contains('bar-open'));
    $('barSend').onclick = () => (busy ? send() : sendFromBar());
    $('barMode').onclick = () => setMode(mode === 'act' ? 'advice' : 'act');
    barInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); sendFromBar(); }
      if (e.key === 'Escape') { e.preventDefault(); setBar(false); }
    });
    $('clear').onclick = () => { if (!busy) { convo = []; showEmpty(); } };
    // Луна/солнце — между светлой и тёмной неоморфными; из фирменной — в светлую.
    $('theme').onclick = (e) => { e.stopPropagation(); toggleThemeMenu(); };
    document.addEventListener('pointerdown', (e) => { if (!e.target.closest || !e.target.closest('.st-theme-wrap')) toggleThemeMenu(false); }, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleThemeMenu(false); });
    input.addEventListener('input', autosize);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    });
    setMode(mode);
    setEye(attachScreen);
    applyPanelTheme('brand');
    showEmpty();
    status();
  }

  // После новых шрифтов документы перекомпонуются.
  const fontsChanged = () => PC.exec('font.reload').catch(() => {});
  // >>> webfonts-kit 1 >>> (общий для программ, где шрифты передаёт страница: правится в work/kit/webfonts.js)
  // ------------------------------------------------------------------ шрифты
  // В браузере нет системных шрифтов. Страница передаёт редактору: шрифты организации с сервера, открытые шрифты сборки
  // (двойники Calibri, Arial, Times New Roman…), а после разрешения — шрифты этого компьютера.
  const WebFonts = (() => {
    const add = async (name, bytes) => { try { const v = VC(); const r = v && v.addFont ? await v.addFont(name, bytes) : null; return (r && r.families) || []; } catch (e) { console.warn('шрифт ' + name, e); return []; } };
    const get = async (url) => { const r = await fetch(url, { credentials: 'same-origin' }); if (!r.ok) throw new Error('HTTP ' + r.status); return new Uint8Array(await r.arrayBuffer()); };
    // Файлы скачиваются вместе, а передаются сразу все: редактор пересобирает шрифты один раз, без мигания.
    async function pack(list) {
      const got = await Promise.all(list.map(([name, url]) => get(url).then((b) => [name, b], (e) => { console.warn('шрифт ' + name, e); return null; })));
      const out = [];
      for (const [name, b] of got.filter(Boolean)) out.push(...await add(name, b));
      return out;
    }
    async function start() {
      const loaded = [];
      try {
        const j = await (await fetch(CFG.files + '?action=fonts', { credentials: 'same-origin', cache: 'no-store' })).json();
        loaded.push(...await pack(((j && j.ok && j.fonts) || []).map((f) => [f.name, CFG.files + '?action=font&name=' + encodeURIComponent(f.name)])));
      } catch { /* нет входа или сервера — только шрифты сборки */ }
      try {
        const m = await (await fetch('fonts/manifest.json', { cache: 'no-cache' })).json();
        loaded.push(...await pack(((m && m.fonts) || []).map((f) => [f.file, 'fonts/' + encodeURIComponent(f.file)])));
      } catch { /* сборка без шрифтов */ }
      try {
        if (typeof window.queryLocalFonts === 'function' && (await navigator.permissions.query({ name: 'local-fonts' })).state === 'granted') await local(true);
      } catch { /* браузер без доступа к шрифтам */ }
      return loaded;
    }
    // Шрифты компьютера: сначала привычные для документов, потом остальные — пока хватает памяти.
    const FIRST = /^(arial|calibri|cambria|candara|century|consolas|constantia|corbel|courier|franklin|garamond|georgia|gost|isocpeur|isocteur|segoe ui|tahoma|times|trebuchet|verdana|aptos|bahnschrift|book antiqua|bookman|palatino|impact|comic sans|roboto|pt |open sans|montserrat|helvetica|futura|din)/i;
    const SKIP = /emoji|symbol|mdl2|fluent|wingdings|webdings|marlett|assets|hololens|noto sans cjk|yu gothic|ms gothic|simsun|mingliu|malgun|meiryo|jhenghei|yahei|nirmala|leelawadee|gadugi|ebrima|myanmar|sylfaen/i;
    const MAX_BYTES = 160 << 20;
    async function local(quiet) {
      if (typeof window.queryLocalFonts !== 'function') { toast('Этот браузер не показывает сайтам шрифты компьютера. Откройте в Chrome, Edge или Яндекс Браузере.', true); return []; }
      let faces = [];
      try { faces = await window.queryLocalFonts(); } catch (e) { if (!quiet) toast('Браузер не дал доступ к шрифтам: ' + (e.message || e), true); return []; }
      const good = faces.filter((f) => !SKIP.test(f.family));
      const order = [...good.filter((f) => FIRST.test(f.family)), ...good.filter((f) => !FIRST.test(f.family))];
      if (!order.length) { if (!quiet) toast('Разрешите сайту доступ к шрифтам (значок слева от адреса) и нажмите ещё раз.', true); return []; }
      if (!quiet) toast('Загружаю шрифты компьютера…');
      const families = new Set(); let total = 0; const batch = [];
      for (const f of order) {
        if (total > MAX_BYTES) break;
        try {
          const blob = await f.blob();
          if (!blob.size || blob.size > (24 << 20)) continue;
          total += blob.size;
          batch.push([f.postscriptName + '.ttf', new Uint8Array(await blob.arrayBuffer()), f.family]);
        } catch { /* файл не прочитался — берём следующий */ }
      }
      for (const [name, bytes, family] of batch) { await add('pc-' + name, bytes); families.add(family); }
      if (!quiet) toast(`Подключено шрифтов: ${families.size}. Они есть в списке «Шрифт».`);
      return [...families];
    }
    return { start, local };
  })();
  // <<< webfonts-kit <<<

  async function boot() {
    mount();
    // Ждём, пока WebAssembly загрузится и поставит window.aiindesign, а редактор запустится и начнёт отвечать.
    while (!PC.ready()) await sleep(200);
    for (let i = 0; i < 600; i++) {
      try { await PC.call('ui.inspect'); break; } catch { await sleep(300); }
    }
    Files.start();
    // Тема, выбранная в этом браузере раньше (редактор каждый раз начинает с фирменной).
    const saved = store.get('theme', 'brand');
    setTheme(saved);
    // Шрифты — до того, как пользователь откроет публикацию (открытые потом перекомпонуются).
    const fonts = Fonts.start();
    await sleep(300);
    root.classList.add('ready');
    if (store.get('open', CFG.openOnStart)) {
      setOpen(true);
      // Холст стал уже: страница — целиком в окне.
      setTimeout(() => PC.exec('view.fitPage').catch(() => {}), 700);
    }
    commands().catch(() => {});
    watchTheme();
    Gallery.start();
    fonts.then((n) => { if (n) console.info('AI Вёрстка: шрифтов загружено', n); });
  }

  // >>> paste-kit 1 >>> (общий для всех программ, кроме AI Фото, где свой: /studio/web/studio.js)
  // Снимок экрана или скопированная картинка: Ctrl+V вставляет её в документ, даже если курсор стоит в поле помощника.
  (() => {
    const drop = (file, x, y) => {
      const c = document.getElementById('designcraft_canvas');
      if (!c) throw new Error('редактор ещё не загрузился');
      const dt = new DataTransfer();
      dt.items.add(file);
      const r = c.getBoundingClientRect();
      const o = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width * x, clientY: r.top + r.height * y };
      for (const t of ['dragenter', 'dragover', 'drop']) c.dispatchEvent(new DragEvent(t, o));
    };
    const NAME = 'Снимок экрана.png';
    const put = async (data) => {
      const ui = await PC.call('ui.inspect').catch(() => null);
      if (ui && Array.isArray(ui.documents) && !ui.documents.length) { await PC.exec('file.new', {}); await sleep(400); }
      return PC.exec('edit.pasteImage', { base64: data, name: NAME });
    };
    const DONE = '';
    async function png(file) {
      if (file.type === 'image/png') return new File([file], NAME, { type: 'image/png' });
      const bmp = await createImageBitmap(file);
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      c.getContext('2d').drawImage(bmp, 0, 0);
      const b = await new Promise((done) => c.toBlob(done, 'image/png'));
      if (!b) throw new Error('картинку не удалось прочитать');
      return new File([b], NAME, { type: 'image/png' });
    }
    const b64 = (file) => new Promise((done, fail) => {
      const r = new FileReader();
      r.onload = () => done(String(r.result).split(',')[1] || '');
      r.onerror = () => fail(new Error('картинку не удалось прочитать'));
      r.readAsDataURL(file);
    });
    async function insert(file) {
      try {
        const f = await png(file);
        const data = await b64(f);
        try { await put(data, f); } catch (e) {
          // Документа ещё нет: создаём чистый и вставляем в него.
          if (!/no (open |active )?(document|drawing|workbook|presentation)|документ|disabled|not available|unavailable/i.test(String((e && e.message) || e))) throw e;
          await PC.exec('file.new', {});
          await sleep(400);
          await put(data, f);
        }
        if (DONE) toast(DONE);
        backToEditor();
      } catch (e) { toast('Не удалось вставить картинку: ' + ((e && e.message) || e), true); }
    }
    // Редактор узнаёт о Ctrl+V, только если в буфере не картинка: иначе он искал бы её в своём пустом буфере и ругался.
    let held = null;
    let swallow = false;
    let timer = 0;
    const flush = () => {
      clearTimeout(timer);
      const h = held;
      held = null;
      if (h) h.target.dispatchEvent(new KeyboardEvent('keydown', h.init));
    };
    window.addEventListener('keydown', (e) => {
      if (!e.isTrusted || e.code !== 'KeyV' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || !PC.ready() || root.contains(e.target)) return;
      e.stopImmediatePropagation();
      held = { target: e.target, init: { key: e.key, code: e.code, keyCode: e.keyCode, which: e.which, ctrlKey: e.ctrlKey, metaKey: e.metaKey, repeat: e.repeat, bubbles: true, cancelable: true, composed: true } };
      swallow = false;
      clearTimeout(timer);
      timer = setTimeout(flush, 150);
    }, true);
    window.addEventListener('keyup', (e) => {
      if (e.code !== 'KeyV' || !swallow) return;
      swallow = false;
      e.stopImmediatePropagation();
    }, true);
    window.addEventListener('paste', (e) => {
      const cd = e.clipboardData;
      if (!cd || !PC.ready() || (e.target.closest && e.target.closest('.st-fb, .st-ask, .st-files'))) { flush(); return; }
      // Скопировано вместе с текстом (из Word, Excel, с сайта) — вставляет сам редактор.
      const item = [...cd.types].includes('text/plain') ? null : [...cd.items].find((i) => i.kind === 'file' && i.type.startsWith('image/'));
      const file = item && item.getAsFile();
      if (!file) { flush(); return; }
      clearTimeout(timer);
      swallow = !!held;
      held = null;
      e.preventDefault();
      e.stopImmediatePropagation();
      insert(file);
    }, true);
  })();
  // <<< paste-kit 1 <<<

  // >>> feedback-kit 2 >>> (общий для всех программ: правится в ai-word/studio/build/feedback-kit, ставится apply.py)
  // ------------------------------------------------------------------ жук и лампочка: сообщения разработчику
  // «Жук» — сообщить об ошибке (со снимком экрана), «лампочка» — предложить идею. Сообщения уходят в
  // api/feedback.php и видны разработчику на его странице; ответы приходят в «Мои обращения».
  // Выключить: feedback: false в studio/config.js. Убрать кнопки поверх редактора: feedbackDock: false.
  const FB_APP = { id: 'ai-indesign', name: 'AI Вёрстка' };
  const FB_URL = CFG.feedback === false || CFG.feedback === '' ? '' : fromRoot(CFG.feedback || 'api/feedback.php');
  const FB_ICON = {
    bug: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="7" width="8" height="12" rx="4"/><path d="M9.5 7a2.5 2.5 0 0 1 5 0M12 11v8M8 11H4.5M8 15H4M8.6 17.8 5.5 20M16 11h3.5M16 15h4M15.4 17.8l3.1 2.2M9 5 7.5 3.5M15 5l1.5-1.5"/></svg>',
    idea: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>',
  };
  const fbErrors = []; // последние ошибки страницы — прикладываются к сообщению об ошибке
  const fbNoteError = (text) => { if (text) { fbErrors.push(new Date().toISOString().slice(11, 19) + ' ' + String(text).slice(0, 400)); if (fbErrors.length > 12) fbErrors.shift(); } };
  window.addEventListener('error', (e) => fbNoteError((e.message || 'ошибка') + (e.filename ? ' @ ' + String(e.filename).split('/').pop() + ':' + e.lineno : '')));
  window.addEventListener('unhandledrejection', (e) => fbNoteError('promise: ' + ((e.reason && (e.reason.message || e.reason)) || '')));
  // Падение редактора (panic) видно только в консоли: холст просто замирает. Говорим об этом человеку.
  const fbConsoleError = console.error.bind(console);
  console.error = (...a) => {
    fbConsoleError(...a);
    try {
      const t = a.map((x) => (x && x.message) || String(x)).join(' ');
      if (/panicked at|RuntimeError: unreachable/.test(t)) { fbNoteError('редактор упал: ' + t.slice(0, 600)); fbCrashed(); }
    } catch { /* журнал не должен мешать работе */ }
  };
  let fbUnread = 0;

  // Запрос к серверу сообщений. Ошибка несёт причину: login — кончился вход, big — сервер не принял такой размер,
  // hard — повторять бесполезно (сервер понял запрос и отказал).
  async function fbFetch(body) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 45000);
    const fail = (text, extra) => Object.assign(new Error(text), extra);
    let r;
    try {
      r = await fetch(FB_URL + (body ? '' : '?action=mine'), body
        ? { method: 'POST', credentials: 'same-origin', signal: stop.signal, headers: { 'Content-Type': 'application/json', 'X-Studio': '1' }, body: JSON.stringify(body) }
        : { credentials: 'same-origin', cache: 'no-store', signal: stop.signal });
    } catch { throw fail(navigator.onLine === false ? 'нет сети' : 'сервер не ответил', { net: true }); } finally { clearTimeout(timer); }
    const j = await r.json().catch(() => null);
    if (j && j.ok) return j;
    if (r.status === 401 || (r.redirected && /login/i.test(r.url))) throw fail('закончился вход в систему', { login: true });
    if (r.status === 413) throw fail('сообщение велико для сервера (413)', { big: true });
    throw fail((j && j.error) || 'сервер ответил ' + r.status, { hard: r.status === 400, big: !j && r.status === 400 });
  }

  // ---- неотправленные сообщения. Лежат в браузере и уходят сами, как только сервер снова их принимает; ящик общий
  // для всех наших программ (один сайт), поэтому сообщение дойдёт, даже если открыть потом другую программу.
  const FB_BOX = 'ai.feedback.outbox';
  let fbMemory = null;                                 // хранилище браузера недоступно или переполнено
  const fbBox = () => { if (fbMemory) return fbMemory; try { const a = JSON.parse(localStorage.getItem(FB_BOX) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
  function fbBoxSave(list) {
    fbMemory = null;
    for (const cut of [0, 1]) {
      try { localStorage.setItem(FB_BOX, JSON.stringify(cut ? list.map((x) => ({ ...x, body: { ...x.body, shot: '' } })) : list)); return; } catch { /* мало места — ещё раз без снимков */ }
    }
    fbMemory = list;
  }
  const fbDraft = (kind, text) => {
    const key = 'ai.feedback.draft.' + FB_APP.id + '.' + kind;
    try { if (text === undefined) return localStorage.getItem(key) || ''; if (text) localStorage.setItem(key, text); else localStorage.removeItem(key); } catch { /* без черновика */ }
    return '';
  };
  let fbMe = '';

  /** Уменьшает снимок так, чтобы всё сообщение прошло через обычный предел веб-сервера в 1 МБ. */
  async function fbFit(b64, limit) {
    let out = b64;
    for (const [side, q] of [[1600, 0.62], [1280, 0.55], [1000, 0.45], [760, 0.4]]) {
      if (!out || out.length <= limit) break;
      out = await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const k = Math.min(1, side / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', q).split(',')[1] || '');
        };
        img.onerror = () => resolve('');
        img.src = 'data:image/jpeg;base64,' + b64;
      });
    }
    return out && out.length <= limit ? out : '';
  }

  /** Отправляет сообщение; если мешает размер — ещё раз с маленьким снимком и без него. */
  async function fbDeliver(body) {
    try { return await fbFetch(body); } catch (e) {
      if (!e.big && !(e.net && body.shot)) throw e;
      if (body.shot) {
        try { return await fbFetch({ ...body, shot: await fbFit(body.shot, 120000) }); } catch (e2) { if (!e2.big && !e2.net) throw e2; }
      }
      return fbFetch({ ...body, shot: '', chat: [], trace: [], meta: { ...body.meta, cut: 'снимок и разговор не прошли: ' + e.message } });
    }
  }

  let fbFlushing = false;
  async function fbFlush(loud) {
    if (fbFlushing || !FB_URL) return;
    const wait = fbBox();
    if (!wait.length) return;
    fbFlushing = true;
    let sent = 0;
    try {
      for (const it of wait) {
        if (it.me && fbMe && it.me !== fbMe) continue;   // писал другой человек за этим же компьютером
        try {
          await fbDeliver({ ...it.body, meta: { ...it.body.meta, delayed: `написано ${it.at}, не уходило: ${it.why} (попыток: ${it.tries})` } });
          sent += 1;
          fbBoxSave(fbBox().filter((x) => x.body.cid !== it.body.cid));
        } catch (e) {
          fbBoxSave(fbBox().map((x) => (x.body.cid === it.body.cid ? { ...x, tries: x.tries + 1, why: e.message } : x)).filter((x) => !(e.hard && x.body.cid === it.body.cid && x.tries > 5)));
          if (loud) toast('Пока не отправляется: ' + e.message, true);
          break;
        }
      }
    } finally { fbFlushing = false; }
    if (sent) toast(sent === 1 ? 'Сохранённое сообщение отправлено' : 'Сохранённые сообщения отправлены: ' + sent);
  }

  let fbCrashShown = false;
  function fbCrashed() {
    if (fbCrashShown || !FB_URL) return;
    fbCrashShown = true;
    root.classList.add('st-fb-late');
    const bar = document.createElement('div');
    bar.className = 'st-fb-crash';
    bar.setAttribute('role', 'alert');
    bar.innerHTML = '<span><b>Редактор остановился из-за внутренней ошибки.</b> Расскажите, что вы делали перед этим, — так мы её исправим.</span><button data-c="bug" class="st-fb-primary">Сообщить</button><button data-c="again">Перезагрузить</button><button data-c="hide" aria-label="Скрыть">×</button>';
    bar.onclick = (e) => {
      const c = e.target.closest('[data-c]');
      if (!c) return;
      if (c.dataset.c === 'bug') fbOpen('bug');
      else if (c.dataset.c === 'again') location.reload();
      else bar.remove();
    };
    root.appendChild(bar);
  }

  /** Разговор с помощником, как его видел человек, — последние реплики и шаги. */
  const fbChat = () => [...root.querySelectorAll('.st-msg, .st-act')].slice(-24).map((e) => ({
    who: e.classList.contains('user') ? 'человек' : e.classList.contains('st-act') ? (e.classList.contains('fail') ? 'шаг (ошибка)' : 'шаг') : e.classList.contains('err') ? 'ошибка' : 'помощник',
    text: e.textContent.trim().slice(0, 900),
  })).filter((x) => x.text);

  /** Снимок окна редактора покрупнее, чем для модели: на нём должны читаться подписи. */
  async function fbShot() {
    const keep = CFG.screenshotMax;
    CFG.screenshotMax = 1920;
    // Окно целиком средствами редактора (там, где помощнику обычно показывают не окно, а кадр или холст).
    const whole = async () => {
      try {
        const r = await withTimeout(PC.call('ui.screenshot', {}), 9000, 'снимок');
        const b64 = r && (r.png || r.pngBase64 || r.png_base64 || r.base64 || r.data);
        return typeof b64 === 'string' && b64.length > 100 ? await downscale('data:image/png;base64,' + b64) : null;
      } catch { return null; }
    };
    const usual = async () => { try { return await screenshot(); } catch { return null; } };
    try {
      const first = FB_APP.id === 'ai-aftereffects' ? whole : usual;
      return (await first()) || (await (first === whole ? usual : whole)());
    } finally { CFG.screenshotMax = keep; }
  }

  function fbMeta() {
    const sub = root.querySelector('[data-ref="sub"]');
    const lastErr = [...root.querySelectorAll('.st-msg.err')].pop();
    return {
      url: location.pathname + location.search,
      browser: navigator.userAgent,
      window: window.innerWidth + '×' + window.innerHeight + ' @' + (window.devicePixelRatio || 1),
      language: navigator.language || '',
      theme: root.dataset.theme || '',
      panel: root.classList.contains('open') ? 'открыта' : 'свёрнута',
      assistant: sub ? sub.textContent : '',
      assistantError: lastErr ? lastErr.textContent.slice(0, 400) : '',
      pageErrors: fbErrors.slice(),
    };
  }

  function fbDialog(html, label) {
    root.querySelector('.st-fb')?.remove();
    const box = document.createElement('div');
    box.className = 'st-fb';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', label);
    box.innerHTML = `<div class="st-fb-box">${html}</div>`;
    const close = () => box.remove();
    // Щелчок мимо окна закрывает его, только если терять нечего.
    box.addEventListener('mousedown', (e) => { const t = box.querySelector('textarea'); if (e.target === box && !(t && t.value.trim())) close(); });
    box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); });
    box.addEventListener('keyup', (e) => e.stopPropagation());
    box.addEventListener('keypress', (e) => e.stopPropagation());
    for (const ev of ['paste', 'copy', 'cut', 'wheel']) box.addEventListener(ev, (e) => e.stopPropagation());
    root.appendChild(box);
    return { box, close };
  }

  function fbOpen(kind) {
    if (!FB_URL) return;
    const bug = kind === 'bug';
    const { box, close } = fbDialog(`
      <div class="st-fb-head"><span class="st-fb-ico ${kind}">${FB_ICON[kind]}</span><b>${bug ? 'Сообщить об ошибке' : 'Предложить идею'}</b><button class="st-fb-x" data-fb="close" aria-label="Закрыть">×</button></div>
      <textarea data-fb="text" rows="5" maxlength="6000" placeholder="${bug ? 'Что вы делали и что пошло не так? Чем подробнее, тем быстрее исправим.' : 'Чего не хватает или что сделать удобнее?'}"></textarea>
      <label class="st-fb-check"><input type="checkbox" data-fb="withShot" ${bug ? 'checked' : ''}> Приложить снимок экрана</label>
      <div class="st-fb-shot" data-fb="shot"><span>Делаю снимок…</span></div>
      <label class="st-fb-check" data-fb="chatRow" hidden><input type="checkbox" data-fb="withChat" ${bug ? 'checked' : ''}> Приложить разговор с помощником (последние сообщения)</label>
      <p class="st-fb-hint">Сообщение${bug ? ', снимок и сведения о браузере' : ''} получит разработчик ${esc(FB_APP.name)}. Если на экране или в разговоре есть то, что нельзя показывать посторонним, снимите галочки.</p>
      <p class="st-fb-err" data-fb="err" hidden></p>
      <div class="st-fb-actions"><button data-fb="mine" class="st-fb-link">Мои обращения</button><span></span><button data-fb="close">Отмена</button><button data-fb="send" class="st-fb-primary">Отправить</button></div>`,
    bug ? 'Сообщить об ошибке' : 'Предложить идею');
    const q = (name) => box.querySelector(`[data-fb="${name}"]`);
    let shot = null;
    const showShot = () => {
      const on = q('withShot').checked;
      q('shot').hidden = !on;
      if (on) q('shot').innerHTML = shot ? `<img alt="Снимок экрана" src="data:image/jpeg;base64,${shot}">` : (shot === false ? '<span>Снимок сделать не удалось — опишите словами, что на экране.</span>' : '<span>Делаю снимок…</span>');
    };
    showShot();
    // Снимок не должен задерживать отправку: редактор мог и зависнуть.
    withTimeout(fbShot(), 12000, 'снимок').catch(() => null).then((s) => (s ? fbFit(s, 560000) : null)).then((s) => { shot = s || false; if (box.isConnected) showShot(); });
    const chat = fbChat();
    q('chatRow').hidden = !chat.length;
    q('text').value = fbDraft(kind);
    q('text').oninput = () => fbDraft(kind, q('text').value.trim());
    q('withShot').onchange = showShot;
    box.querySelectorAll('[data-fb="close"]').forEach((b) => { b.onclick = close; });
    q('mine').onclick = () => { close(); fbMine(); };
    q('send').onclick = async () => {
      const text = q('text').value.trim();
      if (text.length < 3) { q('text').focus(); toast('Напишите пару слов', true); return; }
      q('send').disabled = true;
      q('send').textContent = 'Отправляю…';
      q('err').hidden = true;
      const talk = q('withChat').checked && chat.length;
      const body = {
        action: 'send', kind, text, app: FB_APP.id, appName: FB_APP.name, cid: Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
        build: document.documentElement.dataset.build || '',
        shot: q('withShot').checked && shot ? shot : '',
        chat: talk ? chat : [],
        trace: talk && typeof agentTrace !== 'undefined' ? agentTrace.slice(-8) : [],
        meta: fbMeta(),
      };
      try {
        await fbDeliver(body);
        close();
        toast(bug ? 'Спасибо! Сообщение об ошибке отправлено' : 'Спасибо! Идея отправлена');
      } catch (e) {
        if (e.hard) {
          q('send').disabled = false;
          q('send').textContent = 'Отправить';
          q('err').textContent = 'Не отправилось: ' + e.message;
          q('err').hidden = false;
          return;
        }
        fbBoxSave([...fbBox(), { me: fbMe, at: new Date().toLocaleString('ru-RU'), tries: 1, why: e.message, body }].slice(-20));
        box.querySelector('.st-fb-box').innerHTML = `<div class="st-fb-head"><b>Сообщение сохранено</b></div>
          <p>Сейчас оно не ушло: ${esc(e.message)}. Ничего писать заново не нужно — отправлю само, ${e.login ? 'как только вы снова войдёте в систему' : 'как только сервер его примет'}.</p>
          <div class="st-fb-actions">${e.login ? '<a href="/login" target="_blank" rel="noopener">Войти в новой вкладке</a>' : ''}<span></span><button data-fb="ok" class="st-fb-primary">Понятно</button></div>`;
        box.querySelector('[data-fb="ok"]').onclick = close;
      }
      fbDraft(kind, '');
      fbErrors.length = 0;
    };
    setTimeout(() => q('text').focus(), 30);
  }

  async function fbMine() {
    if (!FB_URL) return;
    const { box, close } = fbDialog(`
      <div class="st-fb-head"><b>Мои обращения</b><button class="st-fb-x" data-fb="close" aria-label="Закрыть">×</button></div>
      <div class="st-fb-list" data-fb="list"><p class="st-fb-hint">Загрузка…</p></div>
      <div class="st-fb-actions"><button data-fb="bug">${FB_ICON.bug} Ошибка</button><button data-fb="idea">${FB_ICON.idea} Идея</button><span></span><button data-fb="close">Закрыть</button></div>`, 'Мои обращения');
    box.querySelectorAll('[data-fb="close"]').forEach((b) => { b.onclick = close; });
    box.querySelector('[data-fb="bug"]').onclick = () => { close(); fbOpen('bug'); };
    box.querySelector('[data-fb="idea"]').onclick = () => { close(); fbOpen('idea'); };
    const list = box.querySelector('[data-fb="list"]');
    const waiting = () => fbBox().map((x) => `<div class="st-fb-item"><div class="st-fb-meta"><span>${esc(x.body.appName || '')} · ${esc(x.at)}</span><span class="st-fb-state question">Ждёт отправки: ${esc(x.why)}</span></div><div class="st-fb-text">${esc(x.body.text)}</div></div>`).join('');
    try {
      await fbFlush(true);
      const j = await fbFetch();
      const day = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }); };
      list.innerHTML = waiting() + (j.items.length ? j.items.map((it) => `
        <div class="st-fb-item${it.reply && !it.replySeen ? ' fresh' : ''}">
          <div class="st-fb-meta"><span class="st-fb-ico ${it.kind === 'idea' ? 'idea' : 'bug'}">${FB_ICON[it.kind === 'idea' ? 'idea' : 'bug']}</span><span>${esc(it.appName || '')} · ${esc(day(it.created))}</span>
            <span class="st-fb-state${it.reply ? ' ' + esc(it.reply.status) : ''}">${it.reply ? esc(j.statuses[it.reply.status] || 'Ответ') : 'Получено, ждёт ответа'}</span></div>
          <div class="st-fb-text">${esc(it.text)}</div>
          ${it.reply && (it.reply.text || it.reply.build) ? `<div class="st-fb-reply"><b>Ответ разработчика${it.reply.build ? ' · ' + esc(it.reply.build) : ''}</b>${esc(it.reply.text || '')}</div>` : ''}
        </div>`).join('') : fbBox().length ? '' : '<p class="st-fb-hint">Пока ничего. Нашли ошибку — нажмите «жука», есть идея — «лампочку»: сообщение уйдёт разработчику, а ответ появится здесь.</p>');
      const fresh = j.items.filter((it) => it.reply && !it.replySeen).map((it) => it.id);
      if (fresh.length) fbFetch({ action: 'seen', ids: fresh }).then(() => fbBadge(0)).catch(() => {});
    } catch (e) {
      list.innerHTML = waiting() + `<p class="st-fb-hint">Не удалось загрузить: ${esc(e.message)}</p>`;
    }
  }

  function fbBadge(n) {
    fbUnread = n;
    root.querySelectorAll('.st-fb-badge').forEach((b) => { b.hidden = !n; b.textContent = n > 9 ? '9+' : String(n); });
  }

  function fbCheck() {
    if (!FB_URL || document.hidden) return;
    fbFetch().then((j) => {
      fbMe = j.me || fbMe;
      fbFlush();
      const was = fbUnread;
      fbBadge(j.unread || 0);
      if (j.unread > was) toast(j.unread === 1 ? 'Разработчик ответил на ваше обращение' : 'Есть ответы на ваши обращения');
    }).catch(() => {});
  }

  (function fbInit(attempt) {
    if (!FB_URL) return;
    const foot = root && root.querySelector('.st-foot');
    if (!foot) { if (attempt < 40) setTimeout(() => fbInit(attempt + 1), 250); return; }
    if (root.querySelector('.st-fb-row')) return;
    const row = document.createElement('div');
    row.className = 'st-fb-row';
    row.innerHTML = `<button data-fb="bug" title="Сообщить об ошибке: снимок экрана и ваш комментарий уйдут разработчику">${FB_ICON.bug}<span>Ошибка</span></button>`
      + `<button data-fb="idea" title="Предложить идею: чего не хватает, что сделать удобнее">${FB_ICON.idea}<span>Идея</span></button>`
      + '<button data-fb="mine" class="st-fb-link" title="Ваши сообщения и ответы разработчика">Мои обращения<i class="st-fb-badge" hidden></i></button>';
    foot.insertAdjacentElement('afterend', row);
    // Пара кнопок поверх редактора — пока панель свёрнута.
    if (CFG.feedbackDock !== false) {
      const dock = document.createElement('div');
      dock.className = 'st-fb-dock';
      dock.innerHTML = `<button data-fb="bug" title="Сообщить об ошибке" aria-label="Сообщить об ошибке">${FB_ICON.bug}<i class="st-fb-badge" hidden></i></button>`
        + `<button data-fb="idea" title="Предложить идею" aria-label="Предложить идею">${FB_ICON.idea}</button>`;
      root.appendChild(dock);
    }
    root.addEventListener('click', (e) => {
      const b = e.target.closest('.st-fb-row [data-fb], .st-fb-dock [data-fb]');
      if (!b) return;
      if (b.dataset.fb === 'mine' || (fbUnread > 0 && b.closest('.st-fb-dock') && b.dataset.fb === 'bug')) fbMine();
      else fbOpen(b.dataset.fb);
    });
    setTimeout(fbCheck, 4000);
    setInterval(fbCheck, 10 * 60 * 1000);
    // Неотправленное — чаще: каждую минуту, при возвращении на вкладку и когда появилась сеть.
    setInterval(() => { if (fbBox().length) fbFlush(); }, 60000);
    for (const ev of ['online', 'focus']) window.addEventListener(ev, () => { if (fbBox().length) fbFlush(); });
    // Редактор так и не загрузился — «жук» нужен именно сейчас.
    setTimeout(() => { if (!root.classList.contains('ready')) root.classList.add('st-fb-late'); }, 25000);
  })(0);
  // <<< feedback-kit <<<

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

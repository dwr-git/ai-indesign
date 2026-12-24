#!/usr/bin/env python3
"""Готовит исходный проект (DesignCraft) к сборке AI Вёрстка. Запускается перед trunk (packaging/web/package.sh).

Исходный код в репозитории лежит БЕЗ наших правок — ровно как в storytold/designcraft (ревизия в
studio/UPSTREAM). Всё, чем AI Вёрстка отличается внутри редактора, — точечные замены ниже; они делаются в
рабочей копии на машине сборки. Обновление на свежий исходный проект: заменить дерево исходников, оставить
studio/, apps/designcraft-web-boot/ и .github/, запустить сборку. Если исходный проект изменил место,
которое мы правим, сборка остановится здесь и назовёт его.

Русский перевод исходного проекта (crates/ui-egui/src/i18n/ru.rs) дополняется нашими строками
(studio/i18n/ru-extra.rs — таблица прошлых выпусков), которых в нём нет.

Повторный запуск ничего не портит: сделанная замена распознаётся и пропускается.
"""
import re
import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
NAME = 'AI Вёрстка'
UPSTREAM_NAME = 'DesignCraft'
# Адрес-метка: по нему страница (studio/web/studio.js) узнаёт «Все приложения» и уходит на homeUrl.
HOME_MARK = 'https://studio.invalid/home'
done = []


def stop(path, what, detail):
    sys.exit(f'prepare.py: {path}: «{what}» — {detail}. Исходный проект изменил это место: поправьте studio/build/prepare.py.')


def edit(path, old, new, what, count=1):
    p = ROOT / path
    s = p.read_text(encoding='utf-8')
    grows = old in new  # замена дописывает к старому тексту: сделана, если новый текст уже есть
    if (new in s) if grows else (old not in s and (not new or new in s)):
        done.append(f'= {what}')
        return
    if s.count(old) != count:
        stop(path, what, f'ожидалось {count} вхождений, найдено {s.count(old)}')
    p.write_text(s.replace(old, new), encoding='utf-8')
    done.append(f'+ {what}')



W = 'apps/designcraft-web/src/'
U = 'crates/ui-egui/src/'

# 1. Мост страницы: window.aiindesign (studio/bridge/studio_bridge.rs — наш файл).
shutil.copyfile(ROOT / 'studio/bridge/studio_bridge.rs', ROOT / W / 'studio_bridge.rs')
edit(W + 'main.rs', '#[cfg(target_arch = "wasm32")]\nmod web;', '#[cfg(target_arch = "wasm32")]\nmod studio_bridge;\n\n#[cfg(target_arch = "wasm32")]\nmod web;',
     'мост страницы')
edit('apps/designcraft-web/Cargo.toml', 'log = { workspace = true }\n', 'log = { workspace = true }\ndesigncraft-fonts = { workspace = true }\n',
     'шрифты со страницы (addFont)')
edit(W + 'web.rs',
     'let mut app = DesignApp::new(Session::new(), services(inbox.clone(), cc.egui_ctx.clone()));',
     'let (studio_tx, studio_rx) = std::sync::mpsc::channel();\n'
     '                    let mut app = DesignApp::new(Session::new(), services(inbox.clone(), cc.egui_ctx.clone())).with_control(studio_rx);\n'
     '                    crate::studio_bridge::connect(studio_tx, inbox.clone(), cc.egui_ctx.clone());\n'
     '                    if let Err(e) = crate::studio_bridge::install() {\n'
     '                        log::warn!("the page bridge is not installed: {e:?}");\n'
     '                    }',
     'помощник управляет редактором')
# 2. Сохранения отдаются странице («Мои файлы» на сервере), если она их берёт; экспорт скачивается.
edit(W + 'web.rs',
     'write: Some(Box::new(|name: &str, bytes: &[u8]| download(name, bytes))),',
     'write: Some(Box::new(|name: &str, bytes: &[u8]| if crate::studio_bridge::takes(name, bytes) { Ok(()) } else { download(name, bytes) })),',
     'сохранения — странице')
edit(W + 'web.rs',
     'download: Some(Box::new(|name: &str, bytes: &[u8]| download(name, bytes))),',
     'download: Some(Box::new(|name: &str, bytes: &[u8]| if crate::studio_bridge::takes(name, bytes) { Ok(()) } else { download(name, bytes) })),',
     'сохранения из меню — странице')
# 3. Русский интерфейс с первого кадра (?lang в адресе оставляет выбор из настроек).
edit(W + 'web.rs',
     'app.install_framework(&cc.egui_ctx);\n',
     'app.install_framework(&cc.egui_ctx);\n'
     '                    if !has_query_flag(&query(), "lang") {\n'
     '                        let _ = app.run("app.language", serde_json::json!({"lang": "ru"}));\n'
     '                    }\n',
     'русский по умолчанию')

# 4. Наружу программа не ссылается; кнопка в шапке — «Все приложения».
for const, old in [('DISCORD', 'https://discord.gg/artcraft'), ('WEBSITE', 'https://getartcraft.com'), ('APP_PAGE', 'https://getartcraft.com/apps/designcraft'),
                   ('GITHUB', 'https://github.com/storytold/designcraft'), ('ISSUES', 'https://github.com/storytold/designcraft/issues')]:
    edit('crates/engine/src/links.rs', f'pub const {const}: &str = "{old}";', f'pub const {const}: &str = "{"https://studio.invalid/bug" if const == "ISSUES" else HOME_MARK}";', f'ссылка {const}')
# Стартовый экран: без блока о чужом сообществе и его логотипа — сразу недавние файлы и размеры.
_p = ROOT / U / 'chrome/start_screen.rs'
_s = _p.read_text(encoding='utf-8')
_a = _s.find('                GroupBox::new(tr("Join the ArtCraft community"), None)')
_b = _s.find('                if !rows.is_empty() {', _a)
if _a < 0:
    done.append('= стартовый экран без блока сообщества')
elif _b < 0:
    stop(U + 'chrome/start_screen.rs', 'блок сообщества', 'не нашёл конца')
else:
    _s = _s[:_a] + _s[_b:]
    for _u in ('    use craft_ui_panels::sections::GroupBox;\n',):
        _s = _s.replace(_u, '')
    _s = _s.replace('use craft_ui_widgets::buttons::{Button, Link};', 'use craft_ui_widgets::buttons::Button;').replace('use craft_ui_widgets::display::{Picture, PictureSize, Shade, Text};', 'use craft_ui_widgets::display::{Shade, Text};').replace('    use craft_ui_widgets::list::{ThumbAspect, ThumbSize};\n', '')
    _p.write_text(_s, encoding='utf-8')
    done.append('+ стартовый экран без блока сообщества')
# Размеры: сначала А4 и другие привычные, всё в миллиметрах; новый документ — А4. (Исходный проект начинает с Letter в пиках.)
_p = ROOT / 'crates/doc/src/build.rs'
_s = _p.read_text(encoding='utf-8')
_a = _s.find('pub const PRESETS: &[Preset] = &[\n')
_b = _s.find('    Preset { name: "Web 1920 × 1080"', _a)
if _a < 0 or _b < 0:
    stop('crates/doc/src/build.rs', 'размеры страниц', 'не нашёл PRESETS')
_mm = [('A4', 210, 297), ('A5', 148, 210), ('A3', 297, 420), ('A6', 105, 148), ('Визитка', 90, 50), ('Еврофлаер', 99, 210), ('Квадрат', 210, 210), ('B5', 176, 250), ('A2', 420, 594), ('A1', 594, 841), ('A0', 841, 1189)]
_rows = ''.join(f'    Preset {{ name: "{n}", intent: Intent::Print, width: {w}.0 * MM, height: {h}.0 * MM, units: Unit::Millimeters }},\n' for n, w, h in _mm)
_rows += ''.join(f'    Preset {{ name: "{n}", intent: Intent::Print, width: {w}, height: {h}, units: Unit::Millimeters }},\n' for n, w, h in
                 [('Letter', '612.0', '792.0'), ('Legal', '612.0', '1008.0'), ('Tabloid', '792.0', '1224.0')])
_s = _s[:_a] + 'pub const PRESETS: &[Preset] = &[\n' + _rows + _s[_b:]
_p.write_text(_s, encoding='utf-8')
done.append('+ размеры страниц: А4 первым, миллиметры')
edit('crates/doc/src/build.rs', '            title: "Untitled-1".into(),\n            intent: Intent::Print,\n            width: 612.0,\n            height: 792.0,', '            title: "Без имени-1".into(),\n            intent: Intent::Print,\n            width: 210.0 * MM,\n            height: 297.0 * MM,', 'новый документ — А4')
edit('crates/doc/src/build.rs', '            margins: Margins::uniform(36.0),\n            bleed: [0.0; 4],\n            slug: [0.0; 4],\n            units: Unit::Picas,', '            margins: Margins::uniform(12.7 * MM),\n            bleed: [0.0; 4],\n            slug: [0.0; 4],\n            units: Unit::Millimeters,', 'новый документ — миллиметры')
edit('crates/engine/src/lib.rs', '            horizontal_units: designcraft_geom::Unit::Picas,\n            vertical_units: designcraft_geom::Unit::Picas,', '            horizontal_units: designcraft_geom::Unit::Millimeters,\n            vertical_units: designcraft_geom::Unit::Millimeters,', 'единицы по умолчанию — миллиметры')
edit('crates/engine/src/lib.rs', 'format!("Untitled-{}", self.untitled.saturating_add(1))', 'format!("Без имени-{}", self.untitled.saturating_add(1))', 'имя нового документа')

# Имена, значок, единицы по-русски; в списке шрифтов двойники стоят под привычными именами («Arial — Liberation Sans»).
edit('crates/engine/src/cmd/file/new.rs', 'unwrap_or_else(|| format!("Untitled-{}", s.untitled))', 'unwrap_or_else(|| format!("Без имени-{}", s.untitled))', 'имя нового документа из окна')
edit('crates/engine/src/cmd/history.rs', 'inner.title = format!("Untitled-{}", s.untitled);', 'inner.title = format!("Без имени-{}", s.untitled);', 'имя документа из журнала')
edit('crates/doc/src/build.rs', 'name: "Layer 1".into(),', 'name: "Слой 1".into(),', 'первый слой — «Слой 1»')
edit('crates/engine/src/cmd/layout/registry.rs', 'format!("Layer {}", n + 1)', 'format!("Слой {}", n + 1)', 'новые слои — «Слой N»')
edit('crates/ui-egui/src/chrome/app_bar.rs', 'include_bytes!("../../../../assets/app-icon/hicolor/128x128/apps/ai.storyteller.designcraft.png")', 'include_bytes!("../../../../studio/web/apple-touch-icon.png")', 'значок в шапке')
edit('crates/geom/src/units.rs', '            Unit::Millimeters => " mm",\n            Unit::Centimeters => " cm",\n', '            Unit::Millimeters => " мм",\n            Unit::Centimeters => " см",\n', 'единицы: мм и см')
edit('crates/geom/src/units.rs', '        "mm" | "millimeter" |', '        "mm" | "мм" | "millimeter" |', 'единицы: ввод «мм»')
edit('crates/geom/src/units.rs', '        "cm" | "centimeter" |', '        "cm" | "см" | "centimeter" |', 'единицы: ввод «см»')
edit('crates/fonts/src/group.rs', '''            Some(n) if !english => n,
            _ => &self.family,
        }
    }
''', '''            Some(n) if !english => n,
            // Studio: the open fonts with the widths of the usual ones are listed under the usual names.
            _ => match self.family.as_str() {
                "Liberation Sans" => "Arial — Liberation Sans",
                "Liberation Serif" => "Times New Roman — Liberation Serif",
                "Liberation Mono" => "Courier New — Liberation Mono",
                "Carlito" => "Calibri — Carlito",
                own => own,
            },
        }
    }
''', 'шрифты: привычные имена')
edit('crates/fonts/src/group.rs', 'query.is_empty() || self.family.to_lowercase().contains(query) ||', 'query.is_empty() || self.family.to_lowercase().contains(query) || self.label(true).to_lowercase().contains(query) ||', 'шрифты: поиск по привычному имени')
edit(U + 'chrome/app_bar.rs', 'format!("DesignCraft — {}", crate::rtl::isolate(&d.title()))', 'format!("{}", crate::rtl::isolate(&d.title()))', 'в шапке — имя документа')
edit(U + 'chrome/app_bar.rs', 'None => ("DesignCraft".to_string(), false),', f'None => ("{NAME}".to_string(), false),', 'название в шапке')
# Кнопка «Все приложения» — плитка вместо «собеседника» чужого сообщества.
_p = ROOT / U / 'about.rs'
_s = _p.read_text(encoding='utf-8')
_a = _s.find('pub fn paint_chat_icon(')
_b = _s.find('\n}\n', _a)
if _a < 0 or _b < 0:
    stop(U + 'about.rs', 'значок «Все приложения»', 'не нашёл paint_chat_icon')
_p.write_text(_s[:_a] + """pub fn paint_chat_icon(p: &egui::Painter, c: egui::Pos2, s: f32, color: Color32) {
    for (x, y) in [(-1.0, -1.0), (1.0, -1.0), (-1.0, 1.0), (1.0, 1.0)] {
        p.rect_filled(Rect::from_center_size(c + vec2(x, y) * (s * 0.24), vec2(s, s) * 0.38), s * 0.09, color);
    }
}
""".rstrip('\n') + _s[_b + 2:], encoding='utf-8')
done.append('+ значок «Все приложения»')

# 5. Значок программы — наш.
edit(U + 'lib.rs', '../../../assets/app-icon/hicolor/128x128/apps/ai.storyteller.designcraft.png', '../../../studio/web/apple-touch-icon.png', 'значок программы')

# 5a. Название программы в заголовке окна и сообщениях (id, имена файлов и ключи настроек не трогаем).
edit(U + 'channel.rs', 'Self::Stable => "DesignCraft",', f'Self::Stable => "{NAME}",', 'название в заголовке')
edit(U + 'framework_host.rs', 'AppInfo { id: "designcraft", name: "DesignCraft",', f'AppInfo {{ id: "designcraft", name: "{NAME}",', 'название для окон')

# 6. Русский перевод: название программы и наши строки, которых в исходном переводе нет.
ROW = re.compile(r'^\s*\("((?:[^"\\]|\\.)*)",\s*"((?:[^"\\]|\\.)*)"\),\s*$')
ru = ROOT / U / 'i18n/ru.rs'
s = ru.read_text(encoding='utf-8')
start = s.find('pub(super) const TABLE: &[(&str, &str)] = &[')
end = s.find('\n];', start)
if start < 0 or end < 0:
    stop(U + 'i18n/ru.rs', 'таблица перевода', 'TABLE не найдена')
table = s[start:end].split('\n')
have = set()
changed = 0
for i, line in enumerate(table):
    m = ROW.match(line)
    if not m:
        continue
    have.add(m.group(1))
    if UPSTREAM_NAME in m.group(2):
        table[i] = line[:m.start(2)] + m.group(2).replace(UPSTREAM_NAME, NAME) + line[m.end(2):]
        changed += 1
extra = []
for line in (ROOT / 'studio/i18n/ru-extra.rs').read_text(encoding='utf-8').split('\n'):
    m = ROW.match(line)
    if m and m.group(1) not in have and m.group(2):
        have.add(m.group(1))
        extra.append(f'    ("{m.group(1)}", "{m.group(2).replace(UPSTREAM_NAME, NAME)}"),')
if UPSTREAM_NAME not in have:
    extra.append(f'    ("{UPSTREAM_NAME}", "{NAME}"),')
ru.write_text(s[:start] + '\n'.join(table + extra) + s[end:], encoding='utf-8')
done.append(f'+ переводы: название в {changed} строках, добавлено наших строк: {len(extra)}')

# === Фирменная тема внутри редактора ===

# Фирменная тема внутри редактора (studio/bridge/dwr_theme.rs, один на все наши программы): тёмная тема получает
# графитовые поверхности и приглушённый фиолетовый акцент, пока на странице выбрана «Фирменная».
U = 'crates/ui-egui/src/'
shutil.copyfile(ROOT / 'studio/bridge/dwr_theme.rs', ROOT / U / 'dwr_theme.rs')
edit(U + 'lib.rs', 'pub mod theme;\n', 'pub mod theme;\npub mod dwr_theme;\n', 'фирменная тема: модуль')
PAGE_BRAND = 'eframe::web_sys::window().and_then(|w| w.document()).and_then(|d| d.document_element()).is_some_and(|e| e.class_name().split_whitespace().any(|c| c == "studio-brand"))'


def brand_tokens(path, keep=(), **kinds):
    """Метод Tokens::brand(): каждое поле-цвет перекрашивается само (auto), кроме перечисленных."""
    s = (ROOT / path).read_text(encoding='utf-8')
    body = s.split('pub struct Tokens {', 1)[1].split('\n}', 1)[0]
    fields = [l.split(':')[0].replace('pub', '').strip() for l in body.splitlines() if l.strip().startswith('pub ') and l.strip().endswith(': Color32,')]
    how = {f: k for k, fs in kinds.items() for f in fs}
    lost = [f for f in list(how) + list(keep) if f not in fields]
    if lost or len(fields) < 15:
        stop(path, 'фирменная тема: цвета', f'нет полей: {lost}, всего {len(fields)}')
    fixed = {'solid': 'crate::dwr_theme::VIOLET', 'hover': 'crate::dwr_theme::VIOLET_HOVER', 'white': 'Color32::WHITE', 'ink': 'Color32::from_rgb(0x16, 0x12, 0x28)'}
    rows = ''.join(f'            {f}: ' + (fixed.get(how.get(f)) or f'crate::dwr_theme::{how.get(f, "auto")}(self.{f})') + ',\n' for f in fields if f not in keep)
    (ROOT / path).write_text(s + f"""
impl Tokens {{
    /// Эти же цвета в фирменной теме (crate::dwr_theme).
    pub(crate) fn brand(self) -> Self {{
        Tokens {{
{rows}            ..self
        }}
    }}
}}
""", encoding='utf-8')
    done.append(f'+ фирменная тема: {len(fields)} цветов')


edit(U + 'appearance.rs', '    let mut found: Option<ThemeDef> = None;\n    let shown = resolve_selection(sel, system, Mode::Dark, &defaults, app.as_ref(), &mut |id| {\n        let def = lookup(id);\n', """    let mut found: Option<ThemeDef> = None;
    let shown = resolve_selection(sel, system, Mode::Dark, &defaults, app.as_ref(), &mut |id| {
        let mut def = lookup(id);
        // Фирменная тема (crate::dwr_theme).
        if crate::dwr_theme::on()
            && let Some(def) = &mut def
        {
            crate::dwr_theme::recolor(def);
        }
""", 'фирменная тема: палитра')
edit(U + 'appearance.rs', '        self.system = system;\n        self.carry_own(record);\n', """        self.system = system;
        // Страница сменила фирменную тему на обычную или обратно: посчитать цвета заново.
        static BRAND_SEEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        let brand = crate::dwr_theme::on();
        if BRAND_SEEN.swap(brand, std::sync::atomic::Ordering::Relaxed) != brand {
            self.resolved_for = None;
        }
        self.carry_own(record);
""", 'фирменная тема: смена')
edit(W + 'web.rs', '    fn raw_input_hook(&mut self, ctx: &egui::Context, raw: &mut egui::RawInput) {\n', '    fn raw_input_hook(&mut self, ctx: &egui::Context, raw: &mut egui::RawInput) {\n        if designcraft_ui_egui::dwr_theme::set(' + PAGE_BRAND + ') {\n            ctx.request_repaint();\n        }\n', 'фирменная тема: со страницы')
edit(U + 'i18n/ru.rs', 'Верстка для печати и экрана — быстрая, открытая, с поддержкой сценариев.', 'Журналы, буклеты, листовки и книги для печати и экрана.', 'стартовый экран: своя подпись')

print('prepare.py:', NAME)
for d in done:
    print('  ', d)

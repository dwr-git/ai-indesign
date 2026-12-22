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
edit(U + 'chrome/app_bar.rs', 'crate::about::discord_framework(ui, "Discord".to_owned(), "app_bar_discord")',
     'crate::about::discord_framework(ui, "Все приложения".to_owned(), "app_bar_discord")', 'кнопка «Все приложения» в шапке')
edit(U + 'chrome/start_screen.rs', '[("DesignCraft page", "help.appPage"), ("GitHub", "help.github"), ("getartcraft.com", "help.website")]',
     '[("Все приложения", "help.discord"); 0]', 'стартовый экран без внешних ссылок')
edit(U + 'chrome/start_screen.rs', 'crate::about::discord_framework(ui, tr("Join our Discord"), "start_discord")',
     'crate::about::discord_framework(ui, "Все приложения".to_owned(), "start_discord")', '«Все приложения» на стартовом экране')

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

print('prepare.py:', NAME)
for d in done:
    print('  ', d)

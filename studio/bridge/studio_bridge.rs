//! AI Вёрстка: the page bridge. Our file (studio/bridge/studio_bridge.rs), copied into
//! `apps/designcraft-web/src/` by `studio/build/prepare.py`; the upstream sources stay untouched.
//!
//! `window.aiindesign`: the control channel for the page, as promises — the same JSON methods as the
//! desktop control channel (`crates/ui-egui/src/control.rs`), so the assistant panel (`studio/`) drives
//! the editor with the commands the CLI and the MCP server use:
//!
//! ```js
//! await aiindesign.execute("frame.create", {rect: [72, 72, 300, 200], content: "text", text: "Привет"})
//! await aiindesign.request("document.inspect")         // a control method → its result
//! await aiindesign.commands()                          // every command with its params doc
//! const {png} = await aiindesign.screenshot()          // the window as PNG (base64)
//! aiindesign.open("Буклет.idml", bytes)                // open a publication (Uint8Array)
//! await aiindesign.addFont("LiberationSerif.ttf", bytes) // a font for every document
//! aiindesign.wantsKeyboard()                           // something in the editor has the keyboard
//! ```
//!
//! Results resolve with the method's `result`; errors reject with an `Error`. Saves: [`takes`].

use std::cell::RefCell;
use std::sync::mpsc::{Receiver, Sender, TryRecvError};

use designcraft_ui_egui::{ControlRequest, ImportRequest, ImportedFile, Inbox};
use serde_json::{Value, json};
use wasm_bindgen::JsCast as _;
use wasm_bindgen::prelude::*;

/// The most requests the page may have waiting at once (a runaway script can't fill the memory).
const MAX_WAITING: usize = 256;

/// The largest document or font the page may hand over at once.
const MAX_FILE_BYTES: u32 = 512 * 1024 * 1024;

type Waiting = (Receiver<Value>, js_sys::Function, js_sys::Function);

struct Link {
    requests: Sender<ControlRequest>,
    inbox: Inbox,
    ctx: egui::Context,
}

thread_local! {
    static LINK: RefCell<Option<Link>> = const { RefCell::new(None) };
    static WAITING: RefCell<Vec<Waiting>> = const { RefCell::new(Vec::new()) };
}

/// Connect the page to the running app: where its requests go, the inbox documents open from,
/// and the context to wake for a frame.
pub fn connect(requests: Sender<ControlRequest>, inbox: Inbox, ctx: egui::Context) {
    LINK.with(|l| *l.borrow_mut() = Some(Link { requests, inbox, ctx }));
}

fn repaint() {
    LINK.with(|l| {
        if let Some(link) = l.borrow().as_ref() {
            link.ctx.request_repaint();
        }
    });
}

fn to_js(v: &Value) -> JsValue {
    js_sys::JSON::parse(&v.to_string()).unwrap_or(JsValue::NULL)
}

fn from_js(v: &JsValue) -> Value {
    if v.is_undefined() || v.is_null() {
        return json!({});
    }
    js_sys::JSON::stringify(v).ok().and_then(|s| s.as_string()).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(json!({}))
}

fn error(message: &str) -> JsValue {
    js_sys::Error::new(message).into()
}

/// Settle the promises of answered requests (after each frame, and on a timer).
pub fn poll_replies() {
    WAITING.with(|w| {
        w.borrow_mut().retain(|(rx, resolve, reject)| match rx.try_recv() {
            Ok(reply) => {
                if reply.get("ok").and_then(Value::as_bool) == Some(true) {
                    let _ = resolve.call1(&JsValue::NULL, &to_js(reply.get("result").unwrap_or(&Value::Null)));
                } else {
                    let message = reply.get("error").and_then(Value::as_str).unwrap_or("the request failed");
                    let _ = reject.call1(&JsValue::NULL, &error(message));
                }
                false
            }
            Err(TryRecvError::Empty) => true,
            Err(TryRecvError::Disconnected) => {
                let _ = reject.call1(&JsValue::NULL, &error("request dropped"));
                false
            }
        });
    });
}

fn request(method: &str, params: Value) -> js_sys::Promise {
    let p = js_sys::Promise::new(&mut |resolve, reject| {
        if WAITING.with(|w| w.borrow().len()) >= MAX_WAITING {
            let _ = reject.call1(&JsValue::NULL, &error("too many requests waiting"));
            return;
        }
        let (req, rx) = ControlRequest::new(method, params.clone());
        let sent = LINK.with(|l| l.borrow().as_ref().map(|link| link.requests.send(req).is_ok()));
        match sent {
            Some(true) => WAITING.with(|w| w.borrow_mut().push((rx, resolve, reject))),
            Some(false) => {
                let _ = reject.call1(&JsValue::NULL, &error("AI Вёрстка has closed"));
            }
            None => {
                let _ = reject.call1(&JsValue::NULL, &error("AI Вёрстка is not running yet"));
            }
        }
    });
    repaint();
    p
}

/// The bytes of a `Uint8Array` or `ArrayBuffer`, within [`MAX_FILE_BYTES`].
fn bytes_of(v: &JsValue) -> Result<Vec<u8>, JsValue> {
    let array = if let Some(a) = v.dyn_ref::<js_sys::Uint8Array>() {
        a.clone()
    } else if v.is_instance_of::<js_sys::ArrayBuffer>() {
        js_sys::Uint8Array::new(v)
    } else {
        return Err(error("bytes must be a Uint8Array or an ArrayBuffer"));
    };
    if array.length() > MAX_FILE_BYTES {
        return Err(error("the file is too large"));
    }
    Ok(array.to_vec())
}

/// A file name the page passed: trimmed, at most 255 characters, `fallback` when empty.
fn clean_name(name: &str, fallback: &str) -> String {
    let name: String = name.trim().chars().take(255).collect();
    if name.is_empty() { fallback.to_string() } else { name }
}

/// Open a publication the page has (from the server's files) in a tab of its own, on the next
/// frame. A picture or text file is placed in the active document instead, as a dropped one is.
fn open(name: String, bytes: JsValue) -> Result<(), JsValue> {
    let bytes = bytes_of(&bytes)?;
    let name = clean_name(&name, "Публикация.designcraft");
    LINK.with(|l| {
        let link = l.borrow();
        let link = link.as_ref().ok_or_else(|| error("AI Вёрстка is not running yet"))?;
        let request = ImportRequest { purpose: "open".into(), target: None, wanted: Vec::new() };
        link.inbox.lock().unwrap_or_else(|e| e.into_inner()).push(ImportedFile { request, name, bytes });
        link.ctx.request_repaint();
        Ok(())
    })
}

/// Add a font for every document (the metric-compatible fonts shipped with the page, and the
/// fonts an organisation keeps on its server). Resolves with the number of faces added: 0 when
/// they are all available already. Call `execute("font.reload")` after the last one, so open
/// documents are composed again with them.
fn add_font(name: String, bytes: JsValue) -> Result<JsValue, JsValue> {
    let bytes = bytes_of(&bytes)?;
    let name = clean_name(&name, "font.ttf");
    let added = designcraft_fonts::FontDb::global().add_font(bytes);
    log::info!("{name}: {added} font faces added");
    repaint();
    Ok(to_js(&json!({ "faces": added })))
}

fn set(obj: &js_sys::Object, name: &str, f: JsValue) -> Result<(), JsValue> {
    js_sys::Reflect::set(obj, &name.into(), &f).map(|_| ())
}

/// Whether the page took the save of `bytes` to `path`: it asks `window.STUDIO_SAVES(path, bytes)`, which
/// returns true for a file the page keeps in the user's publications on the server.
pub fn takes(path: &str, bytes: &[u8]) -> bool {
    let ask = js_sys::Function::new_with_args("path,bytes", "const s = window.STUDIO_SAVES; return !!(typeof s === 'function' && s(path, bytes));");
    ask.call2(&JsValue::NULL, &JsValue::from_str(path), &js_sys::Uint8Array::from(bytes).into()).ok().and_then(|v| v.as_bool()).unwrap_or(false)
}

/// Install `window.aiindesign` and the timer that settles its promises.
pub fn install() -> Result<(), JsValue> {
    let obj = js_sys::Object::new();
    set(
        &obj,
        "request",
        Closure::<dyn Fn(String, JsValue) -> js_sys::Promise>::new(|method: String, params: JsValue| request(&method, from_js(&params)))
            .into_js_value(),
    )?;
    set(
        &obj,
        "execute",
        Closure::<dyn Fn(String, JsValue) -> js_sys::Promise>::new(|command: String, params: JsValue| {
            request("engine.execute", json!({ "command": command, "params": from_js(&params) }))
        })
        .into_js_value(),
    )?;
    set(&obj, "commands", Closure::<dyn Fn() -> js_sys::Promise>::new(|| request("engine.commands", json!({}))).into_js_value())?;
    set(&obj, "inspect", Closure::<dyn Fn() -> js_sys::Promise>::new(|| request("ui.inspect", json!({}))).into_js_value())?;
    set(
        &obj,
        "screenshot",
        Closure::<dyn Fn() -> js_sys::Promise>::new(|| request("ui.screenshot", json!({ "inline": true, "focus": false }))).into_js_value(),
    )?;
    set(&obj, "open", Closure::<dyn Fn(String, JsValue) -> Result<(), JsValue>>::new(open).into_js_value())?;
    set(&obj, "addFont", Closure::<dyn Fn(String, JsValue) -> Result<JsValue, JsValue>>::new(add_font).into_js_value())?;
    set(
        &obj,
        "wantsKeyboard",
        Closure::<dyn Fn() -> bool>::new(|| LINK.with(|l| l.borrow().as_ref().is_some_and(|link| link.ctx.memory(|m| m.focused().is_some())))).into_js_value(),
    )?;
    set(&obj, "product", JsValue::from_str("AI Вёрстка"))?;
    let w = web_sys::window().ok_or("no window")?;
    js_sys::Reflect::set(&w, &"aiindesign".into(), &obj)?;
    let tick = Closure::<dyn Fn()>::new(poll_replies).into_js_value();
    w.set_interval_with_callback_and_timeout_and_arguments_0(tick.unchecked_ref(), 40)?;
    Ok(())
}

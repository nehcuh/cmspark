"""Run after the extension build and Companion test compilation, with uv run --with playwright python.

The built Mini page and production relay communicate over Chrome ports in an offline profile.
The harness moves each relay frame to miniPanelRequest over stdin in place of a paired socket.
Only the model is an HTTP service. Its fixed dictionary and paragraph policy are local.
"""
import json
import os
import re
import subprocess
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib import import_module
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect

ui = import_module("test-mini-translation-ui")
ROOT = Path(__file__).resolve().parents[2]
FIRST = "Paper lanterns light the moon orchard."
LAST = "Silver bells greet the night ferries."
TRAIN = "The morning train arrives at platform three."
TICKET = "Please keep your ticket ready."
WORDS = {FIRST: "纸灯照亮月亮果园。", LAST: "银铃迎接夜航渡船。",
         TRAIN: "早班列车停靠在三号站台。", TICKET: "请提前准备好车票。"}
PHRASES = re.compile("(" + "|".join(map(re.escape, WORDS)) + ")")
ERROR = "未能取得完整的文字译文，请核对原文或缩短范围后重试。"


def translate(text):
    return PHRASES.sub(lambda match: WORDS[match[0]], text)


class Model(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert self.path == "/v1/chat/completions" and body["model"] == "multiline-fixture"
        text = body["messages"][1]["content"]
        assert isinstance(text, str)
        lines = text.split("\n")
        mode = self.server.mode
        if mode == "missing":
            lines.pop()
        blocks = []
        for line in lines:
            if not line:
                continue
            runs = []
            for part in PHRASES.split(line):
                if part in WORDS:
                    runs.append({"s": part, "lang": "English", "t": WORDS[part]})
                elif part:
                    runs.append({"s": part, "lang": "简体中文" if "青塔" in part else "neutral"})
            blocks.append({"type": "paragraph", "text": runs})
        if mode in ("explicit", "echoed-break"):
            separator = {"s": "\n", "lang": "neutral"}
            if mode == "echoed-break":
                separator["t"] = "\n"
            blocks = [{"type": "paragraph", "text": [
                *blocks[0]["text"], separator, *blocks[1]["text"]]}]
        if mode in ("spanning", "missing-translation", "changed-marker", "dropped-blank", "changed-language"):
            translation = translate(text)
            if mode == "missing-translation":
                translation = translation.split("\n")[0]
            elif mode == "changed-marker":
                translation = translation.replace("Q-17", "Q-18")
            elif mode == "dropped-blank":
                translation = translation.replace("\n\n", "\n")
            elif mode == "changed-language":
                translation = translation.replace("青塔", "白塔")
            blocks = [{"type": "paragraph", "text": [{"s": text, "lang": "English", "t": translation}]}]
        doc = {"version": 1, "detected": "mixed" if "青塔" in text else "English", "blocks": blocks}
        finish = "length" if mode == "length" else "stop"
        content = json.dumps(doc, ensure_ascii=False)
        if mode == "length":
            content = content[:content.index(LAST) + 4]
        self.server.calls.append({"model_input": text, "model_output": content, "finish": finish})
        reply = {"choices": [{"message": {"role": "assistant", "content": content}, "finish_reason": finish}]}
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(reply).encode())

    def log_message(self, *_):
        pass


def build_worker(output):
    source = """
import {createMiniRelay} from './src/background/mini-actions'
const relay = createMiniRelay()
const frames = []
let waiter
self.take = () => frames.length ? frames.shift() : new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error('No Mini request')), 5000)
  waiter = frame => { clearTimeout(timer); resolve(frame) }
})
self.deliver = frame => relay.receive(frame)
chrome.runtime.onConnect.addListener(port => {
  if (port.name === 'cmspark-mini-private-request') relay.attach(port, frame => {
    if (waiter) { waiter(frame); waiter = undefined } else frames.push(frame)
    return true
  })
})
"""
    subprocess.run([ROOT / "companion/node_modules/.bin/esbuild", "--bundle", f"--outfile={output}"],
                   input=source, text=True, cwd=ROOT / "chrome-extension", check=True)


def verify(context, worker, model, data):
    page = context.new_page()
    base = worker.url.rsplit("/", 1)[0] + "/tabs/mini.html?view="
    node = """
const fs = require('node:fs')
const {miniPanelRequest} = require('./.test-dist/src/mini/panel-request')
const frame = JSON.parse(fs.readFileSync(0, 'utf8'))
miniPanelRequest(frame, {surface:'panel', origin:'chrome-extension://fixture', panelId:'fixture',
  isCurrentSession:()=>true}, {}).then(reply=>console.log(JSON.stringify(reply)))
"""

    def exchange(op, fixture=None):
        frame = worker.evaluate("self.take()")
        assert frame["op"] == op, frame["op"]
        result = fixture or json.loads(subprocess.check_output(
            ["node", "-e", node], input=json.dumps(frame), text=True, cwd=ROOT / "companion",
            env={**os.environ, "CMSPARK_DATA_DIR": str(data)}, timeout=15))
        worker.evaluate("frame => self.deliver(frame)", {**result, "id": frame["id"], "type": "mini.result"})
        return frame

    two = FIRST + "\n" + LAST
    train = TRAIN + "\n" + TICKET
    cases = [("soft-wrap", FIRST + " " + LAST), ("LF", two), ("CRLF", FIRST + "\r\n" + LAST),
             ("blank", FIRST + "\n\n" + LAST), ("blanks", FIRST + "\n\n\n" + LAST),
             ("explicit", two), ("mixed", "青塔：" + FIRST + "\n" + LAST + " Q-17 {{dock}}"),
             ("missing", two), ("length", two), ("screenshot-text", two),
             ("spanning", train), ("echoed-break", train), ("missing-translation", train),
             ("changed-marker", two + " Q-17"), ("dropped-blank", FIRST + "\n\n" + LAST),
             ("changed-language", FIRST + "\n青塔：" + LAST)]
    rejected = {"missing", "length", "missing-translation", "changed-marker", "dropped-blank", "changed-language"}
    failed = []
    for name, supplied in cases:
        screenshot = name == "screenshot-text"
        model.mode = name
        page.goto(base + ("translate_image#6096dcdf-c069-41db-acf3-538d7f003a70" if screenshot else "translate"))
        if screenshot:
            exchange("claim", {"ok": True, "image_base64": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1XsAAAAASUVORK5CYII="})
        exchange("translation_target")
        if screenshot:
            ui.button(page, "只译文字").click()
            exchange("translation_target")
            exchange("ocr", {"ok": True, "text": two, "ocr_language": "en-US"})
        page.get_by_role("combobox", name="译为", exact=True).select_option("简体中文")
        if name in ("mixed", "changed-language"):
            page.get_by_role("combobox", name="原文语言", exact=True).select_option("English")
        draft = page.get_by_role("textbox")
        if name == "CRLF":
            # Simulate a text/plain Windows paste in Chromium without touching the OS clipboard.
            draft.evaluate("""(el, text) => {
              const data = new DataTransfer(); data.setData('text/plain', text); el.focus()
              el.addEventListener('paste', event => {
                event.preventDefault()
                document.execCommand('insertText', false, event.clipboardData.getData('text/plain'))
              }, {once:true})
              el.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, cancelable:true}))
            }""", supplied)
        elif not screenshot:
            draft.fill(supplied)
        canonical = supplied.replace("\r\n", "\n")
        expect(draft).to_have_value(canonical)
        if name == "soft-wrap":
            assert draft.evaluate("""el => {
              el.rows = 1; const wrapped = el.scrollHeight; el.wrap = 'off'
              const single = el.scrollHeight; el.wrap = 'soft'; el.rows = 5; return wrapped > single
            }""")
        before = len(model.calls)
        page.get_by_role("button", name=re.compile("^翻译为")).click()
        frame = exchange("translation_run")
        assert frame["text"] == canonical and "image_base64" not in frame
        assert len(model.calls) == before + 1 and model.calls[-1]["model_input"] == canonical
        body, alert = page.locator(".mini-translation-body"), page.get_by_role("alert")
        body.or_(alert).wait_for()
        ok = body.is_visible()
        display = body.inner_text() if ok else alert.inner_text()
        copied = ui.copy(page, "复制译文")[0]["text/plain"] if ok else None
        print(json.dumps({"case": name, "supplied": supplied, "submitted": frame["text"], **model.calls[-1],
                          "display": display, "copy": copied}, ensure_ascii=False), flush=True)
        if ok:
            assert display == copied == translate(canonical)
        else:
            assert display == ERROR and ui.button(page, "复制译文").count() == 0
        if ok != (name not in rejected):
            failed.append(name)
        page.goto("about:blank")
    assert not failed, failed


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="mini-multiline-") as temp:
        data = Path(temp)
        model = ThreadingHTTPServer(("127.0.0.1", 0), Model)
        model.calls = []
        Thread(target=model.serve_forever, daemon=True).start()
        try:
            (data / "config.json").write_text(json.dumps({"llm": {"base_url": f"http://127.0.0.1:{model.server_port}/v1",
                "model_name": "multiline-fixture", "api_key": "fixture"}, "vision": {"enabled": False}}))
            ui.run_fixture(lambda ctx, worker: verify(ctx, worker, model, data), build_worker)
        finally:
            model.shutdown()
            model.server_close()

"""Exercise both release pages with a local MV3 transport, offline and under the shipped CSP.

Run npm run build, then uv run --no-project --with playwright python scripts/test-mermaid-bundle.py
(Playwright Chromium required). No per-test transpilation or replacement of the panel script.
"""
import json
import shutil
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


BUILT = Path(__file__).resolve().parents[1] / "build/chrome-mv3-prod"
WORKER = """
self.frames = []
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  frames.push(m)
  reply(m.type === "getStatus" ? {connectionState:"connected"} : {ok:true})
})
chrome.runtime.onConnect.addListener(() => {})
"""
THREAD = "diagrams"
FLOWS = [
    'flowchart LR\n A["开始"] --> B["检查"]',
    "sequenceDiagram\n A->>B: 申请\n B-->>A: 确认",
    "pie title 用量\n  \"读取\" : 75\n  \"写入\" : 25",
    "stateDiagram-v2\n [*] --> Ready\n Ready --> Done",
    'flowchart LR\n A["<b>普通</b>"] --> B["结束"]',
    "invalid diagram source",
]


def verify(context, worker, route, module):
    errors = []
    page = context.new_page()
    page.set_default_timeout(8000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    base = worker.url.rsplit("/", 1)[0] + "/"
    loads = []
    page.on("request", lambda req: loads.append(req.url) if req.url == base + module else None)

    def emit(kind, **frame):
        worker.evaluate("m=>chrome.runtime.sendMessage(m)", {"type": kind, "thread_id": THREAD, **frame})

    worker.evaluate("self.frames=[]")
    page.goto(base + route)
    worker.evaluate("""async () => {
      for (let i=0; i < 100; ++i) {
        if (frames.some(f=>f.type==='thread.list')) return
        await new Promise(resolve=>setTimeout(resolve,50))
      }
      throw new Error('panel not connected')
    }""")
    emit("quickAction.start", alias="图表示例")
    expect(page.get_by_role("textbox", name="消息内容")).to_be_enabled()
    emit("chat.user", message_id="request", content="画一组图。")
    emit("chat.token", content="准备绘图")
    expect(page.get_by_text("准备绘图", exact=True)).to_be_visible()
    assert not loads, loads

    def block(source):
        return "\n\n```mermaid\n" + source + "\n```\n"

    emit("chat.token", content="准备绘图" + block(FLOWS[0]))
    page.wait_for_function("file=>Array.from(document.scripts).some(s=>s.src===chrome.runtime.getURL(file))", arg=module)
    expect(page.locator(".mermaid-svg")).to_have_count(0)
    emit("chat.token", content="准备绘图" + "".join(block(source) for source in FLOWS))
    emit("chat.done", message_id="response")
    diagrams = page.locator(".mermaid-wrap svg.mermaid-svg")
    expect(diagrams).to_have_count(5, timeout=10000)
    for i, label in enumerate(["检查", "申请", "读取", "Ready", "结束"]):
        expect(diagrams.nth(i)).to_contain_text(label)
    expect(page.locator(".mermaid-wrap script, .mermaid-wrap foreignObject, .mermaid-wrap [onload], .mermaid-wrap [onclick]")).to_have_count(0)
    expect(page.locator("pre[data-mermaid-rendered=error]")).to_contain_text("invalid diagram source")
    expect(page.locator(".mermaid-error")).to_have_count(1)
    assert len(loads) == 1, loads
    assert not errors, errors
    print(f"PASS {route}: 1 lazy request, 5 sanitized diagrams, 1 source fallback")
    page.close()


with tempfile.TemporaryDirectory(prefix="cm-mv3-") as tmp, sync_playwright() as engine:
    extension = Path(tmp) / "extension"
    shutil.copytree(BUILT, extension)
    module, = extension.glob("mermaid-vendor.*.js")
    assert (extension / "licenses/mermaid.txt").stat().st_size > 1000
    manifest = json.loads((extension / "manifest.json").read_text())
    (extension / "worker.js").write_text(WORKER)
    (extension / "manifest.json").write_text(json.dumps({
        "manifest_version": 3, "name": "Diagram check", "version": "1.0",
        "permissions": ["storage", "tabs"], "background": {"service_worker": "worker.js"},
        "content_security_policy": manifest["content_security_policy"],
    }))
    context = engine.chromium.launch_persistent_context(
        Path(tmp) / "profile", channel="chromium", headless=True, viewport={"width": 390, "height": 820},
        args=[f"--load-extension={extension}", f"--disable-extensions-except={extension}"],
    )
    try:
        worker = next(iter(context.service_workers), None) or context.wait_for_event("serviceworker")
        context.set_offline(True)
        for route in ["sidepanel.html", "tabs/workspace.html?view=chat"]:
            verify(context, worker, route, module.name)
    finally:
        context.close()

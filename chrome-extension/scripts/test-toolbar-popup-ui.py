"""Check the real toolbar bubble against an unpacked production extension.

uv run --with playwright python chrome-extension/scripts/test-toolbar-popup-ui.py BUILD_DIR [--screenshot popup.png]
Install the matching browser once with: uv run --with playwright playwright install chromium
"""
import argparse
import asyncio
import base64
import json
import tempfile
from pathlib import Path

from playwright.async_api import async_playwright


MEASURE = """(async () => {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  while (!document.querySelector('button') || document.querySelector('[data-state="checking"]')) {
    await frame();
  }
  await document.fonts.ready;
  await frame();
  await frame();
  const buttons = [...document.querySelectorAll('button')].map(button => {
    const box = button.getBoundingClientRect();
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    const rects = [];
    for (let node; (node = walker.nextNode());) {
      if (!node.textContent.trim() || node.parentElement.closest('svg')) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      rects.push(...range.getClientRects());
    }
    return {
      label: button.innerText.trim(),
      lines: new Set(rects.map(rect => Math.round(rect.top))).size,
      fits: box.left >= -1 && box.right <= innerWidth + 1 &&
        box.top >= -1 && box.bottom <= innerHeight + 1 &&
        button.scrollWidth <= button.clientWidth + 1 &&
        rects.every(r => r.left >= box.left - 1 && r.right <= box.right + 1 &&
          r.top >= box.top - 1 && r.bottom <= box.bottom + 1)
    };
  });
  return {width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, buttons};
})()"""


async def measure_popup(context, worker, screenshot):
    popup_url = await worker.evaluate("""async () => {
      const win = await chrome.windows.getLastFocused();
      await chrome.action.openPopup({windowId: win.id});
      const url = await chrome.action.getPopup({});
      const views = await chrome.runtime.getContexts({contextTypes: ['POPUP'], documentUrls: [url]});
      if (views.length !== 1 || views[0].tabId !== -1) throw Error('Expected one toolbar popup');
      return url;
    }""")

    # Playwright excludes Chrome's toolbar bubble from context.pages. Attach to
    # the actual browser-owned target, keeping its native viewport intact.
    cdp = await context.browser.new_browser_cdp_session()
    targets = (await cdp.send("Target.getTargets"))["targetInfos"]
    target, = (t for t in targets if t["url"] == popup_url and t["type"] == "page")
    session = (await cdp.send("Target.attachToTarget", {"targetId": target["targetId"]}))["sessionId"]
    replies = asyncio.Queue()
    cdp.on("Target.receivedMessageFromTarget", replies.put_nowait)

    async def command(number, method, **params):
        request = {"id": number, "method": method, "params": params}
        await cdp.send("Target.sendMessageToTarget", {"sessionId": session, "message": json.dumps(request)})
        while True:
            event = await asyncio.wait_for(replies.get(), 10)
            message = json.loads(event["message"])
            if event["sessionId"] == session and message.get("id") == number:
                if "error" in message:
                    raise RuntimeError(message["error"])
                return message["result"]

    result = await command(1, "Runtime.evaluate", expression=MEASURE, awaitPromise=True, returnByValue=True)
    if "exceptionDetails" in result:
        raise RuntimeError(result["exceptionDetails"])
    if screenshot:
        shot = await command(2, "Page.captureScreenshot", format="png", captureBeyondViewport=False)
        screenshot.write_bytes(base64.b64decode(shot["data"]))
    return result["result"]["value"]


async def run(extension, screenshot):
    manifest = json.loads((extension / "manifest.json").read_text(encoding="utf-8"))
    worker_path = "/" + manifest["background"]["service_worker"].lstrip("/")
    with tempfile.TemporaryDirectory(prefix="cmspark-toolbar-") as profile:
        async with async_playwright() as playwright:
            context = await playwright.chromium.launch_persistent_context(
                profile, channel="chromium", headless=True, no_viewport=True,
                args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
            )
            try:
                def is_worker(w):
                    return w.url.startswith("chrome-extension://") and w.url.endswith(worker_path)

                worker = next((w for w in context.service_workers if is_worker(w)), None)
                if worker is None:
                    worker = await context.wait_for_event("serviceworker", predicate=is_worker, timeout=10000)
                metrics = await measure_popup(context, worker, screenshot)
            finally:
                await context.close()

    print(json.dumps(metrics, ensure_ascii=False))
    problems = []
    if metrics["width"] < 320:
        problems.append(f'The toolbar popup collapsed to {metrics["width"]} CSS px (design width 336)')
    if metrics["scrollWidth"] > metrics["width"] + 1:
        problems.append("The popup overflows horizontally")
    labels = {b["label"] for b in metrics["buttons"]}
    if not {"打开侧边栏", "个人工作台", "设置"}.issubset(labels):
        problems.append("Missing a Chinese toolbar action")
    for button in metrics["buttons"]:
        if button["lines"] != 1 or not button["fits"]:
            problems.append(f'{button["label"]!r} occupies {button["lines"]} lines, fits={button["fits"]}')
    if problems:
        raise SystemExit("\n".join(problems))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build_dir", type=Path, help="Unpacked extension directory with manifest.json")
    parser.add_argument("--screenshot", type=Path, help="Save the actual popup viewport as a PNG")
    args = parser.parse_args()
    asyncio.run(run(args.build_dir.resolve(), args.screenshot))

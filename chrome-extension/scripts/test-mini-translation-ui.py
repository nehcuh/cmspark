"""After npm run build in chrome-extension: uv run --with playwright python scripts/test-mini-translation-ui.py.

Requires Playwright Chromium (uv run --with playwright playwright install chromium). A temporary MV3
extension runs the built Mini page with a synthetic private-port recipient and an in-memory clipboard.
"""
import json
import re
import shutil
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


SCRIPTS = Path(__file__).resolve().parent
CLIPBOARD = """(() => {
  window.writes = [];
  window.miniClipboard = {
    async writeText(text) {
      if (window.denyCopy) throw Error('Permission denied');
      window.writes.push([{'text/plain': text}]);
    },
    async write(items) {
      if (window.denyCopy) throw Error('Permission denied');
      const payload = [];
      for (const item of items) {
        const values = {};
        for (const mime of item.types) values[mime] = await (await item.getType(mime)).text();
        payload.push(values);
      }
      window.writes.push(payload);
    }
  };
  Object.defineProperty(navigator, 'clipboard', {value: window.miniClipboard});
})();"""


def button(page, name):
    return page.get_by_role("button", name=name, exact=True)


def copy(page, name):
    assert page.evaluate("navigator.clipboard === window.miniClipboard")
    before = page.evaluate("writes.length")
    button(page, name).click()
    page.wait_for_function("n => writes.length === n + 1", arg=before)
    return page.evaluate("writes.at(-1)")


def frames(worker, operation):
    return worker.evaluate("op => self.frames.filter(frame => frame.op === op)", operation)


def verify(context, worker):
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    base = worker.url.rsplit("/", 1)[0] + "/tabs/mini.html?view="
    source = page.get_by_role("combobox", name="原文语言", exact=True)
    target = page.get_by_role("combobox", name="译为", exact=True)
    submit = page.get_by_role("button", name=re.compile("^翻译为"))
    result = page.get_by_role("region", name="译文", exact=True)

    page.goto(base + "translate")
    text = page.get_by_label("原文", exact=True)
    expect(text).to_be_focused()
    expect(source).to_have_value("auto")
    assert target.locator("option").count() == 8 and source.locator("option").count() == 8
    assert page.evaluate("document.documentElement.scrollWidth === 320")
    source.select_option("English")
    target.select_option("简体中文")
    text.fill("注意：Payment failed。")
    assert not frames(worker, "claim") and not frames(worker, "translation_run")
    text.press("Control+Enter")
    assert copy(page, "复制译文") == [{"text/plain": "注意：支付失败。"}]
    target.select_option("日本語")
    expect(result).to_have_count(0)
    assert len(frames(worker, "translation_run")) == 1

    page.goto(base + "translate_image#6096dcdf-c069-41db-acf3-538d7f003a70")
    expect(target).to_have_value("日本語")
    expect(page.get_by_role("img", name="框选的原图")).to_be_visible()
    source.select_option("English")
    target.select_option("简体中文")
    submit.click()
    expect(result.get_by_role("table")).to_be_visible()
    format_select = page.get_by_role("combobox", name="结果格式", exact=True)
    plain = "注意\t支付失败\n请重试\tA-1042"
    for value, label in [("markdown", "Markdown"), ("html", "HTML")]:
        format_select.select_option(value)
        expect(button(page, "渲染")).to_have_attribute("aria-pressed", "true")
        items = copy(page, "复制渲染结果")
        assert len(items) == 1 and set(items[0]) == {"text/plain", "text/html"}
        assert items[0]["text/plain"] == plain and "<td>支付失败</td>" in items[0]["text/html"]
        button(page, "源码").click()
        literal = result.locator("pre code").inner_text()
        assert ("<table>" if value == "html" else "|") in literal
        assert copy(page, "复制 " + label + " 源码") == [{"text/plain": literal}]
    format_select.select_option("text")
    assert copy(page, "复制译文") == [{"text/plain": plain}]
    format_select.select_option("html")
    page.evaluate("window.denyCopy = true")
    before = page.evaluate("writes.length")
    button(page, "复制渲染结果").click()
    expect(result.get_by_role("status")).to_contain_text("写入剪贴板失败")
    assert page.evaluate("writes.length") == before and page.evaluate("Boolean(getSelection().toString())")
    assert len(frames(worker, "claim")) == 1 and not frames(worker, "ocr")
    assert [f["mode"] for f in frames(worker, "translation_run")] == ["text", "layout"]

    worker.evaluate("self.uncertain = true")
    submit.click()
    expect(page.get_by_text("模型未能确认可翻译的英语片段", exact=False)).to_be_visible()
    page.get_by_text("查看识别原文").click()
    expect(page.get_by_text("Payment failed", exact=False)).to_be_visible()
    expect(page.get_by_role("button", name=re.compile("^复制"))).to_have_count(0)
    assert len(frames(worker, "translation_run")) == 3 and not frames(worker, "ocr")
    button(page, "只译文字").click()
    ocr = page.get_by_label("识别原文", exact=True)
    expect(ocr).to_have_value("注意：Payment failed。")
    ocr.fill("更正：Payment failed。")
    assert len(frames(worker, "translation_run")) == 3 and len(frames(worker, "ocr")) == 1
    submit.click()
    expect(result).to_contain_text("更正：支付失败。")
    runs = frames(worker, "translation_run")
    assert len(runs) == 4 and runs[-1]["text"] == "更正：Payment failed。"
    assert "image_base64" not in runs[-1] and "text" not in runs[1] and runs[1]["image_base64"]

    # Issue 2: unavailable receiver hides destination copy in both layout and text modes.
    worker.evaluate("self.unavailable = { text: true, layout: true }")
    page.goto("about:blank")
    page.goto(base + "translate_image#7096dcdf-c069-41db-acf3-538d7f003a71")
    expect(page.get_by_role("alert")).to_contain_text("请先在「看图与截图」开启截图视觉分析")
    expect(page.locator("p.mini-model")).to_have_count(0)
    expect(submit).to_be_disabled()
    page.goto(base + "translate")
    expect(page.get_by_role("alert")).to_contain_text("请在模型与服务中配置翻译模型")
    expect(page.locator("p.mini-model")).to_have_count(0)
    expect(submit).to_be_disabled()
    worker.evaluate("self.unavailable = { text: false, layout: false }")
    button(page, "重新读取接收方").click()
    expect(page.locator("p.mini-model")).to_have_text("仅将上方文字发送到 Fixture text")

    # Issue 3: expired screenshot ticket guides re-capture and allows text-only manual translation
    # with normal recipient verification and no image_base64.
    worker.evaluate("self.claimError = '截图已领取或已过期，请重新框选'")
    before_claims = len(frames(worker, "claim"))
    before_ocrs = len(frames(worker, "ocr"))
    before_runs = len(frames(worker, "translation_run"))
    page.goto("about:blank")
    page.goto(base + "translate_image#8096dcdf-c069-41db-acf3-538d7f003a72")
    expect(page.get_by_role("alert")).to_contain_text("截图已领取或已过期，请重新框选")
    expect(page.get_by_role("alert")).to_contain_text("回到浮球重新框选")
    expect(page.get_by_role("alert")).to_contain_text("只译文字")
    expect(page.locator("p.mini-model")).to_have_count(0)
    expect(submit).to_be_disabled()
    button(page, "只译文字").click()
    expect(page.locator("p.mini-model")).to_have_text("仅将上方文字发送到 Fixture text")
    manual = page.get_by_label("原文", exact=True)
    manual.fill("Payment failed")
    expect(submit).to_be_enabled()
    # Recipient drift is still caught before sending text.
    worker.evaluate("self.targetVersion = 2")
    submit.click()
    expect(page.get_by_role("alert").filter(has_text="接收模型或配置已变化")).to_be_visible()
    expect(page.locator("p.mini-model")).to_have_text("仅将上方文字发送到 Fixture text:2")
    # Re-submitting via Ctrl+Enter after recipient update succeeds without image_base64.
    manual.press("Control+Enter")
    expect(result).to_contain_text("支付失败")
    new_runs = frames(worker, "translation_run")[before_runs:]
    assert len(new_runs) == 2
    assert all(frame["mode"] == "text" and "image_base64" not in frame for frame in new_runs)
    assert new_runs[-1]["expected_target"] == "text:2" and new_runs[-1]["text"] == "Payment failed"
    assert len(frames(worker, "claim")) == before_claims + 1
    assert len(frames(worker, "ocr")) == before_ocrs

    # Issue 5A: OCR failure avoids double punctuation and clears notice after manual edit.
    worker.evaluate("self.claimError = ''; self.targetVersion = 1; self.ocrMode = 'fail'")
    page.goto("about:blank")
    page.goto(base + "translate_image#9096dcdf-c069-41db-acf3-538d7f003a73")
    expect(page.get_by_role("img", name="框选的原图")).to_be_visible()
    button(page, "只译文字").click()
    ocr_status = page.get_by_role("status").filter(has_text="本机 OCR 不可用")
    expect(ocr_status).to_be_visible()
    assert "。。" not in ocr_status.inner_text()
    expect(button(page, "重新识别")).to_be_visible()
    page.get_by_label("识别原文", exact=True).fill("Payment failed")
    expect(ocr_status).to_have_count(0)
    submit.click()
    expect(result).to_contain_text("支付失败")
    expect(ocr_status).to_have_count(0)

    # Issue 5B: whitespace-only OCR still shows 重新识别 and retries cleanly.
    worker.evaluate("self.ocrMode = 'blank'")
    before_retry_ocrs = len(frames(worker, "ocr"))
    page.goto("about:blank")
    page.goto(base + "translate_image#a096dcdf-c069-41db-acf3-538d7f003a74")
    expect(page.get_by_role("img", name="框选的原图")).to_be_visible()
    button(page, "只译文字").click()
    expect(page.get_by_role("status").filter(has_text="未识别到文字")).to_be_visible()
    expect(button(page, "重新识别")).to_be_visible()
    expect(submit).to_be_disabled()
    worker.evaluate("self.ocrMode = 'ok'")
    button(page, "重新识别").click()
    expect(page.get_by_label("识别原文", exact=True)).to_have_value("注意：Payment failed。")
    expect(button(page, "重新识别")).to_have_count(0)
    assert len(frames(worker, "ocr")) == before_retry_ocrs + 2

    # Issue 6: local multimodal layout receiver displays accurate model + effective timeout,
    # and layout timeout surfaces explicit retry entry and settings guidance.
    worker.evaluate("self.uncertain = false; self.layoutLabel = '本地多模态模型 · http://127.0.0.1:11434/v1 · qwen2.5-vl:7b'; self.layoutTimeoutMs = 90000; self.layoutTimeoutOnce = true")
    page.goto("about:blank")
    page.goto(base + "translate_image#b096dcdf-c069-41db-acf3-538d7f003a75")
    expect(page.locator("p.mini-model")).to_have_text("将把当前选区图片发送到 本地多模态模型 · http://127.0.0.1:11434/v1 · qwen2.5-vl:7b（超时 90 秒）")
    source.select_option("English")
    target.select_option("简体中文")
    submit.click()
    timeout_alert = page.get_by_role("alert").filter(has_text="90 秒时限内未完成")
    expect(timeout_alert).to_be_visible()
    expect(timeout_alert).to_contain_text("截图翻译超时")
    retry_btn = button(page, "重试翻译")
    expect(retry_btn).to_be_visible()
    retry_btn.click()
    expect(result.get_by_role("table")).to_be_visible()
    expect(timeout_alert).to_have_count(0)
    assert not errors, errors


def run_fixture(check=verify, build_worker=None):
    with tempfile.TemporaryDirectory(prefix="cmspark-mini-ui-") as temp, sync_playwright() as engine:
        extension = Path(temp) / "extension"
        tabs = extension / "tabs"
        tabs.mkdir(parents=True)
        built = SCRIPTS.parent / "build/chrome-mv3-prod/tabs"
        if not (built / "mini.html").is_file():
            raise SystemExit("Build chrome-extension first with npm run build")
        for asset in built.glob("mini.*"):
            shutil.copy2(asset, tabs)
        if build_worker:
            build_worker(extension / "worker.js")
        else:
            shutil.copy2(SCRIPTS / "fixtures/mini-translation-worker.js", extension / "worker.js")
        (extension / "manifest.json").write_text(json.dumps({
            "manifest_version": 3, "name": "Mini translation fixture", "version": "1.0",
            "permissions": ["storage"], "background": {"service_worker": "worker.js"},
        }))
        context = engine.chromium.launch_persistent_context(
            Path(temp) / "profile", channel="chromium", headless=True, viewport={"width": 320, "height": 680},
            args=[f"--load-extension={extension}", f"--disable-extensions-except={extension}"],
        )
        try:
            worker = next(iter(context.service_workers), None) or context.wait_for_event("serviceworker")
            context.set_offline(True)
            context.add_init_script(CLIPBOARD)
            check(context, worker)
            print(f"PASS: built Mini translation, real MV3 ports, isolated clipboard (Chromium {context.browser.version})")
        finally:
            context.close()


if __name__ == "__main__":
    run_fixture()

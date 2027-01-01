"""Exercise both real settings templates with local transports and no user configuration."""
from pathlib import Path
import subprocess
import tempfile
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2]
ids = ["openai", "openai-responses", "anthropic", "gemini"]
shots = Path(tempfile.gettempdir()) / "cmspark-settings-shots"
shots.mkdir(exist_ok=True)


def values(select):
    return select.locator("option").evaluate_all("(opts) => opts.map(o => o.value)")


with tempfile.TemporaryDirectory() as out, sync_playwright() as p:
    for pkg, script in [("chrome-extension", "render-workspace-fixture.cjs"),
                        ("companion", "render-web-surface-fixtures.cjs")]:
        subprocess.run(["node", "scripts/" + script, out], cwd=root / pkg, check=True)
    browser = p.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 390, "height": 840}, locale="zh-CN")
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto((Path(out) / "index.html").as_uri())
    page.wait_for_function("Boolean(window.dispatchUI)")
    page.evaluate("""() => {
      window.dispatchUI({type:"SET_SETTINGS_OPEN",open:true})
      window.dispatchUI({type:"SET_CONFIG_SNAPSHOT",config:{...window.fixtureState.config,
        model_name:"custom", base_url:"https://example.invalid/v1"},revision:"fixture:1"})
      window.dispatchUI({type:"SET_CONFIG_HYDRATED",hydrated:true})
      window.dispatchUI({type:"OPEN_SETTINGS_SECTION",section:"model"})
    }""")
    settings = page.get_by_role("dialog", name="设置", exact=True)
    protocol = settings.get_by_label("API 协议", exact=True)
    expect(protocol).to_be_visible()
    assert values(protocol) == ids
    for identity in ids:
        protocol.select_option(identity)
        settings.get_by_role("button", name="测试模型连接").click()
        probe = page.evaluate("window.sent.filter(m=>m.type==='config.test').at(-1).llmOverride")
        assert probe["protocol"] == identity, probe
        assert probe["model_name"] == "custom" and probe["base_url"] == "https://example.invalid/v1"
    settings.get_by_role("button", name="OpenAI Responses", exact=True).click()
    expect(protocol).to_have_value("openai-responses")
    settings.get_by_role("button", name="Gemini", exact=True).click()
    expect(protocol).to_have_value("gemini")
    expect(settings.get_by_placeholder("输入模型名称或从列表选择", exact=True)).to_have_value("gemini-3.5-flash-lite")
    panel_suggestions = values(settings.locator("#model-options"))
    assert "gemini-3.5-flash-lite" in panel_suggestions and all(name.startswith("gemini-") for name in panel_suggestions)
    assert not {"gemini-2.5-flash", "gemini-2.5-pro"}.intersection(panel_suggestions)
    temp = settings.locator("#chat-temperature")
    expect(temp).to_be_disabled()
    model = settings.locator("#chat-model-name")
    model.fill("models/gemini-2.5-flash-lite")
    expect(temp).to_be_enabled()
    expect(settings.get_by_text("思考预算为 2,048 个 token", exact=False)).to_be_visible()
    model.fill("gemini-3.5-flash-lite")
    expect(temp).to_be_disabled()
    key = settings.locator("#chat-provider-key")
    base = settings.locator("#chat-base-url")
    gemini_url = "https://generativelanguage.googleapis.com/v1beta"
    key.fill("typed-for-this-recipient")
    base.fill(gemini_url + "/")
    expect(key).to_have_value("typed-for-this-recipient")
    base.fill("https://other.example.invalid/v1beta")
    expect(key).to_have_value("")
    expect(temp).to_be_enabled()
    assert not values(settings.locator("#model-options"))
    settings.get_by_role("button", name="Gemini", exact=True).click()
    page.evaluate("window.dispatchUI({type:'SET_TEST_RESULT',result:null})")
    settings.get_by_role("button", name="DeepSeek", exact=True).evaluate("el=>el.parentNode.scrollIntoView({block:'start'})")
    page.screenshot(path=shots / "extension-protocols.png")
    settings.locator("button.cm-settings-save").click()
    page.wait_for_function("window.sent.some(m=>m.type==='config.set')")
    patch = page.evaluate("window.sent.filter(m=>m.type==='config.set').at(-1).config")
    assert patch["protocol"] == "gemini" and patch["base_url"].endswith("/v1beta")
    assert not errors, errors
    page.close()

    page = browser.new_page(viewport={"width": 390, "height": 840}, locale="zh-CN")
    page.set_default_timeout(6000)
    page.on("pageerror", lambda e: errors.append(str(e)))
    html = (Path(out) / "settings.html").read_text()
    submitted = []

    def route(r):
        req = r.request
        if "/api/" not in req.url:
            r.fulfill(content_type="text/html", body=html)
        elif req.method == "GET":
            r.fulfill(json={"config_revision": "t:1", "llm": {"base_url": "https://example.invalid/v1",
                            "protocol": "openai-responses", "model_name": "fixture-model"},
                            "vision": {"enabled": True, "protocol": "gemini", "reuse_main_model": False}})
        else:
            submitted.append(req.post_data_json)
            r.fulfill(json={"ok": True, "config_revision": "t:2"})

    page.route("**/*", route)
    page.goto("http://127.0.0.1/?token=fixture")
    expect(page.locator("#protocol")).to_have_value("openai-responses")
    assert values(page.locator("#protocol")) == ids == values(page.locator("#visionProtocol"))
    page.locator("#apiKey").fill("fixture-key")
    page.get_by_role("button", name="Gemini", exact=True).click()
    expect(page.locator("#protocol")).to_have_value("gemini")
    expect(page.locator("#baseUrl")).to_have_value("https://generativelanguage.googleapis.com/v1beta")
    expect(page.locator("#apiKey")).to_have_value("")
    expect(page.locator("#protocolHint")).to_contain_text("x-goog-api-key")
    suggestions = values(page.locator("#modelList"))
    assert suggestions == panel_suggestions
    expect(page.locator("#modelName")).to_have_value("gemini-3.5-flash-lite")
    expect(page.locator("#temperature")).to_be_disabled()
    page.locator("#modelName").fill("gemini-2.5-flash-lite")
    expect(page.locator("#temperature")).to_be_enabled()
    page.locator("#modelName").fill("gemini-3.5-flash-lite")
    expect(page.locator("#temperature")).to_be_disabled()
    assert page.locator("[data-model^=deepseek]").count() == 0
    page.locator("#apiKey").fill("typed-for-this-recipient")
    page.locator("#baseUrl").fill(gemini_url + "/")
    expect(page.locator("#apiKey")).to_have_value("typed-for-this-recipient")
    page.locator("#baseUrl").fill("https://other.example.invalid/v1beta")
    expect(page.locator("#apiKey")).to_have_value("")
    assert not values(page.locator("#modelList"))
    page.get_by_role("button", name="Gemini", exact=True).click()
    page.locator("#visionProtocol").select_option("openai-responses")
    page.locator("#visionBaseUrl").fill("https://api.openai.com/v1")
    assert "gpt-4o" in values(page.locator("#visionModelList"))
    page.locator("#visionApiKey").fill("only-for-openai")
    page.locator("#visionBaseUrl").fill("https://other-vision.example.invalid/v1")
    expect(page.locator("#visionApiKey")).to_have_value("")
    assert not values(page.locator("#visionModelList"))
    page.evaluate("window.scrollTo(0,0)")
    page.screenshot(path=shots / "desktop-protocols.png", animations="disabled")
    with page.expect_response("**/api/config?*"):
        page.locator("#saveBtn").click()
    assert submitted[-1]["llm"]["protocol"] == "gemini"
    assert submitted[-1]["vision"]["protocol"] == "openai-responses"
    assert not errors, errors
    browser.close()
    print("PASS · four model formats, two UIs, saved drafts and probes")

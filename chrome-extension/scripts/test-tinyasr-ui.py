"""Exercise local model selection with scoped transports. No downloads or user preferences."""
from pathlib import Path
import json
import subprocess
import tempfile
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2]
manifest = json.loads((root / "companion/assets/tinyasr-models.manifest.json").read_text())
shots = Path(tempfile.gettempdir()) / "cmspark-settings-shots"
shots.mkdir(exist_ok=True)
models = {key: {"status": "absent", "downloadBytes": sum(f["size"] for f in pack["files"])}
          for key, pack in manifest["models"].items()}
models["medium"] = {"status": "absent"}
models["tinyasr-en-es-it-pt"]["status"] = "ready"

with tempfile.TemporaryDirectory() as out, sync_playwright() as p:
    subprocess.run(["node", "scripts/render-workspace-fixture.cjs", out], cwd=root / "chrome-extension", check=True)
    browser = p.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 390, "height": 840}, locale="zh-CN")
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto((Path(out) / "index.html").as_uri())
    page.wait_for_function("Boolean(window.dispatchUI)")
    page.evaluate("""models => {
        window.dispatchUI({type:"SET_SETTINGS_OPEN",open:true})
        window.dispatchUI({type:"SET_CONFIG_SNAPSHOT",config:window.fixtureState.config,revision:"fixture:1"})
        window.dispatchUI({type:"SET_CONFIG_HYDRATED",hydrated:true})
        window.dictation={sttEngine:"local",localModelId:"medium",recommendedModelId:"medium",models,
          binary:{status:"not_found"},diskBudgetMB:4096,diskUsedMB:32,autoFallbackToBrowser:false}
        window.dispatchUI({type:"SET_VOICE_MODEL_STATE",modelState:window.dictation})
        window.dispatchUI({type:"OPEN_SETTINGS_SECTION",section:"voice"})
    }""", models)
    settings = page.get_by_role("dialog", name="设置", exact=True)
    settings.get_by_role("button", name="听写引擎", exact=True).click()
    family = settings.get_by_role("group", name="本机模型系列")
    family.get_by_role("button", name="TinyASR", exact=True).click()
    pack = settings.locator("#tinyasr-language-pack")
    expect(pack.locator("option")).to_have_count(6)
    expect(settings.get_by_role("button", name="安装本机听写组件")).to_have_count(0)
    pack.select_option("tinyasr-zh")
    row = settings.locator('[data-voice-model="tinyasr-zh"]')
    expect(row).to_contain_text("39.2 MB")
    current = settings.get_by_role("status", name="当前本机模型")
    expect(current).to_contain_text("Whisper · medium")
    expect(current).to_contain_text("未就绪")
    family.evaluate("node=>node.scrollIntoView({block:'start'})")
    page.screenshot(path=shots / "tinyasr-pack.png", animations="disabled")
    row.get_by_role("button", name="下载", exact=True).click()
    page.wait_for_function("window.sent.some(x=>x.type==='voice.model.download'&&x.modelId==='tinyasr-zh'&&x.source==='settings')")
    assert not page.evaluate("window.sent.some(x=>x.type==='voice.model.set_active')")
    page.evaluate("""() => {
        dictation.models = {...dictation.models,"tinyasr-zh":{status:"ready",bytesOnDisk:39185289}}
        window.dispatchUI({type:"SET_VOICE_MODEL_STATE",modelState:{...dictation}})
        window.dispatchUI({type:"SET_VOICE_MODEL_PROGRESS",progress:null})
    }""")
    pack.select_option("tinyasr-en-es-it-pt")
    selected = settings.locator('[data-voice-model="tinyasr-en-es-it-pt"]')
    selected.get_by_role("button", name="设为活动").click()
    page.wait_for_function("window.sent.some(x=>x.type==='voice.model.set_active'&&x.modelId==='tinyasr-en-es-it-pt'&&x.source==='settings')")
    page.evaluate("""() => {
        dictation.localModelId="tinyasr-en-es-it-pt"
        window.dispatchUI({type:"SET_VOICE_MODEL_STATE",modelState:{...dictation}})
    }""")
    expect(selected).to_contain_text("使用中")
    assert selected.evaluate("node=>node.scrollWidth<=node.clientWidth+1")
    pack.select_option("tinyasr-zh")
    expect(current).to_contain_text("TinyASR · 英语")
    expect(current).to_contain_text("使用中")
    expect(row).not_to_contain_text("使用中")
    expect(row.get_by_role("button", name="设为活动")).to_be_visible()
    page.set_viewport_size({"width": 320, "height": 740})
    assert current.evaluate("node=>node.scrollWidth<=node.clientWidth+1")
    assert page.evaluate("window.sent.filter(x=>x.type==='voice.model.set_active').length") == 1
    assert not page.evaluate("window.sent.some(x=>x.type==='voice.binary.download'||x.type==='voice.model.set_engine')")
    page.evaluate("""window.dispatchUI({type:"OPEN_SETTINGS_SECTION",section:"voice"})""")
    language = settings.locator("#chat-dictation-language")
    expect(language).to_be_visible()
    assert language.locator("option").evaluate_all("(opts)=>opts.map(o=>o.value)") == ["en-US", "es-ES", "it-IT", "pt-BR"]
    language.select_option("it-IT")
    expect(language).to_have_value("it-IT")
    assert not errors, errors
    browser.close()
    print("TinyASR picker, explicit download/activation, language and narrow layout passed")

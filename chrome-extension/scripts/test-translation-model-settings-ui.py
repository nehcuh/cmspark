"""Exercise the real translation settings page with controllable Companion replies."""
from pathlib import Path
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as out, sync_playwright() as playwright:
    subprocess.run(["node", "scripts/render-workspace-fixture.cjs", out], cwd=root, check=True)
    browser = playwright.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page()
    page.set_default_timeout(5000)
    page.goto((Path(out) / "index.html").as_uri())
    page.wait_for_function("Boolean(window.dispatchUI)")
    page.evaluate("""() => {
        window.revision = 'fixture:1'
        window.center = {profiles:[], chat_profile_id:null, meeting_minutes_profile_id:null, translation:{
            mode:'custom', custom:{base_url:'https://example.test/v1', model_name:'old-model', protocol:'openai', has_key:true},
            local:null, profile_id:null
        }}
        window.fixtureResponse = (request) => {
            if (!['model.center.get','model.center.save'].includes(request.type)) return
            if (request.type === 'model.center.save') {
                if (request.config_revision !== window.revision) throw new Error('unexpected model save baseline')
                if (request.action.kind === 'set_translation') {
                    const {mode, base_url, model_name} = request.action
                    window.center.translation = {mode, local:{base_url, model_name}, custom:null, profile_id:null}
                } else if (request.action.kind === 'create') {
                    const {base_url, model_name} = request.action.provider
                    window.center.profiles.push({id:'new', name:request.action.name, base_url, model_name, has_key:true})
                }
                window.revision = 'fixture:' + (Number(window.revision.split(':')[1]) + 1)
            }
            queueMicrotask(() => window.emitRuntime({
                type:'model.center.state', id:request.id, config_revision:window.revision, model_center:structuredClone(window.center)
            }))
            return Promise.resolve({ok:true})
        }
        window.dispatchUI({type:'SET_CONFIG_SNAPSHOT', revision:'fixture:1', config:window.fixtureState.config})
        window.dispatchUI({type:'SET_CONFIG_HYDRATED', hydrated:true})
        window.dispatchUI({type:'OPEN_SETTINGS_SECTION', section:'model-translation'})
    }""")
    settings = page.get_by_role("dialog", name="设置", exact=True)
    panel = settings.locator('[data-settings-destination="model-translation"]')
    source = panel.get_by_role("combobox").first
    source.select_option("local")
    lookup = panel.get_by_role("button", name="读取本机模型", exact=True)
    lookup.click()
    panel.get_by_label("本机服务地址", exact=True).fill("http://127.0.0.1:1234/v1")
    lookup.click()
    page.evaluate("""() => {
        const [old, current] = window.sent.filter(m => m.type === 'model.translation.models')
        window.emitRuntime({type:current.type, id:current.id, models:['current-model']})
        window.emitRuntime({type:old.type, id:old.id, models:['obsolete-model']})
    }""")
    expect(panel.locator("datalist option")).to_have_attribute("value", "current-model")
    panel.get_by_label("模型名称", exact=True).fill("current-model")
    back = settings.get_by_role("button", name="返回模型与服务", exact=True)
    back.click()
    settings.get_by_role("button", name="翻译", exact=True).click()
    expect(source).to_be_enabled()
    expect(source).to_have_value("local")
    expect(panel.get_by_label("模型名称", exact=True)).to_have_value("current-model")

    # Rotating the saved custom key leaves its public model-center view unchanged.
    page.evaluate("window.revision = 'fixture:2'")
    panel.get_by_role("button", name="保存翻译模型", exact=True).click()
    expect(panel.get_by_role("alert")).to_contain_text("已在别处更改")
    assert not page.evaluate("window.sent.some(m => m.type === 'model.center.save')")
    expect(panel.get_by_label("模型名称", exact=True)).to_have_value("current-model")
    footer = settings.locator("button.cm-settings-save")
    page.evaluate("window.revision = 'fixture:3'")
    back.click()
    footer.click()
    expect(settings.get_by_role("alert").filter(has_text="已在别处更改").first).to_be_visible()
    assert not page.evaluate("window.sent.some(m => m.type === 'model.center.save')")

    settings.get_by_role("button", name="翻译", exact=True).click()
    page.evaluate("window.revision = 'fixture:4'")
    panel.get_by_role("button", name="刷新配置", exact=True).click()
    expect(panel.get_by_role("status")).to_contain_text("已保留翻译草稿")
    expect(panel.get_by_label("模型名称", exact=True)).to_have_value("current-model")
    page.evaluate("""() => {
        window.dispatchUI({type:'SET_CONFIG_SNAPSHOT', revision:window.revision, config:window.fixtureState.config})
        window.dispatchUI({type:'EDIT_SETTINGS_DRAFT', config:{temperature:0.43}})
    }""")
    back.click()
    settings.get_by_role("button", name="文本模型配置", exact=True).click()
    profiles = settings.locator('[data-settings-destination="model-profiles"]')
    profiles.get_by_label("配置名称", exact=True).fill("新增模型")
    profiles.get_by_label("服务地址", exact=True).fill("https://example.test/v1")
    profiles.get_by_label("模型名称", exact=True).fill("new-model")
    profiles.get_by_label("API Key", exact=True).fill("fixture-key")
    footer.click()
    page.wait_for_function("window.fixtureState.settingsSave.pending")
    page.evaluate("""() => {
        const write = window.sent.filter(m => m.type === 'config.set').at(-1)
        if (write.config_revision !== 'fixture:4') throw new Error('unexpected configuration baseline')
        window.revision = 'fixture:5'
        window.emitRuntime({type:'config.updated', id:write.id, config_revision:window.revision})
        window.dispatchUI({type:'SET_CONFIG_SNAPSHOT', id:write.id, revision:window.revision, appliedRevision:window.revision,
            config:{...window.fixtureState.config, ...write.config}})
    }""")
    page.wait_for_function("window.center.translation?.mode === 'local'")
    page.wait_for_function("window.center.profiles.length === 1")
    assert page.evaluate("window.sent.filter(m => m.type === 'model.center.save').map(m => [m.action.kind, m.config_revision])") == [
        ["set_translation", "fixture:5"], ["create", "fixture:6"]
    ]
    assert page.evaluate("window.center.translation.local") == {
        "base_url": "http://127.0.0.1:1234/v1",
        "model_name": "current-model",
    }
    browser.close()
    print("Translation settings passed draft navigation, conflict, footer save and stale discovery checks.")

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
                    const {mode, base_url, model_name, profile_id} = request.action
                    if (mode === 'profile') {
                        window.center.translation = {mode, profile_id, local:null, custom:null}
                    } else if (mode === 'local') {
                        window.center.translation = {mode, local:{base_url, model_name}, custom:null, profile_id:null}
                    } else if (mode === 'inherit') {
                        window.center.translation = {mode, local:null, custom:null, profile_id:null}
                    }
                } else if (request.action.kind === 'create') {
                    const {base_url, model_name} = request.action.provider
                    window.center.profiles.push({id:'profile-' + (window.center.profiles.length + 1), name:request.action.name, base_url, model_name, has_key:true})
                } else if (request.action.kind === 'remove') {
                    window.center.profiles = window.center.profiles.filter(p => p.id !== request.action.profile_id)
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

    # Issue 1 & Issue 4: profile creation return flow, explicit recipient selection,
    # stale validation error clearing, external conflict after return, and unready summaries.
    page2 = browser.new_page()
    page2.set_default_timeout(5000)
    page2.goto((Path(out) / "index.html").as_uri())
    page2.wait_for_function("Boolean(window.dispatchUI)")
    page2.evaluate("""() => {
        window.revision = 'fixture:1'
        window.center = {
            profiles: [],
            chat_profile_id: null,
            meeting_minutes_profile_id: null,
            translation: { mode: 'inherit', custom: null, local: null, profile_id: null }
        }
        window.fixtureResponse = (request) => {
            if (!['model.center.get','model.center.save'].includes(request.type)) return
            if (request.type === 'model.center.save') {
                if (request.config_revision !== window.revision) throw new Error('unexpected model save baseline: ' + request.config_revision + ' vs ' + window.revision)
                if (request.action.kind === 'set_translation') {
                    const {mode, profile_id, base_url, model_name} = request.action
                    if (mode === 'profile') window.center.translation = {mode, profile_id, local:null, custom:null}
                    else if (mode === 'local') window.center.translation = {mode, profile_id:null, local:{base_url, model_name}, custom:null}
                    else if (mode === 'inherit') window.center.translation = {mode, profile_id:null, local:null, custom:null}
                } else if (request.action.kind === 'create') {
                    const {base_url, model_name} = request.action.provider
                    window.center.profiles.push({
                        id: 'profile-' + (window.center.profiles.length + 1),
                        name: request.action.name, base_url, model_name, has_key: true
                    })
                } else if (request.action.kind === 'remove') {
                    window.center.profiles = window.center.profiles.filter(p => p.id !== request.action.profile_id)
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
    s2 = page2.get_by_role("dialog", name="设置", exact=True)
    t2 = s2.locator('[data-settings-destination="model-translation"]')
    src2 = t2.get_by_role("combobox").first
    save2 = t2.get_by_role("button", name="保存翻译模型", exact=True)
    back2 = s2.get_by_role("button", name="返回模型与服务", exact=True)

    # Switch to profile when empty, trigger validation error, then clear it by reverting draft (Issue 4A).
    src2.select_option("profile")
    prof_select = t2.get_by_role("combobox").nth(1)
    expect(prof_select).to_have_value("")
    save2.click()
    expect(t2.get_by_role("alert")).to_contain_text("请选择一个已保存的模型配置")
    src2.select_option("inherit")
    expect(t2.get_by_role("alert")).to_have_count(0)
    expect(save2).to_be_disabled()

    # Issue 1: choose profile while empty -> navigate to model-profiles -> create reusable profile -> return.
    src2.select_option("profile")
    back2.click()
    s2.get_by_role("button", name="文本模型配置", exact=True).click()
    p2 = s2.locator('[data-settings-destination="model-profiles"]')
    p2.get_by_label("配置名称", exact=True).fill("Translator")
    p2.get_by_label("模型名称", exact=True).fill("trans-model")
    p2.get_by_label("服务地址", exact=True).fill("https://trans.example.test/v1")
    p2.get_by_label("API Key", exact=True).fill("fixture-key")
    p2.get_by_role("button", name="保存模型", exact=True).click()
    page2.wait_for_function("window.center.profiles.length === 1")
    back2.click()
    s2.get_by_role("button", name="翻译", exact=True).click()
    expect(src2).to_have_value("profile")
    # Returning refreshes profiles immediately, keeps explicit placeholder selected (not silent auto-select).
    expect(prof_select.locator("option")).to_have_text(["请选择已保存的配置", "Translator · trans-model"])
    expect(prof_select).to_have_value("")
    save2.click()
    expect(t2.get_by_role("alert")).to_contain_text("请选择一个已保存的模型配置")
    # Explicitly select the new profile -> stale validation error clears and save succeeds with exact ID.
    prof_select.select_option("profile-1")
    expect(t2.get_by_role("alert")).to_have_count(0)
    save2.click()
    page2.wait_for_function("window.center.translation?.mode === 'profile' && window.center.translation?.profile_id === 'profile-1'")
    expect(t2.locator('[data-model-center="translation"] > p').nth(1)).to_have_text("当前 Translator")

    # External revision change while away must still raise conflict on save and preserve draft.
    src2.select_option("local")
    t2.get_by_label("模型名称", exact=True).fill("away-local-model")
    back2.click()
    page2.evaluate("window.revision = 'fixture:9'")
    s2.get_by_role("button", name="翻译", exact=True).click()
    expect(t2.get_by_label("模型名称", exact=True)).to_have_value("away-local-model")
    expect(t2.get_by_role("status")).to_contain_text("配置已在别处更新")
    before_conflict_saves = page2.evaluate("window.sent.filter(m => m.type === 'model.center.save').length")
    save2.click()
    expect(t2.get_by_role("alert")).to_contain_text("已在别处更改")
    assert page2.evaluate("window.sent.filter(m => m.type === 'model.center.save').length") == before_conflict_saves
    expect(t2.get_by_label("模型名称", exact=True)).to_have_value("away-local-model")

    # Issue 4B: unready profile/custom summaries match SettingsModelUses when has_key is false.
    src2.select_option("profile")
    expect(t2.get_by_role("alert")).to_have_count(0)
    page2.evaluate("""() => {
        window.center.profiles.push({
            id: 'profile-nokey', name: 'EnvProfile',
            base_url: 'https://env.example.test/v1', model_name: 'env-model', has_key: false
        })
        window.center.translation = { mode: 'profile', profile_id: 'profile-nokey', local: null, custom: null }
        window.revision = 'fixture:10'
    }""")
    t2.get_by_role("button", name="刷新配置", exact=True).click()
    expect(t2.locator('[data-model-center="translation"] > p').nth(1)).to_have_text("当前 所选配置未就绪")
    page2.evaluate("""() => {
        window.center.translation = {
            mode: 'custom', profile_id: null, local: null,
            custom: { base_url: 'https://custom.example.test/v1', model_name: 'custom-no-key', protocol: 'openai', has_key: false }
        }
        window.revision = 'fixture:11'
    }""")
    t2.get_by_role("button", name="刷新配置", exact=True).click()
    expect(t2.locator('[data-model-center="translation"] > p').nth(1)).to_have_text("当前 其他模型未就绪")

    # Trigger custom incomplete draft alert, then clear by filling missing key.
    t2.get_by_label("API Key", exact=True).fill("")
    t2.get_by_label("模型名称", exact=True).fill("custom-updated")
    save2.click()
    expect(t2.get_by_role("alert")).to_contain_text("请填写模型名称、服务地址和密钥")
    t2.get_by_label("API Key", exact=True).fill("new-secret")
    expect(t2.get_by_role("alert")).to_have_count(0)

    # Removing a drafted profile does not silently auto-select a remaining profile.
    src2.select_option("profile")
    prof_select.select_option("profile-1")
    back2.click()
    s2.get_by_role("button", name="文本模型配置", exact=True).click()
    p2.locator("li").filter(has_text="Translator").get_by_role("button", name="移除", exact=True).click()
    p2.get_by_role("button", name="确认移除", exact=True).click()
    page2.wait_for_function("!window.center.profiles.some(p => p.id === 'profile-1')")
    back2.click()
    s2.get_by_role("button", name="翻译", exact=True).click()
    expect(src2).to_have_value("profile")
    expect(prof_select).to_have_value("")
    save2.click()
    expect(t2.get_by_role("alert")).to_contain_text("请选择一个已保存的模型配置")
    browser.close()
    print("Translation settings passed draft navigation, conflict, footer save, profile creation return, validation clearing, readiness summary and stale discovery checks.")

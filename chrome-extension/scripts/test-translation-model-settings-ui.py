"""Exercise the real translation settings page with controllable Companion replies."""
from pathlib import Path
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as out, sync_playwright() as playwright:
    subprocess.run(["node", "scripts/render-workspace-fixture.cjs", out], cwd=root, check=True)
    browser = playwright.chromium.launch(channel="chrome", headless=True)

    # Scenario 1: Two-tier selection, local discovery staleness guard, conflict handling,
    # and combined footer save with main config + profile creation.
    page = browser.new_page()
    page.set_default_timeout(5000)
    page.goto((Path(out) / "index.html").as_uri())
    page.wait_for_function("Boolean(window.dispatchUI)")
    page.evaluate("""() => {
        window.revision = 'fixture:1'
        window.center = {
            profiles: [],
            chat_profile_id: null,
            meeting_minutes_profile_id: null,
            main_model: { model_name: 'main-chat-model', base_url: 'https://chat.example.test/v1', has_key: true, profile_name: null },
            configured_vision: { model_name: 'vision-cloud', base_url: 'https://vision.example.test/v1' },
            translation: {
                mode: 'custom',
                inherit_target: 'chat',
                legacy_inherit_minutes: false,
                custom: { base_url: 'https://example.test/v1', model_name: 'old-model', protocol: 'openai', has_key: true, temperature: null, reasoning_effort: null },
                local: null,
                profile_id: null,
                layout_receiver: 'vision',
                layout_timeout_ms: null,
                effective_layout_timeout_ms: 30000,
                inherited_vision_timeout_ms: 30000
            }
        }
        window.fixtureResponse = (request) => {
            if (!['model.center.get','model.center.save'].includes(request.type)) return
            if (request.type === 'model.center.save') {
                if (request.config_revision !== window.revision) throw new Error('unexpected model save baseline')
                if (request.action.kind === 'set_translation') {
                    const a = request.action
                    const prevTimeout = window.center.translation.layout_timeout_ms
                    const nextTimeout = a.layout_timeout_ms === undefined ? prevTimeout : a.layout_timeout_ms
                    const effTimeout = nextTimeout ?? window.center.translation.inherited_vision_timeout_ms
                    if (a.mode === 'profile') {
                        window.center.translation = { ...window.center.translation, mode: 'profile', profile_id: a.profile_id, local: null, custom: null, layout_receiver: 'vision', layout_timeout_ms: nextTimeout, effective_layout_timeout_ms: effTimeout, legacy_inherit_minutes: false }
                    } else if (a.mode === 'local') {
                        window.center.translation = {
                            ...window.center.translation,
                            mode: 'local',
                            profile_id: null,
                            custom: null,
                            local: {
                                base_url: a.base_url,
                                model_name: a.model_name,
                                temperature: a.temperature ?? null,
                                reasoning_effort: a.reasoning_effort ?? null,
                                reasoning_wire: a.reasoning_wire ?? null
                            },
                            layout_receiver: a.layout_receiver ?? 'vision',
                            layout_timeout_ms: nextTimeout,
                            effective_layout_timeout_ms: effTimeout,
                            legacy_inherit_minutes: false
                        }
                    } else if (a.mode === 'custom') {
                        window.center.translation = {
                            ...window.center.translation,
                            mode: 'custom',
                            profile_id: null,
                            local: null,
                            custom: {
                                base_url: a.provider.base_url,
                                model_name: a.provider.model_name,
                                protocol: a.provider.protocol,
                                has_key: true,
                                temperature: a.provider.temperature ?? null,
                                reasoning_effort: a.provider.reasoning_effort ?? null
                            },
                            layout_receiver: 'vision',
                            layout_timeout_ms: nextTimeout,
                            effective_layout_timeout_ms: effTimeout,
                            legacy_inherit_minutes: false
                        }
                    } else if (a.mode === 'inherit') {
                        window.center.translation = {
                            ...window.center.translation,
                            mode: 'inherit',
                            inherit_target: a.inherit_target ?? 'chat',
                            legacy_inherit_minutes: a.inherit_target === 'meeting_minutes',
                            local: null,
                            custom: null,
                            profile_id: null,
                            layout_receiver: 'vision',
                            layout_timeout_ms: nextTimeout,
                            effective_layout_timeout_ms: effTimeout
                        }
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
    top_select = panel.get_by_label("翻译模型方式", exact=True)
    expect(top_select.locator("option")).to_have_text(["跟随主对话模型", "单独设置翻译模型"])
    expect(top_select).to_have_value("dedicated")
    sub_select = panel.get_by_label("单独设置方式", exact=True)
    expect(sub_select.locator("option")).to_have_text(["本地模型", "远程模型", "从已保存的配置中选择"])
    expect(sub_select).to_have_value("custom")

    # Switch to local model and verify stale discovery replies cannot win.
    sub_select.select_option("local")
    lookup = panel.get_by_role("button", name="读取本机模型", exact=True)
    lookup.click()
    panel.get_by_label("本机服务地址", exact=True).fill("http://127.0.0.1:1234/v1")
    lookup.click()
    page.evaluate("""() => {
        const [old, current] = window.sent.filter(m => m.type === 'model.translation.models')
        window.emitRuntime({type:current.type, id:current.id, models:['current-model'], capabilities:{
            'current-model': { model_name: 'current-model', vision: 'unsupported', vision_source: 'server', reasoning_mode: 'unknown', reasoning_levels: [], reasoning_wire: 'none', reasoning_source: 'unknown', temperature_supported: true }
        }})
        window.emitRuntime({type:old.type, id:old.id, models:['obsolete-model']})
    }""")
    expect(panel.locator("datalist#translation-local-models option")).to_have_attribute("value", "current-model")
    panel.get_by_label("模型名称", exact=True).fill("current-model")
    back = settings.get_by_role("button", name="返回模型与服务", exact=True)
    back.click()
    settings.get_by_role("button", name="翻译", exact=True).click()
    expect(top_select).to_be_enabled()
    expect(sub_select).to_have_value("local")
    expect(panel.get_by_label("模型名称", exact=True)).to_have_value("current-model")

    # External conflict detection preserves local draft.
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
    assert page.evaluate("window.center.translation.local.model_name") == "current-model"

    # Scenario 2: Profile creation return flow, legacy minutes inherit migration,
    # verifiable local capabilities (multimodal + toggle + levels + incompatible switch reset),
    # remote temperature=0 & reasoning tuning, independent timeout save & reopen persistence!
    page2 = browser.new_page()
    page2.set_default_timeout(5000)
    page2.goto((Path(out) / "index.html").as_uri())
    page2.wait_for_function("Boolean(window.dispatchUI)")
    page2.evaluate("""() => {
        window.revision = 'fixture:1'
        window.localCaps = {
            'vl-levels': {
                model_name: 'vl-levels', vision: 'supported', vision_source: 'server',
                reasoning_mode: 'levels', reasoning_levels: ['none', 'low', 'medium', 'high'],
                reasoning_wire: 'reasoning_effort', reasoning_source: 'server', temperature_supported: true
            },
            'text-toggle': {
                model_name: 'text-toggle', vision: 'unsupported', vision_source: 'server',
                reasoning_mode: 'toggle', reasoning_levels: ['none', 'high'],
                reasoning_wire: 'enable_thinking', reasoning_source: 'server', temperature_supported: true
            },
            'text-unknown': {
                model_name: 'text-unknown', vision: 'unsupported', vision_source: 'server',
                reasoning_mode: 'unknown', reasoning_levels: [],
                reasoning_wire: 'none', reasoning_source: 'unknown', temperature_supported: true
            },
            'vl-notemp': {
                model_name: 'vl-notemp', vision: 'supported', vision_source: 'server',
                reasoning_mode: 'unsupported', reasoning_levels: [],
                reasoning_wire: 'none', reasoning_source: 'server', temperature_supported: false
            }
        }
        window.center = {
            profiles: [{
                id: 'profile-minutes', name: 'MinutesProfile',
                base_url: 'https://minutes.example.test/v1', model_name: 'minutes-model', has_key: true
            }],
            chat_profile_id: null,
            meeting_minutes_profile_id: 'profile-minutes',
            main_model: { model_name: 'main-chat-model', base_url: 'https://chat.example.test/v1', has_key: true, profile_name: null },
            configured_vision: null,
            translation: {
                mode: 'inherit',
                inherit_target: 'meeting_minutes',
                legacy_inherit_minutes: true,
                custom: null,
                local: null,
                profile_id: null,
                layout_receiver: 'vision',
                layout_timeout_ms: null,
                effective_layout_timeout_ms: 45000,
                inherited_vision_timeout_ms: 45000,
                main_translation_params: {
                    temperature: 0.3,
                    temperature_capped_from: 0.9,
                    reasoning_effort: 'low',
                    reasoning_source: 'auxiliary',
                    auxiliary_setting: 'low'
                },
                profile_translation_params: {
                    'profile-minutes': {
                        temperature: 0.3,
                        temperature_capped_from: 0.7,
                        reasoning_effort: null,
                        reasoning_source: 'omitted_unknown',
                        auxiliary_setting: 'low'
                    }
                }
            }
        }
        window.fixtureResponse = (request) => {
            if (request.type === 'model.translation.models') {
                queueMicrotask(() => window.emitRuntime({
                    type: 'model.translation.models',
                    id: request.id,
                    models: Object.keys(window.localCaps),
                    capabilities: structuredClone(window.localCaps)
                }))
                return Promise.resolve({ok: true})
            }
            if (!['model.center.get','model.center.save'].includes(request.type)) return
            if (request.type === 'model.center.save') {
                if (request.config_revision !== window.revision) throw new Error('unexpected model save baseline: ' + request.config_revision + ' vs ' + window.revision)
                if (request.action.kind === 'set_translation') {
                    const a = request.action
                    const prevTimeout = window.center.translation.layout_timeout_ms
                    const nextTimeout = a.layout_timeout_ms === undefined ? prevTimeout : a.layout_timeout_ms
                    const effTimeout = nextTimeout ?? window.center.translation.inherited_vision_timeout_ms
                    if (a.mode === 'profile') {
                        window.center.translation = { ...window.center.translation, mode: 'profile', profile_id: a.profile_id, local: null, custom: null, layout_receiver: 'vision', layout_timeout_ms: nextTimeout, effective_layout_timeout_ms: effTimeout, legacy_inherit_minutes: false, inherit_target: 'chat' }
                    } else if (a.mode === 'local') {
                        window.center.translation = {
                            ...window.center.translation, mode: 'local', profile_id: null, custom: null,
                            local: { base_url: a.base_url, model_name: a.model_name, temperature: a.temperature ?? null, reasoning_effort: a.reasoning_effort ?? null, reasoning_wire: a.reasoning_wire ?? null },
                            layout_receiver: a.layout_receiver ?? 'vision', layout_timeout_ms: nextTimeout, effective_layout_timeout_ms: effTimeout, legacy_inherit_minutes: false, inherit_target: 'chat'
                        }
                    } else if (a.mode === 'custom') {
                        window.center.translation = {
                            ...window.center.translation, mode: 'custom', profile_id: null, local: null,
                            custom: { base_url: a.provider.base_url, model_name: a.provider.model_name, protocol: a.provider.protocol, has_key: true, temperature: a.provider.temperature ?? null, reasoning_effort: a.provider.reasoning_effort ?? null },
                            layout_receiver: 'vision', layout_timeout_ms: nextTimeout, effective_layout_timeout_ms: effTimeout, legacy_inherit_minutes: false, inherit_target: 'chat'
                        }
                    } else if (a.mode === 'inherit') {
                        window.center.translation = {
                            ...window.center.translation, mode: 'inherit', inherit_target: a.inherit_target ?? 'chat',
                            legacy_inherit_minutes: a.inherit_target === 'meeting_minutes',
                            profile_id: null, local: null, custom: null, layout_receiver: 'vision', layout_timeout_ms: nextTimeout, effective_layout_timeout_ms: effTimeout
                        }
                    }
                } else if (request.action.kind === 'create') {
                    const {base_url, model_name} = request.action.provider
                    window.center.profiles.push({
                        id: 'profile-' + (window.center.profiles.length + 1),
                        name: request.action.name, base_url, model_name, has_key: true
                    })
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
    top2 = t2.get_by_label("翻译模型方式", exact=True)
    save2 = t2.get_by_role("button", name="保存翻译模型", exact=True)
    back2 = s2.get_by_role("button", name="返回模型与服务", exact=True)

    # Legacy inherit with independent meeting minutes shows exact legacy receiver & migration controls without silent switch.
    expect(t2.locator('[data-model-center="translation"] > p').nth(1)).to_contain_text("沿用旧设置（会议纪要）")
    expect(t2.locator('[data-model-center="translation"] > p').nth(1)).to_contain_text("MinutesProfile")
    expect(save2).to_be_disabled()
    t2.get_by_role("button", name="改为跟随主对话模型", exact=True).click()
    expect(save2).to_be_enabled()
    save2.click()
    page2.wait_for_function("window.center.translation.legacy_inherit_minutes === false && window.center.translation.inherit_target === 'chat'")
    expect(t2.locator('[data-model-center="translation"] > p').nth(1)).to_contain_text("跟随主对话模型 · main-chat-model")
    expect(t2.locator('[data-referenced-wire-params="true"]')).to_contain_text("温度：0.3（主对话模型为 0.9")
    expect(t2.locator('[data-referenced-wire-params="true"]')).to_contain_text("思考强度：低")

    # Select dedicated -> local -> discover capabilities -> select vl-levels, temp=0, effort=high, layout_receiver=local, timeout=120s.
    top2.select_option("dedicated")
    sub2 = t2.get_by_label("单独设置方式", exact=True)
    sub2.select_option("local")
    t2.get_by_role("button", name="读取本机模型", exact=True).click()
    t2.get_by_label("模型名称", exact=True).fill("vl-levels")
    expect(t2.locator("[data-local-vision-capability]")).to_have_attribute("data-local-vision-capability", "supported")
    temp_mode = t2.get_by_label("温度", exact=True)
    expect(temp_mode).to_have_value("default")
    temp_mode.select_option("custom")
    t2.get_by_label("温度数值", exact=True).fill("0")
    effort_sel = t2.get_by_label("思考强度", exact=True)
    expect(effort_sel.locator("option")).to_have_text(["使用模型默认", "关闭", "低", "中", "高"])
    effort_sel.select_option("high")
    layout_sel = t2.get_by_label("「保留版式」接收方", exact=True)
    layout_sel.select_option("local")
    timeout_in = t2.get_by_label("截图翻译超时（秒）", exact=True)
    expect(t2).to_contain_text("实际生效：45 秒")
    timeout_in.fill("120")
    expect(t2).to_contain_text("实际生效：120 秒")
    save2.click()
    page2.wait_for_function("window.center.translation.mode === 'local' && window.center.translation.layout_receiver === 'local' && window.center.translation.layout_timeout_ms === 120000")
    assert page2.evaluate("window.center.translation.local.temperature") == 0
    assert page2.evaluate("window.center.translation.local.reasoning_effort") == "high"

    # Close and reopen Settings via the real close button -> verify saved temperature=0, reasoning_effort='high', layout_receiver='local', timeout=120s persist!
    s2.get_by_role("button", name="关闭设置", exact=True).click()
    expect(s2).to_have_count(0)
    page2.evaluate("window.dispatchUI({type:'OPEN_SETTINGS_SECTION', section:'model-translation'})")
    expect(top2).to_have_value("dedicated")
    expect(sub2).to_have_value("local")
    expect(t2.get_by_label("模型名称", exact=True)).to_have_value("vl-levels")
    expect(t2.get_by_label("温度", exact=True)).to_have_value("custom")
    expect(t2.get_by_label("温度数值", exact=True)).to_have_value("0")
    expect(t2.get_by_label("思考强度", exact=True)).to_have_value("high")
    expect(t2.get_by_label("「保留版式」接收方", exact=True)).to_have_value("local")
    expect(t2.get_by_label("截图翻译超时（秒）", exact=True)).to_have_value("120")

    # Switching to toggle-only text model resets layout_receiver to vision and exposes ONLY toggle options (使用模型默认/关闭/开启).
    t2.get_by_label("模型名称", exact=True).fill("text-toggle")
    expect(t2.get_by_label("「保留版式」接收方", exact=True)).to_have_value("vision")
    expect(t2.get_by_label("「保留版式」接收方", exact=True).locator('option[value="local"]')).to_be_disabled()
    expect(t2.get_by_label("思考强度", exact=True).locator("option")).to_have_text(["使用模型默认", "关闭", "开启"])
    expect(t2.get_by_label("思考强度", exact=True)).to_have_value("high")

    # Switching to unknown local model disables reasoning and clears stale reasoning_effort!
    t2.get_by_label("模型名称", exact=True).fill("text-unknown")
    expect(t2.get_by_label("思考强度", exact=True)).to_be_disabled()
    expect(t2.get_by_label("思考强度", exact=True)).to_have_value("")

    # Switching to vl-notemp (temperature_supported=false) disables temperature and resets stale temperature=0!
    t2.get_by_label("模型名称", exact=True).fill("vl-notemp")
    expect(t2.get_by_label("温度", exact=True)).to_be_disabled()
    expect(t2.get_by_label("温度", exact=True)).to_have_value("default")

    # Remote custom model: documented GLM-5.1 toggle-only & GPT-5.4 temperature-unsupported & explicit temp=0 save.
    sub2.select_option("custom")
    t2.get_by_label("服务地址", exact=True).fill("https://open.bigmodel.cn/api/paas/v4")
    t2.get_by_label("模型名称", exact=True).fill("glm-5.1")
    t2.get_by_label("API Key", exact=True).fill("fixture-glm-key")
    expect(t2.get_by_label("思考强度", exact=True).locator("option")).to_have_text(["使用模型默认", "关闭", "开启"])
    t2.get_by_label("温度", exact=True).select_option("custom")
    t2.get_by_label("温度数值", exact=True).fill("0")
    t2.get_by_label("思考强度", exact=True).select_option("none")
    save2.click()
    page2.wait_for_function("window.center.translation.mode === 'custom' && window.center.translation.custom.temperature === 0 && window.center.translation.custom.reasoning_effort === 'none'")

    # Switch to GPT-5.4 (temperature unsupported) -> temperature resets to default & disables!
    t2.get_by_label("服务地址", exact=True).fill("https://api.openai.com/v1")
    t2.get_by_label("模型名称", exact=True).fill("gpt-5.4")
    expect(t2.get_by_label("温度", exact=True)).to_be_disabled()
    expect(t2.get_by_label("温度", exact=True)).to_have_value("default")

    # Profile return flow under dedicated -> profile ("从已保存的配置中选择"):
    sub2.select_option("profile")
    prof_select = t2.get_by_label("已保存的配置", exact=True)
    expect(prof_select).to_have_value("")
    save2.click()
    expect(t2.get_by_role("alert")).to_contain_text("请选择一个已保存的模型配置")
    back2.click()
    s2.get_by_role("button", name="文本模型配置", exact=True).click()
    p2 = s2.locator('[data-settings-destination="model-profiles"]')
    p2.get_by_label("配置名称", exact=True).fill("Translator")
    p2.get_by_label("模型名称", exact=True).fill("trans-model")
    p2.get_by_label("服务地址", exact=True).fill("https://trans.example.test/v1")
    p2.get_by_label("API Key", exact=True).fill("fixture-key")
    p2.get_by_role("button", name="保存模型", exact=True).click()
    page2.wait_for_function("window.center.profiles.length === 2")
    back2.click()
    s2.get_by_role("button", name="翻译", exact=True).click()
    expect(prof_select.locator("option")).to_have_text(["请选择已保存的配置", "MinutesProfile · minutes-model", "Translator · trans-model"])
    expect(prof_select).to_have_value("")
    prof_select.select_option("profile-2")
    expect(t2.get_by_role("alert")).to_have_count(0)
    save2.click()
    page2.wait_for_function("window.center.translation.mode === 'profile' && window.center.translation.profile_id === 'profile-2'")
    expect(t2.locator('[data-model-center="translation"] > p').nth(1)).to_have_text("当前 Translator")

    # Clearing independent timeout via "恢复沿用看图超时" restores inherited vision timeout.
    t2.get_by_role("button", name="恢复沿用看图超时", exact=True).click()
    expect(t2).to_contain_text("实际生效：45 秒")
    save2.click()
    page2.wait_for_function("window.center.translation.layout_timeout_ms === null")

    # Scenario 3: Reopen echo & capability verification states (delayed probe, timeout-only save without re-reading,
    # offline/unreachable server, replaced/incompatible server model, and switching back to model default).
    page3 = browser.new_page()
    page3.set_default_timeout(5000)
    page3.goto((Path(out) / "index.html").as_uri())
    page3.wait_for_function("Boolean(window.dispatchUI)")
    page3.evaluate("""() => {
        window.revision = 'fixture:1'
        window.probeMode = 'hold' // 'hold' | 'live' | 'offline' | 'replaced'
        window.pendingProbes = []
        window.savedActions = []
        window.center = {
            profiles: [],
            chat_profile_id: null,
            meeting_minutes_profile_id: null,
            main_model: { model_name: 'main-chat-model', base_url: 'https://chat.example.test/v1', has_key: true, profile_name: null },
            configured_vision: { model_name: 'vision-cloud', base_url: 'https://vision.example.test/v1' },
            translation: {
                mode: 'local',
                inherit_target: 'chat',
                legacy_inherit_minutes: false,
                custom: null,
                local: {
                    base_url: 'http://127.0.0.1:18080/v1',
                    model_name: 'vl-levels',
                    temperature: 0,
                    reasoning_effort: 'high',
                    reasoning_wire: 'reasoning_effort'
                },
                profile_id: null,
                layout_receiver: 'local',
                layout_timeout_ms: 120000,
                effective_layout_timeout_ms: 120000,
                inherited_vision_timeout_ms: 30000
            }
        }
        window.makeProbeReply = (mode) => {
            if (mode === 'live') {
                return {
                    models: ['vl-levels'],
                    capabilities: {
                        'vl-levels': {
                            model_name: 'vl-levels', vision: 'supported', vision_source: 'server',
                            reasoning_mode: 'levels', reasoning_levels: ['none', 'low', 'medium', 'high'],
                            reasoning_wire: 'reasoning_effort', reasoning_source: 'server', temperature_supported: true,
                            server_reachable: true, model_listed: true
                        }
                    }
                }
            }
            if (mode === 'offline') {
                return {
                    models: [],
                    capabilities: {
                        'vl-levels': {
                            model_name: 'vl-levels', vision: 'unknown', vision_source: 'unknown',
                            reasoning_mode: 'unknown', reasoning_levels: [],
                            reasoning_wire: 'none', reasoning_source: 'unknown', temperature_supported: true,
                            server_reachable: false, model_listed: false
                        }
                    }
                }
            }
            if (mode === 'replaced') {
                return {
                    models: ['other-plain-model'],
                    capabilities: {
                        'vl-levels': {
                            model_name: 'vl-levels', vision: 'unsupported', vision_source: 'server',
                            reasoning_mode: 'unsupported', reasoning_levels: [],
                            reasoning_wire: 'none', reasoning_source: 'server', temperature_supported: false,
                            server_reachable: true, model_listed: false
                        }
                    }
                }
            }
            return null
        }
        window.flushProbes = (mode) => {
            const reply = window.makeProbeReply(mode)
            const list = window.pendingProbes.splice(0)
            for (const req of list) {
                window.emitRuntime({ type: 'model.translation.models', id: req.id, ...reply })
            }
        }
        window.fixtureResponse = (request) => {
            if (request.type === 'model.translation.models') {
                if (window.probeMode === 'hold') {
                    window.pendingProbes.push(request)
                } else {
                    const reply = window.makeProbeReply(window.probeMode)
                    queueMicrotask(() => window.emitRuntime({ type: 'model.translation.models', id: request.id, ...reply }))
                }
                return Promise.resolve({ ok: true })
            }
            if (!['model.center.get', 'model.center.save'].includes(request.type)) return
            if (request.type === 'model.center.save') {
                window.savedActions.push(structuredClone(request.action))
                const a = request.action
                if (a.kind === 'set_translation' && a.mode === 'local') {
                    const nextTimeout = a.layout_timeout_ms === undefined ? window.center.translation.layout_timeout_ms : a.layout_timeout_ms
                    window.center.translation = {
                        ...window.center.translation,
                        mode: 'local',
                        local: {
                            base_url: a.base_url,
                            model_name: a.model_name,
                            temperature: a.temperature ?? null,
                            reasoning_effort: a.reasoning_effort ?? null,
                            reasoning_wire: a.reasoning_wire ?? null
                        },
                        layout_receiver: a.layout_receiver ?? 'vision',
                        layout_timeout_ms: nextTimeout,
                        effective_layout_timeout_ms: nextTimeout ?? 30000
                    }
                }
                window.revision = 'fixture:' + (Number(window.revision.split(':')[1]) + 1)
            }
            queueMicrotask(() => window.emitRuntime({
                type: 'model.center.state', id: request.id, config_revision: window.revision, model_center: structuredClone(window.center)
            }))
            return Promise.resolve({ ok: true })
        }
        window.dispatchUI({ type: 'SET_CONFIG_SNAPSHOT', revision: 'fixture:1', config: window.fixtureState.config })
        window.dispatchUI({ type: 'SET_CONFIG_HYDRATED', hydrated: true })
        window.dispatchUI({ type: 'OPEN_SETTINGS_SECTION', section: 'model-translation' })
    }""")
    s3 = page3.get_by_role("dialog", name="设置", exact=True)
    t3 = s3.locator('[data-settings-destination="model-translation"]')
    save3 = t3.get_by_role("button", name="保存翻译模型", exact=True)

    # 3a) Before probe settles: reopening saved vl-levels immediately shows temp=0, reasoning='high' (with probing tag),
    # layout_receiver='local', timeout=120 — NEVER blank '' or disabled!
    expect(t3.get_by_label("温度", exact=True)).to_have_value("custom")
    expect(t3.get_by_label("温度数值", exact=True)).to_have_value("0")
    r3 = t3.get_by_label("思考强度", exact=True)
    expect(r3).to_have_value("high")
    expect(r3).to_be_enabled()
    expect(r3).to_have_attribute("data-capability-status", "probing")
    expect(r3.locator("option")).to_have_text(["使用模型默认", "高（已保存，核验能力中…）"])
    expect(t3.get_by_label("「保留版式」接收方", exact=True)).to_have_value("local")
    expect(t3.get_by_label("截图翻译超时（秒）", exact=True)).to_have_value("120")

    # 3b) Editing ONLY timeout (120 -> 90) and saving before probe settles MUST preserve temp=0, reasoning='high', wire, layout_receiver='local'!
    t3.get_by_label("截图翻译超时（秒）", exact=True).fill("90")
    save3.click()
    page3.wait_for_function("window.savedActions.length === 1")
    first_save = page3.evaluate("window.savedActions[0]")
    assert first_save["temperature"] == 0, first_save
    assert first_save["reasoning_effort"] == "high", first_save
    assert first_save["reasoning_wire"] == "reasoning_effort", first_save
    assert first_save["layout_receiver"] == "local", first_save
    assert first_save["layout_timeout_ms"] == 90000, first_save

    # 3c) Once live probe settles, controls seamlessly transition to verified options with 'high' still selected.
    page3.evaluate("window.probeMode = 'live'; window.flushProbes('live')")
    expect(r3).to_have_attribute("data-capability-status", "verified")
    expect(r3.locator("option")).to_have_text(["使用模型默认", "关闭", "低", "中", "高"])
    expect(r3).to_have_value("high")

    # 3d) Close and reopen while local server is offline/unreachable: shows saved 'high' with '暂未核验', and timeout-only save preserves all saved fields!
    page3.evaluate("window.probeMode = 'offline'")
    s3.get_by_role("button", name="关闭设置", exact=True).click()
    expect(s3).to_have_count(0)
    page3.evaluate("window.dispatchUI({ type: 'OPEN_SETTINGS_SECTION', section: 'model-translation' })")
    expect(r3).to_have_attribute("data-capability-status", "unreachable")
    expect(r3).to_have_value("high")
    expect(r3.locator("option")).to_have_text(["使用模型默认", "高（已保存，暂未核验）"])
    expect(t3.get_by_label("「保留版式」接收方", exact=True)).to_have_value("local")
    t3.get_by_label("截图翻译超时（秒）", exact=True).fill("105")
    save3.click()
    page3.wait_for_function("window.savedActions.length === 2")
    offline_save = page3.evaluate("window.savedActions[1]")
    assert offline_save["temperature"] == 0, offline_save
    assert offline_save["reasoning_effort"] == "high", offline_save
    assert offline_save["reasoning_wire"] == "reasoning_effort", offline_save
    assert offline_save["layout_receiver"] == "local", offline_save
    assert offline_save["layout_timeout_ms"] == 105000, offline_save

    # 3e) Close and reopen after server replaced the model (no longer supports vision/temp/reasoning):
    # MUST NOT silently clear draft or rewrite saved config; displays saved values with alerts ('发送时将省略') and blocks saving stale fields!
    page3.evaluate("window.probeMode = 'replaced'")
    s3.get_by_role("button", name="关闭设置", exact=True).click()
    expect(s3).to_have_count(0)
    page3.evaluate("window.dispatchUI({ type: 'OPEN_SETTINGS_SECTION', section: 'model-translation' })")
    expect(r3).to_have_attribute("data-capability-status", "verified")
    expect(r3).to_have_value("high")
    expect(r3.locator("option")).to_have_text(["使用模型默认", "高（已保存，当前服务不支持，发送时将省略）"])
    expect(t3.get_by_label("温度", exact=True)).to_have_value("custom")
    expect(t3.get_by_label("「保留版式」接收方", exact=True)).to_have_value("local")
    expect(t3.get_by_role("alert").filter(has_text="发送时将省略").first).to_be_visible()
    assert page3.evaluate("window.savedActions.length") == 2
    # Attempting to save timeout change while stale incompatible fields remain is blocked fail-closed!
    t3.get_by_label("截图翻译超时（秒）", exact=True).fill("110")
    save3.click()
    expect(t3.get_by_role("alert").filter(has_text="不支持图像输入").first).to_be_visible()
    assert page3.evaluate("window.savedActions.length") == 2

    # 3f) Switching back to "模型默认" (temperature=default, reasoning='', layout_receiver='vision') saves cleanly and reopens as model default!
    t3.get_by_label("「保留版式」接收方", exact=True).select_option("vision")
    t3.get_by_label("温度", exact=True).select_option("default")
    r3.select_option("")
    save3.click()
    page3.wait_for_function("window.savedActions.length === 3")
    default_save = page3.evaluate("window.savedActions[2]")
    assert default_save["temperature"] is None, default_save
    assert default_save["reasoning_effort"] is None, default_save
    assert default_save["reasoning_wire"] is None, default_save
    assert default_save["layout_receiver"] == "vision", default_save
    assert default_save["layout_timeout_ms"] == 110000, default_save
    # Reopen against live server -> shows model default cleanly.
    page3.evaluate("window.probeMode = 'live'")
    s3.get_by_role("button", name="关闭设置", exact=True).click()
    expect(s3).to_have_count(0)
    page3.evaluate("window.dispatchUI({ type: 'OPEN_SETTINGS_SECTION', section: 'model-translation' })")
    expect(t3.get_by_label("温度", exact=True)).to_have_value("default")
    expect(r3).to_have_value("")
    expect(t3.get_by_label("「保留版式」接收方", exact=True)).to_have_value("vision")
    expect(t3.get_by_label("截图翻译超时（秒）", exact=True)).to_have_value("110")

    browser.close()
    print("PASS: translation model settings UI (2-tier, legacy migration, local/remote capabilities, reopen echo, offline/replaced guard, model default, layout receiver & independent timeout)")

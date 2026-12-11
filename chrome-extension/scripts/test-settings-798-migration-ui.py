"""Real headless Chrome verification for #798 legacy category, duplicate-entry convergence,
shell read-only guidance, and ordinary setting migration consistency.

Uses isolated synthetic message stubs and fictional inputs only:
- Zero live Companion connection, zero network tasks, zero shell execution,
  zero enabling network capability, zero access to ~/.cmspark-agent/config.json.
"""
from pathlib import Path
import subprocess
import tempfile
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parent.parent

FORBIDDEN_WRITE_TYPES = [
    "modules.set_enabled",
    "modules.set_profile",
    "modules.update",
    "netsec.authorize_task",
    "config.set",
    "pack.apply",
]


def assert_no_forbidden_writes(page, context: str) -> None:
    writes = page.evaluate(
        "(forbidden) => window.sent.filter(m => forbidden.includes(m?.type))",
        FORBIDDEN_WRITE_TYPES,
    )
    assert not writes, f"{context}: unexpected write messages sent: {writes}"


def main() -> None:
    with tempfile.TemporaryDirectory() as out:
        subprocess.run(["node", "scripts/render-workspace-fixture.cjs", out], cwd=root, check=True)
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.route("http://**/*", lambda route: route.abort())
            page.route("https://**/*", lambda route: route.abort())
            page.set_default_timeout(7000)

            errors: list[str] = []
            confirm_dialogs: list[str] = []
            page.on("pageerror", lambda err: errors.append(str(err)))

            def on_dialog(dialog):
                confirm_dialogs.append(dialog.message)
                dialog.dismiss()  # Always cancel confirmation — never actually switch profile or enable capabilities.

            page.on("dialog", on_dialog)

            page.goto((Path(out) / "index.html").as_uri())
            page.wait_for_function("Boolean(window.dispatchUI)")

            page.evaluate(
                """() => {
                window.dispatchUI({ type: 'SET_CONNECTION', state: 'connected' });
                window.dispatchUI({ type: 'SET_THREADS', threads: [{ id: 'demo-798', title: '迁移核查对话' }] });
                window.dispatchUI({ type: 'SET_ACTIVE_THREAD', threadId: 'demo-798' });
                window.dispatchUI({
                    type: 'SET_CONFIG_SNAPSHOT',
                    config: {
                        protocol: 'openai',
                        base_url: 'https://fixture-798.example/v1',
                        model_name: 'fixture-chat-model',
                        api_key: '',
                        vision_model_name: '',
                        vision_base_url: '',
                        vision_api_key: '',
                    },
                    revision: 'fixture-798:1',
                });
                window.dispatchUI({ type: 'SET_CONFIG_HYDRATED', hydrated: true });
                window.dispatchUI({
                    type: 'SET_MESSAGES',
                    messages: [
                        {
                            id: 'msg-shell-gate',
                            thread_id: 'demo-798',
                            role: 'assistant',
                            content: '🔌 **本机能力未开启或当前安装通道不足**\\n\\nshell 随 enterprise 档提供。请打开 **设置 → 工具与集成 → 本机能力** 的能力档确认升档。不要去找 shell 电源。命令执行仍需单独授权。',
                            created_at: '2026-12-11T00:00:00.000Z',
                            shellEnableNavigation: { packs: true, settingsSection: 'integrations' },
                        },
                        {
                            id: 'msg-netsec-ptr',
                            thread_id: 'demo-798',
                            role: 'assistant',
                            content: '正在检查扫描条件。',
                            created_at: '2026-12-11T00:00:01.000Z',
                            tool_calls: [
                                {
                                    id: 'tc-netsec-ptr',
                                    tool_name: 'netsec_port_scan',
                                    params: { targets: ['198.51.100.10'] },
                                    status: 'error',
                                    result: {
                                        success: false,
                                        error: 'module_disabled:netsec — enable in settings (modules.set_enabled) before use\\nsettings_path: 设置 → 工具与集成 → 网络授权（NetSec）',
                                        data: {
                                            error_code: 'SETTINGS_REQUIRED',
                                            reason: 'module_disabled',
                                            settings_section: 'integrations',
                                            settings_destination: 'tools-network',
                                            settings_path: '设置 → 工具与集成 → 网络授权（NetSec）',
                                        },
                                    },
                                },
                            ],
                        },
                    ],
                });
            }"""
            )

            # -----------------------------------------------------------------
            # Case 1: Chat SETTINGS_REQUIRED pointer card -> direct tools-network landing (no legacy "本机与工具")
            # -----------------------------------------------------------------
            ptr_card = page.get_by_test_id("settings-pointer-card")
            expect(ptr_card).to_be_visible()
            expect(ptr_card).to_contain_text("此能力需要先在设置中开启：设置 → 工具与集成 → 网络授权（NetSec）")
            assert "本机与工具" not in ptr_card.inner_text()

            page.evaluate("window.sent.length = 0")
            ptr_btn = page.get_by_test_id("settings-pointer-open-btn")
            ptr_btn.focus()
            page.keyboard.press("Enter")
            page.wait_for_function('document.activeElement?.id === "settings-destination-tools-network"')
            expect(page.locator('[data-settings-destination="tools-network"]')).to_be_visible()
            assert_no_forbidden_writes(page, "settings-pointer-open-btn")

            # Keyboard return: tools-network -> tools category -> settings home -> close
            back_btn = page.locator(".cm-settings-back")
            back_btn.focus()
            page.keyboard.press("Enter")
            expect(page.get_by_role("heading", name="工具与集成")).to_be_visible()
            back_btn.focus()
            page.keyboard.press("Enter")
            expect(page.locator(".cm-settings-home")).to_be_visible()
            page.get_by_role("button", name="关闭设置").click()
            expect(page.get_by_role("dialog", name="设置", exact=True)).to_be_hidden()

            # -----------------------------------------------------------------
            # Case 2: Shell read-only guidance (Chat -> PacksPanel all 4 states -> tools-capabilities confirm cancel)
            # -----------------------------------------------------------------
            page.evaluate("window.sent.length = 0")
            assert "本机与工具" not in page.locator(".cm-chat-content").inner_text()
            expect(page.locator(".cm-chat-content")).to_contain_text("设置 → 工具与集成 → 本机能力")
            open_profile_from_chat = page.get_by_role("button", name="打开能力档")
            open_profile_from_chat.focus()
            page.keyboard.press("Enter")
            page.wait_for_function('document.activeElement?.id === "settings-page-integrations"')
            assert page.evaluate(
                'Boolean(document.activeElement?.closest(\'[data-settings-destination="tools-capabilities"]\'))'
            )
            expect(page.locator('[data-settings-destination="tools-capabilities"]')).to_be_visible()
            assert "本机与工具" not in page.locator('[data-settings-destination="tools-capabilities"]').inner_text()
            assert_no_forbidden_writes(page, "chat shell navigation")

            # Hydrate community profile in CapabilityProfileSection & verify waiting-for-confirmation (dismissed -> zero writes)
            page.evaluate(
                """() => {
                const listIds = window.sent.filter(m => m.type === 'modules.list' && m.id).map(m => m.id);
                for (const id of listIds) {
                    window.emitRuntime({
                        type: 'modules.list',
                        id,
                        capability_profile: 'community',
                        shell_provision: 'community',
                        modules: {
                            shell: { available: true, enabled: false },
                            netsec: { available: true, enabled: false },
                        },
                    });
                }
            }"""
            )
            switch_btn = page.get_by_role("button", name="切换到 enterprise")
            expect(switch_btn).to_be_visible()
            page.evaluate("window.sent.length = 0")
            confirm_dialogs.clear()
            switch_btn.click()
            assert len(confirm_dialogs) == 1, f"expected explicit confirm dialog, got {confirm_dialogs}"
            assert "shell" in confirm_dialogs[0] and "netsec" in confirm_dialogs[0]
            assert_no_forbidden_writes(page, "cancelled enterprise profile confirm")

            # Close settings & open PacksPanel to verify ShellProvisionRow (community/unavailable/unknown/provided)
            # AND converged read-only NetSec row (no duplicate enable button in PacksPanel).
            page.get_by_role("button", name="关闭设置").click()
            expect(page.get_by_role("dialog", name="设置", exact=True)).to_be_hidden()

            page.get_by_role("button", name="场景与专家").first.click()
            page.wait_for_function("window.sent.some(m => m.type === 'modules.list')")

            def emit_modules_list(profile: str, shell_prov: str, modules: dict) -> None:
                page.evaluate(
                    """([profile, shellProv, mods]) => {
                    const listIds = window.sent.filter(m => m.type === 'modules.list' && m.id).map(m => m.id);
                    const latest = listIds[listIds.length - 1];
                    window.emitRuntime({
                        type: 'modules.list',
                        id: latest,
                        capability_profile: profile,
                        shell_provision: shellProv,
                        modules: mods,
                    });
                }""",
                    [profile, shell_prov, modules],
                )

            # 2a. Shell unavailable + NetSec unavailable -> honest unavailable copy, zero enable buttons
            emit_modules_list(
                "enterprise",
                "unavailable",
                {
                    "shell": {"available": False, "enabled": False},
                    "netsec": {"available": False, "enabled": False},
                },
            )
            expect(page.get_by_text("shell 模块不可用。这不是未开启的电源。")).to_be_visible()
            netsec_row = page.get_by_test_id("packs-netsec-status")
            expect(netsec_row).to_contain_text("不可用：网络扫描")
            assert netsec_row.get_by_role("button", name="开启").count() == 0

            # 2b. Shell unknown -> refresh sends ONLY read-only modules.list
            page.evaluate("window.sent.length = 0")
            page.get_by_role("button", name="刷新", exact=True).click()
            page.wait_for_function("window.sent.some(m => m.type === 'modules.list')")
            emit_modules_list(
                "enterprise",
                "unknown",
                {
                    "shell": {"available": True, "enabled": False},
                    "netsec": {"available": True, "enabled": False},
                },
            )
            expect(page.get_by_text("shell 提供状态未知。请刷新本机能力列表，不要再次切换相同档位。")).to_be_visible()
            page.evaluate("window.sent.length = 0")
            page.get_by_role("button", name="刷新本机能力列表").click()
            page.wait_for_function("window.sent.some(m => m.type === 'modules.list')")
            assert_no_forbidden_writes(page, "shell unknown refresh")

            # 2c. Shell community + NetSec off -> read-only navigation buttons for BOTH, zero duplicate NetSec enable button
            emit_modules_list(
                "community",
                "community",
                {
                    "shell": {"available": True, "enabled": False},
                    "netsec": {"available": True, "enabled": False},
                },
            )
            expect(netsec_row).to_contain_text("未开启：网络扫描")
            assert netsec_row.get_by_role("button", name="开启").count() == 0
            page.evaluate("window.sent.length = 0")
            go_netsec = netsec_row.get_by_role("button", name="前往网络授权")
            go_netsec.focus()
            page.keyboard.press("Enter")
            page.wait_for_function('document.activeElement?.id === "settings-destination-tools-network"')
            assert_no_forbidden_writes(page, "packs netsec read-only jump")
            page.get_by_role("button", name="关闭设置").click()
            expect(page.get_by_role("dialog", name="设置", exact=True)).to_be_hidden()

            # Re-open PacksPanel (ContextPanelHost closes the drawer while Settings is open) and verify
            # keyboard jump from ShellProvisionRow community -> tools-capabilities -> keyboard return
            page.evaluate("window.sent.length = 0")
            page.get_by_role("button", name="场景与专家").first.click()
            page.wait_for_function("window.sent.some(m => m.type === 'modules.list')")
            emit_modules_list(
                "community",
                "community",
                {
                    "shell": {"available": True, "enabled": False},
                    "netsec": {"available": True, "enabled": False},
                },
            )
            page.evaluate("window.sent.length = 0")
            go_shell_profile = page.get_by_role("button", name="前往能力档确认升档")
            go_shell_profile.focus()
            page.keyboard.press("Enter")
            page.wait_for_function('document.activeElement?.id === "settings-page-integrations"')
            assert page.evaluate(
                'Boolean(document.activeElement?.closest(\'[data-settings-destination="tools-capabilities"]\'))'
            )
            assert_no_forbidden_writes(page, "packs shell read-only jump")

            # 2d. Shell provided + NetSec enabled -> read-only status + deep-link to tools-network (still no duplicate switch)
            page.get_by_role("button", name="关闭设置").click()
            expect(page.get_by_role("dialog", name="设置", exact=True)).to_be_hidden()
            page.evaluate("window.sent.length = 0")
            page.get_by_role("button", name="场景与专家").first.click()
            page.wait_for_function("window.sent.some(m => m.type === 'modules.list')")
            emit_modules_list(
                "enterprise",
                "provided",
                {
                    "shell": {"available": True, "enabled": True},
                    "netsec": {"available": True, "enabled": True},
                },
            )
            expect(page.get_by_text("shell 已由 enterprise 档提供。执行命令仍需单独确认。")).to_be_visible()
            expect(netsec_row).to_contain_text("✓ 网络扫描")
            assert netsec_row.get_by_role("button", name="开启").count() == 0
            page.evaluate("window.sent.length = 0")
            netsec_row.get_by_role("button", name="网络扫描目标 / 本对话授权 → 设置").click()
            page.wait_for_function('document.activeElement?.id === "settings-destination-tools-network"')
            assert_no_forbidden_writes(page, "packs netsec enabled jump")

            # Keyboard back from tools-network -> tools -> settings home
            back_btn.focus()
            page.keyboard.press("Enter")
            expect(page.get_by_role("heading", name="工具与集成")).to_be_visible()
            back_btn.focus()
            page.keyboard.press("Enter")
            expect(page.locator(".cm-settings-home")).to_be_visible()

            # -----------------------------------------------------------------
            # Case 3: Existing ordinary setting migration consistency (model-translation)
            # -----------------------------------------------------------------
            # 3a. Entry 1: Home -> 模型与服务 -> 翻译
            page.locator('[data-settings-open-category="models"]').click()
            page.locator('[data-settings-open-destination="model-translation"]').click()
            trans_dest = page.locator('[data-settings-destination="model-translation"]')
            expect(trans_dest).to_be_visible()
            page.wait_for_function('document.activeElement?.id === "settings-destination-model-translation"')

            # Hydrate synthetic model.center.state (fictional config only)
            page.evaluate(
                """() => {
                window.emitRuntime({
                    type: 'model.center.state',
                    config_revision: 'fixture-798:1',
                    profiles: [],
                    uses: {
                        chat: { target: 'primary', model_name: 'fixture-chat-model', base_url: 'https://fixture-798.example/v1' },
                        translation: {
                            inherit_target: 'chat',
                            model_source: 'inherit',
                            layout_receiver: 'vision',
                            layout_timeout_ms: 60000,
                        },
                    },
                });
            }"""
            )
            expect(trans_dest).to_contain_text("跟随主对话模型")

            # Verify keyboard back to models category -> home
            back_btn.focus()
            page.keyboard.press("Enter")
            expect(page.get_by_role("heading", name="模型与服务")).to_be_visible()
            back_btn.focus()
            page.keyboard.press("Enter")
            expect(page.locator(".cm-settings-home")).to_be_visible()

            # 3b. Entry 2: SettingsIntentBar offline search "翻译模型" -> same model-translation destination, zero writes
            page.evaluate("window.sent.length = 0")
            assistant = page.get_by_test_id("settings-intent-bar")
            assistant.get_by_role("textbox").fill("翻译模型")
            assistant.get_by_role("button", name="打开设置", exact=True).click()
            page.wait_for_function('document.activeElement?.id === "settings-destination-model-translation"')
            expect(trans_dest).to_be_visible()
            assert_no_forbidden_writes(page, "offline search model-translation")

            # 3c. Disconnected/unavailable state on ordinary setting -> save disabled (no fake save)
            page.evaluate("window.dispatchUI({ type: 'SET_CONNECTION', state: 'disconnected' })")
            expect(page.locator("button.cm-settings-save")).to_be_disabled()
            page.evaluate("window.dispatchUI({ type: 'SET_CONNECTION', state: 'connected' })")

            # 3d. Fictional draft on ordinary setting (input-display) -> keyboard back preserves draft with zero writes
            back_btn.focus()
            page.keyboard.press("Enter")
            back_btn.focus()
            page.keyboard.press("Enter")
            page.locator('[data-settings-open-category="input"]').click()
            page.locator('[data-settings-open-destination="input-display"]').click()
            display_dest = page.locator('[data-settings-destination="input-display"]')
            expect(display_dest).to_be_visible()
            page.evaluate("window.sent.length = 0")
            reasoning_select = page.locator("#settings-reasoning-display")
            reasoning_select.select_option("always_open")
            expect(page.locator(".cm-settings-footer")).to_contain_text("有未保存的修改")
            assert_no_forbidden_writes(page, "ordinary setting local draft")
            back_btn.focus()
            page.keyboard.press("Enter")
            expect(page.locator(".cm-settings-footer")).to_contain_text("有未保存的修改")
            page.locator('[data-settings-open-destination="input-display"]').click()
            expect(reasoning_select).to_have_value("always_open")

            assert not errors, f"unexpected page errors: {errors}"
            browser.close()
            print(
                "PASS: #798 legacy category, settings-pointer tools-network, PacksPanel NetSec read-only convergence, "
                "shell read-only guidance (all 4 states + confirm cancel), keyboard return, and ordinary setting migration consistency passed"
            )


if __name__ == "__main__":
    main()

"""Real headless Chrome verification for #798 legacy category, duplicate-entry convergence,
shell read-only guidance, cross-page unavailable state consistency, and ordinary setting
migration consistency across narrow (420px) and wide (1260px) layouts.

Uses isolated synthetic message stubs and fictional inputs only:
- Zero live Companion connection, zero network tasks, zero shell execution,
  zero enabling network capability, zero access to ~/.cmspark-agent/config.json.
"""
import json
from pathlib import Path
import subprocess
import tempfile
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parent.parent
repo_root = root.parent

FORBIDDEN_WRITE_TYPES = [
    "modules.set_enabled",
    "modules.set_profile",
    "modules.update",
    "netsec.authorize_task",
    "config.set",
    "pack.apply",
]


def load_companion_gate_fixtures() -> dict:
    """Generate the exact pointer payload and chat.error lines using Companion's production functions."""
    script = """
    const { settingsRequiredResult } = require('./companion/dist/capability/settings-pointer.js');
    const { formatChatErrorLine } = require('./companion/dist/capability/user-gate-copy.js');
    const netsecResult = settingsRequiredResult(
      'netsec_port_scan',
      'module_disabled:netsec — enable in settings (modules.set_enabled) before use',
      'module_disabled'
    );
    const netsecChatError = formatChatErrorLine('non_recoverable', netsecResult.error);
    const shellChatError = formatChatErrorLine(
      'non_recoverable',
      'enterprise_profile_required — set capability_profile=enterprise for shell'
    );
    console.log(JSON.stringify({ netsecResult, netsecChatError, shellChatError }));
    """
    proc = subprocess.run(
        ["node", "-e", script],
        cwd=repo_root,
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(proc.stdout)


def assert_no_forbidden_writes(page, context: str) -> None:
    writes = page.evaluate(
        "(forbidden) => window.sent.filter(m => forbidden.includes(m?.type))",
        FORBIDDEN_WRITE_TYPES,
    )
    assert not writes, f"{context}: unexpected write messages sent: {writes}"


def open_packs_panel(page) -> None:
    summary = page.locator("summary", has_text="本机能力 · 影响所有对话")
    if not summary.is_visible():
        packs_btn = page.get_by_role("button", name="场景与专家").first
        if not packs_btn.is_visible():
            compose_btn = page.get_by_role("button", name="对话工具")
            compose_btn.wait_for(state="visible")
            compose_btn.click()
            packs_btn = page.get_by_test_id("compose-drawer").get_by_role("button", name="场景与专家")
        packs_btn.wait_for(state="visible")
        packs_btn.click()
        summary.wait_for(state="visible")
    if not summary.evaluate("el => Boolean(el.closest('details')?.open)"):
        summary.click()


def run_at_width(browser, fixture_dir: Path, width: int, gate_fixtures: dict) -> None:
    context = browser.new_context(viewport={"width": width, "height": 900})
    page = context.new_page()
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

    page.goto((fixture_dir / "index.html").as_uri())
    page.wait_for_function("Boolean(window.dispatchUI)")

    page.evaluate(
        """(fixtures) => {
        window.dispatchUI({ type: 'SET_CONNECTION', state: 'connected' });
        window.dispatchUI({ type: 'SET_THREADS', threads: [{ id: 'demo-798', title: '迁移核查对话' }] });
        window.dispatchUI({ type: 'SET_ACTIVE_THREAD', threadId: 'demo-798' });
        window.dispatchUI({
            type: 'SET_CONFIG_SNAPSHOT',
            config: {
                protocol: 'openai',
                base_url: 'https://fixture-798.invalid/v1',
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
                            result: fixtures.netsecResult,
                        },
                    ],
                },
            ],
        });
    }""",
        gate_fixtures,
    )
    page.wait_for_function("window.fixtureState?.activeThreadId === 'demo-798'")
    page.evaluate(
        """(fixtures) => {
        // Deliver Companion-formatted NetSec chat.error through real useWebSocket -> gateErrorChatMessage.
        window.emitRuntime({
            type: 'chat.error',
            thread_id: 'demo-798',
            error: fixtures.netsecChatError,
        });
    }""",
        gate_fixtures,
    )
    chat_content = page.locator(".cm-chat-content")
    expect(chat_content).to_contain_text("网络扫描（NetSec）未开启")
    page.wait_for_timeout(5)
    page.evaluate(
        """(fixtures) => {
        // Deliver Companion-formatted Shell chat.error on a distinct tick (distinct Date.now() id).
        window.emitRuntime({
            type: 'chat.error',
            thread_id: 'demo-798',
            error: fixtures.shellChatError,
        });
    }""",
        gate_fixtures,
    )
    expect(chat_content).to_contain_text("shell 随 enterprise 档提供")
    # Deliver BOTH human-edited NetSec remarks ("保留现有清单" vs "保留现有工具白名单") with full
    # current destination and no raw machine tokens — neither may be rewritten as "本对话工具面已收窄".
    edited_list = "网络扫描（NetSec）未开启。请到「设置 → 工具与集成 → 网络授权」核对。茉莉备注：本次只看状态，保留现有清单。"
    edited_whitelist = "网络扫描（NetSec）未开启。请到「设置 → 工具与集成 → 网络授权」核对。茉莉备注：本次只看状态，保留现有工具白名单。"
    for remark in (edited_list, edited_whitelist):
        page.wait_for_timeout(5)
        page.evaluate(
            """(text) => {
            window.emitRuntime({
                type: 'chat.error',
                thread_id: 'demo-798',
                error: text,
            });
        }""",
            remark,
        )
        expect(chat_content).to_contain_text(remark)

    # -----------------------------------------------------------------
    # Case 1: Chat SETTINGS_REQUIRED pointer card + chat.error consistency (NetSec & Shell)
    # -----------------------------------------------------------------
    ptr_card = page.get_by_test_id("settings-pointer-card")
    expect(ptr_card).to_be_visible()
    expect(ptr_card).to_contain_text("此能力需要先在设置中开启：设置 → 工具与集成 → 网络授权（NetSec）")
    assert "本机与工具" not in ptr_card.inner_text()

    expect(chat_content).to_contain_text("设置 → 工具与集成 → 网络授权")
    expect(chat_content).to_contain_text("shell 随 enterprise 档提供")
    expect(chat_content).to_contain_text("不要去找 shell 电源")
    expect(chat_content).to_contain_text("设置 → 工具与集成 → 本机能力")
    chat_text = chat_content.inner_text()
    assert "本机与工具" not in chat_text, f"[{width}px] stale category leaked into chat: {chat_text}"
    assert "开启对应电源" not in chat_text, f"[{width}px] chat.error wrongly rewrote to scene power switch: {chat_text}"
    assert "本对话工具面已收窄" not in chat_text, f"[{width}px] human-edited whitelist remark was hijacked: {chat_text}"
    assert "恢复全工具" not in chat_text, f"[{width}px] human-edited whitelist remark was hijacked: {chat_text}"
    # Only the shell chat.error (NOT the NetSec chat.error or edited remarks) renders shell navigation buttons.
    assert page.get_by_role("button", name="打开场景里的本机能力").count() == 1
    assert page.get_by_role("button", name="打开能力档").count() == 1

    page.evaluate("window.sent.length = 0")
    ptr_btn = page.get_by_test_id("settings-pointer-open-btn")
    ptr_btn.focus()
    page.keyboard.press("Enter")
    page.wait_for_function('document.activeElement?.id === "settings-destination-tools-network"')
    expect(page.locator('[data-settings-destination="tools-network"]')).to_be_visible()
    assert_no_forbidden_writes(page, f"{width}px settings-pointer-open-btn")

    # Keyboard return: tools-network -> tools category -> settings home -> close
    back_btn = page.locator(".cm-settings-back")
    back_btn.focus()
    page.keyboard.press("Enter")
    expect(page.get_by_role("heading", name="工具与集成")).to_be_visible()
    page.wait_for_function("Boolean(document.activeElement?.matches('[data-settings-open-destination]'))")
    back_btn.focus()
    page.keyboard.press("Enter")
    expect(page.locator(".cm-settings-home")).to_be_visible()
    page.wait_for_function("Boolean(document.activeElement?.matches('[data-settings-open-category]'))")
    page.get_by_role("button", name="关闭设置").click()
    expect(page.get_by_role("dialog", name="设置", exact=True)).to_be_hidden()

    # -----------------------------------------------------------------
    # Case 2: Shell read-only guidance + Cross-page available=false consistency
    # -----------------------------------------------------------------
    page.evaluate("window.sent.length = 0")
    open_profile_from_chat = page.get_by_role("button", name="打开能力档")
    open_profile_from_chat.focus()
    page.keyboard.press("Enter")
    page.wait_for_function('document.activeElement?.id === "settings-page-integrations"')
    assert page.evaluate(
        'Boolean(document.activeElement?.closest(\'[data-settings-destination="tools-capabilities"]\'))'
    )
    expect(page.locator('[data-settings-destination="tools-capabilities"]')).to_be_visible()
    assert "本机与工具" not in page.locator('[data-settings-destination="tools-capabilities"]').inner_text()
    assert_no_forbidden_writes(page, f"{width}px chat shell navigation")

    def reply_all_modules_list(profile: str, shell_prov: str, modules: dict) -> None:
        page.evaluate(
            """([profile, shellProv, mods]) => {
            const listIds = window.sent.filter(m => m.type === 'modules.list' && m.id).map(m => m.id);
            for (const id of listIds) {
                window.emitRuntime({
                    type: 'modules.list',
                    id,
                    capability_profile: profile,
                    shell_provision: shellProv,
                    modules: mods,
                });
            }
        }""",
            [profile, shell_prov, modules],
        )

    # Hydrate community profile in CapabilityProfileSection & verify waiting-for-confirmation (dismissed -> zero writes)
    reply_all_modules_list(
        "community",
        "community",
        {
            "shell": {"available": True, "enabled": False},
            "netsec": {"available": True, "enabled": False},
        },
    )
    switch_btn = page.get_by_role("button", name="切换到 enterprise")
    expect(switch_btn).to_be_visible()
    page.evaluate("window.sent.length = 0")
    confirm_dialogs.clear()
    switch_btn.click()
    assert len(confirm_dialogs) == 1, f"[{width}px] expected explicit confirm dialog, got {confirm_dialogs}"
    assert "shell" in confirm_dialogs[0] and "netsec" in confirm_dialogs[0]
    assert_no_forbidden_writes(page, f"{width}px cancelled enterprise profile confirm")

    page.get_by_role("button", name="关闭设置").click()
    expect(page.get_by_role("dialog", name="设置", exact=True)).to_be_hidden()

    # 2a. PacksPanel available=false -> jump to tools-network -> reply SAME available=false snapshot
    #     Landing page MUST stay "不可用" with disabled action (NEVER "未开启" + clickable "开启").
    page.evaluate("window.sent.length = 0")
    open_packs_panel(page)
    page.wait_for_function("window.sent.some(m => m.type === 'modules.list')")
    reply_all_modules_list(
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

    page.evaluate("window.sent.length = 0")
    netsec_row.get_by_role("button", name="前往网络授权").click()
    page.wait_for_function('document.activeElement?.id === "settings-destination-tools-network"')
    page.wait_for_function("window.sent.some(m => m.type === 'modules.list')")
    # Hold the landing page's modules.list replies past 650ms: while waiting for confirmation,
    # NetSecSettingsSection MUST NOT show "未开启" or an actionable "开启" button.
    netsec_settings = page.get_by_test_id("netsec-settings")
    loading_banner = netsec_settings.get_by_test_id("netsec-loading-banner")
    expect(loading_banner).to_be_visible()
    page.wait_for_timeout(650)
    expect(loading_banner).to_be_visible()
    assert "未开启" not in netsec_settings.inner_text()
    assert netsec_settings.get_by_role("button", name="开启").count() == 0
    expect(loading_banner.get_by_role("button", name="核对中…")).to_be_disabled()
    assert_no_forbidden_writes(page, f"{width}px pending modules.list before reply")

    # Release the SAME available=false snapshot (twice, to test duplicate receipt stability)
    reply_all_modules_list(
        "enterprise",
        "unavailable",
        {
            "shell": {"available": False, "enabled": False},
            "netsec": {"available": False, "enabled": False},
        },
    )
    reply_all_modules_list(
        "enterprise",
        "unavailable",
        {
            "shell": {"available": False, "enabled": False},
            "netsec": {"available": False, "enabled": False},
        },
    )
    unavail_banner = netsec_settings.get_by_test_id("netsec-unavailable-banner")
    expect(unavail_banner).to_be_visible()
    expect(unavail_banner).to_contain_text("不可用")
    assert "未开启" not in netsec_settings.inner_text()
    assert netsec_settings.get_by_role("button", name="开启").count() == 0
    expect(unavail_banner.get_by_role("button", name="不可用")).to_be_disabled()

    # Control: available=true, enabled=false displays "未开启" + enabled "开启" (never clicked — zero writes),
    # then switching back to available=false restores disabled "不可用".
    page.evaluate(
        """() => {
        window.emitRuntime({
            type: 'modules.updated',
            modules: {
                shell: { available: true, enabled: false },
                netsec: { available: true, enabled: false },
            },
        });
    }"""
    )
    expect(netsec_settings).to_contain_text("本机「网络扫描」能力未开启")
    expect(netsec_settings.get_by_role("button", name="开启")).to_be_enabled()
    page.evaluate(
        """() => {
        window.emitRuntime({
            type: 'modules.updated',
            modules: {
                shell: { available: false, enabled: false },
                netsec: { available: false, enabled: false },
            },
        });
    }"""
    )
    expect(unavail_banner).to_be_visible()
    assert netsec_settings.get_by_role("button", name="开启").count() == 0
    assert_no_forbidden_writes(page, f"{width}px unavailable cross-page landing")
    page.get_by_role("button", name="关闭设置").click()
    expect(page.get_by_role("dialog", name="设置", exact=True)).to_be_hidden()

    # 2b. Shell unknown -> refresh sends ONLY read-only modules.list
    page.evaluate("window.sent.length = 0")
    open_packs_panel(page)
    page.wait_for_function("window.sent.some(m => m.type === 'modules.list')")
    reply_all_modules_list(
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
    assert_no_forbidden_writes(page, f"{width}px shell unknown refresh")

    # 2c. Shell community + NetSec off -> read-only navigation buttons for BOTH, zero duplicate NetSec enable button
    reply_all_modules_list(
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
    assert_no_forbidden_writes(page, f"{width}px packs netsec read-only jump")
    page.get_by_role("button", name="关闭设置").click()
    expect(page.get_by_role("dialog", name="设置", exact=True)).to_be_hidden()

    # Re-open PacksPanel and verify keyboard jump from ShellProvisionRow community -> tools-capabilities
    page.evaluate("window.sent.length = 0")
    open_packs_panel(page)
    page.wait_for_function("window.sent.some(m => m.type === 'modules.list')")
    reply_all_modules_list(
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
    assert_no_forbidden_writes(page, f"{width}px packs shell read-only jump")

    # 2d. Control: Shell provided + NetSec enabled with empty allowlist -> read-only status + empty-target disabled auth
    page.get_by_role("button", name="关闭设置").click()
    expect(page.get_by_role("dialog", name="设置", exact=True)).to_be_hidden()
    page.evaluate("window.sent.length = 0")
    open_packs_panel(page)
    page.wait_for_function("window.sent.some(m => m.type === 'modules.list')")
    reply_all_modules_list(
        "enterprise",
        "provided",
        {
            "shell": {"available": True, "enabled": True},
            "netsec": {"available": True, "enabled": True, "target_allowlist": []},
        },
    )
    expect(page.get_by_text("shell 已由 enterprise 档提供。执行命令仍需单独确认。")).to_be_visible()
    expect(netsec_row).to_contain_text("✓ 网络扫描")
    assert netsec_row.get_by_role("button", name="开启").count() == 0
    page.evaluate("window.sent.length = 0")
    netsec_row.get_by_role("button", name="网络扫描目标 / 本对话授权 → 设置").click()
    page.wait_for_function('document.activeElement?.id === "settings-destination-tools-network"')
    page.wait_for_function("window.sent.some(m => m.type === 'modules.list')")
    reply_all_modules_list(
        "enterprise",
        "provided",
        {
            "shell": {"available": True, "enabled": True},
            "netsec": {"available": True, "enabled": True, "target_allowlist": []},
        },
    )
    expect(netsec_settings).to_contain_text("尚未添加目标")
    expect(netsec_settings.get_by_role("button", name="授权全部")).to_be_disabled()
    assert_no_forbidden_writes(page, f"{width}px packs netsec enabled control")

    # Keyboard back from tools-network -> tools -> settings home
    back_btn.focus()
    page.keyboard.press("Enter")
    expect(page.get_by_role("heading", name="工具与集成")).to_be_visible()
    page.wait_for_function("Boolean(document.activeElement?.matches('[data-settings-open-destination]'))")
    back_btn.focus()
    page.keyboard.press("Enter")
    expect(page.locator(".cm-settings-home")).to_be_visible()
    page.wait_for_function("Boolean(document.activeElement?.matches('[data-settings-open-category]'))")

    # -----------------------------------------------------------------
    # Case 3: Existing ordinary setting migration consistency (model-translation + input-display)
    # -----------------------------------------------------------------
    page.locator('[data-settings-open-category="models"]').click()
    page.locator('[data-settings-open-destination="model-translation"]').click()
    trans_dest = page.locator('[data-settings-destination="model-translation"]')
    expect(trans_dest).to_be_visible()
    page.wait_for_function('document.activeElement?.id === "settings-destination-model-translation"')

    page.evaluate(
        """() => {
        window.emitRuntime({
            type: 'model.center.state',
            config_revision: 'fixture-798:1',
            profiles: [],
            uses: {
                chat: { target: 'primary', model_name: 'fixture-chat-model', base_url: 'https://fixture-798.invalid/v1' },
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

    back_btn.focus()
    page.keyboard.press("Enter")
    expect(page.get_by_role("heading", name="模型与服务")).to_be_visible()
    page.wait_for_function("Boolean(document.activeElement?.matches('[data-settings-open-destination]'))")
    back_btn.focus()
    page.keyboard.press("Enter")
    expect(page.locator(".cm-settings-home")).to_be_visible()
    page.wait_for_function("Boolean(document.activeElement?.matches('[data-settings-open-category]'))")

    # Entry 2: SettingsIntentBar offline search "翻译模型" -> same model-translation destination, zero writes
    page.evaluate("window.sent.length = 0")
    assistant = page.get_by_test_id("settings-intent-bar")
    assistant.get_by_role("textbox").fill("翻译模型")
    assistant.get_by_role("button", name="打开设置", exact=True).click()
    page.wait_for_function('document.activeElement?.id === "settings-destination-model-translation"')
    expect(trans_dest).to_be_visible()
    assert_no_forbidden_writes(page, f"{width}px offline search model-translation")

    # Disconnected state on ordinary setting -> save disabled (no fake save)
    page.evaluate("window.dispatchUI({ type: 'SET_CONNECTION', state: 'disconnected' })")
    expect(page.locator("button.cm-settings-save")).to_be_disabled()
    page.evaluate("window.dispatchUI({ type: 'SET_CONNECTION', state: 'connected' })")

    # Fictional draft on ordinary setting (input-display) -> keyboard back preserves draft with zero writes
    back_btn.focus()
    page.keyboard.press("Enter")
    page.wait_for_function("Boolean(document.activeElement?.matches('[data-settings-open-destination]'))")
    back_btn.focus()
    page.keyboard.press("Enter")
    page.wait_for_function("Boolean(document.activeElement?.matches('[data-settings-open-category]'))")
    page.locator('[data-settings-open-category="input"]').click()
    page.locator('[data-settings-open-destination="input-display"]').click()
    page.wait_for_function('document.activeElement?.id === "settings-destination-input-display"')
    display_dest = page.locator('[data-settings-destination="input-display"]')
    expect(display_dest).to_be_visible()
    page.evaluate("window.sent.length = 0")
    reasoning_select = page.locator("#settings-reasoning-display")
    reasoning_select.select_option("always_open")
    expect(page.locator(".cm-settings-footer")).to_contain_text("有未保存的修改")
    assert_no_forbidden_writes(page, f"{width}px ordinary setting local draft")
    back_btn.focus()
    page.keyboard.press("Enter")
    expect(page.locator(".cm-settings-footer")).to_contain_text("有未保存的修改")
    page.locator('[data-settings-open-destination="input-display"]').click()
    expect(reasoning_select).to_have_value("always_open")

    assert not errors, f"[{width}px] unexpected page errors: {errors}"
    context.close()


def main() -> None:
    gate_fixtures = load_companion_gate_fixtures()
    with tempfile.TemporaryDirectory() as out:
        subprocess.run(["node", "scripts/render-workspace-fixture.cjs", out, "--real-hook"], cwd=root, check=True)
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True)
            for width in (420, 1260):
                run_at_width(browser, Path(out), width, gate_fixtures)
            browser.close()
            print(
                "PASS: #798 legacy category, settings-pointer tools-network, chat.error consistency (NetSec & Shell), "
                "cross-page available=false unavailable state, PacksPanel NetSec read-only convergence, "
                "shell read-only guidance, keyboard return, and ordinary setting migration consistency passed at 420px and 1260px"
            )


if __name__ == "__main__":
    main()

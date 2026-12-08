"""Real headless Chrome interactive acceptance for #798 settings convergence (local message stubs only; zero network tasks, zero live config access)."""
from pathlib import Path
import subprocess, tempfile
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent

with tempfile.TemporaryDirectory() as out:
    subprocess.run(['node', 'scripts/render-workspace-fixture.cjs', out], cwd=root, check=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome', headless=True)
        page = browser.new_page(viewport={'width': 1440, 'height': 900})
        page.set_default_timeout(6000)
        page.clock.install()
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))

        dialog_decisions = []
        dialog_messages = []

        def on_dialog(dialog):
            dialog_messages.append(dialog.message)
            accept = dialog_decisions.pop(0) if dialog_decisions else True
            if accept:
                dialog.accept()
            else:
                dialog.dismiss()

        page.on('dialog', on_dialog)
        page.goto((Path(out) / 'index.html').as_uri())
        page.wait_for_function('Boolean(window.dispatchUI)')

        # Set up local message stub hook without touching live Companion or any network target
        page.evaluate("""() => {
            window.netsecStubMode = 'ok';
            window.netsecLastError = null;
            Object.defineProperty(chrome.runtime, 'lastError', {
                configurable: true,
                get: () => window.netsecLastError ? { message: window.netsecLastError } : undefined,
            });
            window.fixtureResponse = (message, callback) => {
                if (['modules.set_enabled', 'modules.update', 'netsec.authorize_task', 'acp.rediscover', 'acp.adopt_discovered'].includes(message.type)) {
                    const mode = window.netsecStubMode;
                    if (mode === 'lastError') {
                        window.netsecLastError = 'fixture channel closed';
                        try { callback?.(undefined); } finally { window.netsecLastError = null; }
                        return Promise.resolve(undefined);
                    }
                    if (mode === 'refuse') {
                        const res = { ok: false, error: 'fixture companion refused' };
                        callback?.(res);
                        return Promise.resolve(res);
                    }
                    const ack = { ok: true, id: message.id };
                    callback?.(ack);
                    return Promise.resolve(ack);
                }
            };
        }""")

        # 1. Keyboard deep-link from PacksPanel to tools-network with heading focus
        page.evaluate("""() => {
            window.dispatchUI({ type: 'SET_THREADS', threads: [{ id: 'demo-0', title: '演示对话' }] });
            window.dispatchUI({ type: 'SET_ACTIVE_THREAD', threadId: 'demo-0' });
        }""")
        page.get_by_role('button', name='场景与专家').first.click()
        netsec_jump = page.get_by_role('button', name='网络扫描目标 / 本对话授权 → 设置')
        netsec_jump.wait_for()
        netsec_jump.focus()
        page.keyboard.press('Enter')
        page.wait_for_function('document.activeElement?.id === "settings-destination-tools-network"')

        # Hydrate enterprise + enabled netsec via modules.list
        page.evaluate("""() => {
            const listIds = window.sent.filter(m => m.type === 'modules.list' && m.id).map(m => m.id);
            for (const id of listIds) {
                window.emitRuntime({
                    type: 'modules.list',
                    id,
                    capability_profile: 'enterprise',
                    shell_provision: 'provided',
                    modules: {
                        shell: { available: true, enabled: true },
                        netsec: { available: true, enabled: true, target_allowlist: [] },
                    },
                });
            }
        }""")

        netsec = page.get_by_test_id('netsec-settings')
        netsec.wait_for()
        target_input = netsec.locator('input[type="text"]')
        add_btn = netsec.get_by_role('button', name='添加', exact=True)

        # 2. Unrelated voice error + foreign-id error MUST NOT cancel pending auth or show in NetSec
        page.evaluate('window.sent.length = 0')
        dialog_decisions.append(True)
        target_input.fill('10.10.0.5')
        add_btn.click()
        assert len(dialog_messages) == 1 and '10.10.0.5' in dialog_messages[0]
        sent_update = page.evaluate('window.sent.find(m => m.type === "modules.update")')
        assert sent_update and sent_update.get('id', '').startswith('netsec-allowlist-')

        page.evaluate("""() => {
            window.emitRuntime({ type: 'error', family: 'voice', request_type: 'voice.model.download', error: 'fixture unrelated voice failure' });
            window.emitRuntime({ type: 'error', id: 'foreign-op-1', error: 'fixture foreign error' });
        }""")
        assert 'fixture unrelated voice failure' not in netsec.inner_text()
        assert 'fixture foreign error' not in netsec.inner_text()
        assert add_btn.is_disabled(), 'unrelated errors must not release busy'
        assert target_input.input_value() == '10.10.0.5', 'draft stays until authoritative modules.updated'

        # Authoritative modules.updated clears draft and chains netsec.authorize_task
        page.evaluate("""(id) => {
            window.emitRuntime({
                type: 'modules.updated',
                id,
                module: { target_allowlist: ['10.10.0.5'] },
                modules: { netsec: { available: true, enabled: true, target_allowlist: ['10.10.0.5'] } },
            });
        }""", sent_update['id'])
        sent_auth = page.evaluate('window.sent.filter(m => m.type === "netsec.authorize_task")')
        assert len(sent_auth) == 1
        assert sent_auth[0]['user_gesture'] is True
        assert sent_auth[0]['targets'] == ['10.10.0.5']
        assert sent_auth[0]['thread_id'] == 'demo-0'
        assert sent_auth[0].get('id', '').startswith('netsec-auth-')
        assert target_input.input_value() == ''

        # Duplicate modules.updated with retired id must NOT fire a second netsec.authorize_task
        page.evaluate("""(id) => {
            window.emitRuntime({
                type: 'modules.updated',
                id,
                module: { target_allowlist: ['10.10.0.5'] },
                modules: { netsec: { available: true, enabled: true, target_allowlist: ['10.10.0.5'] } },
            });
        }""", sent_update['id'])
        assert page.evaluate('window.sent.filter(m => m.type === "netsec.authorize_task").length') == 1

        # Authoritative netsec.authorized settles into role="status" live region and persistent thread row
        page.evaluate("""(id) => {
            window.emitRuntime({
                type: 'netsec.authorized',
                id,
                thread: { id: 'demo-0', title: '演示对话', netsec_task_auth: { authorized: true, targets: ['10.10.0.5'], at: '2026-12-08T08:00:00.000Z' } },
            });
        }""", sent_auth[0]['id'])
        netsec.get_by_role('status').get_by_text('本对话已授权 1 个扫描目标').wait_for()
        assert '本对话已授权: 10.10.0.5' in netsec.inner_text()

        # 3. Cancel confirmation (click and Enter) preserves draft and sends 0 modules.update
        page.evaluate('window.sent.length = 0')
        target_input.fill('10.10.0.9')
        dialog_decisions.append(False)
        add_btn.click()
        assert target_input.input_value() == '10.10.0.9'
        assert page.evaluate('window.sent.filter(m => m.type === "modules.update").length') == 0

        dialog_decisions.append(False)
        target_input.focus()
        page.keyboard.press('Enter')
        assert target_input.input_value() == '10.10.0.9'
        assert page.evaluate('window.sent.filter(m => m.type === "modules.update").length') == 0

        # 4. Channel failures (lastError & {ok:false}) preserve draft, show role="alert", release busy, and recover on retry
        target_input.fill('10.10.0.8')
        page.evaluate('window.sent.length = 0; window.netsecStubMode = "lastError"')
        dialog_decisions.append(True)
        add_btn.click()
        netsec.get_by_role('alert').get_by_text('fixture channel closed').wait_for()
        assert not add_btn.is_disabled()
        assert target_input.input_value() == '10.10.0.8'
        assert page.evaluate('window.sent.filter(m => m.type === "netsec.authorize_task").length') == 0

        page.evaluate('window.sent.length = 0; window.netsecStubMode = "refuse"')
        dialog_decisions.append(True)
        add_btn.click()
        netsec.get_by_role('alert').get_by_text('fixture companion refused').wait_for()
        assert not add_btn.is_disabled()
        assert target_input.input_value() == '10.10.0.8'
        assert page.evaluate('window.sent.filter(m => m.type === "netsec.authorize_task").length') == 0

        # Recovery retry succeeds
        page.evaluate('window.sent.length = 0; window.netsecStubMode = "ok"')
        dialog_decisions.append(True)
        add_btn.click()
        recover_update = page.evaluate('window.sent.find(m => m.type === "modules.update")')
        page.evaluate("""(id) => {
            window.emitRuntime({
                type: 'modules.updated',
                id,
                module: { target_allowlist: ['10.10.0.5', '10.10.0.8'] },
                modules: { netsec: { available: true, enabled: true, target_allowlist: ['10.10.0.5', '10.10.0.8'] } },
            });
        }""", recover_update['id'])
        recover_auth = page.evaluate('window.sent.find(m => m.type === "netsec.authorize_task")')
        assert recover_auth is not None
        page.evaluate("""(id) => {
            window.emitRuntime({
                type: 'netsec.authorized',
                id,
                thread: { id: 'demo-0', title: '演示对话', netsec_task_auth: { authorized: true, targets: ['10.10.0.8', '10.10.0.5'], at: '2026-12-08T08:01:00.000Z' } },
            });
        }""", recover_auth['id'])
        netsec.get_by_role('status').get_by_text('本对话已授权 2 个扫描目标').wait_for()
        assert target_input.input_value() == ''

        # 5. Owned backend error cancels pending auth and preserves draft
        target_input.fill('10.10.0.7')
        page.evaluate('window.sent.length = 0')
        dialog_decisions.append(True)
        add_btn.click()
        rejected_update = page.evaluate('window.sent.find(m => m.type === "modules.update")')
        page.evaluate("""(id) => {
            window.emitRuntime({ type: 'error', id, error: 'fixture target rejected' });
            window.emitRuntime({
                type: 'modules.updated',
                id,
                module: { target_allowlist: ['10.10.0.5', '10.10.0.8', '10.10.0.7'] },
                modules: { netsec: { available: true, enabled: true, target_allowlist: ['10.10.0.5', '10.10.0.8', '10.10.0.7'] } },
            });
        }""", rejected_update['id'])
        netsec.get_by_role('alert').get_by_text('fixture target rejected').wait_for()
        assert target_input.input_value() == '10.10.0.7'
        assert page.evaluate('window.sent.filter(m => m.type === "netsec.authorize_task").length') == 0

        # 6. Unknown timeout (10s) shows role="alert", preserves draft, unlocks UI, and ignores late modules.updated
        target_input.fill('10.10.0.6')
        page.evaluate('window.sent.length = 0')
        dialog_decisions.append(True)
        add_btn.click()
        timeout_update = page.evaluate('window.sent.find(m => m.type === "modules.update")')
        assert add_btn.is_disabled()
        page.clock.fast_forward(10_500)
        netsec.get_by_role('alert').wait_for()
        assert '结果未知' in netsec.get_by_role('alert').inner_text()
        assert not add_btn.is_disabled()
        assert target_input.input_value() == '10.10.0.6'
        assert page.evaluate('window.sent.filter(m => m.type === "netsec.authorize_task").length') == 0
        # Late receipt with timed-out id must NOT fire netsec.authorize_task
        page.evaluate("""(id) => {
            window.emitRuntime({
                type: 'modules.updated',
                id,
                module: { target_allowlist: ['10.10.0.5', '10.10.0.8', '10.10.0.7', '10.10.0.6'] },
                modules: { netsec: { available: true, enabled: true, target_allowlist: ['10.10.0.5', '10.10.0.8', '10.10.0.7', '10.10.0.6'] } },
            });
        }""", timeout_update['id'])
        assert page.evaluate('window.sent.filter(m => m.type === "netsec.authorize_task").length') == 0

        # 7. CodingHandoffSettingsSection: isolation, live regions, channel failure, timeout unknown, late receipt, recovery
        page.evaluate("window.dispatchUI({ type: 'OPEN_SETTINGS_SECTION', section: 'tools-coding' })")
        page.wait_for_function('document.activeElement?.id === "settings-destination-tools-coding"')
        coding_page = page.locator('[data-settings-destination="tools-coding"]')
        rediscover_btn = coding_page.get_by_role('button', name='重新检测本机编程助手')
        adopt_btn = coding_page.get_by_role('button', name='将检测结果写入 config（持久化）')

        page.evaluate('window.sent.length = 0; window.netsecStubMode = "lastError"')
        rediscover_btn.click()
        coding_page.get_by_role('alert').get_by_text('fixture channel closed').wait_for()
        assert '已重新检测' not in coding_page.inner_text()
        assert not rediscover_btn.is_disabled()

        page.evaluate('window.sent.length = 0; window.netsecStubMode = "ok"')
        adopt_btn.click()
        adopt_req = page.evaluate('window.sent.find(m => m.type === "acp.adopt_discovered")')
        assert adopt_req and adopt_req.get('id', '').startswith('acp-adopt-')
        # Unrelated voice error must not settle adopt
        page.evaluate("""() => {
            window.emitRuntime({ type: 'error', family: 'voice', request_type: 'voice.model.download', error: 'unrelated voice error' });
        }""")
        assert coding_page.get_by_role('button', name='写入中…').is_disabled()
        # Timeout -> unknown alert
        page.clock.fast_forward(10_500)
        coding_page.get_by_role('alert').wait_for()
        assert '操作结果未知' in coding_page.get_by_role('alert').inner_text()
        assert not adopt_btn.is_disabled()
        # Late acp.list with retired id must be ignored
        page.evaluate('(id) => window.emitRuntime({ type: "acp.list", id, enabled: true, agents: [], adopted: 9 })', adopt_req['id'])
        assert '已写入 9 项配置' not in coding_page.inner_text()

        # Recovery click -> matching acp.list -> role="status"
        page.evaluate('window.sent.length = 0')
        adopt_btn.click()
        adopt_req2 = page.evaluate('window.sent.find(m => m.type === "acp.adopt_discovered")')
        page.evaluate('(id) => window.emitRuntime({ type: "acp.list", id, enabled: true, agents: [], adopted: 2 })', adopt_req2['id'])
        coding_page.get_by_role('status').get_by_text('已写入 2 项配置').wait_for()

        # 8. tools-capabilities #853 copy & zero-write offline local search with heading focus
        page.evaluate("window.dispatchUI({ type: 'OPEN_SETTINGS_SECTION', section: 'tools-capabilities' })")
        page.wait_for_function('document.activeElement?.id === "settings-page-integrations"')
        cap_text = page.locator('[data-settings-destination="tools-capabilities"]').inner_text()
        assert 'shell 随下方 enterprise 能力档提供，无单独电源' in cap_text
        assert '工作区 / 扫描 / 命令等电源' not in cap_text

        page.get_by_role('button', name='返回工具与集成').click()
        page.get_by_role('button', name='返回设置首页').click()
        intent_bar = page.get_by_test_id('settings-intent-bar')
        page.evaluate('window.sent.length = 0')
        intent_bar.get_by_role('textbox').fill('截图翻译超时')
        intent_bar.get_by_role('button', name='打开设置', exact=True).click()
        page.wait_for_function('document.activeElement?.id === "settings-destination-model-translation"')
        write_types = {'config.set', 'model.center.save', 'modules.set_enabled', 'modules.set_profile', 'modules.update', 'netsec.authorize_task', 'pack.apply', 'settings.assistant.propose', 'settings.assistant.apply'}
        sent_after_search = page.evaluate('window.sent.map(m => m.type)')
        assert not (set(sent_after_search) & write_types), f'unexpected write after offline search: {sent_after_search}'

        assert errors == [], f'unexpected pageerror: {errors}'
        browser.close()

print('PASS: #798 real Chrome NetSec/CodingHandoff ownership, draft preservation, timeout unknown, late/duplicate rejection, live regions, deep-links & keyboard.')

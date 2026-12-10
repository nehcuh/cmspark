"""Real headless Chrome interactive acceptance for #798 footer multi-item save receipts.

Local message stubs only — zero live Companion connection, zero network tasks,
zero access to ~/.cmspark-agent/config.json. Reusable by non-author reviewers.
"""
from pathlib import Path
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent


def open_destination(page, destination_id: str) -> None:
    page.evaluate(
        "(dest) => window.dispatchUI({ type: 'OPEN_SETTINGS_SECTION', section: dest })",
        destination_id,
    )
    page.locator(f'[data-settings-destination="{destination_id}"]').wait_for(state="visible")


def main() -> None:
    with tempfile.TemporaryDirectory() as out:
        subprocess.run(["node", "scripts/render-workspace-fixture.cjs", out], cwd=root, check=True)
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.set_default_timeout(6000)
            page.clock.install()
            errors: list[str] = []
            page.on("pageerror", lambda err: errors.append(str(err)))

            page.goto((Path(out) / "index.html").as_uri())
            page.wait_for_function("Boolean(window.dispatchUI)")

            # Seed deterministic isolated state and manual message stub control.
            page.evaluate(
                """() => {
                window.dispatchUI({
                    type: 'SET_CONFIG_SNAPSHOT',
                    config: {
                        protocol: 'openai',
                        base_url: 'https://fixture-a.example/v1',
                        model_name: 'fixture-model',
                        api_key: '',
                        vision_model_name: '',
                        vision_base_url: '',
                        vision_api_key: '',
                    },
                    revision: 'fixture:1',
                });
                window.dispatchUI({ type: 'SET_CONFIG_HYDRATED', hydrated: true });
                window.dispatchUI({ type: 'SET_USER_ENV', userEnv: { keys: [] } });
                window.dispatchUI({
                    type: 'SET_VOICE_MODEL_STATE',
                    modelState: {
                        sttEngine: 'external',
                        localModelId: 'base',
                        autoFallbackToBrowser: true,
                        prewarmOnStart: false,
                        modelDownloadEndpoint: 'https://mirror-a.example',
                        models: { base: { status: 'ready' } },
                        external: {
                            style: 'deepseek',
                            baseUrl: 'https://asr-a.example/v1',
                            model: 'whisper-1',
                            keyConfigured: true,
                        },
                    },
                });
                window.fixtureResponse = (message, callback) => {
                    if ([
                        'config.set',
                        'config.get',
                        'user_env.list',
                        'user_env.set',
                        'user_env.delete',
                        'voice.external.set',
                        'voice.model.set_prefs',
                        'voice.model.set_engine',
                    ].includes(message.type)) {
                        const ack = { ok: true, id: message.id };
                        callback?.(ack);
                        return Promise.resolve(ack);
                    }
                };
            }"""
            )

            close_btn = page.get_by_role("button", name="关闭设置")
            save_btn = page.locator("button.cm-settings-save")
            batch_box = page.get_by_test_id("settings-footer-batch")

            # =====================================================================
            # Scenario 1: 2-item partial success (config saved + env refused) & retry
            # =====================================================================
            open_destination(page, "model-chat")
            base_url_input = page.locator('[data-settings-destination="model-chat"] input').nth(0)
            base_url_input.fill("https://fixture-b.example/v1")

            open_destination(page, "privacy-secrets")
            env_name_input = page.locator('[data-settings-destination="privacy-secrets"] input[placeholder*="DATAYES_TOKEN"]')
            env_val_input = page.locator('[data-settings-destination="privacy-secrets"] input[placeholder*="密钥值"]')
            env_name_input.fill("DEMO_TOKEN")
            env_val_input.fill("secret-1")

            page.evaluate("window.sent.length = 0")
            save_btn.click()

            # While config.set is in flight, close button must be locked and batch shows both pending.
            assert close_btn.is_disabled(), "close button must be disabled while config.set is in flight"
            batch_box.wait_for()
            assert page.get_by_test_id("settings-footer-batch-item-config").get_attribute("data-status") == "pending"
            assert page.get_by_test_id("settings-footer-batch-item-env").get_attribute("data-status") == "pending"
            assert page.evaluate("window.sent.filter(m => m.type === 'user_env.set').length") == 0

            # Acknowledge config.set -> env must now fire while close button stays disabled.
            page.evaluate(
                """() => {
                const cfg = window.sent.find(m => m.type === 'config.set');
                window.emitRuntime({
                    type: 'config.updated',
                    id: cfg.id,
                    config_revision: 'fixture:2',
                    config_applied_revision: 'fixture:2',
                    config: { llm: { base_url: 'https://fixture-b.example/v1' } },
                });
                window.dispatchUI({
                    type: 'SET_CONFIG_SNAPSHOT',
                    id: cfg.id,
                    revision: 'fixture:2',
                    appliedRevision: 'fixture:2',
                    config: { base_url: 'https://fixture-b.example/v1' },
                });
            }"""
            )
            page.wait_for_function("window.sent.some(m => m.type === 'user_env.set')")
            page.wait_for_function(
                "document.querySelector('[data-testid=\"settings-footer-batch-item-config\"]')?.getAttribute('data-status') === 'saved'"
            )
            assert close_btn.is_disabled(), "close button must remain disabled while user_env.set is in flight"

            # Refuse user_env.set -> partial outcome must be explicit and env draft retained.
            page.evaluate(
                """() => {
                const envMsg = window.sent.find(m => m.type === 'user_env.set');
                window.emitRuntime({ type: 'error', id: envMsg.id, error: 'fixture env refused' });
            }"""
            )
            page.wait_for_function(
                "document.querySelector('[data-testid=\"settings-footer-batch-item-env\"]')?.getAttribute('data-status') === 'failed'"
            )
            assert batch_box.get_attribute("role") == "alert"
            assert "已保存" in page.get_by_test_id("settings-footer-batch-item-config").inner_text()
            env_item_text = page.get_by_test_id("settings-footer-batch-item-env").inner_text()
            assert "未保存（草稿已保留）" in env_item_text and "fixture env refused" in env_item_text
            assert not close_btn.is_disabled(), "close button must unlock after batch settles"
            assert env_name_input.input_value() == "DEMO_TOKEN", "env name draft must be preserved on refusal"
            assert env_val_input.input_value() == "secret-1", "env value draft must be preserved on refusal"

            # Retry env alone -> succeeds and clears env draft.
            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.wait_for_function("window.sent.some(m => m.type === 'user_env.set')")
            assert page.evaluate("window.sent.some(m => m.type === 'config.set')") is False, "saved config must not resend"
            assert close_btn.is_disabled(), "close button must be disabled during single-item env save"
            page.evaluate(
                """() => {
                const envMsg = window.sent.find(m => m.type === 'user_env.set');
                window.emitRuntime({ type: 'user_env.updated', id: envMsg.id, keys: [{ name: 'DEMO_TOKEN' }] });
            }"""
            )
            page.wait_for_function(
                "document.querySelector('.cm-settings-footer')?.innerText.includes('环境变量已保存')"
            )
            assert not close_btn.is_disabled()
            assert env_name_input.input_value() == ""
            assert env_val_input.input_value() == ""

            # =====================================================================
            # Scenario 2: 2-item voice failure (external refused + voicePrefs skipped)
            #             + unrelated error ignored + retry succeeds both
            # =====================================================================
            open_destination(page, "input-dictation-engine")
            engine_panel = page.locator('[data-settings-destination="input-dictation-engine"]')
            local_radio = engine_panel.locator('label', has_text='本机转写').locator('input[type="radio"]')
            external_radio = engine_panel.locator('label', has_text='外部转写').locator('input[type="radio"]')
            endpoint_input = engine_panel.locator('input[placeholder*="huggingface"]')
            ext_key_input = engine_panel.locator('input[type="password"]')

            local_radio.click()
            endpoint_input.fill("https://mirror-b.example")
            external_radio.click()
            ext_key_input.fill("ext-key-1")

            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.wait_for_function("window.sent.some(m => m.type === 'voice.external.set')")
            assert page.evaluate("window.sent.some(m => m.type === 'voice.model.set_prefs')") is False
            assert close_btn.is_disabled()

            # Unrelated error must not clear pending external save.
            page.evaluate(
                """() => {
                window.emitRuntime({ type: 'error', id: 'foreign-voice-99', error: 'unrelated voice failure' });
            }"""
            )
            assert close_btn.is_disabled()
            assert page.get_by_test_id("settings-footer-batch-item-external").get_attribute("data-status") == "pending"

            # Refuse external save -> voicePrefs must be skipped (not sent) and error NOT wiped.
            page.evaluate(
                """() => {
                const ext = window.sent.find(m => m.type === 'voice.external.set');
                window.emitRuntime({ type: 'error', id: ext.id, error: 'fixture external refused' });
            }"""
            )
            page.wait_for_function(
                "document.querySelector('[data-testid=\"settings-footer-batch-item-external\"]')?.getAttribute('data-status') === 'failed'"
            )
            assert page.evaluate("window.sent.some(m => m.type === 'voice.model.set_prefs')") is False
            assert batch_box.get_attribute("role") == "alert"
            ext_text = page.get_by_test_id("settings-footer-batch-item-external").inner_text()
            prefs_text = page.get_by_test_id("settings-footer-batch-item-voicePrefs").inner_text()
            assert "未保存（草稿已保留）" in ext_text and "fixture external refused" in ext_text
            assert page.get_by_test_id("settings-footer-batch-item-voicePrefs").get_attribute("data-status") == "skipped"
            assert "未提交（草稿已保留）" in prefs_text
            assert ext_key_input.input_value() == "ext-key-1"
            local_radio.click()
            assert endpoint_input.input_value() == "https://mirror-b.example"
            external_radio.click()

            # Retry both -> external succeeds, then voicePrefs runs and succeeds -> both saved.
            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.wait_for_function("window.sent.some(m => m.type === 'voice.external.set')")
            page.evaluate(
                """() => {
                const ext = window.sent.find(m => m.type === 'voice.external.set');
                window.emitRuntime({
                    type: 'voice.model.state',
                    id: ext.id,
                    sttEngine: 'external',
                    external: { style: 'deepseek', baseUrl: 'https://asr-a.example/v1', model: 'whisper-1', keyConfigured: true },
                });
            }"""
            )
            page.wait_for_function("window.sent.some(m => m.type === 'voice.model.set_prefs')")
            page.wait_for_function(
                "document.querySelector('[data-testid=\"settings-footer-batch-item-external\"]')?.getAttribute('data-status') === 'saved'"
            )
            page.evaluate(
                """() => {
                const prefs = window.sent.find(m => m.type === 'voice.model.set_prefs');
                const nextState = {
                    sttEngine: 'external',
                    localModelId: 'base',
                    autoFallbackToBrowser: true,
                    prewarmOnStart: false,
                    modelDownloadEndpoint: 'https://mirror-b.example',
                    models: { base: { status: 'ready' } },
                    external: { style: 'deepseek', baseUrl: 'https://asr-a.example/v1', model: 'whisper-1', keyConfigured: true },
                };
                window.dispatchUI({ type: 'SET_VOICE_MODEL_STATE', modelState: nextState });
                window.emitRuntime({ type: 'voice.model.state', id: prefs.id, ...nextState });
            }"""
            )
            page.wait_for_function(
                "document.querySelector('[data-testid=\"settings-footer-batch-item-voicePrefs\"]')?.getAttribute('data-status') === 'saved'"
            )
            assert batch_box.get_attribute("role") == "status"
            assert "全部已保存" in batch_box.inner_text()
            assert ext_key_input.input_value() == ""
            local_radio.click()
            assert endpoint_input.input_value() == "https://mirror-b.example"
            external_radio.click()

            # =====================================================================
            # Scenario 3: 2-item timeout + late receipt (config saved, env times out)
            # =====================================================================
            open_destination(page, "model-chat")
            base_url_input.fill("https://fixture-c.example/v1")
            open_destination(page, "privacy-secrets")
            env_name_input.fill("LATE_KEY")
            env_val_input.fill("late-val")

            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.evaluate(
                """() => {
                const cfg = window.sent.find(m => m.type === 'config.set');
                window.emitRuntime({
                    type: 'config.updated',
                    id: cfg.id,
                    config_revision: 'fixture:3',
                    config_applied_revision: 'fixture:3',
                    config: { llm: { base_url: 'https://fixture-c.example/v1' } },
                });
                window.dispatchUI({
                    type: 'SET_CONFIG_SNAPSHOT',
                    id: cfg.id,
                    revision: 'fixture:3',
                    appliedRevision: 'fixture:3',
                    config: { base_url: 'https://fixture-c.example/v1' },
                });
            }"""
            )
            page.wait_for_function("window.sent.some(m => m.type === 'user_env.set')")
            assert close_btn.is_disabled()

            # Drop user_env.set reply and fast-forward past 15s watchdog.
            page.clock.fast_forward(15500)
            page.wait_for_function(
                "document.querySelector('[data-testid=\"settings-footer-batch-item-env\"]')?.getAttribute('data-status') === 'unknown'"
            )
            assert batch_box.get_attribute("role") == "alert"
            assert page.get_by_test_id("settings-footer-batch-item-config").get_attribute("data-status") == "saved"
            assert "结果未知（草稿已保留）" in page.get_by_test_id("settings-footer-batch-item-env").inner_text()
            assert not close_btn.is_disabled()
            assert env_name_input.input_value() == "LATE_KEY"
            assert env_val_input.input_value() == "late-val"

            # Deliver late user_env.updated with the timed-out id -> must be ignored!
            page.evaluate(
                """() => {
                const envMsg = window.sent.find(m => m.type === 'user_env.set');
                window.emitRuntime({ type: 'user_env.updated', id: envMsg.id, keys: [{ name: 'LATE_KEY' }] });
            }"""
            )
            assert env_name_input.input_value() == "LATE_KEY", "late receipt must not clear retained env draft"
            assert env_val_input.input_value() == "late-val"
            assert page.get_by_test_id("settings-footer-batch-item-env").get_attribute("data-status") == "unknown"
            assert "环境变量已保存" not in page.locator(".cm-settings-footer").inner_text()

            # =====================================================================
            # Scenario 4: First item (config.set) times out while env is queued;
            #             late config.updated must NOT trigger user_env.set
            # =====================================================================
            open_destination(page, "model-chat")
            base_url_input.fill("https://fixture-d.example/v1")
            open_destination(page, "privacy-secrets")
            env_name_input.fill("QUEUED_KEY")
            env_val_input.fill("queued-val")

            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.wait_for_function("window.sent.some(m => m.type === 'config.set')")
            page.clock.fast_forward(15500)
            page.wait_for_function(
                "document.querySelector('[data-testid=\"settings-footer-batch-item-config\"]')?.getAttribute('data-status') === 'unknown'"
            )
            assert page.get_by_test_id("settings-footer-batch-item-env").get_attribute("data-status") == "skipped"
            assert page.evaluate("window.sent.some(m => m.type === 'user_env.set')") is False

            # Late config.updated must NOT fire queued user_env.set.
            page.evaluate(
                """() => {
                const cfg = window.sent.find(m => m.type === 'config.set');
                window.emitRuntime({
                    type: 'config.updated',
                    id: cfg.id,
                    config_revision: 'fixture:4',
                    config_applied_revision: 'fixture:4',
                    config: { llm: { base_url: 'https://fixture-d.example/v1' } },
                });
            }"""
            )
            assert page.evaluate("window.sent.some(m => m.type === 'user_env.set')") is False
            assert env_name_input.input_value() == "QUEUED_KEY"

            # Clear env draft, acknowledge unknown config state, and save config cleanly before Scenario 5.
            env_name_input.fill("")
            env_val_input.fill("")
            page.get_by_role("button", name="我已核对，允许重新保存").click()
            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.wait_for_function("window.sent.some(m => m.type === 'config.set')")
            page.evaluate(
                """() => {
                const cfg = window.sent.find(m => m.type === 'config.set');
                window.emitRuntime({
                    type: 'config.updated',
                    id: cfg.id,
                    config_revision: 'fixture:4',
                    config_applied_revision: 'fixture:4',
                    config: { llm: { base_url: 'https://fixture-d.example/v1' } },
                });
                window.dispatchUI({
                    type: 'SET_CONFIG_SNAPSHOT',
                    id: cfg.id,
                    revision: 'fixture:4',
                    appliedRevision: 'fixture:4',
                    config: { base_url: 'https://fixture-d.example/v1' },
                });
            }"""
            )
            page.wait_for_function(
                "document.querySelector('.cm-settings-footer')?.innerText.includes('对话设置已保存')"
            )

            # =====================================================================
            # Scenario 5: Disconnect mid-flight settles batch immediately & unlocks close;
            #             engine error remains visible in footer across pages
            # =====================================================================
            open_destination(page, "input-dictation-engine")
            local_radio.click()
            endpoint_input.fill("https://mirror-c.example")
            external_radio.click()
            ext_key_input.fill("ext-key-disc")

            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.wait_for_function("window.sent.some(m => m.type === 'voice.external.set')")
            assert close_btn.is_disabled()

            # Drop connection mid-flight.
            page.evaluate("window.dispatchUI({ type: 'SET_CONNECTION', state: 'disconnected' })")
            page.wait_for_function(
                "document.querySelector('[data-testid=\"settings-footer-batch-item-external\"]')?.getAttribute('data-status') === 'unknown'"
            )
            assert page.get_by_test_id("settings-footer-batch-item-voicePrefs").get_attribute("data-status") == "skipped"
            assert "连接已断开" in page.get_by_test_id("settings-footer-batch-item-external").inner_text()
            assert not close_btn.is_disabled(), "disconnect must unlock close button immediately"
            assert ext_key_input.input_value() == "ext-key-disc"
            local_radio.click()
            assert endpoint_input.input_value() == "https://mirror-c.example"

            # Reconnect, keep voicePrefs edit + switch engine -> browser:
            # voicePrefs succeeds, engine is refused, and navigating to model-chat keeps both visible!
            page.evaluate("window.dispatchUI({ type: 'SET_CONNECTION', state: 'connected' })")
            endpoint_input.fill("https://mirror-d.example")
            external_radio.click()
            ext_key_input.fill("")
            engine_panel.locator('input[name="voice-stt-engine"]').first.click()
            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.wait_for_function("window.sent.some(m => m.type === 'voice.model.set_prefs')")
            page.evaluate(
                """() => {
                const prefs = window.sent.find(m => m.type === 'voice.model.set_prefs');
                const nextState = {
                    sttEngine: 'external',
                    localModelId: 'base',
                    autoFallbackToBrowser: true,
                    prewarmOnStart: false,
                    modelDownloadEndpoint: 'https://mirror-d.example',
                    models: { base: { status: 'ready' } },
                    external: { style: 'deepseek', baseUrl: 'https://asr-a.example/v1', model: 'whisper-1', keyConfigured: true },
                };
                window.dispatchUI({ type: 'SET_VOICE_MODEL_STATE', modelState: nextState });
                window.emitRuntime({ type: 'voice.model.state', id: prefs.id, ...nextState });
            }"""
            )
            page.wait_for_function("window.sent.some(m => m.type === 'voice.model.set_engine')")
            page.evaluate(
                """() => {
                const eng = window.sent.find(m => m.type === 'voice.model.set_engine');
                window.emitRuntime({ type: 'error', id: eng.id, error: 'fixture engine refused' });
            }"""
            )
            page.wait_for_function(
                "document.querySelector('[data-testid=\"settings-footer-batch-item-engine\"]')?.getAttribute('data-status') === 'failed'"
            )
            assert page.get_by_test_id("settings-footer-batch-item-voicePrefs").get_attribute("data-status") == "saved"
            browser_radio = engine_panel.locator('input[name="voice-stt-engine"]').first
            assert browser_radio.is_checked(), "rejected engine selection must stay checked so user can retry"
            assert not save_btn.is_disabled(), "footer save must remain enabled to retry rejected engine selection"
            # R1 counterexample: a second DIFFERENT unrelated voice error must NOT clear the retained engine draft.
            page.evaluate(
                "window.dispatchUI({ type: 'SET_VOICE_MODEL_ERROR', error: 'fixture unrelated later voice error' })"
            )
            page.wait_for_timeout(200)
            assert browser_radio.is_checked(), "later different unrelated voice error must not drop retained engine draft"
            assert not save_btn.is_disabled(), "footer save must stay enabled after unrelated later voice error"
            assert "fixture engine refused" in page.get_by_test_id("settings-footer-batch-item-engine").inner_text()
            open_destination(page, "model-chat")
            footer_alerts = page.locator('.cm-settings-footer [role="alert"]').all_inner_texts()
            assert any("fixture engine refused" in txt for txt in footer_alerts), (
                f"expected engine error in footer across pages, got: {footer_alerts}"
            )

            # =====================================================================
            # Scenario 6: Single-lane engine refusal keeps selection retryable,
            #             keeps failure alert visible across pages, clears BOTH body
            #             and footer visible text when user reverts to committed
            #             engine (external & local), still shows same text on a new
            #             engine request or another voice operation, and succeeds on retry
            # =====================================================================
            def visible_text_count(container, needle):
                loc = container.locator(f"text={needle}")
                return sum(1 for i in range(loc.count()) if loc.nth(i).is_visible())

            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.wait_for_function("window.sent.some(m => m.type === 'voice.model.set_engine')")
            assert page.get_by_test_id("settings-footer-batch").count() == 0
            page.evaluate(
                """() => {
                const eng = window.sent.find(m => m.type === 'voice.model.set_engine');
                window.emitRuntime({ type: 'error', id: eng.id, error: 'fixture single engine refused' });
            }"""
            )
            page.wait_for_function(
                "Array.from(document.querySelectorAll('.cm-settings-footer [role=\"alert\"]')).some(e => e.innerText.includes('fixture single engine refused'))"
            )
            open_destination(page, "privacy-secrets")
            alerts_secrets = page.locator('.cm-settings-footer [role="alert"]').all_inner_texts()
            assert any("fixture single engine refused" in txt for txt in alerts_secrets), (
                f"expected single-lane engine error on privacy-secrets, got: {alerts_secrets}"
            )
            open_destination(page, "input-dictation-engine")
            assert browser_radio.is_checked(), "single-lane rejected engine selection must stay checked"
            assert not save_btn.is_disabled(), "single-lane rejected engine selection must remain retryable"
            assert visible_text_count(engine_panel, "fixture single engine refused") > 0, (
                "engine failure text should be visible in engine destination body before revert"
            )
            # R2 counterexample (committed=external): abandoning retry clears BOTH body and footer visible text.
            external_radio.click()
            page.wait_for_function(
                "!Array.from(document.querySelectorAll('.cm-settings-footer [role=\"alert\"]')).some(e => e.innerText.includes('fixture single engine refused'))"
            )
            assert save_btn.is_disabled()
            assert visible_text_count(engine_panel, "fixture single engine refused") == 0, (
                "abandoned engine failure must not remain visible in engine destination body (committed=external)"
            )
            assert visible_text_count(page, "fixture single engine refused") == 0, (
                "abandoned engine failure must not remain visible anywhere on engine page"
            )
            open_destination(page, "model-chat")
            assert visible_text_count(page, "fixture single engine refused") == 0, (
                "abandoned engine failure must not linger cross-page"
            )
            # A NEW engine request returning the EXACT SAME error text must still be visible in body & footer.
            open_destination(page, "input-dictation-engine")
            browser_radio.click()
            assert visible_text_count(engine_panel, "fixture single engine refused") == 0, (
                "re-selecting browser before saving must not ghost-resurface abandoned error"
            )
            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.wait_for_function("window.sent.some(m => m.type === 'voice.model.set_engine')")
            page.evaluate(
                """() => {
                const eng = window.sent.find(m => m.type === 'voice.model.set_engine');
                window.emitRuntime({ type: 'error', id: eng.id, error: 'fixture single engine refused' });
            }"""
            )
            page.wait_for_function(
                "Array.from(document.querySelectorAll('.cm-settings-footer [role=\"alert\"]')).some(e => e.innerText.includes('fixture single engine refused'))"
            )
            assert visible_text_count(engine_panel, "fixture single engine refused") > 0, (
                "same error text from a NEW engine request must be visible in engine destination body"
            )
            # Abandon again, then another voice operation emitting the SAME text must remain visible (ownership, not text).
            external_radio.click()
            page.wait_for_timeout(150)
            assert visible_text_count(engine_panel, "fixture single engine refused") == 0
            page.evaluate(
                "window.dispatchUI({ type: 'SET_VOICE_MODEL_ERROR', error: 'fixture single engine refused' })"
            )
            page.wait_for_timeout(150)
            assert visible_text_count(engine_panel, "fixture single engine refused") > 0, (
                "another voice operation diagnostic with the same text must stay visible in engine destination body"
            )
            # Also verify committed=local revert clears destination body + footer visible text.
            page.evaluate(
                """() => {
                window.dispatchUI({
                    type: 'SET_VOICE_MODEL_STATE',
                    modelState: {
                        sttEngine: 'local',
                        localModelId: 'base',
                        autoFallbackToBrowser: true,
                        prewarmOnStart: false,
                        modelDownloadEndpoint: 'https://mirror-d.example',
                        models: { base: { status: 'ready' } },
                        external: { style: 'deepseek', baseUrl: 'https://asr-a.example/v1', model: 'whisper-1', keyConfigured: true },
                    },
                });
                window.dispatchUI({ type: 'SET_VOICE_MODEL_ERROR', error: null });
            }"""
            )
            page.wait_for_timeout(100)
            browser_radio.click()
            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.wait_for_function("window.sent.some(m => m.type === 'voice.model.set_engine')")
            page.evaluate(
                """() => {
                const eng = window.sent.find(m => m.type === 'voice.model.set_engine');
                window.emitRuntime({ type: 'error', id: eng.id, error: 'fixture local engine refused' });
            }"""
            )
            page.wait_for_function(
                "Array.from(document.querySelectorAll('.cm-settings-footer [role=\"alert\"]')).some(e => e.innerText.includes('fixture local engine refused'))"
            )
            assert visible_text_count(engine_panel, "fixture local engine refused") > 0
            local_radio.click()
            page.wait_for_timeout(150)
            assert visible_text_count(engine_panel, "fixture local engine refused") == 0, (
                "abandoned engine failure must not remain visible in engine destination body (committed=local)"
            )
            assert visible_text_count(page, "fixture local engine refused") == 0
            # Re-select browser and confirm retry succeeds cleanly.
            browser_radio.click()
            assert browser_radio.is_checked()
            page.evaluate("window.sent.length = 0")
            save_btn.click()
            page.wait_for_function("window.sent.some(m => m.type === 'voice.model.set_engine')")
            page.evaluate(
                """() => {
                const eng = window.sent.find(m => m.type === 'voice.model.set_engine');
                window.dispatchUI({
                    type: 'SET_VOICE_MODEL_STATE',
                    modelState: {
                        sttEngine: 'browser',
                        localModelId: 'base',
                        autoFallbackToBrowser: true,
                        prewarmOnStart: false,
                        modelDownloadEndpoint: 'https://mirror-d.example',
                        models: { base: { status: 'ready' } },
                        external: { style: 'deepseek', baseUrl: 'https://asr-a.example/v1', model: 'whisper-1', keyConfigured: true },
                    },
                });
                window.emitRuntime({ type: 'voice.model.state', id: eng.id, sttEngine: 'browser' });
            }"""
            )
            page.wait_for_function(
                "!Array.from(document.querySelectorAll('.cm-settings-footer [role=\"alert\"]')).some(e => e.innerText.includes('fixture local engine refused'))"
            )
            assert browser_radio.is_checked()

            assert not errors, f"unexpected page errors: {errors}"
            browser.close()

    # Scenario 7: real useWebSocket hook (--real-hook) + family:"voice.model" arrival orders
    # after 15s timeout -> revert -> retry with new id B:
    #   (a) pending: A's late NO_READY_MODEL arrives while B is waiting -> must NOT appear in body or footer; B's refusal then renders cleanly.
    #   (b) finished: B's SELECTED_MODEL_NOT_READY arrives first, then A's late NO_READY_MODEL arrives -> must NOT overwrite B in body or footer.
    #   (c) unrelated voice.model op with the exact SAME text as A (different id or no id) stays visible.
    NO_READY_MSG = "请先下载本机模型后再切换到本机转写。"
    SELECTED_MISSING_MSG = "当前所选本机模型 medium 未就绪，请先下载或切换到已就绪模型。"

    def run_real_hook_order(order: str) -> None:
        with tempfile.TemporaryDirectory() as real_out:
            subprocess.run(
                ["node", "scripts/render-workspace-fixture.cjs", real_out, "--real-hook"],
                cwd=root,
                check=True,
            )
            with sync_playwright() as p:
                browser = p.chromium.launch(channel="chrome", headless=True)
                page = browser.new_page(viewport={"width": 1440, "height": 900})
                page.route("http://**/*", lambda route: route.abort())
                page.route("https://**/*", lambda route: route.abort())
                page.set_default_timeout(6000)
                page.clock.install()
                hook_errors: list[str] = []
                page.on("pageerror", lambda err: hook_errors.append(str(err)))

                page.goto((Path(real_out) / "index.html").as_uri())
                page.wait_for_function("Boolean(window.dispatchUI && window.fixtureState && window.runtimeListeners.size > 0)")
                page.evaluate(
                    """() => {
                    window.dispatchUI({ type: 'SET_CONNECTION', state: 'connected' });
                    window.dispatchUI({
                        type: 'SET_CONFIG_SNAPSHOT',
                        config: {
                            protocol: 'openai',
                            base_url: 'https://fixture-a.example/v1',
                            model_name: 'fixture-model',
                            api_key: '',
                            vision_model_name: '',
                            vision_base_url: '',
                            vision_api_key: '',
                        },
                        revision: 'fixture:1',
                    });
                    window.dispatchUI({ type: 'SET_CONFIG_HYDRATED', hydrated: true });
                    window.dispatchUI({ type: 'SET_USER_ENV', userEnv: { keys: [] } });
                    window.dispatchUI({
                        type: 'SET_VOICE_MODEL_STATE',
                        modelState: {
                            sttEngine: 'external',
                            localModelId: 'medium',
                            autoFallbackToBrowser: true,
                            prewarmOnStart: false,
                            modelDownloadEndpoint: 'https://mirror-a.example',
                            models: { medium: { status: 'ready' } },
                            external: {
                                style: 'deepseek',
                                baseUrl: 'https://asr-a.example/v1',
                                model: 'whisper-1',
                                keyConfigured: true,
                            },
                        },
                    });
                    window.fixtureResponse = (message, callback) => {
                        if (['config.set', 'config.get', 'user_env.list', 'voice.model.set_engine'].includes(message.type)) {
                            const ack = { ok: true, id: message.id };
                            callback?.(ack);
                            return Promise.resolve(ack);
                        }
                    };
                }"""
                )

                open_destination(page, "input-dictation-engine")
                engine_panel = page.locator('[data-settings-destination="input-dictation-engine"]')
                footer = page.locator(".cm-settings-footer")
                local_radio = engine_panel.locator("label", has_text="本机转写").locator("input[type=radio]")
                external_radio = engine_panel.locator("label", has_text="外部转写").locator("input[type=radio]")
                consent = engine_panel.locator("label", has_text="同意启用所选听写引擎").locator("input")
                save_btn = page.locator("button.cm-settings-save")
                close_btn = page.get_by_role("button", name="关闭设置")

                def count_visible(container, needle: str) -> int:
                    loc = container.locator(f"text={needle}")
                    return sum(1 for i in range(loc.count()) if loc.nth(i).is_visible())

                # Submit A -> hold until real 15s timeout -> unknown receipt, close unlocked, draft retained.
                page.evaluate("window.sent.length = 0")
                local_radio.click()
                consent.check()
                save_btn.click()
                page.wait_for_function("window.sent.some(m => m.type === 'voice.model.set_engine')")
                req_a = page.evaluate("window.sent.find(m => m.type === 'voice.model.set_engine').id")
                assert close_btn.is_disabled()
                page.clock.run_for(15050)
                page.wait_for_function("document.querySelector('.cm-settings-footer').innerText.includes('结果未知')")
                assert close_btn.is_enabled()
                assert local_radio.is_checked()

                # Revert to committed external, re-select local + consent, submit B with new id.
                external_radio.click()
                page.wait_for_function("!document.querySelector('.cm-settings-footer').innerText.includes('结果未知')")
                assert count_visible(engine_panel, "结果未知") == 0
                local_radio.click()
                consent.check()
                save_btn.click()
                page.wait_for_function("window.sent.filter(m => m.type === 'voice.model.set_engine').length === 2")
                req_b = page.evaluate("window.sent.filter(m => m.type === 'voice.model.set_engine')[1].id")
                assert req_a != req_b
                assert close_btn.is_disabled()

                late_a = {
                    "type": "error",
                    "family": "voice.model",
                    "code": "NO_READY_MODEL",
                    "id": req_a,
                    "error": NO_READY_MSG,
                }
                reply_b = {
                    "type": "error",
                    "family": "voice.model",
                    "code": "SELECTED_MODEL_NOT_READY",
                    "id": req_b,
                    "error": SELECTED_MISSING_MSG,
                }

                if order == "pending":
                    # Order 1: A arrives while B is still pending -> MUST NOT appear in body or footer; close remains locked.
                    page.evaluate("(m) => window.emitRuntime(m)", late_a)
                    page.clock.run_for(250)
                    assert count_visible(engine_panel, NO_READY_MSG) == 0, "late A must not appear in engine body while B is pending"
                    assert count_visible(footer, NO_READY_MSG) == 0, "late A must not appear in footer while B is pending"
                    assert close_btn.is_disabled(), "late A must not unlock close while B is pending"
                    # B then returns SELECTED_MODEL_NOT_READY -> visible in body & footer, draft & retry intact.
                    page.evaluate("(m) => window.emitRuntime(m)", reply_b)
                    page.wait_for_function(
                        f"document.querySelector('.cm-settings-footer').innerText.includes({SELECTED_MISSING_MSG!r})"
                    )
                    assert count_visible(engine_panel, SELECTED_MISSING_MSG) > 0
                    assert count_visible(footer, SELECTED_MISSING_MSG) > 0
                    assert count_visible(engine_panel, NO_READY_MSG) == 0
                    assert close_btn.is_enabled()
                    assert local_radio.is_checked()
                    assert save_btn.is_enabled()
                else:
                    # Order 2: B fails first with SELECTED_MODEL_NOT_READY, then A arrives late -> MUST NOT overwrite B.
                    page.evaluate("(m) => window.emitRuntime(m)", reply_b)
                    page.wait_for_function(
                        f"document.querySelector('.cm-settings-footer').innerText.includes({SELECTED_MISSING_MSG!r})"
                    )
                    assert count_visible(engine_panel, SELECTED_MISSING_MSG) > 0
                    assert count_visible(footer, SELECTED_MISSING_MSG) > 0
                    assert close_btn.is_enabled()
                    page.evaluate("(m) => window.emitRuntime(m)", late_a)
                    page.clock.run_for(250)
                    assert count_visible(engine_panel, NO_READY_MSG) == 0, "late A must not overwrite B in engine body"
                    assert count_visible(footer, NO_READY_MSG) == 0, "late A must not overwrite B in footer"
                    assert count_visible(engine_panel, SELECTED_MISSING_MSG) > 0, "B reason must remain visible in engine body"
                    assert count_visible(footer, SELECTED_MISSING_MSG) > 0, "B reason must remain visible in footer"
                    assert local_radio.is_checked()
                    assert save_btn.is_enabled()

                    # Unrelated voice operation with the EXACT SAME text as A (new id) must remain visible.
                    page.evaluate(
                        "(m) => window.emitRuntime(m)",
                        {"type": "error", "family": "voice.model", "id": "voice-unrelated-op:1", "error": NO_READY_MSG},
                    )
                    page.clock.run_for(150)
                    assert count_visible(engine_panel, NO_READY_MSG) > 0, "unrelated voice op with same text must stay visible"

                assert not hook_errors, f"unexpected real-hook page errors ({order}): {hook_errors}"
                browser.close()

    run_real_hook_order("pending")
    run_real_hook_order("finished")
    print("PASS: all 7 #798 footer multi-save real-Chrome scenarios passed (including real-hook late family:voice.model orders)")


if __name__ == "__main__":
    main()

"""Opt-in macOS integration check. See docs/superpowers/specs/2027-01-01-model-protocols.md.

Use an extracted application. Starts no tray, touches no installed profile and
makes no billable model calls. The servers hold only synthetic data in memory.
Use a synthetic, never personal, speech sample for the optional local test.
"""

import argparse
import base64
import http.server
import json
import os
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

HOST = "127.0.0.1"
PORT = 23401  # production extension default, never attach to a running daemon
TOOL = "cooperation_status"
FORMATS = ("openai", "openai-responses", "anthropic", "gemini")
NONCE = secrets.token_hex(5)


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def answer(protocol):
    return f"已核对消息格式 {protocol} {NONCE}"


def request_shape(path, headers, payload, token):
    path = urlsplit(path).path
    if path in ("/v1/chat/completions", "/v1/responses"):
        check(headers["Authorization"] == "Bearer " + token, "wrong bearer credential")
        chat = path.endswith("/chat/completions")
        check(payload.get("messages" if chat else "input"), "missing model input")
        return ("openai" if chat else "openai-responses"), bool(payload.get("stream"))
    if path == "/v1/messages":
        check(headers["x-api-key"] == token and headers["anthropic-version"], "wrong Messages headers")
        check(payload.get("messages"), "missing Messages input")
        return "anthropic", bool(payload.get("stream"))
    check(
        path in ("/v1/models/smoke:generateContent", "/v1/models/smoke:streamGenerateContent"),
        "unexpected API route",
    )
    check(payload.get("contents") and headers["x-goog-api-key"] == token, "wrong Gemini request")
    return "gemini", path.endswith(":streamGenerateContent")


def verify_reply(protocol, payload, call_id):
    if protocol == "openai":
        out = next(
            m["content"]
            for m in payload["messages"]
            if m.get("role") == "tool" and m.get("tool_call_id") == call_id
        )
    elif protocol == "openai-responses":
        items = payload["input"]
        check(any(m.get("encrypted_content") == "opaque-" + NONCE for m in items), "lost reasoning item")
        out = next(
            m["output"]
            for m in items
            if m.get("type") == "function_call_output" and m.get("call_id") == call_id
        )
    elif protocol == "anthropic":
        parts = (p for m in payload["messages"] if isinstance(m["content"], list) for p in m["content"])
        out = next(
            p["content"] for p in parts if p.get("type") == "tool_result" and p.get("tool_use_id") == call_id
        )
    else:
        parts = [p for c in payload["contents"] for p in c["parts"]]
        check(any(p.get("thoughtSignature") == "signed-" + NONCE for p in parts), "lost thought signature")
        out = next(
            p["functionResponse"]["response"]
            for p in parts
            if p.get("functionResponse", {}).get("id") == call_id
        )
    check('"success":true' in str(out) and '"cooperation"' in str(out), "no successful tool receipt")


def replies(protocol, call_id, ask_tool):
    """Return a one-shot response and a pair of possible streaming turns."""
    text = answer(protocol)
    if protocol == "openai":
        usage = {
            "prompt_tokens": 4096,
            "completion_tokens": 6,
            "total_tokens": 4102,
            "prompt_tokens_details": {"cached_tokens": 1536},
        }
        msg = {"role": "assistant", "content": text}
        reply = {
            "id": "chat",
            "model": "smoke",
            "usage": usage,
            "object": "chat.completion",
            "choices": [{"index": 0, "message": msg, "finish_reason": "stop"}],
        }
        if ask_tool:
            fn = {"name": TOOL, "arguments": "{}"}
            msg = {
                "role": "assistant",
                "tool_calls": [{"index": 0, "id": call_id, "type": "function", "function": fn}],
            }
        end = "tool_calls" if ask_tool else "stop"
        return reply, [
            {
                "id": "chat",
                "object": "chat.completion.chunk",
                "choices": [{"index": 0, "delta": msg, "finish_reason": None}],
            },
            {
                "id": "chat",
                "object": "chat.completion.chunk",
                "choices": [{"index": 0, "delta": {}, "finish_reason": end}],
                "usage": usage,
            },
        ]
    if protocol == "openai-responses":
        usage = {
            "input_tokens": 4096,
            "output_tokens": 6,
            "total_tokens": 4102,
            "input_tokens_details": {"cached_tokens": 1536},
        }
        if ask_tool:
            item = {
                "type": "function_call",
                "id": "fc_1",
                "call_id": call_id,
                "name": TOOL,
                "arguments": "{}",
                "status": "completed",
            }
            output = [{"type": "reasoning", "encrypted_content": "opaque-" + NONCE, "summary": []}, item]
            first = {"type": "response.output_item.added", "output_index": 1, "item": item}
        else:
            output = [
                {
                    "id": "msg_1",
                    "type": "message",
                    "role": "assistant",
                    "status": "completed",
                    "content": [{"type": "output_text", "text": text, "annotations": []}],
                }
            ]
            first = {
                "type": "response.output_text.delta",
                "item_id": "msg_1",
                "output_index": 0,
                "content_index": 0,
                "delta": text,
            }
        reply = {
            "id": "resp_1",
            "object": "response",
            "status": "completed",
            "model": "smoke",
            "output": output,
            "usage": usage,
        }
        return reply, [first, {"type": "response.completed", "response": reply}]
    if protocol == "anthropic":
        usage = {"input_tokens": 2560, "output_tokens": 6, "cache_read_input_tokens": 1536}
        reply = {
            "id": "msg",
            "type": "message",
            "role": "assistant",
            "model": "smoke",
            "usage": usage,
            "stop_reason": "end_turn",
            "content": [{"type": "text", "text": text}],
        }
        block = (
            {"type": "tool_use", "id": call_id, "name": TOOL, "input": {}}
            if ask_tool
            else {"type": "text", "text": ""}
        )
        delta = (
            {"type": "input_json_delta", "partial_json": "{}"}
            if ask_tool
            else {"type": "text_delta", "text": text}
        )
        return reply, [
            {"type": "message_start", "message": dict(reply, content=[], stop_reason=None)},
            {"type": "content_block_start", "index": 0, "content_block": block},
            {"type": "content_block_delta", "index": 0, "delta": delta},
            {"type": "content_block_stop", "index": 0},
            {
                "type": "message_delta",
                "delta": {"stop_reason": "tool_use" if ask_tool else "end_turn"},
                "usage": {"output_tokens": 6},
            },
            {"type": "message_stop"},
        ]
    part = (
        {"functionCall": {"name": TOOL, "args": {}, "id": call_id}, "thoughtSignature": "signed-" + NONCE}
        if ask_tool
        else {"text": text}
    )
    reply = {
        "candidates": [{"content": {"role": "model", "parts": [part]}, "finishReason": "STOP"}],
        "usageMetadata": {
            "promptTokenCount": 4096,
            "cachedContentTokenCount": 1536,
            "candidatesTokenCount": 6,
            "totalTokenCount": 4102,
        },
    }
    return reply, [reply]


class Provider(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        source = self.server.evidence
        content = source.site(self.path) if source else None
        if not content:
            return self.send_error(404)
        data = content.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        peer = self.server
        try:
            size = int(self.headers.get("Content-Length", "0"))
            check(0 < size <= 2_000_000, "unexpected body size")
            body = self.rfile.read(size)
            payload = json.loads(body)
            fmt, stream = request_shape(self.path, self.headers, payload, peer.key)
            check(fmt == peer.active, "wrong destination or protocol")
            if fmt != "openai-responses":
                check(("opaque-" + NONCE).encode() not in body, "cross-provider reasoning replay")
            if fmt != "gemini":
                check(("signed-" + NONCE).encode() not in body, "cross-provider signature replay")
            ordinal = sum(s for f, s, _ in peer.records if f == fmt)
            peer.records.append((fmt, stream, b"You are a skill matching assistant" in body))
            call_id = "call_" + fmt.replace("-", "_")
            if stream and not peer.scenario:
                check(ordinal < 2 and TOOL in json.dumps(payload.get("tools")), "unexpected tool round")
                if ordinal:
                    verify_reply(fmt, payload, call_id)
            reply, chunks = replies(fmt, call_id, stream and ordinal == 0)
            if stream and peer.scenario:
                delta = peer.scenario.respond(payload)
                chunks[0]["choices"][0]["delta"] = delta
                chunks[-1]["choices"][0]["finish_reason"] = "tool_calls" if "tool_calls" in delta else "stop"
            if stream:
                data = "".join(
                    (f"event: {c['type']}\n" if fmt == "anthropic" else "")
                    + "data: "
                    + json.dumps(c, ensure_ascii=False)
                    + "\n\n"
                    for c in chunks
                )
                if fmt == "openai":
                    data += "data: [DONE]\n\n"
            else:
                data = json.dumps(reply)
            data = data.encode()
        except (AssertionError, ValueError, TypeError, KeyError, AttributeError, StopIteration) as error:
            # Never emit request bodies, headers, or keys, even on test failure.
            peer.errors.append(str(error) if isinstance(error, AssertionError) else type(error).__name__)
            return self.send_error(400)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream" if stream else "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


@contextmanager
def provider():
    with http.server.ThreadingHTTPServer((HOST, 0), Provider) as server:
        server.key = "local-" + secrets.token_hex(16)
        server.url = f"http://{HOST}:{server.server_port}/v1"
        server.records, server.errors, server.active = [], [], None
        server.evidence = server.scenario = None
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join()
            check(not server.errors, f"local model rejected requests: {server.errors}")


@contextmanager
def companion(resources, root, data):
    # The listener must belong to this specific child, even after a port race.
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((HOST, PORT))
    path = json.dumps(str(root))
    profile = f"""(version 1)(allow default)
(deny file-read* (subpath {json.dumps(str(Path.home()))}))
(allow file-read* (subpath {json.dumps(str(resources))}))
(deny file-write*)(allow file-write* (subpath {path})(literal "/dev/null"))
(deny network*)
(allow network-bind network-inbound (local ip "localhost:*") (local unix-socket (subpath {path})))
(allow network-outbound (remote ip "localhost:*") (remote unix-socket (subpath {path})))"""
    env = {
        "HOME": str(root),
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "CMSPARK_DATA_DIR": str(data),
        "CMSPARK_SKIP_LOGIN_ENV": "1",
        "TMPDIR": str(root),
        "LANG": "en_US.UTF-8",
        "USER": "paneltest",
    }
    proc = subprocess.Popen(
        ["/usr/bin/sandbox-exec", "-p", profile, resources / "node", resources / "cmspark-agent.js", "start"],
        cwd=root,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    try:
        secret = data / "ws_secret"
        for _ in range(220):
            check(proc.poll() is None, "isolated Companion exited")
            if (
                secret.is_file()
                and subprocess.run(
                    ["/usr/sbin/lsof", "-a", "-p", str(proc.pid), "-nP", f"-iTCP:{PORT}", "-sTCP:LISTEN"],
                    capture_output=True,
                    check=False,
                ).returncode
                == 0
            ):
                yield secret.read_text().strip()
                return
            time.sleep(0.08)
        raise TimeoutError("could not confirm ownership of the private listener")
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                proc.wait(4)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait(2)


def send(page, frame):
    reply = page.evaluate("msg=>chrome.runtime.sendMessage(msg)", frame)
    check(reply.get("ok"), "the extension rejected " + frame["type"])


def exercise(page, peers):
    textbox = page.get_by_role("textbox", name="消息内容", exact=True)
    for n, fmt in enumerate(FORMATS):
        peer = peers[int(n > 0)]
        for target in peers:
            target.active = fmt if target is peer else None
        if n:
            send(
                page,
                {
                    "type": "config.set",
                    "id": f"panel-test-{n}",
                    "config": {
                        "protocol": fmt,
                        "model_name": "smoke",
                        "base_url": peer.url,
                        "api_key": peer.key,
                    },
                },
            )
        page.wait_for_function("p=>window.observed.format===p", arg=fmt)
        msg = f"请只返回本地验证标记 {n + 1}"
        textbox.fill(msg)
        if n:
            textbox.press("Enter")
        else:
            send_button = page.get_by_role("button", name="发送", exact=True)
            send_button.click()
            # The first action in an empty profile creates the owner and keeps the draft.
            page.wait_for_function(
                "()=>Boolean(document.querySelector('[data-active-thread-id]')?.dataset.activeThreadId)"
            )
            expect(textbox).to_have_value(msg)
            send_button.click()
        expect(page.get_by_text(answer(fmt), exact=True).first).to_be_visible(timeout=17000)
        expect(page.get_by_text("模型缓存 37.5%", exact=True).last).to_be_visible()
        audit = page.get_by_role("button", name="1 次协作查询 · 0 失败 · 展开审计").last
        audit.click()
        page.get_by_role("button", name="1 次协作查询 · 0 失败 · 收起审计").last.click()
        turns = [(stream, rerank) for f, stream, rerank in peer.records if f == fmt]
        check(sum(s for s, _ in turns) == 2, "expected a tool call and final response")
        check(sum(r for _, r in turns) == 1, "expected one auxiliary skill ranking")
        check(not any(p.errors for p in peers), "bad provider request")
        print(f"PASS {fmt} · recipient, single ranking, tool receipt, cache and final text", flush=True)


def dictation(page, fixtures, peers):
    # The only input is a supplied test file. Do not request microphone access.
    sid = "fixture-" + NONCE
    for frame, ready in [
        ({"type": "voice.model.get_state"}, "m.zh==='ready'"),
        ({"type": "voice.model.set_active", "modelId": "tinyasr-zh"}, "m.chosen==='tinyasr-zh'"),
        (
            {"type": "voice.model.set_engine", "engine": "local", "privacy_ack_v2": True},
            "m.chosen==='tinyasr-zh'&&m.engine==='local'",
        ),
    ]:
        send(page, dict(frame, source="settings"))
        page.wait_for_function("()=>observed.voice.some(m=>" + ready + ")")
    base = {"v": 1, "sessionId": sid}
    send(
        page,
        dict(
            base,
            type="voice.stt.start",
            modelId="tinyasr-zh",
            format="wav",
            channels=1,
            sampleRate=16000,
            lang="zh",
            privacy_ack_v2=True,
        ),
    )
    page.wait_for_function("sid=>observed.voice.some(m=>m.sid===sid&&m.status==='receiving')", arg=sid)
    wav = (fixtures / "sample-zh.wav").read_bytes()
    check(0 < len(wav) <= 2_000_000, "expected a short Mandarin WAV fixture")
    for seq, offset in enumerate(range(0, len(wav), 8192)):
        send(
            page,
            dict(
                base,
                type="voice.stt.chunk",
                seq=seq,
                data=base64.b64encode(wav[offset : offset + 8192]).decode(),
            ),
        )
    send(page, dict(base, type="voice.stt.end", totalSeq=seq + 1))
    page.wait_for_function("sid=>observed.voice.some(m=>m.sid===sid&&m.result)", arg=sid)
    expected = (fixtures / "sample-zh.txt").read_text().strip()
    check(
        expected
        and page.evaluate(
            "([sid,text])=>observed.voice.some(m=>m.sid===sid&&m.model==='tinyasr-zh'&&m.result===text)",
            [sid, expected],
        ),
        "unexpected local transcription",
    )
    check(not any(p.errors for p in peers), "a local pack contacted the provider")
    print("PASS TinyASR · selected pack, local Mandarin transcription and no model traffic")


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("app", type=Path, help="extracted CMspark.app")
    args.add_argument(
        "--cooperation",
        action="store_true",
        help="run the two-branch approval and retry scenario instead of the protocol sweep",
    )
    args.add_argument(
        "--tinyasr-fixtures",
        type=Path,
        help="optional synthetic Mandarin WAV, transcript and two pinned weights",
    )
    options = args.parse_args()
    check(sys.platform == "darwin", "macOS only")
    app = options.app.resolve(strict=True)
    resources = app / "Contents/Resources"
    ext = resources / "chrome-extension"
    check(
        (ext / "manifest.json").is_file() and not (resources / "config.json").exists(),
        "expected a clean application",
    )
    subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", app], check=True)
    with ExitStack() as stack:
        root = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="panel-smoke-", dir="/private/tmp")))
        data = root / "data"
        data.mkdir(mode=0o700)
        fixtures = options.tinyasr_fixtures
        if fixtures:
            pack = data / "models/whisper/tinyasr-zh"
            pack.mkdir(parents=True)
            for name in ("zh.tzf.gz", "silero_vad.onnx.gz"):
                shutil.copyfile(fixtures / name, pack / name)
        peers = [stack.enter_context(provider()) for _ in range(2)]
        config = {
            "protocol": "openai",
            "base_url": peers[0].url,
            "model_name": "smoke",
            "api_key": peers[0].key,
            "context_window": 128000,
        }
        (data / "config.json").write_text(json.dumps({"llm": config, "port": PORT}))
        secret = stack.enter_context(companion(resources, root, data))
        pw = stack.enter_context(sync_playwright())
        ctx = pw.chromium.launch_persistent_context(
            root / "profile",
            channel="chromium",
            headless=True,
            locale="zh-CN",
            viewport={"width": 390, "height": 840},
            args=[
                "--disable-background-networking",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
                f"--load-extension={ext}",
                f"--disable-extensions-except={ext}",
            ],
        )
        stack.callback(ctx.close)
        ctx.set_default_timeout(10000)
        worker = next(iter(ctx.service_workers), None) or ctx.wait_for_event("serviceworker")
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda err: errors.append(type(err).__name__))
        page.goto(f"chrome-extension://{urlsplit(worker.url).netloc}/sidepanel.html")
        page.evaluate("""()=>{
          window.observed={voice:[]};
          chrome.runtime.onMessage.addListener(m=>{
            if(m.type==='config.updated')observed.format=m.config?.llm?.protocol;
            if(m.type==='thread.list')observed.ready=true;
            if(m.type?.startsWith('voice.'))observed.voice.push({
              chosen:m.localModelId, engine:m.sttEngine, zh:m.models?.['tinyasr-zh']?.status,
              sid:m.sessionId, status:m.status, model:m.modelId, result:m.type==='voice.stt.result'?m.text:''
            });
          })
        }""")
        send(page, {"type": "ws.setSecret", "secret": secret})
        page.wait_for_function("()=>observed.ready")
        if options.cooperation:
            from panel_cooperation import Scenario

            Scenario(NONCE).exercise(page, peers)
        else:
            exercise(page, peers)
        for peer in peers:
            peer.active = None
        if fixtures:
            dictation(page, fixtures, peers)
        check(not errors, "page errors: " + repr(errors))


if __name__ == "__main__":
    main()

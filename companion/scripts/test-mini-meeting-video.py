"""Exercise the Mini page, real browser recording, persisted WAV/WebM and history in an isolated profile."""

import base64
import json
import math
import os
import sys
import struct
import subprocess
import tempfile
import time
import wave
from pathlib import Path
from unittest import TestCase
from playwright.sync_api import Error as PlaywrightError, expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FIXTURE_FPS = 25
# Owned microphone and tab imagery/tones keep the fixture independent of installed devices.
INPUTS = """
const mkTone = async (hz) => {
  const ctx = new AudioContext(), out = ctx.createMediaStreamDestination(), osc = ctx.createOscillator();
  const gain = ctx.createGain(); gain.gain.value=.3; osc.frequency.value=hz;
  osc.connect(gain).connect(out); osc.start(); await ctx.resume(); return out.stream;
};
Object.defineProperty(navigator.mediaDevices, "getUserMedia",{value:()=>mkTone(1250)});
if(!window.testNativeTab)Object.defineProperty(navigator.mediaDevices, "getDisplayMedia",{value:async () => {
  if(!navigator.userActivation.isActive)throw Error("Missing source selection gesture");
  const canvas = document.createElement("canvas"); canvas.width=240; canvas.height=120;
  const paint=canvas.getContext("2d"); let frame=0;
  function draw(){
    paint.fillStyle=window.testRecordingTail ? "rgb(20,140,60)" : "rgb(160,40,30)";
    paint.fillRect(0,0,240,120);paint.fillStyle="white";paint.fillText(String(frame++),90,60)
  }
  draw();setInterval(draw,1000 / window.testFrameRate);
  const display=canvas.captureStream(window.testFrameRate), track=display.getVideoTracks()[0], settings=track.getSettings.bind(track);
  Object.defineProperty(track,"getSettings",{value:()=>({...settings(),displaySurface:"window"})});
  if(!window.testNoSharedAudio)display.addTrack((await mkTone(500)).getAudioTracks()[0]);
  return display;
}});
"""


def tone(samples, rate, frequency):
    size = len(samples)
    return (
        2
        * math.hypot(
            sum(
                s * math.sin(i * 2 * math.pi * frequency / rate)
                for i, s in enumerate(samples)
            ),
            sum(
                s * math.cos(i * 2 * math.pi * frequency / rate)
                for i, s in enumerate(samples)
            ),
        )
        / size
    )


def read_export_tail(viewer, mp4):
    return viewer.evaluate("""async ({encoded, fps}) => {
      const bytes = Uint8Array.from(atob(encoded), s => s.charCodeAt(0));
      const audio = new AudioContext();
      const samples = await audio.decodeAudioData(bytes.buffer.slice(0));
      await audio.close();
      const end = samples.getChannelData(0).slice(-Math.round(samples.sampleRate * .4));
      const level = end.reduce((n, sample) => n + Math.abs(sample), 0) / end.length;
      const video = document.createElement('video');
      const url = URL.createObjectURL(new Blob([bytes], {type: 'video/mp4'}));
      document.body.append(video);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 16;
      const ctx = canvas.getContext('2d');
      function pixel() {
        ctx.clearRect(0, 0, 16, 16);
        ctx.drawImage(video, 0, 0, 16, 16);
        return Array.from(ctx.getImageData(6, 6, 1, 1).data);
      }
      const presented = () => new Promise(resolve =>
        video.requestVideoFrameCallback((_, frame) => resolve(frame.mediaTime)));
      async function readFrames() {
        const first = presented();
        video.src = url;
        await first;
        const opening = pixel();
        // The opening frame has been presented. The next callback belongs to the paused seek.
        const frame = presented();
        const seeked = new Promise(resolve => video.addEventListener('seeked', resolve, {once: true}));
        const target = video.duration - .25;
        video.currentTime = target;
        const [mediaTime] = await Promise.all([frame, seeked]);
        const snapshot = new VideoFrame(video);
        console.log(JSON.stringify({target,mediaTime,frameTimeUs:snapshot.timestamp,frameDurationUs:snapshot.duration,container:video.duration}));
        snapshot.close();
        // Compare at microsecond precision so an exact limit survives subtraction in seconds.
        // Allow one dropped fixture frame and 1 ms for container timestamp rounding.
        const ageUs = Math.round((target - mediaTime) * 1_000_000);
        const maxAgeUs = 2 * 1_000_000 / fps + 1000;
        if (!(ageUs >= -1000 && ageUs <= maxAgeUs)) {
          throw Error(`Export tail frame outside seek window: target=${target}, mediaTime=${mediaTime}, fps=${fps}`);
        }
        return {duration: video.duration, audio: samples.duration, level, opening, target, mediaTime, pixel: pixel()};
      }
      let timer;
      try {
        const failed = new Promise((_, reject) => {
          video.onerror = () => reject(Error(video.error?.message || "Exported video decode failed"));
          timer = setTimeout(() => reject(Error("Exported video frame presentation timed out")), 4000);
        });
        return await Promise.race([readFrames(), failed]);
      } finally {
        clearTimeout(timer);
        video.remove();
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(url);
      }
    }""", {"encoded": base64.b64encode(mp4).decode(), "fps": FIXTURE_FPS})


def main():
    native_tab = "--tab" in sys.argv
    monitor = "--monitor" in sys.argv
    tone_process = None
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as play:
        data = Path(tmp)
        server = subprocess.Popen(
            ["node", "tests/fixtures/mini-recording-server.cjs"],
            cwd=ROOT,
            env={**os.environ, "CMSPARK_DATA_DIR": tmp, "CMSPARK_SKIP_LOGIN_ENV": "1"},
        )
        try:
            port = data / "port"
            for _ in range(180):
                if port.exists():
                    break
                if server.poll() is not None:
                    raise RuntimeError("fixture host stopped")
                time.sleep(0.1)
            base = "http://127.0.0.1:" + port.read_text()
            flags = ["--autoplay-policy=no-user-gesture-required"]
            if "--no-native-aac" in sys.argv:
                flags.append("--disable-features=PlatformAudioEncoder")
            if native_tab:
                flags.append(
                    "--auto-select-tab-capture-source-by-title=CMspark-926-owned-source"
                )
            browser = play.chromium.launch(
                channel="chrome", args=flags, ignore_default_args=["--mute-audio"]
            )
            ctx = browser.new_context(accept_downloads=True)
            ctx.add_init_script(
                f"window.testFrameRate={FIXTURE_FPS};window.testNativeTab="
                + json.dumps(native_tab)
                + ";window.testNoSharedAudio="
                + json.dumps(monitor)
                + ";"
                + INPUTS
            )
            if native_tab:
                source = ctx.new_page()
                source.route(
                    base + "/fixture-source",
                    lambda route: route.fulfill(
                        content_type="text/html",
                        body="<title>CMspark-926-owned-source</title><body style='background:rgb(20,140,60)'>Synthetic meeting</body>",
                    ),
                )
                source.goto(base + "/fixture-source")
                source.evaluate("(hz) => window.testFrameRate=hz", int(os.environ.get("OWNED_TAB_HZ","25")))
                # Keep the real tab producing frames at the same cadence as the canvas fixture.
                source.evaluate("""async ()=>{
                  document.body.animate([{textIndent:'0px'}, {textIndent:'100px'}], {
                    duration:1000, iterations:Infinity, easing:`steps(${window.testFrameRate})`
                  });
                  const ctx=new AudioContext(),gain=ctx.createGain(),osc=ctx.createOscillator();
                  gain.gain.value=.8;osc.frequency.value=500;osc.connect(gain).connect(ctx.destination);osc.start();await ctx.resume();
                  window.tone=[ctx,gain,osc];}""")
            if monitor:
                assert (
                    sys.platform.startswith("linux")
                    and os.environ.get("PULSE_SINK") == "cmspark_test"
                ), "Use the isolated CI null sink"
                signal_file = data / "source.wav"
                with wave.open(str(signal_file), "wb") as sound:
                    sound.setparams((1, 2, 16000, 0, "NONE", "NONE"))
                    period = b"".join(
                        struct.pack("<h", round(10000 * math.sin(i * math.pi / 16)))
                        for i in range(32)
                    )
                    sound.writeframes(period * 30000)
                tone_process = subprocess.Popen(
                    ["paplay", "--device=cmspark_test", str(signal_file)]
                )
            page = ctx.new_page()
            page.on("pageerror", lambda e: print("browser error", e, flush=True))
            # Local development on a Mac exercises the browser branch; CI runs the real platform choices.
            if sys.platform == "darwin":

                def platform_override(route):
                    response = route.fetch()
                    route.fulfill(
                        response=response,
                        body=response.text().replace(
                            'var miniPlatform="darwin"', 'var miniPlatform="win32"'
                        ),
                    )

                page.route(base + "/", platform_override)
            page.goto(base + "/#meeting")
            native_aac = page.evaluate("""async()=> typeof AudioEncoder !== 'undefined' &&
                (await AudioEncoder.isConfigSupported({codec:'mp4a.40.2',sampleRate:48000,numberOfChannels:2,bitrate:128000})).supported""")
            if "--no-native-aac" in sys.argv:
                assert not native_aac
            codec_assets = set()
            ctx.on("response", lambda res: codec_assets.add(res.url.removeprefix(base))
                   if res.status == 200 and res.url.startswith(base + "/mediabunny-aac-encoder.") else None)
            page.locator("#meetingRecordingMode").select_option("video")
            page.locator("#meetingRec").click()
            if page.locator("#meetingPrivacyAck").is_visible():
                page.locator("#meetingPrivacyAck").click()
            page.locator("#meetingChooseSource").click()
            if monitor:
                page.get_by_role(
                    "button", name="录制电脑播放的全部声音（含其他应用）"
                ).click()
            page.locator("#meetingDesk.recording").wait_for(state="attached")
            recorded_seconds = r"""seconds => {
              const text = document.body.innerText;
              const match = text.match(/录制中 (\d+):(\d{2})/);
              return match && Number(match[1]) * 60 + Number(match[2]) >= seconds;
            }"""
            if not native_tab:
                page.wait_for_function(recorded_seconds, arg=1)
                page.evaluate("window.testRecordingTail = true")
            if native_tab:
                page.wait_for_function(recorded_seconds, arg=2)
                source.evaluate("document.body.getAnimations()[0].pause()")
            page.wait_for_function(recorded_seconds, arg=3)
            if native_tab:
                source.evaluate("document.body.getAnimations()[0].play()")
                source.wait_for_timeout(120)
            page.locator("#meetingRec").click()
            page.wait_for_selector("#meetingRecordings video", state="attached")
            page.reload()
            page.locator("#meetingHistToggle").click()
            page.locator("#meetingHistList button").first.click()
            playback_seconds = {}
            for tag in ["audio", "video"]:
                player = page.locator("#meetingRecordings " + tag)
                player.wait_for(state="attached")
                result = player.evaluate("""async p=>{
                  p.parentElement.open=true; p.muted=true; await p.play();
                  await new Promise(r=>setTimeout(r,220)); p.pause();
                  const elapsed=p.currentTime, duration=p.duration;
                  if (!Number.isFinite(duration)) throw Error("Unknown duration in completed recording");
                  const target=duration/2;
                  const seeked=new Promise((resolve,reject)=>{
                    const timeout=setTimeout(()=>reject(Error("History seek timed out")),4000);
                    p.addEventListener("seeked",()=>{clearTimeout(timeout);resolve(p.currentTime)},{once:true});
                  });
                  p.currentTime=target;
                  return {elapsed,width:p.videoWidth||0,duration,target,seeked:await seeked};
                }""")
                assert result["elapsed"] > 0 and (
                    tag == "audio"
                    or (result["width"] > 0 if native_tab else result["width"] == 240)
                ), result
                assert (
                    result["duration"] > 2
                    and abs(result["seeked"] - result["target"]) < 0.15
                ), result
                playback_seconds[tag] = result["duration"]
                entry = player.locator("..")
                if tag == "video":
                    expect(player).to_have_attribute("controlslist", "nodownload")
                    trigger = entry.get_by_role("button", name="下载录屏")
                    trigger.focus()
                    page.keyboard.press("Enter")
                    dialog = page.get_by_role("dialog", name="选择录屏下载格式")
                    expect(dialog.get_by_role("button", name="原格式（WebM）")).to_be_focused()
                    expect(dialog.get_by_role("button", name="MP4（H.264/AAC）")).to_be_enabled()
                    page.keyboard.press("Escape")
                    expect(trigger).to_be_focused()
                    expect(entry.locator("a[download]")).to_have_count(0)
                    trigger.click()
                with page.expect_download() as event:
                    if tag == "video":
                        dialog.get_by_role("button", name="原格式（WebM）").click()
                    else:
                        entry.get_by_role("link", name="下载文件").click()
                saved = data / (tag + ".copy")
                event.value.save_as(saved)
                original = next(
                    (data / "meetings").glob(
                        "*/recordings/*." + ("wav" if tag == "audio" else "webm")
                    )
                )
                assert (
                    saved.read_bytes() == original.read_bytes()
                    and saved.stat().st_size > 1000
                )
                if tag == "video":
                    page.evaluate("Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true})")
                    trigger.click()
                    with page.expect_download(timeout=30000) as exported:
                        dialog.get_by_role("button", name="MP4（H.264/AAC）").click()
                    exported.value.save_as(data / "video.mp4")
                    mp4 = (data / "video.mp4").read_bytes()
                    assert exported.value.failure() is None and mp4[4:8] == b"ftyp"
                    assert b"avc1" in mp4 and b"mp4a" in mp4
                    if native_aac:
                        assert not codec_assets, codec_assets
                    else:
                        assert codec_assets == {"/mediabunny-aac-encoder.min.js", "/mediabunny-aac-encoder.worker.js"}, codec_assets
                    # Decode the exported audio and sample the frame presented at the tail seek.
                    viewer = browser.new_page()
                    try:
                        if native_tab:
                            from shutil import copyfile
                            evidence = Path("/tmp/owned-tab-1045")
                            evidence.mkdir(exist_ok=True)
                            copyfile(original, evidence / "clip.webm")
                            copyfile(data / "video.mp4", evidence / "clip.mp4")
                            viewer.on("console", lambda msg: print("native sample",msg.text,flush=True))
                        tail = read_export_tail(viewer, mp4)
                        assert abs(tail["duration"] - playback_seconds["video"]) < .5 and abs(tail["audio"] - tail["duration"]) < .5, tail
                        assert tail["level"] > .01 and tail["pixel"][1] > max(tail["pixel"][0], tail["pixel"][2]) + 25, tail
                        if not native_tab:
                            red, green, blue, _ = tail["opening"]
                            assert red > max(green, blue) + 25, tail
                        if not native_tab and not monitor:
                            fixtures = ROOT / "tests/fixtures"
                            # The frame at 2.627 s covers the 2.708 s target, exactly 81 ms later.
                            boundary = read_export_tail(viewer, (fixtures / "mini-meeting-tail-at-limit.mp4").read_bytes())
                            assert round((boundary["target"] - boundary["mediaTime"]) * 1_000_000) == 81_000, boundary
                            # The last green frame is at 1.48 s, while audio continues to 3 s.
                            short_video = fixtures / "mini-meeting-short-video.mp4"
                            with TestCase().assertRaisesRegex(PlaywrightError, "Export tail frame outside seek window"):
                                read_export_tail(viewer, short_video.read_bytes())
                    finally:
                        viewer.close()
            # Native Mini saves an existing MP4 through NSSavePanel. Exercise its web bridge contract.
            native_original = original.with_suffix(".mp4")
            native_original.write_bytes((data / "video.mp4").read_bytes())
            page.add_init_script("""window.nativeSaves=[];window.webkit={messageHandlers:{meetingFiles:{
                postMessage:async message=>{window.nativeSaves.push(message);return window.nativeSaves.length>1}
            }}}""")
            page.reload()
            page.locator("#meetingHistToggle").click()
            page.locator("#meetingHistList button").first.click()
            native = page.locator("#meetingRecordings details").filter(has_text="会议视频 · MP4")
            native.locator("summary").click()
            for result in ["已取消导出", "MP4 已保存"]:
                native.get_by_role("button", name="下载录屏").click()
                expect(dialog.get_by_role("button")).to_have_count(2)
                dialog.get_by_role("button", name="原格式（MP4）").click()
                expect(native.get_by_role("status")).to_have_text(result)
            request = dict(action="save", meeting=native_original.parent.parent.name, capture=native_original.stem, ext="mp4")
            assert page.evaluate("window.nativeSaves") == [request,request]
            with wave.open(str(data / "audio.copy")) as wav:
                rate = wav.getframerate()
                wav.setpos(rate)
                samples = [
                    n[0] / 32768 for n in struct.iter_unpack("<h", wav.readframes(rate))
                ]
                width = rate // 10
                windows = [
                    samples[i : i + width]
                    for i in range(0, len(samples) - width + 1, width)
                ]
                amplitudes = [
                    max(tone(window, rate, freq) for window in windows)
                    for freq in (500, 1250)
                ]
                assert min(amplitudes) > 0.04, amplitudes
            print(
                json.dumps(
                    {
                        "platform": sys.platform,
                        "nativeTab": native_tab,
                        "pulseMonitor": monitor,
                        "saved": ["WAV", "WebM", "H.264/AAC MP4"],
                        "nativeAac": native_aac,
                        "exportTail": tail,
                        "shared_mic_tones": amplitudes,
                        "historyPlayback": True,
                        "durationSeconds": playback_seconds,
                        "seekedToMidpoint": True,
                        "downloadExact": True,
                    }
                )
            )
            browser.close()
        except Exception:
            if "page" in locals() and not page.is_closed():
                print(
                    "Mini status:", page.url,
                    page.locator("#meetingHint").all_text_contents(),
                    page.locator("#meetingWorkflowStatus").all_text_contents(),
                    page.locator("#meetingRecordings [role=status]").all_text_contents(),
                )
            raise
        finally:
            if tone_process is not None:
                tone_process.terminate()
                tone_process.wait(timeout=5)
            server.terminate()
            server.wait(timeout=10)


if __name__ == "__main__":
    main()

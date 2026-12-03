"""#980. Exercise both workbench export actions against real recorded media."""
import base64
from playwright.sync_api import expect


def verify_exports(page, playback, temp, files, capture, other, original_webm, artifacts):
    # Cover browser downloads independently of the native file picker.
    native_aac = page.evaluate("""async()=>typeof AudioEncoder!=='undefined' &&
        (await AudioEncoder.isConfigSupported({codec:'mp4a.40.2',sampleRate:48000,numberOfChannels:2,bitrate:128000})).supported""")
    codec_assets = set()
    page.context.on('response',lambda res:codec_assets.add(res.url.split('/')[-1])
                    if res.status==200 and '/mediabunny-aac-encoder.' in res.url else None)
    page.evaluate("Object.defineProperty(window,'showSaveFilePicker',{value:undefined, configurable:true})")
    trigger = '下载录屏'
    rows = playback.locator('article').filter(has=page.get_by_role('button', name=trigger))
    expect(rows).to_have_count(2)
    legacy = rows.filter(has_text='未完整保存')
    directory = rows.filter(has_not_text='未完整保存')
    downloads = []
    page.on('download', lambda download: downloads.append(download))

    def choose(row, action):
        row.get_by_role('button', name=trigger, exact=True).click()
        dialog = page.get_by_role('dialog', name='选择录屏下载格式')
        expect(dialog).to_be_visible()
        dialog.get_by_role('button', name=action, exact=True).click()

    def save(row, action):
        with page.expect_download(timeout=30000) as result:
            choose(row, action)
        download = result.value
        assert download.failure() is None
        path = temp / download.suggested_filename
        download.save_as(path)
        return download.suggested_filename, path.read_bytes()

    def inspect_mp4(data):
        assert data[4:8] == b'ftyp'
        metadata = page.evaluate("""async encoded => {
            const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
            const audio=new AudioContext();
            const track=await audio.decodeAudioData(bytes.buffer.slice(0));await audio.close();
            const tail=track.getChannelData(0).slice(-Math.round(track.sampleRate*0.25));
            const mean=tail.reduce((total,sample)=>total+Math.abs(sample),0)/tail.length;
            const url=URL.createObjectURL(new Blob([bytes],{type:'video/mp4'}));
            const v=document.createElement('video');
            try {
                await new Promise((ok,fail)=>{v.onloadedmetadata=ok;v.onerror=()=>fail(Error(v.error?.message));v.src=url});
                await new Promise((ok,fail)=>{v.onseeked=ok;v.onerror=()=>fail(Error(v.error?.message));v.currentTime=Math.max(0,v.duration-0.25)});
                const canvas=document.createElement('canvas');canvas.width=64;canvas.height=32;
                const ctx=canvas.getContext('2d');ctx.drawImage(v,0,0);
                return {width:v.videoWidth,height:v.videoHeight,duration:v.duration,audioDuration:track.duration,
                        tail:Array.from(ctx.getImageData(20,16,1,1).data),mean};
            } finally {v.removeAttribute('src');v.load();URL.revokeObjectURL(url)}
        }""", base64.b64encode(data).decode())
        assert [metadata['width'], metadata['height']] == [64, 32], metadata
        assert 1.2 < metadata['duration'] < 2.3, metadata
        assert abs(metadata['duration'] - metadata['audioDuration']) < 0.25, metadata
        assert metadata['tail'][0] > 190 and max(metadata['tail'][1:3]) < 65, metadata
        assert metadata['mean'] > 0.03, metadata
        return metadata

    original = '原格式（WebM）'
    export = 'MP4（H.264/AAC）'
    trigger_button = legacy.get_by_role('button',name=trigger)
    trigger_button.focus()
    page.keyboard.press('Enter')
    dialog=page.get_by_role('dialog',name='选择录屏下载格式')
    expect(dialog.get_by_role('button',name=original)).to_be_focused()
    expect(dialog.get_by_role('button',name=export)).to_be_visible()
    page.screenshot(path=str(artifacts/'workbench-download-format.png'))
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    expect(trigger_button).to_be_focused()
    assert not downloads
    expect(playback.locator('video')).to_have_attribute('controlslist','nodownload')
    (artifacts/'source.webm').write_bytes(original_webm)
    for row in (directory, legacy):
        name, data = save(row, original)
        assert name.endswith('.webm') and data == original_webm
        name, data = save(row, export)
        assert name.endswith('.mp4')
        metrics = inspect_mp4(data)
        print('MP4 player:', metrics, flush=True)
    (artifacts/'encoded.mp4').write_bytes(data)
    assert (not codec_assets if native_aac else codec_assets=={'mediabunny-aac-encoder.min.js','mediabunny-aac-encoder.worker.js'}),codec_assets
    # Exercise the streaming save target against a real, isolated writable file.
    page.evaluate("""Object.defineProperty(window,'showSaveFilePicker',{configurable:true,value:async options=>{
        if (!navigator.userActivation.isActive) throw Error('Missing active save gesture');
        const fs=await navigator.storage.getDirectory();
        window.pickedName=options.suggestedName;
        return fs.getFileHandle('picked-output.mp4',{create:true});
    }})""")
    choose(legacy,export)
    expect(legacy.get_by_role('status')).to_contain_text('已交给浏览器保存')
    picked=page.evaluate("""async()=>{const h=await (await navigator.storage.getDirectory()).getFileHandle('picked-output.mp4');
        const bytes=new Uint8Array(await (await h.getFile()).arrayBuffer());return Array.from(bytes)}""")
    assert page.evaluate("window.pickedName").endswith('.partial.mp4')
    inspect_mp4(bytes(picked))
    page.evaluate("Object.defineProperty(window,'showSaveFilePicker',{configurable:true,value:undefined})")
    # An existing MP4 is copied byte for byte, even with a WebM of the same capture id.
    (files/(capture+'.mp4')).write_bytes(data)
    page.evaluate("window.dispatchEvent(new Event('cmspark:screen-recording-saved'))")
    expect(rows).to_have_count(3)
    mp4_row = rows.filter(has=page.get_by_text('录屏 · MP4', exact=True))
    mp4_row.get_by_role('button',name=trigger).click()
    expect(dialog.get_by_role('button',name=export)).to_have_count(0)
    expect(dialog.get_by_role('button')).to_have_count(2)
    dialog.get_by_role('button',name='取消').click()
    name, direct = save(mp4_row,'原格式（MP4）')
    assert name.endswith('.mp4') and direct == data

    # Exercise error and cancellation with the actual IndexedDB-backed item, no active recorder.
    page.evaluate("""() => {
        const s=window.readerFrameStore.recordingStore;window.fixtureRead=s.read;
        s.read=async()=>{throw Error('测试录屏分块无法读取')};
    }""")
    choose(legacy,export)
    expect(legacy.get_by_role('status')).to_contain_text('失败')
    expect(trigger_button).to_be_enabled()
    before = len(downloads)
    page.evaluate("""() => {
        const s=window.readerFrameStore.recordingStore;
        s.read=row=>new Promise((done,fail)=>{window.releaseRead=()=>{window.releaseRead=null;window.fixtureRead(row).then(done,fail)}});
    }""")
    choose(legacy,export)
    page.wait_for_function("typeof window.releaseRead==='function'")
    expect(trigger_button).to_be_disabled()
    legacy.get_by_role('button', name='取消', exact=True).click()
    page.evaluate("window.releaseRead()")
    expect(legacy.get_by_role('status')).to_contain_text('取消')
    choose(legacy,export)
    page.wait_for_function("typeof window.releaseRead==='function'")
    page.get_by_role('region',name='历史会议').get_by_role('button',name=other,exact=False).click()
    expect(rows).to_have_count(1)
    page.evaluate("window.releaseRead()")
    expect(rows.get_by_role('button', name=trigger)).to_be_enabled()
    assert len(downloads) == before

    # Old metadata can claim a complete recording even when later chunks are missing.
    page.evaluate("""async owner => {
        const s=window.readerFrameStore.recordingStore;
        s.read=window.fixtureRead;
        const [row]=await s.list(owner);
        await s.save({...row,started:Date.UTC(2021,0,5),chunks:row.chunks+1,bytes:row.bytes+100});
        window.dispatchEvent(new Event('cmspark:screen-recording-saved'));
    }""", other)
    expect(rows).to_contain_text('2021')
    _, recovered = save(rows, original)
    assert recovered == original_webm
    expect(rows).to_contain_text('仅保留了开头连续分块')

    # The older screen-only workbench used to have its own direct WebM link.
    page.evaluate("history.replaceState(null,'','#screen-only')")
    page.reload()
    page.evaluate("Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true})")
    screen = page.get_by_role('region',name='仅画面录屏').locator('article').filter(has_text=other)
    screen.get_by_role('button',name='预览录屏').click()
    expect(screen.locator('video')).to_have_attribute('controlslist','nodownload')
    expect(screen.get_by_role('link')).to_have_count(0)
    name, data = save(screen, export)
    assert name.endswith('.partial.mp4')
    inspect_mp4(data)

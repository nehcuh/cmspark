import { MEETING_FORMAT_JS } from "./meeting-mp4-generated"

/** Local recording controls shared by the Mini page and the loopback meeting view. */
export const SUMMONER_MEETING_MEDIA_JS = MEETING_FORMAT_JS + String.raw`
  var meetingExportNonce = globalThis.document?.currentScript?.nonce, meetingExportScript, activeMeetingExport;
  function loadMeetingExport() {
    if (!meetingExportScript) {
      meetingExportScript = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.nonce = meetingExportNonce; script.src = "/meeting-mp4-export.js";
        script.onload = () => resolve(window.CMsparkMeetingExport);
        script.onerror = () => { script.remove(); meetingExportScript = null; reject(new Error("无法加载本机 MP4 导出组件。")) };
        document.head.appendChild(script);
      });
    }
    return meetingExportScript;
  }
  function addRecordingDownload(entry, file, src, meeting, bridge) {
    const button = document.createElement("button"), cancel = document.createElement("button"), status = document.createElement("span");
    const nativeMp4 = bridge && file.name.endsWith(".mp4");
    button.type = cancel.type = "button"; button.textContent = "下载录屏"; button.setAttribute("aria-haspopup", "dialog");
    cancel.textContent = "取消导出"; cancel.hidden = true;
    status.setAttribute("role","status");
    entry.append(button, cancel, status);
    button.onclick = () => {
      if (activeMeetingExport) { status.textContent = "另一份录制正在导出。"; return }
      CMsparkRecordingFormat.chooseRecordingFormat(button, file.name, save,
        () => loadMeetingExport().then(module => module.prepareMeetingMp4()));
    };
    async function save(mp4) {
      if (!mp4 && !nativeMp4) {
        const link = document.createElement("a");
        link.href = src + "&download=1"; link.download = file.name;
        entry.appendChild(link); link.click(); link.remove();
        status.textContent = "原录屏已交给浏览器保存。"; return;
      }
      const controller = activeMeetingExport = new AbortController();
      button.disabled = true; cancel.hidden = !!nativeMp4;
      cancel.onclick = () => controller.abort();
      status.textContent = nativeMp4 ? "正在保存 MP4…" : "正在导出 MP4…";
      try {
        if (nativeMp4) {
          const saved = await bridge.postMessage({action:"save",meeting:meeting,capture:file.name.split(".")[0],ext:"mp4"});
          status.textContent = saved ? "MP4 已保存" : "已取消导出";
        } else {
          await window.CMsparkMeetingExport.exportMeetingMp4({source:src, filename:file.name, bytes:file.bytes,
            signal:controller.signal, onProgress:p => { status.textContent = "正在导出 MP4 · " + Math.floor(p*100) + "%" }});
          status.textContent = file.name.endsWith(".partial.webm") ? "已导出已有的部分录屏" : "MP4 导出完成";
        }
      } catch (error) { status.textContent = controller.signal.aborted || error?.name === "AbortError" ? "已取消导出" : error?.message || "导出失败，可下载原文件" }
      finally { if (activeMeetingExport === controller) activeMeetingExport = null; button.disabled = false; cancel.hidden = true }
    }
  }
  async function loadRecordingFiles(meeting) {
    activeMeetingExport?.abort(); activeMeetingExport = null;
    const box = $("meetingRecordings");
    box.replaceChildren(); box.hidden = true;
    if (!meeting) return;
    const base = "/api/meeting/recordings?meeting=" + encodeURIComponent(meeting);
    try {
      const result = await meetingRequest(base);
      if (lastMeetingId !== meeting || !result.recordings.length) return;
      const heading = document.createElement("h3");
      heading.textContent = "录制文件"; box.appendChild(heading);
      for (const file of result.recordings) {
        const ext = file.name.split(".").pop(), video = ext !== "wav";
        const src = base + "&file=" + encodeURIComponent(file.name);
        const entry = document.createElement("details"), label = document.createElement("summary");
        label.textContent = (file.name.endsWith(".partial.webm") ? "会议视频（部分）" : video ? "会议视频" : "会议录音") +
          (video ? (ext === "mp4" ? " · MP4" : " · WebM") : "") + " · " +
          new Date(file.started).toLocaleTimeString([], {hour:"2-digit", minute:"2-digit"}) + " · " +
          (file.bytes / 1048576).toFixed(1) + " MB";
        entry.appendChild(label);
        const player = document.createElement(video ? "video" : "audio");
        player.controls = true; player.preload = "none"; player.src = src;
        if (video) player.setAttribute("controlslist", "nodownload");
        player.setAttribute("aria-label", video ? "播放会议视频" : "播放会议录音");
        entry.appendChild(player);
        const bridge = window.webkit?.messageHandlers?.meetingFiles;
        if (bridge && (ext === "wav" || ext === "mp4")) {
          const reveal = document.createElement("button");
          reveal.textContent = "在访达中显示";
          reveal.onclick = () => bridge.postMessage({action:"reveal", meeting:meeting, capture:file.name.split(".")[0], ext:ext}).catch(meetingProblem);
          entry.appendChild(reveal);
        } else if (!video) {
          const link = document.createElement("a");
          link.href = src + "&download=1"; link.download = file.name; link.textContent = "下载文件";
          entry.appendChild(link);
        }
        if (video) addRecordingDownload(entry, file, src, meeting, bridge);
        box.appendChild(entry);
      }
      box.hidden = false;
    } catch (error) {
      if (lastMeetingId === meeting) meetingProblem(error);
    }
  }
  function chooseMeetingSource(s, label, activate) {
    const button = $("meetingChooseSource"), signal = s.desktopOwner.signal;
    return new Promise((resolve,reject) => {
      function clear() { button.hidden = true; button.onclick = null; signal.removeEventListener("abort", cancel) }
      function cancel() { clear(); reject(new Error("已取消选择会议来源")) }
      if (signal.aborted) { cancel(); return }
      signal.addEventListener("abort",cancel,{once:true});
      button.textContent = label; button.hidden = false; button.focus();
      button.onclick = () => { clear(); try { resolve(activate()) } catch (e) { reject(e) } };
    });
  }
  function miniVideoUrl(s, action) {
    return "/api/meeting/video?meeting="+encodeURIComponent(s.owner)+"&capture="+encodeURIComponent(s.sid)+"&action="+action;
  }
  function browserRecordingStore(s) {
    async function send(action, offset, body, elapsedMs) {
      let url = miniVideoUrl(s,action);
      if (offset != null) url += "&offset="+offset;
      if (elapsedMs != null) url += "&elapsed_ms="+elapsedMs;
      const response = await fetch(url,{method:"POST",credentials:"same-origin",body:body});
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "视频写入失败");
    }
    return {
      save: row => row.state === "complete" ? send("finish",row.bytes,undefined,row.elapsedMs) :
        send(row.state === "open" ? "open" : "partial",row.bytes),
      remove: () => send("discard"),
      async append(row, blob, elapsedMs) {
        const block = 1024*1024;
        for(let pos=0;pos<blob.size;pos+=block) await send("append",row.bytes+pos,blob.slice(pos,pos+block));
        return {...row,bytes:row.bytes+blob.size,chunks:row.chunks+1,elapsedMs:elapsedMs};
      }
    };
  }
  async function prepareComputerSound(s) {
    return chooseMeetingSource(s,"录制电脑播放的全部声音（含其他应用）",async () => {
      const ctx = new AudioContext(), dest = ctx.createMediaStreamDestination();
      const abort = new AbortController();
      s.stopMonitor = () => { abort.abort(); ctx.close().catch(() => {}) };
      await ctx.resume();
      s.startMonitor = async () => {
        const timer=setTimeout(()=>abort.abort(),8000);
        let response;
        try { response=await fetch(miniVideoUrl(s,"monitor"),{method:"POST", credentials:"same-origin",signal:abort.signal}) }
        finally { clearTimeout(timer) }
        if(!response.ok) throw new Error((await response.json()).error);
        const reader=response.body.getReader();
        (async () => {
          let next=0, carry;
          while(true){
            const {value,done}=await reader.read();
            if(done)break;
            let bytes=value;
            if(carry!==undefined){bytes=new Uint8Array(value.length+1);bytes[0]=carry;bytes.set(value,1)}
            const size=bytes.length-bytes.length%2;
            carry=size===bytes.length?undefined:bytes[size];
            if(!size)continue;
            const view=new DataView(bytes.buffer,bytes.byteOffset,size), buf=ctx.createBuffer(1,size/2,16000);
            const pcm=buf.getChannelData(0);
            for(let i=0;i<pcm.length;i++)pcm[i]=view.getInt16(i*2,true)/32768;
            const src=ctx.createBufferSource();src.buffer=buf;src.connect(dest);
            next=Math.max(next,ctx.currentTime);src.start(next);next+=buf.duration;
          }
          if(!abort.signal.aborted)throw new Error("电脑声音已断开");
        })().catch(e=>{if(!abort.signal.aborted)window.miniMeetingVideoEnded(s.sid,e.message)});
      };
      return dest.stream;
    });
  }
  async function browserVideoCommand(s, action) {
    if(action==="choose"){
      s.desktopOwner=new AbortController();
      const label=s.source==="monitor"?"选择整个桌面（系统选屏）":s.source==="window"?"选择指定窗口":"选择浏览器标签页";
      const media=await chooseMeetingSource(s,label,()=>
        CMsparkMeetingPcm.openDesktopMeetingMedia(s.desktopOwner.signal,true,{
          source:s.source,allowTab:true,store:browserRecordingStore(s),
          missingSharedAudio: miniPlatform==="linux" ? ()=>prepareComputerSound(s) : undefined
        }));
      if(meetingContinuous!==s||s.lost){media.close("interrupted");return}
      if(media.surface!=="monitor"&&media.surface!=="window"&&media.surface!=="browser"){
        media.close("interrupted");throw new Error("系统未返回可识别的会议画面来源");
      }
      s.desktop=media;s.surface=media.surface;paintMeetingVideoSource();
      $("meetingHint").textContent="已确认实际来源："+meetingVideoSourceLabel(s.surface)+"，正在准备录制…";
      media.signal.addEventListener("abort",()=>{
        if(!s.stoppingVideo)window.miniMeetingVideoEnded(s.sid,String(media.signal.reason));
      },{once:true});
      return;
    }
    s.desktop?.close("stop");s.desktopOwner?.abort("stop");s.stopMonitor?.();
    await s.videoFile;
  }
  async function videoCommand(s, action) {
    if(!window.webkit?.messageHandlers?.meetingVideo)return browserVideoCommand(s,action);
    const message={action:action, meeting:s.owner, capture:s.sid};
    if(action==="choose")message.source=s.source;
    const result=await window.webkit.messageHandlers.meetingVideo.postMessage(message);
    if(action==="choose"){
      if(meetingContinuous!==s||s.lost)return result;
      if(!result||result.ok!==true||(result.surface!=="monitor"&&result.surface!=="window")||result.surface!==s.source)
        throw new Error("系统选择器未返回匹配的实际会议画面来源");
      s.surface=result.surface;paintMeetingVideoSource();
      $("meetingHint").textContent="已确认实际来源："+meetingVideoSourceLabel(s.surface)+"，正在准备录制…";
    }
    return result;
  }
  async function acquireMeetingVideoAudio(s) {
    try {
      if(s.desktop){
        if(s.startMonitor)await s.startMonitor();
        await new Promise((resolve,reject)=>{
          s.videoFile=s.desktop.startRecording(s.owner,resolve,undefined,s.sid).then(row=>{
            if(row.state!=="complete" || !row.bytes)throw new Error(row.detail||"视频未完整保存");
          }).catch(e=>{
            s.videoError=e;reject(e);
            if(s.active && !s.stoppingVideo)s.capture.stop("input_gap");
          });
        });
        return s.desktop.audio;
      }
      const mic = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1, echoCancellation:true}});
      if (s.lost || s.videoStop) { mic.getTracks().forEach(t => t.stop()); throw new Error("视频录制已取消") }
      s.mic = mic;
      const ctx = s.mix = new AudioContext(), dest = s.destination = ctx.createMediaStreamDestination();
      ctx.createMediaStreamSource(mic).connect(dest);
      for (const t of mic.getAudioTracks()) t.onended = () => s.capture.stop("permission_revoked");
      await ctx.resume();
      if (s.lost || s.videoStop) throw new Error("视频录制已取消");
      await videoCommand(s, "start");
      return dest.stream;
    } catch (e) {
      s.videoError = e;
      throw e;
    }
  }
  window.miniMeetingSystemAudio = function(id, data, rate) {
    const s = meetingContinuous;
    if (!s || s.sid !== id || !s.mix || s.videoStop) return;
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const samples = new Float32Array(bytes.buffer);
    const buffer = s.mix.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    const source = s.mix.createBufferSource(); source.buffer = buffer; source.connect(s.destination);
    const when = Math.max(s.mix.currentTime, s.nextSystemSample || 0);
    source.start(when); s.nextSystemSample = when + buffer.duration;
  };
  window.miniMeetingVideoEnded = function(id, reason) {
    const s = meetingContinuous;
    if (s && s.sid === id && meetingVideoStopUnconfirmed(s)) {
      // A late native receipt (confirmed stop or permanent failure) reconciles through
      // the same idempotent stop; the page never infers the outcome from the callback.
      beginMeetingVideoStop(s).then(function(){continueMeetingVideoStop(s)});
      return;
    }
    if (s && s.sid === id && !s.stoppingVideo && !s.lost) {
      s.videoError = new Error(reason);
      if(s.capture)s.capture.stop("permission_revoked");else continuousMeetingLost(s,s.videoError);
    }
  };
  function beginMeetingVideoStop(s) {
    // A new user/disconnect/close intent may retry an unconfirmed cycle. Callbacks
    // from the same draining stop share it instead of adding two more attempts.
    if (s.videoStop && s.videoStop.unconfirmed) {
      s.videoStop = null;
      if (s.videoOnly) makeVideoOnlyCapture(s);
    }
    return stopMeetingVideo(s);
  }
  function stopMeetingVideo(s) {
    if (s.mode !== "video") return Promise.resolve();
    if (!s.stoppingVideo) {
      s.stoppingVideo=true;
      s.mic?.getTracks().forEach(t => t.stop());
      s.mix?.close().catch(() => {});
    }
    if (!s.videoStop) {
      const attempt = () => videoCommand(s, "stop").then(function(result){
        if (result && result.stopped === true && result.error) {
          const error = new Error(result.error); error.videoStopped = true; throw error;
        }
        // A confirmed stop leaves only the failure the page had before this stop failed.
        if(s.videoStopError&&(meetingFailure===s.videoStopError||s.videoStopFailures?.has(meetingFailure)))meetingFailure=s.failureBeforeVideoStop||null;
        if(s.videoStopError&&s.videoError===s.videoStopError)s.videoError=null;
        s.videoStopError=null;s.videoStopped=true;
      }).catch(error => {
        error.videoStopped=error.videoStopped===true;
        // An unconfirmed stop does not replace a movie failure the page already knows.
        if(error.videoStopped || !s.videoError || s.videoStopFailures?.has(s.videoError))s.videoError=error;
        s.videoStopError=error; s.videoStopped=error.videoStopped;
        if(!s.videoStopFailures)s.videoStopFailures=new Set();s.videoStopFailures.add(error);
        if(error.videoStopped)meetingFailure=error;
      });
      s.videoStop = (async function(){
        await attempt();
        // One bounded retry belongs to this stop cycle, even when onStopped and a
        // slow onEnd both request it. Two failures stay open for an explicit retry.
        if(s.videoStopError && !s.videoStopped)await attempt();
        if(s.videoStopError && !s.videoStopped)s.videoStop.unconfirmed=true;
      })();
    }
    return s.videoStop || Promise.resolve();
  }
`

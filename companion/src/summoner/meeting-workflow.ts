/** Native meeting page workflow. Uses the shell's authenticated HTTP API only. */
export const SUMMONER_MEETING_WORKFLOW_JS = String.raw`
  var meetingEnding=null,meetingWorkBusy=false,meetingFailure=null,meetingContinuous=null;
  // Mirror of the loaded meeting's minutes state: fresh = saved minutes still match their materials.
  var meetingHasMinutes=false,meetingMinutesFresh=false;
  // Server freshness + local material changes are tracked separately so reverting an
  // option can re-lock, and switching meetings does not forget an unsaved change.
  var meetingMinutesServerFresh=false,meetingMaterialDirty=false,visualAtMinutes=true;
  function syncMinutesFresh(){
    meetingMinutesFresh=meetingMinutesServerFresh&&!meetingMaterialDirty&&(($("meetingIncludeVisual").checked!==false)===visualAtMinutes);
    refreshMinutesButton(meetingWorkBusy);
  }
  function meetingMinutesUpToDate(){return meetingMinutesFresh && (typeof meetingId==="undefined" || !meetingId) && !!(typeof lastMeetingId!=="undefined" && lastMeetingId);}
  // The reference form holds two separately saved fields. Each remembers the value the
  // server last gave or confirmed for the selected meeting (undefined until then), and
  // whether the user edited it since. Only an edited field is written back, alone: an
  // untouched form must not replace what another writer stored after this page read it,
  // and an edited note must not clear a file name this page never read. Every verified
  // save advances meetingReferenceRev, so a read that began earlier cannot put its older
  // values back into the form.
  var meetingReferenceName="",meetingReferenceMeeting="",meetingReferenceRev=0,meetingReferenceNotesBase,meetingReferenceNameBase,meetingReferenceNotesEdited=false,meetingReferenceNameEdited=false;
  // Reads of a meeting are ordered by when this page issued them. The store keeps no version
  // for a reference, so a reply to a read issued before the newest read of that meeting whose
  // reply this page adopted is older than what the page shows (a restore read delivered after
  // a later history open of the same meeting) and is not applied. Only an adopted reply
  // advances the order.
  var meetingReadIssued=0,meetingReadOf="",meetingReadApplied=0;
  // A close unloads the page once it answers true. The reference note is then saved and
  // frozen so that nothing typed is left unstored; meetingClosing keeps it frozen.
  var meetingClosing=false,MEETING_CLOSE_SAVE_ROUNDS=5;
  // A reference file this page has accepted and not finished importing: set when the
  // selection is accepted, cleared once both of its fields are stored or it has failed.
  // A close waits for it, so the page never unloads while an accepted file is still being
  // parsed or written, nor after one failed to store.
  var meetingReferenceImport=null;
  // The failure of the latest reference file this page accepted, from the moment it failed
  // until another file is accepted. A close reads it at the head of each of its rounds,
  // whatever it was waiting for just then: a file that fails while the close waits for that
  // file, or for the receipt of its own save, fails that close, whichever of the two replies
  // came first, and the page stays up with the reason. The file is cleared from the variable
  // above in the same step, so that variable alone would let the close be granted over it.
  var meetingReferenceFailure=null;
  // A recording file this page has accepted and is still transcribing, and the failure of the
  // latest recording import. Transcribing is long, so a close does not wait for a recording
  // import the way it waits for a reference file: a close that finds one in flight, or finds
  // that one failed while the close was waiting, is cancelled with the reason visible. The
  // window stays, the import finishes or reports in it, and a later close succeeds.
  var meetingRecordingImport=false,meetingRecordingFailure=null;
  // Reference saves run one at a time. A save requested while another is in flight (an
  // import during a closing save) is sent after the earlier reply was applied, so no
  // older reply can overwrite what a newer one put into the form.
  var meetingReferenceSaveChain=Promise.resolve();
  var meetingCapture=null,meetingConsentResume=null,pendingMeetingSegment=null,meetingViewRev=0;
  function meetingReferenceDirty(field){
    // Until the server gave this field, an empty form is not an edit of it: nothing known
    // was changed, and an empty value must not replace content this page never saw.
    const notes=field==="notes",edited=notes?meetingReferenceNotesEdited:meetingReferenceNameEdited;
    const value=notes?$("meetingReferenceNotes").value:meetingReferenceName,base=notes?meetingReferenceNotesBase:meetingReferenceNameBase;
    return edited&&value!==base&&(base!==undefined||value!=="");
  }
  function meetingReferenceEdited(){
    return meetingReferenceDirty("notes")||meetingReferenceDirty("name");
  }
  function meetingReferenceKnown(){
    return meetingReferenceNotesBase!==undefined&&meetingReferenceNameBase!==undefined;
  }
  var cancelMeetingMinutesConfirmation=null;
  var assistantRoot=$("meetingAssistant");
  var meetingAssistant=assistantRoot && typeof assistantRoot.querySelector==="function" && typeof CMsparkMeetingPcm!=="undefined" && CMsparkMeetingPcm.mountMeetingAssistant
    ? CMsparkMeetingPcm.mountMeetingAssistant(assistantRoot,function(type,id,fields){
      return meetingPost("/api/meeting/"+type.split(".")[1],Object.assign({id:id},fields))
    },ensureMeeting,function(stale){meetingMaterialDirty=stale;syncMinutesFresh()}) : null;
  function meetingWindowRecording(on){
    // Narrow native projection: only report whether a recording is active so the macOS Mini
    // window can float above a shared desktop. Chrome/Windows have no such handler — no-op.
    try{window.webkit?.messageHandlers?.meetingWindow?.postMessage({action:"recording",on:on===true})}catch(e){}
  }
  function meetingVideoSourceLabel(source){
    return source==="monitor"?"整个桌面（系统选屏）":source==="window"?"指定窗口":source==="browser"?"浏览器标签页":"未知来源";
  }
  function paintMeetingVideoSource(){
    var s=meetingContinuous,video=s?s.mode==="video":$("meetingRecordingMode").value==="video";
    $("meetingVideoSourceWrap").hidden=!video;$("meetingVideoSourceStatus").hidden=!video;
    if(!video)return;
    var source=s&&s.mode==="video"?s.source:$("meetingVideoSource").value;
    var actual=s&&s.mode==="video"?s.surface:null;
    $("meetingVideoSourceStatus").textContent=actual?"实际画面来源："+meetingVideoSourceLabel(actual):
      "本次请求："+meetingVideoSourceLabel(source)+"；仍需在系统选择器中确认，不会跳过系统授权。";
  }
  function meetingVideoStopUnconfirmed(s){
    return !!(s && s.mode==="video" && s.videoStopError && !s.videoStopped);
  }
  function retainMeetingVideoStop(s,continueWith){
    // Remember what the page was finishing before the stop failed. A delayed native
    // receipt then ends the session the way an on-time confirmation would have. The
    // notice a reopened page shows before any stop was attempted (s.restoredStop) only
    // says the stop is not confirmed yet: it is not an earlier failure to end with.
    if(meetingFailure&&meetingFailure!==s.videoStopError&&meetingFailure!==s.restoredStop&&!s.videoStopFailures?.has(meetingFailure))s.failureBeforeVideoStop=meetingFailure;
    if(continueWith)s.videoStopContinue=continueWith;
    meetingFailure=s.videoStopError||meetingFailure;
    meetingWindowRecording(true);setRecordingUi(true);
    $("meetingCancel").hidden=false;$("meetingRetry").hidden=false;$("meetingRetry").textContent="重试停止视频";
    stopRecClock();$("meetingHint").textContent=meetingFailure.message+(s.failureBeforeVideoStop?"；"+s.failureBeforeVideoStop.message:"");
    $("meetingQueue").textContent="视频停止未确认；原录制仍可请求停止";
    meetingSay(meetingFailure.message);
  }
  function continueMeetingVideoStop(s){
    if(meetingContinuous!==s||meetingVideoStopUnconfirmed(s)||meetingEnding)return;
    const next=s.videoStopContinue;s.videoStopContinue=null;
    if(next)next();
  }
  function meetingVideoStopCloseSafe(){
    var s=meetingContinuous;
    // Only the native stop may be outstanding: this page's own capture has settled
    // without a save failure, or was restored without one. A lost session never waits here.
    return !!(s&&meetingVideoStopUnconfirmed(s)&&(s.videoOnly||s.pageSettled));
  }
  function clearMeetingVideoRetry(){
    // The button returns to the legacy save retry: visible only while that failure is
    // outstanding. A settled video stop leaves no retry control behind. (typeof guards:
    // callers sliced out of this script do not carry its variable declarations.)
    var legacy=(typeof pendingMeetingSegment!=="undefined"&&pendingMeetingSegment&&pendingMeetingSegment.failed)
      ||(typeof meetingCapture!=="undefined"&&meetingCapture&&meetingCapture.failed);
    $("meetingRetry").textContent="重试保存 / 继续录制";
    $("meetingRetry").hidden=!legacy;
  }
  function makeVideoOnlyCapture(s){
    // After disconnect or a window reopen there is no PCM graph to drain. The next
    // explicit stop still needs the original capture ID and a settled promise.
    s.done=new Promise(function(resolve,reject){s.resolve=resolve;s.reject=reject});s.done.catch(function(){});
    const stop=()=>stopMeetingVideo(s).then(function(){
      if(s.videoStopError){s.reject(s.videoStopError);throw s.videoStopError}
      s.resolve({completion:{outcome:"complete"},code:"ok"});
    });
    s.capture={stop:stop,abort:stop,destroy(){},handleStatus(){}};
    s.videoOnly=true;
  }
  function continuousMeetingRequest(message){
    var route={"voice.stt.start":"/api/stt/start","voice.stt.chunk":"/api/stt/chunk","voice.stt.end":"/api/stt/end","voice.stt.abort":"/api/stt/abort"}[message.type];
    if(!route)return Promise.reject(new Error("连续录制消息无效"));
    var body=Object.assign({},message);delete body.type;
    return meetingPost(route,body);
  }
  function continuousMeetingLost(s,e){
    if(meetingContinuous!==s || s.lost)return;
    meetingAssistant?.stopped();
    s.lost=true;meetingFailure=e;stopRecClock();s.capture&&s.capture.destroy();s.reject(e);
    function finishLost(){
      if(meetingContinuous!==s)return;
      if(meetingVideoStopUnconfirmed(s)){
        makeVideoOnlyCapture(s);retainMeetingVideoStop(s,finishLost);return;
      }
      meetingFailure=s.videoError||meetingFailure;
      meetingWindowRecording(false);
      meetingContinuous=null;meetingId="";setRecordingUi(false);meetingControls(meetingWorkBusy);clearMeetingVideoRetry();
      $("meetingCancel").hidden=true;$("meetingHint").textContent=s.started?"采集已停止；服务端未确认范围不属于完整转写":"录制未开始";meetingProblem(meetingFailure);
      if(lastMeetingId===s.owner)loadRecordingFiles(s.owner);
    }
    if(s.mode==="video"){
      // A lost page connection says nothing about ScreenCaptureKit. Keep the original
      // stop request and its owner until the native stream confirms otherwise. This also
      // covers preparation: choose already reserved the native selection, and the browser
      // path already owns its tracks, mix and lock before the PCM controller exists. Only
      // the same stop releases them; a session that never reached start confirms at once.
      meetingWindowRecording(true);beginMeetingVideoStop(s).then(finishLost);
    } else finishLost();
  }
  var meetingSseGrace=null, MEETING_SSE_RECONNECT_GRACE_MS=8000;
  function noteMeetingSseOpen(){
    if(meetingSseGrace){clearTimeout(meetingSseGrace);meetingSseGrace=null}
  }
  function noteMeetingSseError(){
    if(meetingSseGrace)return;
    meetingSseGrace=setTimeout(function(){
      meetingSseGrace=null;
      var owner=meetingContinuous;
      if(owner)continuousMeetingLost(owner,new Error("连接中断，采集已停止；请重连查看已存原稿，并重新显式开始"));
    }, MEETING_SSE_RECONNECT_GRACE_MS);
  }
  function explainMeetingStartBlocked(){
    var reason=meetingEnding?"会议正在结束，请稍候再开始":meetingWorkBusy?"请等待当前会议操作完成":meetingContinuous?"连续采集仍在进行，请先结束或等待排空":meetingId?"会议正在录制，请先结束当前录制":"";
    if(!reason)return false;
    meetingSay(reason);$("meetingHint").textContent=reason;return true;
  }
  async function releaseServerRecording(s, epoch){
    var abortEpoch=Number.isSafeInteger(epoch)?epoch:s.epoch;
    if(s.sid && Number.isSafeInteger(abortEpoch)){
      try{await meetingPost("/api/stt/abort",{v:1,queue_contract:1,sessionId:s.sid,capture_epoch:abortEpoch})}catch(e){}
    }
    try{await meetingPost("/api/meeting/end",{id:s.owner})}catch(e){}
    if(meetingContinuous===s && !s.lost)continuousMeetingLost(s,new Error("连续录制已中断，已结束服务端录制"));
  }
  function syncContinuousMeeting(s){
    if(s.syncing)return s.syncing;
    s.syncing=Promise.resolve().then(async function(){
      do{
        // A refresh that began before this page's last save is older than the form.
        var target=s.wanted,rev=meetingReferenceRev,seq=++meetingReadIssued,d=await meetingRequest("/api/meeting?id="+encodeURIComponent(s.owner)),m=d.meeting;
        if(meetingContinuous!==s || s.lost || meetingId!==s.owner)return;
        if(!m || m.id!==s.owner || m.capture_epoch!==s.epoch)throw new Error("原稿读取回执不匹配");
        (m.original_transcript||[]).forEach(function(line){if(line.segment_id && !s.seen.has(line.segment_id)){s.seen.add(line.segment_id);appendMeetingLive(line.text,line.speaker||"",line.t0)}});
        meetingAssistant?.update((m.original_transcript||[]).length);
        applyMeetingMaterials(m,rev,seq);s.synced=target;
      }while(meetingContinuous===s && !s.lost && s.synced<s.wanted);
    }).finally(function(){s.syncing=null});return s.syncing;
  }
  function continuousMeetingStatus(s,status){
    if(meetingContinuous!==s || s.lost)return;
    s.wanted=Math.max(s.wanted,status.committed_end||0);
    var backlog=Math.max(0,(status.server_received_end-status.committed_end)/16000);
    $("meetingQueue").textContent=(s.active?"采集中":"已停采，正在排空")+(status.inflight_segment!==null?" · 识别第"+(status.inflight_segment+1)+"段":"")+" · 积压 "+backlog.toFixed(1)+" 秒 · 已处理到 "+(status.processed_end/16000).toFixed(1)+" 秒 · 原稿 "+status.saved_text_segments+" 段已保存"+(status.eta_seconds===null?" · 预计延迟未知":" · 若现在停止，预计约 "+Math.ceil(status.eta_seconds)+" 秒排空")+(status.high_water?" · 接近积压上限":"")+(status.stop_reason && status.stop_reason!=="user_stop"?" · 提前停采："+CMsparkMeetingPcm.meetingCaptureStopLabel(status.stop_reason):"");
    if(s.synced<s.wanted)syncContinuousMeeting(s).catch(function(e){if(meetingContinuous===s)meetingProblem(e)});
  }
  async function beginContinuousMeeting(){
    if(explainMeetingStartBlocked())return;
    if(!meetingAck || !voiceAck){requestMeetingConsent(beginContinuousMeeting);return}
    if(!lastMeetingId){showMeetingDesk(true);meetingSay("请先点击新会议或选择历史会议，再开始连续录制");return}
    try{meetingAssistant?.beforeStart()}catch(e){meetingProblem(e);return}
    var mode=$("meetingRecordingMode").value||"audio",source=mode==="video"?$("meetingVideoSource").value||"monitor":null;
    if(mode==="video"){
      var nativeVideo=!!window.webkit?.messageHandlers?.meetingVideo;
      if(source!=="monitor"&&source!=="window"&&!(source==="browser"&&!nativeVideo)){meetingSay("不支持的会议画面来源");return}
    }
    var s={owner:lastMeetingId,mode:mode,source:source,surface:null,sid:crypto.randomUUID(),epoch:null,started:false,active:false,lost:false,capture:null,wanted:0,synced:-1,syncing:null,seen:new Set(),resolve:null,reject:null};
    s.done=new Promise(function(resolve,reject){s.resolve=resolve;s.reject=reject});s.done.catch(function(){});
    meetingContinuous=s;meetingFailure=null;meetingViewRev++;showMeetingDesk(true);meetingControls(true);meetingSay("");$("meetingCancel").hidden=false;$("meetingHint").textContent="正在准备连续录制…";
    try{
      if(summonerVoice)summonerVoice.cancel();
      if(s.mode==="video"){
        $("meetingHint").textContent="请在系统选择器中选择"+meetingVideoSourceLabel(s.source)+"；需要系统授权";
        await videoCommand(s,"choose");
        if(meetingContinuous!==s || s.lost)return;
      }
      document.querySelectorAll("#meetingRecordings audio,#meetingRecordings video").forEach(function(player){player.pause()});
      var ready=await loadVoiceSettings(s.sid);
      if(meetingContinuous!==s || s.lost)return;
      if(!ready)throw new Error("会议服务尚未就绪，请稍后再次开始录制");
      var loaded=await meetingRequest("/api/meeting?id="+encodeURIComponent(s.owner));
      if(meetingContinuous!==s || s.lost)return;
      if(loaded.meeting&&loaded.meeting.privacy&&loaded.meeting.privacy.audio_retained)throw new Error("连续录制暂不支持保留原始音频；现有选择未改变");
      var started=await meetingPost("/api/meeting/start",{v:1,id:s.owner,queue_contract:1,capture_id:s.sid,expected_capture_epoch:loaded.meeting&&loaded.meeting.capture_epoch||0,...(voiceSettings.sttEngine==="browser"?{live_asr:"local"}:{}),privacy_ack_v1:true,privacy_ack_v2:true,audio_retained:false,...(s.mode==="transcript"?{}:{save_recording:true}),...(s.desktop?{save_video:true}:{})});
      var status=started.continuous_capture;
      if(meetingContinuous!==s || s.lost){await releaseServerRecording(s, status && status.capture_epoch);return}
      if(started.type!=="meeting.started" || !started.meeting || started.meeting.id!==s.owner || !status || status.capture_id!==s.sid || status.meeting_id!==s.owner || status.queue_contract!==1){
        try{await meetingPost("/api/meeting/end",{id:s.owner})}catch(endError){}
        throw new Error("连续开始回执不匹配");
      }
      s.epoch=status.capture_epoch;meetingId=s.owner;lastMeetingId=s.owner;
      (started.meeting.original_transcript||[]).forEach(function(line){if(line.segment_id)s.seen.add(line.segment_id)});
      s.capture=CMsparkMeetingPcm.createMeetingContinuousCapture({meetingId:s.owner,captureId:s.sid,epoch:s.epoch,engine:voiceSettings.sttEngine==="system"?"system":undefined,modelId:voiceSettings.localModelId||"medium",lang:$("meetingLanguage").value || "system",request:continuousMeetingRequest,
        acquireAudio:s.mode==="video"?function(){return acquireMeetingVideoAudio(s)}:undefined,
        onStart:function(){if(meetingContinuous!==s)return;s.started=true;s.active=true;meetingAssistant?.started(s.owner,s.epoch);meetingAssistant?.update(s.seen.size);setRecordingUi(true);meetingWindowRecording(true);$("meetingRec").disabled=false;$("meetingMinutesBtn").disabled=false;startRecClock();$("meetingHint").textContent="持续采集中"+(s.mode==="video"&&s.surface?" · 实际来源："+meetingVideoSourceLabel(s.surface):"")},
        onStopped:function(){if(meetingContinuous!==s)return;meetingAssistant?.stopped();if(s.mode!=="video")meetingWindowRecording(false);if(s.mode==="video")stopMeetingVideo(s);s.active=false;stopRecClock();$("meetingRec").disabled=true;$("meetingHint").textContent="已停止采集，正在排空此前音频"},
        onStatus:function(value){continuousMeetingStatus(s,value)},
        // A failed drain keeps its own reason; an unconfirmed video stop is reported beside it.
        onError:function(code){continuousMeetingLost(s,s.videoError&&s.videoError!==s.videoStopError?s.videoError:new Error(CMsparkMeetingPcm.meetingCaptureErrorMessage(code)))},
        onEnd:function(value){
          if(meetingContinuous!==s)return;meetingAssistant?.stopped();s.active=false;
          if(s.mode!=="video")meetingWindowRecording(false);
          stopRecClock();s.wanted=Math.max(s.wanted,value.committed_end||0);
          Promise.all([syncContinuousMeeting(s),s.mode==="video"?stopMeetingVideo(s):null]).then(function(){
            if(meetingContinuous!==s)return;
            s.endValue=value;s.pageSettled=value.code!=="save_failed";
            loadRecordingFiles(s.owner);
            s.resolve(value);
            finishStoppedMeeting(s);
          }).catch(function(e){continuousMeetingLost(s,e)});
        }});
      await s.capture.start();
    }catch(e){continuousMeetingLost(s,e)}
  }
  function finishStoppedMeeting(s){
    var value=s.endValue;
    if(!value.completion || value.completion.outcome!=="complete")meetingFailure=new Error("录制提前停止或取消；未处理范围不属于完整转写");
    if(value.code==="save_failed")meetingFailure=new Error("录制文件或转写未能保存，请检查本机磁盘空间");
    // An unconfirmed stop is not an outcome of the capture; it is reported separately.
    if(s.videoError && s.videoError!==s.videoStopError)meetingFailure=s.videoError;
    if(meetingEnding)return;
    if(meetingVideoStopUnconfirmed(s)){retainMeetingVideoStop(s,function(){finishStoppedMeeting(s)});return}
    meetingContinuous=null;meetingId="";setRecordingUi(false);meetingControls(meetingWorkBusy);clearMeetingVideoRetry();
    if(s.mode==="video")meetingWindowRecording(false);
    $("meetingCancel").hidden=true;$("meetingQueue").textContent=value.completion&&value.completion.outcome==="complete"?"已保存全部采集前缀":"已保存部分前缀；未处理范围已取消或录制提前停止";
    $("meetingHint").textContent=meetingFailure?meetingFailure.message:"录制已结束，转写已保存";meetingSay(meetingFailure?meetingFailure.message:"录制已结束，转写已保存");loadMeetingHistory();
  }
  async function startMeetingCapture(){
    if(explainMeetingStartBlocked())return;
    if(!meetingAck || !voiceAck){requestMeetingConsent(startMeetingCapture);return}
    if(!lastMeetingId){await createNewMeeting();if(!lastMeetingId)return}
    return beginContinuousMeeting();
  }
  function requestMeetingConsent(resume){
    meetingConsentResume=resume;$("meetingVoiceSection").hidden=voiceAck;$("meetingPrivacy").hidden=false;
  }
  $("meetingOpen").onclick=function(){showMeetingDesk(true)};
  async function createNewMeeting(){
    if(meetingWorkBusy || meetingContinuous)return;
    var viewRev=++meetingViewRev;
    meetingWorkBusy=true;meetingControls(true);
    try{
      await prepareMeetingSwitch();
      if(viewRev!==meetingViewRev || meetingContinuous)return;
      var created=await meetingPost("/api/meeting/create",{title:"新会议"});
      if(viewRev!==meetingViewRev || meetingContinuous || meetingId)return;
      if(!created.meeting || typeof created.meeting.id!=="string" || created.meeting.id.indexOf("mtg_")!==0)throw new Error("新会议创建回执不匹配");
      // A new meeting has an empty reference; the form starts as that known empty state.
      lastMeetingId=created.meeting.id;meetingReferenceMeeting=lastMeetingId;meetingReferenceNotesBase=meetingReferenceNameBase="";meetingReferenceNotesEdited=meetingReferenceNameEdited=false;meetingAssistant?.selectMeeting(lastMeetingId);meetingHasMinutes=false;meetingMinutesServerFresh=false;meetingMaterialDirty=false;syncMinutesFresh();loadRecordingFiles(null);meetingReferenceName="";meetingFailure=null;pendingMeetingSegment=null;
      $("meetingReferenceName").textContent="";$("meetingReferenceNotes").value="";paintTranscript([]);
      $("meetingMinutes").hidden=true;$("meetingEvidence").hidden=true;$("meetingOriginal").hidden=true;$("meetingRetry").hidden=true;
      setRecordingUi(false);$("meetingQueue").textContent="";$("meetingSourceRange").textContent="";$("meetingProgress").hidden=true;meetingSay("新会议已创建：可开始录制或导入材料");loadMeetingHistory();
    }catch(e){meetingProblem(e)}finally{meetingWorkBusy=false;meetingControls(false)}
  }
  $("meetingNew").onclick=createNewMeeting;
  async function prepareMeetingSwitch(closing){
    // A recording import, or a reference file, that fails from here on failed while this switch was waiting.
    var failedBefore=meetingRecordingFailure,fileFailedBefore=meetingReferenceFailure;
    await endMeetingCapture(closing);
    // Only an edited field is written back, and only that field. A form nobody edited
    // never replaces what another writer stored since this page read it, and a page
    // that could not read the stored materials never writes its untouched form over them.
    if(!closing){
      if(meetingReferenceEdited())await saveMeetingReference(meetingReferenceMeeting||await ensureMeeting());
      return;
    }
    // A close unloads the page once it answers true, so nothing typed may be unstored by
    // then. The note stays editable while the close waits: a draft typed while a save is in
    // flight is written by the next round. A form still edited after the last round, or a
    // save that fails, keeps the window open with the reason visible instead of unloading it.
    // A reference file accepted at any point of the close, before it or while it waits, is
    // waited for the same way: the close answers only once the file is parsed and both of
    // its fields are confirmed stored. A file that fails is the close's failure, so the
    // reason stays visible and the imported text stays in the form to be saved again. That
    // holds whichever reply comes first: a close that is waiting for a save when the file
    // fails is refused the same way as one that is found waiting for the file, instead of
    // being granted because the file is no longer in flight. The failure belongs to the
    // closes that began before it; one asked afterwards, with the reason already seen, is
    // not refused for it again, and a file accepted afterwards answers for itself.
    // A recording import is not waited for, in either order. One still transcribing cancels
    // the close at once, and so does one that failed since the close began: the page then
    // stays up with that failure, instead of unloading it unseen.
    for(var round=0;meetingReferenceEdited()||meetingReferenceImport||meetingReferenceFailure&&meetingReferenceFailure!==fileFailedBefore||meetingRecordingImport||meetingRecordingFailure!==failedBefore;round++){
      if(meetingRecordingFailure!==failedBefore)throw meetingRecordingFailure;
      if(meetingRecordingImport){var busy=new Error("录音仍在导入，已取消关闭；请等待导入完成后再关闭窗口");$("meetingHint").textContent=busy.message;throw busy}
      if(meetingReferenceFailure&&meetingReferenceFailure!==fileFailedBefore)throw meetingReferenceFailure;
      if(round>=MEETING_CLOSE_SAVE_ROUNDS)throw new Error(meetingReferenceImport?"参考笔记仍在导入，已取消关闭；请等待导入完成后再关闭窗口":"参考笔记仍在修改，已取消关闭；请停止输入后再关闭窗口");
      // Wait for an accepted file, or save the edited note. A file waited for here ends the
      // loop once it is stored; once it has failed, the head of the next round above refuses
      // the close with its reason, the same as a file that failed while a save was waited for.
      if(meetingReferenceImport)await meetingReferenceImport;
      else await saveMeetingReference(meetingReferenceMeeting||await ensureMeeting());
    }
    // Text arriving between that check and the unload would be lost with no save after it,
    // so from here the note takes no further input, and no file is imported on either entry.
    // The stop controls keep their own state: a close that left its video stop unconfirmed
    // leaves that capture retryable.
    meetingClosing=true;$("meetingReferenceNotes").disabled=true;$("meetingReferenceImport").disabled=true;$("meetingAudioImport").disabled=true;
  }
  function meetingSay(text){$("meetingWorkflowStatus").textContent=text||"";setStatus(text)}
  function meetingProblem(e){meetingSay(e&&e.message||String(e)||"会议操作失败")}
  function meetingChecked(d){
    if(!d || d.error || d.type==="error" || d.type==="meeting.error" || d.type==="voice.stt.error"){
      var e=new Error(d&&(d.message||d.error)||"会议服务未返回结果");e.code=d&&(d.code||d.error_code);throw e;
    }
    return d;
  }
  // Per-route client deadlines (ms). /api/meeting/minutes waits a little longer than the
  // companion's own minutes budget (180s; a 2-minute meeting at reasoning=high measured 89.6s),
  // so the server's explicit llm_timeout / llm_unavailable reply wins over a generic client
  // abort. Still bounded — never an unbounded wait. Other routes keep their deadlines.
  function meetingRequest(path,body){
    var controller=new AbortController(),ms=path==="/api/stt/end"&&!(body&&body.queue_contract===1)?305000:path==="/api/meeting/minutes"?190000:15000;
    if(path==="/api/meeting/live" && body?.action==="run")ms=130000;
    var timer=setTimeout(function(){controller.abort()},ms);
    var opts={signal:controller.signal};
    if(body!==undefined){opts.method="POST";opts.headers={"Content-Type":"application/json"};opts.body=JSON.stringify(body)}
    return api(path,opts).then(meetingChecked).catch(function(e){if(e.name==="AbortError")throw new Error(path==="/api/meeting/minutes"?"纪要请求超时。请改用「仅转写生成」，或减少画面材料后重试；当前稿已保留。模型 reasoning 较高时可能需要 1–3 分钟。":"请求超时，请保留当前稿并重试");throw e}).finally(function(){clearTimeout(timer)});
  }
  function meetingPost(path,body){return meetingRequest(path,body)}
  function refreshMinutesButton(disabled){
    var minutesButton=$("meetingMinutesBtn"),minutesLive=!!((typeof sttLive!=="undefined" && sttLive) || (meetingContinuous&&meetingContinuous.active));
    // Fresh minutes stay locked until transcript, notes or template actually change.
    minutesButton.disabled=disabled || meetingMinutesUpToDate();
    minutesButton.textContent=minutesLive?"结束并生成纪要":meetingMinutesUpToDate()?"纪要已是最新":meetingHasMinutes?"重新生成纪要":"生成会议纪要";
  }
  function meetingControls(disabled){
    ["meetingRecordingMode","meetingVideoSource","meetingLanguage","meetingRec","meetingIncludeVisual","meetingAudioImport","meetingReferenceImport","meetingReferenceSave","meetingHistToggle","meetingNew"].forEach(function(id){$(id).disabled=disabled});
    refreshMinutesButton(disabled);
    // From the moment a close is frozen the page takes no further note and no file, on either
    // import entry.
    $("meetingReferenceNotes").disabled=disabled||meetingClosing;$("meetingReferenceImport").disabled=disabled||meetingClosing;$("meetingAudioImport").disabled=disabled||meetingClosing;paintMeetingVideoSource();
  }
  // Whether a read of a meeting may be applied: no read of that meeting issued after it was
  // adopted. A read without a ticket, or of another meeting, is not ordered by this page.
  function meetingReadNewest(m,seq){
    if(seq===undefined)return true;
    if(m.id===meetingReadOf&&seq<meetingReadApplied)return false;
    meetingReadOf=m.id;meetingReadApplied=seq;return true;
  }
  function applyMeetingMaterials(m,rev,seq){
    // A reply to a read issued before the newest read of this meeting the page adopted is
    // older than the view it shows, transcript and minutes included, not only its reference.
    if(!meetingReadNewest(m,seq))return false;
    meetingAssistant?.selectMeeting(m.id);
    meetingHasMinutes=!!(m.minutes&&m.minutes.raw_md);meetingMinutesServerFresh=!!(m.minutes&&m.minutes.raw_md&&!m.minutes.stale);
    applyMeetingReference(m,rev,seq);
    visualAtMinutes=m.minutes?(m.minutes.include_visual!==false):($("meetingIncludeVisual").checked!==false);syncMinutesFresh();
    var original=(m.original_transcript||[]).map(function(l){return l.text||""}).join("\n");
    $("meetingOriginal").hidden=!original;$("meetingOriginalText").textContent=original;
    $("meetingSourceRange").textContent=CMsparkMeetingPcm.meetingSourceRangeLabel(m.capture_summary);
    renderMeetingEvidence(m.minutes);
    return true;
  }
  function applyMeetingReference(m,rev,seq){
    if(!meetingReadNewest(m,seq))return;
    // The reference is two independently saved fields. A field the user edited keeps the
    // edit until it is saved; every other field takes what the server holds now. A reply to
    // a read that began before this page's last save is older than the form and is not
    // applied. A form moving to another meeting leaves its unedited fields behind.
    if(rev!==undefined&&rev!==meetingReferenceRev)return;
    if(m.id!==meetingReferenceMeeting){
      if(!meetingReferenceDirty("notes")){$("meetingReferenceNotes").value="";meetingReferenceNotesEdited=false}
      if(!meetingReferenceDirty("name")){meetingReferenceName="";$("meetingReferenceName").textContent="";meetingReferenceNameEdited=false}
      meetingReferenceNotesBase=meetingReferenceNameBase=undefined;
    }
    if(typeof m.reference_notes==="string"&&!meetingReferenceDirty("notes")){$("meetingReferenceNotes").value=m.reference_notes;meetingReferenceNotesBase=m.reference_notes;meetingReferenceNotesEdited=false}
    if(typeof m.reference_name==="string"&&!meetingReferenceDirty("name")){meetingReferenceName=m.reference_name;$("meetingReferenceName").textContent=meetingReferenceName;meetingReferenceNameBase=m.reference_name;meetingReferenceNameEdited=false}
    meetingReferenceMeeting=m.id;meetingMaterialDirty=meetingReferenceEdited();
  }
  function renderMeetingEvidence(minutes){
    var box=$("meetingEvidence");box.innerHTML="";box.hidden=!minutes;
    if(!minutes)return;
    if(minutes.stale){var stale=document.createElement("p");stale.textContent="材料已修改，当前纪要待重新生成。";box.appendChild(stale)}
    function detail(title,text){if(!text)return;var d=document.createElement("details"),s=document.createElement("summary"),p=document.createElement("pre");s.textContent=title;p.textContent=text;d.appendChild(s);d.appendChild(p);box.appendChild(d)}
    detail("独立校正稿",minutes.corrected_transcript);
    detail("本次生成使用的转写",minutes.source_transcript);
    detail("修改依据",(minutes.corrections||[]).map(function(c){return c.original+" → "+c.replacement+"\n参考原句："+c.reference_excerpt+"\n依据："+c.reason}).join("\n\n"));
    detail("参考补充（不代表会议决定）",(minutes.reference_supplements||[]).map(function(c){return c.reference_excerpt+"\n"+c.reason}).join("\n\n"));
    detail("待确认冲突",(minutes.conflicts||[]).map(function(c){return "转写："+c.transcript_excerpt+"\n参考："+c.reference_excerpt+"\n"+c.reason}).join("\n\n"));
  }
  function captureFailure(s,e){
    if(s.failed)return;
    s.failed=e;meetingFailure=e;$("meetingRetry").hidden=false;meetingProblem(new Error(sttUserCopy(e.code,e.message)));
    if(meetingCapture===s){teardownStt();sttSid="";stopRecClock();$("meetingHint").textContent="转写失败，请保留当前稿并重试"}
  }
  function commitMeetingSegment(s,d){
    if(s.committed)return s.committed;
    meetingChecked(d);
    if(d.type!=="voice.stt.result" || d.sessionId!==s.sid)throw new Error("语音识别未返回匹配的最终结果");
    var text=typeof d.text==="string"?d.text.trim():"";
    if(!text){s.committed=Promise.resolve();return s.committed}
    // Paint first, persist second. Failed saves keep the visible text for recovery.
    appendMeetingLive(text,"");$("meetingPartial").textContent="";
    s.text=text;pendingMeetingSegment=s;
    s.committed=saveMeetingSegment(s);
    s.committed.catch(function(e){captureFailure(s,e)});
    return s.committed;
  }
  async function saveMeetingSegment(s){
    var reply=await meetingPost("/api/meeting/append",{id:s.owner,text:s.text,segment_id:s.sid});
    var m=reply.meeting;
    if(!m || m.id!==s.owner || !(m.original_transcript||[]).some(function(line){return line.segment_id===s.sid && line.text===s.text && line.source==="stt"}))throw new Error("原始转写保存回执不匹配，请重试保存");
    var raw=(m.original_transcript||[]).map(function(l){return l.text||""}).join("\n");
    $("meetingOriginal").hidden=!raw;$("meetingOriginalText").textContent=raw;renderMeetingEvidence(m.minutes);
    if(m.minutes){meetingMaterialDirty=true;syncMinutesFresh();} // new transcript material: saved minutes no longer match
    if(pendingMeetingSegment===s)pendingMeetingSegment=null;
  }
  $("meetingRetry").onclick=async function(){
    if(meetingVideoStopUnconfirmed(meetingContinuous)){endMeetingCapture().catch(function(){});return}
    if(meetingWorkBusy || meetingEnding)return;meetingWorkBusy=true;meetingControls(true);
    try{
      var s=pendingMeetingSegment;
      if(s){await saveMeetingSegment(s);s.failed=null;s.committed=Promise.resolve()}
      if(meetingCapture){await meetingCapture.queue.catch(function(){});await meetingPost("/api/stt/abort",{sessionId:meetingCapture.sid}).catch(function(){});meetingCapture=null}
      meetingFailure=null;$("meetingRetry").hidden=true;
      if(s){await endMeetingCapture();$("meetingHint").textContent="末段转写已恢复";meetingSay("末段转写已核对保存，可重新生成纪要")}
      else if(meetingId){startStt();startRecClock();meetingSay("正在重试录制；已保存转写保留")}
    }catch(e){meetingProblem(e)}finally{meetingWorkBusy=false;meetingControls(false)}
  };
  function meetingSttEvent(d){
    if(meetingContinuous && d.queue_contract===1){meetingContinuous.capture&&meetingContinuous.capture.handleStatus(d);return}
    var s=meetingCapture;if(!s || d.sessionId!==s.sid)return;
    if(d.type==="voice.stt.partial"){$("meetingPartial").textContent=d.text||"";return}
    if(d.type==="voice.stt.error"){captureFailure(s,{code:d.code,message:d.message||d.error});return}
    if(d.type==="voice.stt.result"){
      try{commitMeetingSegment(s,d).catch(function(){})}catch(e){captureFailure(s,e)}
    }
  }
  function queueMeetingPcm(s,bytes){
    var seq=s.seq++,data=uint8ToB64(bytes);
    s.queue=s.queue.then(function(){if(s.failed)throw s.failed;return meetingPost("/api/stt/chunk",{sessionId:s.sid,seq:seq,data:data})});
    s.queue.catch(function(e){captureFailure(s,e)});
  }
  function flushStt(force){
    var s=meetingCapture;if(!s || !sttSid)return;
    var min=force?1:STT_FLUSH;
    while(sttBuf.length>=min){
      var n=Math.min(STT_CHUNK,sttBuf.length);
      queueMeetingPcm(s,new Uint8Array(sttBuf.subarray(0,n)));
      sttSeq=s.seq;sttBuf=new Uint8Array(sttBuf.subarray(n));
    }
  }
  function stopStt(abort){
    var continuous=meetingContinuous;
    if(continuous){if(!continuous.capture){continuousMeetingLost(continuous,new Error("开始已取消"));return Promise.resolve()}return Promise.resolve(abort?continuous.capture.abort():continuous.capture.stop()).then(function(){return continuous.done})}
    var s=meetingCapture;if(!s)return Promise.resolve();
    if(s.finishing)return s.finishing;
    if(!abort)flushStt(true);
    teardownStt();sttSid="";
    if(!abort && !meetingEnding)$("meetingHint").textContent="分段识别中，麦克风暂时暂停";
    s.finishing=s.queue.then(function(){
      if(abort || s.failed)return meetingPost("/api/stt/abort",{sessionId:s.sid}).then(function(){throw s.failed||new Error("已取消转写")});
      return meetingPost("/api/stt/end",{sessionId:s.sid,totalSeq:s.seq}).then(function(d){return commitMeetingSegment(s,d)});
    }).then(function(){if(s.failed)throw s.failed}).catch(function(e){captureFailure(s,e);return meetingPost("/api/stt/abort",{sessionId:s.sid}).catch(function(){}).then(function(){throw e})}).finally(function(){
      if(meetingCapture===s)meetingCapture=null;
      // Legacy import never starts a live recording automatically.
    });
    s.finishing.catch(function(){});
    return s.finishing;
  }
  function startStt(){return beginContinuousMeeting()}
  function endMeetingCapture(closing){
    if(meetingEnding)return meetingEnding;
    if(!meetingId)return Promise.resolve();
    var id=meetingId,pending=meetingContinuous,deferred=false,session=null;stopRecClock();meetingControls(true);
    $("meetingHint").textContent="正在保存最后一段…";
    // Assign before stopping: final callbacks must not start another capture window.
    meetingEnding=Promise.resolve().then(async function(){
      if(pending&&pending.lost&&pending.videoStop)await pending.videoStop;
      if(pending&&pending.lost&&meetingContinuous!==pending)throw meetingFailure||new Error("原录制已结束");
      if(pending&&meetingContinuous===pending&&pending.mode==="video")await beginMeetingVideoStop(pending);
      // A lost or restored session has no page capture left to drain.
      if(closing&&pending&&meetingContinuous===pending&&(pending.lost||pending.videoOnly))return null;
      return stopStt(false)
    }).then(async function(){
      var current=meetingContinuous;session=current;
      // A lost connection already ended this page's capture without ending the meeting.
      // Closing then waits for nothing on the server, whether or not the video confirmed.
      if(closing&&current&&current.lost)return null;
      // Closing may leave only the native video stop unconfirmed. The recorder keeps that
      // capture and the next page offers the same stop, so the meeting itself can end.
      if(closing&&meetingVideoStopCloseSafe())deferred=true;
      else if(current&&meetingVideoStopUnconfirmed(current))throw current.videoStopError;
      else if(meetingFailure)throw meetingFailure;
      // One end per recording. The server would accept a second one and reset a meeting
      // that is already finished, so the session remembers that its meeting is ended: by a
      // close on this page that deferred its video stop, or by an earlier page or its unload
      // when the read this page started with says so. That read is awaited first, within its
      // own deadline, so its answer is known before an end is sent.
      if(current&&current.materialsRead)await current.materialsRead;
      if(current&&current.lost)return null;
      if(current&&current.meetingEnded)return {meeting:{id:id}};
      return meetingPost("/api/meeting/end",{id:id});
    }).then(function(d){
      if(!d)return;
      if(!d.meeting || d.meeting.id!==id)throw new Error("结束会议回执不匹配");
      if(deferred&&session)session.meetingEnded=true;
      lastMeetingId=id;if(!deferred)meetingId="";setRecordingUi(false);
      $("meetingHint").textContent="已结束 · 可生成纪要";meetingSay("录制已结束，转写已保存");loadMeetingHistory();
    }).catch(function(e){
      var s=meetingContinuous;
      if(s&&!meetingVideoStopUnconfirmed(s)){meetingId="";meetingWindowRecording(false)}
      // An unconfirmed stop is reported by retainMeetingVideoStop, which keeps the
      // failure this page already had beside it instead of replacing it.
      else if(s)meetingFailure=meetingFailure||e;
      meetingProblem(meetingFailure||e);throw e;
    }).finally(function(){
      var s=meetingContinuous;meetingEnding=null;
      if(s&&meetingVideoStopUnconfirmed(s)){retainMeetingVideoStop(s,function(){endMeetingCapture().catch(function(){})});meetingControls(meetingWorkBusy);return}
      if(s){meetingContinuous=null;meetingId="";setRecordingUi(false);clearMeetingVideoRetry();if(s.mode==="video")meetingWindowRecording(false)}
      $("meetingCancel").hidden=true;meetingControls(meetingWorkBusy);
      if(s)$("meetingHint").textContent=meetingFailure?meetingFailure.message:"已结束 · 可生成纪要";
    });
    meetingEnding.catch(function(){});return meetingEnding;
  }
  async function ensureMeeting(){
    var id=meetingId||lastMeetingId;if(id)return id;
    var d=await meetingPost("/api/meeting/create",{title:"导入会议"});
    if(!d.meeting || !d.meeting.id)throw new Error("创建会议失败");
    // A meeting created here starts with an empty reference; the form belongs to it.
    lastMeetingId=d.meeting.id;meetingReferenceMeeting=lastMeetingId;meetingReferenceNotesBase=meetingReferenceNameBase="";setRecordingUi(false);return lastMeetingId;
  }
  function saveMeetingReference(id){
    // One save at a time: this one is sent once every save requested before it has had its
    // reply applied. What is edited is read when it runs, not when it was requested.
    var run=meetingReferenceSaveChain.then(function(){return saveMeetingReferenceNow(id)});
    meetingReferenceSaveChain=run.catch(function(){});
    return run;
  }
  async function saveMeetingReferenceNow(id){
    // Each field is saved alone and only when it was edited. Sending both would write the
    // page's copy of an unedited field over what another writer stored since it was read,
    // and an empty file name this page never read over the stored one.
    var notes=$("meetingReferenceNotes").value,name=meetingReferenceName,sendNotes=meetingReferenceDirty("notes"),sendName=meetingReferenceDirty("name");
    if(!sendNotes&&!sendName)return null;
    if(sendNotes&&notes.length>100000)throw new Error("参考笔记不能超过 100000 字符");
    var d=await meetingPost("/api/meeting/reference",Object.assign({id:id,reference_partial:true},sendNotes?{reference_notes:notes}:{},sendName?{reference_name:name}:{})),m=d.meeting;
    if(!m||m.id!==id)throw new Error("参考笔记保存回执不匹配");
    // Each field this page sent must be confirmed as saved. A field it did not send is
    // this page's stored value when the reply carries it, and unknown when it does not;
    // an edit made while the request was in flight is kept instead.
    if(sendNotes&&m.reference_notes!==notes||sendName&&m.reference_name!==name)throw new Error("参考笔记保存回执不匹配");
    meetingReferenceRev++;meetingReferenceMeeting=id;
    if(sendNotes){meetingReferenceNotesBase=notes;if($("meetingReferenceNotes").value===notes)meetingReferenceNotesEdited=false}
    if(sendName){meetingReferenceNameBase=name;if(meetingReferenceName===name)meetingReferenceNameEdited=false}
    if(!sendNotes&&typeof m.reference_notes==="string"&&!meetingReferenceDirty("notes")){$("meetingReferenceNotes").value=m.reference_notes;meetingReferenceNotesBase=m.reference_notes}
    if(!sendName&&typeof m.reference_name==="string"&&!meetingReferenceDirty("name")){meetingReferenceName=m.reference_name;$("meetingReferenceName").textContent=meetingReferenceName;meetingReferenceNameBase=m.reference_name}
    renderMeetingEvidence(m.minutes);return m;
  }
  function confirmMeetingMinutes(prepared, replacesEdited){
    if(prepared.type!=="meeting.minutes_prepared" || !prepared.consent_token || !prepared.target || !prepared.material)throw new Error("纪要确认回执无效");
    var target=prepared.target,material=prepared.material;
    if(!replacesEdited && meetingAssistant?.useRecordingScope(prepared.recording_scope))return true;
    var sheet=$("meetingMinutesConfirm"),cancel=$("meetingMinutesCancel"),send=$("meetingMinutesSend");
    $("meetingMinutesDestination").textContent=(target.profile_name?target.profile_name+" · ":"")+target.model_name+" · "+target.base_url;
    var visual="";
    if(material.visual_frames!==undefined || material.visual_chars!==undefined || material.visual_sources!==undefined){
      if(!Number.isSafeInteger(material.visual_frames) || material.visual_frames<1 || !Number.isSafeInteger(material.visual_chars) || material.visual_chars<1 ||
          !Array.isArray(material.visual_sources) || material.visual_sources.length!==material.visual_frames)throw new Error("无法核对纪要画面材料");
      visual="、"+material.visual_frames+" 张画面的识别文字、说明及不确定项（含来源共 "+material.visual_chars+" 字）";
    }
    $("meetingMinutesMaterial").textContent="将发送转写 "+material.transcript_chars+" 字"+(material.reference_chars?"、参考笔记 "+material.reference_chars+" 字"+(material.reference_name?"（"+material.reference_name+"）":""):"")+visual;
    if(material.selected?.length)$("meetingMinutesMaterial").textContent+="，以及所选资料："+material.selected.map(function(i){return i.name}).join("、");
    if(replacesEdited)$("meetingMinutesMaterial").textContent+="。生成成功后会替换已校订的纪要正文。";
    sheet.hidden=false;
    // The sheet is absolutely positioned inside the scrolling desk; a scrolled-down desk
    // would leave the confirmation out of view. Bring it back to the top so it is visible.
    $("meetingDesk").scrollTop=0;
    return new Promise(function(resolve){
      function finish(confirmed){
        sheet.hidden=true;send.onclick=null;cancel.onclick=null;cancelMeetingMinutesConfirmation=null;resolve(confirmed);
      }
      send.onclick=function(){finish(true)};
      cancelMeetingMinutesConfirmation=cancel.onclick=function(){finish(false)};
      cancel.focus();
    });
  }
  function showMeetingMinutesResult(meeting,minutes){
    var md=minutes&&(minutes.raw_md||minutes.md);
    if(typeof md!=="string" || !md.trim())throw new Error("纪要生成失败：未返回正文");
    displayMeetingMinutes(md,meeting&&meeting.title,minutes.generated_at,meeting&&meeting.original_transcript);renderMeetingEvidence(minutes);
    meetingHasMinutes=true;meetingMinutesServerFresh=!minutes.stale;meetingMaterialDirty=false;visualAtMinutes=minutes.include_visual!==false;
    syncMinutesFresh();$("meetingHint").textContent="AI 纪要草稿";
  }
  function showSavedMeetingMinutes(meeting,id,includeVisual){
    var minutes=meeting&&meeting.minutes;
    if(!meeting || meeting.id!==id || meeting.status!=="done" || !minutes || minutes.stale!==false ||
       !minutes.raw_md || minutes.template_sha256 || (minutes.include_visual!==false)!==includeVisual)return false;
    showMeetingMinutesResult(meeting,minutes);meetingSay("已读取已保存的纪要");return true;
  }
  async function requestMeetingMinutes(){
    if(meetingWorkBusy)return;
    if(!meetingAck || !voiceAck){requestMeetingConsent(requestMeetingMinutes);return}
    meetingWorkBusy=true;meetingControls(true);
    try{
      await endMeetingCapture();
      var id=lastMeetingId;if(!id)throw new Error("请先录制或导入录音");
      var includeVisual=$("meetingIncludeVisual").checked!==false;
      // Only an edited field is saved before generating, alone. A form nobody edited is
      // never written back: the meeting is read as it is now, which is also what the
      // minutes are generated from. A page that still cannot read the stored materials is
      // told to reopen the meeting instead of generating from an empty reference.
      var saved=await saveMeetingReference(id);
      if(!saved){
        // This read is newer than the one the page started with: a reply to that one which
        // is still on its way must not replace what the minutes are about to be made from.
        var seq=++meetingReadIssued;
        var m=await meetingRequest("/api/meeting?id="+encodeURIComponent(id)).then(function(d){return d&&d.meeting}).catch(function(e){
          throw meetingReferenceKnown()?e:new Error("本页尚未读取该会议的参考材料；请在历史列表重新打开该会议后再生成纪要")
        });
        if(!m||m.id!==id)throw new Error("会议读取回执不匹配");
        if(!meetingReferenceKnown()&&(typeof m.reference_notes!=="string"||typeof m.reference_name!=="string"))throw new Error("本页尚未读取该会议的参考材料；请在历史列表重新打开该会议后再生成纪要");
        applyMeetingReference(m,undefined,seq);saved=m;
      }
      if(showSavedMeetingMinutes(saved,id,includeVisual))return;
      var revision=saved.minutes&&saved.minutes.edited_at?{expected_revision:saved.minutes.revision}:{};
      var prepared=await meetingPost("/api/meeting/minutes/prepare",{id:id,privacy_ack_v1:true,include_visual:includeVisual,...revision});
      if(!await confirmMeetingMinutes(prepared,!!revision.expected_revision)){meetingSay("已取消发送会议材料");$("meetingHint").textContent="会议材料已保存";return}
      if(typeof saved.reference_notes==="string"&&$("meetingReferenceNotes").value!==saved.reference_notes||typeof saved.reference_name==="string"&&meetingReferenceName!==saved.reference_name)throw new Error("参考笔记已修改，请重新核对并确认");
      if(($("meetingIncludeVisual").checked!==false)!==includeVisual)throw new Error("画面材料选择已变化，请重新核对并确认");
      // High reasoning models legitimately take 1–3 minutes; say so instead of looking stuck.
      // No automatic resubmission: the user decides whether to retry.
      meetingSay("正在生成纪要，可能需要 1–3 分钟…");$("meetingHint").textContent="正在生成纪要，可能需要 1–3 分钟…";
      var d;
      try{
        d=await meetingPost("/api/meeting/minutes",{id:id,privacy_ack_v1:true,include_visual:includeVisual,consent_token:prepared.consent_token,
          ...revision,...(prepared.material.selected?.length?{selected_confirmed:prepared.material.selected.length}:{}),...(prepared.material.visual_frames!==undefined?{visual_frames_confirmed:prepared.material.visual_frames}:{})});
      }catch(e){
        if(e.code)throw e;
        // A dropped reply can follow a successful write. Reconcile from local storage without submitting again.
        var latest=await meetingRequest("/api/meeting?id="+encodeURIComponent(id)).catch(function(){return null});
        if(showSavedMeetingMinutes(latest&&latest.meeting,id,includeVisual))return;
        meetingSay("未收到生成结果。再次点击将先检查已保存的纪要。");$("meetingHint").textContent=$("meetingWorkflowStatus").textContent;return;
      }
      showMeetingMinutesResult(d.meeting,d.minutes);
      meetingSay(d.minutes.stale?"材料已变化，请重新生成纪要":"AI 纪要草稿已生成，请核对");
    }catch(e){meetingProblem(e);$("meetingHint").textContent=$("meetingWorkflowStatus").textContent}
    finally{meetingWorkBusy=false;meetingControls(false)}
  }
  $("meetingCancel").onclick=function(){var s=meetingContinuous;if(!s)return;if(!s.capture){continuousMeetingLost(s,new Error("开始已取消"));return}if(s.mode==="video"){meetingWindowRecording(true);beginMeetingVideoStop(s)}else meetingWindowRecording(false);s.active=false;stopRecClock();s.capture.abort()};
  // The one state all four import entries obey, the two buttons and the two file inputs. Once
  // a close is frozen the page is about to unload, so a file offered then is not imported;
  // the reason is shown before the file would be accepted. Until then a file is accepted
  // whenever the page is idle, during a close as well, and that close answers for it.
  function meetingImportRefused(){
    if(!meetingClosing)return false;
    meetingSay("窗口正在关闭，没有导入所选文件；重新打开会议后可再次导入");return true;
  }
  $("meetingReferenceImport").onclick=function(){if(!meetingWorkBusy&&!meetingImportRefused())$("meetingReferenceFile").click()};
  $("meetingReferenceFile").onchange=async function(){
    var file=this.files&&this.files[0];this.value="";
    if(!file || meetingWorkBusy || meetingImportRefused())return;
    meetingWorkBusy=true;meetingControls(true);
    // From here this file answers for itself: a failure of the file before it is not the
    // failure of this one, nor of a close that is waiting for this file now.
    meetingReferenceFailure=null;
    // What a close waits for: it ends once the file is stored and this page has settled, or
    // once the file has failed. The failure itself is kept in the variable above, for a close
    // to read.
    var finish;meetingReferenceImport=new Promise(function(resolve){finish=resolve});
    try{
      if(!/\.(docx|md|txt)$/i.test(file.name))throw new Error("请选择 Word（DOCX）、MD 或 TXT 文件");
      if(file.size>7*1024*1024)throw new Error("参考文件不能超过 7 MiB");
      var d=await meetingPost("/api/meeting/reference/import",{file:{name:file.name,type:file.type,content:uint8ToB64(new Uint8Array(await file.arrayBuffer()))}});
      if(!d.reference || typeof d.reference.text!=="string")throw new Error("参考文件解析失败");
      meetingReferenceName=d.reference.name;$("meetingReferenceName").textContent=meetingReferenceName;$("meetingReferenceNotes").value=d.reference.text;$("meetingReferenceSection").open=true;
      meetingMaterialDirty=true;syncMinutesFresh(); // imported notes replace the material the minutes were based on
      meetingReferenceNameEdited=meetingReferenceNotesEdited=true; // the file replaces both stored fields
      await saveMeetingReference(await ensureMeeting());meetingSay("参考笔记已保存；生成时会保留原始转写并列出校正依据");
    }catch(e){meetingReferenceFailure=e;meetingProblem(e)}
    finally{try{meetingWorkBusy=false;meetingControls(false)}finally{meetingReferenceImport=null;finish()}}
  };
  $("meetingReferenceSave").onclick=async function(){
    if(meetingWorkBusy)return;meetingWorkBusy=true;meetingControls(true);
    try{await saveMeetingReference(await ensureMeeting());meetingSay("参考笔记已保存")}catch(e){meetingProblem(e)}finally{meetingWorkBusy=false;meetingControls(false)}
  };
  $("meetingReferenceNotes").oninput=function(){meetingMaterialDirty=true;syncMinutesFresh();meetingReferenceNotesEdited=true;meetingSay("参考笔记有未保存修改；生成纪要前会先保存")};
  $("meetingIncludeVisual").onchange=function(){syncMinutesFresh()};
  $("meetingAudioImport").onclick=function(){if(meetingWorkBusy || meetingImportRefused())return;if(!meetingAck || !voiceAck){requestMeetingConsent(function(){$("meetingAudioFile").click()});return}$("meetingAudioFile").click()};
  $("meetingAudioFile").onchange=async function(){
    var file=this.files&&this.files[0];this.value="";if(!file || meetingWorkBusy || meetingImportRefused())return;
    if(!meetingAck || !voiceAck){meetingSay("请先阅读并确认会议及语音说明，再导入录音");return}
    // From its acceptance until the page has settled after it, a close finds this import.
    meetingWorkBusy=true;meetingControls(true);meetingRecordingImport=true;var ctx=null,s=null;
    try{
      await endMeetingCapture();await loadVoiceSettings();
      if(voiceSettings.sttEngine!=="local")throw new Error("请在侧栏设置 → 输入与语音中启用本机转写并下载组件和模型");
      if(file.size>100*1024*1024)throw new Error("录音文件不能超过 100 MiB，请分段导入");
      var AC=window.AudioContext||window.webkitAudioContext;if(!AC)throw new Error("当前浏览器无法解码录音");
      ctx=new AC();meetingSay("正在解码录音…");
      var audio=await ctx.decodeAudioData(await file.arrayBuffer());
      if(!audio.length || audio.duration>4*60*60)throw new Error("录音为空或超过 4 小时，请分段导入");
      var id=await ensureMeeting(),chunkFrames=Math.floor(audio.sampleRate*45),chunks=Math.ceil(audio.length/chunkFrames);
      meetingFailure=null;
      for(var offset=0,index=0;offset<audio.length;offset+=chunkFrames,index++){
        meetingSay("正在识别录音 "+(index+1)+" / "+chunks);
        var n=Math.min(chunkFrames,audio.length-offset),mono=new Float32Array(n);
        for(var ch=0;ch<audio.numberOfChannels;ch++){var samples=audio.getChannelData(ch);for(var j=0;j<n;j++)mono[j]+=samples[offset+j]/audio.numberOfChannels}
        var pcm=floatToS16(resampleMono(mono,audio.sampleRate,STT_RATE));
        s={owner:id,sid:"ov-import-"+Date.now().toString(36)+"-"+index,seq:0,failed:null,committed:null};meetingCapture=s;
        s.queue=meetingPost("/api/stt/start",{sessionId:s.sid,modelId:voiceSettings.localModelId,privacy_ack_v2:true,lang:$("meetingLanguage").value || "system",maxMs:45000});
        for(var at=0;at<pcm.length;at+=STT_CHUNK)queueMeetingPcm(s,pcm.subarray(at,Math.min(pcm.length,at+STT_CHUNK)));
        await s.queue;
        var result=await meetingPost("/api/stt/end",{sessionId:s.sid,totalSeq:s.seq});await commitMeetingSegment(s,result);
        if(s.failed)throw s.failed;meetingCapture=null;s=null;
      }
      await saveMeetingReference(id);meetingMaterialDirty=true;syncMinutesFresh();selectMeetingView(false);meetingSay("录音转写已保存，可生成会议纪要");$("meetingHint").textContent="录音已导入";loadMeetingHistory();
    }catch(e){
      // A close that has been waiting since before this import failed is cancelled with it.
      meetingRecordingFailure=e;meetingProblem(e);
      if(s){await s.queue.catch(function(){});await meetingPost("/api/stt/abort",{sessionId:s.sid}).catch(function(){})}
    }finally{meetingCapture=null;if(ctx)await ctx.close().catch(function(){});try{meetingWorkBusy=false;meetingControls(false);setRecordingUi(false)}finally{meetingRecordingImport=false}}
  };
  function loadRestoredMeetingMaterials(id){
    // Restoring a capture selects its meeting without reading that meeting's materials.
    // Read them so this page shows the stored notes instead of an empty form. Only a reply
    // that actually carries a reference field counts as read: absent is not empty. A
    // field edited before the reply arrives keeps the edit and the other field is still
    // filled, so an edited note never clears a file name this page has now read.
    var rev=meetingReferenceRev,seq=++meetingReadIssued;
    return meetingRequest("/api/meeting?id="+encodeURIComponent(id)).then(function(d){
      var m=d&&d.meeting;
      if(!m||m.id!==id||lastMeetingId!==id)return null;
      if(typeof m.reference_notes!=="string"&&typeof m.reference_name!=="string")return m;
      applyMeetingMaterials(m,rev,seq);return m;
    }).catch(function(){return null});
  }
  function restorePendingMeetingVideo(){
    const pending=typeof window==="undefined"?null:window.__cmsparkMeetingVideoPending;if(typeof window!=="undefined")window.__cmsparkMeetingVideoPending=null;
    if(!pending||typeof pending.meeting!=="string"||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,63}$/.test(pending.meeting))return;
    lastMeetingId=pending.meeting;meetingReferenceMeeting=pending.meeting;
    const read=loadRestoredMeetingMaterials(pending.meeting);
    if(pending.stopped==="true"||!pending.capture){
      if(typeof pending.error==="string"){meetingFailure=new Error(pending.error);meetingProblem(meetingFailure);$("meetingHint").textContent=meetingFailure.message;loadRecordingFiles(pending.meeting)}
      return;
    }
    const s={owner:pending.meeting,mode:"video",source:"monitor",surface:null,sid:pending.capture,epoch:null,started:true,active:false,lost:false,capture:null,wanted:0,synced:-1,syncing:null,seen:new Set(),resolve:null,reject:null,materialsRead:null};
    // The read this page started with says whether an earlier page or its unload already
    // ended the meeting. The answer stays with this capture, so neither a confirmed stop
    // nor the unload of this page ends that meeting a second time. A reply without a
    // status, a failed read or one later than the read deadline says nothing: the meeting
    // is then ended as before.
    s.materialsRead=read.then(function(m){if(m&&m.status&&m.status!=="recording")s.meetingEnded=true;return m});
    makeVideoOnlyCapture(s);
    if(typeof pending.error==="string"){s.videoError=s.videoStopError=new Error(pending.error)}else{s.restoredStop=s.videoStopError=new Error("视频停止未确认；原录制尚未确认停止")}
    // Without a reported failure this is only the notice that no stop is confirmed yet.
    // It must not pass for a movie failure the page knows and block a later confirmed stop;
    // a failure the recorder did report keeps that meaning.
    s.videoStopped=false;meetingFailure=s.videoStopError;
    meetingContinuous=s;meetingId=s.owner;retainMeetingVideoStop(s,function(){endMeetingCapture().catch(function(){})});meetingControls(false);
  }
  restorePendingMeetingVideo();
`

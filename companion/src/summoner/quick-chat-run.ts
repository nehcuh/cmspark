/** Run ownership and bounded convenience actions for the Quick Chat browser shell. */
export const QUICK_CHAT_RUN_JS = String.raw`
function createQuickChatRunCoordinator(o){
  var operationId=0,runId=0,abortFence=0,reconcileId=0;
  var stopOperation=null,regenerateOperation=null,forkOperation=null;
  var timeoutMs=o.timeoutMs||10000;
  var schedule=o.schedule||function(fn,ms){return setTimeout(fn,ms)};
  var unschedule=o.unschedule||function(timer){clearTimeout(timer)};

  function current(owner,revision){return owner===o.owner()&&revision===o.revision()}
  function operationCurrent(op){return current(op.owner,op.revision)}
  function setBusy(next){
    next=!!next;
    if(!next&&stopOperation&&operationCurrent(stopOperation))return;
    if(next&&!o.busy())runId++;
    o.setBusy(next);
  }
  function withTimeout(promise,message){
    return new Promise(function(resolve,reject){
      var settled=false,timer=schedule(function(){
        if(settled)return;
        settled=true;
        var error=new Error(message||"请求超时，请重试");
        error.code="QUICK_CHAT_TIMEOUT";
        reject(error);
      },timeoutMs);
      Promise.resolve(promise).then(function(value){
        if(settled)return;
        settled=true;unschedule(timer);resolve(value);
      },function(error){
        if(settled)return;
        settled=true;unschedule(timer);reject(error);
      });
    });
  }
  function post(route,body){
    return withTimeout(o.post(route,body),"请求超时，结果未确认，请重试");
  }
  function reconcile(owner,revision){
    if(!owner)return Promise.resolve();
    var requestId=++reconcileId,expectedRun=runId;
    return o.read(owner).then(function(d){
      if(requestId!==reconcileId||expectedRun!==runId||!current(owner,revision))return;
      if(!d||d.error||d.type==="error")return;
      var next=d.run_status==="llm";
      // An abort HTTP write and an idle read may pass each other. Until a real
      // abort result arrives, no reconcile/poll response may unlock another run.
      if(stopOperation&&operationCurrent(stopOperation)){
        if(next)setBusy(true);
        return;
      }
      if(!(o.streaming()&&next))o.render(d.messages||[],next);
      setBusy(next);
    }).catch(function(){/* A later poll or explicit retry can reconcile again. */});
  }
  function resetSelection(owner){
    reconcileId++;
    if(stopOperation&&owner&&stopOperation.owner===owner&&o.owner()===owner){
      // Re-reading the selected thread is not an ownership change. Carry the
      // stop fence across the new selection revision so its idle read cannot
      // unlock a run whose terminal result is still pending.
      stopOperation.revision=o.revision();
      return;
    }
    if(stopOperation&&stopOperation.terminalTimer)unschedule(stopOperation.terminalTimer);
    stopOperation=null;
    o.stopDisabled(false);
  }
  function runStatus(next){
    if(!next&&stopOperation&&operationCurrent(stopOperation))return;
    setBusy(next);
  }
  function clearStop(op){
    if(stopOperation!==op)return false;
    if(op.terminalTimer)unschedule(op.terminalTimer);
    stopOperation=null;o.stopDisabled(false);
    return true;
  }
  function stopTimedOut(op){
    if(stopOperation!==op||!operationCurrent(op))return;
    op.timedOut=true;op.terminalTimer=null;
    // Keep the operation as an idle-read fence. The button is retryable, but a
    // timeout is not evidence that generation stopped.
    o.stopDisabled(false);
    o.status("停止结果未确认，请重试；确认结束前请勿发送新任务");
  }
  function armStopTerminalTimeout(op){
    if(op.terminalTimer)unschedule(op.terminalTimer);
    op.terminalTimer=schedule(function(){stopTimedOut(op)},timeoutMs);
  }
  function finishStopped(op,d){
    if(!clearStop(op)||!operationCurrent(op))return false;
    abortFence=runId;
    o.clearStream(false);setBusy(false);
    o.status(d.cancelled?"已停止，并取消 "+d.cancelled+" 条排队消息":"已停止");
    reconcile(op.owner,op.revision);
    return true;
  }
  function finishNoRun(op){
    if(!clearStop(op)||!operationCurrent(op))return false;
    abortFence=runId;setBusy(false);
    o.status("当前没有运行中的任务");
    reconcile(op.owner,op.revision);
    return true;
  }
  function stop(){
    var owner=o.owner(),revision=o.revision();
    if(!owner)return Promise.resolve(false);
    if(stopOperation&&operationCurrent(stopOperation)&&!stopOperation.timedOut)return stopOperation.promise;
    var op={id:++operationId,owner:owner,revision:revision,terminalTimer:null,timedOut:false,promise:null};
    stopOperation=op;
    // Keep the last authoritative abort fence. A new Stop operation is itself
    // an idle-read fence; replacing the older abort fence here would let that
    // older run's late legacy SSE finish this operation.
    o.stopDisabled(true);o.status("正在停止…");
    op.promise=post("/api/abort",{thread_id:owner}).then(function(d){
      if(stopOperation!==op||!operationCurrent(op))return false;
      if(!d||d.type==="error"||d.error){
        op.timedOut=true;o.stopDisabled(false);
        o.status(o.statusFromEvent(d)+"；停止结果未确认，请重试");
        return false;
      }
      if(d.stopped===false)return finishNoRun(op);
      if(d.type==="accepted"){
        o.stopDisabled(true);o.status("停止请求已发送，等待任务结束…");
        armStopTerminalTimeout(op);
        // accepted is only a transport write. Do not reconcile into idle here.
        return true;
      }
      if(d.type==="chat.aborted")return finishStopped(op,d);
      op.timedOut=true;o.stopDisabled(false);o.status("停止结果未确认，请重试");
      return false;
    },function(error){
      if(stopOperation!==op||!operationCurrent(op))return false;
      op.timedOut=true;o.stopDisabled(false);
      o.status(error&&error.code==="QUICK_CHAT_TIMEOUT"?"停止请求超时，结果未确认，请重试":(error&&error.message||"停止失败，请重试"));
      // A network failure is ambiguous: retain busy and let Stop retry rather
      // than claiming success or opening a new run on a speculative idle read.
      return false;
    });
    return op.promise;
  }
  function terminal(d){
    var owner=o.owner(),revision=o.revision();
    if(!owner||(d.thread_id&&d.thread_id!==owner))return;
    var op=stopOperation;
    if(d.type==="chat.aborted"&&abortFence&&runId>abortFence){
      // No run id exists on legacy SSE frames. A late abort from the fenced run
      // must not clear a successor or finish its current Stop operation; the
      // server SoT decides the successor state while Stop remains pending.
      // Consume that old fence once so the successor's own terminal can finish.
      abortFence=runId;reconcile(owner,revision);return;
    }
    if(d.type==="chat.aborted"&&d.stopped===false){
      if(op&&operationCurrent(op))finishNoRun(op);
      else{o.status("当前没有运行中的任务");reconcile(owner,revision)}
      return;
    }
    if(d.type==="chat.aborted")abortFence=runId;
    if(op&&operationCurrent(op))clearStop(op);
    o.stopDisabled(false);
    o.clearStream(d.type==="chat.done");setBusy(false);
    if(d.type==="chat.aborted")o.status(d.cancelled?"已停止，并取消 "+d.cancelled+" 条排队消息":"已停止");
    reconcile(owner,revision);
  }
  async function regenerate(messageId,text){
    var owner=o.owner(),revision=o.revision();
    if(!owner||!messageId)return false;
    if(o.busy()||(stopOperation&&operationCurrent(stopOperation))){
      o.status("请先停止本轮回复，再修改消息");return false;
    }
    if(regenerateOperation&&operationCurrent(regenerateOperation))return regenerateOperation.promise;
    var op={id:++operationId,owner:owner,revision:revision,promise:null};
    regenerateOperation=op;o.status("正在提交修改…");
    op.promise=post("/api/regenerate",{thread_id:owner,message_id:messageId,message:text}).then(function(d){
      if(regenerateOperation!==op||!operationCurrent(op))return false;
      regenerateOperation=null;
      if(!d||d.type!=="accepted"){o.status(o.statusFromEvent(d));return false}
      o.status("正在重新生成…");setBusy(true);return true;
    },function(error){
      if(regenerateOperation!==op||!operationCurrent(op))return false;
      regenerateOperation=null;
      o.status(error&&error.code==="QUICK_CHAT_TIMEOUT"?"重新生成请求超时，结果未确认，请核对后重试":(error&&error.message||"重新生成失败，请重试"));
      return false;
    });
    return op.promise;
  }
  async function fork(messageId){
    var owner=o.owner(),revision=o.revision();
    if(!owner||!messageId)return false;
    if(forkOperation&&operationCurrent(forkOperation))return forkOperation.promise;
    var op={id:++operationId,owner:owner,revision:revision,createdId:"",openRevision:0,promise:null};
    forkOperation=op;o.status("正在新建分支…");
    op.promise=(async function(){
      var d;
      try{d=await post("/api/thread/fork",{thread_id:owner,message_id:messageId})}
      catch(error){
        if(forkOperation===op&&operationCurrent(op))o.status(error&&error.code==="QUICK_CHAT_TIMEOUT"?"分支请求超时，结果未确认，请先刷新列表再重试":(error&&error.message||"新建分支失败，请重试"));
        return false;
      }
      if(forkOperation!==op||!operationCurrent(op))return false;
      var id=d&&d.thread&&d.thread.id;
      if(d.type!=="thread.forked"||!id){o.status(o.statusFromEvent(d));return false}
      op.createdId=id;o.status("分支已创建，正在打开…");
      try{
        await withTimeout(o.refresh(),"分支列表刷新超时");
        if(forkOperation!==op||!operationCurrent(op))return true;
        var selecting=o.select(id);
        op.openRevision=o.revision();
        await withTimeout(selecting,"打开分支超时");
        if(forkOperation===op&&o.owner()===id&&o.revision()===op.openRevision)o.status("已新建分支");
      }catch(error){
        if(forkOperation===op&&((operationCurrent(op))||(o.owner()===id&&o.revision()===op.openRevision)))
          o.status("分支已创建，但打开失败，请从对话列表重试");
      }
      return true;
    })().finally(function(){if(forkOperation===op)forkOperation=null});
    return op.promise;
  }
  return {reconcile:reconcile,resetSelection:resetSelection,runStatus:runStatus,setBusy:setBusy,stop:stop,terminal:terminal,regenerate:regenerate,fork:fork};
}
`

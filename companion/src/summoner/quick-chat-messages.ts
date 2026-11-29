/** Browser-side message rendering and convenience actions for Quick Chat. */
export const QUICK_CHAT_MESSAGES_JS = String.raw`
function quickChatMessageText(message){
  var content=message&&message.content;
  if(typeof content==="string")return content;
  if(Array.isArray(content))return content
    .filter(function(part){return part&&(!part.type||part.type==="text")&&typeof part.text==="string"})
    .map(function(part){return part.text}).join(String.fromCharCode(10,10));
  return "";
}
function quickChatEditText(content){
  return String(content||"")
    .replace(/\n*<!-- 用户附图分析 -->[\s\S]*$/,"")
    .replace(/(^|\n)📎[^\n]*/g,"")
    .replace(/^\s+|\s+$/g,"");
}
function createQuickChatMessageRenderer(o){
  var drafts={},historyOwner="",historySignature="";
  function selectedOwner(){return o.owner?String(o.owner()||""):""}
  function signature(messages){
    return JSON.stringify((messages||[]).map(function(message){
      return message&&[message.id,message.role,message.content];
    }));
  }
  function element(tag,className,text){
    var node=document.createElement(tag);
    if(className)node.className=className;
    if(text!==undefined)node.textContent=text;
    return node;
  }
  function action(label,onClick,primary){
    var button=element("button","message-action"+(primary?" primary":""),label);
    button.type="button";
    button.title=label;
    button.setAttribute("aria-label",label);
    button.onclick=onClick;
    return button;
  }
  function setSubmitting(draft,submitting){
    draft.submitting=submitting;
    var view=draft.view;
    if(!view)return;
    view.save.disabled=submitting;view.cancel.disabled=submitting;view.textarea.readOnly=submitting;
  }
  function confirmSubmissions(owner){
    Object.keys(drafts).forEach(function(id){
      var draft=drafts[id];
      if(draft.owner===owner&&(draft.submitting||draft.failed))delete drafts[id];
    });
  }
  function history(messages,running){
    var owner=selectedOwner(),nextSignature=signature(messages);
    Object.keys(drafts).forEach(function(id){
      var draft=drafts[id];
      if(draft.owner!==owner)return;
      var changed=!!draft.historySignature&&nextSignature!==draft.historySignature;
      if((draft.submitting||draft.failed)&&(running||changed)){
        // A real run or changed authoritative history owns the submitted edit.
        // Deleting it here prevents later error/idle redraws from resurrecting it.
        delete drafts[id];return;
      }
      if(draft.failed){
        // chat.error is not correlated with accepted. Only unchanged idle
        // history proves that this submission did not land; make it retryable.
        draft.failed=false;setSubmitting(draft,false);
      }
      if(!draft.submitting)draft.historySignature=nextSignature;
    });
    historyOwner=owner;historySignature=nextSignature;
  }
  function receive(event){
    if(!event)return;
    var owner=selectedOwner();
    if(o.owner&&event.thread_id&&event.thread_id!==owner)return;
    if((event.type==="run_status"&&event.status==="llm")||event.type==="chat.token"){
      confirmSubmissions(owner);return;
    }
    if(event.type!=="error"&&event.type!=="chat.error")return;
    Object.keys(drafts).forEach(function(id){
      var draft=drafts[id];
      if(draft.owner!==owner||!draft.submitting)return;
      // Keep the text and mark the outcome unresolved until the authoritative
      // history read distinguishes a failed submit from a changed tape.
      draft.failed=true;setSubmitting(draft,false);
    });
  }
  function mountEditor(root,body,actions,message,draft,focus){
    body.hidden=true;actions.hidden=true;
    var editor=element("div","message-editor");
    var textarea=element("textarea");
    textarea.value=draft.text;
    textarea.rows=3;
    textarea.setAttribute("aria-label","修改消息");
    textarea.oninput=function(){
      draft.text=textarea.value;
      if(!draft.submitting)draft.failed=false;
    };
    var editActions=element("div","message-edit-actions");
    var cancel=action("取消",function(){
      if(draft.submitting)return;
      if(drafts[message.id]===draft)delete drafts[message.id];
      if(editor.parentNode)editor.parentNode.removeChild(editor);
      body.hidden=false;actions.hidden=false;draft.view=null;
    });
    var save=action("重新生成",function(){
      draft.text=textarea.value;
      if(!draft.text.trim()){o.status("消息不能为空");textarea.focus();return}
      draft.failed=false;
      if(historyOwner===draft.owner)draft.historySignature=historySignature;
      setSubmitting(draft,true);
      Promise.resolve(o.regenerate(message.id,draft.text)).then(function(started){
        if(drafts[message.id]!==draft)return;
        // accepted only means the transport write succeeded. Keep this pending
        // draft until receive/history observes a real run or changed tape.
        if(!started){draft.failed=false;setSubmitting(draft,false)}
      }).catch(function(){
        if(drafts[message.id]!==draft)return;
        draft.failed=false;setSubmitting(draft,false);
        o.status("重新生成失败，请重试");
      });
    },true);
    draft.view={editor:editor,textarea:textarea,cancel:cancel,save:save};
    setSubmitting(draft,draft.submitting);
    editActions.appendChild(cancel);editActions.appendChild(save);
    editor.appendChild(textarea);editor.appendChild(editActions);root.appendChild(editor);
    if(focus){textarea.focus();textarea.setSelectionRange(textarea.value.length,textarea.value.length)}
  }
  function render(message){
    var text=quickChatMessageText(message);
    var root=element("div","msg "+message.role);
    root.dataset.messageId=typeof message.id==="string"?message.id:"";
    var body=element("div","message-body");
    if(message.role==="assistant")body.innerHTML=o.speaker+o.renderMd(text);
    else body.textContent=text;
    root.appendChild(body);

    var actions=element("div","message-actions");
    actions.setAttribute("aria-label","消息操作");
    actions.appendChild(action("复制",function(){
      Promise.resolve().then(function(){return o.copy(text)}).then(function(){
        o.status("已复制");
      }).catch(function(){o.status("复制失败，请选中文本后重试")});
    }));
    if(message.role==="user"&&message.id){
      actions.appendChild(action("编辑",function(){
        if(o.canEdit&&!o.canEdit()){o.status("请先停止本轮回复，再修改消息");return}
        if(drafts[message.id])return;
        var owner=selectedOwner();
        var draft={text:quickChatEditText(text),submitting:false,failed:false,view:null,owner:owner,
          historySignature:historyOwner===owner?historySignature:""};
        drafts[message.id]=draft;
        mountEditor(root,body,actions,message,draft,true);
      }));
    }
    if(message.id){
      var branch=action("新建分支",function(){
        branch.disabled=true;
        Promise.resolve(o.fork(message.id)).catch(function(){o.status("新建分支失败，请重试")})
          .finally(function(){branch.disabled=false});
      });
      actions.appendChild(branch);
    }
    root.appendChild(actions);
    if(message.role==="user"&&message.id&&drafts[message.id])mountEditor(root,body,actions,message,drafts[message.id],false);
    return root;
  }
  return {render:render,history:history,receive:receive};
}
`

/** The input belongs to the selected conversation. A socket write is not a chat receipt. */
export const QUICK_CHAT_COMPOSER_JS = String.raw`
function createQuickChatComposer(options){
  const onAccepted = options && options.onAccepted;
  const input = $("text"), picker = $("files"), sendButton = $("sendGo");
  const drafts = new Map();
  const newDraft = () => ({ text: "", files: null, pending: null, unconfirmed: null, queued: [], queuedDelivered: 0, notice: "" });
  let draft = newDraft();

  function paint(){
    sendButton.disabled = !!draft.pending || (!draft.text.trim() && !draft.files?.length);
    const names = Array.from(draft.files || [], file => file.name).join("、");
    $("fileSummary").hidden = !names;
    $("fileNames").textContent = names;
    $("fileNames").title = names;
  }
  function notice(owner, message){
    owner.notice = message;
    if (owner === draft) setStatus(message);
  }
  function select(id){
    if (threadId === id) return;
    if (threadId) drafts.set(threadId, draft);
    draft = drafts.get(id) || (threadId ? newDraft() : draft);
    drafts.set(id, draft);
    input.value = draft.text;
    if (draft.files) picker.files = draft.files;
    else picker.value = "";
    setStatus(draft.notice);
    paint();
  }
  function finish(owner, sent, message, delivered){
    if (!owner || (owner.pending !== sent && owner.unconfirmed !== sent)) return;
    clearTimeout(sent.timer);
    if (owner.pending === sent) owner.pending = null;
    // A delivery receipt ends the submission for good: a later resend of the same
    // text must not become a second message.
    if (delivered && owner.unconfirmed === sent) owner.unconfirmed = null;
    if (delivered && owner.text === sent.text) owner.text = "";
    if (delivered && owner.files === sent.files) owner.files = null;
    if (owner === draft){
      input.value = owner.text;
      if (!owner.files) picker.value = "";
      paint();
    }
    notice(owner, message);
  }
  /** Accepted by the server but never confirmed: keep it retryable under its own id. */
  function unconfirm(owner, sent, message){
    if (!owner || owner.pending !== sent) return;
    clearTimeout(sent.timer);
    owner.pending = null;
    owner.unconfirmed = sent;
    if (owner === draft) paint();
    notice(owner, message);
  }
  /**
   * One status slot, several queued turns: a later turn that is still waiting
   * must stay recognisable, and only its own delivery may settle the queue.
   */
  function queueNotice(owner){
    const remaining = owner.queued?.length || 0;
    if (!remaining) return "已发送";
    if (owner.queuedDelivered) return "已送达 " + owner.queuedDelivered + " 条，仍有 " + remaining + " 条排队中";
    return remaining > 1 ? "已排队（" + remaining + " 条）" : "已排队";
  }
  /**
   * Queued by the server, not delivered yet. The submission leaves the composer
   * (the draft is cleared so the next question can be typed), but its id stays
   * remembered: the turn that later drains must still be able to settle it.
   */
  function queued(owner, sent){
    if (!owner || (owner.pending !== sent && owner.unconfirmed !== sent)) return;
    clearTimeout(sent.timer);
    if (owner.pending === sent) owner.pending = null;
    if (owner.unconfirmed === sent) owner.unconfirmed = null;
    owner.queued = [...(owner.queued || []), sent.id];
    if (owner.text === sent.text) owner.text = "";
    if (owner.files === sent.files) owner.files = null;
    if (owner === draft){
      input.value = owner.text;
      if (!owner.files) picker.value = "";
      paint();
    }
    notice(owner, queueNotice(owner));
  }
  function receive(event){
    // Every SSE frame reaches this function, including meeting and system events
    // that carry no submission id. An id-less frame belongs to no submission, and
    // an unknown thread has no draft: neither may throw inside the page handler.
    if (!event || typeof event !== "object") return false;
    const id = event.id || event.client_message_id;
    if (!id) return false;
    const owner = event.thread_id ? drafts.get(event.thread_id) :
      Array.from(drafts.values()).find(item => item?.pending?.id === id || item?.unconfirmed?.id === id);
    if (!owner) return false;
    // A late receipt still answers for the submission it names: the message did
    // land, so the draft must stop inviting a resend that would duplicate it.
    const sent = owner.pending?.id === id ? owner.pending
      : owner.unconfirmed?.id === id ? owner.unconfirmed : null;
    if (!sent) {
      // A queued turn is no longer pending, but its delivery still changes what
      // the user sees: 已排队 must not stay up after the turn landed. Only the
      // status moves — the draft belongs to whatever the user is typing now.
      if (!owner.queued?.includes(id)) return false;
      if (["chat.user","chat.steered","file.uploaded"].includes(event.type)){
        owner.queued = owner.queued.filter(item => item !== id);
        // A finished batch starts the next one from zero: an old delivery count
        // must not be read as part of a newly queued turn.
        owner.queuedDelivered = owner.queued.length ? (owner.queuedDelivered || 0) + 1 : 0;
        // Still queued behind this one: keep saying so until its own receipt lands.
        if (!owner.pending) notice(owner, queueNotice(owner));
        return true;
      }
      if (["error","chat.error","file.upload_error"].includes(event.type)){
        owner.queued = owner.queued.filter(item => item !== id);
        if (!owner.queued.length) owner.queuedDelivered = 0;
        if (!owner.pending) notice(owner, statusFromEvent(event));
        return true;
      }
      return false;
    }
    if (event.type === "error" || event.type === "chat.error" || event.type === "file.upload_error"){
      finish(owner, sent, statusFromEvent(event), false);
    } else if (event.type === "chat.enqueued"){
      queued(owner, sent);
    } else if (["chat.user","chat.steered","file.uploaded"].includes(event.type)){
      const label = event.type === "chat.steered" ? "已追加指示" : "已发送";
      finish(owner, sent, label, true);
    }
    return true;
  }
  async function submit(mode){
    const owner = draft;
    if (owner.pending || (!owner.text.trim() && !owner.files?.length)) return;
    if (owner.files?.length && (busy || mode !== "create")){
      notice(owner, "请等本轮回复结束后发送附件");
      return;
    }
    // Re-sending an unconfirmed draft keeps its submission id so the server can
    // recognise the retry instead of writing the same message twice. Editing the
    // draft is a new user action and gets a new id.
    const retry = owner.unconfirmed && owner.unconfirmed.text === owner.text && owner.unconfirmed.files === owner.files
      ? owner.unconfirmed : null;
    const sent = { id: retry ? retry.id : "quick-" + crypto.randomUUID(), text: owner.text, files: owner.files, timer: null };
    if (retry) owner.unconfirmed = null;
    owner.pending = sent;
    paint();
    notice(owner, "发送中…");
    sent.timer = setTimeout(() => unconfirm(owner, sent, "尚未收到回执，请先核对对话记录再决定是否重发"), 30000);
    let posted = false;
    try {
      const id = await ensureThread();
      if (owner.pending !== sent) return;
      if (owner !== draft || id !== threadId) throw new Error("对话已切换，草稿已保留");
      const post = (route, body) => api(route, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
      const lease = await post("/api/lease", {thread_id:id});
      if (owner.pending !== sent) return;
      if (!lease || lease.error || lease.error_code || lease.type === "error" || lease.type === "composer.lease.error") throw new Error(statusFromEvent(lease));
      const body = {thread_id:id,message:sent.text,submission_id:sent.id};
      const hasFiles = !!sent.files?.length;
      if (hasFiles) body.files = await filesToPayload(sent.files);
      else body.mode = mode;
      if (owner.pending !== sent) return;
      if (owner !== draft || id !== threadId) throw new Error("对话已切换，草稿已保留");
      posted = true;
      const reply = await post(hasFiles ? "/api/files" : "/api/chat", body);
      if (owner.pending !== sent) return; // SSE can arrive before the HTTP response.
      if (reply?.type !== "accepted") throw new Error(statusFromEvent(reply));
      // The server already holds this submission: the retry is answered, not re-run.
      if (reply.duplicate === true){ finish(owner, sent, "已发送", true); onAccepted?.(); return; }
      notice(owner, "等待接收…");
      clearTimeout(sent.timer);
      sent.timer = setTimeout(() => unconfirm(owner, sent, "尚未收到回执，请先核对对话记录再决定是否重发"), 30000);
      onAccepted?.();
    } catch (error) {
      const message = error.message || "发送失败，请重试";
      // An interrupted POST may still have been accepted: keep the submission id
      // so the retry cannot write the same message a second time.
      if (posted) unconfirm(owner, sent, message);
      else finish(owner, sent, message, false);
    }
  }
  input.addEventListener("input", () => { draft.text = input.value; paint(); });
  picker.addEventListener("change", () => { draft.files = picker.files; paint(); });
  $("clearFiles").onclick = () => { picker.value = ""; draft.files = null; paint(); input.focus(); };
  paint();
  return { select, submit, receive };
}
`

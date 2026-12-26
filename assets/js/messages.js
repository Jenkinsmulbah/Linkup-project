(() => {
  "use strict";
  const apiBase = String(window.LINKUP_API_BASE_URL || "").replace(/\/$/, "");
  const $ = (s) => document.querySelector(s);
  const shell = $("#messenger-shell");
  const state = { conversations: [], activeId: null, activeUser: null, poll: null, threadRequest: 0, searchRequest: 0, filter: "all" };
  let csrfToken = "";
  let searchTimer;

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
  }
  function initials(value) {
    const parts = String(value || "?").trim().split(/\s+/).filter(Boolean);
    return (parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || "?").slice(0, 2)).toUpperCase();
  }
  function status(message, kind = "info") {
    const el = $("#message-status");
    el.textContent = message;
    el.dataset.kind = kind;
    el.hidden = !message;
  }
  async function request(path, options = {}) {
    if (!apiBase) throw new Error("Messaging API is not configured.");
    const method = (options.method || "GET").toUpperCase();
    const requestId = (window.crypto?.randomUUID?.() || ("linkup-" + Date.now() + "-" + Math.random().toString(16).slice(2)));
    const headers = { Accept: "application/json", "X-Client-Request-ID": requestId, ...(options.headers || {}) };
    if (options.body) headers["Content-Type"] = "application/json";
    if (method !== "GET") {
      if (!csrfToken) {
        const r = await fetch(apiBase + "/api/auth/csrf", { credentials: "include", headers: { Accept: "application/json" } });
        const raw = await r.text();
        let d = {}; try { d = raw ? JSON.parse(raw) : {}; } catch (_) {}
        if (!r.ok || !d.csrfToken) {
          console.error("[LINKUP messaging] CSRF bootstrap failed", { requestId, status: r.status, statusText: r.statusText, response: raw.slice(0, 1200) });
          throw new Error(d.error || ("Secure request setup failed (HTTP " + r.status + ")."));
        }
        csrfToken = d.csrfToken;
      }
      headers["X-CSRF-Token"] = csrfToken;
    }
    let response;
    try {
      response = await fetch(apiBase + path, { ...options, method, headers, credentials: "include", body: options.body ? JSON.stringify(options.body) : undefined });
    } catch (error) {
      console.error("[LINKUP messaging] Network/CORS request failed", { requestId, method, path: path.split("?")[0], message: error.message, name: error.name });
      throw new Error("Could not reach the messaging service. Check your connection and try again. Reference: " + requestId);
    }
    const raw = await response.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; }
    catch (_) { console.error("[LINKUP messaging] Non-JSON API response", { requestId, method, path: path.split("?")[0], status: response.status, contentType: response.headers.get("content-type"), response: raw.slice(0, 1600) }); }
    if (!response.ok) {
      console.error("[LINKUP messaging] API request rejected", { requestId, method, path: path.split("?")[0], status: response.status, statusText: response.statusText, response: data, raw: raw.slice(0, 1600) });
      const reference = data.requestId || requestId;
      throw new Error((data.error || ("Messaging request failed (HTTP " + response.status + ").")) + " Reference: " + reference);
    }
    return data;
  }
  function formatConversationTime(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const today = new Date();
    const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
    return sameDay ? date.toLocaleTimeString([], {hour:"numeric",minute:"2-digit"}) : date.toLocaleDateString([], {month:"short",day:"numeric"});
  }
  function renderConversations() {
    const list = $("#conversation-list");
    const query = ($("#member-search")?.value || "").trim().toLowerCase();
    let rows = state.conversations.slice();
    if (state.filter === "unread") rows = rows.filter(c => Number(c.unread_count) > 0);
    if (query) rows = rows.filter(c => [c.display_name,c.username,c.last_message,c.headline].join(" ").toLowerCase().includes(query));
    if (state.filter === "groups") {
      list.innerHTML = '<div class="message-empty-small">Group conversations are not available yet. LINKUP currently supports direct messages.</div>';
      renderActiveMembers();
      return;
    }
    if (!rows.length) {
      list.innerHTML = '<div class="message-empty-small">' + (state.filter === "unread" ? "You have no unread chats." : query ? "No chats match that search." : "No conversations yet. Use New chat to find a connection.") + '</div>';
      renderActiveMembers();
      return;
    }
    list.innerHTML = rows.map(c => {
      const name = c.display_name || c.username || "Member";
      const preview = String(c.last_message || c.headline || "Start a conversation");
      const time = formatConversationTime(c.last_message_at || c.updated_at || c.created_at);
      return `
      <button class="conversation-row ${c.id === state.activeId ? "active" : ""}" type="button" data-open-conversation="${escapeHtml(c.id)}" aria-label="Open chat with ${escapeHtml(name)}">
        <span class="conversation-avatar">${escapeHtml(initials(name))}</span>
        <span class="conversation-copy"><strong>${escapeHtml(name)}</strong><small class="conversation-preview">${escapeHtml(preview)}</small></span>
        <span class="conversation-meta"><time>${escapeHtml(time)}</time>${Number(c.unread_count) ? '<span class="unread-pill">'+Number(c.unread_count)+'</span>' : ""}</span>
      </button>`;
    }).join("");
    renderActiveMembers();
  }
  function renderActiveMembers() {
    const box = $("#active-members-list");
    if (!box) return;
    const active = state.conversations.filter(c => c.is_online);
    box.innerHTML = active.map(c => {
      const name = c.display_name || c.username || "Member";
      return '<button type="button" class="active-member" data-open-conversation="' + escapeHtml(c.id) + '"><span class="active-member-avatar">' + escapeHtml(initials(name)) + '<i></i></span><span>' + escapeHtml(name) + '</span></button>';
    }).join("") || '<p class="active-members-empty">No connections active right now.</p>';
  }
  async function loadConversations() {
    const data = await request("/api/messages/conversations");
    state.conversations = data.conversations || [];
    renderConversations();
    
  }
  function renderMessages(messages, options = {}) {
    const container = $("#message-thread");
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const wasAtBottom = distanceFromBottom <= 72;
    const previousScrollTop = container.scrollTop;
    if (!messages.length) {
      container.innerHTML = '<div class="message-empty"><span class="empty-chat-icon">✉</span><strong>Start the conversation</strong><span>Send a message to begin chatting.</span></div>';
      if (options.forceBottom || wasAtBottom) container.scrollTop = container.scrollHeight;
      return;
    }
    container.innerHTML = messages.map(m => {
      const mine = m.sender_user_id === window.LINKUP_CURRENT_USER_ID;
      const body = m.deleted_at ? "This message was deleted." : m.body;
      const time = new Date(m.created_at).toLocaleString([], { dateStyle:"medium", timeStyle:"short" });
      const attachmentUrl = m.attachment_id && !m.deleted_at ? apiBase+'/api/messages/attachments/'+encodeURIComponent(m.attachment_id) : "";
      const attachmentType = String(m.attachment_type||"").toLowerCase();
      const isImage = ["image/jpeg","image/png","image/webp"].includes(attachmentType);
      const inlineImageUrl = isImage ? attachmentUrl+"?inline=1" : "";
      const attachment = attachmentUrl && attachmentType.startsWith("audio/")
        ? '<div class="message-voice-note"><audio controls preload="metadata" src="'+attachmentUrl+'"></audio><small>'+escapeHtml(m.attachment_name||"Voice message")+'</small></div>'
        : inlineImageUrl
          ? '<a class="message-image-attachment" href="'+inlineImageUrl+'" target="_blank" rel="noopener noreferrer" aria-label="Open image '+escapeHtml(m.attachment_name||"shared image")+'"><img src="'+inlineImageUrl+'" alt="'+escapeHtml(m.attachment_name||"Shared image")+'" loading="lazy" decoding="async"><small>'+escapeHtml(m.attachment_name||"Image")+'</small></a>'
          : attachmentUrl
            ? '<a class="message-attachment" href="'+attachmentUrl+'" target="_blank" rel="noopener noreferrer"><strong>'+escapeHtml(m.attachment_name||"Download attachment")+'</strong><small>'+Math.max(1,Math.round(Number(m.attachment_size||0)/1024))+' KB · Download file</small></a>'
            : '<p>'+escapeHtml(body)+'</p>';
      return `<article class="message-bubble ${mine ? "mine" : ""}">
        <div class="message-author">${mine ? "You" : escapeHtml(m.sender_name)}</div>
        ${attachment}
        <time datetime="${escapeHtml(m.created_at)}">${escapeHtml(time)}</time>
        ${mine && !m.deleted_at ? '<button type="button" class="message-delete" data-delete-message="'+escapeHtml(m.id)+'">Delete</button>' : (!mine && !m.deleted_at ? '<button type="button" class="message-delete" data-report-message="'+escapeHtml(m.id)+'">Report</button>' : "")}
      </article>`;
    }).join("");
    if (options.forceBottom || wasAtBottom) container.scrollTop = container.scrollHeight;
    else container.scrollTop = previousScrollTop;
  }
  async function openConversation(id) {
    ++state.threadRequest;
    state.activeId = id;
    const c = state.conversations.find(x => x.id === id);
    state.activeUser = c || null;
    const name = c ? (c.display_name || c.username || "Member") : "Conversation";
    $("#active-contact-name").textContent = name;
    $("#active-contact-meta").textContent = c ? ("@" + c.username) : "";
    $("#active-contact-avatar").textContent = initials(name);
    $("#chat-block-action").textContent = c && c.is_blocked ? "Unblock member" : "Block member";
    $("#message-compose").hidden = Boolean(c && c.is_blocked);
    if (c && c.is_blocked) status("Messaging is blocked between these accounts.", "info");
    else status("");
    shell.classList.add("chat-open");
    document.body.classList.add("chat-open");
    $("#message-thread").innerHTML = '<div class="message-empty" role="status"><span class="empty-chat-icon">…</span><strong>Loading conversation</strong><span>Retrieving messages.</span></div>';
    renderConversations();
    await refreshThread({ forceBottom: true });
  }
  async function refreshThread(options = {}) {
    const conversationId = state.activeId;
    if (!conversationId) return;
    const requestId = ++state.threadRequest;
    try {
      const data = await request("/api/messages/conversations/" + encodeURIComponent(conversationId) + "/messages");
      // Ignore late responses after the member switches to another conversation.
      if (requestId !== state.threadRequest || conversationId !== state.activeId) return;
      renderMessages(data.messages || [], options);
      await loadConversationSummaryOnly();
    } catch (error) {
      if (requestId === state.threadRequest && conversationId === state.activeId) {
        status(error.message, "error");
        $("#message-thread").innerHTML = '<div class="message-empty message-load-error" role="alert"><strong>Could not load this conversation</strong><span>' + escapeHtml(error.message) + '</span><button type="button" class="btn btn-secondary" data-retry-thread>Try again</button></div>';
      }
    }
  }
  async function loadConversationSummaryOnly() {
    const data = await request("/api/messages/conversations");
    state.conversations = data.conversations || [];
    renderConversations();
  }
  async function startConversation(userId) {
    const data = await request("/api/messages/conversations", { method:"POST", body:{ userId } });
    await loadConversationSummaryOnly();
    await openConversation(data.conversationId);
    $("#member-search-results").innerHTML = "";
    $("#member-search").value = "";
  }
  async function searchPeople(q) {
    const box = $("#member-search-results");
    const requestId = ++state.searchRequest;
    if (!q.trim()) { box.innerHTML = ""; return; }
    const data = await request("/api/messages/people?q=" + encodeURIComponent(q));
    if (requestId !== state.searchRequest || q !== $("#member-search").value) return;
    box.innerHTML = data.people.length ? data.people.map(p => `
      <button type="button" class="contact-result" data-start-conversation="${escapeHtml(p.user_id)}">
        <strong>${escapeHtml(p.display_name)}</strong><small>@${escapeHtml(p.username)} · ${escapeHtml(p.headline || "Connected member")}</small>
      </button>`).join("") : '<div class="message-empty-small">No connected members match that search.</div>';
  }

  function closeChatMenu() {
    const menu = $("#chat-options-menu");
    const toggle = $("#chat-options-toggle");
    if (menu) menu.hidden = true;
    if (toggle) toggle.setAttribute("aria-expanded", "false");
  }
  function openChatMenu() {
    const menu = $("#chat-options-menu");
    const toggle = $("#chat-options-toggle");
    if (!menu || !toggle || !state.activeId) return;
    menu.hidden = !menu.hidden;
    toggle.setAttribute("aria-expanded", String(!menu.hidden));
  }
  function applyChatTheme(theme) {
    const allowed = ["default", "ocean", "violet", "warm"];
    const selected = allowed.includes(theme) ? theme : "default";
    document.documentElement.dataset.chatTheme = selected;
    try { localStorage.setItem("linkup-chat-theme", selected); } catch (_) {}
    status("Chat appearance updated.", "success");
  }
  async function exportConversation() {
    if (!state.activeId) return;
    const data = await request("/api/messages/conversations/" + encodeURIComponent(state.activeId) + "/messages");
    const lines = (data.messages || []).map(m => {
      const when = new Date(m.created_at).toLocaleString();
      return "[" + when + "] " + (m.sender_name || "Member") + ": " + (m.deleted_at ? "[Message deleted]" : m.body);
    });
    const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "LINKUP-conversation-" + new Date().toISOString().slice(0,10) + ".txt";
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    status("Conversation exported to a text file.", "success");
  }
  async function copyLatestMessage() {
    if (!state.activeId) return;
    const data = await request("/api/messages/conversations/" + encodeURIComponent(state.activeId) + "/messages");
    const latest = (data.messages || []).filter(m => !m.deleted_at).slice(-1)[0];
    if (!latest) { status("There is no message to copy yet.", "info"); return; }
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable in this browser.");
    await navigator.clipboard.writeText(latest.body);
    status("Latest message copied.", "success");
  }
  async function pasteFromClipboard() {
    if (!navigator.clipboard?.readText) throw new Error("Clipboard paste is unavailable. Use your device's Paste command instead.");
    const pasted = await navigator.clipboard.readText();
    const field = $("#message-input");
    if (!pasted) { status("Clipboard is empty.", "info"); return; }
    const remaining = 4000 - field.value.length;
    if (remaining <= 0) { status("The message has reached the 4,000-character limit.", "error"); return; }
    field.setRangeText(pasted.slice(0, remaining), field.selectionStart, field.selectionEnd, "end");
    field.focus();
    status("Text pasted into the message field.", "success");
  }
  function reportLatestIncoming() {
    const incoming = Array.from(document.querySelectorAll(".message-bubble:not(.mine) [data-report-message]"));
    const last = incoming[incoming.length - 1];
    if (last) last.click();
    else status("There is no incoming message to report.", "info");
  }
  function chooseChatTheme() {
    const current = document.documentElement.dataset.chatTheme || "default";
    const themes = ["default", "ocean", "violet", "warm"];
    const next = themes[(themes.indexOf(current) + 1) % themes.length];
    applyChatTheme(next);
    status("Chat appearance changed to " + next + ".", "success");
  }


  async function uploadAttachment(file) {
    if (!state.activeId) throw new Error("Open a conversation before attaching a file.");
    if (!csrfToken) {
      const csrfResponse=await fetch(apiBase+"/api/auth/csrf",{credentials:"include",headers:{Accept:"application/json"}});
      const csrfData=await csrfResponse.json().catch(()=>({}));
      if(!csrfResponse.ok||!csrfData.csrfToken) throw new Error(csrfData.error||"Could not initialize secure upload protection.");
      csrfToken=csrfData.csrfToken;
    }
    const response=await fetch(apiBase+"/api/messages/conversations/"+encodeURIComponent(state.activeId)+"/attachments",{
      method:"POST",credentials:"include",
      headers:{"Content-Type":"application/octet-stream","X-CSRF-Token":csrfToken,"X-File-Name":encodeURIComponent(file.name),"X-File-Type":file.type},
      body:file
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok) throw new Error(data.error||"The file could not be uploaded.");
    return data;
  }

  const composerForm=$("#message-compose"), messageField=$("#message-input"), sendButton=$("#message-send");
  const attachmentMenu=$("#attachment-menu"), emojiPicker=$("#emoji-picker");
  function closeComposerPopovers(){attachmentMenu.hidden=true;emojiPicker.hidden=true;}
  function updateComposerMode(){
    const hasText=Boolean(messageField.value.trim());
    sendButton.hidden=!hasText;
    $("#message-microphone").hidden=hasText;
    sendButton.setAttribute("aria-label","Send message");
    sendButton.title="Send message";
  }
  function insertComposerText(value){
    const start=messageField.selectionStart??messageField.value.length;
    const end=messageField.selectionEnd??start;
    messageField.setRangeText(value,start,end,"end");
    messageField.dispatchEvent(new Event("input",{bubbles:true}));
    messageField.focus();
  }
  function uploadFromInput(input){
    input.addEventListener("change",async event=>{
      const input=event.currentTarget;const file=input.files?.[0];if(!file)return;
      if(file.size>5*1024*1024){status("Files must be 5 MB or smaller.","error");input.value="";return;}
      const conversationId=state.activeId;
      const controls=[...composerForm.querySelectorAll("button")];controls.forEach(b=>b.disabled=true);
      status("Uploading "+file.name+"…");
      try{await uploadAttachment(file);status("File shared.","success");if(state.activeId===conversationId)await refreshThread({forceBottom:true});await loadConversationSummaryOnly();}
      catch(error){status(error.message,"error");}
      finally{controls.forEach(b=>b.disabled=false);input.value="";}
    });
  }
  $("#message-attach").addEventListener("click",()=>{closeComposerPopovers();attachmentMenu.hidden=false;});
  $("#attachment-menu").addEventListener("click",event=>{
    const choice=event.target.closest("[data-attachment-choice]")?.dataset.attachmentChoice;if(!choice)return;
    closeComposerPopovers();
    if(choice==="file")$("#message-file").click();
    if(choice==="camera")$("#message-camera-file").click();
    if(choice==="gallery")$("#message-gallery-file").click();
  });
  $("#message-file-attach").addEventListener("click",()=>$("#message-file").click());
  $("#message-camera").addEventListener("click",()=>$("#message-camera-file").click());
  $("#message-gallery").addEventListener("click",()=>$("#message-gallery-file").click());
  uploadFromInput($("#message-file"));uploadFromInput($("#message-camera-file"));uploadFromInput($("#message-gallery-file"));
  $("#message-emoji").addEventListener("click",()=>{attachmentMenu.hidden=true;emojiPicker.hidden=!emojiPicker.hidden;});
  $("#emoji-picker").addEventListener("click",event=>{
    const emoji=event.target.closest("[data-emoji]")?.dataset.emoji;if(emoji)insertComposerText(emoji);
    emojiPicker.hidden=true;
  });
  messageField.addEventListener("input",()=>{
    updateComposerMode();
    messageField.style.height="auto";
    messageField.style.height=Math.min(messageField.scrollHeight,120)+"px";
  });
  messageField.addEventListener("keydown",event=>{
    if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();composerForm.requestSubmit();}
    if(event.key==="Escape")closeComposerPopovers();
  });
  document.addEventListener("click",event=>{
    if(!event.target.closest(".composer-action-wrap")&&!event.target.closest(".composer-field"))closeComposerPopovers();
  });
  let activeVoiceRecorder=null, activeVoiceStream=null;
  $("#message-microphone").addEventListener("click",async()=>{
    const mic=$("#message-microphone");
    if(activeVoiceRecorder?.state==="recording"){activeVoiceRecorder.stop();return;}
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){status("Voice recording is not supported by this browser.","error");return;}
    if(!state.activeId){status("Open a conversation before recording.","info");return;}
    try{
      activeVoiceStream=await navigator.mediaDevices.getUserMedia({audio:true});
      const preferred=["audio/webm;codecs=opus","audio/webm","audio/mp4","audio/ogg;codecs=opus"].find(type=>MediaRecorder.isTypeSupported(type));
      activeVoiceRecorder=new MediaRecorder(activeVoiceStream,preferred?{mimeType:preferred}:undefined);
      const recorder=activeVoiceRecorder,chunks=[];
      mic.dataset.recording="true";mic.classList.add("is-recording");mic.setAttribute("aria-label","Stop recording");mic.title="Stop and send voice message";
      status("Recording voice message. Tap the microphone again to send.");
      recorder.addEventListener("dataavailable",event=>{if(event.data.size)chunks.push(event.data);});
      recorder.addEventListener("stop",async()=>{
        activeVoiceStream?.getTracks().forEach(track=>track.stop());activeVoiceStream=null;activeVoiceRecorder=null;
        mic.dataset.recording="false";mic.classList.remove("is-recording");mic.setAttribute("aria-label","Record a voice message");mic.title="Record voice message";
        if(!chunks.length){status("No audio was recorded.","error");return;}
        const blob=new Blob(chunks,{type:recorder.mimeType||"audio/webm"});
        const mime=blob.type.split(";")[0];
        const ext=mime==="audio/mp4"?"m4a":mime==="audio/ogg"?"ogg":mime==="audio/mpeg"?"mp3":"webm";
        if(blob.size>5*1024*1024){status("Voice recordings must be 5 MB or smaller. Record a shorter message.","error");return;}
        const file=new File([blob],"Voice message."+ext,{type:mime});
        const conversationId=state.activeId;mic.disabled=true;
        try{await uploadAttachment(file);status("Voice message sent.","success");if(state.activeId===conversationId)await refreshThread({forceBottom:true});await loadConversationSummaryOnly();}
        catch(error){status(error.message,"error");}
        finally{mic.disabled=false;}
      });
      recorder.start();
    }catch(error){
      activeVoiceStream?.getTracks().forEach(track=>track.stop());activeVoiceStream=null;activeVoiceRecorder=null;
      mic.dataset.recording="false";mic.classList.remove("is-recording");
      status(error.name==="NotAllowedError"?"Allow microphone access to record a voice message.":error.message,"error");
    }
  });
  if(window.visualViewport){
    const updateViewport=()=>document.documentElement.style.setProperty("--chat-visual-height",window.visualViewport.height+"px");
    window.visualViewport.addEventListener("resize",updateViewport);window.visualViewport.addEventListener("scroll",updateViewport);updateViewport();
  }
  updateComposerMode();

  let realtimeSocket=null,realtimeRetry=1000,realtimeTimer=null;
  function connectRealtime() {
    if(!apiBase||document.hidden)return;
    try {
      const endpoint=new URL(apiBase);
      endpoint.protocol=endpoint.protocol==="https:"?"wss:":"ws:";
      const socket=new WebSocket(endpoint.origin+"/api/realtime");
      realtimeSocket=socket;
      socket.addEventListener("open",()=>{realtimeRetry=1000;});
      socket.addEventListener("message",event=>{
        let data;try{data=JSON.parse(event.data);}catch{return;}
        if(data.type!=="direct_message")return;
        loadConversationSummaryOnly().catch(()=>{});
        if(state.activeId&&state.activeId===data.conversationId)refreshThread().catch(()=>{});
      });
      socket.addEventListener("close",()=>{
        if(realtimeSocket===socket)realtimeSocket=null;
        if(!document.hidden){clearTimeout(realtimeTimer);realtimeTimer=setTimeout(connectRealtime,realtimeRetry);realtimeRetry=Math.min(realtimeRetry*2,30000);}
      });
      socket.addEventListener("error",()=>socket.close());
    } catch (_) {
      clearTimeout(realtimeTimer);
      realtimeTimer=setTimeout(connectRealtime,realtimeRetry);
      realtimeRetry=Math.min(realtimeRetry*2,30000);
    }
  }

  composerForm.addEventListener("submit", async event=>{
    event.preventDefault();
    const typedMessage=messageField.value.trim();
    if(!state.activeId||!typedMessage)return;
    const body=typedMessage;
    sendButton.disabled=true;
    try{
      const conversationId=state.activeId;
      await request("/api/messages/conversations/"+encodeURIComponent(conversationId)+"/messages",{method:"POST",body:{body}});
      messageField.value="";messageField.style.height="auto";updateComposerMode();
      if(state.activeId===conversationId)await refreshThread({forceBottom:true});
    }catch(error){status(error.message,"error");}
    finally{sendButton.disabled=false;messageField.focus();}
  });
  $("#conversation-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-open-conversation]");
    if (button) openConversation(button.dataset.openConversation).catch(e => status(e.message,"error"));
  });
  $("#active-members-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-open-conversation]");
    if (button) openConversation(button.dataset.openConversation).catch(e => status(e.message,"error"));
  });
  let longPressTimer = null, longPressUsed = false;
  $("#conversation-list").addEventListener("pointerdown", event => {
    const row = event.target.closest("[data-open-conversation]");
    if (!row || event.pointerType === "mouse") return;
    longPressUsed = false;
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => {
      longPressUsed = true;
      const member = state.conversations.find(c => c.id === row.dataset.openConversation);
      if (!member) return;
      state.contextUser = member;
      const menu = $("#member-context-menu");
      menu.innerHTML = '<button data-member-action="open">Open conversation</button><button data-member-action="profile">View profile</button><button data-member-action="block">' + (member.is_blocked ? "Unblock member" : "Block member") + '</button>';
      menu.style.left = Math.max(8, Math.min(event.clientX || 20, window.innerWidth - 210)) + "px";
      menu.style.top = Math.max(8, Math.min(event.clientY || 80, window.innerHeight - 180)) + "px";
      menu.hidden = false;
    }, 550);
  });
  ["pointerup","pointercancel","pointerleave"].forEach(type => $("#conversation-list").addEventListener(type, () => clearTimeout(longPressTimer)));
  $("#conversation-list").addEventListener("click", event => { if(longPressUsed){event.preventDefault();event.stopImmediatePropagation();longPressUsed=false;} }, true);
  $("#active-members-list").addEventListener("click", event => { if(longPressUsed){event.preventDefault();event.stopImmediatePropagation();longPressUsed=false;} }, true);
  $("#active-members-list").addEventListener("pointerdown", event => {
    const row=event.target.closest("[data-open-conversation]"); if(!row || event.pointerType==="mouse")return;
    longPressUsed=false; clearTimeout(longPressTimer);
    longPressTimer=setTimeout(()=>{longPressUsed=true;const member=state.conversations.find(c=>c.id===row.dataset.openConversation);if(!member)return;state.contextUser=member;const menu=$("#member-context-menu");menu.innerHTML='<button data-member-action="open">Open conversation</button><button data-member-action="profile">View profile</button><button data-member-action="block">'+(member.is_blocked?"Unblock member":"Block member")+'</button>';menu.style.left="16px";menu.style.top="120px";menu.hidden=false;},550);
  });
  ["pointerup","pointercancel","pointerleave"].forEach(type=>$("#active-members-list").addEventListener(type,()=>clearTimeout(longPressTimer)));
  $("#conversation-list").addEventListener("contextmenu", event => {
    const row = event.target.closest("[data-open-conversation]");
    if (!row) return;
    event.preventDefault();
    const member = state.conversations.find(c => c.id === row.dataset.openConversation);
    if (!member) return;
    state.contextUser = member;
    const menu = $("#member-context-menu");
    menu.innerHTML = '<button data-member-action="open">Open conversation</button><button data-member-action="profile">View profile</button><button data-member-action="block">' + (member.is_blocked ? "Unblock member" : "Block member") + '</button>';
    menu.style.left = Math.max(8, Math.min(event.clientX, window.innerWidth - 210)) + "px";
    menu.style.top = Math.max(8, Math.min(event.clientY, window.innerHeight - 180)) + "px";
    menu.hidden = false;
  });
  $("#member-context-menu").addEventListener("click", async event => {
    const action = event.target.closest("[data-member-action]")?.dataset.memberAction;
    const member = state.contextUser;
    if (!action || !member) return;
    $("#member-context-menu").hidden = true;
    try {
      if (action === "open") await openConversation(member.id);
      if (action === "profile") {
        const data = await request("/api/workspace/members/" + encodeURIComponent(member.user_id) + "/profile");
        const p = data.profile || {}, box = $("#member-profile-content");
        box.textContent = "";
        [["Name",p.display_name || p.username],["Username","@" + (p.username || "")],["Headline",p.headline],["About",p.bio],["Location",[p.city,p.country].filter(Boolean).join(", ")],["Skills",Array.isArray(p.skills)?p.skills.join(", "):""]].forEach(([label,value]) => { if(value){const line=document.createElement("p");const strong=document.createElement("strong");strong.textContent=label+": ";line.append(strong,document.createTextNode(value));box.append(line);} });
        $("#member-profile-modal").hidden = false;
      }
      if (action === "block") {
        if (!confirm(member.is_blocked ? "Unblock this member?" : "Block this member?")) return;
        await request("/api/messages/blocks/" + encodeURIComponent(member.user_id), {method:member.is_blocked ? "DELETE" : "POST"});
        member.is_blocked = !member.is_blocked;
        renderConversations();
      }
    } catch(error) { status(error.message,"error"); }
  });
  $("#member-profile-close").addEventListener("click", () => { $("#member-profile-modal").hidden = true; });
  $("#member-search-results").addEventListener("click", (event) => {
    const button = event.target.closest("[data-start-conversation]");
    if (button) startConversation(button.dataset.startConversation).catch(e => status(e.message,"error"));
  });
  $("#member-search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    ++state.searchRequest;
    renderConversations();
    searchTimer = setTimeout(() => searchPeople($("#member-search").value).catch(e => status(e.message,"error")), 250);
  });
  $("#chat-filters").addEventListener("click", event => {
    const button = event.target.closest("[data-chat-filter]");
    if (!button) return;
    state.filter = button.dataset.chatFilter;
    $("#chat-filters").querySelectorAll("[data-chat-filter]").forEach(chip => {
      const active = chip === button;
      chip.classList.toggle("active", active);
      chip.setAttribute("aria-pressed", String(active));
    });
    renderConversations();
  });
  $("#message-thread").addEventListener("click", async (event) => {
    if (event.target.closest("[data-retry-thread]")) { await refreshThread({ forceBottom: true }); return; }
    const remove = event.target.closest("[data-delete-message]");
    const report = event.target.closest("[data-report-message]");
    if (remove) {
      if (!confirm("Delete this message for everyone in the conversation?")) return;
      try {
        await request("/api/messages/messages/" + encodeURIComponent(remove.dataset.deleteMessage), { method:"DELETE" });
        await refreshThread();
      } catch (error) { status(error.message,"error"); }
      return;
    }
    if (report) {
      const reason = prompt("Report reason: spam, harassment, hate, threats, inappropriate, or other", "other");
      if (!reason) return;
      const normalized = reason.trim().toLowerCase();
      if (!["spam","harassment","hate","threats","inappropriate","other"].includes(normalized)) {
        status("Enter one of the listed report reasons.", "error");
        return;
      }
      const details = prompt("Additional details (optional):", "") || "";
      try {
        await request("/api/messages/messages/" + encodeURIComponent(report.dataset.reportMessage) + "/report", { method:"POST", body:{ reason:normalized, details } });
        status("Message report submitted for review.", "success");
      } catch (error) { status(error.message,"error"); }
    }
  });
  $("#chat-options-toggle").addEventListener("click", openChatMenu);
  $("#chat-options-menu").addEventListener("click", async (event) => {
    const action = event.target.closest("[data-chat-action]")?.dataset.chatAction;
    if (!action) return;
    closeChatMenu();
    try {
      if (action === "report") reportLatestIncoming();
      if (action === "block") {
        if (!state.activeUser) return;
        if (state.activeUser.is_blocked) {
          if (!confirm("Unblock this member? Messaging may resume if the connection is still accepted.")) return;
          await request("/api/messages/blocks/" + encodeURIComponent(state.activeUser.user_id), { method:"DELETE" });
          state.activeUser.is_blocked = false;
          $("#message-compose").hidden = false;
          $("#chat-block-action").textContent = "Block member";
          status("Member unblocked.", "success");
        } else {
          if (!confirm("Block this member? They will no longer be able to message you.")) return;
          await request("/api/messages/blocks/" + encodeURIComponent(state.activeUser.user_id), { method:"POST" });
          status("Member blocked. Messaging between these accounts is disabled.", "success");
          $("#message-compose").hidden = true;
          state.activeUser.is_blocked = true;
          $("#chat-block-action").textContent = "Unblock member";
        }
      }
      if (action === "theme") chooseChatTheme();
      if (action === "copy-last") await copyLatestMessage();
      if (action === "paste") await pasteFromClipboard();
      if (action === "export") await exportConversation();
    } catch (error) { status(error.message, "error"); }
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".menu-wrap")) closeChatMenu();
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeChatMenu(); });
  try { applyChatTheme(localStorage.getItem("linkup-chat-theme") || "default"); } catch (_) { applyChatTheme("default"); }
  $("#mobile-inbox-back").addEventListener("click", () => {
    ++state.threadRequest;
    state.activeId = null;
    state.activeUser = null;
    shell.classList.remove("chat-open");
    document.body.classList.remove("chat-open");
    closeChatMenu();
    $("#active-contact-name").textContent = "Choose a conversation";
    $("#active-contact-meta").textContent = "Your direct conversations appear here.";
    $("#active-contact-avatar").textContent = "?";
    $("#message-compose").hidden = true;
    $("#message-thread").innerHTML = '<div class="message-empty"><span class="empty-chat-icon">↗</span><strong>Your conversations, in one place</strong><span>Select a chat to open the conversation.</span></div>';
    renderConversations();
  });
  async function init() {
    try {
      const auth = await fetch(apiBase + "/api/auth/me", { credentials:"include", headers:{Accept:"application/json"} });
      if (!auth.ok) { window.location.replace("login.html"); return; }
      const user = await auth.json();
      window.LINKUP_CURRENT_USER_ID = user.user?.id || user.id || "";
      await loadConversations();
      const pingPresence = () => request("/presence", {method:"POST", body:{}}).catch(() => {});
      pingPresence();
      state.presencePoll = setInterval(pingPresence, 30000);
      connectRealtime();
      state.poll = setInterval(() => {
        if (document.hidden) return;
        loadConversationSummaryOnly().catch(() => {});
        refreshThread().catch(() => {});
      }, 6000);
    } catch (error) { status(error.message, "error"); }
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !realtimeSocket) connectRealtime();
    if (document.hidden || !state.activeId) return;
    loadConversationSummaryOnly().catch(() => {});
    refreshThread().catch(() => {});
  });
  window.addEventListener("beforeunload", () => { if (state.poll) clearInterval(state.poll); if (state.presencePoll) clearInterval(state.presencePoll); clearTimeout(realtimeTimer); if (realtimeSocket) realtimeSocket.close(); });
  const legacyLogout = $("#logout-link");
  if (legacyLogout) legacyLogout.addEventListener("click", async () => {
    try { await request("/api/auth/logout", { method:"POST", body:{} }); } catch (_) {}
    window.location.replace("login.html");
  });
  init();
})();
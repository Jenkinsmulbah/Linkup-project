(() => {
  "use strict";
  const apiBase = String(window.LINKUP_API_BASE_URL || "").replace(/\/$/, "");
  const $ = (s) => document.querySelector(s);
  const shell = $("#messenger-shell");
  const state = { conversations: [], activeId: null, activeUser: null, threadMessages: [], poll: null, threadRequest: 0, threadInFlight: null, searchRequest: 0, filter: "all", imageObjectUrls: [] };
  let summaryLoadPromise = null;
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
  async function request(path, options = {}, csrfRetry = false) {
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
    if (response.status === 403 && data.code === "CSRF_EXPIRED" && method !== "GET" && !csrfRetry) {
      csrfToken = "";
      return request(path, options, true);
    }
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
  const latencyTestEnabled = new URLSearchParams(location.search).get("latencyTest") === "1";
  const latencyStorageKey = "linkup-message-latency-v1";
  const latencyPending = new Map();
  let latencyNetwork = "wifi";
  let latencySamples = [];
  try { latencySamples = JSON.parse(localStorage.getItem(latencyStorageKey) || "[]"); if (!Array.isArray(latencySamples)) latencySamples = []; } catch (_) { latencySamples = []; }
  function saveLatencySamples() { try { localStorage.setItem(latencyStorageKey, JSON.stringify(latencySamples.slice(-1000))); } catch (_) {} }
  function updateLatencyPanel() {
    const panel = document.getElementById("linkup-latency-panel"); if (!panel) return;
    const good = latencySamples.filter(x => x.outcome === "ack").map(x => x.latencyMs).sort((a,b) => a-b);
    const failed = latencySamples.filter(x => x.outcome !== "ack").length;
    const p = q => good.length ? Math.round(good[Math.min(good.length-1, Math.ceil(good.length*q)-1)]) + " ms" : "—";
    panel.querySelector("[data-latency-summary]").textContent = "Acked: " + good.length + " · Failed: " + failed + " · Pending: " + latencyPending.size + " · Median: " + p(.5) + " · p95: " + p(.95);
    panel.querySelector("[data-latency-network]").textContent = "Network label: " + (latencyNetwork === "wifi" ? "Wi-Fi" : "Mobile data");
  }
  function recordLatency(item) { latencySamples.push({ ...item, recordedAt: new Date().toISOString() }); latencySamples = latencySamples.slice(-1000); saveLatencySamples(); updateLatencyPanel(); }
  function acknowledgeRenderedMessage(message, conversationId) {
    if (!message || !message.id || !message.client_message_id || message.sender_user_id === window.LINKUP_CURRENT_USER_ID || !conversationId) return;
    requestAnimationFrame(() => requestAnimationFrame(() => request("/api/messages/conversations/" + encodeURIComponent(conversationId) + "/messages/" + encodeURIComponent(message.id) + "/displayed", { method: "POST", body: { clientMessageId: message.client_message_id, visibility: document.visibilityState || "visible", network: latencyNetwork } }).catch(error => console.warn("[LINKUP latency] acknowledgement failed", error.message))));
  }
  function initializeLatencyPanel() {
    if (!latencyTestEnabled || document.getElementById("linkup-latency-panel")) return;
    const panel = document.createElement("aside"); panel.id = "linkup-latency-panel";
    panel.style.cssText = "position:fixed;z-index:99999;left:8px;right:8px;top:72px;background:#101820;color:#fff;border:1px solid #536273;border-radius:10px;padding:10px;font:12px/1.45 system-ui;box-shadow:0 4px 18px #0008";
    panel.innerHTML = '<strong>LINKUP latency test</strong><div data-latency-summary style="margin:5px 0"></div><div data-latency-network style="margin-bottom:7px"></div><button type="button" data-latency-toggle>Switch network label</button> <button type="button" data-latency-export>Export CSV</button> <button type="button" data-latency-reset>Reset</button>';
    document.body.appendChild(panel);
    panel.querySelector("[data-latency-toggle]").addEventListener("click", () => { latencyNetwork = latencyNetwork === "wifi" ? "mobile" : "wifi"; updateLatencyPanel(); });
    panel.querySelector("[data-latency-export]").addEventListener("click", () => { const cols = ["recordedAt","clientMessageId","conversationId","network","recipientNetwork","outcome","latencyMs","senderVisibility","recipientVisibility","reason"]; const csv = [cols.join(","), ...latencySamples.map(row => cols.map(k => '"' + String(row[k] == null ? "" : row[k]).replace(/"/g, '""') + '"').join(","))].join("\n"); const url = URL.createObjectURL(new Blob([csv], {type:"text/csv"})); const a = document.createElement("a"); a.href=url; a.download="linkup-latency-"+Date.now()+".csv"; a.click(); URL.revokeObjectURL(url); });
    panel.querySelector("[data-latency-reset]").addEventListener("click", () => { if (!confirm("Clear latency results on this device?")) return; latencySamples=[]; saveLatencySamples(); updateLatencyPanel(); });
    updateLatencyPanel();
  }
  if (latencyTestEnabled) initializeLatencyPanel();
  function renderMessages(messages, options = {}) {
    state.threadMessages = Array.isArray(messages) ? messages.slice(-80) : [];
    messages = state.threadMessages;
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
      const voiceBars = [18,30,44,26,58,36,72,42,24,60,34,78,48,28,64,38,82,46,30,68,40,74,32,56,24,66,38,52,28,44,20,34].map(height => '<i style="height:' + height + '%"></i>').join('');
      const attachment = attachmentUrl && attachmentType.startsWith("audio/")
        ? '<div class="message-voice-note" data-voice-player><audio preload="metadata" crossorigin="use-credentials" src="'+attachmentUrl+'?inline=1"></audio><button type="button" class="voice-play-button" data-voice-play aria-label="Play voice message">▶</button><div class="voice-player-main"><div class="voice-waveform-wrap"><div class="voice-waveform">'+voiceBars+'</div><input class="voice-seek" data-voice-seek type="range" min="0" max="0" step="0.1" value="0" aria-label="Seek voice message"></div><span class="voice-player-time" data-voice-time>0:00</span></div><button type="button" class="voice-speed-button" data-voice-speed>1×</button></div>'
        : inlineImageUrl
          ? '<a class="message-image-attachment" href="#" data-image-open aria-label="Open image '+escapeHtml(m.attachment_name||"shared image")+'"><img data-attachment-src="'+inlineImageUrl+'" alt="'+escapeHtml(m.attachment_name||"Shared image")+'" loading="lazy" decoding="async"><small>'+escapeHtml(m.attachment_name||"Image")+'</small></a>'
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
    initVoicePlayers();
    state.imageObjectUrls.forEach(url => URL.revokeObjectURL(url));
    state.imageObjectUrls = [];
    const stickToBottom = Boolean(options.forceBottom || wasAtBottom);
    container.dataset.stickToBottom = stickToBottom ? "1" : "0";
    if (stickToBottom) {
      container.scrollTop = container.scrollHeight;
      requestAnimationFrame(() => { if (container.dataset.stickToBottom === "1") container.scrollTop = container.scrollHeight; });
    } else container.scrollTop = previousScrollTop;
    loadInlineImages(container);
    if (state.activeId) messages.forEach(message => acknowledgeRenderedMessage(message, state.activeId));
  }
  function appendRealtimeMessage(message, options = {}) {
    if (!message || !message.id || !state.activeId) return;
    if (state.threadMessages.some(item => item.id === message.id)) return;
    const senderName = message.sender_user_id === window.LINKUP_CURRENT_USER_ID
      ? "You"
      : (state.activeUser?.display_name || state.activeUser?.username || message.sender_name || "Member");
    const next = [...state.threadMessages, { ...message, sender_name: senderName }]
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
      .slice(-80);
    renderMessages(next, { forceBottom: options.forceBottom !== false });
  }
  async function loadInlineImages(container) {
    const images = Array.from(container.querySelectorAll("img[data-attachment-src]"));
    await Promise.all(images.map(async img => {
      const source = img.dataset.attachmentSrc;
      if (!source) return;
      try {
        const response = await fetch(source, { credentials: "include", cache: "no-store" });
        if (!response.ok) throw new Error("Image request failed (HTTP " + response.status + ").");
        const blob = await response.blob();
        if (!img.isConnected) return;
        const objectUrl = URL.createObjectURL(blob);
        const imageLink = img.closest(".message-image-attachment");
        if (imageLink) imageLink.href = objectUrl;
        state.imageObjectUrls.push(objectUrl);
        img.addEventListener("load", () => {
          URL.revokeObjectURL(objectUrl);
          state.imageObjectUrls = state.imageObjectUrls.filter(item => item !== objectUrl);
          if (container.dataset.stickToBottom === "1") container.scrollTop = container.scrollHeight;
        }, { once: true });
        img.addEventListener("error", () => {
          URL.revokeObjectURL(objectUrl);
          state.imageObjectUrls = state.imageObjectUrls.filter(item => item !== objectUrl);
          img.closest(".message-image-attachment")?.classList.add("image-load-failed");
        }, { once: true });
        img.src = objectUrl;
      } catch (error) {
        img.closest(".message-image-attachment")?.classList.add("image-load-failed");
        console.error("[LINKUP messaging] Inline image could not be loaded", error);
      }
    }));
  }
  async function openMemberProfile(member) {
    if (!member?.user_id) return;
    const data = await request("/api/workspace/members/" + encodeURIComponent(member.user_id) + "/profile");
    const p = data.profile || {}, box = $("#member-profile-content");
    box.textContent = "";
    [["Name",p.display_name || p.username],["Username","@" + (p.username || "")],["Headline",p.headline],["About",p.bio],["Location",[p.city,p.country].filter(Boolean).join(", ")],["Skills",Array.isArray(p.skills)?p.skills.join(", "):""]].forEach(([label,value]) => {
      if(value){const line=document.createElement("p");const strong=document.createElement("strong");strong.textContent=label+": ";line.append(strong,document.createTextNode(value));box.append(line);}
    });
    $("#member-profile-modal").hidden = false;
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
    $("#active-contact-name").disabled = !c?.user_id;
    $("#active-contact-avatar").disabled = !c?.user_id;
    $("#active-contact-name").dataset.profileUserId = c?.user_id || "";
    $("#active-contact-avatar").dataset.profileUserId = c?.user_id || "";
    $("#active-contact-name").setAttribute("aria-label", c ? "View " + name + "'s profile" : "No member selected");
    $("#active-contact-avatar").setAttribute("aria-label", c ? "View " + name + "'s profile" : "No member selected");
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
    if (!conversationId || state.threadInFlight === conversationId) return;
    const requestId = ++state.threadRequest;
    state.threadInFlight = conversationId;
    try {
      const data = await request("/api/messages/conversations/" + encodeURIComponent(conversationId) + "/messages");
      // Ignore late responses after the member switches to another conversation.
      if (requestId !== state.threadRequest || conversationId !== state.activeId) return;
      renderMessages(data.messages || [], options);
      // The thread is ready; update the sidebar without delaying chat readiness.
      loadConversationSummaryOnly().catch(() => {});
    } catch (error) {
      if (requestId === state.threadRequest && conversationId === state.activeId) {
        status(error.message, "error");
        $("#message-thread").innerHTML = '<div class="message-empty message-load-error" role="alert"><strong>Could not load this conversation</strong><span>' + escapeHtml(error.message) + '</span><button type="button" class="btn btn-secondary" data-retry-thread>Try again</button></div>';
      }
    } finally {
      if (state.threadInFlight === conversationId) state.threadInFlight = null;
    }
  }
  async function loadConversationSummaryOnly() {
    if (summaryLoadPromise) return summaryLoadPromise;
    summaryLoadPromise = (async () => {
      const data = await request("/api/messages/conversations");
      state.conversations = data.conversations || [];
      renderConversations();
    })();
    try { await summaryLoadPromise; }
    finally { summaryLoadPromise = null; }
  }
  async function startConversation(userId) {
    const data = await request("/api/messages/conversations", { method:"POST", body:{ userId } });
    await loadConversationSummaryOnly();
    await openConversation(data.conversationId);
    $("#member-search-results").innerHTML = "";
    $("#member-search").value = "";
  }
  // Workspace member cards can open an existing or new direct conversation.
  window.LINKUP_START_CONVERSATION = userId => startConversation(String(userId || ""));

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
      try{
        const result=await uploadAttachment(file);
        status("File shared.","success");
        if(state.activeId===conversationId&&result.message)appendRealtimeMessage(result.message,{forceBottom:true});
        loadConversationSummaryOnly().catch(()=>{});
      } catch(error){status(error.message,"error");}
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
  let activeVoiceRecorder=null, activeVoiceStream=null, voiceChunks=[], voiceStartedAt=0, voiceTimer=null, voiceFrame=0, voiceAnalyser=null, voiceAudioContext=null, voiceMode="idle", voiceLocked=false, voiceStartPoint=null, voiceConversationId=null;
  const voicePanel=$("#voice-recording-panel"), voiceCanvas=$("#voice-recording-waveform"), voiceMic=$("#message-microphone");
  const voicePause=$("#voice-pause"), voiceSend=$("#voice-send"), voiceCancel=$("#voice-cancel");
  const voiceTime=$("#voice-recording-time"), voiceHint=$("#voice-recording-hint"), voiceStop=$("#voice-stop"), voicePreviewAudio=$("#voice-recording-preview");
  let pendingVoiceFile=null,pendingVoiceUrl=null,voicePausedMs=0,voicePauseStartedAt=0;
  const voiceMaxBytes=5*1024*1024;
  function formatVoiceTime(seconds){const s=Math.max(0,Math.floor(seconds||0));return Math.floor(s/60)+":"+String(s%60).padStart(2,"0");}
  function stopVoiceVisuals(){
    if(voiceTimer){clearInterval(voiceTimer);voiceTimer=null;}
    if(voiceFrame){cancelAnimationFrame(voiceFrame);voiceFrame=0;}
    if(voiceAudioContext){voiceAudioContext.close().catch(()=>{});voiceAudioContext=null;}
    voiceAnalyser=null;
  }
  function resetVoiceRecorder(){
    stopVoiceVisuals();activeVoiceStream?.getTracks().forEach(track=>track.stop());activeVoiceStream=null;activeVoiceRecorder=null;voiceChunks=[];voiceMode="idle";voiceLocked=false;voiceStartPoint=null;voiceConversationId=null;
    voicePanel.hidden=true;voicePanel.classList.remove("is-holding","will-cancel");voicePreviewAudio.pause();voicePreviewAudio.removeAttribute("src");voicePreviewAudio.load();voiceMic.hidden=false;voiceMic.disabled=false;voiceMic.classList.remove("is-recording","is-locked");voiceMic.dataset.recording="false";
    voiceMic.setAttribute("aria-label","Hold to record a voice message");voiceMic.title="Hold to record; slide up to lock";
    voicePause.hidden=false;voiceStop.hidden=false;voiceSend.hidden=true;voiceCanvas.hidden=false;voicePreviewAudio.hidden=true;voicePreviewAudio.removeAttribute("src");if(pendingVoiceUrl){URL.revokeObjectURL(pendingVoiceUrl);pendingVoiceUrl=null;}pendingVoiceFile=null;voicePause.textContent="Pause";voicePause.setAttribute("aria-label","Pause recording");voiceTime.textContent="0:00";voiceHint.textContent="Hold the microphone to record · Slide up to lock";
    voiceCanvas?.getContext("2d")?.clearRect(0,0,voiceCanvas.width,voiceCanvas.height);
  }
  function drawVoiceWaveform(){
    if(!voiceAnalyser||!voiceCanvas)return;
    const ctx=voiceCanvas.getContext("2d"),buffer=new Uint8Array(voiceAnalyser.fftSize),w=voiceCanvas.width,h=voiceCanvas.height;
    voiceAnalyser.getByteTimeDomainData(buffer);ctx.clearRect(0,0,w,h);ctx.fillStyle="currentColor";
    const bars=48,step=Math.max(1,Math.floor(buffer.length/bars)),barW=3,gap=(w-bars*barW)/(bars-1);
    for(let i=0;i<bars;i++){const sample=buffer[i*step]||128;const amplitude=Math.max(3,Math.abs(sample-128)*0.62);ctx.globalAlpha=0.35+Math.min(0.65,amplitude/40);ctx.fillRect(i*(barW+gap),(h-amplitude)/2,barW,amplitude);}
    ctx.globalAlpha=1;if((voiceMode==="recording"||voiceMode==="locked")&&activeVoiceRecorder?.state==="recording")voiceFrame=requestAnimationFrame(drawVoiceWaveform);
  }
  function lockVoiceRecording(){
    if(voiceMode!=="recording"||voiceLocked)return;voiceLocked=true;voiceMode="locked";voiceMic.hidden=true;voicePanel.hidden=false;
    voiceHint.textContent="Recording is locked. Stop to preview, delete, or send your voice message.";voicePanel.classList.remove("is-holding");voiceMic.classList.add("is-locked");
  }
  async function startVoiceRecording(){
    if(voiceMode!=="idle")return;
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){status("Voice recording is not supported by this browser.","error");return;}
    if(!state.activeId){status("Open a conversation before recording.","info");return;}
    try{
      activeVoiceStream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
      voiceConversationId=state.activeId;
      const preferred=["audio/webm;codecs=opus","audio/webm","audio/mp4","audio/ogg;codecs=opus"].find(type=>MediaRecorder.isTypeSupported(type));
      activeVoiceRecorder=new MediaRecorder(activeVoiceStream,preferred?{mimeType:preferred}:undefined);
      voiceChunks=[];voiceStartedAt=Date.now();voicePausedMs=0;voicePauseStartedAt=0;voiceMode="recording";voiceLocked=false;
      const recorder=activeVoiceRecorder;
      recorder.addEventListener("dataavailable",event=>{if(event.data?.size)voiceChunks.push(event.data);});
      recorder.addEventListener("error",event=>{status(event.error?.message||"Voice recording failed.","error");resetVoiceRecorder();});
      recorder.addEventListener("stop",async()=>{
        const chunks=voiceChunks.slice(),mime=(recorder.mimeType||"audio/webm").split(";")[0],conversationId=voiceConversationId,wasCancelled=voiceMode==="cancelling";
        resetVoiceRecorder();if(wasCancelled){status("Voice recording discarded.","info");return;}
        if(!chunks.length){status("No audio was recorded.","error");return;}
        const blob=new Blob(chunks,{type:mime});if(blob.size>voiceMaxBytes){status("This voice message exceeds the 5 MB limit. Record a shorter message.","error");return;}
        if(!blob.size){status("The recording was empty. Try again.","error");return;}
        const ext=mime==="audio/mp4"?"m4a":mime==="audio/ogg"?"ogg":mime==="audio/mpeg"?"mp3":"webm",file=new File([blob],"Voice message."+ext,{type:mime});
        voiceMic.disabled=true;
        try{
          await uploadAttachmentForConversation(file,conversationId);status("Voice message sent.","success");
          if(state.activeId===conversationId)await refreshThread({forceBottom:true});await loadConversationSummaryOnly();
        }catch(error){status(error.message,"error");}finally{voiceMic.disabled=false;}
      });
      try{const AudioContextClass=window.AudioContext||window.webkitAudioContext;if(AudioContextClass){voiceAudioContext=new AudioContextClass();const source=voiceAudioContext.createMediaStreamSource(activeVoiceStream);voiceAnalyser=voiceAudioContext.createAnalyser();voiceAnalyser.fftSize=256;source.connect(voiceAnalyser);}}catch(_){voiceAnalyser=null;}
      recorder.start(250);voiceMic.classList.add("is-recording");voiceMic.dataset.recording="true";voiceMic.setAttribute("aria-label","Recording voice message");voiceMic.title="Release to send; slide up to lock";
      voicePanel.hidden=false;voicePanel.classList.add("is-holding");voiceHint.textContent="Recording… slide up to lock, or release to send";
      voiceTimer=setInterval(()=>{const elapsed=(Date.now()-voiceStartedAt-voicePausedMs-(voiceMode==="paused"?Date.now()-voicePauseStartedAt:0))/1000;voiceTime.textContent=formatVoiceTime(elapsed);if(elapsed>=180){status("Recording reached the 3-minute limit and is being sent.","info");finishVoiceRecording("send");}},250);
      drawVoiceWaveform();
    }catch(error){resetVoiceRecorder();status(error.name==="NotAllowedError"?"Allow microphone access to record a voice message.":error.name==="NotFoundError"?"No microphone was found on this device.":error.message,"error");}
  }
  async function uploadAttachmentForConversation(file,conversationId){
    const current=state.activeId;state.activeId=conversationId;
    try{return await uploadAttachment(file);}finally{state.activeId=current;}
  }
  function finishVoiceRecording(action){
    if(!activeVoiceRecorder||activeVoiceRecorder.state==="inactive")return;
    voiceMode=action==="cancel"?"cancelling":"sending";if(action==="cancel")voiceChunks=[];
    try{activeVoiceRecorder.stop();}catch(_){resetVoiceRecorder();}
  }
  voiceMic.addEventListener("pointerdown",async event=>{
    if(event.button!==undefined&&event.button!==0)return;event.preventDefault();voiceStartPoint={x:event.clientX,y:event.clientY};
    try{voiceMic.setPointerCapture(event.pointerId);}catch(_){}await startVoiceRecording();if(!voiceStartPoint&&voiceMode==="recording")finishVoiceRecording("send");
  });
  voiceMic.addEventListener("pointermove",event=>{
    if(!voiceStartPoint||voiceMode!=="recording")return;const dx=event.clientX-voiceStartPoint.x,dy=event.clientY-voiceStartPoint.y;
    if(dx < -95){voiceHint.textContent="Release to cancel this recording";voicePanel.classList.add("will-cancel");}else voicePanel.classList.remove("will-cancel");
    if(dy < -75)lockVoiceRecording();
  });
  voiceMic.addEventListener("pointerup",()=>{
    if(!voiceStartPoint)return;voiceStartPoint=null;if(voiceMode==="recording")finishVoiceRecording(voicePanel.classList.contains("will-cancel")?"cancel":"send");voicePanel.classList.remove("will-cancel");
  });
  ["pointercancel","lostpointercapture"].forEach(type=>voiceMic.addEventListener(type,()=>{if(!voiceStartPoint)return;voiceStartPoint=null;if(voiceMode==="recording")finishVoiceRecording("cancel");}));
  voiceMic.addEventListener("click",event=>{if(event.detail!==0)return;if(voiceMode==="idle")startVoiceRecording().then(lockVoiceRecording);else if(voiceMode==="locked")finishVoiceRecording("send");});
  voicePause.addEventListener("click",()=>{
    if(!activeVoiceRecorder)return;
    if(activeVoiceRecorder.state==="recording"){activeVoiceRecorder.pause();voiceMode="paused";voicePauseStartedAt=Date.now();voicePause.textContent="Resume";voicePause.setAttribute("aria-label","Resume recording");voiceHint.textContent="Recording paused";}
    else if(activeVoiceRecorder.state==="paused"){activeVoiceRecorder.resume();voicePausedMs+=Date.now()-voicePauseStartedAt;voicePauseStartedAt=0;voiceMode="locked";voicePause.textContent="Pause";voicePause.setAttribute("aria-label","Pause recording");voiceHint.textContent="Recording is locked. Stop to preview, delete, or send your voice message.";drawVoiceWaveform();}
  });
  voiceStop.addEventListener("click",()=>finishVoiceRecording("preview"));
  voiceCancel.addEventListener("click",()=>{if(voiceMode==="preview"){resetVoiceRecorder();status("Voice recording discarded.","info");}else finishVoiceRecording("cancel");});
  async function sendPendingVoice(){
    if(!pendingVoiceFile||!voiceConversationId)return;
    const file=pendingVoiceFile,conversationId=voiceConversationId;voiceSend.disabled=true;
    try{await uploadAttachmentForConversation(file,conversationId);status("Voice message sent.","success");resetVoiceRecorder();if(state.activeId===conversationId)await refreshThread({forceBottom:true});await loadConversationSummaryOnly();}
    catch(error){status(error.message,"error");}
    finally{voiceSend.disabled=false;voiceMic.disabled=false;}
  }
  voiceSend.addEventListener("click",()=>{if(voiceMode==="preview")sendPendingVoice();else finishVoiceRecording("send");});
  document.addEventListener("visibilitychange",()=>{if(document.hidden&&activeVoiceRecorder?.state==="recording"&&voiceMode==="recording")lockVoiceRecording();});
  function initVoicePlayers(){
    document.querySelectorAll("[data-voice-player]").forEach(player=>{
      if(player.dataset.initialized)return;player.dataset.initialized="true";
      const audio=player.querySelector("audio"),play=player.querySelector("[data-voice-play]"),seek=player.querySelector("[data-voice-seek]"),time=player.querySelector("[data-voice-time]"),speed=player.querySelector("[data-voice-speed]");
      if(!audio||!play||!seek||!time||!speed)return;
      const update=()=>{const duration=Number.isFinite(audio.duration)?audio.duration:0;seek.max=String(duration||0);seek.value=String(audio.currentTime||0);time.textContent=formatVoiceTime(audio.currentTime)+(duration?" / "+formatVoiceTime(duration):"");const progress=duration?audio.currentTime/duration:0;const bars=player.querySelectorAll(".voice-waveform i");bars.forEach((bar,index)=>bar.classList.toggle("played",index/bars.length<progress));play.textContent=audio.paused?"▶":"Ⅱ";play.setAttribute("aria-label",audio.paused?"Play voice message":"Pause voice message");};
      play.addEventListener("click",()=>{if(audio.paused){document.querySelectorAll("[data-voice-player] audio").forEach(other=>{if(other!==audio)other.pause();});audio.play().catch(()=>status("Could not play this voice message.","error"));}else audio.pause();});
      audio.addEventListener("loadedmetadata",update);audio.addEventListener("timeupdate",update);audio.addEventListener("play",update);audio.addEventListener("pause",update);audio.addEventListener("ended",()=>{audio.currentTime=0;update();});
      seek.addEventListener("input",()=>{if(Number.isFinite(audio.duration))audio.currentTime=Number(seek.value);});
      speed.addEventListener("click",()=>{const speeds=[1,1.5,2],index=speeds.indexOf(audio.playbackRate),next=speeds[(index+1)%speeds.length];audio.playbackRate=next;speed.textContent=next+"×";});update();
    });
  }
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
        if (data.type === "message_displayed") {
          const pending = latencyPending.get(data.clientMessageId);
          if (pending) { clearTimeout(pending.timeout); latencyPending.delete(data.clientMessageId); recordLatency({ clientMessageId:data.clientMessageId, conversationId:data.conversationId, network:pending.network, outcome:"ack", latencyMs:Math.max(0,performance.now()-pending.tapAt), senderVisibility:pending.senderVisibility, recipientVisibility:data.visibility || "unknown", recipientNetwork:data.network || "unknown" }); }
          return;
        }
        if(data.type!=="direct_message")return;
        // Deliver the committed message directly over the authenticated socket.
        // Render immediately; reconcile/read-mark in the background.
        if(state.activeId&&state.activeId===data.conversationId) {
          if(data.message) appendRealtimeMessage(data.message);
          refreshThread().catch(()=>{});
        }
        loadConversationSummaryOnly().catch(()=>{});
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
    let clientMessageId = null, latencyMetric = null;
    sendButton.disabled=true;
    try{
      const conversationId=state.activeId;
      clientMessageId = window.crypto?.randomUUID?.() || (() => { const bytes = new Uint8Array(16); window.crypto.getRandomValues(bytes); bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128; const hex = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join(""); return hex.slice(0,8)+"-"+hex.slice(8,12)+"-"+hex.slice(12,16)+"-"+hex.slice(16,20)+"-"+hex.slice(20); })();
      latencyMetric = { tapAt:performance.now(), network:latencyNetwork, senderVisibility:document.visibilityState || "visible", timeout:null };
      latencyMetric.timeout = setTimeout(() => { if (!latencyPending.has(clientMessageId)) return; latencyPending.delete(clientMessageId); recordLatency({clientMessageId,conversationId,network:latencyMetric.network,outcome:"timeout",senderVisibility:latencyMetric.senderVisibility,recipientVisibility:"unknown",reason:"No acknowledgement within 15 seconds"}); }, 15000);
      latencyPending.set(clientMessageId, latencyMetric); updateLatencyPanel();
      const result=await request("/api/messages/conversations/"+encodeURIComponent(conversationId)+"/messages",{method:"POST",body:{body,clientMessageId}});
      messageField.value="";messageField.style.height="auto";updateComposerMode();
      if(state.activeId===conversationId) {
        if(result.message) appendRealtimeMessage(result.message,{forceBottom:true});
        loadConversationSummaryOnly().catch(()=>{});
      }
    }catch(error){
      status(error.message,"error");
      if (clientMessageId && latencyPending.has(clientMessageId)) { clearTimeout(latencyMetric?.timeout); latencyPending.delete(clientMessageId); recordLatency({clientMessageId,conversationId:state.activeId,network:latencyMetric?.network || latencyNetwork,outcome:"send_failed",senderVisibility:latencyMetric?.senderVisibility || document.visibilityState,recipientVisibility:"unknown",reason:error.message}); }
    }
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
      if (action === "profile") await openMemberProfile(member);
      if (action === "block") {
        if (!confirm(member.is_blocked ? "Unblock this member?" : "Block this member?")) return;
        await request("/api/messages/blocks/" + encodeURIComponent(member.user_id), {method:member.is_blocked ? "DELETE" : "POST"});
        member.is_blocked = !member.is_blocked;
        renderConversations();
      }
    } catch(error) { status(error.message,"error"); }
  });
  $("#member-profile-close").addEventListener("click", () => { $("#member-profile-modal").hidden = true; });
  $(".chat-header").addEventListener("click", event => {
    const trigger = event.target.closest("#active-contact-name, #active-contact-avatar");
    if (!trigger || trigger.disabled) return;
    event.preventDefault();
    const userId = trigger.dataset.profileUserId;
    const member = (state.activeUser?.user_id === userId ? state.activeUser : null)
      || state.conversations.find(item => item.user_id === userId);
    if (member) openMemberProfile(member).catch(error => status(error.message, "error"));
    else status("This member's profile is not available. Reopen the conversation and try again.", "error");
  }, true);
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
    $("#active-contact-name").disabled = true;
    $("#active-contact-avatar").disabled = true;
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
      // Realtime delivers prompt updates; this slower poll is a recovery fallback.
      // Refreshing the thread also refreshes the conversation list, so do not issue
      // a second duplicate list request on every tick.
      state.poll = setInterval(() => {
        if (document.hidden) return;
        if (state.activeId) refreshThread().catch(() => {});
        else loadConversationSummaryOnly().catch(() => {});
      }, 12000);
    } catch (error) { status(error.message, "error"); }
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !realtimeSocket) connectRealtime();
    if (document.hidden) return;
    if (state.activeId) refreshThread().catch(() => {});
    else loadConversationSummaryOnly().catch(() => {});
  });
  window.addEventListener("beforeunload", () => { if (state.poll) clearInterval(state.poll); if (state.presencePoll) clearInterval(state.presencePoll); clearTimeout(realtimeTimer); if (realtimeSocket) realtimeSocket.close(); });
  const legacyLogout = $("#logout-link");
  if (legacyLogout) legacyLogout.addEventListener("click", async () => {
    try { await request("/api/auth/logout", { method:"POST", body:{} }); } catch (_) {}
    window.location.replace("login.html");
  });
  init();
})();
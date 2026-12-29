(() => {
  "use strict";
  const API = String(window.LINKUP_API_BASE_URL || "").replace(/\/$/, "");
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  let csrfToken = "";
  let currentUser = null;
  let profile = null;
  let activeCommunity = null;
  let activeCommunityChannel = null;
  let activeCommunityRole = "member";
  let communityPage = 1;
  let communityMembershipFilter = "all";
  let communityMembersCache = [];

  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
  }[ch]));

  function alertMessage(message, kind = "info") {
    const node = $("#workspace-alert");
    node.textContent = message;
    node.dataset.kind = kind;
    node.hidden = false;
    const content = $(".workspace-content");
    if (document.body.classList.contains("chat-open")) {
      content?.scrollTo({ top: 0, behavior: "smooth" });
    } else if (content && getComputedStyle(content).overflowY !== "visible") {
      content.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      node.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  async function request(path, options = {}, csrfRetry = false) {
    if (!API) throw new Error("The LINKUP API address is not configured.");
    const method = (options.method || "GET").toUpperCase();
    const headers = { Accept: "application/json", ...(options.headers || {}) };
    if (options.body) headers["Content-Type"] = "application/json";
    if (method !== "GET") {
      if (!csrfToken) {
        const csrf = await fetch(API + "/api/auth/csrf", { credentials: "include", headers: { Accept: "application/json" } });
        const payload = await csrf.json().catch(() => ({}));
        if (!csrf.ok || !payload.csrfToken) throw new Error(payload.error || "Could not initialize secure requests.");
        csrfToken = payload.csrfToken;
      }
      headers["X-CSRF-Token"] = csrfToken;
    }
    const response = await fetch(API + path, {
      ...options, method, headers, credentials: "include",
      body: options.body ? JSON.stringify(options.body) : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 403 && data.code === "CSRF_EXPIRED" && method !== "GET" && !csrfRetry) {
      csrfToken = "";
      return request(path, options, true);
    }
    if (response.status === 401) {
      window.location.replace("login.html?next=workspace");
      throw new Error("Your session has expired. Please sign in again.");
    }
    if (!response.ok) throw new Error(data.error || "The request could not be completed.");
    return data;
  }

  function splitList(value, max) {
    return String(value || "").split(",").map(item => item.trim()).filter(Boolean).slice(0, max);
  }

  function switchView(name) {
    const sections = Array.from(document.querySelectorAll("[data-workspace-view]"));
    const destination = sections.find(section => section.dataset.workspaceView === name);
    if (!destination) {
      console.error("LINKUP navigation target does not exist:", name);
      alertMessage("That LINKUP screen is currently unavailable. Please refresh and try again.", "error");
      return false;
    }

    // querySelectorAll returns every matching section/navigation control.
    sections.forEach(section => { section.hidden = section !== destination; });
    Array.from(document.querySelectorAll(".workspace-nav[data-view]")).forEach(button => {
      const active = button.dataset.view === name;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });

    const sidebar = $(".workspace-sidebar");
    if (sidebar) sidebar.classList.remove("more-open");
    const moreToggle = $(".mobile-more-toggle");
    if (moreToggle) moreToggle.setAttribute("aria-expanded", "false");
    const content = $(".workspace-content");
    if (content) content.classList.toggle("chat-workspace", name === "chats");
    if (name !== "chats") {
      document.body.classList.remove("chat-open");
      $("#messenger-shell")?.classList.remove("chat-open");
    }
    const tabForView = ["notifications","announcements"].includes(name) ? "notifications"
      : ["communities","discussions","resources","member-profile"].includes(name) ? "communities"
      : ["projects","discover-projects","create-project","project-collaboration"].includes(name) ? "projects"
      : name === "chats" ? "chats" : name === "discover" ? "discover" : "";
    document.querySelectorAll(".app-bottom-tab[data-view]").forEach(tab => {
      const active = tab.dataset.view === tabForView;
      tab.classList.toggle("active", active);
      if (active) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    });
    const appMenu = $("#app-menu");
    const appMenuToggle = $("#app-menu-toggle");
    if (appMenu) appMenu.hidden = true;
    if (appMenuToggle) appMenuToggle.setAttribute("aria-expanded", "false");

    const loaders = {
      profile: loadProfile,
      "edit-profile": loadProfile,
      communities: () => { loadCommunities(); loadCommunityInvitations(); },
      discover: loadDiscover,
      "discover-projects": loadDiscoverProjects,
      projects: () => { loadProjects(); loadProjectInbox(); },
      connections: loadConnections,
      notifications: loadNotifications,
      settings: loadSettings
    };
    if (loaders[name]) {
      Promise.resolve().then(loaders[name]).catch(error => {
        console.error("LINKUP screen loader failed:", name, error);
        alertMessage("This screen could not load. Please try again.", "error");
      });
    }

    // Reset both possible scroll owners: the document on mobile and the
    // workspace panel on wider layouts. The destination section is not itself
    // the normal scrolling container.
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    const workspaceContent = $(".workspace-content");
    if (workspaceContent) workspaceContent.scrollTo({ top: 0, left: 0, behavior: "auto" });
    destination.scrollTop = 0;
    return true;
  }
  function profileProgress(p) {
    const checks = [
      ["Display name", Boolean(p.display_name)],
      ["Headline", Boolean(p.headline)],
      ["About you", Boolean(p.bio)],
      ["Location", Boolean(p.city || p.country)],
      ["Skills", (p.skills || []).length > 0],
      ["Interests", (p.interests || []).length > 0],
      ["Goals", (p.goals || []).length > 0]
    ];
    const done = checks.filter(([, ok]) => ok).length;
    $("#profile-progress-bar").style.width = Math.round(done / checks.length * 100) + "%";
    $("#profile-progress-text").textContent = done + " of " + checks.length + " profile details added";
    $("#profile-checks").innerHTML = checks.map(([label, ok]) => '<span class="' + (ok ? "done" : "") + '">' + (ok ? "✓ " : "○ ") + escapeHtml(label) + "</span>").join("");
  }

  function renderOverview(data) {
    profile = data.profile;
    const firstName = (profile.display_name || currentUser.username || "member").split(" ")[0];
    $("#welcome-heading").textContent = "Welcome, " + firstName + ".";
    $("#workspace-user-label").textContent = "@" + currentUser.username;
    $("#stat-projects").textContent = data.stats.projects;
    $("#stat-connections").textContent = data.stats.connections;
    $("#stat-requests").textContent = data.stats.incoming_requests;
    $("#stat-unread").textContent = data.stats.unread_notifications;
    const count = Number(data.stats.unread_notifications || 0);
    $("#notification-count").textContent = count;
    $("#notification-count").hidden = count === 0;
    profileProgress(profile);
    loadRecentNotifications();
  }

  async function refreshMessageBadge() {
    const badge = $("#message-count");
    if (!badge) return;
    try {
      const data = await request("/api/messages/conversations");
      const count = (data.conversations || []).reduce((total, conversation) => total + Number(conversation.unread_count || 0), 0);
      badge.textContent = count > 99 ? "99+" : String(count);
      badge.hidden = count === 0;
    } catch (_) {}
  }
  async function loadSettings() {
    $("#account-username").textContent = currentUser.username || "—";
    $("#account-email").textContent = currentUser.email || "—";
    try {
      const state = await request("/api/auth/mfa/status");
      $("#mfa-status-text").textContent = state.enabled
        ? "Authenticator-based MFA is enabled."
        : (state.required ? "MFA is required before privileged administration tools can be used." : "MFA is currently disabled. You can enable it to protect this account.");
      $("#mfa-enroll-form").hidden = state.enabled;
      $("#mfa-disable-form").hidden = !state.enabled;
    } catch (error) {
      $("#mfa-status-text").textContent = error.message || "Could not load MFA status.";
    }
  }

  async function loadProfile() {
    const form = $("#profile-form");
    if (!form) return;
    try {
      const data = await request("/api/workspace/profile");
      const p = data.profile || {};
      profile = p;
      for (const [field, key] of [["displayName","display_name"],["headline","headline"],["bio","bio"],["city","city"],["country","country"]]) {
        form.elements[field].value = p[key] || "";
      }
      for (const [field, key] of [["skills","skills"],["interests","interests"],["goals","goals"]]) {
        form.elements[field].value = Array.isArray(p[key]) ? p[key].join(", ") : "";
      }
      form.elements.discoverable.checked = Boolean(p.discoverable);
      window.LINKUP_AVATAR.setImage($("#profile-photo-current"), p.display_name || currentUser.username, p.profile_photo_url ? API + p.profile_photo_url : "", p.user_id);
      $("#profile-photo-remove").hidden = !p.has_profile_photo;
      form.elements.openToCollaborate.checked = Boolean(p.open_to_collaborate);
      if (!$("#profile-inline-preview").hidden) renderInlineProfilePreview();
    } catch (error) {
      alertMessage(error.message, "error");
    }
  }

  async function loadDiscover(query = "") {
    const container = $("#discover-results");
    container.innerHTML = '<div class="empty-state">Searching member profiles…</div>';
    try {
      const data = await request("/api/workspace/discover?q=" + encodeURIComponent(query));
      if (!data.people.length) {
        container.innerHTML = '<div class="empty-state">No public member profiles match that search yet. Try another skill or interest.</div>';
        return;
      }
      const ownId = String(currentUser?.id || currentUser?.user_id || "");
      const ownUsername = String(currentUser?.username || "").toLowerCase();
      const people = data.people.filter(person =>
        String(person.user_id) !== ownId &&
        (!ownUsername || String(person.username || "").toLowerCase() !== ownUsername)
      );
      if (!people.length) {
        container.innerHTML = '<div class="empty-state">No other public member profiles match that search yet. Try another skill or interest.</div>';
        return;
      }
      container.innerHTML = people.map(person => {
        const location = [person.city, person.country].filter(Boolean).join(", ");
        const tags = [...(person.skills || []), ...(person.interests || [])].slice(0, 7);
        return '<article class="member-card"><div class="member-card-heading"><div class="avatar avatar-initials" aria-hidden="true">' + escapeHtml(window.LINKUP_AVATAR.initials(person.display_name,person.username)) + '</div><div><h3>' + escapeHtml(person.display_name) + '</h3><div class="member-meta">@' + escapeHtml(person.username) + (location ? " · " + escapeHtml(location) : "") + '</div></div></div><p>' + escapeHtml(person.headline || "LINKUP member") + '</p><p>' + escapeHtml(person.bio || "This member has not added an introduction yet.") + '</p><div class="tag-row">' + tags.map(t => "<span>" + escapeHtml(t) + "</span>").join("") + '</div><div class="card-actions">' + (person.connection_status === "accepted" ? '<button class="btn btn-secondary btn-small" type="button" data-message-member="' + escapeHtml(person.user_id) + '">Message</button>' : person.connection_status === "pending" && person.connection_requester_id === currentUser.id ? '<span class="project-status">Request sent</span>' : person.connection_status === "pending" ? '<button class="btn btn-primary btn-small" data-respond="' + escapeHtml(person.connection_id) + '" data-status="accepted">Accept request</button>' : (person.open_to_collaborate ? '<button class="btn btn-primary btn-small" data-connect="' + escapeHtml(person.user_id) + '">Connect</button>' : '<span class="member-meta">Not currently open to collaboration</span>')) + '</div></article>';
      }).join("");
    } catch (error) { container.innerHTML = '<div class="empty-state">' + escapeHtml(error.message) + "</div>"; }
  }

  async function loadDiscoverProjects(query = "") {
    const container = $("#discover-project-results");
    container.innerHTML = '<div class="empty-state">Searching public projects…</div>';
    try {
      const data = await request("/api/workspace/discover/projects?q=" + encodeURIComponent(query));
      if (!data.projects.length) {
        container.innerHTML = '<div class="empty-state">No public projects are open for collaboration yet. Check back as members publish their work.</div>';
        return;
      }
      container.innerHTML = data.projects.map(p => `
        <article class="project-item">
          <div class="project-item-top"><div><h3>${escapeHtml(p.title)}</h3><div class="member-meta">Led by ${escapeHtml(p.owner_name || "LINKUP member")}${p.owner_headline ? " · " + escapeHtml(p.owner_headline) : ""}</div></div><span class="project-status">Open</span></div>
          <div class="member-meta">${escapeHtml(p.summary || "No summary provided")}</div>
          <p>${escapeHtml(p.description || "The project owner has not added a detailed description yet.")}</p>
          <div class="tag-row">${(p.skills_needed || []).map(t => "<span>" + escapeHtml(t) + "</span>").join("")}</div>
          <div class="card-actions"><button class="btn btn-secondary btn-small" type="button" data-connect="${escapeHtml(p.owner_user_id)}">Connect with project owner</button>${p.membership_status==="active" ? '<button class="btn btn-primary btn-small" type="button" data-project-space="'+escapeHtml(p.id)+'">Open team space</button>' : p.membership_status==="pending" ? '<span class="project-status">Request pending</span>' : '<button class="btn btn-primary btn-small" type="button" data-project-apply="'+escapeHtml(p.id)+'">Request to join</button>'}</div>
        </article>`).join("");
    } catch (error) { container.innerHTML = '<div class="empty-state">' + escapeHtml(error.message) + "</div>"; }
  }

  async function loadProjects() {
    const container = $("#my-projects");
    container.innerHTML = '<div class="empty-state">Loading your projects…</div>';
    try {
      const data = await request("/api/workspace/projects");
      $("#project-count").textContent = data.projects.length + (data.projects.length === 1 ? " project" : " projects");
      if (!data.projects.length) {
        container.innerHTML = '<div class="empty-state">You have not created a project yet. Start with an idea you want to develop.</div>';
        return;
      }
      container.innerHTML = data.projects.map(p => `
        <article class="project-item">
          <div class="project-item-top">
            <div><h3 data-project-space-name="${escapeHtml(p.id)}">${escapeHtml(p.title)}</h3><div class="member-meta">${escapeHtml(p.summary || "No summary added")}</div></div>
            <span class="project-status">${escapeHtml(String(p.status).replace("_", " "))}</span>
          </div>
          <p>${escapeHtml(p.description || "No project description yet.")}</p>
          <div class="tag-row">${(p.skills_needed || []).map(t => "<span>" + escapeHtml(t) + "</span>").join("")}</div>
          <div class="member-meta">${escapeHtml(p.visibility)} · Created ${escapeHtml(new Date(p.created_at).toLocaleDateString())}</div>
          <div class="card-actions"><button class="btn btn-primary btn-small" type="button" data-project-space="${escapeHtml(p.id)}">Manage team & discussion</button></div>
          <details class="project-edit">
            <summary>Edit project details</summary>
            <form class="project-edit-form" data-project-edit="${escapeHtml(p.id)}">
              <label>Project title<input name="title" maxlength="120" required value="${escapeHtml(p.title)}"></label>
              <label>Short summary<input name="summary" maxlength="240" value="${escapeHtml(p.summary || "")}"></label>
              <label>Project description<textarea name="description" maxlength="2000" rows="3">${escapeHtml(p.description || "")}</textarea></label>
              <label>Project objective<textarea name="objective" maxlength="1200" rows="3">${escapeHtml(p.objective || "")}</textarea></label>
              <label>Expected outcome<textarea name="expectedOutcome" maxlength="1200" rows="3">${escapeHtml(p.expected_outcome || "")}</textarea></label>
              <label>Skills needed<input name="skillsNeeded" value="${escapeHtml((p.skills_needed || []).join(", "))}" placeholder="Separate with commas"></label>
              <div class="form-grid">
                <label>Visibility<select name="visibility"><option value="private" ${p.visibility === "private" ? "selected" : ""}>Private</option><option value="public" ${p.visibility === "public" ? "selected" : ""}>Public</option></select></label>
                <label>Status<select name="status"><option value="draft" ${p.status === "draft" ? "selected" : ""}>Draft</option><option value="open" ${p.status === "open" ? "selected" : ""}>Open for collaborators</option><option value="in_progress" ${p.status === "in_progress" ? "selected" : ""}>In progress</option><option value="paused" ${p.status === "paused" ? "selected" : ""}>Paused</option><option value="completed" ${p.status === "completed" ? "selected" : ""}>Completed</option></select></label>
              </div>
              <div class="card-actions"><button class="btn btn-primary btn-small" type="submit">Save changes</button><button class="btn btn-secondary btn-small" type="button" data-project-delete="${escapeHtml(p.id)}">Delete project</button></div>
            </form>
          </details>
        </article>`).join("");
    } catch (error) { container.innerHTML = '<div class="empty-state">' + escapeHtml(error.message) + "</div>"; }
  }


  async function loadProjectInbox(){
    try{
      const [apps,invites]=await Promise.all([request("/api/workspace/my-project-applications"),request("/api/workspace/project-invitations")]);
      $("#my-project-applications").innerHTML=apps.applications.length?apps.applications.map(a=>'<article class="project-item"><div class="project-item-top"><strong>'+escapeHtml(a.title)+'</strong><span class="project-status">'+escapeHtml(a.status)+'</span></div><div class="member-meta">Updated '+new Date(a.updated_at).toLocaleDateString()+'</div>'+(a.status==="submitted"?'<button class="btn btn-secondary btn-small" type="button" data-withdraw-application="'+escapeHtml(a.id)+'" data-project-id="'+escapeHtml(a.project_id)+'">Withdraw application</button>':"")+'</article>').join(""):'<div class="empty-state">You have not submitted any project applications.</div>';
      $("#my-project-invitations").innerHTML=invites.invitations.length?invites.invitations.map(i=>'<article class="project-item"><strong>'+escapeHtml(i.title)+'</strong><div class="member-meta">Invited by '+escapeHtml(i.inviter_name)+' · '+escapeHtml(i.role.replace("_"," "))+'</div><div class="card-actions"><button class="btn btn-primary btn-small" type="button" data-invitation-response="'+escapeHtml(i.id)+'" data-status="accepted">Accept</button><button class="btn btn-secondary btn-small" type="button" data-invitation-response="'+escapeHtml(i.id)+'" data-status="declined">Decline</button></div></article>').join(""):'<div class="empty-state">No pending project invitations.</div>';
    }catch(error){$("#my-project-applications").innerHTML='<div class="empty-state">'+escapeHtml(error.message)+'</div>';}
  }


  async function openProjectSpace(projectId, backTo="projects") {
    const section=document.querySelector('[data-workspace-view="project-collaboration"]');
    section.dataset.backTo=backTo;
    switchView("project-collaboration");
    $("#project-space-title").textContent="Loading project…";
    $("#project-space-message-form").hidden=false;
    $("#project-space-team").innerHTML='<div class="empty-state">Loading team…</div>';
    $("#project-space-messages").innerHTML='<div class="empty-state">Loading discussion…</div>';
    try {
      const [team,discussion,detail,milestones]=await Promise.all([
        request("/api/workspace/projects/"+encodeURIComponent(projectId)+"/team"),
        request("/api/workspace/projects/"+encodeURIComponent(projectId)+"/discussion"),
        request("/api/workspace/projects/"+encodeURIComponent(projectId)),
        request("/api/workspace/projects/"+encodeURIComponent(projectId)+"/milestones")
      ]);
      section.dataset.projectId=projectId;
      const project=detail.project, isOwner=team.members.some(m=>m.role==="owner"&&m.user_id===currentUser.id), canManage=isOwner||team.members.some(m=>m.role==="co_lead"&&m.user_id===currentUser.id);
      $("#project-space-title").textContent=project.title;
      $("#project-space-summary").textContent=project.summary||"Project team workspace.";
      $("#project-space-team-count").textContent=team.members.length+" members";
      $("#project-space-objectives").innerHTML='<p><strong>Objective</strong><br>'+escapeHtml(project.objective||"Not specified.")+'</p><p><strong>Expected outcome</strong><br>'+escapeHtml(project.expected_outcome||"Not specified.")+'</p><p class="member-meta">Status: '+escapeHtml(project.status.replace("_"," "))+(project.archived_at?" · Archived":"")+'</p>';
      $("#project-space-team").innerHTML=team.members.map(m=>'<article class="project-item"><strong>'+escapeHtml(m.display_name)+'</strong><div class="member-meta">@'+escapeHtml(m.username)+' · '+escapeHtml(m.role)+'</div>'+(isOwner&&m.role!=="owner"?'<label>Role<select data-project-role="'+escapeHtml(m.user_id)+'"><option value="member" '+(m.role==="member"?"selected":"")+'>Member</option><option value="co_lead" '+(m.role==="co_lead"?"selected":"")+'>Co-lead</option></select></label><button class="btn btn-secondary btn-small" type="button" data-project-remove-member="'+escapeHtml(m.user_id)+'">Remove from team</button>':"")+'</article>').join("")||'<div class="empty-state">No team members yet.</div>';
      const requests=$("#project-space-requests-wrap");requests.hidden=!team.pendingRequests.length;
      $("#project-space-requests").innerHTML=team.pendingRequests.map(m=>'<article class="project-item"><strong>'+escapeHtml(m.display_name)+'</strong><div class="member-meta">@'+escapeHtml(m.username)+'</div><div class="card-actions"><button class="btn btn-primary btn-small" type="button" data-project-review="'+escapeHtml(m.user_id)+'" data-status="active">Approve</button><button class="btn btn-secondary btn-small" type="button" data-project-review="'+escapeHtml(m.user_id)+'" data-status="declined">Decline</button></div></article>').join("");
      $("#project-space-messages").innerHTML=discussion.messages.length?discussion.messages.map(m=>'<article class="project-item"><div class="project-item-top"><strong>'+escapeHtml(m.sender_name)+'</strong><span class="member-meta">'+new Date(m.created_at).toLocaleString()+'</span></div><p>'+escapeHtml(m.body)+'</p></article>').join(""):'<div class="empty-state">No team messages yet. Start the discussion.</div>';
      $("#project-space-message-form").dataset.projectId=projectId;
      $("#project-milestone-form").dataset.projectId=projectId;
      $("#project-invite-form").dataset.projectId=projectId;
      $("#project-milestone-form").hidden=!canManage;
      $("#project-invite-panel").hidden=!canManage;
      $("#project-lifecycle-actions").hidden=!isOwner;
      $("#project-applications-panel").hidden=!isOwner;
      $("#project-ownership-panel").hidden=false;
      $("#project-space-milestones").innerHTML=milestones.milestones.length?milestones.milestones.map(m=>'<article class="project-item"><div class="project-item-top"><strong>'+escapeHtml(m.title)+'</strong><span class="project-status">'+escapeHtml(m.status.replace("_"," "))+'</span></div><p>'+escapeHtml(m.description||"")+'</p><div class="member-meta">'+(m.due_date?"Due "+escapeHtml(new Date(m.due_date).toLocaleDateString()):"No target date")+'</div>'+(canManage?'<div class="card-actions"><button class="btn btn-secondary btn-small" type="button" data-milestone-done="'+escapeHtml(m.id)+'">Mark complete</button></div>':"")+'</article>').join(""):'<div class="empty-state">No milestones yet.</div>';
      if(isOwner){
        const apps=await request("/api/workspace/projects/"+encodeURIComponent(projectId)+"/applications");
        $("#project-space-applications").innerHTML=apps.applications.length?apps.applications.map(a=>'<article class="project-item"><div class="project-item-top"><strong>'+escapeHtml(a.applicant_name)+'</strong><span class="project-status">'+escapeHtml(a.status)+'</span></div><div class="member-meta">@'+escapeHtml(a.username)+' · '+new Date(a.created_at).toLocaleDateString()+'</div><p><strong>Motivation</strong><br>'+escapeHtml(a.motivation)+'</p><p><strong>Skills</strong><br>'+escapeHtml((a.skills||[]).join(", ")||"Not listed")+'</p><p><strong>Experience</strong><br>'+escapeHtml(a.experience||"Not provided")+'</p><p><strong>Proposed contribution</strong><br>'+escapeHtml(a.proposed_contribution)+'</p>'+(a.status==="submitted"?'<div class="card-actions"><button class="btn btn-primary btn-small" type="button" data-application-review="'+escapeHtml(a.id)+'" data-status="accepted">Approve application</button><button class="btn btn-secondary btn-small" type="button" data-application-review="'+escapeHtml(a.id)+'" data-status="declined">Decline</button></div>':"")+'</article>').join(""):'<div class="empty-state">No applications received yet.</div>';
      } else { $("#project-space-applications").innerHTML=""; }
      $("#project-ownership-submit").dataset.projectId=projectId;
    } catch(error) {
      $("#project-space-team").innerHTML='<div class="empty-state">'+escapeHtml(error.message)+'</div>';
      $("#project-space-messages").innerHTML="";
      $("#project-space-message-form").hidden=true;
    }
  }

  async function loadCommunities(query = "", page = 1) {
    const container = $("#workspace-community-results");
    const form = $("#workspace-community-search");
    const pagination = $("#community-pagination");
    communityPage = page;
    container.innerHTML = '<div class="empty-state">Loading communities…</div>';
    pagination.innerHTML = "";
    const params = new URLSearchParams({
      q: query,
      page: String(page),
      pageSize: "24",
      visibility: form.elements.visibility.value,
      category: form.elements.category.value,
      membership: communityMembershipFilter
    });
    try {
      const data = await request("/api/workspace/communities?" + params.toString());
      if (!data.communities.length) {
        container.innerHTML = '<div class="empty-state">No communities match these filters. Try changing your search or filters.</div>';
      } else {
        container.innerHTML = data.communities.map(c => {
          const status = c.membership_status || "";
          const owner = c.owner_user_id === currentUser.id;
          const manager = owner || c.member_role === "admin";
          const action = status === "active"
            ? '<button class="btn btn-primary btn-small" type="button" data-community-open="' + escapeHtml(c.id) + '" data-community-name="' + escapeHtml(c.name) + '" data-community-description="' + escapeHtml(c.description || "") + '" data-community-rules="' + escapeHtml(c.rules || "") + '" data-community-category="' + escapeHtml(c.category) + '" data-community-visibility="' + escapeHtml(c.visibility) + '" data-community-private-visibility="' + escapeHtml(c.private_visibility || "hidden") + '" data-community-role="' + escapeHtml(c.member_role || "member") + '">Open</button>' + (manager ? '<button class="btn btn-secondary btn-small" type="button" data-community-requests="' + escapeHtml(c.id) + '">Requests</button>' : '') + (!owner ? '<button class="btn btn-ghost btn-small" type="button" data-community-leave="' + escapeHtml(c.id) + '">Leave</button>' : '')
            : status === "pending" ? '<span class="community-row-pending">Request pending</span>'
            : '<button class="btn btn-primary btn-small" type="button" data-community-join="' + escapeHtml(c.id) + '">' + (c.visibility === "private" ? "Request access" : "Join") + '</button>';
          const visibilityLabel = c.visibility === "public" ? "Public" : "Private";
          return '<article class="community-directory-row">' +
            '<div class="community-directory-main"><h3>' + escapeHtml(c.name) + '</h3>' +
            '<div class="community-directory-meta"><span>' + escapeHtml(c.category) + '</span><span>' + Number(c.member_count) + ' members</span><span class="community-visibility-label">' + visibilityLabel + (c.visibility === "private" && c.private_visibility === "discoverable" ? " · Discoverable" : "") + '</span></div>' +
            (c.description ? '<p>' + escapeHtml(c.description) + '</p>' : '') + '</div>' +
            '<div class="community-directory-actions">' + action + '</div>' +
            '<div data-community-request-list="' + escapeHtml(c.id) + '" hidden></div></article>';
        }).join("");
      }
      const meta = data.pagination || {page:1,pageSize:24,total:data.communities.length,totalPages:1};
      const first = meta.total ? ((meta.page - 1) * meta.pageSize) + 1 : 0;
      const last = Math.min(meta.page * meta.pageSize, meta.total);
      pagination.innerHTML = '<span class="community-pagination-summary">Showing ' + first + '–' + last + ' of ' + meta.total + '</span>' +
        '<div class="community-pagination-controls"><button class="btn btn-secondary btn-small" type="button" data-community-page="' + Math.max(1,meta.page - 1) + '"' + (meta.page <= 1 ? " disabled" : "") + '>Previous</button>' +
        '<span>Page ' + meta.page + ' of ' + meta.totalPages + '</span>' +
        '<button class="btn btn-secondary btn-small" type="button" data-community-page="' + Math.min(meta.totalPages,meta.page + 1) + '"' + (meta.page >= meta.totalPages ? " disabled" : "") + '>Next</button></div>';
    } catch (error) {
      container.innerHTML = '<div class="empty-state">' + escapeHtml(error.message) + '</div>';
    }
  }

  async function loadCommunityInvitations() {
    const target=$("#community-invitation-list");
    if(!target) return;
    try{
      const data=await request("/api/workspace/community-invitations");
      target.innerHTML=data.invitations.length?data.invitations.map(i=>'<article class="notification-item"><div class="notification-top"><h3>'+escapeHtml(i.name)+'</h3><span class="notification-time">'+new Date(i.created_at).toLocaleString()+'</span></div><p>'+escapeHtml(i.description||"You have been invited to this community.")+'</p><div class="card-actions"><button class="btn btn-primary btn-small" type="button" data-community-invitation="'+escapeHtml(i.id)+'" data-status="accepted">Accept invitation</button><button class="btn btn-secondary btn-small" type="button" data-community-invitation="'+escapeHtml(i.id)+'" data-status="declined">Decline</button></div></article>').join(""):'<div class="empty-state">No pending community invitations.</div>';
    }catch(error){target.innerHTML='<div class="empty-state">'+escapeHtml(error.message)+'</div>';}
  }

  async function openCommunityRoom(id,name,description,rules,category,visibility,privateVisibility,role) {
    activeCommunity=id; activeCommunityChannel=null; activeCommunityRole=role||"member";
    const room=$("#community-room");
    room.hidden=false;
    $("#community-room").closest("[data-workspace-view]").classList.add("community-room-open");
    $("#community-menu").hidden=true;
    $("#community-menu-trigger").setAttribute("aria-expanded","false");
    $("#community-members-panel").hidden=true;
    room.classList.remove("members-screen-open");
    $("#community-room-title").textContent=name||"Community";
    $("#community-room-description").textContent=description||"";
    const rulesNode=$("#community-room-rules");
    rulesNode.textContent=rules||"No community rules have been published.";
    rulesNode.hidden=true;
    const manager=["owner","admin"].includes(role);
    $("#community-settings-form").hidden=true;
    $("#community-channel-form").hidden=true;
    $("#community-invite-form").hidden=true;
    $("#community-report-load").hidden=!["owner","admin","moderator"].includes(role);
    $("#community-menu-settings").hidden=!manager;
    $("#community-menu-invite").hidden=!manager;
    $("#community-menu-channels").hidden=!manager;
    $("#community-menu-reports").hidden=!["owner","admin","moderator"].includes(role);
    const settings=$("#community-settings-form");
    settings.elements.name.value=name||"";
    settings.elements.category.value=category||"";
    settings.elements.description.value=description||"";
    settings.elements.visibility.value=visibility||"public";
    settings.elements.privateVisibility.value=privateVisibility||"hidden";
    settings.elements.rules.value=rules||"";
    $("#community-report-list").hidden=true;
    $("#community-channel-list").textContent="Loading channels…";
    $("#community-post-feed").innerHTML='<div class="empty-state">Loading discussions…</div>';
    $("#community-member-list").innerHTML='<div class="empty-state">Loading members…</div>';
    room.scrollIntoView({behavior:"smooth",block:"start"});
    try{
      const [channels,members]=await Promise.all([
        request("/api/workspace/communities/"+encodeURIComponent(id)+"/channels"),
        request("/api/workspace/communities/"+encodeURIComponent(id)+"/members")
      ]);
      $("#community-channel-list").innerHTML=channels.channels.map(ch=>'<button class="btn btn-secondary btn-small" type="button" data-community-channel="'+escapeHtml(ch.id)+'" data-channel-name="'+escapeHtml(ch.name)+'">'+escapeHtml(ch.name)+'</button>').join("");
      const memberTotal=Number(members.total ?? members.members.length);
      $("#community-room-member-count").textContent=memberTotal+" "+(memberTotal===1?"member":"members");
      $("#community-menu-members").textContent="View members ("+memberTotal+")";
      communityMembersCache=members.members;
      renderCommunityMembers(communityMembersCache);
      $("#community-members-summary").textContent=memberTotal+" "+(memberTotal===1?"member":"members")+" in this community";
      $("#community-member-search").value="";
      if(channels.channels.length){
        const first=channels.channels[0];
        const firstChannelButton=$("#community-channel-list [data-community-channel]");
        if(firstChannelButton)firstChannelButton.classList.add("active");
        activeCommunityChannel=first.id;
        $("#community-post-channel-label").textContent="Posting in "+first.name;
        await loadCommunityPosts(first.id);
      }else{
        $("#community-post-feed").innerHTML='<div class="empty-state">No channels have been created yet.</div>';
      }
    }catch(error){alertMessage(error.message,"error");}
  }

  function renderCommunityMembers(members) {
    const target=$("#community-member-list");
    const query=String($("#community-member-search").value||"").trim().toLowerCase();
    const filtered=members.filter(m=>(String(m.display_name||"")+" "+String(m.username||"")).toLowerCase().includes(query));
    target.innerHTML=filtered.length?filtered.map(m=>{
      const name=m.display_name||m.full_name||m.name||m.username||"LINKUP member";
      const role=String(m.role||"member");
      const memberId=m.user_id||m.userId||m.member_id||m.profile_id||m.id;
      if(!memberId) return '<article class="community-member-entry community-member-entry-unavailable"><span class="community-member-avatar" aria-hidden="true">'+escapeHtml(window.LINKUP_AVATAR.initials(name,m.username))+'</span><span class="community-member-entry-copy"><strong>'+escapeHtml(name)+'</strong><small>Profile link unavailable</small></span><span class="community-member-role">'+escapeHtml(role)+'</span></article>';
      return '<a class="community-member-entry" data-member-profile-link data-member-id="'+escapeHtml(memberId)+'" href="#member-profile" aria-label="View '+escapeHtml(name)+' profile">'+
        '<span class="community-member-avatar" aria-hidden="true">'+escapeHtml(window.LINKUP_AVATAR.initials(name,m.username))+'</span>'+
        '<span class="community-member-entry-copy"><strong>'+escapeHtml(name)+'</strong><small>@'+escapeHtml(m.username||"member")+(m.headline?" · "+escapeHtml(m.headline):"")+'</small></span>'+
        '<span class="community-member-role">'+escapeHtml(role)+'</span><span class="community-member-chevron" aria-hidden="true">›</span></a>';
    }).join(""):'<div class="empty-state">'+(query?"No members match that search.":"No members found.")+'</div>';
  }

  function formatCommunityTimestamp(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const parts = new Intl.DateTimeFormat("en-GB", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(date);
    const part = type => parts.find(item => item.type === type)?.value || "";
    const dateLabel = part("day") + " " + part("month") +
      (Number(part("year")) !== new Date().getFullYear() ? " " + part("year") : "");
    return dateLabel + ", " + part("hour") + ":" + part("minute");
  }

  function closeCommunityPostMenus(returnFocus = false) {
    $$(".community-post-actions .community-post-menu:not([hidden])").forEach(menu => {
      menu.hidden = true;
      const trigger = menu.parentElement?.querySelector("[data-community-post-menu-toggle]");
      trigger?.setAttribute("aria-expanded", "false");
      if (returnFocus) trigger?.focus();
    });
  }

  function positionCommunityPostMenu(wrapper) {
    const trigger = wrapper.querySelector("[data-community-post-menu-toggle]");
    const menu = wrapper.querySelector(".community-post-menu");
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    const nav = $(".app-bottom-tabs");
    const navTop = nav && getComputedStyle(nav).display !== "none"
      ? nav.getBoundingClientRect().top : window.innerHeight;
    const bottomLimit = Math.min(window.innerHeight - 8, navTop - 8);
    const right = Math.max(8, window.innerWidth - rect.right);
    menu.style.right = right + "px";
    menu.style.left = "auto";
    menu.style.maxHeight = Math.max(88, bottomLimit - 16) + "px";
    menu.style.top = (rect.bottom + menu.offsetHeight + 6 <= bottomLimit
      ? rect.bottom + 6
      : Math.max(8, rect.top - Math.min(menu.offsetHeight, rect.top - 16) - 6)) + "px";
  }

  async function loadCommunityPosts(channelId) {
    if(!activeCommunity) return;
    closeCommunityPostMenus();
    const target=$("#community-post-feed");
    target.innerHTML='<div class="empty-state">Loading discussions…</div>';
    try{
      const data=await request("/api/workspace/communities/"+encodeURIComponent(activeCommunity)+"/posts?channelId="+encodeURIComponent(channelId));
      const moderator=["owner","admin","moderator"].includes(activeCommunityRole);
      const ownId=String(currentUser?.id ?? currentUser?.user_id ?? "");
      target.innerHTML=data.posts.length?data.posts.map(p=>{
        const postId=escapeHtml(p.id);
        const ownPost=Boolean(ownId)&&String(p.author_user_id)===ownId;
        const showReport=!ownPost;
        const showActions=showReport||moderator;
        const menuId="community-post-menu-"+postId;
        const icon=(name)=>'<svg class="community-action-icon" viewBox="0 0 24 24" aria-hidden="true">'+({
          flag:'<path d="M5 21V4m0 1h13l-2.5 4L18 13H5"/>',
          pin:'<path d="M8 4h8l-1 6 3 3v2H6v-2l3-3-1-6ZM12 15v6"/>',
          unpin:'<path d="m4 4 16 16M8 4h8l-1 6 3 3v2H8m4 0v6"/>',
          lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
          unlock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 7-2"/>',
          trash:'<path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"/>'
        }[name]||'')+'</svg>';
        const menuItems=(showReport?'<button type="button" role="menuitem" data-community-post-menu-item data-community-report="'+postId+'">'+icon("flag")+'<span>Report</span></button>':"")+
          (moderator?'<button type="button" role="menuitem" data-community-post-menu-item data-community-moderate="'+postId+'" data-moderation="pin" data-value="'+(!p.is_pinned)+'">'+icon(p.is_pinned?"unpin":"pin")+'<span>'+(p.is_pinned?"Unpin":"Pin")+'</span></button><button type="button" role="menuitem" data-community-post-menu-item data-community-moderate="'+postId+'" data-moderation="lock" data-value="'+(!p.is_locked)+'">'+icon(p.is_locked?"unlock":"lock")+'<span>'+(p.is_locked?"Unlock":"Lock")+'</span></button><button type="button" role="menuitem" data-community-post-menu-item data-community-moderate="'+postId+'" data-moderation="remove">'+icon("trash")+'<span>Remove</span></button>':"");
        return '<article class="project-item community-post-card"><div class="project-item-top community-post-top"><div class="community-post-heading-copy"><h3>'+escapeHtml(p.title)+'</h3><div class="member-meta">'+escapeHtml(p.author_name)+' · '+escapeHtml(formatCommunityTimestamp(p.created_at))+' · '+(p.post_type==="announcement"?"Announcement":"Discussion")+'</div></div><div class="community-post-actions"><span class="project-status">'+(p.is_pinned?"Pinned":Number(p.reply_count)+" replies")+(p.is_locked?" · Locked":"")+'</span>'+(showActions?'<div class="community-post-menu-wrap"><button class="community-post-menu-toggle" type="button" data-community-post-menu-toggle aria-label="Post actions" aria-haspopup="menu" aria-expanded="false" aria-controls="'+menuId+'">⋮</button><div class="community-post-menu" id="'+menuId+'" role="menu" aria-label="Post actions" hidden>'+menuItems+'</div></div>':"")+'</div></div><p>'+escapeHtml(p.body)+'</p><div class="card-actions community-post-card-actions"><button class="btn btn-secondary btn-small community-post-reply" type="button" data-community-replies="'+postId+'">View / reply</button></div><div data-community-reply-list="'+postId+'" hidden></div></article>';
      }).join(""):'<div class="empty-state">No discussions in this channel yet. Start the first one.</div>';
    }catch(error){target.innerHTML='<div class="empty-state">'+escapeHtml(error.message)+'</div>';}
  }

  async function loadCommunityReplies(postId) {
    const target=document.querySelector('[data-community-reply-list="'+CSS.escape(postId)+'"]');
    if(!target) return;
    const data=await request("/api/workspace/community-posts/"+encodeURIComponent(postId)+"/replies");
    target.hidden=false;
    target.innerHTML=(data.replies.length?data.replies.map(r=>'<div class="project-item"><strong>'+escapeHtml(r.author_name)+'</strong><p>'+escapeHtml(r.body)+'</p><span class="member-meta">'+new Date(r.created_at).toLocaleString()+'</span></div>').join(""):'<p class="member-meta">No replies yet.</p>')+'<form class="search-bar" data-community-reply-form="'+escapeHtml(postId)+'"><input name="body" maxlength="5000" required placeholder="Write a reply"><button class="btn btn-primary btn-small" type="submit">Reply</button></form>';
  }

  async function loadConnections() {
    const container = $("#connection-results");
    container.innerHTML = '<div class="empty-state">Loading connections…</div>';
    try {
      const data = await request("/api/workspace/connections");
      if (!data.connections.length) { container.innerHTML = '<div class="empty-state">Your network is empty for now. Discover members and send a connection request.</div>'; return; }
      container.innerHTML = data.connections.map(c => {
        const incoming = c.status === "pending" && c.addressee_user_id === currentUser.id;
        const outgoing = c.status === "pending" && c.requester_user_id === currentUser.id;
        return '<article class="member-card"><div class="member-card-heading"><div class="avatar avatar-initials" aria-hidden="true">' + escapeHtml(window.LINKUP_AVATAR.initials(c.display_name,c.username)) + '</div><div><h3>' + escapeHtml(c.display_name) + '</h3><div class="member-meta">@' + escapeHtml(c.username) + '</div></div></div><p>' + escapeHtml(c.headline || "LINKUP member") + '</p><div class="card-actions">' + (incoming ? '<button class="btn btn-primary btn-small" data-respond="' + c.id + '" data-status="accepted">Accept</button><button class="btn btn-secondary btn-small" data-respond="' + c.id + '" data-status="declined">Decline</button>' : c.status === "accepted" ? '<button class="btn btn-secondary btn-small" type="button" data-message-member="' + escapeHtml(c.user_id) + '">Message</button>' : '<span class="project-status">' + (outgoing ? "Request sent" : escapeHtml(c.status)) + '</span>') + '</div></article>';
      }).join("");
    } catch (error) { container.innerHTML = '<div class="empty-state">' + escapeHtml(error.message) + "</div>"; }
  }

  let notificationToastTimer = null;
  function showNotificationToast(message) {
    const toast = $("#notification-toast");
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    toast.classList.add("visible");
    clearTimeout(notificationToastTimer);
    notificationToastTimer = window.setTimeout(() => {
      toast.classList.remove("visible");
      window.setTimeout(() => { toast.hidden = true; }, 180);
    }, 4000);
  }

  function formatNotificationTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    const sameDay = date.toDateString() === now.toDateString();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const sameYesterday = date.toDateString() === yesterday.toDateString();
    const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
    if (sameDay) return "Today, " + time;
    if (sameYesterday) return "Yesterday, " + time;
    return date.toLocaleDateString([], { day: "2-digit", month: "short", year: "numeric" }) + ", " + time;
  }

  function renderNotifications(rows, target) {
    if (!rows.length) { target.innerHTML = '<div class="empty-state">No notifications yet. Updates will appear here when people connect with you.</div>'; return; }
    target.innerHTML = rows.map(n => {
      const actorName = n.actor_name || "LINKUP member";
      const actorFallback = window.LINKUP_AVATAR.identiconDataUri(actorName,n.actor_user_id);
      const actorImage = n.actor_photo_url ? API + n.actor_photo_url : actorFallback;
      const actor = n.actor_user_id ? '<div class="notification-actor"><button class="notification-avatar-link" type="button" data-notification-profile="' + escapeHtml(n.actor_user_id) + '" aria-label="View ' + escapeHtml(actorName) + ' profile"><img class="notification-avatar" src="' + escapeHtml(actorImage) + '" onerror="this.onerror=null;this.src=\'' + escapeHtml(actorFallback) + '\';" alt="" loading="lazy" referrerpolicy="no-referrer"></button><button class="notification-actor-name" type="button" data-notification-profile="' + escapeHtml(n.actor_user_id) + '">' + escapeHtml(actorName) + '</button></div>' : "";
      let requestActions = "";
      if (n.notification_type === "connection_request" && n.resource_id && n.connection_status === "pending") {
        requestActions = '<div class="card-actions notification-actions"><button class="btn btn-primary btn-small" type="button" data-notification-respond="' + escapeHtml(n.resource_id) + '" data-status="accepted" data-notification-id="' + escapeHtml(n.id) + '">Accept</button><button class="btn btn-secondary btn-small" type="button" data-notification-respond="' + escapeHtml(n.resource_id) + '" data-status="declined" data-notification-id="' + escapeHtml(n.id) + '">Decline</button></div>';
      } else if (n.notification_type === "connection_request") {
        const statusText = n.connection_status === "accepted" ? "You're now connected with " + actorName
          : n.connection_status === "declined" ? "Request declined" : "Request no longer available";
        requestActions = '<p class="notification-result-status">' + escapeHtml(statusText) + '</p>';
      }
      const unread = !n.read_at;
      const menu = '<details class="notification-menu"><summary aria-label="Notification options" title="Notification options">⋮</summary><div class="notification-menu-popover"><button type="button" data-delete-notification="' + escapeHtml(n.id) + '">Delete</button></div></details>';
      return '<article class="notification-item ' + (unread ? "unread" : "") + '" data-notification-card="' + escapeHtml(n.id) + '"><div class="notification-top"><div class="notification-heading"><h3>' + escapeHtml(n.title) + '</h3>' + actor + '</div><div class="notification-card-tools"><span class="notification-time">' + escapeHtml(formatNotificationTime(n.created_at)) + '</span>' + (unread ? '<span class="notification-unread-dot" role="img" aria-label="Unread"></span>' : "") + menu + '</div></div><p>' + escapeHtml(n.body) + '</p>' + requestActions + (unread ? '<button class="text-link notification-read-action" type="button" data-read-notification="' + escapeHtml(n.id) + '">Mark as read</button>' : "") + '</article>';
    }).join("");
  }

  async function loadNotifications() {
    const container = $("#notification-results");
    container.innerHTML = '<div class="empty-state">Loading notifications…</div>';
    try { const data = await request("/api/workspace/notifications", { cache: "no-store" }); renderNotifications(data.notifications, container); }
    catch (error) { container.innerHTML = '<div class="empty-state">' + escapeHtml(error.message) + "</div>"; }
  }

  async function loadNotificationProfile(userId) {
    const dialog = $("#notification-profile-dialog");
    const content = $("#notification-profile-content");
    if (!dialog || !content) return;
    content.innerHTML = '<div class="empty-state">Loading member profile…</div>';
    if (!dialog.open) dialog.showModal();
    try {
      const data = await request("/api/workspace/members/" + encodeURIComponent(userId) + "/profile", { cache: "no-store" });
      const p = data.profile || {};
      const name = p.display_name || p.username || "LINKUP member";
      const profileFallback = window.LINKUP_AVATAR.identiconDataUri(name,p.user_id);
      content.innerHTML = '<div class="notification-profile-identity"><img src="' + escapeHtml(p.profile_photo_url ? API + p.profile_photo_url : profileFallback) + '" onerror="this.onerror=null;this.src=\'' + escapeHtml(profileFallback) + '\';" alt="" referrerpolicy="no-referrer"><div><h2>' + escapeHtml(name) + '</h2><p>@' + escapeHtml(p.username || "") + '</p><p>' + escapeHtml([p.city,p.country].filter(Boolean).join(", ")) + '</p></div></div>' +
        (p.headline ? '<p>' + escapeHtml(p.headline) + '</p>' : '') +
        (p.bio ? '<section><h3>About</h3><p>' + escapeHtml(p.bio) + '</p></section>' : '') +
        ["skills","interests","goals"].map(key => Array.isArray(p[key]) && p[key].length ? '<section><h3>' + key[0].toUpperCase() + key.slice(1) + '</h3><div class="tag-row">' + p[key].map(value => '<span>' + escapeHtml(value) + '</span>').join("") + '</div></section>' : '').join("");
    } catch (error) {
      content.innerHTML = '<div class="empty-state">' + escapeHtml(error.message) + '</div>';
    }
  }

  $("#notification-profile-dialog")?.addEventListener("click", event => {
    const dialog = $("#notification-profile-dialog");
    if (event.target.closest("[data-close-notification-profile]") || event.target === dialog) dialog.close();
  });

  async function loadRecentNotifications() {
    try {
      const data = await request("/api/workspace/notifications", { cache: "no-store" });
      renderNotifications(data.notifications.slice(0, 3), $("#recent-notifications"));
    } catch (_) { $("#recent-notifications").textContent = "Recent activity is temporarily unavailable."; }
  }


  let projectRealtimeSocket=null,projectRealtimeRetry=1000,projectRealtimeTimer=null;
  function connectProjectRealtime(){
    if(!API||document.hidden)return;
    try{
      const endpoint=new URL(API);endpoint.protocol=endpoint.protocol==="https:"?"wss:":"ws:";
      const socket=new WebSocket(endpoint.origin+"/api/realtime");projectRealtimeSocket=socket;
      socket.addEventListener("open",()=>{projectRealtimeRetry=1000;});
      socket.addEventListener("message",event=>{
        let data;try{data=JSON.parse(event.data);}catch{return;}
        const section=document.querySelector('[data-workspace-view="project-collaboration"]');
        if(data.type==="project_team_message"&&section&&!section.hidden&&section.dataset.projectId===data.projectId){
          openProjectSpace(data.projectId,section.dataset.backTo||"projects");
        }
      });
      socket.addEventListener("close",()=>{
        if(projectRealtimeSocket===socket)projectRealtimeSocket=null;
        if(!document.hidden){clearTimeout(projectRealtimeTimer);projectRealtimeTimer=setTimeout(connectProjectRealtime,projectRealtimeRetry);projectRealtimeRetry=Math.min(projectRealtimeRetry*2,30000);}
      });
      socket.addEventListener("error",()=>socket.close());
    }catch(_){clearTimeout(projectRealtimeTimer);projectRealtimeTimer=setTimeout(connectProjectRealtime,projectRealtimeRetry);projectRealtimeRetry=Math.min(projectRealtimeRetry*2,30000);}
  }
  document.addEventListener("visibilitychange",()=>{if(!document.hidden&&!projectRealtimeSocket)connectProjectRealtime();});
  window.addEventListener("beforeunload",()=>{clearTimeout(projectRealtimeTimer);if(projectRealtimeSocket)projectRealtimeSocket.close();});

  async function initialize() {
    if (!API) { alertMessage("The LINKUP API address is not configured.", "error"); return; }
    try {
      const data = await request("/api/auth/me");
      currentUser = data.user;
      connectProjectRealtime();
      const overview = await request("/api/workspace/overview");
      renderOverview(overview);
      switchView("discover");
      refreshMessageBadge();
      window.setInterval(refreshMessageBadge, 12000);
      window.addEventListener("focus", refreshMessageBadge);
    } catch (error) {
      if (!location.href.includes("login.html")) alertMessage(error.message, "error");
    }
  }

  // Capture navigation clicks at document level so nested SVG/icon taps and
  // dynamically rendered controls follow the same reliable navigation path.
  async function openCommunityMemberProfile(userId) {
    if (!activeCommunity) return alertMessage("Open a community before viewing its members.", "error");
    switchView("member-profile");
    $("#member-profile-name").textContent="Loading profile…";
    $("#member-profile-headline").textContent="";
    try {
      const data=await request("/api/workspace/communities/"+encodeURIComponent(activeCommunity)+"/members/"+encodeURIComponent(userId)+"/profile");
      const p=data.profile||{};
      const name=p.display_name||p.username||"LINKUP member";
      const initials=name.split(/\s+/).filter(Boolean).slice(0,2).map(part=>part[0]).join("").toUpperCase()||"M";
      $("#member-profile-name").textContent=name;
      $("#member-profile-display-name").textContent=name;
      window.LINKUP_AVATAR.setImage($("#member-profile-avatar"), name, p.profile_photo_url ? API + p.profile_photo_url : "", p.user_id);
      $("#member-profile-headline").textContent=p.headline||"LINKUP community member";
      $("#member-profile-location").textContent=[p.city,p.country].filter(Boolean).join(", ");
      $("#member-profile-username").textContent=p.username?"@"+p.username:"";
      $("#member-profile-about").textContent=p.bio||"No biography has been added.";
      $("#member-profile-about-wrap").hidden=!p.bio;
      for(const field of ["skills","interests","goals"]){
        const values=Array.isArray(p[field])?p[field]:[];
        const wrap=$("#member-profile-"+field+"-wrap"),target=$("#member-profile-"+field);
        target.replaceChildren(...values.map(value=>{const tag=document.createElement("span");tag.className="profile-preview-tag";tag.textContent=value;return tag;}));
        wrap.hidden=!values.length;
      }
      $("#member-profile-collaboration").textContent=p.open_to_collaborate?"Open to collaboration":"Not currently seeking collaborators";
    }catch(error){
      $("#member-profile-name").textContent="Profile unavailable";
      $("#member-profile-headline").textContent=error.message;
      alertMessage(error.message,"error");
    }
  }

  $("#member-profile-back").addEventListener("click",()=>{
    switchView("communities");
    $("#community-members-panel").hidden=false;
    $("#community-room").classList.add("members-screen-open");
    $("#community-members-panel").scrollIntoView({behavior:"smooth",block:"start"});
  });

  document.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target : event.target.parentElement;
    if (!target) return;

    const postMenuToggle=target.closest("[data-community-post-menu-toggle]");
    if(postMenuToggle){
      event.preventDefault();
      const wrapper=postMenuToggle.closest(".community-post-menu-wrap");
      const menu=wrapper?.querySelector(".community-post-menu");
      const opening=Boolean(menu?.hidden);
      closeCommunityPostMenus();
      if(opening&&menu){
        menu.hidden=false;
        postMenuToggle.setAttribute("aria-expanded","true");
        positionCommunityPostMenu(wrapper);
        requestAnimationFrame(()=>menu.querySelector('[role="menuitem"]')?.focus());
      }
      return;
    }
    if(target.closest("[data-community-post-menu-item]")){
      closeCommunityPostMenus();
    }else if(!target.closest(".community-post-actions")){
      closeCommunityPostMenus();
    }

    const memberProfileLink=target.closest("[data-member-profile-link]");
    if(memberProfileLink){event.preventDefault();openCommunityMemberProfile(memberProfileLink.dataset.memberId);return;}

    const messageMember=target.closest("[data-message-member]");
    if(messageMember){
      event.preventDefault();
      const userId=messageMember.dataset.messageMember;
      switchView("chats");
      if(typeof window.LINKUP_START_CONVERSATION!=="function"){
        alertMessage("Messaging is still initializing. Please try again.", "error");
        return;
      }
      window.LINKUP_START_CONVERSATION(userId).catch(error=>alertMessage(error.message||"Could not open this conversation.", "error"));
      return;
    }

    const appMenu = $("#app-menu");
    const appMenuToggle = $("#app-menu-toggle");
    if (target.closest("#app-menu-toggle")) {
      event.preventDefault();
      if (appMenu) appMenu.hidden = !appMenu.hidden;
      if (appMenuToggle) appMenuToggle.setAttribute("aria-expanded", String(appMenu && !appMenu.hidden));
      return;
    }
    if (!target.closest(".app-menu-wrap") && appMenu && !appMenu.hidden) {
      appMenu.hidden = true;
      if (appMenuToggle) appMenuToggle.setAttribute("aria-expanded", "false");
    }
    if (target.closest("#global-search-button") || target.closest("#new-chat-button")) {
      event.preventDefault();
      switchView("chats");
      window.setTimeout(() => {
        const search = $("#member-search");
        if (search) { search.focus(); search.scrollIntoView({block:"nearest",behavior:"smooth"}); }
      }, 40);
      return;
    }
    const navButton = target.closest(".workspace-nav[data-view], .app-menu-item[data-view], .app-bottom-tab[data-view]");
    if (navButton) {
      event.preventDefault();
      switchView(navButton.dataset.view);
      const sidebar = $(".workspace-sidebar");
      if (sidebar) sidebar.classList.remove("more-open");
      const moreButton = $(".mobile-more-toggle");
      if (moreButton) moreButton.setAttribute("aria-expanded", "false");
      return;
    }

    const moreButton = target.closest(".mobile-more-toggle");
    if (moreButton) {
      event.preventDefault();
      const sidebar = $(".workspace-sidebar");
      if (!sidebar) return;
      const open = sidebar.classList.toggle("more-open");
      moreButton.setAttribute("aria-expanded", String(open));
      return;
    }

    const shortcut = target.closest("[data-go-view]");
    if (shortcut) {
      event.preventDefault();
      switchView(shortcut.dataset.goView);
    }
  }, true);

  document.addEventListener("keydown",event=>{
    const menu=$(".community-post-actions .community-post-menu:not([hidden])");
    if(!menu)return;
    const items=$$('[role="menuitem"]',menu);
    const index=items.indexOf(document.activeElement);
    if(event.key==="Escape"){
      event.preventDefault();
      closeCommunityPostMenus(true);
    }else if(event.key==="ArrowDown"||event.key==="ArrowUp"||event.key==="Home"||event.key==="End"){
      event.preventDefault();
      const next=event.key==="Home"?0:event.key==="End"?items.length-1:
        (index+(event.key==="ArrowDown"?1:-1)+items.length)%items.length;
      items[next]?.focus();
    }
  });
  document.addEventListener("focusin",event=>{
    const target=event.target instanceof Element?event.target:null;
    if(target&&!target.closest(".community-post-actions"))closeCommunityPostMenus();
  });
  document.addEventListener("scroll",()=>closeCommunityPostMenus(),true);

  function renderInlineProfilePreview() {
    const form = $("#profile-form");
    const preview = $("#profile-inline-preview");
    if (!form || !preview) return;
    const value = name => form.elements[name].value.trim();
    const list = name => splitList(value(name), name === "goals" ? 10 : 20);
    const displayName = value("displayName") || "Your name";
    const initials = displayName.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase() || "M";
    window.LINKUP_AVATAR.setImage($("#profile-preview-avatar"), displayName, profile?.profile_photo_url ? API + profile.profile_photo_url : "", profile?.user_id);
    $("#profile-preview-name").textContent = displayName;
    $("#profile-preview-headline").textContent = value("headline") || "Add a headline to introduce yourself.";
    $("#profile-preview-location").textContent = [value("city"), value("country")].filter(Boolean).join(", ");
    $("#profile-preview-about").textContent = value("bio") || "No biography added yet.";
    $("#profile-preview-about-wrap").hidden = !value("bio");
    for (const [field, wrap] of [["skills","profile-preview-skills-wrap"],["interests","profile-preview-interests-wrap"],["goals","profile-preview-goals-wrap"]]) {
      const items = list(field);
      const target = $("#profile-preview-" + field);
      target.replaceChildren(...items.map(item => {
        const tag = document.createElement("span");
        tag.className = "profile-preview-tag";
        tag.textContent = item;
        return tag;
      }));
      $( "#" + wrap).hidden = items.length === 0;
    }
    $("#profile-preview-discoverable").textContent = form.elements.discoverable.checked ? "Discoverable profile" : "Not listed in discovery";
    $("#profile-preview-collaboration").textContent = form.elements.openToCollaborate.checked ? "Open to collaboration" : "Not currently seeking collaboration";
  }

  const profilePreviewButton = $("#profile-preview-button");
  if (profilePreviewButton) {
    profilePreviewButton.addEventListener("click", () => {
      const preview = $("#profile-inline-preview");
      if (!preview) return;
      const opening = preview.hidden;
      if (opening) renderInlineProfilePreview();
      preview.hidden = !opening;
      profilePreviewButton.setAttribute("aria-expanded", String(opening));
      profilePreviewButton.textContent = opening ? "Hide preview" : "Preview profile";
      if (opening) requestAnimationFrame(() => preview.scrollIntoView({ behavior: "smooth", block: "start" }));
    });
  }

  $("#profile-form").addEventListener("input", event => {
    if (!$("#profile-inline-preview").hidden && event.target !== $("#profile-preview-button")) renderInlineProfilePreview();
  });
  $("#profile-form").addEventListener("change", event => {
    if (!$("#profile-inline-preview").hidden) renderInlineProfilePreview();
  });


  async function uploadProfilePhoto(file) {
    if (!file) return;
    if (!["image/jpeg","image/png","image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
      alertMessage("Choose a JPEG, PNG or WebP image smaller than 5 MB.", "error");
      return;
    }
    const input=$("#profile-photo-input"), status=$("#profile-photo-status");
    input.disabled=true; status.textContent="Uploading photo…";
    try {
      if (!csrfToken) {
        const csrf=await request("/api/auth/csrf");
        csrfToken=csrf.csrfToken;
      }
      let response=await fetch(API+"/api/workspace/profile/photo",{method:"POST",credentials:"include",headers:{"Content-Type":"application/octet-stream","X-CSRF-Token":csrfToken,"X-File-Type":file.type},body:file});
      if(response.status===403){csrfToken="";const csrf=await request("/api/auth/csrf");csrfToken=csrf.csrfToken;response=await fetch(API+"/api/workspace/profile/photo",{method:"POST",credentials:"include",headers:{"Content-Type":"application/octet-stream","X-CSRF-Token":csrfToken,"X-File-Type":file.type},body:file});}
      const result=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(result.error||"The profile photo could not be uploaded.");
      profile={...profile,profile_photo_url:result.profile_photo_url};
      window.LINKUP_AVATAR.setImage($("#profile-photo-current"),profile.display_name||currentUser.username,result.profile_photo_url?API+result.profile_photo_url:"",profile.user_id);
      window.LINKUP_AVATAR.setImage($("#profile-preview-avatar"),profile.display_name||currentUser.username,result.profile_photo_url?API+result.profile_photo_url:"",profile.user_id);
      $("#profile-photo-remove").hidden=!result.has_profile_photo;
      status.textContent=result.message;
      alertMessage(result.message,"success");
    } catch(error){status.textContent=error.message;alertMessage(error.message,"error");}
    finally{input.disabled=false;input.value="";}
  }
  $("#profile-photo-input")?.addEventListener("change",event=>uploadProfilePhoto(event.target.files?.[0]));
  $("#profile-photo-remove")?.addEventListener("click",async()=>{
    const button=$("#profile-photo-remove");button.disabled=true;
    try{
      const result=await request("/api/workspace/profile/photo",{method:"DELETE",body:{}});
      profile={...profile,profile_photo_url:null};
      window.LINKUP_AVATAR.setImage($("#profile-photo-current"),profile.display_name||currentUser.username,"",profile.user_id);
      window.LINKUP_AVATAR.setImage($("#profile-preview-avatar"),profile.display_name||currentUser.username,"",profile.user_id);
      button.hidden=true;$("#profile-photo-status").textContent=result.message;alertMessage(result.message,"success");
    }catch(error){alertMessage(error.message,"error");}
    finally{button.disabled=false;}
  });

  $("#profile-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const body = {
        displayName: form.elements.displayName.value,
        headline: form.elements.headline.value,
        bio: form.elements.bio.value,
        city: form.elements.city.value,
        country: form.elements.country.value,
        skills: splitList(form.elements.skills.value, 20),
        interests: splitList(form.elements.interests.value, 20),
        goals: splitList(form.elements.goals.value, 10),
        discoverable: form.elements.discoverable.checked,
        openToCollaborate: form.elements.openToCollaborate.checked
      };
      const result = await request("/api/workspace/profile", { method: "POST", body });
      profile = { ...profile, ...result.profile };
      profileProgress(profile);
      alertMessage(result.message, "success");
      const previewButton = $("#profile-preview-button");
      if (previewButton) previewButton.dataset.profileId = result.profile.user_id;
    } catch (error) { alertMessage(error.message, "error"); }
    finally { button.disabled = false; }
  });

  $("#discover-form").addEventListener("submit", event => { event.preventDefault(); loadDiscover(event.currentTarget.elements.q.value); });
  $("#discover-projects-form").addEventListener("submit", event => { event.preventDefault(); loadDiscoverProjects(event.currentTarget.elements.q.value); });

  $("#workspace-community-search").addEventListener("submit", event => {
    event.preventDefault();
    loadCommunities(event.currentTarget.elements.q.value, 1);
  });
  $("#workspace-community-search").elements.visibility.addEventListener("change", () => loadCommunities($("#workspace-community-search").elements.q.value, 1));
  $("#workspace-community-search").elements.category.addEventListener("change", () => loadCommunities($("#workspace-community-search").elements.q.value, 1));
  $$("[data-community-tab]").forEach(tab => tab.addEventListener("click", () => {
    const selected = tab.dataset.communityTab;
    $$("[data-community-tab]").forEach(item => {
      const active = item === tab;
      item.classList.toggle("active", active);
      item.setAttribute("aria-selected", String(active));
    });
    $("#community-directory").hidden = selected === "invitations";
    $("#community-invitations-panel").hidden = selected !== "invitations";
    communityMembershipFilter = selected === "mine" ? "joined" : "all";
    if (selected === "invitations") loadCommunityInvitations();
    else loadCommunities($("#workspace-community-search").elements.q.value, 1);
  }));

  function openCommunityCreateScreen() {
    $$("[data-community-browse]").forEach(element => { element.hidden = true; });
    $("#community-create-screen").hidden = false;
    $("#community-form").scrollIntoView({behavior:"smooth",block:"start"});
    $("#community-form").elements.name.focus({preventScroll:true});
  }

  function closeCommunityCreateScreen() {
    $("#community-create-screen").hidden = true;
    $$("[data-community-browse]").forEach(element => { element.hidden = false; });
  }

  $("#community-create-launch").addEventListener("click", openCommunityCreateScreen);
  $("#community-create-back").addEventListener("click", closeCommunityCreateScreen);

  $("#community-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await request("/api/workspace/communities", { method: "POST", body: {
        name: form.elements.name.value,
        category: form.elements.category.value,
        description: form.elements.description.value,
        visibility: form.elements.visibility.value,
        privateVisibility: form.elements.privateVisibility.value,
        rules: form.elements.rules.value
      }});
      form.reset();
      closeCommunityCreateScreen();
      alertMessage(result.message, "success");
      await loadCommunities();
    } catch (error) { alertMessage(error.message, "error"); }
    finally { button.disabled = false; }
  });



  $("#community-channel-form").addEventListener("submit",async event=>{
    event.preventDefault();if(!activeCommunity)return;
    const form=event.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{
      const result=await request("/api/workspace/communities/"+encodeURIComponent(activeCommunity)+"/channels",{method:"POST",body:{name:form.elements.name.value,channelType:form.elements.channelType.value}});
      alertMessage(result.message,"success");form.reset();
      await openCommunityRoom(activeCommunity,$("#community-room-title").textContent,$("#community-room-description").textContent,$("#community-room-rules").textContent,$("#community-settings-form").elements.category.value,$("#community-settings-form").elements.visibility.value,$("#community-settings-form").elements.privateVisibility.value,activeCommunityRole);
    }catch(error){alertMessage(error.message,"error");}finally{button.disabled=false;}
  });
  $("#community-settings-form").addEventListener("submit",async event=>{
    event.preventDefault();if(!activeCommunity)return;
    const form=event.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{
      const result=await request("/api/workspace/communities/"+encodeURIComponent(activeCommunity)+"/settings",{method:"PATCH",body:{name:form.elements.name.value,category:form.elements.category.value,description:form.elements.description.value,visibility:form.elements.visibility.value,privateVisibility:form.elements.privateVisibility.value,rules:form.elements.rules.value}});
      alertMessage(result.message,"success");
      $("#community-settings-form").hidden=true;
      $("#community-room-title").textContent=result.community.name;
      $("#community-room-description").textContent=result.community.description;
      $("#community-room-rules").textContent=result.community.rules||"No community rules have been published.";
      await loadCommunities($("#workspace-community-search").elements.q.value, communityPage);
    }catch(error){alertMessage(error.message,"error");}finally{button.disabled=false;}
  });

  $("#community-members-close").addEventListener("click",()=>{
    $("#community-members-panel").hidden=true;
    $("#community-room").classList.remove("members-screen-open");
  });
  $("#community-member-search").addEventListener("input",()=>{
    renderCommunityMembers(communityMembersCache);
  });
  $("#community-room-close").addEventListener("click",()=>{ $("#community-room").hidden=true; $("#community-room").closest("[data-workspace-view]").classList.remove("community-room-open"); $("#community-menu").hidden=true; activeCommunity=null; activeCommunityChannel=null; });
  $("#community-menu-trigger").addEventListener("click",()=>{
    const menu=$("#community-menu"),open=menu.hidden;
    menu.hidden=!open;
    $("#community-menu-trigger").setAttribute("aria-expanded",String(open));
  });
  $("#community-menu").addEventListener("click",event=>{
    const action=event.target.closest("[data-community-tool]");
    if(!action)return;
    const tool=action.dataset.communityTool;
    $("#community-menu").hidden=true;
    $("#community-menu-trigger").setAttribute("aria-expanded","false");
    if(tool==="members"){
      const panel=$("#community-members-panel");
      panel.hidden=false;
      $("#community-room").classList.add("members-screen-open");
      $("#community-member-search").value="";
      panel.scrollIntoView({behavior:"smooth",block:"start"});
      return;
    }
    if(tool==="rules"){const rules=$("#community-room-rules");rules.hidden=!rules.hidden;return;}
    if(tool==="reports"){$("#community-report-load").click();return;}
    const targets={settings:"#community-settings-form",invite:"#community-invite-form",channels:"#community-channel-form"};
    const target=targets[tool]&&$(targets[tool]);
    if(target){target.hidden=!target.hidden;if(!target.hidden)target.scrollIntoView({behavior:"smooth",block:"nearest"});}
  });
  document.addEventListener("click",event=>{
    if(event.target.closest("#community-menu")||event.target.closest("#community-menu-trigger"))return;
    const menu=$("#community-menu");
    if(menu&&!menu.hidden){menu.hidden=true;$("#community-menu-trigger").setAttribute("aria-expanded","false");}
  });
  $("#community-room").addEventListener("click",event=>{
    if(event.target.closest("[data-community-tool-close]")){const panel=event.target.closest(".community-tool-panel");if(panel)panel.hidden=true;}
  });
  $("#community-post-form").addEventListener("submit",async event=>{
    event.preventDefault();
    if(!activeCommunity||!activeCommunityChannel){alertMessage("Open a community channel before publishing.","info");return;}
    const form=event.currentTarget,button=form.querySelector('button[type="submit"]');
    button.disabled=true;
    try{
      const result=await request("/api/workspace/communities/"+encodeURIComponent(activeCommunity)+"/posts",{method:"POST",body:{channelId:activeCommunityChannel,title:form.elements.title.value,body:form.elements.body.value}});
      form.reset();alertMessage(result.message,"success");await loadCommunityPosts(activeCommunityChannel);
    }catch(error){alertMessage(error.message,"error");}finally{button.disabled=false;}
  });
  $("#community-invite-form").addEventListener("submit",async event=>{
    event.preventDefault();
    if(!activeCommunity){alertMessage("Open a community before inviting someone.","info");return;}
    const form=event.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{
      const result=await request("/api/workspace/communities/"+encodeURIComponent(activeCommunity)+"/invitations",{method:"POST",body:{username:form.elements.username.value}});
      form.reset();alertMessage(result.message,"success");
    }catch(error){alertMessage(error.message,"error");}finally{button.disabled=false;}
  });
  document.addEventListener("submit",async event=>{
    const form=event.target.closest("[data-community-reply-form]");
    if(!form)return;
    event.preventDefault();
    const button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{
      const postId=form.dataset.communityReplyForm;
      const result=await request("/api/workspace/community-posts/"+encodeURIComponent(postId)+"/replies",{method:"POST",body:{body:form.elements.body.value}});
      alertMessage(result.message,"success");await loadCommunityReplies(postId);
    }catch(error){alertMessage(error.message,"error");}finally{button.disabled=false;}
  });

  $("#project-milestone-form")?.addEventListener("submit",async event=>{
    event.preventDefault();const form=event.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{const id=form.dataset.projectId;await request("/api/workspace/projects/"+encodeURIComponent(id)+"/milestones",{method:"POST",body:{title:form.elements.title.value,description:form.elements.description.value,dueDate:form.elements.dueDate.value||null,status:"not_started"}});form.reset();await openProjectSpace(id,document.querySelector('[data-workspace-view="project-collaboration"]').dataset.backTo||"projects");alertMessage("Milestone added.","success");}
    catch(error){alertMessage(error.message,"error");}finally{button.disabled=false;}
  });
  $("#project-invite-form")?.addEventListener("submit",async event=>{
    event.preventDefault();const form=event.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{const id=form.dataset.projectId;const result=await request("/api/workspace/projects/"+encodeURIComponent(id)+"/invitations",{method:"POST",body:{username:form.elements.username.value,role:form.elements.role.value}});alertMessage(result.message,"success");form.reset();}
    catch(error){alertMessage(error.message,"error");}finally{button.disabled=false;}
  });
  $("#project-ownership-submit")?.addEventListener("click",async event=>{
    const button=event.currentTarget,id=button.dataset.projectId;
    if(!$("#project-ownership-accept").checked){alertMessage("Confirm that you have read the ownership notice first.","error");return;}
    button.disabled=true;
    try{const result=await request("/api/workspace/projects/"+encodeURIComponent(id)+"/ownership-acknowledgements",{method:"POST",body:{version:"1",accepted:true}});$("#project-ownership-status").textContent=result.message;$("#project-ownership-accept").checked=false;}
    catch(error){alertMessage(error.message,"error");}finally{button.disabled=false;}
  });
  document.addEventListener("change",async event=>{
    const role=event.target.closest("[data-project-role]");if(!role)return;
    const id=document.querySelector('[data-workspace-view="project-collaboration"]').dataset.projectId;
    try{const result=await request("/api/workspace/projects/"+encodeURIComponent(id)+"/team/"+encodeURIComponent(role.dataset.projectRole)+"/role",{method:"PATCH",body:{role:role.value}});alertMessage(result.message,"success");}
    catch(error){alertMessage(error.message,"error");await openProjectSpace(id,"projects");}
  });
  document.addEventListener("click",async event=>{
    const withdraw=event.target.closest("[data-withdraw-application]");
    const invitation=event.target.closest("[data-invitation-response]");
    if(withdraw){withdraw.disabled=true;try{const result=await request("/api/workspace/projects/"+encodeURIComponent(withdraw.dataset.projectId)+"/applications/"+encodeURIComponent(withdraw.dataset.withdrawApplication),{method:"DELETE"});alertMessage(result.message,"success");await loadProjectInbox();}catch(error){alertMessage(error.message,"error");withdraw.disabled=false;}return;}
    if(invitation){invitation.disabled=true;try{const result=await request("/api/workspace/project-invitations/"+encodeURIComponent(invitation.dataset.invitationResponse),{method:"PATCH",body:{status:invitation.dataset.status}});alertMessage(result.message,"success");await loadProjectInbox();}catch(error){alertMessage(error.message,"error");invitation.disabled=false;}return;}
    const removeMember=event.target.closest("[data-project-remove-member]");
    if(removeMember){if(!confirm("Remove this member from the project team?"))return;removeMember.disabled=true;try{const result=await request("/api/workspace/projects/"+encodeURIComponent(document.querySelector('[data-workspace-view="project-collaboration"]').dataset.projectId)+"/team/"+encodeURIComponent(removeMember.dataset.projectRemoveMember),{method:"DELETE"});alertMessage(result.message,"success");await openProjectSpace(document.querySelector('[data-workspace-view="project-collaboration"]').dataset.projectId,"projects");}catch(error){alertMessage(error.message,"error");removeMember.disabled=false;}return;}
    const app=event.target.closest("[data-application-review]");
    const milestone=event.target.closest("[data-milestone-done]");
    const lifecycle=event.target.closest("[data-project-lifecycle]");
    const archive=event.target.closest("[data-project-archive]");
    const id=document.querySelector('[data-workspace-view="project-collaboration"]').dataset.projectId;
    if(app){app.disabled=true;try{const result=await request("/api/workspace/projects/"+encodeURIComponent(id)+"/applications/"+encodeURIComponent(app.dataset.applicationReview),{method:"PATCH",body:{status:app.dataset.status}});alertMessage(result.message,"success");await openProjectSpace(id,"projects");}catch(error){alertMessage(error.message,"error");app.disabled=false;}return;}
    if(milestone){milestone.disabled=true;try{await request("/api/workspace/projects/"+encodeURIComponent(id)+"/milestones/"+encodeURIComponent(milestone.dataset.milestoneDone)+"/status",{method:"PATCH",body:{status:"completed"}});await openProjectSpace(id,"projects");alertMessage("Milestone completed.","success");}catch(error){alertMessage(error.message,"error");milestone.disabled=false;}return;}
    if(lifecycle||archive){const status=lifecycle?lifecycle.dataset.projectLifecycle:"completed",archived=Boolean(archive);try{const result=await request("/api/workspace/projects/"+encodeURIComponent(id)+"/lifecycle",{method:"PATCH",body:{status,archived}});alertMessage(result.message,"success");await openProjectSpace(id,"projects");}catch(error){alertMessage(error.message,"error");}return;}
  });
  $("#project-space-back")?.addEventListener("click",()=>switchView(document.querySelector('[data-workspace-view="project-collaboration"]').dataset.backTo||"projects"));
  $("#project-space-message-form")?.addEventListener("submit",async event=>{
    event.preventDefault();const form=event.currentTarget,button=form.querySelector("button");button.disabled=true;
    try{const result=await request("/api/workspace/projects/"+encodeURIComponent(form.dataset.projectId)+"/discussion",{method:"POST",body:{body:form.elements.body.value}});form.reset();alertMessage("Message sent.","success");await openProjectSpace(form.dataset.projectId,document.querySelector('[data-workspace-view="project-collaboration"]').dataset.backTo||"projects");}
    catch(error){alertMessage(error.message,"error");}finally{button.disabled=false;}
  });

  $("#project-application-form")?.addEventListener("submit",async event=>{
    event.preventDefault();const form=event.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{
      const result=await request("/api/workspace/projects/"+encodeURIComponent(form.dataset.projectId)+"/applications",{method:"POST",body:{
        motivation:form.elements.motivation.value,skills:splitList(form.elements.skills.value,20),
        experience:form.elements.experience.value,contribution:form.elements.contribution.value
      }});
      alertMessage(result.message,"success");form.reset();switchView("discover-projects");await loadDiscoverProjects($("#discover-projects-form").elements.q.value);
    }catch(error){alertMessage(error.message,"error");}finally{button.disabled=false;}
  });

  $("#project-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await request("/api/workspace/projects", { method: "POST", body: {
        title: form.elements.title.value, summary: form.elements.summary.value,
        description: form.elements.description.value, objective: form.elements.objective.value, expectedOutcome: form.elements.expectedOutcome.value, visibility: form.elements.visibility.value,
        status: form.elements.status.value, skillsNeeded: splitList(form.elements.skillsNeeded.value, 20)
      }});
      form.reset();
      alertMessage(result.message, "success");
      await loadProjects();
      await refreshOverview();
    } catch (error) { alertMessage(error.message, "error"); }
    finally { button.disabled = false; }
  });

  async function refreshOverview() {
    const data = await request("/api/workspace/overview");
    renderOverview(data);
  }

  document.addEventListener("submit", async event => {
    const form = event.target.closest("[data-project-edit]");
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await request("/api/workspace/projects/" + encodeURIComponent(form.dataset.projectEdit), {
        method: "PATCH",
        body: {
          title: form.elements.title.value,
          summary: form.elements.summary.value,
          description: form.elements.description.value,
          objective: form.elements.objective.value, expectedOutcome: form.elements.expectedOutcome.value,
          skillsNeeded: splitList(form.elements.skillsNeeded.value, 20),
          visibility: form.elements.visibility.value,
          status: form.elements.status.value
        }
      });
      alertMessage(result.message, "success");
      await loadProjects();
      await refreshOverview();
    } catch (error) {
      alertMessage(error.message, "error");
      button.disabled = false;
    }
  });

  document.addEventListener("click", async event => {
    const projectSpace = event.target.closest("[data-project-space]");
    const projectJoin = event.target.closest("[data-project-apply]");
    const projectReview = event.target.closest("[data-project-review]");
    if(projectSpace){const backTo=document.querySelector('[data-workspace-view="discover-projects"]:not([hidden])')?"discover-projects":"projects";await openProjectSpace(projectSpace.dataset.projectSpace,backTo);return;}
    if(projectJoin){document.querySelector("#project-application-form").dataset.projectId=projectJoin.dataset.projectApply;document.querySelector("#project-application-title").textContent="Apply to join: "+(projectJoin.closest(".project-item")?.querySelector("h3")?.textContent||"this project");switchView("apply-project");return;}
    if(projectReview){projectReview.disabled=true;try{const id=document.querySelector('[data-workspace-view="project-collaboration"]').dataset.projectId;const result=await request("/api/workspace/projects/"+encodeURIComponent(id)+"/team/"+encodeURIComponent(projectReview.dataset.projectReview),{method:"PATCH",body:{status:projectReview.dataset.status}});alertMessage(result.message,"success");await openProjectSpace(id,"projects");}catch(error){alertMessage(error.message,"error");projectReview.disabled=false;}return;}
    const connect = event.target.closest("[data-connect]");
    const communityOpen = event.target.closest("[data-community-open]");
    const communityChannel = event.target.closest("[data-community-channel]");
    const communityReplies = event.target.closest("[data-community-replies]");
    const communityInvitation = event.target.closest("[data-community-invitation]");
    const communityReport = event.target.closest("[data-community-report]");
    const communityModerate = event.target.closest("[data-community-moderate]");
    const reportStatus = event.target.closest("[data-report-status]");
    const communityRoleSave = event.target.closest("[data-community-role-save]");
    const communityMemberRemove = event.target.closest("[data-community-member-remove]");
    const communityReportLoad = event.target.closest("#community-report-load");
    const communityPageButton = event.target.closest("[data-community-page]");
    const communityJoin = event.target.closest("[data-community-join]");
    const communityLeave = event.target.closest("[data-community-leave]");
    const communityRequests = event.target.closest("[data-community-requests]");
    const communityRequestRespond = event.target.closest("[data-community-request-respond]");
    const respond = event.target.closest("[data-respond]");
    const read = event.target.closest("[data-read-notification]");
    const removeProject = event.target.closest("[data-project-delete]");
    const notificationRespond = event.target.closest("[data-notification-respond]");
    const notificationDelete = event.target.closest("[data-delete-notification]");
    const clearReadNotifications = event.target.closest("[data-clear-read-notifications]");
    const notificationProfile = event.target.closest("[data-notification-profile]");
    try {
      if (communityPageButton) {
        await loadCommunities($("#workspace-community-search").elements.q.value, Number(communityPageButton.dataset.communityPage));
      } else if (reportStatus) {
        const result=await request("/api/workspace/communities/"+encodeURIComponent(activeCommunity)+"/reports/"+encodeURIComponent(reportStatus.dataset.reportStatus),{method:"PATCH",body:{status:reportStatus.dataset.status}});
        alertMessage(result.message,"success");
        $("#community-report-load").click();
      } else if (communityReportLoad) {
        const data=await request("/api/workspace/communities/"+encodeURIComponent(activeCommunity)+"/reports");
        const target=$("#community-report-list");target.hidden=false;
        target.innerHTML=data.reports.length?data.reports.map(r=>'<article class="project-item"><div class="project-item-top"><strong>'+escapeHtml(r.reason)+'</strong><span class="project-status">'+escapeHtml(r.status)+'</span></div><p>'+escapeHtml(r.details||"No additional details.")+'</p><div class="card-actions"><button class="btn btn-secondary btn-small" type="button" data-report-status="'+escapeHtml(r.id)+'" data-status="reviewed">Mark reviewed</button><button class="btn btn-primary btn-small" type="button" data-report-status="'+escapeHtml(r.id)+'" data-status="resolved">Resolve</button><button class="btn btn-ghost btn-small" type="button" data-report-status="'+escapeHtml(r.id)+'" data-status="dismissed">Dismiss</button></div></article>').join(""):'<div class="empty-state">No reports have been submitted.</div>';
      } else if (communityRoleSave) {
        const userId=communityRoleSave.dataset.communityRoleSave;
        const select=document.querySelector('[data-community-role-select="'+CSS.escape(userId)+'"]');
        const result=await request("/api/workspace/communities/"+encodeURIComponent(activeCommunity)+"/members/"+encodeURIComponent(userId)+"/role",{method:"PATCH",body:{role:select.value}});
        alertMessage(result.message,"success");
        await openCommunityRoom(activeCommunity,$("#community-room-title").textContent,$("#community-room-description").textContent,$("#community-room-rules").textContent,$("#community-settings-form").elements.category.value,$("#community-settings-form").elements.visibility.value,$("#community-settings-form").elements.privateVisibility.value,activeCommunityRole);
      } else if (communityMemberRemove) {
        if(!window.confirm("Remove this member from the community?")) return;
        const result=await request("/api/workspace/communities/"+encodeURIComponent(activeCommunity)+"/members/"+encodeURIComponent(communityMemberRemove.dataset.communityMemberRemove),{method:"DELETE",body:{}});
        alertMessage(result.message,"success");
        await openCommunityRoom(activeCommunity,$("#community-room-title").textContent,$("#community-room-description").textContent,$("#community-room-rules").textContent,$("#community-settings-form").elements.category.value,$("#community-settings-form").elements.visibility.value,$("#community-settings-form").elements.privateVisibility.value,"owner");
      } else if (communityOpen) {
        await openCommunityRoom(communityOpen.dataset.communityOpen,communityOpen.dataset.communityName,communityOpen.dataset.communityDescription,communityOpen.dataset.communityRules,communityOpen.dataset.communityCategory,communityOpen.dataset.communityVisibility,communityOpen.dataset.communityPrivateVisibility,communityOpen.dataset.communityRole);
      } else if (communityChannel) {
        activeCommunityChannel=communityChannel.dataset.communityChannel;
        $$("#community-channel-list [data-community-channel]").forEach(button=>button.classList.toggle("active",button===communityChannel));
        $("#community-post-channel-label").textContent="Posting in "+communityChannel.dataset.channelName;
        await loadCommunityPosts(activeCommunityChannel);
      } else if (communityReplies) {
        await loadCommunityReplies(communityReplies.dataset.communityReplies);
      } else if (communityInvitation) {
        communityInvitation.disabled=true;
        const result=await request("/api/workspace/community-invitations/"+encodeURIComponent(communityInvitation.dataset.communityInvitation)+"/respond",{method:"POST",body:{status:communityInvitation.dataset.status}});
        alertMessage(result.message,"success");
        await loadCommunityInvitations();
        await loadCommunities($("#workspace-community-search").elements.q.value);
      } else if (communityModerate) {
        const postId=communityModerate.dataset.communityModerate,action=communityModerate.dataset.moderation;
        let body={};
        if(action==="remove"){
          if(!window.confirm("Remove this post from the community?")) return;
          body={remove:true};
        }else if(action==="pin") body={pinned:communityModerate.dataset.value==="true"};
        else if(action==="lock") body={locked:communityModerate.dataset.value==="true"};
        const result=await request("/api/workspace/community-posts/"+encodeURIComponent(postId)+"/moderation",{method:"PATCH",body});
        alertMessage(result.message,"success");
        if(activeCommunityChannel) await loadCommunityPosts(activeCommunityChannel);
      } else if (communityReport) {
        const reason=window.prompt("Why are you reporting this post? Enter spam, harassment, hate, misinformation, inappropriate, or other.");
        if(!reason) return;
        const normalized=reason.trim().toLowerCase();
        if(!["spam","harassment","hate","misinformation","inappropriate","other"].includes(normalized)) throw new Error("Choose one of the listed report reasons.");
        const details=window.prompt("Additional details (optional).")||"";
        const result=await request("/api/workspace/communities/"+encodeURIComponent(activeCommunity)+"/reports",{method:"POST",body:{postId:communityReport.dataset.communityReport,reason:normalized,details}});
        alertMessage(result.message,"success");
      } else if (communityRequests) {
        communityRequests.disabled = true;
        const id = communityRequests.dataset.communityRequests;
        const target = document.querySelector('[data-community-request-list="' + CSS.escape(id) + '"]');
        const data = await request("/api/workspace/communities/" + encodeURIComponent(id) + "/requests");
        target.hidden = false;
        target.innerHTML = data.requests.length ? '<div class="tag-row"><strong>Pending requests</strong></div>' + data.requests.map(member => '<div class="project-item"><strong>' + escapeHtml(member.display_name) + '</strong><div class="member-meta">@' + escapeHtml(member.username) + (member.headline ? ' · ' + escapeHtml(member.headline) : '') + '</div><div class="card-actions"><button class="btn btn-primary btn-small" type="button" data-community-request-respond="' + escapeHtml(id) + '" data-user-id="' + escapeHtml(member.user_id) + '" data-status="accepted">Approve</button><button class="btn btn-secondary btn-small" type="button" data-community-request-respond="' + escapeHtml(id) + '" data-user-id="' + escapeHtml(member.user_id) + '" data-status="declined">Decline</button></div></div>').join("") : '<p class="member-meta">There are no pending requests.</p>';
        communityRequests.disabled = false;
      } else if (communityRequestRespond) {
        communityRequestRespond.disabled = true;
        const id = communityRequestRespond.dataset.communityRequestRespond;
        const result = await request("/api/workspace/communities/" + encodeURIComponent(id) + "/requests/" + encodeURIComponent(communityRequestRespond.dataset.userId) + "/respond", {
          method: "POST", body: { status: communityRequestRespond.dataset.status }
        });
        alertMessage(result.message, "success");
        await loadCommunities($("#workspace-community-search").elements.q.value);
      } else if (communityJoin) {
        communityJoin.disabled = true;
        const result = await request("/api/workspace/communities/" + encodeURIComponent(communityJoin.dataset.communityJoin) + "/join", { method: "POST", body: {} });
        alertMessage(result.message, "success");
        await loadCommunities($("#workspace-community-search").elements.q.value);
      } else if (communityLeave) {
        if (!window.confirm("Leave this community?")) return;
        communityLeave.disabled = true;
        const result = await request("/api/workspace/communities/" + encodeURIComponent(communityLeave.dataset.communityLeave) + "/membership", { method: "DELETE", body: {} });
        alertMessage(result.message, "success");
        await loadCommunities($("#workspace-community-search").elements.q.value);
      } else if (removeProject) {
        if (!window.confirm("Delete this project? This action cannot be undone.")) return;
        removeProject.disabled = true;
        const id = removeProject.dataset.projectDelete;
        const result = await request("/api/workspace/projects/" + encodeURIComponent(id), { method: "DELETE", body: {} });
        alertMessage(result.message, "success");
        await loadProjects();
        await refreshOverview();
      } else if (connect) {
        connect.disabled = true;
        const result = await request("/api/workspace/connections", { method: "POST", body: { userId: connect.dataset.connect } });
        alertMessage(result.message, "success");
        await loadDiscover($("#discover-form").elements.q.value);
        await loadConnections();
        await refreshOverview();
      } else if (respond) {
        respond.disabled = true;
        const result = await request("/api/workspace/connections/" + encodeURIComponent(respond.dataset.respond) + "/respond", { method: "POST", body: { status: respond.dataset.status } });
        alertMessage(result.message, "success");
        await loadConnections();
        await loadDiscover($("#discover-form").elements.q.value);
        await refreshMessageBadge();
        await refreshOverview();
      } else if (notificationRespond) {
        const card = notificationRespond.closest(".notification-item");
        const actionButtons = card ? card.querySelectorAll("[data-notification-respond]") : [notificationRespond];
        actionButtons.forEach(button => { button.disabled = true; button.setAttribute("aria-busy", "true"); });
        const notificationId = notificationRespond.dataset.notificationId;
        const actorName = card?.querySelector(".notification-actor-name")?.textContent || "this member";
        try {
          const result = await request("/api/workspace/connections/" + encodeURIComponent(notificationRespond.dataset.notificationRespond) + "/respond", {
            method: "POST", body: { status: notificationRespond.dataset.status }
          });
          if (notificationId) await request("/api/workspace/notifications/" + encodeURIComponent(notificationId) + "/read", { method: "POST", body: {} });
          showNotificationToast(notificationRespond.dataset.status === "accepted" ? "You're now connected with " + actorName + "." : "Request from " + actorName + " declined.");
          await loadNotifications();
          await loadRecentNotifications();
          await loadConnections();
          await loadDiscover($("#discover-form").elements.q.value);
          await refreshMessageBadge();
          await refreshOverview();
        } catch (error) {
          actionButtons.forEach(button => { button.disabled = false; button.removeAttribute("aria-busy"); });
          throw error;
        }
      } else if (notificationProfile) {
        await loadNotificationProfile(notificationProfile.dataset.notificationProfile);
      } else if (notificationDelete) {
        const notificationId = notificationDelete.dataset.deleteNotification;
        const card = notificationDelete.closest(".notification-item");
        const actorName = card?.querySelector(".notification-actor-name")?.textContent || "Member";
        await request("/api/workspace/notifications/" + encodeURIComponent(notificationId), { method: "DELETE" });
        await loadNotifications();
        await loadRecentNotifications();
        await refreshOverview();
        showNotificationToast("Notification from " + actorName + " deleted.");
      } else if (clearReadNotifications) {
        if (!window.confirm("Clear all read notifications? Unread notifications and unanswered connection requests will remain.")) return;
        clearReadNotifications.disabled = true;
        try {
          const result = await request("/api/workspace/notifications/read", { method: "DELETE" });
          await loadNotifications();
          await loadRecentNotifications();
          await refreshOverview();
          showNotificationToast((result.deleted || 0) + " read notifications cleared.");
        } finally { clearReadNotifications.disabled = false; }
      } else if (read) {
        read.disabled = true;
        await request("/api/workspace/notifications/" + encodeURIComponent(read.dataset.readNotification) + "/read", { method: "POST", body: {} });
        await loadNotifications();
        await loadRecentNotifications();
        await refreshOverview();
      }
    } catch (error) { alertMessage(error.message, "error"); }
  });

  $("#mfa-enroll-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await request("/api/auth/mfa/enroll", { method: "POST", body: { currentPassword: form.elements.currentPassword.value } });
      $("#mfa-setup-secret").textContent = result.secret;
      $("#mfa-setup-uri").textContent = result.otpauthUri;
      $("#mfa-setup-panel").hidden = false;
      alertMessage(result.message, "success");
    } catch (error) { alertMessage(error.message, "error"); }
    finally { button.disabled = false; }
  });

  $("#mfa-confirm-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await request("/api/auth/mfa/confirm", { method: "POST", body: { code: form.elements.code.value } });
      $("#mfa-recovery-codes").textContent = result.recoveryCodes.join("\n");
      $("#mfa-recovery-panel").hidden = false;
      $("#mfa-setup-panel").hidden = true;
      form.reset();
      alertMessage(result.message, "success");
      await loadSettings();
    } catch (error) { alertMessage(error.message, "error"); }
    finally { button.disabled = false; }
  });

  $("#mfa-disable-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await request("/api/auth/mfa/disable", { method: "POST", body: { currentPassword: form.elements.currentPassword.value, code: form.elements.code.value } });
      form.reset();
      $("#mfa-recovery-panel").hidden = true;
      alertMessage(result.message, "success");
      await loadSettings();
    } catch (error) { alertMessage(error.message, "error"); }
    finally { button.disabled = false; }
  });

  $("#password-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const currentPassword = form.elements.currentPassword.value;
    const newPassword = form.elements.newPassword.value;
    if (newPassword !== form.elements.confirmPassword.value) {
      alertMessage("The new password and confirmation do not match.", "error");
      return;
    }
    button.disabled = true;
    try {
      await request("/api/auth/password/change", { method: "POST", body: { currentPassword, newPassword } });
      alertMessage("Password updated. Sign in again with your new password.", "success");
      window.setTimeout(() => window.location.replace("login.html"), 1200);
    } catch (error) {
      alertMessage(error.message, "error");
      button.disabled = false;
    }
  });

  $("#logout-button").addEventListener("click", async () => {
    const button = $("#logout-button");
    button.disabled = true;
    try { await request("/api/auth/logout", { method: "POST", body: {} }); }
    catch (_) {}
    window.location.replace("login.html");
  });

  initialize();
})();
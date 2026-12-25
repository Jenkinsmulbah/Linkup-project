(() => {
 const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];
 const data=window.LINKUP_DATA||{projects:[],people:[],communities:[]};
 const authBaseUrl=""; // Authentication pages remain on the main website.
 const apiBaseUrl=window.LINKUP_API_BASE_URL||"";
 const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
 const projectCard=p=>`<article class="project-card"><a href="project.html?id=${encodeURIComponent(p.id)}" aria-label="View ${esc(p.title)}"><div class="card-image"><img src="${esc(p.image)}" alt="" loading="lazy"><span class="pill">${esc(p.category)}</span></div><div class="card-body"><div class="card-meta"><span class="sample-label">${p.featured?"Featured example":"Project example"}</span><span class="inline-note">${esc(p.status)}</span></div><h3>${esc(p.title)}</h3><p>${esc(p.description)}</p><div class="skill-list">${p.skills.slice(0,3).map(s=>`<span class="skill">${esc(s)}</span>`).join("")}</div><div class="card-foot"><span>${esc(p.team)}</span><strong class="text-link">View project →</strong></div></div></a></article>`;
 const personCard=p=>`<article class="person-card"><div class="person-top"><img class="avatar" src="${esc(p.image)}" alt="" loading="lazy"><div><h3>${esc(p.name)}</h3><div class="role">${esc(p.role)}</div></div></div><p>${esc(p.bio)}</p><div class="skill-list">${p.skills.map(s=>`<span class="skill">${esc(s)}</span>`).join("")}</div><div class="card-foot"><span>${esc(p.area)}</span><span>Goal-led profile</span></div></article>`;
 const communityCard=c=>`<article class="community-card"><div class="card-image"><img src="${esc(c.image)}" alt="" loading="lazy"><span class="pill">${esc(c.category)}</span></div><div class="card-body"><h3>${esc(c.name)}</h3><p>${esc(c.description)}</p><div class="skill-list">${c.topics.map(t=>`<span class="skill">${esc(t)}</span>`).join("")}</div><div class="card-foot"><span>Shared interests</span><span>Explore interest →</span></div></div></article>`;
 // Theme
 const saved=localStorage.getItem("linkup-theme");
 if(saved==="dark"||saved==="light") document.documentElement.dataset.theme=saved;
 const themeBtn=$("[data-theme-toggle]");
 if(themeBtn) themeBtn.addEventListener("click",()=>{const next=document.documentElement.dataset.theme==="dark"?"light":"dark";document.documentElement.dataset.theme=next;localStorage.setItem("linkup-theme",next);});
 // Mobile navigation
 const menu=$("[data-menu-toggle]"),nav=$("#primary-nav");
 if(menu&&nav) menu.addEventListener("click",()=>{const open=nav.classList.toggle("open");menu.setAttribute("aria-expanded",String(open));menu.setAttribute("aria-label",open?"Close navigation menu":"Open navigation menu");menu.textContent=open?"✕":"☰";});
 // Installable web app shell. API traffic is never cached by the service worker.
 if(!document.querySelector('link[rel="manifest"]')){
  const manifest=document.createElement("link");
  manifest.rel="manifest";
  manifest.href="manifest.webmanifest";
  document.head.appendChild(manifest);
 }
 if("serviceWorker" in navigator && location.protocol==="https:"){
  window.addEventListener("load",()=>navigator.serviceWorker.register("./sw.js").catch(()=>{}),{once:true});
 }
 // Footer year
 $$("[data-year]").forEach(n=>n.textContent=new Date().getFullYear());
 // Auth handoff only when explicitly configured
 $$("[data-auth-link]").forEach(control=>{if(authBaseUrl){control.disabled=false;control.textContent=control.dataset.authPath==="/login"?"Continue to login":"Continue to registration";control.addEventListener("click",()=>{window.location.href=authBaseUrl+(control.dataset.authPath||"");});}});
 // Homepage previews
 const hp=$("[data-home-projects]"); if(hp) hp.innerHTML=data.projects.filter(p=>p.featured).slice(0,3).map(projectCard).join("");
 const hpeople=$("[data-home-people]"); if(hpeople) hpeople.innerHTML=data.people.slice(0,3).map(personCard).join("");
 const hc=$("[data-home-communities]"); if(hc) hc.innerHTML=data.communities.map(communityCard).join("");
 // Public project data is shared by the homepage preview and full project explorer.
 let publicProjectsPromise;
 const fetchPublicProjects=()=>{
  if(!apiBaseUrl)return Promise.reject(new Error("The public project service is not configured."));
  if(!publicProjectsPromise)publicProjectsPromise=fetch(apiBaseUrl+"/api/public/projects",{headers:{Accept:"application/json"},credentials:"omit"})
   .then(async response=>{const payload=await response.json().catch(()=>({}));if(!response.ok)throw new Error(payload.error||"Could not load public projects.");return Array.isArray(payload.projects)?payload.projects:[];})
   .catch(error=>{publicProjectsPromise=null;throw error;});
  return publicProjectsPromise;
 };
 const publicProjectCard=p=>{
  const skills=Array.isArray(p.skills_needed)?p.skills_needed:[];
  const location=[p.owner_city,p.owner_country].filter(Boolean).join(", ");
  const owner=[p.owner_name||"LINKUP member",p.owner_headline].filter(Boolean).join(" · ");
  return `<article class="project-card live-project-card"><div class="card-body">
   <div class="card-meta"><span class="sample-label">Open collaboration project</span><span class="inline-note">Public</span></div>
   <h3>${esc(p.title)}</h3><p class="live-project-summary">${esc(p.summary||"")}</p>
   <p>${esc(p.description||"The project owner has not added a detailed description yet.")}</p>
   <div class="skill-list">${skills.map(skill=>`<span class="skill">${esc(skill)}</span>`).join("")}</div>
   <div class="card-foot"><span>${esc(owner)}${location?" · "+esc(location):""}</span><span>${esc(new Date(p.created_at).toLocaleDateString())}</span></div>
   <div class="card-actions"><a class="text-link" href="project.html?id=${encodeURIComponent(p.id)}">View project preview →</a><a class="btn btn-primary btn-small live-project-action" href="login.html">Sign in to connect</a></div>
  </div></article>`;
 };
 // Homepage project preview.
 const homeProjectGrid=$("[data-home-projects]");
 if(homeProjectGrid){
  const homeEmpty=$("[data-home-project-empty]");
  fetchPublicProjects().then(rows=>{
   homeProjectGrid.innerHTML=rows.slice(0,3).map(publicProjectCard).join("");
   if(homeEmpty)homeEmpty.hidden=rows.length>0;
   if(!rows.length&&homeEmpty){homeEmpty.querySelector("h3").textContent="No public projects are open yet";homeEmpty.querySelector("p").textContent="Projects appear here when members publish them for collaboration.";}
  }).catch(()=>{
   if(homeEmpty){homeEmpty.hidden=false;homeEmpty.querySelector("h3").textContent="Projects are temporarily unavailable";homeEmpty.querySelector("p").textContent="Please try again shortly or visit the project explorer.";}
  });
 }
 // Full public project explorer.
 const pg=$("[data-project-grid]");
 if(pg){
  const search=$("[data-project-search]"),sort=$("[data-project-sort]"),count=$("[data-project-count]"),empty=$("[data-project-empty]");
  let publicProjects=[];
  const render=()=>{
   const q=(search.value||"").toLowerCase().trim();
   let rows=publicProjects.filter(p=>!q||[p.title,p.summary,p.description,p.owner_name,p.owner_headline,...(p.skills_needed||[])].join(" ").toLowerCase().includes(q));
   if(sort.value==="title")rows.sort((a,b)=>a.title.localeCompare(b.title));
   else rows.sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
   pg.innerHTML=rows.map(publicProjectCard).join("");
   count.textContent=`${rows.length} ${rows.length===1?"public project":"public projects"} open for collaboration`;
   empty.style.display=rows.length?"none":"block";
   if(!rows.length){empty.querySelector("h3").textContent=publicProjects.length?"No matching projects":"No public projects are open for collaboration yet";empty.querySelector("p").textContent=publicProjects.length?"Try another search term.":"Projects will appear here when members publish them with public visibility and open collaboration status.";}
  };
  search.addEventListener("input",render);
  sort.addEventListener("change",render);
  $("[data-clear-project-filters]")?.addEventListener("click",()=>{search.value="";sort.value="newest";render();});
  pg.innerHTML='<div class="empty-state" style="display:block">Loading public projects…</div>';
  empty.style.display="none";
  fetchPublicProjects().then(rows=>{publicProjects=rows;render();}).catch(error=>{
   pg.innerHTML="";empty.style.display="block";empty.querySelector("h3").textContent="We couldn't load projects";empty.querySelector("p").textContent="Check your connection and try again. "+error.message;
  });
 }
 // Live public member discovery. Search and collaboration filters are applied by the API.
 const peopleGrid=$("[data-people-grid]");
 if(peopleGrid){
  const search=$("[data-people-search]"),cat=$("[data-people-category]"),count=$("[data-people-count]"),empty=$("[data-people-empty]");
  const clear=$("[data-clear-people-filters]");
  let requestController=null, debounceTimer=null, requestNumber=0;
  const render=(rows)=>{
   peopleGrid.innerHTML=rows.map(memberCard).join("");
   count.textContent=rows.length+" "+(rows.length===1?"member profile":"member profiles")+" found";
   empty.style.display=rows.length?"none":"block";
   if(!rows.length){
    empty.querySelector("h3").textContent="No matching member profiles";
    empty.querySelector("p").textContent="Try a different name, skill or interest, or clear the filters.";
   }
  };
  const load=async()=>{
   const current=++requestNumber;
   if(requestController)requestController.abort();
   requestController=new AbortController();
   const params=new URLSearchParams();
   const q=(search.value||"").trim();
   if(q)params.set("q",q);
   if(cat.value==="open")params.set("open","true");
   const query=params.toString();
   peopleGrid.innerHTML='<div class="empty-state" style="display:block">Searching member profiles…</div>';
   empty.style.display="none";
   try{
    if(!apiBaseUrl)throw new Error("The public member service is not configured.");
    const response=await fetch(apiBaseUrl+"/api/public/people"+(query?"?"+query:""),{
     headers:{Accept:"application/json"},credentials:"omit",signal:requestController.signal
    });
    const payload=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(payload.error||"Could not load member profiles.");
    if(current!==requestNumber)return;
    const rows=Array.isArray(payload.people)?payload.people:[];
    render(rows);
   }catch(error){
    if(error.name==="AbortError"||current!==requestNumber)return;
    peopleGrid.innerHTML="";
    empty.style.display="block";
    empty.querySelector("h3").textContent="We couldn't load member profiles";
    empty.querySelector("p").textContent="Check your connection and try again. "+error.message;
   }
  };
  const scheduleLoad=()=>{
   clearTimeout(debounceTimer);
   debounceTimer=setTimeout(load,250);
  };
  search.addEventListener("input",scheduleLoad);
  cat.addEventListener("change",load);
  if(clear)clear.addEventListener("click",()=>{search.value="";cat.value="";load();});
  load();
 }
 // Public community directory.
 const communityGrid=$("[data-community-grid]");
 if(communityGrid){
  const search=$("[data-community-search]"),category=$("[data-community-category]"),count=$("[data-community-count]"),empty=$("[data-community-empty]");
  let rows=[];
  const render=()=>{
   const q=(search.value||"").toLowerCase().trim(),cat=(category.value||"").toLowerCase();
   const filtered=rows.filter(c=>(!cat||String(c.category).toLowerCase()===cat)&&(!q||[c.name,c.description,c.category].join(" ").toLowerCase().includes(q)));
   communityGrid.innerHTML=filtered.map(c=>`<article class="community-card"><div class="card-body"><div class="card-meta"><span class="sample-label">${esc(c.category)}</span><span class="inline-note">${Number(c.member_count)} members</span></div><h3>${esc(c.name)}</h3><p>${esc(c.description||"This community has not added a description yet.")}</p><div class="card-foot"><span>${c.visibility === "public" ? "Public community" : "Private · approval required"}</span><a class="text-link" href="login.html?next=workspace">Log in to view →</a></div></div></article>`).join("");
   count.textContent=filtered.length+" discoverable "+(filtered.length===1?"community":"communities");
   empty.style.display=filtered.length?"none":"block";
  };
  const load=()=>{
   if(!apiBaseUrl){empty.style.display="block";return;}
   communityGrid.innerHTML='<div class="empty-state">Loading public communities…</div>';empty.style.display="none";
   fetch(apiBaseUrl+"/api/public/communities",{headers:{Accept:"application/json"},credentials:"omit"})
    .then(async r=>{const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"Could not load communities.");return Array.isArray(d.communities)?d.communities:[];})
    .then(data=>{rows=data;render();})
    .catch(error=>{communityGrid.innerHTML="";empty.style.display="block";empty.querySelector("h3").textContent="Communities are temporarily unavailable";empty.querySelector("p").textContent=error.message;});
  };
  search.addEventListener("input",render);category.addEventListener("change",render);load();
 }
 // Live public project preview. Only public fields from the public API are rendered here.
 const title=$("[data-detail-title]");
 if(title){
  const id=new URLSearchParams(location.search).get("id");
  const state=$("[data-detail-state]");
  const detail=$("[data-live-project-detail]");
  const showState=(heading,message)=>{
   if(detail)detail.style.display="none";
   if(state){state.style.display="block";state.innerHTML="<h3>"+esc(heading)+"</h3><p>"+esc(message)+"</p><a class='text-link' href='projects.html'>Return to projects</a>";}
   title.textContent=heading;
  };
  if(!id)showState("Project not found","This project link is incomplete. Return to the project explorer and choose a project.");
  else if(!apiBaseUrl)showState("Project preview unavailable","The project service is not configured. Please try again later.");
  else{
   title.textContent="Loading project…";
   fetchPublicProjects().then(rows=>{
    const p=rows.find(row=>String(row.id)===id);
    if(!p){showState("Project not available","This project may have been closed, made private or removed by its owner.");return;}
    title.textContent=p.title||"Project preview";
    $("[data-detail-intro]").textContent=p.summary||"Explore this project's goals and the skills its owner is looking for.";
    $("[data-detail-description]").textContent=p.description||"The project owner has not added a detailed description yet.";
    $("[data-detail-summary]").textContent=p.summary||"No summary has been provided.";
    $("[data-detail-skills]").innerHTML=(Array.isArray(p.skills_needed)?p.skills_needed:[]).map(skill=>"<span class='skill'>"+esc(skill)+"</span>").join("")||"<span class='inline-note'>No specific skills listed.</span>";
    $("[data-detail-owner]").textContent="Project owner: "+(p.owner_name||"LINKUP member")+(p.owner_headline?" · "+p.owner_headline:"");
    $("[data-detail-date]").textContent=p.created_at?"Published "+new Date(p.created_at).toLocaleDateString():"";
    $("[data-detail-status]").textContent="Open for collaboration";
    document.title=(p.title||"Project preview")+" | LINKUP";
    const action=$("[data-detail-action]");
    if(action)action.href="login.html";
    if(state)state.style.display="none";
    if(detail)detail.style.display="grid";
   }).catch(()=>showState("Project preview unavailable","We couldn't load this project. Check your connection and try again."));
  }
 }
})();

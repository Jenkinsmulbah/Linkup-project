(() => {
 const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];
 const data=window.LINKUP_DATA||{projects:[],people:[],communities:[]};
 const authBaseUrl=""; // Set this to the separately deployed LINKUP application URL when available.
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
 // Project listing filters
 const pg=$("[data-project-grid]");
 if(pg){
  const search=$("[data-project-search]"),cat=$("[data-project-category]"),sort=$("[data-project-sort]"),count=$("[data-project-count]"),empty=$("[data-project-empty]");
  const render=()=>{let rows=[...data.projects];const q=(search.value||"").toLowerCase().trim();if(q)rows=rows.filter(p=>[p.title,p.description,p.category,...p.skills].join(" ").toLowerCase().includes(q));if(cat.value)rows=rows.filter(p=>p.category===cat.value);if(sort.value==="newest")rows.sort((a,b)=>b.date.localeCompare(a.date));if(sort.value==="title")rows.sort((a,b)=>a.title.localeCompare(b.title));if(sort.value==="featured")rows.sort((a,b)=>Number(b.featured)-Number(a.featured));pg.innerHTML=rows.map(projectCard).join("");count.textContent=`${rows.length} ${rows.length===1?"project":"projects"} available`;empty.style.display=rows.length?"none":"block";};
  [search,cat,sort].forEach(el=>el.addEventListener("input",render));$("[data-clear-project-filters]")?.addEventListener("click",()=>{search.value="";cat.value="";sort.value="featured";render();});render();
 }
 // People listing filters
 const peopleGrid=$("[data-people-grid]");
 if(peopleGrid){
  const search=$("[data-people-search]"),cat=$("[data-people-category]"),count=$("[data-people-count]"),empty=$("[data-people-empty]");
  const render=()=>{const q=(search.value||"").toLowerCase().trim();const rows=data.people.filter(p=>(!cat.value||p.area===cat.value)&&(!q||[p.name,p.role,p.bio,p.area,p.goal,...p.skills,...p.interests].join(" ").toLowerCase().includes(q)));peopleGrid.innerHTML=rows.map(personCard).join("");count.textContent=`${rows.length} ${rows.length===1?"profile":"profiles"} available`;empty.style.display=rows.length?"none":"block";};
  [search,cat].forEach(el=>el.addEventListener("input",render));$("[data-clear-people-filters]")?.addEventListener("click",()=>{search.value="";cat.value="";render();});render();
 }
 const cg=$("[data-community-grid]");if(cg)cg.innerHTML=data.communities.map(communityCard).join("");
 // Project detail
 const title=$("[data-detail-title]");
 if(title){const id=new URLSearchParams(location.search).get("id");const p=data.projects.find(x=>x.id===id);if(p){title.textContent=p.title;$("[data-detail-intro]").textContent=p.intro;$("[data-detail-image]").src=p.image;$("[data-detail-image]").alt=`Project image for ${p.title}`;$("[data-detail-category]").textContent=p.category;$("[data-detail-status]").textContent=p.status;$("[data-detail-description]").textContent=p.description;$("[data-detail-purpose]").textContent=p.purpose;$("[data-detail-team]").textContent=p.team;$("[data-detail-skills]").innerHTML=p.skills.map(s=>`<span class="skill">${esc(s)}</span>`).join("");document.title=`${p.title} | LINKUP`;}}
})();

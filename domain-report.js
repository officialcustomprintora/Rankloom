'use strict';

const searchScope='https://www.googleapis.com/auth/webmasters.readonly';
let googleSession=null, googleSdkPromise=null, clientIdPromise=null, authorizationEpoch=0;
const syncTasks=new Map();
const syncMessages=new Map();
function rankingRows(project) {
  const fresh=project.searchConsole?.queries||[];
  if(!fresh.length)return project.keys;
  const found=new Set(fresh.map(k=>k.keyword.toLowerCase()));
  return [...fresh,...project.keys.filter(k=>!found.has(k.keyword.toLowerCase()))];
}
function trafficRows(project){
  if(!project.searchConsole)return project.history;
  const m=new Map(project.history.map(r=>[r.date,r]));
  for(const r of project.searchConsole.daily)m.set(r.date,r);
  return [...m.values()].sort((a,b)=>a.date.localeCompare(b.date));
}
function renderWhenActive(id) {
  if(db.active===id && ['Overview','Rank tracker','Keyword explorer','Backlink explorer','Settings'].includes(page))content();
}
function safeLink(raw,label) {
  try {const url=new URL(raw);if(!/^https?:$/.test(url.protocol))throw Error();return '<a href="'+esc(url.href)+'" target="_blank" rel="noopener noreferrer">'+esc(label)+'</a>';}catch{return esc(label);}
}
function scanPhrases(scans){
  const terms=new Map();
  for(const scan of scans){
    let slug='';
    try{slug=decodeURIComponent(new URL(scan.url).pathname.split('/').filter(Boolean).at(-1)||'').replace(/[-_]+/g,' ');}catch{}
    const candidates=[...scan.h1.map(s=>[s,'H1']),...(slug?[[slug,'Page URL']]:[]),...scan.h2.map(s=>[s,'H2'])];
    for(const [phrase,signal] of candidates){
      const words=phrase.trim().split(/\s+/);
      if(words.length<1||words.length>12||phrase.length<4||/^https?:/i.test(phrase)||/^(frequently asked questions|contact us|about us|learn more|related products|table of contents|menu|search|home|reviews)$/i.test(phrase))continue;
      const key=phrase.toLowerCase().replace(/[^\p{L}\p{N} ]/gu,'').trim();
      if(!terms.has(key))terms.set(key,{phrase,signal,url:scan.url});
    }
  }
  return [...terms.values()].sort((a,b)=>Number(a.signal==='H2')-Number(b.signal==='H2')).slice(0,40);
}
async function publicDiscovery(id, url) {
  const result=await fetch('/api/domain-links?domain='+encodeURIComponent(db.projects[id].domain),{signal:AbortSignal.timeout(15000)});
  if(!result.ok)throw Error('Public backlink indexes could not be reached.');
  const data=await result.json();
  if(!Array.isArray(data.providers))throw Error('Public backlink indexes did not return a result.');
  return data;
}
async function discoveryPages(id,url){
  const primary=await fetchPage(url);
  keepAnalysis(id,primary);
  const originalHost=url.hostname.replace(/^www\./,'');
  const extras=(primary.internalPages||[]).filter(s=>{try{return new URL(s).hostname.replace(/^www\./,'')===originalHost;}catch{return false;}}).slice(0,2);
  const more=await Promise.allSettled(extras.map(s=>fetchPage(new URL(s))));
  const pages=[primary,...more.filter(r=>r.status==='fulfilled').map(r=>r.value)];
  const candidates=[...new Set(pages.flatMap(scan=>scan.externalPages||[]))].filter(u=>!sameSite(new URL(u),originalHost)).slice(0,2);
  const checks=await Promise.allSettled(candidates.map(async source=>{
    const data=await fetchPage(new URL(source),originalHost);
    if(sameSite(new URL(data.url),originalHost))return [];
    return (data.matchingLinks||[]).map(r=>({source:data.url,target:r.target,label:decodeText(r.anchor)||data.title||data.url}));
  }));
  const verified=[...new Map(checks.filter(c=>c.status==='fulfilled').flatMap(c=>c.value).map(r=>[r.source+'|'+r.target,r])).values()];
  return {verified,sourcesChecked:checks.filter(c=>c.status==='fulfilled').length,sourcesTried:candidates.length,pages:pages.map(x=>x.url), terms:scanPhrases(pages),attempted:1+extras.length, checkedAt:new Date().toISOString()};
}
async function runDomain(raw){
  let url;try{url=normalizeTarget(raw);}catch{notice('Enter a public domain or HTTPS page URL.');return;}
  const id=projectForPage(url),project=db.projects[id];
  selectAnalysisProject(id);
  if(pendingScans.has(id))return;
  pendingScans.add(id);scanErrors.delete(id);content();
  const report=project.domainReport||{providers:[]};
  const update=()=>{project.domainReport=report;save();renderWhenActive(id);};
  const pages=discoveryPages(id,url).then(value=>{report.pages=value;report.pageError='';update();}).catch(e=>{report.pageError=e.message;scanErrors.set(id,e.message);update();});
  const links=publicDiscovery(id,url).then(value=>{
    report.providers=value.providers.map(source=>{
      const old=report.providers?.find(p=>p.name===source.name);
      if(source.state==='unavailable'&&old?.links.length)return {...old,state:'unavailable',lastAttempt:value.checkedAt};
      return {...source,checkedAt:value.checkedAt};
    });report.linkError='';update();
  }).catch(e=>{report.linkError=e.message;update();});
  const search=validSession()?syncGoogle(id).catch(()=>{}):Promise.resolve();
  await Promise.allSettled([pages,links,search]);pendingScans.delete(id);renderWhenActive(id);
}
function indexedLinks(project){
  const report=project.domainReport;
  const items=[...(report?.providers||[]).flatMap(p=>p.links.map(r=>({...r,index:p.name}))),...(report?.pages?.verified||[]).map(r=>({...r,index:'Verified in source HTML'}))];
  return [...new Map(items.map(r=>[r.source+'|'+r.target,r])).values()];
}
function publicLinkPanel(project){
  const report=project.domainReport;if(!report)return '';
  const found=indexedLinks(project),sources=(report.providers||[]).map(p=>p.name+' · '+(p.state==='unavailable'?(p.links.length?'unavailable, showing saved matches':'unavailable'):p.state==='partial'?'partial coverage':p.links.length+' matches')).join(' | ');
  return '<section class="surface"><h2>Public backlink matches</h2><p class="subtext">References found in English Wikipedia and Hacker News, plus inbound links verified on a sample of sites linked from the analyzed pages.</p>'+
    (found.length?'<div class="table-scroll"><table><thead><tr><th>Referring page</th><th>Target URL</th><th>Index</th></tr></thead><tbody>'+found.slice(0,15).map(r=>'<tr><td>'+safeLink(r.source,r.label||r.source)+'</td><td>'+safeLink(r.target,r.target)+'</td><td>'+esc(r.index)+'</td></tr>').join('')+'</tbody></table></div>':
    '<p>'+(report.linkError?'Lookup unavailable.':report.providers?.some(p=>p.state!=='unavailable')?'No matches in the indexes that responded.':pendingScans.has(db.active)?'Checking public indexes…':'No index results available.')+'</p>')+
    '<p class="subtext">'+esc(report.linkError||sources)+(report.pages?' · Linked source pages read: '+(report.pages.sourcesChecked||0)+' of '+(report.pages.sourcesTried||0):'')+'</p></section>';
}
function candidatePanel(project) {
  const info=project.domainReport?.pages;if(!info)return '';
  return '<section class="surface"><h2>On-page keyword candidates</h2><p class="subtext">'+info.pages.length+' of '+info.attempted+' sampled pages read · '+esc(info.checkedAt.slice(0,10))+'. Phrases come from headings and page URLs. Google query measurements appear separately.</p>'+
    (info.terms.length?'<details open><summary>'+info.terms.length+' candidates</summary><div class="table-scroll"><table><thead><tr><th>Candidate</th><th>Evidence</th><th>Page</th></tr></thead><tbody>'+info.terms.slice(0,12).map(t=>'<tr><td>'+esc(t.phrase)+'</td><td>'+esc(t.signal)+'</td><td>'+safeLink(t.url,new URL(t.url).pathname)+'</td></tr>').join('')+'</tbody></table></div></details>':'<p>No usable heading or URL phrases in the sample.</p>')+'</section>';
}
function googlePanel(project) {
  if(project.demo)return '';
  const data=project.searchConsole, busy=syncTasks.has(db.active);
  let label=busy?'Reading Google data…':validSession()?'Refresh Google data':'Connect Search Console';
  let detail=data?'<p class="subtext">'+esc(data.property)+' · '+esc(data.start)+' through '+esc(data.end)+' · retrieved '+esc(data.checkedAt.slice(0,10))+'</p>'+
    '<p><strong>'+num(data.clicks)+' Google Search clicks</strong> · '+num(data.impressions)+' impressions · '+(data.position==null?'—':num(data.position))+' average position.</p>'+
    genericTable(['Top Google queries','Avg. position','Clicks','Impressions'],data.queries.slice(0,8).map(k=>[k.keyword,num(k.position),num(k.clicks),num(k.impressions)])):
    '<p class="subtext">Authorize a verified property to load actual queries, average positions and Google Search clicks. Google reports these with a delay. Competitor properties require permission.</p>';
  return '<section class="surface"><div class="panelhead"><h2>Google search performance</h2><button class="btn" data-act="gsc-connect" '+(busy?'disabled':'')+'>'+esc(label)+'</button></div>'+detail+
    (syncMessages.get(db.active)?'<p role="status" class="subtext">'+esc(syncMessages.get(db.active))+'</p>':'')+'</section>';
}
function validSession(){return googleSession && googleSession.until>Date.now()+30000;}
function readLocalClient(){try{return localStorage.getItem('rankloom.googleClientId')||'';}catch{return '';}}
function validClientId(value){return /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(value);}
async function oauthClientId(){
  const local=readLocalClient();if(validClientId(local))return local;
  if(!clientIdPromise)clientIdPromise=fetch('/api/search-console-config',{signal:AbortSignal.timeout(6000)}).then(r=>r.ok?r.json():{}).then(j=>validClientId(j.clientId)?j.clientId:'').catch(()=>'');
  return clientIdPromise;
}
function googleSetup(){
  modal('Set up Google sign-in','<p>This site needs a registered Google web OAuth client before it can request read-only Search Console access. A public client ID identifies the app.</p>'+
    '<ol><li>In Google Cloud, enable the Search Console API and configure the OAuth consent screen for the read-only Search Console scope.</li><li>Create a Web application OAuth client. Add this authorized JavaScript origin: <strong>'+esc(location.origin)+'</strong>.</li><li>Enter its public client ID below, or have the site owner set GOOGLE_OAUTH_CLIENT_ID for all users.</li></ol>'+
    '<p class="subtext">'+safeLink('https://console.cloud.google.com/apis/library/searchconsole.googleapis.com','Google Cloud API setup')+'</p>'+
    '<form id="gsc-config-form"><div class="block"><label for="gsc-client">Public web client ID</label><input id="gsc-client" required placeholder="…apps.googleusercontent.com"></div><p class="issue" id="gsc-config-error"></p><div class="modal-actions"><button class="btn dark">Save client ID</button></div></form>');
}
function loadGoogle(){
  if(window.google?.accounts?.oauth2)return Promise.resolve();
  if(!googleSdkPromise)googleSdkPromise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;
    const fail=()=>{clearTimeout(timer);script.remove();googleSdkPromise=null;reject(Error('Google sign-in could not load. Check your connection and try again.'));};
    const timer=setTimeout(fail,12000);
    script.onload=()=>{clearTimeout(timer);window.google?.accounts?.oauth2?resolve():fail();};script.onerror=fail;
    document.head.appendChild(script);
  });
  return googleSdkPromise;
}
async function connectSearch(){
  const id=db.active;
  if(validSession()){try{await syncGoogle(id);}catch{}return;}
  const client=await oauthClientId();if(db.active!==id)return;
  if(!client){googleSetup();return;}
  modal('Connect Search Console','<p>Rankloom will read Google Search queries, positions and clicks for '+esc(p().domain)+'. Your Google access token stays in this tab. Retrieved reports are saved in this browser.</p><p id="gsc-status" role="status">Loading Google sign-in…</p><div class="modal-actions"><button class="btn dark" id="gsc-authorize" disabled>Continue with Google</button></div>');
  const start=$('#gsc-authorize'),status=$('#gsc-status');
  try{
    await loadGoogle();
    if(!start.isConnected)return;
    const clientObj=google.accounts.oauth2.initTokenClient({client_id:client,scope:searchScope,include_granted_scopes:false,
      error_callback:()=>{status.textContent='Google sign-in was closed or blocked. You can try again.';start.disabled=false;},
      callback:async response=>{
        if(response.error||!response.access_token){status.textContent='Google access was not granted. Check the account and consent settings.';start.disabled=false;return;}
        googleSession={token:response.access_token,until:Date.now()+Number(response.expires_in||3600)*1000};
        authorizationEpoch++;
        if($('#dialog').open && start.isConnected)closeModal();
        try{await syncGoogle(id);}catch{}
      }});
    status.textContent='Choose a Google account with access to this property.';start.disabled=false;
    start.onclick=()=>{start.disabled=true;clientObj.requestAccessToken({prompt:'select_account'});};
  }catch(e){status.textContent=e.message;}
}
async function googleRequest(path,token,body) {
  const response=await fetch('https://www.googleapis.com/webmasters/v3/'+path,{
    method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(22000),referrerPolicy:'no-referrer'});
  if(response.status===401){if(googleSession?.token===token)googleSession=null;throw Error('Google authorization expired. Reconnect to refresh the saved report.');}
  if(!response.ok)throw Error(response.status===403?'Google denied access. Check property permissions, OAuth scope and that the Search Console API is enabled.':'Google could not return the report (HTTP '+response.status+'). Try again.');
  return response.json();
}
function chooseProperty(siteEntries,domain) {
  const permitted=(siteEntries||[]).filter(s=>['siteOwner','siteFullUser','siteRestrictedUser'].includes(s.permissionLevel)).map(s=>s.siteUrl);
  return ['sc-domain:'+domain,'https://'+domain+'/','https://www.'+domain+'/','http://'+domain+'/','http://www.'+domain+'/'].find(s=>permitted.includes(s));
}
function syncGoogle(id){
  if(syncTasks.has(id))return syncTasks.get(id);
  const job=runGoogleSync(id).catch(e=>{syncMessages.set(id,e.message||'Unable to read the Google report.');throw e;})
    .finally(()=>{syncTasks.delete(id);renderWhenActive(id);});
  syncTasks.set(id,job);renderWhenActive(id);return job;
}
async function runGoogleSync(id){
  if(!validSession())throw Error('Sign in to Google to fetch this property.');
  const project=db.projects[id],epoch=authorizationEpoch,token=googleSession.token;
  syncMessages.delete(id);
  const sites=await googleRequest('sites',token);
  const property=chooseProperty(sites.siteEntry,project.domain);
  if(!property)throw Error('This account has no matching verified domain or root URL-prefix property. Choose an account with access to '+project.domain+'.');
  const end=shifted(dateStr(new Date()),-3),start=shifted(end,-27),previousEnd=shifted(start,-1);
  const path='sites/'+encodeURIComponent(property)+'/searchAnalytics/query';
  const query=(startDate,endDate,dimensions,rowLimit)=>googleRequest(path,token,{startDate,endDate,dimensions,rowLimit,type:'web',dataState:'final',aggregationType:'byProperty'});
  const [current,prior,days,total]=await Promise.all([query(start,end,['query'],1000),query(shifted(previousEnd,-27),previousEnd,['query'],1000),query(shifted(end,-179),end,['date'],180),query(start,end,[],1)]);
  if(epoch!==authorizationEpoch || googleSession?.token!==token)throw Error('Google connection changed. Refresh this report.');
  const previous=new Map((prior.rows||[]).map(row=>[row.keys[0],row.position]));
  const sum=total.rows?.[0]||{};
  const snapshot={property,start,end,checkedAt:new Date().toISOString(),clicks:sum.clicks||0,impressions:sum.impressions||0,position:sum.position??null,
    queries:(current.rows||[]).map(r=>({keyword:r.keys[0],position:r.position,previous:previous.get(r.keys[0])??null,
      impressions:r.impressions,clicks:r.clicks,difficulty:null,volume:null,intent:'Unclassified'})),
    daily:(days.rows||[]).map(r=>({date:r.keys[0],clicks:r.clicks}))};
  const old=project.searchConsole;project.searchConsole=snapshot;
  if(!save()){project.searchConsole=old;throw Error('Browser storage is full. The previous report was kept.');}
  syncMessages.set(id,'Google report updated. Showing up to 1,000 returned queries for the last 28 days of the selected final-data window.');
}
function disconnectGoogle(){
  const token=googleSession?.token;authorizationEpoch++;googleSession=null;
  if(token&&window.google?.accounts?.oauth2)google.accounts.oauth2.revoke(token,()=>{});
  syncMessages.set(db.active,'Disconnected. Previously downloaded reports remain in this browser.');content();
}

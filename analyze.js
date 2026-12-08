'use strict';

const pendingScans = new Set();
const scanErrors = new Map();
let draftTitle = '';
let draftSource = 'Local draft';

function startPanel() {
  const project = p();
  const stored = readableScan(project.lastAnalysis);
  const error = scanErrors.get(db.active);
  const busy = pendingScans.has(db.active);
  return '<section class="surface scan-panel"><div><h2>Analyze a website</h2><p class="subtext">Enter a domain to find on-page keyword candidates and publicly indexed backlinks.</p></div>' +
    '<form id="domainanalysis"><label for="analysisdomain" class="sr-only">Website domain or URL</label>' +
    '<input id="analysisdomain" placeholder="Enter a domain or page URL" value="' + esc(project.demo ? '' : project.domain) + '" required maxlength="2048">' +
    '<button class="btn green" '+(busy?'disabled':'')+'>'+ic('search')+(busy?'Analyzing…':'Analyze website')+'</button></form>' +
    (busy ? '<p role="status" class="subtext">Reading pages and looking up public backlinks…</p>' : '') +
    (error ? '<div class="scan-alert" role="alert">'+esc(error)+' <button type="button" data-act="pastepage" class="textbtn">Analyze saved HTML</button></div>' : '') +
    (stored ? '<details><summary>Page audit details</summary>'+renderScan(stored)+'</details>' : '') + '</section>';
}

function scanChecks(r) {
  return [
    ['Page title', !!r.title, r.title || 'Add a descriptive page title.'],
    ['Meta description', !!r.description, r.description || 'Add a unique meta description.'],
    ['Primary heading', r.h1.length === 1 && !!r.h1[0], r.h1.join(' · ') || 'Add a descriptive H1 heading.'],
    ['Canonical URL', !!r.canonical, r.canonical || 'Review the canonical URL for this page.'],
    ['Indexing directive', !/(?:^|[\s,])(noindex|none)(?:$|[\s,])/i.test(r.robots), r.robots || 'No indexing restriction found in the page meta tags.'],
    ['Image alternatives', !r.missingAlt, r.images+' images checked. '+r.missingAlt+' missing an alt attribute.'],
    ['Document language', !!r.lang, r.lang || 'Add a language attribute to the HTML element.'],
    ...(r.schemaCount > 0 ? [['JSON-LD syntax', r.validSchemas === r.schemaCount, r.validSchemas+' of '+r.schemaCount+' JSON-LD blocks contain valid JSON objects.']] : [])
  ];
}

function renderScan(r) {
  const checks = scanChecks(r);
  const passed = checks.filter(c => c[1]).length;
  const topics = [...new Set([...r.h1, ...r.h2])].filter(Boolean).slice(0, 6);
  return '<article class="scan-result"><div class="panelhead"><div><span class="subtext">'+
    (r.source === 'html' ? 'Saved HTML analysis' : 'Live page analysis')+' · '+esc(r.date)+'</span><h2>'+esc(r.title || r.url)+'</h2>'+
    '<p>'+esc(r.url)+'</p></div><span class="tag">'+passed+'/'+checks.length+' checks passed</span></div>'+
    '<p>'+esc(r.description || 'The page has no meta description.')+'</p><div class="scan-counts"><span>'+(r.h1Count??r.h1.length)+' H1</span><span>'+(r.h2Count??r.h2.length)+' H2</span><span>'+r.internal+' internal links</span><span>'+r.external+' external links</span></div>'+
    (topics.length?'<p class="subtext">Page topics · Select one to draft content</p><div>'+topics.map(t=>'<button class="chip" data-act="scantopic" data-val="'+esc(t)+'">'+esc(t)+'</button>').join('')+'</div>':'')+
    '<details><summary>View all on-page checks</summary>'+checks.map(([label,ok,note])=>'<div class="list-item"><span class="'+(ok?'ok':'issue')+'">'+ic(ok?'check':'info')+'</span><div><strong>'+esc(label)+'</strong><p>'+esc(note)+'</p></div></div>').join('')+'</details></article>';
}

function projectForPage(url) {
  const domain = url.hostname.replace(/^www\./, '').toLowerCase();
  const id = 'site:'+domain;
  if (!db.projects[id]) db.projects[id] = {...base(), domain, demo:false};
  return id;
}

function normalizeTarget(raw) {
  const s = raw.trim();
  const url = new URL(s.includes('://') ? s : 'https://'+s);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port || !isDomain(url.hostname)) throw Error('Enter a public domain or page URL.');
  url.protocol = 'https:';
  url.hash = '';
  return url;
}

function selectAnalysisProject(id) {
  if (db.active !== id) {
    db.active=id; apiKey=''; selected=''; analysisText=''; audienceText=''; aiJob++; save();
  }
  if ($('#dialog').open) closeModal();
  navigate('Overview');
}

function keepAnalysis(projectId, result) {
  const project = db.projects[projectId];
  const stamp = new Date().toISOString();
  const record = {...result,date:stamp.slice(0,10)};
  project.lastAnalysis=record;
  const audit = {url:result.url, date:record.date, checks:scanChecks(record)};
  project.audits.unshift(audit);
  save();
}

function analysisFromHTML(doc,url) {
  const content = selector => (doc.querySelector(selector)?.textContent || '').trim().slice(0,550);
  const headings = selector => [...doc.querySelectorAll(selector)].slice(0,30).map(e=>e.textContent.trim().slice(0,550));
  const imgs = [...doc.querySelectorAll('img')];
  let internal=0,external=0;
  for (const e of doc.querySelectorAll('a[data-audit-href]')) {
    const href=e.getAttribute('data-audit-href');
    if (!href || href.startsWith('#')) continue;
    try {const u=new URL(href,url);if(/^https?:$/.test(u.protocol)) {if(u.hostname.replace(/^www\./,'')===url.hostname.replace(/^www\./,'')) internal++;else external++;}}catch{}
  }
  const schemas=[...doc.querySelectorAll('script[type="application/ld+json"]')];
  const validSchemas=schemas.filter(el=>{try{const value=JSON.parse(el.textContent);return value && typeof value==='object';}catch{return false;}}).length;
  return {url:url.href,schemaCount:schemas.length,validSchemas,h1Count:doc.querySelectorAll('h1').length,h2Count:doc.querySelectorAll('h2').length,title:content('title'),description:doc.querySelector('meta[name="description" i]')?.content||'',
    h1:headings('h1'),h2:headings('h2'),lang:doc.documentElement.lang,images:imgs.length,missingAlt:imgs.filter(i=>!i.hasAttribute('alt')).length,
    canonical:doc.querySelector('link[rel~="canonical" i]')?.getAttribute('data-audit-href')||'',
    robots:[...doc.querySelectorAll('meta[name="robots" i],meta[name="googlebot" i]')].map(r=>r.content).join(' '),internal,external,source:'html'};
}

function localDraft(c) {
  if (c.format === 'Content brief') return outline(c);
  const term = c.topic;
  const aud = c.audience || 'readers researching '+term;
  if (c.format === 'Page title ideas') {
    return 'Page title ideas — '+term+'\n\n'+[
      term+' | '+c.domain,
      'How to Choose '+term,
      term+' Compared: Features, Options and Costs',
      'A Buyer’s Guide to '+term,
      term+': Common Questions Answered'
    ].map((v,i)=>(i+1)+'. '+v).join('\n')+'\n\nEditorial check\nUse a title that matches the page content and the needs of '+aud+'.';
  }
  const intent = c.keyword?.intent;
  return 'Search intent worksheet — '+term+'\n\n'+
    (intent && intent!=='Unclassified'?'Project intent classification: '+intent+'.':'This project has no measured intent classification for the term.')+
    '\n\nAudience\n'+aud+'\n\nReview the search results\nCompare the types of pages ranking for this exact query. Product listings suggest buying intent, comparisons suggest evaluation, and explanations suggest informational intent.\n\nContent decision\nIdentify the reader’s main task, pick a matching page format, and document an example or result you can show first-hand.';
}

function readableScan(raw) {
  if (!raw || raw.source !== 'live' || raw.decoded) return raw;
  const element = document.createElement('textarea');
  const decode = value => {
    element.innerHTML = String(value || '').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return element.value;
  };
  return {...raw, decoded:true, title:decode(raw.title), description:decode(raw.description),
    h1:raw.h1.map(decode), h2:raw.h2.map(decode)};
}

/** The local app's single page: vanilla HTML/CSS/JS, served by src/app/server.ts. */
export const APP_HTML = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Forecast Desk</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%231f6feb'/%3E%3Cellipse cx='16' cy='16' rx='11' ry='6.5' transform='rotate(-35 16 16)' fill='%23fff'/%3E%3Cpath d='M12.6 18.4l6.8-4.8M13.6 16.2l1.4 2M15.3 15l1.4 2M17 13.8l1.4 2' stroke='%231f6feb' stroke-width='1.3' stroke-linecap='round'/%3E%3C/svg%3E">
<style>
:root{--bg:#f5f6f8;--card:#fff;--ink:#16202c;--muted:#5d6b7c;--line:#dde3ea;--accent:#1f6feb;--ok:#1a7f45;--warn-bg:#fff4dc;--warn-ink:#7a4b00;--bad:#c62828;--soft:#eef2f7;--s1:#2a78d6;--s2:#eb6834;--s3:#1baf7a}
@media (prefers-color-scheme:dark){:root{--bg:#0e131a;--card:#161d27;--ink:#e6ecf2;--muted:#94a3b5;--line:#273242;--accent:#5b9dff;--ok:#43c47a;--warn-bg:#3a2c0e;--warn-ink:#f3cf86;--bad:#ff6b6b;--soft:#1d2633;--s1:#3987e5;--s2:#d95926;--s3:#199e70}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
header{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line)}
.bar{max-width:1080px;margin:0 auto;padding:12px 16px;display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.brand{font-weight:700;font-size:16px}
.sport{display:inline-flex;border:1px solid var(--line);border-radius:9px;overflow:hidden;margin-right:auto}
.sport a{font-size:14px;padding:5px 12px;color:var(--muted);text-decoration:none}.sport a.on{background:var(--accent);color:#fff;font-weight:600}
nav button{font:inherit;font-size:14px;background:none;border:0;color:var(--muted);padding:6px 10px;border-radius:8px;cursor:pointer}
nav button.on{background:var(--soft);color:var(--ink);font-weight:600}
main{max-width:1080px;margin:0 auto;padding:20px 16px 60px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin-bottom:16px}
h2{font-size:17px;margin:0 0 10px}.small{font-size:13px;color:var(--muted)}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
select,input[type=text]{font:inherit;font-size:14px;padding:5px 8px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink)}
label{font-size:14px;display:flex;align-items:center;gap:6px}
.btn{font:inherit;font-size:14px;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:8px;padding:7px 12px;cursor:pointer}
.btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}.btn:disabled{opacity:.5;cursor:default}
.grid{display:grid;grid-template-columns:minmax(240px,320px) 1fr;gap:16px;align-items:start}
.grid>*{min-width:0}
@media (max-width:760px){.grid{grid-template-columns:1fr}}
.games{max-height:70vh;overflow:auto;padding:6px}
.game{display:block;width:100%;text-align:left;font:inherit;background:none;border:0;border-radius:8px;padding:8px 10px;cursor:pointer;color:var(--ink)}
.game:hover{background:var(--soft)}.game.on{background:var(--soft);outline:2px solid var(--accent)}
.game .t{font-weight:600}.game .s{font-size:12px;color:var(--muted)}
.pill{display:inline-block;font-size:11px;font-weight:600;border-radius:999px;padding:1px 7px;margin-left:6px;background:var(--soft);color:var(--muted)}
.pill.sec{background:#1f6feb22;color:var(--accent)}.pill.off{background:var(--ok);color:#fff}.pill.bad{background:var(--bad);color:#fff}.pill.warn{background:var(--warn-bg);color:var(--warn-ink)}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:6px 6px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:500;white-space:nowrap}td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
td.main,th.main{font-weight:650}
.team{font-size:14px;font-weight:650;margin:14px 0 4px}
details.tgroup{border-bottom:1px solid var(--line)}details.tgroup>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px;padding:10px 2px;font-size:14px;font-weight:650}
details.tgroup>summary::-webkit-details-marker{display:none}details.tgroup>summary::before{content:'';width:6px;height:6px;border-right:2px solid var(--muted);border-bottom:2px solid var(--muted);transform:rotate(-45deg);transition:transform .15s;flex:none}
details.tgroup[open]>summary::before{transform:rotate(45deg)}details.tgroup>summary .small{font-weight:400}details.tgroup>.scroll{margin-bottom:10px}
.linkbtn{font:inherit;font-size:13px;background:none;border:0;color:var(--muted);cursor:pointer;padding:4px 6px;text-decoration:underline}
pre{background:var(--soft);border-radius:8px;padding:10px;font-size:12px;max-height:340px;overflow:auto;white-space:pre-wrap;margin:10px 0 0}
.empty{color:var(--muted);font-size:14px;padding:8px 2px}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px;background:var(--line)}.dot.ok{background:var(--ok)}.dot.bad{background:var(--bad)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:16px}
.n.other{border-left:1px solid var(--line);padding-left:12px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px}
.hsum .hs{display:flex;align-items:center;gap:14px}.hsum .big{flex:none;width:14px;height:14px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 5px color-mix(in srgb,var(--ok) 20%,transparent)}
.hsum.bad .big{background:var(--bad);box-shadow:0 0 0 5px color-mix(in srgb,var(--bad) 20%,transparent)}.hsum .hh{font-size:18px;font-weight:650}.hsum ul{margin:10px 0 0;padding-left:46px;font-size:14px}.hsum li{margin:3px 0}
.acts{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px 20px}.act .btn{width:100%;text-align:left}.act .small{margin-top:6px}
#jobs code{font-size:11px;color:var(--muted)}#hnote a{color:var(--accent)}#hchips{margin-bottom:10px}.tile .v{font-size:20px;font-weight:650}
iframe{display:block;width:100%;height:80vh;border:0;background:transparent}
.lede{font-size:14px;color:var(--muted);margin:0 0 12px;max-width:70ch}
tr:hover>td{background:var(--soft)}
td.main,th.main{background:color-mix(in srgb,var(--accent) 9%,transparent)}
tr.dim>td{color:var(--muted)}td.when{white-space:nowrap}
.glance{background:var(--soft);border-radius:12px;padding:14px 16px;margin:14px 0}
.gl-head{font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:10px}
.vs{display:flex;justify-content:space-between;gap:12px;font-weight:650;font-size:15px;margin-bottom:6px}.vs .r{text-align:right}
.split{display:flex;height:8px;border-radius:999px;overflow:hidden;background:var(--line)}.split .a{background:var(--muted)}.split .b{background:var(--accent)}
.gtiles{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0 10px}
.gtile{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:8px 10px;min-width:0}.gtile.lead{border-color:var(--accent)}
.gtile .v{font-size:22px;font-weight:700;font-variant-numeric:tabular-nums}
.verdict{font-size:14px;margin:0}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden;vertical-align:middle}
.seg button{font:inherit;font-size:13px;border:0;background:var(--card);color:var(--muted);padding:5px 10px;cursor:pointer}.seg button.on{background:var(--accent);color:#fff;font-weight:600}
.ctl{display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin:16px 0 8px;font-size:13px;color:var(--muted)}
.wkbar{display:flex;align-items:center;gap:6px;margin-bottom:4px}.wkbar h2{margin:0 auto 0 0}
.wkbtn{font:inherit;font-size:16px;line-height:1;width:30px;height:30px;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:8px;cursor:pointer}.wkbtn:disabled{opacity:.35;cursor:default}
.day{font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);padding:14px 10px 4px}.day:first-child{padding-top:4px}
.game .tm{display:flex;justify-content:space-between;gap:10px;font-weight:550}.game .tm.w{font-weight:700}.game .tm.l{color:var(--muted);font-weight:400}.game .sc{font-variant-numeric:tabular-nums}
.game .s{margin-top:2px}.game .s .pill{margin-left:8px}
.hero{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:14px}
.hero .tn{font-size:21px;font-weight:700;letter-spacing:-.01em;line-height:1.2}.hero .pts{font-size:34px;font-weight:700;line-height:1.1;font-variant-numeric:tabular-nums}
.hero .r{text-align:right}.hero .l{color:var(--muted)}.hero .l .tn,.hero .l .pts{font-weight:500}
.hero .mid{font-size:12px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);background:var(--soft);border-radius:999px;padding:3px 10px}
.herosub{margin-top:6px}
.ic{display:inline-block;flex:none;margin-right:6px;vertical-align:middle}.ic.m{width:11px;height:11px;border-radius:50%;background:var(--s1)}.ic.k{width:4px;height:14px;border-radius:2px;background:var(--s2)}.ic.v{width:9px;height:9px;border:2px solid var(--s3);transform:rotate(45deg);margin-left:2px;margin-right:8px}
.h3{font-size:17px;font-weight:700;margin:26px 0 6px}
.key{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:12px;color:var(--muted);margin:10px 0 0}.key span{display:inline-flex;align-items:center}
svg.mv{width:100%;height:auto;display:block;margin:2px 0 10px;overflow:visible}
.mv .grid{stroke:var(--line);stroke-width:1}.mv text{fill:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}.mv text.lbl{fill:var(--ink);font-size:12px;font-weight:600}
.mv .col{fill:transparent}.mv .col:hover,.mv .col:focus{fill:var(--soft);outline:none}
.mv polyline{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.mv circle{stroke:var(--card);stroke-width:2;pointer-events:none}.mv polyline{pointer-events:none}
.chips{display:inline-flex;flex-wrap:wrap;gap:4px;background:var(--soft);border-radius:10px;padding:3px}
.chip{font:inherit;font-size:13px;border:0;background:none;color:var(--muted);border-radius:8px;padding:5px 10px;cursor:pointer;white-space:nowrap}.chip:hover{color:var(--ink)}
.chip.on{background:var(--card);color:var(--ink);font-weight:600;box-shadow:0 1px 2px rgba(16,24,40,.12)}
.chip .ct{display:inline-block;min-width:18px;text-align:center;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;border-radius:999px;padding:0 5px;margin-left:2px;background:var(--line);color:var(--muted)}.chip.on .ct{background:var(--accent);color:#fff}
.pl{display:grid;grid-template-columns:minmax(150px,230px) 1fr;gap:4px 18px;padding:11px 2px;border-top:1px solid var(--line)}
.pl .who{font-weight:650;font-size:14px}.pl .who .small{font-weight:400}.pl .tags{margin-top:3px}.pl .tags .pill:first-child{margin-left:0}
.pl .what{font-size:14px;min-width:0}.pl .what .small{margin-top:2px}
details.more{margin-top:6px;font-size:13px}details.more>summary{cursor:pointer;color:var(--muted)}
.old{padding:6px 0 6px 10px;margin-top:6px;border-top:1px dashed var(--line);font-size:13px}.old .pill{margin-left:0}
.nsum{display:inline-flex;flex-wrap:wrap;gap:4px;align-items:center}.nsum .pill{margin-left:0}
@media (max-width:600px){.pl{grid-template-columns:1fr}}
.pill.ok{background:var(--ok);color:#fff}
#ptiles{grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}
.rt{position:relative;display:inline-block;width:130px;height:16px;vertical-align:middle}
.rt:before{content:"";position:absolute;left:0;right:0;top:7px;height:2px;background:var(--line);border-radius:1px}
.rt u{position:absolute;top:6px;height:4px;border-radius:2px;background:var(--muted);opacity:.45}
.rt b{position:absolute;top:1px;width:2px;height:14px;margin-left:-1px;background:var(--ink);opacity:.55}
.rt i{position:absolute;top:3px;width:10px;height:10px;margin-left:-5px;border-radius:50%;background:var(--s1);box-shadow:0 0 0 2px var(--card)}
.rt.thin i{background:var(--muted)}
table.pk td,table.pk th{white-space:nowrap}table.pk tr.grp td{background:var(--soft);font-weight:600}
table.pk .pc{display:inline-block;min-width:38px;text-align:right;font-weight:650;font-variant-numeric:tabular-nums;margin-right:6px}
@media (max-width:520px){.gtile{padding:8px}.gtile .v{font-size:19px}.hero .tn{font-size:17px}.hero .pts{font-size:26px}.hero{gap:8px}}
</style></head>
<body>
<header><div class="bar"><div class="brand">Forecast Desk</div>
<div class="sport"><a href="/" class="on">Football</a><a href="/cbb">Basketball</a></div>
<nav><button data-tab="board" class="on" title="This week at a glance: where the model disagrees with the market, and how it has done so far.">Board</button><button data-tab="games" title="One game at a time: what the model, the markets and the injury news said at each look.">Games</button><button data-tab="news" title="Who is out, doubtful or back, by team.">News</button><button data-tab="picks" title="What shows and writers picked, and how those picks turned out.">Picks</button><button data-tab="health" title="Whether the scheduled jobs are running, and buttons to run them by hand.">Health &amp; actions</button></nav></div></header>
<main>
<section id="tab-board"><iframe id="tracker" src="/tracker" title="Tracker page" scrolling="no"></iframe></section>

<section id="tab-games" hidden>
  <div class="grid">
    <div class="card"><div class="wkbar"><h2 id="wk">Games</h2><button class="wkbtn" id="wkprev" title="Earlier week" aria-label="Earlier week" hidden>&lsaquo;</button><button class="wkbtn" id="wknext" title="Later week" aria-label="Later week" hidden>&rsaquo;</button></div><p class="lede">Pick a game to see what the model, the markets and the injury news said.</p>
      <div class="row"><label><input type="checkbox" id="gsec"> SEC only</label><input type="text" id="gq" placeholder="Search team" style="flex:1;min-width:120px"></div>
      <div class="games" id="glist"></div></div>
    <div class="card" id="gdetail"><div class="empty">Pick a game.</div></div>
  </div>
</section>

<section id="tab-news" hidden>
  <div class="card"><h2>Injury and availability news</h2><p class="lede">Who is out, doubtful or back, pulled from conference reports, articles and shows. Each player shows his latest report, with earlier ones behind it. Recaps of games already played are left out.</p>
    <div class="row"><select id="ndays"><option value="2">Last 2 days</option><option value="4" selected>Last 4 days</option><option value="7">Last 7 days</option></select>
      <label><input type="checkbox" id="nsec" checked> SEC only</label><input type="text" id="nq" placeholder="Filter team" style="flex:1;min-width:120px"></div>
    <div class="row" style="justify-content:space-between"><div class="chips" id="nchips" role="group" aria-label="Filter by status"></div><div><button class="linkbtn" id="nopen">Expand all</button><button class="linkbtn" id="nclose">Collapse all</button></div></div>
    <div id="nlist"></div></div>
</section>

<section id="tab-picks" hidden>
  <div class="card"><h2>Picks scorecard</h2>
    <p class="lede">What shows and writers picked, graded after the games. Against the spread, a source has to win 52.4% just to break even. The models do not use any of this.</p>
    <div class="tiles" id="ptiles" style="margin-top:12px"></div>
    <div class="row" style="justify-content:space-between"><div class="chips" id="psort" role="group" aria-label="Order sources by"></div><label><input type="checkbox" id="pmin" checked> Only sources with 10+ graded picks</label></div>
    <div class="key" id="pkey"></div>
    <div id="pboard"></div></div>
  <div class="card"><h2>Recent picks</h2>
    <div class="row"><select id="pdays" aria-label="Window"><option value="3">Last 3 days</option><option value="7" selected>Last 7 days</option><option value="14">Last 14 days</option><option value="30">Last 30 days</option><option value="60">Last 60 days</option></select><input type="text" id="pq" placeholder="Filter team or source" style="flex:1;min-width:120px"></div>
    <div class="row"><div class="chips" id="pchips" role="group" aria-label="Filter by result"></div></div>
    <div id="plist"></div></div>
</section>

<section id="tab-health" hidden>
  <p class="lede">Is everything running? Each job below says when it last worked. The buttons run the same commands the schedule does.</p>
  <div class="card hsum" id="hsum"></div>
  <div class="tiles" id="tiles"></div>
  <div class="h3">Scheduled jobs</div>
  <div class="chips" id="hchips" role="group" aria-label="Filter jobs"></div>
  <div class="card" id="jobs"></div>
  <div class="h3">Run something now</div>
  <div class="card"><div class="acts" id="actions"></div><div class="small" id="hnote" style="margin-top:10px"></div><pre id="out" hidden></pre></div>
</section>
</main>
<script>
var TZ='America/Chicago';
function t(iso,opt){return iso?new Date(iso).toLocaleString('en-US',Object.assign({timeZone:TZ},opt||{weekday:'short',hour:'numeric',minute:'2-digit'})):'—'}
function ago(iso){if(!iso)return 'never';var m=Math.round((Date.now()-Date.parse(iso))/60000);if(m<60)return m+' min ago';var h=Math.round(m/60);if(h<48)return h+' h ago';return Math.round(h/24)+' days ago'}
function pct(x){return x==null?'—':Math.round(x*100)+'%'}
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function get(u){return fetch(u).then(function(r){return r.json()})}

// tabs
var tabs=document.querySelectorAll('nav button');
function show(name){tabs.forEach(function(b){b.classList.toggle('on',b.dataset.tab===name)});
['board','games','news','picks','health'].forEach(function(n){document.getElementById('tab-'+n).hidden=n!==name});
try{localStorage.setItem('desk-tab',name)}catch(e){}
if(name==='games')loadGames();if(name==='news')loadNews();if(name==='picks')loadPicks();if(name==='health')loadHealth();}
tabs.forEach(function(b){b.addEventListener('click',function(){show(b.dataset.tab)})});

// games
var games=[],sel=null,flip=false,asLine=false;
var wk=null,wkMax=null,wkOk=false;
function wkUrl(w){return '/api/games?season='+w.season+'&week='+w.week}
function loadGames(){fetch(wk?wkUrl(wk):'/api/games').then(function(r){if(!r.ok)throw 0;return r.json()}).then(function(d){games=d.games||[];
if(d.week){wk={season:d.season,week:d.week};if(wkMax==null){wkMax=d.week;
// Earlier weeks are offered only where they can be read (the shared copy carries the current week only).
if(d.week>1)fetch(wkUrl({season:d.season,week:d.week-1})).then(function(r){wkOk=r.ok;wkNav()}).catch(function(){})}}
document.getElementById('wk').textContent=d.week?'Week '+d.week:'Games';wkNav();renderList()}).catch(function(){if(wk&&wkMax!=null&&wk.week!==wkMax){wk.week=wkMax;loadGames()}})}
function wkNav(){var p=document.getElementById('wkprev'),n=document.getElementById('wknext');p.hidden=n.hidden=!wkOk||!wk;if(wk){p.disabled=wk.week<=1;n.disabled=wk.week>=wkMax}}
document.getElementById('wkprev').addEventListener('click',function(){if(wk&&wk.week>1){wk.week--;loadGames()}});
document.getElementById('wknext').addEventListener('click',function(){if(wk&&wk.week<wkMax){wk.week++;loadGames()}});
function renderList(){var sec=document.getElementById('gsec').checked,q=document.getElementById('gq').value.toLowerCase(),last='';
var html=games.filter(function(g){return(!sec||g.sec)&&(!q||(g.home+' '+g.away).toLowerCase().indexOf(q)>=0)}).map(function(g){
var day=t(g.kickoff_utc,{weekday:'long',month:'short',day:'numeric'}),hd=day!==last?'<div class="day">'+day+'</div>':'';last=day;
var fin=g.completed&&g.home_points!=null,hw=fin&&g.home_points>g.away_points,aw=fin&&g.away_points>g.home_points;
return hd+'<button class="game'+(sel===g.game_id?' on':'')+'" data-id="'+g.game_id+'"><div class="tm'+(aw?' w':hw?' l':'')+'"><span>'+esc(g.away)+'</span><span class="sc">'+(fin?g.away_points:'')+'</span></div><div class="tm'+(hw?' w':aw?' l':'')+'"><span>'+esc(g.home)+'</span><span class="sc">'+(fin?g.home_points:'')+'</span></div><div class="s">'+t(g.kickoff_utc,{hour:'numeric',minute:'2-digit'})+(fin?' · Final':'')+(g.sec?'<span class="pill sec">SEC</span>':'')+'</div></button>'}).join('');
var el=document.getElementById('glist');el.innerHTML=html||'<div class="empty">No games match.</div>';
el.querySelectorAll('.game').forEach(function(b){b.addEventListener('click',function(){sel=Number(b.dataset.id);flip=false;renderList();loadGame()})})}
document.getElementById('gsec').addEventListener('change',renderList);document.getElementById('gq').addEventListener('input',renderList);
var ORDER=['v5.3-fused','v3-anchor','v1-blend','v5.2-fused','v5.1-fused','v5-fused','v4.1-avail','v4-avail','v2-qb'],READ=['v3-anchor','v1-blend'],MAIN={};
function loadGame(){get('/api/game?id='+sel).then(renderGame)}
function ncdf(x){var t=1/(1+0.3275911*Math.abs(x)/Math.SQRT2),y=1-((((1.061405429*t-1.453152027)*t+1.421413741)*t-0.284496736)*t+0.254829592)*t*Math.exp(-x*x/2);return x<0?(1-y)/2:(1+y)/2}
function nq(p){p=Math.min(0.999,Math.max(0.001,p));var lo=-6,hi=6;for(var i=0;i<60;i++){var m=(lo+hi)/2;if(ncdf(m)<p)lo=m;else hi=m}return (lo+hi)/2}
function fl(x){if(x==null)return '—';x=Math.round(x*2)/2;return x===0?'PK':(x>0?'+':'−')+Math.abs(x)}
function line(p){return p==null?null:-13.5*nq(p)}
var showAll=false;
var KIND={tuesday:['Tuesday','The early look, Tuesday 7 AM, before most of the week’s news.'],report:['After injury report','Wednesday evening, right after the SEC’s first availability report.'],friday:['Friday','Friday evening, after most lineup news is out.'],pregame:['Pregame','About 90 minutes before kickoff. The last look.'],manual:['Manual check','Run by hand outside the schedule. Shown for reference, never scored.']};
function shortM(m){return m.replace(/-(fused|anchor|blend|avail|qb)$/,'')}
function gtile(label,val,sub,tip,lead){return '<div class="gtile'+(lead?' lead':'')+'" title="'+esc(tip)+'"><div class="small">'+label+'</div><div class="v">'+val+'</div><div class="small">'+sub+'</div></div>'}
var KSHORT={tuesday:'Tuesday',report:'Report',friday:'Friday',pregame:'Pregame'};
// Model, Kalshi and Vegas at each scheduled look. val(series,snapshot) gives the number to plot (null to skip), up = better for the chosen team.
function moveChart(keys,snaps,val,fmt,inv,side){var ks=keys.filter(function(k){return snaps[k].kind!=='manual'});if(ks.length<2)return '';
var all=[],ser=[['Model','--s1','m'],['Kalshi','--s2','k'],['Vegas','--s3','v']].map(function(d){return{n:d[0],c:d[1],v:ks.map(function(k){var x=val(d[2],snaps[k]);if(x!=null)all.push(inv?-x:x);return x==null?null:(inv?-x:x)})}});
if(!all.length)return '';
var lo=Math.min.apply(null,all),hi=Math.max.apply(null,all),span=hi-lo,step=span<=10?2:span<=25?5:10;lo=Math.floor((lo-1)/step)*step;hi=Math.ceil((hi+1)/step)*step;
var box=document.getElementById('gdetail'),W=Math.max(300,Math.min(720,(box?box.clientWidth:640)-38)),H=200,L=44,R=W-92,T=12,B=156,n=ks.length;
function X(i){return L+18+(R-L-36)*i/(n-1)}function Y(v){return B-(v-lo)/(hi-lo)*(B-T)}function F(v){return fmt(inv?-v:v)}
var o='<svg class="mv" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Model, Kalshi and Vegas at each look, for '+esc(side)+'">';
for(var v=lo;v<=hi+0.001;v+=step)o+='<line class="grid" x1="'+L+'" x2="'+R+'" y1="'+Y(v)+'" y2="'+Y(v)+'"/><text x="'+(L-8)+'" y="'+(Y(v)+4)+'" text-anchor="end">'+F(v)+'</text>';
var cw=(R-L)/n;ks.forEach(function(k,i){var s=snaps[k],K=KIND[s.kind]||[s.kind];
var tip=K[0]+', '+t(s.at)+': '+ser.filter(function(q){return q.v[i]!=null}).map(function(q){return q.n+' '+F(q.v[i])}).join(' · ');
o+='<rect class="col" x="'+(X(i)-cw/2)+'" y="'+(T-6)+'" width="'+cw+'" height="'+(B-T+12)+'" rx="6" title="'+esc(tip)+'"/><text x="'+X(i)+'" y="'+(B+22)+'" text-anchor="middle">'+esc(KSHORT[s.kind]||s.kind)+'</text>'});
var ends=[];ser.forEach(function(q){var pts=[],lastI=-1;q.v.forEach(function(v,i){if(v!=null){pts.push(X(i)+','+Y(v));lastI=i}});if(lastI<0)return;
o+='<polyline points="'+pts.join(' ')+'" style="stroke:var('+q.c+')"/>';q.v.forEach(function(v,i){if(v!=null)o+='<circle cx="'+X(i)+'" cy="'+Y(v)+'" r="4.5" style="fill:var('+q.c+')"/>'});
ends.push({x:X(lastI)+10,y:Y(q.v[lastI]),t:q.n+' '+F(q.v[lastI])})});
ends.sort(function(a,b){return a.y-b.y});for(var i=1;i<ends.length;i++)if(ends[i].y-ends[i-1].y<14)ends[i].y=ends[i-1].y+14;
var over=ends.length?ends[ends.length-1].y-(B+2):0;if(over>0)ends.forEach(function(e){e.y-=over});
ends.forEach(function(e){o+='<text class="lbl" x="'+e.x+'" y="'+(e.y+4)+'">'+esc(e.t)+'</text>'});
return '<div class="key" aria-hidden="true"><span><i class="ic m"></i>Model</span><span><i class="ic k"></i>Kalshi</span><span><i class="ic v"></i>Vegas</span></div>'+o+'</svg>'}
function renderGame(d){var g=d.game,side=flip?g.away:g.home,other=flip?g.home:g.away,f=function(p){return p==null?null:(flip?1-p:p)};var cell=function(p){return asLine?fl(line(f(p))):pct(f(p))},vline=function(s){return s.vegas_spread!=null?fl(flip?-s.vegas_spread:s.vegas_spread):cell(s.vegas)};
var models=ORDER.filter(function(m){return d.snapshots.some(function(s){return s.model_version===m})});
d.snapshots.forEach(function(s){if(models.indexOf(s.model_version)<0)models.push(s.model_version)});
// Main model: v5.3, or v5.1 for games logged before v5.3 existed. Main first, then the two read models; the rest sit behind "Show older models".
var mainM=models.indexOf('v5.3-fused')>=0?'v5.3-fused':'v5.1-fused';MAIN={};MAIN[mainM]=1;
var lead=[mainM].concat(READ).filter(function(m){return models.indexOf(m)>=0});
var rest=models.filter(function(m){return lead.indexOf(m)<0});models=showAll?lead.concat(rest):lead;var firstOther=showAll?rest[0]:null;
var snaps={};d.snapshots.forEach(function(s){var k=s.snapshot_kind+'|'+s.snapshot_utc;(snaps[k]=snaps[k]||{kind:s.snapshot_kind,at:s.snapshot_utc,m:{},kalshi:s.kalshi,poly:s.poly,vegas:s.vegas,vegas_spread:s.vegas_spread}).m[s.model_version]=s.home_prob});
(d.spreads||[]).forEach(function(s){var k=s.snapshot_kind+'|'+s.snapshot_utc;(snaps[k]=snaps[k]||{kind:s.snapshot_kind,at:s.snapshot_utc,m:{},kalshi:null,vegas:null,vegas_spread:null}).m1=s.home_margin});
var hasM1=(d.spreads||[]).length>0,m1cell=function(s){if(s.m1==null)return '—';var x=flip?s.m1:-s.m1;return asLine?fl(x):pct(ncdf(-x/13.5))};
var hasPoly=d.snapshots.some(function(s){return s.poly!=null});
var keys=Object.keys(snaps).sort(function(a,b){return snaps[a].at<snaps[b].at?-1:1});
// At a glance: the latest scheduled look (a manual check only when nothing else exists).
var scored=keys.filter(function(k){return snaps[k].kind!=='manual'}),lk=(scored.length?scored:keys).slice(-1)[0],L=lk?snaps[lk]:null,glance='';
if(L){var hm=L.m[mainM],mp=f(hm),kp=f(L.kalshi),vp=f(L.vegas),K=KIND[L.kind]||[L.kind,''];
var gap=(hm!=null&&L.kalshi!=null)?Math.round((hm-L.kalshi)*100):null,ag=gap==null?0:Math.abs(gap);
var verdict=hm==null?'The main model has no number for this look.':gap==null?'No Kalshi price at this look, so there is nothing to compare the model against.':ag<3?'The model and Kalshi agree'+(ag?' ('+ag+' point'+(ag===1?'':'s')+' apart).':' exactly.'):'The model gives <b>'+esc(gap>0?g.home:g.away)+'</b> '+ag+' points more chance than Kalshi does.';
var fin='';if(g.completed&&g.home_points!=null&&g.home_points!==g.away_points){var hw=g.home_points>g.away_points,wp=hm==null?null:(hw?hm:1-hm);fin=' <b>'+esc(hw?g.home:g.away)+' won</b>'+(wp==null?'.':'; the model had them at '+pct(wp)+'.')}
var vsub=L.vegas_spread!=null?esc(side)+' '+fl(flip?-L.vegas_spread:L.vegas_spread):'no line posted';
glance='<div class="glance"><div class="gl-head">'+(g.completed?'Last look before the game':'Latest look')+' · '+esc(K[0])+', '+t(L.at)+'</div>'+
(mp==null?'':'<div class="vs"><span>'+esc(other)+' '+pct(1-mp)+'</span><span class="r">'+esc(side)+' '+pct(mp)+'</span></div><div class="split" title="The main model’s win chance for each team."><span class="a" style="width:'+Math.round((1-mp)*100)+'%"></span><span class="b" style="width:'+Math.round(mp*100)+'%"></span></div>')+
'<div class="gtiles">'+gtile('<i class="ic m"></i>Model ('+esc(shortM(mainM))+')',pct(mp),'chance '+esc(side)+' wins','The main model: starts from the Vegas line, then moves a little for team ratings and fresh injury news.',true)+
gtile('<i class="ic k"></i>Kalshi',pct(kp),'prediction market','Kalshi, a prediction market. The price halfway between its buy and sell quotes, read as a win chance.')+
gtile('<i class="ic v"></i>Vegas',pct(vp),vsub,'The sportsbook point spread turned into a win chance. Negative spread means favored.')+'</div>'+
'<p class="verdict">'+verdict+fin+'</p></div>'}
var head='<tr><th>When</th>'+models.map(function(m){return '<th class="n'+(MAIN[m]?' main':'')+(m===firstOther?' other':'')+'">'+esc(shortM(m))+'</th>'}).join('')+(hasM1?'<th class="n">m1</th>':'')+'<th class="n">Kalshi</th>'+(hasPoly?'<th class="n">Polymarket</th>':'')+'<th class="n">Vegas</th></tr>';
var body=keys.map(function(k){var s=snaps[k],K=KIND[s.kind]||[s.kind,''];return '<tr'+(s.kind==='manual'?' class="dim"':'')+'><td class="when" title="'+esc(K[1])+'">'+esc(K[0])+'<div class="small">'+t(s.at)+'</div></td>'+models.map(function(m){return '<td class="n'+(m===firstOther?' other':'')+(MAIN[m]?' main':'')+'">'+cell(s.m[m])+'</td>'}).join('')+(hasM1?'<td class="n">'+m1cell(s)+'</td>':'')+'<td class="n">'+cell(s.kalshi)+'</td>'+(hasPoly?'<td class="n">'+cell(s.poly)+'</td>':'')+'<td class="n">'+(asLine?vline(s):pct(f(s.vegas)))+'</td></tr>'}).join('');
var fin2=g.completed&&g.home_points!=null,hw2=fin2&&g.home_points>g.away_points,aw2=fin2&&g.away_points>g.home_points;
var hero='<div class="hero"><div class="'+(hw2?'l':'')+'"><div class="tn">'+esc(g.away)+'</div>'+(fin2?'<div class="pts">'+g.away_points+'</div>':'')+'</div><div class="mid">'+(fin2?'Final':'at')+'</div><div class="r'+(aw2?' l':'')+'"><div class="tn">'+esc(g.home)+'</div>'+(fin2?'<div class="pts">'+g.home_points+'</div>':'')+'</div></div><div class="small herosub">'+t(g.kickoff_utc,{weekday:'long',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+(g.sec?'<span class="pill sec">SEC</span>':'')+'</div>';
var chart=moveChart(keys,snaps,function(w,s){if(w==='m')return s.m[mainM]==null?null:(asLine?line(f(s.m[mainM])):f(s.m[mainM])*100);if(w==='k')return s.kalshi==null?null:(asLine?line(f(s.kalshi)):f(s.kalshi)*100);
if(asLine&&s.vegas_spread!=null)return flip?-s.vegas_spread:s.vegas_spread;return s.vegas==null?null:(asLine?line(f(s.vegas)):f(s.vegas)*100)},asLine?fl:function(v){return Math.round(v)+'%'},asLine,side);
var facts=[g.away,g.home].map(function(team){var fs=d.facts.filter(function(x){return x.team===team});
return '<div class="team">'+esc(team)+'</div>'+(fs.length?'<div class="scroll"><table>'+fs.slice(0,25).map(factRow).join('')+'</table></div>':'<div class="empty">No availability news in the 10 days before kickoff.</div>')}).join('');
document.getElementById('gdetail').innerHTML=hero+glance+
'<div class="h3">How it moved</div><p class="lede">'+(asLine?'Point spread for <b>'+esc(side)+'</b> at each look; negative means favored. Model and Kalshi are win chances turned into points, Vegas is the posted spread.':'Chance that <b>'+esc(side)+'</b> wins, each time the forecast was logged. Rows are frozen when written.')+' Hover a heading for what it means.</p>'+
'<div class="ctl"><span>Show <span class="seg"><button id="aspct"'+(asLine?'':' class="on"')+'>Win chance</button><button id="asline"'+(asLine?' class="on"':'')+'>Point spread</button></span></span><span>for <span class="seg"><button id="sidea"'+(flip?' class="on"':'')+'>'+esc(g.away)+'</button><button id="sideh"'+(flip?'':' class="on"')+'>'+esc(g.home)+'</button></span></span>'+
(rest.length?'<button class="linkbtn" id="allm" title="Earlier and experimental model versions. They keep logging for comparison but are not the ones to read.">'+(showAll?'Hide older models':'Show '+rest.length+' older model'+(rest.length===1?'':'s'))+'</button>':'')+'</div>'+
chart+(keys.length?'<div class="scroll"><table>'+head+body+'</table></div>':'<div class="empty">No forecasts logged for this game yet.</div>')+'<div class="h3">Availability news</div><p class="lede">Injury and lineup items for both teams from the 10 days before kickoff.</p>'+facts;
function on(id,fn){var el=document.getElementById(id);if(el)el.addEventListener('click',function(){fn();renderGame(d)})}
on('aspct',function(){asLine=false});on('asline',function(){asLine=true});on('sidea',function(){flip=true});on('sideh',function(){flip=false});on('allm',function(){showAll=!showAll})}
function factRow(x){var st=x.status==='out'?'bad':(x.status==='doubtful'||x.status==='questionable'||x.status==='limited')?'warn':'';
return '<tr><td style="white-space:nowrap">'+esc(x.player||'(group)')+'<div class="small">'+esc(x.position||'')+'</div></td><td><span class="pill '+st+'">'+esc(x.status)+'</span>'+(x.official?'<span class="pill off">Official</span>':'')+'</td><td>'+esc(x.detail||'')+'<div class="small">'+esc(x.source||'')+' · '+t(x.as_of)+'</div></td></tr>'}

// news
function loadNews(){var days=document.getElementById('ndays').value,sec=document.getElementById('nsec').checked?'1':'0';
get('/api/news?days='+days+'&sec='+sec).then(function(rows){window._news=rows;renderNews()})}
var SEV={out:0,doubtful:1,questionable:2,limited:3,probable:4,returning:5,available:6};
function ncat(s){return s==='out'||s==='doubtful'?'out':s==='questionable'||s==='limited'?'maybe':s==='probable'||s==='returning'||s==='available'?'back':'other'}
function npill(s){var c=s==='out'?'bad':(s==='doubtful'||s==='questionable'||s==='limited')?'warn':(s==='available'||s==='returning'||s==='probable')?'ok':'';return '<span class="pill '+c+'">'+esc(s)+'</span>'}
// Facts, newest first, become one entry per player: his latest word, with the earlier reports behind it. Worst status first.
function nplayers(fs){var by={},out=[];fs.forEach(function(f){var k=f.player||'',p=by[k];if(!p){p=by[k]={name:f.player,pos:f.position,latest:f,older:[]};out.push(p)}else p.older.push(f)});
  return out.sort(function(a,b){var x=SEV[a.latest.status],y=SEV[b.latest.status];x=x==null?9:x;y=y==null?9:y;return x-y||(a.latest.as_of<b.latest.as_of?1:-1)})}
function nsrc(f){var s=esc(f.source||'');if(f.url&&/^https?:/.test(f.url))s='<a href="'+esc(f.url)+'" target="_blank" rel="noopener">'+(s||'source')+'</a>';return s+(s?' · ':'')+t(f.as_of)}
function nplayer(p){var f=p.latest;return '<div class="pl"><div class="who">'+esc(p.name||'Team note')+(p.pos&&p.pos!=='unknown'?' <span class="small">'+esc(p.pos)+'</span>':'')+'<div class="tags">'+npill(f.status)+(f.official?'<span class="pill ok">Official</span>':'')+(f.game_ref==='previous'?'<span class="pill">recap</span>':'')+(f.game_ref==='season'?'<span class="pill">season</span>':'')+'</div></div>'+
  '<div class="what">'+esc(f.detail||'')+'<div class="small">'+nsrc(f)+'</div>'+(p.older.length?'<details class="more"><summary>'+p.older.length+' earlier report'+(p.older.length===1?'':'s')+'</summary>'+p.older.slice(0,30).map(function(o){return '<div class="old">'+npill(o.status)+' '+esc(o.detail||'')+'<div class="small">'+nsrc(o)+'</div></div>'}).join('')+'</details>':'')+'</div></div>'}
function ncounts(ps){var c={out:0,maybe:0,back:0};ps.forEach(function(p){var k=ncat(p.latest.status);if(c[k]!=null)c[k]++});return c}
function nsumm(c){return (c.out?'<span class="pill bad" title="Players whose latest report says out or doubtful.">'+c.out+' out or doubtful</span>':'')+(c.maybe?'<span class="pill warn" title="Players whose latest report says questionable or limited.">'+c.maybe+' questionable</span>':'')+(c.back?'<span class="pill ok" title="Players whose latest report says probable, returning or available.">'+c.back+' back</span>':'')}
var nStat='all';
function nchips(id,tot,again){document.getElementById(id).innerHTML=[['all','Everyone'],['out','Out or doubtful'],['maybe','Questionable'],['back','Back']].map(function(c){return '<button type="button" class="chip'+(c[0]===nStat?' on':'')+'" data-f="'+c[0]+'">'+c[1]+' <span class="ct">'+tot[c[0]]+'</span></button>'}).join('');
  [].forEach.call(document.querySelectorAll('#'+id+' .chip'),function(b){b.onclick=function(){nStat=b.dataset.f;again()}})}
function renderNews(){var q=document.getElementById('nq').value.toLowerCase(),rows=(window._news||[]).filter(function(x){return!q||x.team.toLowerCase().indexOf(q)>=0});
var by={};rows.forEach(function(x){(by[x.team]=by[x.team]||[]).push(x)});
var teams=Object.keys(by).sort(),tot={all:0,out:0,maybe:0,back:0},shownTeams=0;
var groups=teams.map(function(team){var ps=nplayers(by[team]),c=ncounts(ps);tot.all+=ps.length;tot.out+=c.out;tot.maybe+=c.maybe;tot.back+=c.back;return{team:team,ps:ps,c:c}});
var auto=q&&teams.length<=3;
var html=groups.map(function(g){var show=g.ps.filter(function(p){return nStat==='all'||ncat(p.latest.status)===nStat});if(!show.length)return '';shownTeams++;
return '<details class="tgroup" data-team="'+esc(g.team)+'"'+(auto||openTeams[g.team]?' open':'')+'><summary>'+esc(g.team)+' <span class="nsum">'+nsumm(g.c)+'</span><span class="small">'+g.ps.length+' player'+(g.ps.length===1?'':'s')+' · latest '+ago(by[g.team][0].as_of)+'</span></summary>'+show.map(nplayer).join('')+'</details>'}).join('');
nchips('nchips',tot,renderNews);
document.getElementById('nlist').innerHTML=html||'<div class="empty">'+(teams.length?'Nobody with that status in this window.':'No news in this window.')+'</div>';
document.querySelectorAll('#nlist details.tgroup').forEach(function(d){d.addEventListener('toggle',function(){if(d.open)openTeams[d.dataset.team]=1;else delete openTeams[d.dataset.team];saveOpen()})})}
var openTeams={};try{openTeams=JSON.parse(localStorage.getItem('desk-news-open')||'{}')||{}}catch(e){}
function saveOpen(){try{localStorage.setItem('desk-news-open',JSON.stringify(openTeams))}catch(e){}}
function setAll(open){document.querySelectorAll('#nlist details.tgroup').forEach(function(d){d.open=open})}
document.getElementById('nopen').addEventListener('click',function(){setAll(true)});document.getElementById('nclose').addEventListener('click',function(){setAll(false)});
document.getElementById('ndays').addEventListener('change',loadNews);document.getElementById('nsec').addEventListener('change',loadNews);document.getElementById('nq').addEventListener('input',renderNews);

// picks
function rec3(r){var n=r.w+r.l+r.p;return n?r.w+'-'+r.l+(r.p?'-'+r.p:''):'—'}
function rate(r){return r.w+r.l?Math.round(100*r.w/(r.w+r.l))+'%':''}
var BE=52.4,pSort='n',pRes='all',pFrom=null;
function pctOf(r){return r.w+r.l?100*r.w/(r.w+r.l):null}
// Range the true win rate plausibly sits in, given this many picks (95% Wilson interval).
function wilson(w,n){if(!n)return null;var z=1.96,p=w/n,d=1+z*z/n,c=(p+z*z/(2*n))/d,h=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;return[100*(c-h),100*(c+h)]}
function rpos(p){return(Math.max(20,Math.min(80,p))-20)/60*100}
function rtrack(r){var n=r.w+r.l,p=pctOf(r);if(p==null)return '';var ci=wilson(r.w,n);
return '<span class="rt'+(n<30?' thin':'')+'" title="'+r.w+' of '+n+' won, '+p.toFixed(1)+'%. With this many picks the true rate could be anywhere from '+Math.round(ci[0])+'% to '+Math.round(ci[1])+'%. Break-even is '+BE+'%."><u style="left:'+rpos(ci[0])+'%;width:'+(rpos(ci[1])-rpos(ci[0]))+'%"></u><b style="left:'+rpos(BE)+'%"></b><i style="left:'+rpos(p)+'%"></i></span>'}
function ptile(label,r,sub,tip,lead){var p=pctOf(r);return '<div class="gtile'+(lead?' lead':'')+'" title="'+esc(tip)+'"><div class="small">'+label+'</div><div class="v">'+(p==null?'—':p.toFixed(1)+'%')+'</div><div class="small">'+rec3(r)+(sub?' · '+sub:'')+'</div></div>'}
function loadPicks(days){get('/api/picks?days='+(days||document.getElementById('pdays').value)).then(function(d){window._picks=d;renderPicks()})}
function renderPicks(){var d=window._picks;if(!d)return;var min=document.getElementById('pmin').checked?10:1,T=d.total;
if(!T){document.getElementById('ptiles').innerHTML='';document.getElementById('pkey').innerHTML='';document.getElementById('psort').innerHTML='';document.getElementById('pboard').innerHTML='<div class="empty">No picks stored yet.</div>';document.getElementById('pchips').innerHTML='';document.getElementById('plist').innerHTML='';return}
var dg={w:T.dogs.w,l:T.dogs.n-T.dogs.w,p:0};
document.getElementById('ptiles').innerHTML=ptile('Against the spread',T.ats,'break-even '+BE+'%','Picks of a team to cover the point spread, all sources together. Winning '+BE+'% is break-even at standard odds.',true)+
ptile('Straight up',T.su,'picking winners','Picks of a team to win the game, with no spread. Mostly favorites, so a high rate here means little.')+
ptile('Underdogs to win',dg,'straight up','Straight-up picks of the team Vegas had as the underdog, and how many won.')+
ptile('Totals',T.total,'over or under','Picks on the combined score going over or under a stated number.')+
'<div class="gtile" title="Picks with a result. Set aside: a show picked both sides of a game, or the pick could not be matched to a game."><div class="small">Graded picks</div><div class="v">'+T.graded.toLocaleString('en-US')+'</div><div class="small">of '+T.picks.toLocaleString('en-US')+' stored · '+(T.conflicted+T.unmatched)+' set aside</div></div>';
document.getElementById('psort').innerHTML=[['n','Most picks'],['ats','Best against the spread']].map(function(c){return '<button type="button" class="chip'+(c[0]===pSort?' on':'')+'" data-f="'+c[0]+'"'+(c[0]==='ats'?' title="Sources with at least 10 picks against the spread, best win rate first."':'')+'>'+c[1]+'</button>'}).join('');
[].forEach.call(document.querySelectorAll('#psort .chip'),function(b){b.onclick=function(){pSort=b.dataset.f;renderPicks()}});
document.getElementById('pkey').innerHTML='<span><span class="rt" style="width:60px"><u style="left:15%;width:70%"></u><i style="left:50%"></i></span> win rate against the spread, with the range it could really be</span><span><span class="rt" style="width:14px"><b style="left:50%"></b></span> break-even, '+BE+'%</span><span><span class="rt thin" style="width:14px"><i style="left:50%"></i></span> fewer than 30 picks</span>';
var head='<tr><th>Source</th><th title="Record on picks of a team to cover the spread. Break-even is '+BE+'%.">Against the spread</th><th title="Scale runs from 20% to 80%. The dot is the win rate; the bar is the range the true rate could be in with this many picks; the line is break-even.">20% to 80%</th><th>Straight up</th><th title="Straight-up picks of the Vegas underdog, and how many won.">Underdogs (won)</th><th>Totals</th><th>Leans</th><th class="n">Graded</th><th class="n" title="Picks not graded: a show picked both sides, or no game matched.">Set aside</th></tr>';
function line(r,grp){var p=pctOf(r.ats),ps=pctOf(r.su);return '<tr'+(grp?' class="grp"':'')+'><td>'+esc(r.source)+'</td><td><span class="pc">'+(p==null?'':Math.round(p)+'%')+'</span>'+rec3(r.ats)+'</td><td>'+rtrack(r.ats)+'</td><td><span class="pc">'+(ps==null?'':Math.round(ps)+'%')+'</span>'+rec3(r.su)+'</td><td>'+(r.dogs.n?r.dogs.n+' ('+r.dogs.w+')':'—')+'</td><td>'+rec3(r.total)+'</td><td>'+rec3(r.lean)+'</td><td class="n">'+r.graded+'</td><td class="n small">'+(r.conflicted+r.unmatched)+'</td></tr>'}
var ch=d.channels.filter(function(r){return r.graded>=min});
if(pSort==='ats')ch=ch.filter(function(r){return r.ats.w+r.ats.l>=10}).sort(function(a,b){return pctOf(b.ats)-pctOf(a.ats)||(b.ats.w+b.ats.l)-(a.ats.w+a.ats.l)});
var names={'rss news':'Articles','national':'National shows','otf':'Texas shows'};
var rows=line(T,true)+d.collections.map(function(r){return line({source:names[r.source]||r.source,ats:r.ats,su:r.su,dogs:r.dogs,total:r.total,lean:r.lean,graded:r.graded,conflicted:r.conflicted,unmatched:r.unmatched},true)}).join('')+ch.map(function(r){return line(r,false)}).join('');
document.getElementById('pboard').innerHTML='<div class="scroll"><table class="pk">'+head+rows+'</table></div>';
var q=document.getElementById('pq').value.toLowerCase();
function res(x){return x.conflicted?'aside':x.grade==='win'?'won':x.grade==='loss'?'lost':x.grade==='push'?'push':'open'}
var recent=d.recent.filter(function(x){return(!pFrom||x.as_of>=pFrom)&&(!q||[x.team,x.opponent,x.source,x.host].join(' ').toLowerCase().indexOf(q)>=0)});
var ct={all:recent.length,won:0,lost:0,open:0};recent.forEach(function(x){var k=res(x);if(ct[k]!=null)ct[k]++});
document.getElementById('pchips').innerHTML=recent.length?[['all','All'],['won','Won'],['lost','Lost'],['open','Not graded']].map(function(c){return '<button type="button" class="chip'+(c[0]===pRes?' on':'')+'" data-f="'+c[0]+'">'+c[1]+' <span class="ct">'+ct[c[0]]+'</span></button>'}).join(''):'';
[].forEach.call(document.querySelectorAll('#pchips .chip'),function(b){b.onclick=function(){pRes=b.dataset.f;renderPicks()}});
var show=recent.filter(function(x){return pRes==='all'||res(x)===pRes});
var el=document.getElementById('plist');
if(!show.length){var back=d.latest?Math.ceil((Date.now()-Date.parse(d.latest))/86400000)+7:0;
el.innerHTML='<div class="empty">'+(recent.length?'No picks with that result in this window.':'No picks in this window.'+(d.latest&&!q?' The latest stored pick is from '+t(d.latest,{month:'short',day:'numeric'})+'; picks are pulled from shows only when that job is run by hand. <button class="linkbtn" id="plast">Show the last week of stored picks</button>':''))+'</div>';
var lb=document.getElementById('plast');if(lb)lb.onclick=function(){pFrom=new Date(Date.parse(d.latest)-7*86400000).toISOString();loadPicks(back)};return}
el.innerHTML=(pFrom?'<div class="small" style="margin-top:8px">Showing the last week of stored picks, '+t(pFrom,{month:'short',day:'numeric'})+' to '+t(d.latest,{month:'short',day:'numeric'})+'.</div>':'')+show.slice(0,150).map(function(x){var k=res(x);
var g=k==='aside'?'<span class="pill" title="The same episode picked both sides of this game, so neither pick is graded.">both sides</span>':k==='won'?'<span class="pill ok">won</span>':k==='lost'?'<span class="pill bad">lost</span>':k==='push'?'<span class="pill">push</span>':'<span class="pill warn">'+esc(x.ungraded||'pending')+'</span>';
return '<div class="pl"><div class="who">'+esc(x.team||'?')+' <span class="small">vs '+esc(x.opponent||'?')+'</span><div class="tags">'+g+'<span class="small" style="margin-left:6px">'+esc(x.kind.replace(/_/g,' '))+(x.line==null?'':' '+(x.kind==='spread'&&x.line>0?'+':'')+x.line)+'</span></div></div><div class="what">'+esc(x.quote||'')+'<div class="small">'+esc(x.source||'')+(x.host?' · '+esc(x.host):'')+' · '+t(x.as_of,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+'</div></div></div>'}).join('')+(show.length>150?'<div class="small" style="margin-top:8px">First 150 of '+show.length+' shown. Filter to narrow it.</div>':'')}
document.getElementById('pdays').addEventListener('change',function(){pFrom=null;loadPicks()});document.getElementById('pmin').addEventListener('change',renderPicks);document.getElementById('pq').addEventListener('input',renderPicks);

// health and actions
var poll=null;
var HJOB={ratings:['Team ratings','Tue 6:00 AM and noon, Wed 6:00 AM',204],'snapshot:tuesday':['Tuesday snapshot','Tue 7:00 AM, retry 12:30 PM',204],'snapshot:report':['Wednesday snapshot','Wed 7:40 PM, after the SEC availability report',204],'snapshot:friday':['Friday snapshot','Fri 7:40 PM',204],'snapshot:pregame':['Pregame check','Every 30 minutes, every day',2],resolve:['Grading','Sun and Mon 6:00 AM',204],report:['Weekly report','Mon 6:30 AM',204],'news:extract':['News from shows and articles','Every hour',3],'news:availability':['SEC availability reports','Wed to Sat, twice an hour in the evening',204]};
var HACT={preview:'Pulls fresh ratings, prices this week as a practice run that is never scored, and redraws the board.',grade:'Fills in final scores for finished games and redraws the board.',tracker:'Redraws the Board tab from what is already stored.',pull:'Gets the latest code from GitHub. Stops if your copy has changes of its own.'};
var hF='all',hData=null,HT={weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'};
function hjob(j){var m=HJOB[j.job]||[j.job,'',204],failing=!!j.lastFailed&&(!j.lastDone||j.lastFailed>j.lastDone),hrs=j.lastDone?(Date.now()-new Date(j.lastDone).getTime())/3600000:null;
var st=failing?'bad':!j.lastDone?'none':hrs>m[2]?'warn':'ok';
return {job:j.job,name:m[0],when:m[1],st:st,done:j.lastDone,failed:j.lastFailed,streak:j.failStreak||0}}
function hpill(x){return x.st==='bad'?'<span class="pill bad">'+(x.streak>1?'Failed '+x.streak+' times in a row':'Last run failed')+'</span>':x.st==='warn'?'<span class="pill warn">Quiet for a while</span>':x.st==='none'?'<span class="pill">No runs yet</span>':'<span class="pill ok">Working</span>'}
function renderJobs(){var js=hData.jobs.map(hjob),bad=js.filter(function(x){return x.st==='bad'||x.st==='warn'});
document.getElementById('hchips').innerHTML=[['all','All jobs',js.length],['look','Needs a look',bad.length]].map(function(c){return '<button type="button" class="chip'+(hF===c[0]?' on':'')+'" data-f="'+c[0]+'">'+c[1]+' <span class="ct">'+c[2]+'</span></button>'}).join('');
document.querySelectorAll('#hchips .chip').forEach(function(b){b.addEventListener('click',function(){hF=b.dataset.f;renderJobs()})});
var rank={bad:0,warn:1,none:2,ok:3},show=(hF==='look'?bad:js).slice().sort(function(a,b){return rank[a.st]-rank[b.st]});
document.getElementById('jobs').innerHTML=show.length?show.map(function(x){return '<div class="pl"><div class="who">'+esc(x.name)+'<div class="tags">'+hpill(x)+'</div></div><div class="what">'+(x.done?'Last worked '+ago(x.done)+' <span class="small">'+t(x.done,HT)+'</span>':'Has not run yet')+'<div class="small">'+esc(x.when)+(x.failed?' · last failure '+t(x.failed,HT):' · no failures logged')+' · <code>'+esc(x.job)+'</code></div></div></div>'}).join(''):'<div class="small">Nothing needs a look. Every job worked the last time it ran.</div>'}
function loadHealth(){get('/api/health').then(function(h){hData=h;
var js=h.jobs.map(hjob),probs=[];
if(!h.caffeinate)probs.push('Keep-awake is not running, so the Mac can sleep through a job. Run caffeinate -is in Terminal.');
if(!h.cronLines)probs.push('No scheduled jobs were found in the crontab.');
js.forEach(function(x){if(x.st==='bad')probs.push(x.name+': the last run failed'+(x.streak>1?' ('+x.streak+' in a row)':'')+'. Check data/jobs.log.');if(x.st==='warn')probs.push(x.name+' has not worked since '+t(x.done,HT)+'.')});
document.getElementById('hsum').className='card hsum '+(probs.length?'bad':'ok');
document.getElementById('hsum').innerHTML='<div class="hs"><span class="big"></span><div><div class="hh">'+(probs.length?probs.length+(probs.length===1?' thing needs':' things need')+' a look':'Everything is running')+'</div><div class="small">'+(probs.length?'':js.length+' scheduled jobs worked the last time they ran. ')+'Last snapshot '+ago(h.lastSnapshot)+'.</div></div></div>'+(probs.length?'<ul>'+probs.map(function(x){return '<li>'+esc(x)+'</li>'}).join('')+'</ul>':'');
var tiles=[['Keep-awake',h.caffeinate?'<span class="dot ok"></span>On':'<span class="dot bad"></span>Off',h.caffeinate?'The Mac stays awake for jobs':'Run caffeinate -is in Terminal'],
['Schedule',h.cronLines?'<span class="dot ok"></span>'+h.cronLines+' lines':'<span class="dot bad"></span>None found',h.cronLines?'installed in the crontab, both sports':''],
['Last snapshot',ago(h.lastSnapshot),t(h.lastSnapshot)],['Forecasts logged',h.rows.forecasts.toLocaleString(),h.rows.graded.toLocaleString()+' graded · '+(h.rows.forecasts-h.rows.graded).toLocaleString()+' not graded'],['News facts',h.rows.facts.toLocaleString(),'stored this season']];
document.getElementById('tiles').innerHTML=tiles.map(function(x){return '<div class="tile"><div class="small">'+x[0]+'</div><div class="v">'+x[1]+'</div><div class="small">'+esc(x[2])+'</div></div>'}).join('');
renderJobs();
var a=document.getElementById('actions'),ks=Object.keys(h.actions);a.innerHTML=ks.map(function(k,i){return '<div class="act"><button class="btn'+(i===0?' primary':'')+'" data-a="'+k+'">'+esc(h.actions[k])+'</button><div class="small">'+esc(HACT[k]||'')+'</div></div>'}).join('');
a.querySelectorAll('button').forEach(function(b){b.addEventListener('click',function(){start(b.dataset.a)})});
var v=h.viewer||{owner:true,login:null};
document.getElementById('hnote').innerHTML=(v.owner?(ks.length?'One at a time. ':''):'<b>View only.</b> Actions run only for the owner. ')+(v.login?'Signed in through Tailscale as '+esc(v.login)+'. ':'')+'Data feed (JSON): <a href="/api/feed">/api/feed</a> lists the files.';
showRun(h.running)})}
function start(name){fetch('/api/run/'+name,{method:'POST'}).then(function(r){return r.json()}).then(function(r){if(r.error){alert(r.error);return}showRun(r)})}
function showRun(r){var out=document.getElementById('out'),btns=document.querySelectorAll('#actions button');
if(!r){out.hidden=true;return}out.hidden=false;out.textContent=r.output+(r.done?(r.ok?'\\n✓ Done':'\\n✗ Failed'):'\\n… running');out.scrollTop=out.scrollHeight;
btns.forEach(function(b){b.disabled=!r.done});
if(!r.done){clearTimeout(poll);poll=setTimeout(function(){get('/api/run').then(showRun)},1000)}
else{clearTimeout(poll);document.getElementById('tracker').src='/tracker'}}

// The tracker is embedded at its full height so the page scrolls once (no frame inside the page).
function fitTracker(){var f=document.getElementById('tracker');try{var d=f.contentDocument;if(!d||!d.documentElement)return;var h=d.documentElement.scrollHeight;if(h>0)f.style.height=h+'px'}catch(e){}}
(function(){var f=document.getElementById('tracker');f.addEventListener('load',function(){fitTracker();try{var d=f.contentDocument;d.documentElement.style.overflow='hidden';if(window.ResizeObserver)new ResizeObserver(fitTracker).observe(d.body);d.addEventListener('click',function(){setTimeout(fitTracker,0)})}catch(e){}});})();
document.querySelectorAll('[data-tab]').forEach(function(b){b.addEventListener('click',function(){setTimeout(fitTracker,0)})});
var start0='board';try{start0=localStorage.getItem('desk-tab')||'board'}catch(e){}show(start0);
</script>
</body></html>
`;

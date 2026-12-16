/** Shared, append-only companion records. All writes run inside the forecast transaction. */
import fs from 'node:fs';
import type { Db } from './db';
import { loadScoringConfig } from './config';
import { chooseOffer, groupBy, type ScoreRow } from './score';
import { fitPoints, probabilities, type Final, type Matchup, type Sport } from './model/points';

export function initResearch(db: Db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS price_checks (
      game_id INTEGER NOT NULL, ticker TEXT NOT NULL, observed TEXT NOT NULL,
      start TEXT NOT NULL, bid REAL NOT NULL, ask REAL NOT NULL,
      CHECK(bid>0 AND bid<=ask AND ask<100 AND ask-bid<=5),
      PRIMARY KEY(game_id,ticker,observed)
    );
    CREATE TABLE IF NOT EXISTS forecast_research (
      forecast_id INTEGER PRIMARY KEY REFERENCES forecasts(id), game_id INTEGER NOT NULL,
      kind TEXT NOT NULL, at TEXT NOT NULL, version TEXT NOT NULL, team TEXT NOT NULL,
      tag TEXT NOT NULL, cost REAL, fee REAL, net REAL, provider TEXT, total_line REAL,
      home TEXT NOT NULL, away TEXT NOT NULL, home_est REAL, away_est REAL,
      probabilities TEXT, inputs TEXT NOT NULL, news TEXT NOT NULL,
      UNIQUE(game_id,kind,version)
    );
  `);
  for (const table of ['price_checks','forecast_research']) for (const op of ['UPDATE','DELETE']) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS lock_${table}_${op} BEFORE ${op} ON ${table}
      BEGIN SELECT RAISE(ABORT,'append-only research'); END;`);
  }
}

export interface ReadDb {
  prepare(sql:string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown };
}
export const mainVersion = (sport: Sport) => sport === 'cfb' ? 'v5.3-fused' : 'v2-anchor';
export const pointVersion = (sport: Sport) => sport + '-points-v1';
export interface Quote { game_id:number; ticker:string; start:string; bid:number|null; ask:number|null }
export function recordChecks(db:Db, quotes:Quote[], observed:string) {
  const insert=db.prepare('INSERT INTO price_checks VALUES (@game_id,@ticker,@observed,@start,@bid,@ask) ON CONFLICT DO NOTHING');
  for (const q of quotes) {
    const lead = Date.parse(q.start)-Date.parse(observed);
    if (!(lead>0 && lead<=90*60000) || q.bid==null || q.ask==null ||
        !(q.bid>0 && q.bid<=q.ask && q.ask<100 && q.ask-q.bid<=5)) continue;
    insert.run({...q,observed});
  }
}

// Read the job heartbeat, not the timestamp of the latest injury. A quiet news day is normal.
export function newsHealth(file:string, at:string) {
  let last:string|null=null, failure:string|null=null;
  try {
    const fd=fs.openSync(file,'r');
    try {
      const size=fs.fstatSync(fd).size, buf=Buffer.alloc(Math.min(4*1024*1024,size));
      fs.readSync(fd,buf,0,buf.length,size-buf.length);
      for (const line of buf.toString().split('\n')) {
        const m=line.match(/^(\S+) (?:INFO|ERROR)\s+\[(?:cbb:)?news:extract\] (done in|FAILED)/);
        if (!m || Date.parse(m[1])>Date.parse(at)) continue;
        if (m[2]==='FAILED') failure=line.includes('credit balance')?'credit balance':'job failed';
        else {last=m[1];failure=null;}
      }
    } finally { fs.closeSync(fd); }
  } catch { /* a missing heartbeat is reported as unknown */ }
  return {last, warning:failure ?? (!last?'unverified':Date.parse(at)-Date.parse(last)>3*3600000?'stale':null)};
}

export function seasonPoints(db: ReadDb, sport:Sport, season:number, at:string) {
  const sql=sport==='cfb' ?
    `SELECT game_id,home_team,away_team,home_points,away_points,neutral_site,kickoff_utc start
       FROM games WHERE season=? AND completed=1 AND kickoff_utc<?
       AND home_team IN (SELECT team FROM ratings WHERE season=games.season AND source='sp')
       AND away_team IN (SELECT team FROM ratings WHERE season=games.season AND source='sp')` :
    `SELECT g.game_id,g.home_team,g.away_team,g.home_points,g.away_points,g.neutral_site,g.start_utc start,
            (a.possessions+b.possessions)/2.0 possessions
       FROM games g JOIN game_team_stats a ON a.game_id=g.game_id AND a.team_id=g.home_team_id
       JOIN game_team_stats b ON b.game_id=g.game_id AND b.team_id=g.away_team_id
       WHERE g.season=? AND g.status='final' AND g.start_utc<?
       AND g.home_team_id IN (SELECT team_id FROM teams) AND g.away_team_id IN (SELECT team_id FROM teams)`;
  return fitPoints(sport,db.prepare(sql).all(season,at) as Final[],at);
}

export type Book = {provider:string|null; total:number|null};
interface Snapshot {
  sport:Sport; season:number; at:string; kind:string; logFile:string;
  games:Matchup[]; book:(id:number)=>Book|undefined;
  inputs:(game:Matchup)=>unknown; warn:(s:string)=>void;
}
type Logged = ScoreRow & {id:number; yes_team:string; vegas_spread:number|null; snapshot_utc:string};
export function recordResearch(db:Db, opts:Snapshot) {
  const {sport,season,at,kind}=opts;
  if (kind==='manual'||!opts.games.length) return;
  const project=seasonPoints(db,sport,season,at);
  const cfg=loadScoringConfig();
  const health=newsHealth(opts.logFile,at);
  if(health.warning) opts.warn(`News extraction ${health.warning}. Last success ${health.last ?? 'unknown'}. Check availability separately.`);
  const get=db.prepare(`SELECT f.*,m.yes_team FROM forecasts f JOIN markets m ON f.ticker=m.ticker
    WHERE f.game_id=? AND f.snapshot_kind=? AND f.snapshot_utc=? AND f.model_version=? ORDER BY f.ticker`);
  const save=db.prepare(`INSERT INTO forecast_research
    (forecast_id,game_id,kind,at,version,team,tag,cost,fee,net,provider,total_line,home,away,home_est,away_est,probabilities,inputs,news)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`);
  for (const g of new Map(opts.games.map(g=>[g.game_id,g])).values()) {
    const rows=get.all(g.game_id,kind,at,mainVersion(sport)) as Logged[];
    if(!rows.length) continue;
    const offer=chooseOffer(rows,cfg);
    const r=offer?.best ?? rows[0], p=project(g), book=opts.book(g.game_id);
    const total=book?.total ?? null;
    const cost=offer?.ask!=null ? offer.ask+offer.fee! : null;
    save.run(r.id,g.game_id,kind,at,pointVersion(sport),r.yes_team,offer?.tag ?? 'unquoted',
      cost,offer?.fee ?? null,offer?.net ?? null,book?.provider ?? null,total,
      g.home_team,g.away_team,p?.home ?? null,p?.away ?? null,
      p?JSON.stringify(probabilities(sport,p,r.vegas_spread,total)):null,
      JSON.stringify({strategy:'edge-v1',cfg,points:p?.inputs,context:opts.inputs(g)}),JSON.stringify(health));
  }
}

type Details = {forecast_id:number; game_id:number; kind:string; at:string; home:string; away:string;
  tag:string; team:string; net:number|null; cost:number|null; news:string; home_est:number|null;
  away_est:number|null; total_line:number|null; probabilities:string|null; inputs:string};
function installed(db:ReadDb) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='forecast_research'").get();
}
export function details(db:ReadDb,id:number,at?:string) {
  if(!installed(db)) return null;
  const d=db.prepare(`SELECT r.* FROM forecast_research r WHERE game_id=? AND (? IS NULL OR at=?)
    AND NOT EXISTS (SELECT 1 FROM forecast_voids WHERE forecast_id=r.forecast_id)
    ORDER BY at DESC LIMIT 1`).get(id,at??null,at??null) as Details|undefined;
  if(!d) return null;
  const prob=d.probabilities?JSON.parse(d.probabilities):null;
  return {at:d.at,home:d.home,away:d.away,home_est:d.home_est,away_est:d.away_est,
    total:d.home_est==null?null:d.home_est+d.away_est!,line:d.total_line,prob,tag:d.tag,
    team:d.team,net:d.net,cost:d.cost,news:JSON.parse(d.news)};
}

// Replays filter by the date a fact first became available in the local log.
// This connection-local view leaves the permanent news table untouched.
export function replayClock(db: Db) {
  let at='';
  db.function('replay_cutoff',()=>at);
  db.exec('CREATE TEMP VIEW news_facts AS SELECT * FROM main.news_facts WHERE extracted_at <= replay_cutoff()');
  return (time:string)=>{at=time;};
}

interface Graded extends Logged {
  start:string; hp:number; ap:number; home_team:string; away_team:string;
}
type Check = {game_id:number;ticker:string;observed:string;bid:number;ask:number};
const average=(xs:number[])=>xs.length?xs.reduce((s,n)=>s+n,0)/xs.length:null;
export function closingQuote(checks:Check[], entry:string, start:string) {
  // Use receipt time, never the scheduled job time. Earlier entries require a later, distinct observation.
  return checks.filter(q=>{
    const lead=Date.parse(start)-Date.parse(q.observed);
    return lead>0 && lead<=30*60000 && Date.parse(q.observed)>Date.parse(entry)
      && q.bid>0 && q.ask<100 && q.bid<=q.ask && q.ask-q.bid<=5;
  }).sort((a,b)=>Date.parse(b.observed)-Date.parse(a.observed))[0];
}
export function scorecard(db:ReadDb,sport:Sport,gameId?:number) {
  const ready=installed(db);
  const start=sport==='cfb'?'kickoff_utc':'start_utc';
  const rows=db.prepare(`SELECT f.*,m.yes_team,g.home_team,g.away_team,g.${start} start,
      g.home_points hp,g.away_points ap FROM forecasts f JOIN games g ON f.game_id=g.game_id
      JOIN markets m ON m.ticker=f.ticker WHERE f.model_version=? AND f.snapshot_kind<>'manual'
      AND f.outcome IS NOT NULL AND f.snapshot_utc<g.${start}
      AND NOT EXISTS (SELECT 1 FROM forecast_voids v WHERE v.forecast_id=f.id)
      AND (? IS NULL OR f.game_id=?) ORDER BY f.game_id,f.snapshot_utc,f.ticker`)
    .all(mainVersion(sport),gameId??null,gameId??null) as Graded[];
  const read=(table:string)=>ready?db.prepare(`SELECT * FROM ${table} WHERE (? IS NULL OR game_id=?)`).all(gameId??null,gameId??null):[];
  const saved=new Map((read('forecast_research') as Details[]).map(r=>[r.forecast_id,r]));
  const checks=groupBy(read('price_checks') as Check[],q=>q.game_id+'|'+q.ticker);
  const pregames=new Map(rows.filter(r=>r.snapshot_kind==='pregame').map(r=>[r.game_id+'|'+r.ticker,r]));
  const cfg=loadScoringConfig();
  return [...groupBy(rows,r=>r.snapshot_kind)].map(([kind,rs])=>{
    const trades:{team:string;id:number;cost:number;won:boolean;profit:number;clv:number|null;proxy:number|null;closeAt:string|null}[]=[];
    const errors:number[]=[], totals:number[]=[], margins:number[]=[], win:number[]=[], bookTotals:number[]=[], pairedTotals:number[]=[];
    const ou:number[]=[], ats:number[]=[], overBrier:number[]=[], coverBrier:number[]=[];
    const games=groupBy(rs,r=>String(r.game_id));
    let stale=0, replayed=0;
    for(const pair of games.values()){
      const frozen=pair.find(r=>saved.has(r.id));
      const offer=chooseOffer(pair,cfg);
      const r=frozen ?? offer?.best ?? pair[0], d=saved.get(r.id);
      if (!d) replayed++;
      if (d && JSON.parse(d.news).warning) stale++;
      if(d?.home_est!=null && d.away_est!=null && r.hp!=null && r.ap!=null &&
         ((d.home===r.home_team && d.away===r.away_team)||(d.home===r.away_team && d.away===r.home_team))){
        const [h,a]=d.home===r.home_team?[r.hp,r.ap]:[r.ap,r.hp];
        const margin=d.home_est-d.away_est,total=d.home_est+d.away_est;
        const prob=JSON.parse(d.probabilities!);
        errors.push(Math.abs(h-d.home_est),Math.abs(a-d.away_est));
        totals.push(Math.abs(total-h-a));
        margins.push(Math.abs(margin-h+a));
        win.push((prob.homeWin-Number(h>a))**2);
        if(d.total_line!=null){
          pairedTotals.push(Math.abs(total-h-a));
          bookTotals.push(Math.abs(d.total_line-h-a));
          if(total!==d.total_line) ou.push(Math.sign((total-d.total_line)*(h+a-d.total_line)));
          overBrier.push((prob.total.over-Number(h+a>d.total_line))**2);
        }
        if(r.vegas_spread!=null){
          const edge=margin+r.vegas_spread;
          if(edge!==0) ats.push(Math.sign(edge*(h-a+r.vegas_spread)));
          coverBrier.push((prob.homeCover.over-Number(h-a+r.vegas_spread>0))**2);
        }
      }
      if((d?.tag ?? offer?.tag)!=='edge') continue;
      const cost=d?.cost ?? (offer!.ask!+offer!.fee!);
      const key=r.game_id+'|'+r.ticker;
      const at=d?JSON.parse(d.inputs).context?.observed ?? r.snapshot_utc:r.snapshot_utc;
      const close=closingQuote(checks.get(key)??[],at,r.start);
      const pre=pregames.get(key);
      const proxy=pre && pre.snapshot_utc>at && Date.parse(r.start)-Date.parse(pre.snapshot_utc)<=90*60000 &&
        pre.yes_bid!=null && pre.yes_ask!=null && pre.yes_bid>0 && pre.yes_ask<100 &&
        pre.yes_ask>=pre.yes_bid && pre.yes_ask-pre.yes_bid<=5 ? (pre.yes_bid+pre.yes_ask)/200-cost : null;
      trades.push({team:r.yes_team,id:r.game_id,cost,won:!!r.outcome,profit:r.outcome-cost,
        clv:close?(close.bid+close.ask)/200-cost:null, proxy:close?null:proxy,closeAt:close?.observed??null});
    }
    const record=(signs:number[])=>[1,-1,0].map(x=>signs.filter(n=>n===x).length).join('–');
    const risk=trades.reduce((n,x)=>n+x.cost,0),profit=trades.reduce((n,x)=>n+x.profit,0);
    const clv=trades.flatMap(t=>t.clv==null?[]:[t.clv]),proxy=trades.flatMap(t=>t.proxy==null?[]:[t.proxy]);
    return {kind,games:games.size,replayed,stale,trades,wins:trades.filter(t=>t.won).length,profit,risk,roi:risk?profit/risk:null,
      clv:average(clv),covered:clv.length,proxy:average(proxy),proxies:proxy.length,
      projections:totals.length,teamMAE:average(errors),totalMAE:average(totals),marginMAE:average(margins),
      pairedTotalMAE:average(pairedTotals),bookMAE:average(bookTotals),lined:bookTotals.length,
      ou:record(ou),ats:record(ats),winBrier:average(win),overBrier:average(overBrier),coverBrier:average(coverBrier)};
  });
}

const number=(x:number|null,places=2)=>x==null?'n/a':x.toFixed(places);
const cents=(x:number|null)=>x==null?'n/a':(100*x).toFixed(2)+'¢';
export function researchReport(db:ReadDb,sport:Sport) {
  const board=scorecard(db,sport);
  const lines=['## Paper entries and closing line value','',
    'One YES per Board Edge at the ask plus fee. CLV is the last valid midpoint in the final 30 minutes minus entry cost. Earlier pregame checks are separate proxies. Each look is a separate strategy.','',
    '| Look | Graded | Replayed decisions | News warnings | Wins / entries | Risk | Profit | ROI | CLV (N) | Proxy (N) |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|'];
  for(const r of board) lines.push(`| ${r.kind} | ${r.games} | ${r.replayed} | ${r.stale} | ${r.wins}/${r.trades.length} | $${number(r.risk)} | $${number(r.profit)} | ${r.roi==null?'n/a':number(r.roi*100)+'%'} | ${cents(r.clv)} (${r.covered}) | ${cents(r.proxy)} (${r.proxies}) |`);
  lines.push('', '## Independent scores · '+pointVersion(sport),'',
    'Mean absolute errors in points. Paired totals use only snapshots with a book total. Directional records count wins, losses and pushes at every nonzero gap, without assumed odds. Brier events are home win, over and home cover.','',
    '| Look | Games | Team | Margin | Total | Paired total / book (N) | O/U | ATS | Win Brier | Over Brier | Cover Brier |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for(const r of board) lines.push(`| ${r.kind} | ${r.projections} | ${number(r.teamMAE)} | ${number(r.marginMAE)} | ${number(r.totalMAE)} | ${number(r.pairedTotalMAE)} / ${number(r.bookMAE)} (${r.lined}) | ${r.ou} | ${r.ats} | ${number(r.winBrier,4)} | ${number(r.overBrier,4)} | ${number(r.coverBrier,4)} |`);
  return lines.join('\n')+'\n';
}

export function summary(r:ReturnType<typeof scorecard>[number]) {
  const n=r.trades.length;
  return [`${r.kind} · ${r.wins} wins from ${n} paper entries · profit $${number(r.profit)} on $${number(r.risk)}`,
    `CLV ${cents(r.clv)} (${r.covered}/${n}) · pregame proxy ${cents(r.proxy)} (${r.proxies}/${n})`,
    r.projections ? `${r.projections} independent projections · average miss per team ${number(r.teamMAE)} · total ${number(r.totalMAE)} · O/U ${r.ou} · ATS ${r.ats}` : 'Awaiting graded independent scores',
    `${r.replayed} historical decisions reconstructed · ${r.stale} logged news warnings`].join('  ·  ');
}

export function describeProjection(p: ReturnType<typeof details>) {
  if(!p) return '';
  const pct=(n:number)=>Math.round(n*100)+'%';
  const parts:string[]=[];
  if(p.total!=null) {
    parts.push(`Independent score · ${p.away} ${number(p.away_est,1)} at ${p.home} ${number(p.home_est,1)} · total ${number(p.total,1)} · home win ${pct(p.prob.homeWin)}`);
    if(p.prob.total) parts.push(`O/U ${p.line} · over ${pct(p.prob.total.over)} · under ${pct(p.prob.total.under)} · push ${pct(p.prob.total.push)}`);
    if(p.prob.homeCover) parts.push(`Home cover ${pct(p.prob.homeCover.over)}`);
  } else parts.push('Insufficient prior games for a score');
  if(p.tag==='edge') parts.push(`Paper entry · ${p.team} ${cents(p.cost)} incl. fee · estimated value ${cents(p.net)}`);
  if(p.news.warning) parts.push(`News extraction ${p.news.warning} · last success ${p.news.last ?? 'unknown'}`);
  return parts.join(' · ');
}

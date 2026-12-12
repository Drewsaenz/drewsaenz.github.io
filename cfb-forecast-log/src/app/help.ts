/**
 * Plain-language help for every Forecast Desk page (football, basketball, the embedded tracker): one glossary, and a
 * small script that turns a matching column heading, tile label or status pill into a hover / focus / tap explanation.
 * Added by the server as the page goes out (`withHelp`), so the pages keep their own markup and the public tracker
 * page (written by `npm run publish`, not served here) is untouched.
 */

type Glossary = Record<string, string>;

const BRIER = 'Brier score: the average squared miss between a forecast and what happened. 0 is perfect, 0.25 is a coin flip. Lower is better.';
const KALSHI = 'Kalshi, a prediction market. The price halfway between its buy and sell quotes, read as a win chance.';
const POLY = 'Polymarket, a second prediction market. Shown only when its buy and sell quotes are within 10 cents.';
const VEGAS = 'The sportsbook point spread turned into a win chance.';

/** Words that mean the same thing on every page. Keys are lowercase, matched against the element's whole text. */
const COMMON: Glossary = {
  kalshi: KALSHI,
  polymarket: POLY,
  vegas: VEGAS,
  'kalshi brier': `How close Kalshi's prices came. ${BRIER}`,
  'polymarket brier': `How close Polymarket's prices came. ${BRIER}`,
  'vegas brier': `How close the sportsbook line came. ${BRIER}`,
  'model brier': `How close the model came. ${BRIER}`,
  'hypothetical p&l': 'Pretend money: one contract bought whenever the model and Kalshi disagreed by enough, with fees. No real trades are ever placed.',
  out: 'Reported as not playing.',
  doubtful: 'Unlikely to play.',
  questionable: 'Might not play.',
  limited: 'Expected to play less than usual.',
  probable: 'Expected to play.',
  available: 'Cleared to play.',
  returning: 'Coming back from an absence.',
  unknown: 'The report did not say whether he plays.',
  official: 'From the conference’s own availability report, not from a show or article.',
  recap: 'About a game already played. The models ignore it.',
  season: 'Stated as lasting the rest of the season.',
  void: 'This row is not scored: the game was cancelled, moved, or its kickoff changed after the row was logged.',
  manual: 'A check run by hand outside the schedule. Shown for reference, never scored.',
  pregame: 'Logged shortly before the game starts (football: about 90 minutes before kickoff).',
  'last success': 'The last time this scheduled job finished without an error.',
  'last failure': 'The last time this scheduled job stopped with an error. Older than the last success means it has recovered.',
};

const FOOTBALL: Glossary = {
  'v5.3': 'The main model (v5.3-fused): starts from the Vegas line, then moves a little for team ratings and fresh injury news.',
  'model v5.3': 'The main model (v5.3-fused): starts from the Vegas line, then moves a little for team ratings and fresh injury news.',
  'v5.1': 'The main model before Nov 23 (v5.1-fused). Used for games logged before v5.3 existed.',
  'model v5.1': 'The main model before Nov 23 (v5.1-fused). Used for games logged before v5.3 existed.',
  v3: 'v3-anchor: the Vegas line moved slightly by team ratings. The "what if I just followed the market" check.',
  v1: 'v1-blend: team ratings only (SP+, FPI, FEI, Elo). It never looks at the betting line.',
  v6: 'v6-fused: a cleaned-up refit of the main model. Logged for comparison, not used yet.',
  'v5.2': 'An earlier version of the main model. Logged for comparison, not used.',
  v5: 'An earlier version of the main model. Logged for comparison, not used.',
  'v4.1': 'Ratings plus injuries, with no betting line. Logged for comparison, not used.',
  v4: 'Ratings plus injuries, with no betting line. Logged for comparison, not used.',
  v2: 'Ratings with a quarterback penalty. Logged for comparison, not used.',
  m1: 'm1-margin: a point-spread model. In practice it sits on the Vegas line unless there is injury news.',
  snapshot: 'When the forecast was logged. Prices and news are frozen at that moment and never edited afterward.',
  tuesday: 'The early look, Tuesday 7 AM, before most of the week’s news.',
  report: 'Wednesday evening, right after the SEC’s first availability report.',
  friday: 'Friday evening, after most lineup news is out.',
  back: 'The side the model likes more than Kalshi does.',
  'win chance': 'One line from 0% to 100% with a tick at 50%. Blue dot: the model. Orange bar: Kalshi. Green diamond: Vegas. The shaded stretch between the dot and the bar is the edge.',
  edge: 'Model’s win chance minus Kalshi’s, in percentage points. Bigger means a bigger disagreement, not a surer win.',
  spread: 'The model’s view as a point spread for that team, next to the Vegas spread. Negative means favored.',
  source: 'The show, site or group of sources that made the picks.',
  graded: 'Picks on finished games that could be scored.',
  'against the spread': 'Record when picking a team to cover the point spread. 52.4% is break-even at standard odds.',
  'straight up': 'Record when simply picking the winner.',
  'underdogs (won)': 'How many picks were on the underdog, and how many of those won.',
  totals: 'Record on over/under picks.',
  leans: 'Record on soft picks ("I lean…") with no firm call.',
  'set aside': 'Picks not scored: the show picked both sides, or the game could not be matched.',
  sec: 'A Southeastern Conference team is playing.',
  'both sides': 'The same episode picked both teams, so neither pick is scored.',
};

const BASKETBALL: Glossary = {
  model: 'This project’s forecast. On the board it is the main model (v2-anchor): the Vegas line moved slightly by team ratings.',
  '+news': 'The main model plus injury news (v4-anchor-avail). Green or red means the news moved it at least 1 point.',
  ratings: 'Team ratings only (v1-blend): Elo and efficiency. It never looks at the betting line.',
  'ratings+news': 'Team ratings plus injury news (v3-avail), with no betting line.',
  'home line': 'The sportsbook point spread for the home team. Negative means the home team is favored.',
  edge: 'Model’s win chance minus Kalshi’s, in percentage points. Bigger means a bigger disagreement, not a surer win.',
  'tip / final': 'Tip-off time (Central), or the final score once the game is over.',
  'win chance': 'The home team’s chance on one line from 0% to 100%, with a tick at 50%. Blue dot: the model. Orange bar: Kalshi. Green diamond: Vegas. The shaded stretch is the gap between the model and Kalshi.',
  'away @ home': 'Visitor first, home team second. "vs" means a neutral court. Percentages on this row are the second team’s chance to win.',
  morning: 'Logged at 10 AM Central on game day.',
  kind: 'When the forecast was logged: morning (10 AM) or pregame (shortly before tip-off).',
  logged: 'The moment this forecast was written down. It is never edited afterward.',
  'v2-anchor': 'The main model: the Vegas line moved slightly by team ratings.',
  'v1-blend': 'Team ratings only: Elo and efficiency. No betting line.',
  'v3-avail': 'Team ratings plus injury news. No betting line.',
  'v4-anchor-avail': 'The main model plus injury news.',
  net: 'Net rating: points scored minus points allowed per 100 possessions, adjusted for opponents. Higher is better.',
  offense: 'Points scored per 100 possessions, adjusted for opponents. Higher is better.',
  defense: 'Points allowed per 100 possessions, adjusted for opponents. Lower is better.',
  min: 'Minutes per game.',
  pts: 'Points per game.',
  g: 'Games played.',
  usage: 'Share of the team’s possessions this player finishes while on the floor.',
  porpag: 'Points over a replacement-level player, per game. A rough measure of how much he is worth.',
  share: 'His share of the team’s minutes. A player who never leaves the floor is 1.',
  weight: 'How much of the absence counts: out is 1, doubtful 0.75, questionable 0.4.',
  per: 'The outlets that reported it.',
  open: 'The spread when the book first posted it.',
  total: 'The over/under: combined points the book expects.',
  'model said': 'Games grouped by how confident the model was in the favorite.',
  'average call': 'The model’s average win chance for the favorite in this group.',
  'favorite won': 'How often the favorite actually won. Close to "Average call" means the model is well calibrated.',
  'games graded': 'Finished games with a forecast that could be scored.',
  'still pending': 'Games with a forecast that have not finished or been graded yet.',
  'model, games with a line': 'The model’s Brier score on only the games that had a sportsbook line, for a fair comparison with Vegas.',
  live: 'The game is being played now.',
  'already out': 'He also missed the team’s last game, so the betting line has already adjusted.',
};

const CSS = `
.has-tip{cursor:help}
th.has-tip,.tl.has-tip,.tile>.small.has-tip{text-decoration:underline dotted;text-decoration-color:var(--muted,#888);text-underline-offset:3px}
td.has-tip{text-decoration:underline dotted;text-decoration-color:var(--line,#ccc);text-underline-offset:3px}
.has-tip:focus-visible{outline:2px solid var(--accent,#1f6feb);outline-offset:2px;border-radius:4px}
#help-tip{position:fixed;z-index:50;max-width:300px;background:var(--ink,#16202c);color:var(--bg,#fff);font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-weight:400;text-align:left;white-space:normal;padding:8px 10px;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.25);pointer-events:none;opacity:0;transition:opacity .12s}
#help-tip.on{opacity:1}
`;

const JS = (g: Glossary) => `
(function(){
var G=${JSON.stringify(g)};
var SEL='th,td,.pill,.tl,.tile>.small,.chip,[title]';
function lookup(el){var k=(el.textContent||'').replace(/\\s+/g,' ').trim().toLowerCase();if(!k||k.length>40)return '';
  if(G[k])return G[k];var m=k.match(/^\\d+ (out|doubtful|\\?)$/);if(m)return m[1]==='?'?'Players listed as questionable.':'Players listed as '+m[1]+'.';return ''}
function mark(el){if(el.dataset.tip||el.tagName==='IFRAME'||el.id==='help-tip')return;
  var own=el.getAttribute('title')||'';
  // A cell is matched on its own words only: a row cell holding other markup keeps its meaning from the column heading.
  var tip=own||((el.tagName==='TD'&&el.children.length)?'':lookup(el));if(!tip)return;
  el.dataset.tip=tip;if(own)el.removeAttribute('title');el.classList.add('has-tip');
  if(!el.matches('a,button,input,select,summary')&&el.tabIndex<0)el.tabIndex=0}
var queued=false;
function scan(){queued=false;document.querySelectorAll(SEL).forEach(mark)}
function queue(){if(!queued){queued=true;(window.requestAnimationFrame||setTimeout)(scan)}}
var tip=document.createElement('div');tip.id='help-tip';tip.setAttribute('role','tooltip');
function place(el){tip.textContent=el.dataset.tip;tip.classList.add('on');
  var r=el.getBoundingClientRect(),w=tip.offsetWidth,h=tip.offsetHeight,vw=document.documentElement.clientWidth,vh=window.innerHeight;
  var x=Math.min(Math.max(8,r.left+r.width/2-w/2),vw-w-8),y=r.bottom+8;if(y+h>vh-8&&r.top-h-8>0)y=r.top-h-8;
  tip.style.left=x+'px';tip.style.top=y+'px'}
function hide(){tip.classList.remove('on')}
function target(e){return e.target&&e.target.closest?e.target.closest('.has-tip'):null}
function start(){document.body.appendChild(tip);scan();
  new MutationObserver(queue).observe(document.body,{childList:true,subtree:true});
  document.addEventListener('mouseover',function(e){var el=target(e);if(el)place(el);else hide()});
  document.addEventListener('focusin',function(e){var el=target(e);if(el)place(el)});
  document.addEventListener('focusout',hide);
  document.addEventListener('click',function(e){var el=target(e);if(el&&!tip.classList.contains('on'))place(el);else if(!el)hide()});
  document.addEventListener('keydown',function(e){if(e.key==='Escape')hide()});
  window.addEventListener('scroll',hide,true)}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();`;

export function glossaryFor(sport: 'cfb' | 'cbb'): Glossary {
  return { ...COMMON, ...(sport === 'cbb' ? BASKETBALL : FOOTBALL) };
}

/** The page with the help layer added just before `</body>` (or at the end when there is none). */
export function withHelp(html: string, sport: 'cfb' | 'cbb'): string {
  const block = `<style>${CSS}</style><script>${JS(glossaryFor(sport))}</script>`;
  const at = html.lastIndexOf('</body>');
  return at < 0 ? html + block : html.slice(0, at) + block + html.slice(at);
}

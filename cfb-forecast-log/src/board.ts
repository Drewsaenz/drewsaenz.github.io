/**
 * "This week's board" for the tracker page: every game of the current week (the
 * week of the latest Tuesday snapshot) in the latest Tuesday, report or manual
 * snapshot — a manual run covers every open market, including later weeks — the side the model likes, and whether that side
 * passes the same filters the report uses. Read-only.
 */
import type { ScoringConfig } from './config';
import type { Db } from './db';
import { qbFlags } from './news';
import { probToMargin } from './projection';

/** Bid/ask gap (cents) above which a maker fill at the bid is unlikely. */
import { tagFor, takerFee, WIDE_SPREAD_CENTS } from './score';
export { tagFor, WIDE_SPREAD_CENTS };

/** SEC members (CFBD names), for the board's SEC filter. */
export const SEC_TEAMS = new Set(['Alabama', 'Arkansas', 'Auburn', 'Florida', 'Georgia', 'Kentucky', 'LSU', 'Mississippi State', 'Missouri', 'Oklahoma', 'Ole Miss', 'South Carolina', 'Tennessee', 'Texas', 'Texas A&M', 'Vanderbilt']);
export const isSecGame = (r: { team: string; opponent: string }) => SEC_TEAMS.has(r.team) || SEC_TEAMS.has(r.opponent);

export type BoardTag = 'edge' | 'wide' | 'news' | 'none';

export interface BoardRow {
  game_id: number;
  team: string;
  opponent: string;
  kickoff_utc: string;
  v1: number | null;
  v2: number | null;
  v4: number | null;
  v41: number | null;
  v5: number | null;
  v51: number | null;
  v53: number | null;
  model: number;
  kalshi: number;
  vegas: number | null;
  /** Point spread for the backed team (negative = favored): the model's, from its probability, and Vegas's. */
  model_line: number;
  vegas_line: number | null;
  /** The spread model's (m1-margin) line for this team when it has a row for the game, else null. */
  m1_line: number | null;
  edge: number;
  net?: number | null;
  ticker?: string;
  bid: number | null;
  ask: number | null;
  tag: BoardTag;
  qb: string[];
  outcome: 0 | 1 | null;
}

export interface BoardView {
  kind: string;
  snapshot_utc: string;
  rows: BoardRow[];
  edge_min: number;
  news_gap_min: number;
}

interface Raw {
  game_id: number;
  ticker: string;
  model_version: string;
  my_prob: number;
  market_mid: number | null;
  vegas_prob: number | null;
  vegas_spread?: number | null;
  yes_bid: number | null;
  yes_ask: number | null;
  outcome: 0 | 1 | null;
  yes_team: string;
  home_team: string;
  away_team: string;
  kickoff_utc: string;
}

/** Spread sd used everywhere a probability becomes points (config/model-v1.json vegas_std_dev). */
export const SPREAD_SD = 13.5;

/** P(team wins) -> that team's point spread (negative = favored), to the nearest 0.5. */
export function probToLine(p: number): number {
  const line = Math.round(-probToMargin(p, SPREAD_SD) * 2) / 2;
  return line === 0 ? 0 : line; // no -0
}

/** -3.5 -> "−3.5", 2 -> "+2", 0 -> "PK". */
export function fmtLine(x: number | null): string {
  if (x === null) return '—';
  if (x === 0) return 'PK';
  return `${x > 0 ? '+' : '−'}${Math.abs(x)}`;
}

export function buildBoard(raw: Raw[], flags: Map<number, string[]>, cfg: ScoringConfig, m1Home: Map<number, number> = new Map()): BoardRow[] {
  // ticker -> { v1, v2, ... }
  const sides = new Map<string, { r: Raw; v1: number | null; v2: number | null; v4: number | null; v41: number | null; v5: number | null; v51: number | null; v53: number | null }>();
  for (const r of raw) {
    const s = sides.get(r.ticker) ?? { r, v1: null, v2: null, v4: null, v41: null, v5: null, v51: null, v53: null };
    // Exact versions: v5.2 is logged but not shown, and must not land in the v5 slot.
    if (r.model_version === 'v5.3-fused') s.v53 = r.my_prob;
    else if (r.model_version === 'v5.1-fused') s.v51 = r.my_prob;
    else if (r.model_version === 'v5-fused') s.v5 = r.my_prob;
    else if (r.model_version.startsWith('v5')) { /* v5.2: report only */ }
    else if (r.model_version.startsWith('v4.1')) s.v41 = r.my_prob;
    else if (r.model_version.startsWith('v4')) s.v4 = r.my_prob;
    else if (r.model_version.startsWith('v2')) s.v2 = r.my_prob;
    else if (r.model_version.startsWith('v1')) s.v1 = r.my_prob;
    // v3 rows are scored in the report but not shown on the board.
    sides.set(r.ticker, s);
  }
  // One row per game: the side with the larger model-minus-Kalshi gap.
  const best = new Map<number, BoardRow>();
  for (const { r, v1, v2, v4, v41, v5, v51, v53 } of sides.values()) {
    if (r.market_mid === null) continue;
    const model = v53 ?? v51 ?? v5 ?? v41 ?? v4 ?? v2 ?? v1!;
    const edge = model - r.market_mid;
    const row: BoardRow = {
      game_id: r.game_id,
      team: r.yes_team,
      opponent: r.yes_team === r.home_team ? r.away_team : r.home_team,
      kickoff_utc: r.kickoff_utc,
      v1,
      v2,
      v4,
      v41,
      v5,
      v51,
      v53,
      model,
      kalshi: r.market_mid,
      vegas: r.vegas_prob,
      model_line: probToLine(model),
      vegas_line: r.vegas_spread == null ? (r.vegas_prob === null ? null : probToLine(r.vegas_prob)) : r.yes_team === r.home_team ? r.vegas_spread : -r.vegas_spread,
      m1_line: m1Home.has(r.game_id) ? Math.round((r.yes_team === r.home_team ? -m1Home.get(r.game_id)! : m1Home.get(r.game_id)!) * 2) / 2 || 0 : null,
      edge,
      ticker: r.ticker,
      net: r.yes_ask == null ? null : model - r.yes_ask / 100 - takerFee(r.yes_ask / 100, cfg.taker_fee_rate),
      bid: r.yes_bid,
      ask: r.yes_ask,
      tag: tagFor(edge, model, r.vegas_prob, r.yes_bid, r.yes_ask, cfg),
      qb: flags.get(r.game_id) ?? [],
      outcome: r.outcome,
    };
    const prev = best.get(r.game_id);
    if (!prev || row.edge > prev.edge || (row.edge === prev.edge && r.ticker.localeCompare(prev.ticker!) < 0)) best.set(r.game_id, row);
  }
  return [...best.values()].sort((a, b) => b.edge - a.edge);
}

export function collectBoard(db: Db, cfg: ScoringConfig): BoardView | null {
  const latest = db
    .prepare(`SELECT snapshot_kind AS kind, snapshot_utc FROM forecasts WHERE snapshot_kind IN ('tuesday','report','friday','manual') AND id NOT IN (SELECT forecast_id FROM forecast_voids) ORDER BY snapshot_utc DESC LIMIT 1`)
    .get() as { kind: string; snapshot_utc: string } | undefined;
  if (!latest) return null;
  const raw = db
    .prepare(
      `SELECT f.game_id, f.ticker, f.model_version, f.my_prob, f.market_mid, f.vegas_prob, f.vegas_spread, f.yes_bid, f.yes_ask, f.outcome,
              m.yes_team, g.home_team, g.away_team, g.kickoff_utc
         FROM forecasts f JOIN markets m ON m.ticker = f.ticker JOIN games g ON g.game_id = f.game_id
        WHERE f.snapshot_kind = ? AND f.snapshot_utc = ?
          AND f.id NOT IN (SELECT forecast_id FROM forecast_voids)
          AND g.week = COALESCE(
            (SELECT MAX(g2.week) FROM forecasts f2 JOIN games g2 ON g2.game_id = f2.game_id WHERE f2.snapshot_kind = 'tuesday' AND g2.season = g.season),
            (SELECT MIN(g3.week) FROM forecasts f3 JOIN games g3 ON g3.game_id = f3.game_id WHERE f3.snapshot_utc = ?))`,
    )
    .all(latest.kind, latest.snapshot_utc, latest.snapshot_utc) as Raw[];
  // The spread model's latest row per game at or before this snapshot (m1-margin; none until it is fitted).
  const m1 = db
    .prepare(
      `SELECT s.game_id, s.home_margin FROM spread_forecasts s
        WHERE s.snapshot_utc <= ? AND s.id = (SELECT MAX(s2.id) FROM spread_forecasts s2 WHERE s2.game_id = s.game_id AND s2.model_version = s.model_version AND s2.snapshot_utc <= ?)`,
    )
    .all(latest.snapshot_utc, latest.snapshot_utc) as { game_id: number; home_margin: number }[];
  const m1Home = new Map(m1.map((r) => [r.game_id, r.home_margin]));
  return { ...latest, rows: buildBoard(raw, qbFlags(db), cfg, m1Home), edge_min: cfg.edge_min, news_gap_min: cfg.news_gap_min };
}

// ------------------------------------------------------------ render

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const p2 = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);

const TAG: Record<BoardTag, { label: string; title: string }> = {
  edge: { label: 'Edge', title: 'Model beats Kalshi by the edge threshold, agrees with Vegas, and the bid/ask is tight' },
  wide: { label: 'Wide spread', title: `Edge is there, but the bid/ask gap is over ${WIDE_SPREAD_CENTS}¢, so a fill at the bid is unlikely` },
  news: { label: 'Check news', title: 'Model is far from Vegas too. Usually the model is missing news, not finding value' },
  none: { label: '', title: '' },
};

function spreadCell(r: BoardRow): string {
  const main = r.m1_line ?? r.model_line;
  const who = r.m1_line === null ? '' : `<div class="sub" title="m1-margin, the spread model trained on final scores">m1</div>`;
  const vegas = r.vegas_line === null ? 'no line' : `Vegas ${fmtLine(r.vegas_line)}${Math.abs(main - r.vegas_line) >= 0.5 ? ` · ${Math.round(Math.abs(main - r.vegas_line) * 10) / 10} ${main < r.vegas_line ? 'more' : 'less'}` : ''}`;
  return `${fmtLine(main)}${who}<div class="sub" title="Vegas spread for this team; the gap is model minus Vegas in points">${vegas}</div>`;
}

/** The three win chances on one 0-100% line: where the model sits against Kalshi and Vegas. */
function track(r: BoardRow, edgeMin: number): string {
  const pc = (x: number) => `${Math.round(x * 1000) / 10}%`;
  const lo = Math.min(r.model, r.kalshi);
  const label = `Model ${p2(r.model)} · Kalshi ${p2(r.kalshi)}${r.vegas === null ? '' : ` · Vegas ${p2(r.vegas)}`}`;
  return `<div class="track" role="img" aria-label="${label}" title="${label}"><i class="mid"></i><i class="gap${r.edge >= edgeMin ? ' pos' : ''}" style="left:${pc(lo)};width:${pc(Math.abs(r.edge))}"></i>${r.vegas === null ? '' : `<i class="mk v" style="left:${pc(r.vegas)}"></i>`}<i class="mk k" style="left:${pc(r.kalshi)}"></i><i class="mk m" style="left:${pc(r.model)}"></i></div>`;
}

export function renderBoard(b: BoardView, fmtTime: (iso: string) => string): string {
  const hasV2 = b.rows.some((r) => r.v2 !== null);
  const hasV4 = b.rows.some((r) => r.v4 !== null);
  const hasV41 = b.rows.some((r) => r.v41 !== null);
  const hasV5 = b.rows.some((r) => r.v5 !== null);
  const hasV51 = b.rows.some((r) => r.v51 !== null);
  const hasV53 = b.rows.some((r) => r.v53 !== null);
  const modelLabel = hasV53 ? 'Model v5.3' : hasV51 ? 'Model v5.1' : hasV5 ? 'Model v5' : hasV41 ? 'Model v4.1' : hasV4 ? 'Model v4' : hasV2 ? 'Model v2' : 'Model v1';
  const counts = { edge: 0, wide: 0, news: 0, none: 0 };
  for (const r of b.rows) counts[r.tag] += 1;
  const secCount = b.rows.filter(isSecGame).length;
  const source = b.kind === 'tuesday' ? `Tuesday snapshot, ${fmtTime(b.snapshot_utc)}` : b.kind === 'report' ? `After the official availability report, ${fmtTime(b.snapshot_utc)}` : b.kind === 'friday' ? `Friday evening snapshot, ${fmtTime(b.snapshot_utc)}` : `Preview from a manual run, ${fmtTime(b.snapshot_utc)}. Not scored.`;
  const body = b.rows
    .map((r) => {
      const v1note = r.v1 !== null && Math.abs(r.model - r.v1) >= 0.005 ? `<div class="sub" title="v1, the ratings alone, before the availability adjustment">v1 ${p2(r.v1)}</div>` : '';
      const qb = r.qb.length ? `<div class="sub qb">${esc(r.qb.join('; '))}</div>` : '';
      const result = r.outcome === null ? '' : `<span class="res ${r.outcome ? 'won' : 'lost'}">${r.outcome ? 'Won' : 'Lost'}</span>`;
      const tag = r.tag === 'none' ? '' : `<span class="tag ${r.tag}" title="${esc(TAG[r.tag].title)}">${TAG[r.tag].label}</span>`;
      const gap = r.vegas === null ? '' : r.kalshi - r.vegas;
      return `<tr data-tag="${r.tag}" data-sec="${isSecGame(r) ? 1 : 0}">
  <td class="g"><div class="team">${esc(r.team)}${tag}${result}</div><div class="sub">vs ${esc(r.opponent)} · ${esc(fmtTime(r.kickoff_utc))}</div>${qb}</td>
  <td class="trk">${track(r, b.edge_min)}</td>
  <td class="num edge ${r.edge >= b.edge_min ? 'pos' : ''}" data-l="Edge">${r.edge >= 0 ? '+' : '−'}${Math.round(Math.abs(r.edge) * 100)}${r.net == null ? '' : `<div class="sub">${(r.net * 100).toFixed(1)}¢ net</div>`}</td>
  <td class="num mdl" data-l="${modelLabel.replace('Model ', '')}">${p2(r.model)}${v1note}</td>
  <td class="num" data-l="Kalshi">${p2(r.kalshi)}<div class="sub">${r.bid ?? '—'}¢ / ${r.ask ?? '—'}¢</div></td>
  <td class="num" data-l="Vegas">${p2(r.vegas)}${gap === '' ? '' : `<div class="sub">${Math.round(Math.abs(gap) * 100) === 0 ? 'same as Kalshi' : `Kalshi ${Math.round(Math.abs(gap) * 100)} ${gap > 0 ? 'higher' : 'lower'}`}</div>`}</td>
  <td class="num" data-l="Spread">${spreadCell(r)}</td>
</tr>`;
    })
    .join('');
  const chip = (f: string, label: string, n: number, on = false) => `<button type="button" class="chip${on ? ' on' : ''}" data-f="${f}">${label} <span class="ct">${n}</span></button>`;
  return `
<h2 class="sec">This week's board <span class="small">${esc(source)}</span></h2>
<section class="card board">
  <p class="blede">For each game, the side the model likes more than Kalshi does. Biggest disagreement first.</p>
  <div class="bhead">
    <div class="chips" role="group" aria-label="Filter games">
      ${chip('edge', 'Edge', counts.edge, true)}
      ${chip('flagged', 'Edge + flagged', counts.edge + counts.wide + counts.news)}
      ${chip('sec', 'SEC', secCount)}
      ${chip('all', 'All games', b.rows.length)}
    </div>
    <div class="key" aria-hidden="true"><span><i class="mk m"></i>Model</span><span><i class="mk k"></i>Kalshi</span><span><i class="mk v"></i>Vegas</span></div>
  </div>
  <div class="scroll"><table class="bt">
    <thead><tr><th>Back</th><th class="trk">Win chance</th><th class="num">Edge</th><th class="num">${modelLabel}</th><th class="num">Kalshi</th><th class="num">Vegas</th><th class="num" title="The model's win probability as a point spread for the backed team (sd 13.5), under it the Vegas spread">Spread</th></tr></thead>
    <tbody>${body}</tbody>
  </table></div>
  <p class="small empty" hidden>No games pass this filter. <button type="button" class="showall">Show all games</button></p>
  <details class="how"><summary>How to read the board</summary><div class="small">Each line runs from 0% on the left to 100% on the right, with a tick at 50%. The shaded stretch between the model and Kalshi is the edge. <b>Edge</b> = model at least ${Math.round(b.edge_min * 100)} points above Kalshi, within ${Math.round(b.news_gap_min * 100)} of Vegas, bid/ask gap ${WIDE_SPREAD_CENTS}¢ or less. ${hasV53 ? ' Model is v5.3: the Vegas line blended with the v1 ratings and only the injury news since each team\'s last game, including a starting quarterback benched by his coach, with weights fit on this project\'s own results. Where that differs from v1, v1 shows underneath.' : hasV51 ? ' Model is v5.1: the Vegas line blended with the v1 ratings and only the injury news since each team\'s last game, with weights fit on this project\'s own results. Where that differs from v1, v1 shows underneath.' : hasV5 ? ' Model is v5: the Vegas line blended with the v1 ratings and the injury report, with weights fit on this project\'s own results. Where that differs from v1, v1 shows underneath.' : hasV41 ? ' Model is v4.1: the v1 ratings adjusted for injuries and coaching changes, using the official availability report where one exists and only news two outlets agree on. Where that changed the number, v1 shows underneath.' : hasV4 ? ' Model is v4: the v1 ratings adjusted for each team\'s injuries and coaching changes. Where that changed the number, v1 shows underneath.' : hasV2 ? ' Model is v2: v1 plus the QB adjustment. Where a QB injury changed the number, v1 shows underneath.' : ''} <b>Spread</b> is the spread model (m1, trained on final scores) when it has a number for the game, otherwise the model's probability turned into points, for the backed team, next to the Vegas spread (\"2 more\" = the model makes the team 2 points better than Vegas does). Hypothetical only.</div></details>
</section>`;
}

export const BOARD_CSS = `
.blede{margin:0 0 12px;font-size:14px;color:var(--muted)}
.bhead{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;justify-content:space-between;margin-bottom:6px}
.board .chips{display:inline-flex;flex-wrap:wrap;gap:4px;background:var(--soft);border-radius:10px;padding:3px}
.chip{font:inherit;font-size:13px;border:0;background:none;color:var(--muted);border-radius:8px;padding:5px 10px;cursor:pointer;white-space:nowrap}
.chip:hover{color:var(--ink)}
.chip.on{background:var(--card);color:var(--ink);font-weight:600;box-shadow:0 1px 2px rgba(16,24,40,.12)}
.chip .ct{display:inline-block;min-width:18px;text-align:center;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;border-radius:999px;padding:0 5px;margin-left:2px;background:var(--line);color:var(--muted)}
.chip.on .ct{background:var(--accent);color:#fff}
.key{display:flex;gap:14px;font-size:12px;color:var(--muted)}.key span{display:inline-flex;align-items:center;gap:6px}
.key .mk{position:static;transform:none;flex:none}.key .mk.v{transform:rotate(45deg)}
.board .scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
table.bt{min-width:700px}table.bt td{vertical-align:middle;padding:11px 8px}table.bt th{padding:8px;font-size:12px}
.bt td.g{padding-left:4px}.bt th:first-child{padding-left:4px}
.bt tbody tr:hover>td{background:var(--soft)}.bt tbody tr:last-child>td{border-bottom:0}
.bt .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.bt .team{font-weight:650;font-size:15px;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.bt .sub{font-size:12px;color:var(--muted);font-weight:400}.bt .sub.qb{color:var(--warn-ink)}
.bt td.edge{font-size:17px;font-weight:650;color:var(--muted)}.bt td.edge.pos{color:var(--ok)}
.bt td.mdl{font-weight:650}
.bt .trk{width:32%;min-width:190px}.bt td.g{min-width:230px}
.track{position:relative;height:26px}
.track::before{content:"";position:absolute;left:0;right:0;top:12px;height:2px;border-radius:2px;background:var(--line)}
.track .mid{position:absolute;left:50%;top:7px;width:1px;height:12px;background:var(--muted);opacity:.5}
.track .gap{position:absolute;top:10px;height:6px;min-width:2px;border-radius:3px;background:var(--muted);opacity:.3}
.track .gap.pos{background:var(--ok);opacity:.5}
.mk{position:absolute;top:13px;transform:translate(-50%,-50%);display:inline-block}
.mk.m{width:12px;height:12px;border-radius:50%;background:var(--s1);box-shadow:0 0 0 2px var(--card)}
.mk.k{width:4px;height:16px;border-radius:2px;background:var(--s2)}
.mk.v{width:9px;height:9px;border:2px solid var(--s3);background:var(--card);transform:translate(-50%,-50%) rotate(45deg)}
.tag{display:inline-block;font-size:11px;font-weight:600;border-radius:999px;padding:2px 8px;white-space:nowrap}
.tag.edge{background:var(--ok);color:#fff}.tag.wide{background:var(--line);color:var(--ink)}.tag.news{background:var(--warn-bg);color:var(--warn-ink)}
.res{font-size:11px;font-weight:600}.res.won{color:var(--ok)}.res.lost{color:var(--bad)}
.board .empty{margin:14px 0 4px}.showall{font:inherit;font-size:13px;background:none;border:0;padding:0;color:var(--accent);cursor:pointer;text-decoration:underline}
details.how{margin-top:10px;padding-top:10px;border-top:1px solid var(--line)}
@media (max-width:600px){table.bt{min-width:0}.bt thead{display:none}
.bt tr{display:grid;grid-template-columns:repeat(4,1fr);gap:8px 10px;padding:14px 0;border-bottom:1px solid var(--line)}.bt tr[hidden]{display:none}
.bt tbody tr:last-child{border-bottom:0}.bt tbody tr:hover>td{background:none}
table.bt td,table.bt td.num{border:0;padding:0;text-align:left}.bt td.g,.bt td.trk,.bt td[data-l="Spread"]{grid-column:1/-1}.bt .trk{width:auto}
.bt td[data-l]::before{content:attr(data-l);display:block;font-size:11px;color:var(--muted);font-weight:400}.bt .num{white-space:normal}
.bt td.edge{font-size:15px}.bhead{flex-direction:column;align-items:flex-start}}
`;

export const BOARD_JS = `
(function(){var card=document.querySelector('.board');if(!card)return;
var rows=card.querySelectorAll('tbody tr'),empty=card.querySelector('.empty'),key='board-filter';
function apply(f,keep){var shown=0;rows.forEach(function(r){var t=r.dataset.tag;
var ok=f==='all'||(f==='edge'&&t==='edge')||(f==='flagged'&&t!=='none')||(f==='sec'&&r.dataset.sec==='1');r.hidden=!ok;if(ok)shown++;});
empty.hidden=shown>0;card.querySelectorAll('.chip').forEach(function(c){c.classList.toggle('on',c.dataset.f===f)});
if(keep){try{localStorage.setItem(key,f)}catch(e){}}return shown}
card.querySelectorAll('.chip').forEach(function(c){c.addEventListener('click',function(){apply(c.dataset.f,true)})});
card.querySelector('.showall').addEventListener('click',function(){apply('all',true)});
var saved='edge';try{saved=localStorage.getItem(key)||'edge'}catch(e){}
// A week with nothing behind the remembered filter opens on every game instead of an empty table.
if(!apply(saved,false)&&rows.length)apply('all',false);})();
`;

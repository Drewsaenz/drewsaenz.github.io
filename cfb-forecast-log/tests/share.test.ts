import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileFor, isLocked } from '../scripts/share';

test('share: API URLs map to flat file names', () => {
  assert.equal(fileFor('/cbb/api/game?id=5'), 'd/cbb_api_game_id_5.json');
  assert.equal(fileFor('/api/news?days=4&sec=1'), 'd/api_news_days_4_sec_1.json');
  assert.equal(fileFor('/cbb/api/board?date=2026-12-12'), 'd/cbb_api_board_date_2026-12-12.json');
});

test('share: a site counts as locked only on a redirect to the Cloudflare login', async () => {
  const answer = (status: number, location?: string) => (async () => new Response(null, { status, headers: location ? { location } : {} })) as unknown as typeof fetch;
  assert.equal(await isLocked('https://x.pages.dev', answer(302, 'https://team.cloudflareaccess.com/cdn-cgi/access/login/x.pages.dev')), true);
  assert.equal(await isLocked('https://x.pages.dev', answer(200)), false); // public: never upload
  assert.equal(await isLocked('https://x.pages.dev', answer(404)), false);
  assert.equal(await isLocked('https://x.pages.dev', answer(302, 'https://example.com/')), false);
});

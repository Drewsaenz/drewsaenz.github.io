import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig, type Config } from '../src/config';

export const fixture = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'issue-monitor-'));

export function config(over: Record<string, unknown> = {}): Config {
  return parseConfig({
    watchlists: [
      {
        id: 'tx-property-tax',
        name: 'Texas Legislature: property tax',
        kind: 'issue',
        context: 'Property tax bills and statements.',
        entities: [
          { name: 'Dan Patrick', type: 'official', aliases: ['Lt. Gov. Patrick'] },
          { name: 'Greg Abbott', type: 'official', aliases: ['Gov. Abbott', 'Governor Abbott'] },
        ],
        terms: ['property tax', 'homestead exemption', 'appraisal cap'],
      },
    ],
    feeds: [{ name: 'Capitol Wire', url: 'https://example.test/feed.xml', collection: 'texas politics' }],
    ...over,
  });
}

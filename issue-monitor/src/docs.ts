/**
 * A collected document is one markdown file: YAML-style front matter (title, channel, url, published,
 * saved, source, video_id) then the text. YouTube transcripts carry [m:ss] timestamps per line; articles
 * and posts do not. This is the same file format TranscriptGPT writes, so its watcher can feed the inbox.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type SourceKind = 'rss' | 'youtube' | 'x' | 'file';

export interface DocMeta {
  title: string;
  channel: string | null;
  url: string;
  kind: SourceKind;
  /** When it was published (ISO), else when it was saved. Empty when the file has neither. */
  as_of: string;
  as_of_source: 'published' | 'saved' | 'unknown';
}

export interface DocLine {
  /** Seconds into the video, or the paragraph index for untimed text. */
  t: number;
  text: string;
}

export interface Doc {
  meta: DocMeta;
  lines: DocLine[];
  timed: boolean;
}

export interface Window {
  start: number;
  end: number;
  text: string;
}

export const sha1 = (s: string) => crypto.createHash('sha1').update(s).digest('hex');

function frontMatter(md: string): { fm: Record<string, string>; body: string } {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return { fm: {}, body: md };
  const fm: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    let val = line.slice(i + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) {
      try { val = JSON.parse(val); } catch { val = val.slice(1, -1); }
    } else if (val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1);
    fm[line.slice(0, i).trim()] = val;
  }
  return { fm, body: m[2] };
}

const toSeconds = (stamp: string) => stamp.split(':').map(Number).reduce((acc, p) => acc * 60 + p, 0);
/** yt-dlp style 20261031 -> 2026-10-31 */
const normalizeDate = (s: string) => s.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');

export function parseDoc(md: string, file = ''): Doc {
  const { fm, body } = frontMatter(md);
  let lines: DocLine[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const m = raw.match(/^\[(\d+(?::\d{2}){1,2})\]\s*(.*)$/);
    if (!m) continue;
    const text = m[2].replace(/^>>\s*/, '').replace(/\[(music|laughter|applause)\]/gi, '').trim();
    if (text) lines.push({ t: toSeconds(m[1]), text });
  }
  const timed = lines.length > 0;
  if (!timed) {
    let i = 0;
    lines = body.split(/\r?\n/).map((raw) => raw.replace(/^#+\s*/, '').trim()).filter(Boolean).map((text) => ({ t: i++, text }));
  }
  const published = fm.published ?? fm.published_at ?? fm.upload_date ?? fm.date;
  let as_of = '';
  let as_of_source: DocMeta['as_of_source'] = 'unknown';
  if (published && !Number.isNaN(Date.parse(normalizeDate(published)))) {
    as_of = new Date(normalizeDate(published)).toISOString();
    as_of_source = 'published';
  } else if (fm.saved && !Number.isNaN(Date.parse(fm.saved))) {
    as_of = new Date(fm.saved).toISOString();
    as_of_source = 'saved';
  }
  const kind: SourceKind = fm.source === 'rss' ? 'rss' : fm.source === 'x' ? 'x' : fm.video_id || /youtube\.com|youtu\.be/.test(fm.url ?? '') ? 'youtube' : 'file';
  return {
    meta: {
      title: fm.title ?? path.basename(file).replace(/\.(md|txt)$/i, ''),
      channel: fm.channel || null,
      url: fm.url ?? (fm.video_id ? `https://www.youtube.com/watch?v=${fm.video_id}` : `file://${file}`),
      kind,
      as_of,
      as_of_source,
    },
    lines,
    timed,
  };
}

export function windows(lines: DocLine[], size = 40, stride = 30): Window[] {
  const out: Window[] = [];
  for (let i = 0; i < lines.length; i += stride) {
    const chunk = lines.slice(i, i + size);
    if (chunk.length === 0) break;
    out.push({ start: chunk[0].t, end: chunk[chunk.length - 1].t, text: chunk.map((l) => l.text).join(' ') });
    if (i + size >= lines.length) break;
  }
  return out;
}

/** Windows that match, with overlapping or touching ones merged. The title counts toward the first window. */
export function relevantWindows(doc: Doc, re: RegExp): Window[] {
  const all = windows(doc.lines);
  const hits = all.filter((w, i) => re.test(w.text) || (i === 0 && re.test(doc.meta.title)));
  const merged: Window[] = [];
  for (const w of hits) {
    const last = merged[merged.length - 1];
    if (last && w.start <= last.end) {
      last.end = Math.max(last.end, w.end);
      last.text = doc.lines.filter((l) => l.t >= last.start && l.t <= last.end).map((l) => l.text).join(' ');
    } else merged.push({ ...w });
  }
  return merged;
}

export interface DocFile {
  file: string;
  collection: string;
}

/** Every .md/.txt under <dir>/<collection>/, optionally only some collections. */
export function listDocs(dir: string, collections?: string[]): DocFile[] {
  if (!fs.existsSync(dir)) return [];
  const out: DocFile[] = [];
  for (const col of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!col.isDirectory() || (collections && !collections.includes(col.name))) continue;
    for (const f of fs.readdirSync(path.join(dir, col.name)).sort()) if (/\.(md|txt)$/i.test(f)) out.push({ file: path.join(dir, col.name, f), collection: col.name });
  }
  return out;
}

const q = (s: string) => JSON.stringify(String(s));
const safeName = (s: string) => String(s).replace(/[\/\\:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 150);

export interface NewDoc {
  title: string;
  channel: string;
  url: string;
  source: 'rss' | 'x';
  published: string | null;
  author?: string | null;
  feed?: string;
  paragraphs: string[];
}

export function renderDoc(d: NewDoc, now = new Date()): string {
  return [
    '---',
    `title: ${q(d.title)}`,
    `channel: ${q(d.channel)}`,
    ...(d.author ? [`author: ${q(d.author)}`] : []),
    `url: ${d.url}`,
    `source: ${d.source}`,
    ...(d.feed ? [`feed: ${q(d.feed)}`] : []),
    ...(d.published ? [`published: ${d.published}`] : []),
    `saved: ${now.toISOString()}`,
    'timestamps: false',
    '---',
    '',
    `# ${d.title}`,
    '',
    ...d.paragraphs.flatMap((p) => [p, '']),
  ].join('\n');
}

/** Write a document into <inbox>/<collection>/. `id` keeps two items with the same title apart. */
export function writeDoc(inbox: string, collection: string, d: NewDoc, id: string): string {
  const dir = path.join(inbox, collection);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${safeName(d.title) || 'untitled'} [${sha1(id).slice(0, 8)}].md`);
  fs.writeFileSync(file, renderDoc(d));
  return file;
}

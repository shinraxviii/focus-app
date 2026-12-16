// Focus widget for iPhone (Scriptable: https://scriptable.app)
//
// One script, three widgets. Long-press the widget > Edit Widget. Set When
// Interacting to Open URL (tap opens Focus or Duet), and Parameter to:
//   personal  - your Personal to-do list (the default), styled like the digest
//   work      - your Work to-do list
//   corazon   - the latest Corazon Butler digest: headline, numbered to-dos, groups
// Any other Agents tab key (morning-brief, card-hunter, lfto) works too.
//
// How it reads your data: with the same private connector link Claude uses
// (https://focus-proxy.vercel.app/api/mcp?t=...). Its t= value is your Firebase
// refresh token. The widget trades it with Google for a short-lived sign-in and
// reads users/{you}/data/tasks and .../agents straight from Firestore, so your
// Firestore rules still apply. The token is kept in the iOS Keychain, never in
// this file. Run the script inside Scriptable once to paste the link; run it
// again later to preview, replace the link or sign out.

// ── Settings ─────────────────────────────────────────────────
const FOCUS_URL = 'https://shinraxviii.github.io/focus-app/'; // tapping a task widget opens this
const DUET_URL = 'shortcuts://run-shortcut?name=' + encodeURIComponent('Open Duet');
const REFRESH_MINUTES = 15; // iOS treats this as "no sooner than"
// When the Agents tab sync runs (Pacific time). Agent widgets refresh shortly
// after each one instead of every 15 minutes, and rest overnight. Keep this
// in step with the "Agents tab sync" scheduled task.
const SYNC_TIMES_PT = [[7, 2], [9, 2], [12, 2], [14, 2], [15, 2], [18, 2]];
const MINUTES_AFTER_SYNC = [8, 30]; // a second look in case a sync ran long
const FIREBASE_API_KEY = 'AIzaSyDB9EPuLVQXLhVBaZwIt0kQ-4GQQZjfT2g'; // public web key, same as index.html
const FIREBASE_PROJECT = 'focus-app-38732';
const KEYCHAIN_KEY = 'focus-widget-refresh-token';
const AGENT_TITLES = {
  'morning-brief': 'Morning Brief', corazon: 'Corazon Butler',
  'card-hunter': 'Card Hunter', lfto: 'LFTO Equity',
};
// Task colors, as in Focus (data-color on .task-item).
const TASK_COLORS = {
  flame: '#ff4757', solar: '#ffa502', neon: '#2ed573', electric: '#1e90ff', plasma: '#c56cf0',
};

// ── Pure helpers (no Scriptable APIs; tested in Node) ────────
function parseView(param) {
  const p = String(param || '').trim().toLowerCase();
  if (!p || p === 'personal') return { kind: 'tasks', list: 'personal' };
  if (p === 'work') return { kind: 'tasks', list: 'work' };
  // "Morning Brief", "card hunter", "LFTO equity" and "Corazon Butler" all work.
  const key = p.replace(/[\s_]+/g, '-');
  const alias = { 'corazon-butler': 'corazon', 'lfto-equity': 'lfto' };
  return { kind: 'agent', key: alias[key] || key };
}

// The t= value of a connector link, or the token itself if that was pasted.
function extractToken(input) {
  const s = String(input || '').trim();
  const m = s.match(/[?&]t=([^&#\s]+)/);
  const tok = m ? decodeURIComponent(m[1]) : s;
  return /^[A-Za-z0-9_\-.:]{20,}$/.test(tok) ? tok : null;
}

function ymd(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

// Same rules as Focus's getDueStatus/formatDate, with friendlier near dates.
function dueLabel(date, now) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
  const today = ymd(now);
  const tmr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const [y, m, d] = date.split('-');
  const short = Number(m) + '/' + Number(d) + (y === String(now.getFullYear()) ? '' : '/' + y.slice(2));
  if (date < today) return { text: 'Overdue', status: 'overdue', date: short };
  if (date === today) return { text: 'Today', status: 'today' };
  if (date === ymd(tmr)) return { text: 'tomorrow', status: null, date: short };
  return { text: short, status: null, date: short };
}

// Active tasks of one list, in the order Focus shows them (your drag order).
function pickTasks(tasks, list, now) {
  return (Array.isArray(tasks) ? tasks : [])
    .filter((t) => t && t.section === 'todo' && (t.list === 'work' ? 'work' : 'personal') === list)
    .map((t) => {
      const subs = Array.isArray(t.subtasks) ? t.subtasks : [];
      return {
        text: String(t.text || '').trim() || '(untitled)',
        due: dueLabel(t.date, now),
        color: TASK_COLORS[t.color] || null,
        subs: subs.length ? subs.filter((s) => s && s.done).length + '/' + subs.length : null,
      };
    });
}

// A task list in the Corazon digest's shape: a headline, then "needs you"
// items (overdue, due today) numbered first, then the rest in Focus's order.
function tasksToDigest(items) {
  const over = items.filter((t) => t.due && t.due.status === 'overdue');
  const today = items.filter((t) => t.due && t.due.status === 'today');
  const needs = over.concat(today);
  const rest = items.filter((t) => !needs.includes(t));
  let headline;
  if (!items.length) headline = 'All clear. Nothing on this list.';
  else if (!needs.length) headline = items.length + ' to do, nothing due today.';
  else {
    const parts = [];
    if (over.length) parts.push(over.length + ' overdue');
    if (today.length) parts.push(today.length + ' due today');
    headline = needs.length + (needs.length === 1 ? ' needs' : ' need') + ' you today: ' + parts.join(', ') + '.';
  }
  const item = (t, n) => {
    const bits = [];
    if (t.due) bits.push(t.due.status === 'overdue' ? 'Overdue, was due ' + t.due.date : t.due.status === 'today' ? 'Due today' : 'Due ' + t.due.text);
    if (t.subs) bits.push(t.subs + ' done');
    const short = !t.due ? t.subs : t.due.status === 'today' ? 'Today' : t.due.status === 'overdue' ? t.due.date : t.due.text;
    return { type: 'item', n, label: t.text, text: bits.join(' · '), short, tone: t.due && t.due.status, dot: t.color };
  };
  const blocks = [];
  if (needs.length && rest.length) blocks.push({ type: 'section', text: 'Needs you' });
  needs.forEach((t, i) => blocks.push(item(t, i + 1)));
  if (needs.length && rest.length) blocks.push({ type: 'section', text: 'Up next' });
  rest.forEach((t) => blocks.push(item(t, null)));
  return { headline, blocks };
}

// Inline Markdown to plain text. ==x== / =!x!= are the Agents tab's green/red values.
function plain(s) {
  return String(s || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/==([^=]+)==/g, '$1').replace(/=!([^!]+)!=/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^*\w])[*_]([^*_\n]+)[*_](?=[^*\w]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

// Agent output in the shape Corazon Butler posts it:
//   "Your weekly house digest: 2 things need you, and ..."   -> kicker + headline
//   "1. **Pool invoice:** Four Seasons billed ..."             -> numbered item (needs you)
//   "- **Pool service:** regular visit done Dec 10."           -> plain item (FYI)
//   "From your other agents" / "**House**" / "### ..."         -> group heading
// Other agents' Markdown (tables, paragraphs) falls back to text blocks.
function parseDigest(md) {
  const out = { kicker: null, headline: null, blocks: [] };
  const lines = String(md || '').replace(/\r/g, '').split('\n');
  let last = null;
  const item = (n, body) => {
    // "**Title** [Status]: sentence" (the digest's rows) or "**Label:** value".
    // The title may come without the ** (pasted prompts can lose asterisks).
    let m = body.match(/^\*\*(.+?)\*\*\s*\[([^\]]{2,20})\]:?\s*(.*)$/) ||
      body.match(/^([^\[\]*:]{2,60}?)\s*\[([^\]]{2,20})\]:\s*(.*)$/);
    if (m) {
      last = { type: 'item', n, label: plain(m[1]).replace(/:$/, ''), tag: m[2].trim(), tone: tagTone(m[2]), text: plain(m[3]) };
    } else {
      m = body.match(/^\*\*(.+?)\*\*:?\s*(.*)$/) || body.match(/^([^:]{2,40}):\s+(.+)$/);
      last = { type: 'item', n, label: m ? plain(m[1]).replace(/:$/, '') : null, text: plain(m ? m[2] : body), raw: m ? m[2] : null };
    }
    out.blocks.push(last);
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { last = null; continue; }
    if (/^Task:\s/.test(line)) continue;                             // Duet's internal task links
    if (/^\|?\s*:?-{3,}/.test(line)) continue;                      // table separator
    let m;
    if ((m = line.match(/^#{1,6}\s+(.*)/))) { out.blocks.push({ type: 'section', text: plain(m[1].split(' · ')[0]) }); last = null; continue; }
    if ((m = line.match(/^(\d+)[.)]\s+(.*)/))) { item(Number(m[1]), m[2]); continue; }
    if ((m = line.match(/^[-*•]\s+(.*)/))) { item(null, m[1]); continue; }
    if (/^\|.*\|$/.test(line)) {
      out.blocks.push({ type: 'text', text: line.slice(1, -1).split('|').map((c) => plain(c)).filter(Boolean).join(' · ') });
      last = null; continue;
    }
    if (last && /^\s{2,}\S/.test(raw)) { last.text = (last.text ? last.text + ' ' : '') + plain(line); continue; } // wrapped item line
    const bare = plain(line);
    if (/^\*\*[^*]+\*\*:?$/.test(line) || (out.headline && bare.length <= 40 && !/[.!?]$/.test(bare))) {
      out.blocks.push({ type: 'section', text: bare.replace(/:$/, '') }); last = null; continue;
    }
    // A greeting ("Hello, hello, Andre!", "Good morning!") isn't the headline.
    if (!out.headline && !out.blocks.length && /^(hello|hi|hey|good (morning|afternoon|evening))\b.{0,40}!$/i.test(bare)) continue;
    // The sync's "Morning brief (the latest check-in ... had nothing new)" line.
    if (!out.headline && !out.blocks.length && /^Morning brief \(.*\)$/i.test(bare)) continue;
    if (!out.headline && !out.blocks.length) {
      // "Your Corazon Butler digest: 2 things need you" -> kicker "Corazon Butler digest".
      if ((m = bare.match(/^Your ([^:]{3,40}):\s*(.*)$/))) {
        out.kicker = m[1].charAt(0).toUpperCase() + m[1].slice(1);
        if (m[2]) out.headline = m[2];
        continue;
      }
      if (out.kicker || !out.headline) { out.headline = bare; continue; }
    }
    out.blocks.push({ type: 'text', text: bare }); last = null;
  }
  // Two or more short "- **Label:** value · sub" lines before any heading are
  // the digest's tiles (Needs you, Overdue, Good deals, LFTO close).
  let k = 0;
  while (k < out.blocks.length && out.blocks[k].type === 'item' && out.blocks[k].n == null && out.blocks[k].raw &&
    out.blocks[k].label && out.blocks[k].label.length <= 20 && out.blocks[k].text.length <= 40) k++;
  if (k >= 2) {
    const tiles = out.blocks.slice(0, k).map((b) => {
      const parts = b.raw.split(' · ');
      return { label: b.label, value: plain(parts[0]), tone: partTone(parts[0]),
        sub: parts.length > 1 ? plain(parts.slice(1).join(' · ')) : '', subTone: parts.length > 1 ? partTone(parts.slice(1).join(' · ')) : null };
    });
    out.blocks.splice(0, k);
    out.stats = tiles;
  }
  return out;
}

// Status pill to color: Overdue red, Action orange, Good deal green, FYI gray.
function tagTone(tag) {
  const t = String(tag || '').toLowerCase();
  if (/overdue|past due|urgent/.test(t)) return 'overdue';
  if (/new task/.test(t)) return 'new'; // blue, as on the Focus Agents tab
  if (/action|due|needs/.test(t)) return 'today';
  if (/good|deal|paid|done|new/.test(t)) return 'good';
  return null;
}
// ==x== is good (green), =!x!= is bad (red), as in the Focus Agents tab.
function partTone(s) {
  if (/=!.+!=/.test(s)) return 'overdue';
  if (/==.+==/.test(s)) return 'good';
  return null;
}

function whenText(iso, now) {
  const t = Date.parse(iso || '');
  if (!t) return '';
  const d = new Date(t);
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(d.toDateString()) - new Date(now.toDateString())) / 864e5);
  if (days === 0) return 'today ' + time;
  if (days === -1) return 'yesterday ' + time;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + time;
}

// ── Data: Firebase REST ──────────────────────────────────────
async function signIn(refreshToken) {
  const req = new Request('https://securetoken.googleapis.com/v1/token?key=' + FIREBASE_API_KEY);
  req.method = 'POST';
  req.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  req.body = 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(refreshToken);
  const res = await req.loadJSON();
  if (!res.id_token) {
    const msg = (res.error && res.error.message) || 'sign-in failed';
    throw new Error(/INVALID_REFRESH_TOKEN|TOKEN_EXPIRED|USER_DISABLED/.test(msg)
      ? 'Connector link no longer works. Run the script in Scriptable to paste a new one.' : msg);
  }
  // Google may rotate the refresh token; keep the newest.
  if (res.refresh_token && res.refresh_token !== refreshToken) Keychain.set(KEYCHAIN_KEY, res.refresh_token);
  return { idToken: res.id_token, uid: res.user_id };
}

async function readDoc(auth, name, field) {
  const url = 'https://firestore.googleapis.com/v1/projects/' + FIREBASE_PROJECT +
    '/databases/(default)/documents/users/' + auth.uid + '/data/' + name;
  const req = new Request(url);
  req.headers = { Authorization: 'Bearer ' + auth.idToken };
  const res = await req.loadJSON();
  if (res.error) {
    if (res.error.code === 404) return null;
    throw new Error(res.error.code === 403 ? 'Firestore said no access for this account.' : res.error.message);
  }
  const raw = res.fields && res.fields[field] && res.fields[field].stringValue;
  return raw ? JSON.parse(raw) : null;
}

// Last good result per view, so the widget still shows something offline.
function cachePath(view) {
  const fm = FileManager.local();
  const dir = fm.joinPath(fm.cacheDirectory(), 'focus-widget');
  if (!fm.fileExists(dir)) fm.createDirectory(dir, true);
  return fm.joinPath(dir, (view.kind === 'tasks' ? view.list : 'agent-' + view.key.replace(/[^a-z0-9-]/g, '')) + '.json');
}

async function load(view) {
  const fm = FileManager.local();
  const path = cachePath(view);
  try {
    const token = Keychain.contains(KEYCHAIN_KEY) ? Keychain.get(KEYCHAIN_KEY) : null;
    if (!token) throw new Error('Not set up. Run this script in Scriptable to paste your Focus connector link.');
    const auth = await signIn(token);
    const data = view.kind === 'tasks'
      ? { tasks: await readDoc(auth, 'tasks', 'tasks') || [] }
      : { agent: ((await readDoc(auth, 'agents', 'agents')) || {})[view.key] || null };
    data.fetchedAt = new Date().toISOString();
    fm.writeString(path, JSON.stringify(data));
    return data;
  } catch (e) {
    if (fm.fileExists(path)) {
      const data = JSON.parse(fm.readString(path));
      data.stale = String(e.message || e);
      return data;
    }
    return { error: String(e.message || e) };
  }
}

// ── Drawing ──────────────────────────────────────────────────
const C = {
  // Fixed dark colors, never Color.dynamic: with light/dark colors the widget
  // was blank on iOS 26 once its Smart Stack settled (it showed only while
  // scrolling). Switching to fixed colors fixed it, Dec 15, 2026.
  bg: new Color('#16161a'),
  text: new Color('#f2f2f5'),
  dim: new Color('#9a9aa6'),
  accent: new Color('#1e90ff'),
  newTask: new Color('#8ab4f8'), // the Agents tab's blue for New task pills
  overdue: new Color('#ff4757'),
  today: new Color('#ffa502'),
  good: new Color('#2ed573'),
  tile: new Color('#232329'),
};

function header(w, title, right, family) {
  const row = w.addStack();
  row.centerAlignContent();
  const t = row.addText(title);
  t.font = Font.boldSystemFont(family === 'small' ? 13 : 14);
  t.textColor = C.accent;
  t.lineLimit = 1;
  row.addSpacer();
  if (right) {
    const r = row.addText(right);
    r.font = Font.mediumSystemFont(11);
    r.textColor = C.dim;
    r.lineLimit = 1;
  }
  w.addSpacer(6);
}

function footer(w, text) {
  if (!text) return;
  w.addSpacer(4);
  const f = w.addText(text);
  f.font = Font.systemFont(9);
  f.textColor = C.dim;
  f.lineLimit = 1;
}

// Space per size, in points of height for the item list (after header and headline).
function digestLayout(family) {
  return {
    small: { budget: 76, detail: 0, headline: 2 },
    medium: { budget: 86, detail: 1, headline: 1 },
    large: { budget: 280, detail: 2, headline: 3 },
    extraLarge: { budget: 280, detail: 2, headline: 3 },
  }[family] || { budget: 86, detail: 1, headline: 1 };
}

// Orange number = needs you (red when overdue); a dot = everything else,
// in the task's Focus color if it has one.
function badge(row, it) {
  const b = row.addStack();
  b.size = new Size(16, 16);
  b.cornerRadius = 8;
  b.centerAlignContent();
  if (it.n != null) {
    b.backgroundColor = it.tone === 'overdue' ? C.overdue : C.today;
    const t = b.addText(String(it.n));
    t.font = Font.boldSystemFont(10);
    t.textColor = Color.white();
  } else {
    const color = it.tag ? toneColor(it.tone) : it.dot ? new Color(it.dot) : C.dim;
    const t = b.addText('•');
    t.font = Font.boldSystemFont(it.tag || it.dot ? 14 : 12);
    t.textColor = color;
  }
}

function toneColor(t) {
  return t === 'overdue' ? C.overdue : t === 'today' ? C.today : t === 'good' ? C.good : t === 'new' ? C.newTask : C.dim;
}

// A status pill like the digest's: tinted background, colored text.
function pill(row, tag, tone) {
  const p = row.addStack();
  p.backgroundColor = tone === 'overdue' ? new Color('#ff4757', 0.18) : tone === 'today' ? new Color('#ffa502', 0.18)
    : tone === 'good' ? new Color('#2ed573', 0.18) : tone === 'new' ? new Color('#8ab4f8', 0.18) : new Color('#9a9aa6', 0.16);
  p.cornerRadius = 7;
  p.setPadding(1, 6, 1, 6);
  const t = p.addText(tag);
  t.font = Font.semiboldSystemFont(9);
  t.textColor = toneColor(tone);
  t.lineLimit = 1;
}

// The digest's tiles: label, big value, small line under it.
function tiles(w, stats, perRow, compact) {
  for (let r = 0; r < stats.length; r += perRow) {
    const row = w.addStack();
    row.spacing = 6;
    for (const st of stats.slice(r, r + perRow)) {
      const t = row.addStack();
      t.layoutVertically();
      t.backgroundColor = C.tile;
      t.cornerRadius = 8;
      t.setPadding(compact ? 4 : 5, 7, compact ? 4 : 5, 4);
      // Fixed height: without it iOS hands the widget's spare room to the
      // tiles and they stretch. 0 keeps the width automatic.
      t.size = new Size(0, compact ? 48 : 54);
      const l = t.addText(st.label);
      l.font = Font.mediumSystemFont(9);
      l.textColor = C.dim;
      l.lineLimit = 1;
      l.minimumScaleFactor = 0.7;
      const v = t.addText(st.value);
      v.font = Font.semiboldSystemFont(compact ? 14 : 16);
      v.textColor = st.tone ? toneColor(st.tone) : C.text;
      v.lineLimit = 1;
      v.minimumScaleFactor = 0.6;
      if (st.sub) {
        const u = t.addText(st.sub);
        u.font = Font.systemFont(9);
        u.textColor = st.subTone ? toneColor(st.subTone) : C.dim;
        u.lineLimit = 1;
        u.minimumScaleFactor = 0.7;
      }
      // A flexible spacer in each tile shares out the row's spare width,
      // so the tiles fill the row instead of stopping short of the edge.
      const fill = t.addStack();
      fill.addSpacer();
      t.addSpacer();
    }
    // Keep a short last row's tiles the same width as the rows above.
    for (let i = stats.slice(r, r + perRow).length; i < perRow; i++) row.addStack().addSpacer();
    w.addSpacer(6);
  }
}

// Header, headline, then items with group headings, as many as fit.
// fyiDim: un-numbered items in gray (agent FYIs) or white (tasks still to do).
function drawDigest(w, family, title, right, d, opts) {
  const items = d.blocks.filter((b) => b.type === 'item');
  if (family === 'accessoryInline') {
    w.addText(title + ': ' + (d.headline || (items[0] && (items[0].label || items[0].text)) || ''));
    return;
  }
  if (family.startsWith('accessory')) {
    const t = w.addText(opts.lockTitle || title);
    t.font = Font.boldSystemFont(12);
    const h = w.addText([d.headline].concat(items.map((i) => (i.n != null ? i.n + '. ' : '') + (i.label || i.text))).filter(Boolean).join('\n'));
    h.font = Font.systemFont(11);
    h.lineLimit = 3;
    return;
  }
  header(w, title, right, family);
  if (opts.failed) {
    const f = w.addText('Last run failed');
    f.font = Font.mediumSystemFont(10);
    f.textColor = C.overdue;
    w.addSpacer(2);
  }
  const L = Object.assign({}, digestLayout(family));
  const stats = d.stats && d.stats.length ? d.stats : null;
  const small = family === 'small';
  // With tiles: small shows only the tiles (2 by 2); medium shows tiles in
  // place of the headline; large shows the headline, then the tiles.
  if (stats && small) { tiles(w, stats, 2, true); return; }
  const showHeadline = d.headline && !(stats && family === 'medium');
  if (stats && family === 'medium') L.budget += 24;
  if (showHeadline) {
    const h = w.addText(d.headline);
    h.font = Font.semiboldSystemFont(family === 'small' ? 12 : 13);
    h.textColor = C.text;
    h.lineLimit = L.headline;
    h.minimumScaleFactor = 0.75; // shrink a long headline before cutting it off
    w.addSpacer(family === 'small' ? 5 : 8);
  }
  if (stats) {
    tiles(w, stats, Math.min(stats.length, 4), family === 'medium');
    L.budget -= family === 'medium' ? 50 : 56;
    w.addSpacer(2);
  }
  // Items with their group headings. Text blocks only when there are no items,
  // except a short sentence after the items, which shows as a gray FYI row.
  const blocks = items.length
    ? d.blocks.filter((b, i) => b.type !== 'text' || (b.text.length <= 140 && /[.!]$/.test(b.text) &&
        d.blocks.slice(0, i).some((x) => x.type === 'item') && !/^Corazon Butler · /.test(b.text)))
      .map((b) => (b.type === 'text' ? { type: 'item', n: null, label: b.text, text: '', fyi: true } : b))
    : d.blocks;
  const total = blocks.filter((b) => b.type !== 'section').length;
  // Compact (tasks in medium): one line per item, short detail on the right.
  const compact = opts.compactMedium && family === 'medium';
  const chars = family === 'medium' ? 50 : 48; // characters per detail line, roughly
  const detailLines = (b) => (L.detail && b.label && b.text ? Math.min(L.detail, Math.ceil(b.text.length / chars)) : 0);
  const rowH = (b) => b.type === 'text' ? 16 * (L.detail + 1) + 4
    : b.fyi ? (L.detail && b.label.length > chars ? 30 : 16) + (small ? 3 : 6)
    : compact ? 22 : 16 + 14 * detailLines(b) + (small ? 3 : 6);
  // Large: when everything fits, give each row up to 4 lines of detail
  // instead of 2, so short briefs show whole sentences.
  if (L.detail >= 2 && !compact) {
    const need = () => blocks.reduce((h, b) => h + (b.type === 'section' ? 14 : rowH(b)), 0);
    for (const d of [4, 3]) {
      const base = L.detail;
      L.detail = d;
      if (need() <= L.budget) break;
      L.detail = base;
    }
  }
  let left = L.budget;
  let shown = 0;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const remaining = total - shown;
    const reserve = remaining > 1 ? 12 : 0; // room for "+N more"
    if (b.type === 'section') {
      const next = blocks.slice(i + 1).find((x) => x.type !== 'section');
      if (small || compact || !next || 14 + rowH(next) > left - reserve) continue; // a heading only above an item that fits
      const s = w.addText(b.text.toUpperCase());
      s.font = Font.semiboldSystemFont(9);
      s.textColor = C.dim;
      w.addSpacer(3);
      left -= 14;
      continue;
    }
    if (rowH(b) > left - (remaining > 1 ? reserve : 0)) break;
    left -= rowH(b);
    shown++;
    if (b.type === 'text') {
      const t = w.addText(b.text);
      t.font = Font.systemFont(12);
      t.textColor = C.text;
      t.lineLimit = L.detail + 1;
      w.addSpacer(4);
      continue;
    }
    const row = w.addStack();
    row.spacing = 7;
    row.topAlignContent();
    badge(row, b);
    const col = row.addStack();
    col.layoutVertically();
    const nameRow = b.tag && !small ? col.addStack() : col;
    if (b.tag && !small) nameRow.centerAlignContent();
    const name = nameRow.addText(b.label || b.text);
    name.font = b.n != null || b.tag ? Font.semiboldSystemFont(small ? 11 : 12) : Font.systemFont(small ? 11 : 12);
    name.textColor = b.n == null && !b.tag && opts.fyiDim ? C.dim : C.text;
    name.lineLimit = b.fyi && L.detail ? 2 : 1;
    if (b.fyi) { name.font = Font.systemFont(small ? 11 : 12); name.textColor = C.dim; }
    if (b.tag && !small) { nameRow.addSpacer(); pill(nameRow, b.tag, b.tone); }
    if (compact) {
      row.centerAlignContent();
      row.addSpacer();
      if (b.short) {
        const r = row.addText(b.short);
        r.font = Font.mediumSystemFont(11);
        r.textColor = b.tone === 'overdue' ? C.overdue : b.tone === 'today' ? C.today : C.dim;
      }
    } else if (L.detail && b.label && b.text) {
      const t = col.addText(b.text);
      t.font = Font.systemFont(11);
      t.textColor = b.tag ? C.dim : b.tone === 'overdue' ? C.overdue : b.tone === 'today' ? C.today : C.dim;
      t.lineLimit = L.detail;
    }
    w.addSpacer(small ? 3 : 6);
  }
  if (total > shown) {
    const more = w.addText('+' + (total - shown) + ' more' + (opts.moreWhere ? ' in ' + opts.moreWhere : ''));
    more.font = Font.systemFont(10);
    more.textColor = C.dim;
  }
}

function drawTasks(w, family, view, data, now) {
  const items = pickTasks(data.tasks, view.list, now);
  const name = view.list === 'work' ? 'Work' : 'Personal';
  w.url = FOCUS_URL;
  drawDigest(w, family, name, items.length ? items.length + ' to do' : '', tasksToDigest(items),
    { lockTitle: name + ' · ' + items.length, moreWhere: 'Focus', fyiDim: false, compactMedium: true });
}

function drawAgent(w, family, view, data, now) {
  const a = data.agent;
  const title = (a && a.title) || AGENT_TITLES[view.key] || view.key;
  let d;
  if (!a) d = { headline: 'Waiting for the first sync.', blocks: [] };
  else if (a.status === 'no_run_yet') d = { headline: "Hasn't run yet.", blocks: [] };
  else d = parseDigest(a.output);
  w.url = a && /^https:\/\//.test(a.link || '') ? a.link : DUET_URL;
  drawDigest(w, family, title, a && a.ran_at ? whenText(a.ran_at, now) : '', d,
    { failed: a && a.status === 'failed', moreWhere: 'Duet', fyiDim: true });
}

// Milliseconds to add to a UTC time to get Pacific wall-clock time.
function ptOffsetMs(d) {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(d)) p[x.type] = x.value;
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(d.getTime() / 1000) * 1000;
}

// When to ask iOS for the next refresh. Task lists: every 15 minutes from
// 6 AM to 11 PM, hourly overnight. Agent cards: 8 and 30 minutes after each
// sync, so nothing is spent on refreshes that can't bring anything new.
function nextRefresh(view, now) {
  const off = ptOffsetMs(now);
  const pt = new Date(now.getTime() + off); // read with getUTC*
  if (view.kind === 'tasks') {
    const h = pt.getUTCHours();
    return new Date(now.getTime() + (h >= 6 && h < 23 ? REFRESH_MINUTES : 60) * 60e3);
  }
  // Also just after midnight, so "today 5:49 PM" becomes "yesterday 5:49 PM"
  // (the label is drawn at refresh time and would otherwise wait until morning).
  let best = Date.UTC(pt.getUTCFullYear(), pt.getUTCMonth(), pt.getUTCDate() + 1, 0, 1) - off;
  for (const day of [0, 1]) {
    for (const [h, m] of SYNC_TIMES_PT) {
      for (const after of MINUTES_AFTER_SYNC) {
        const t = Date.UTC(pt.getUTCFullYear(), pt.getUTCMonth(), pt.getUTCDate() + day, h, m + after) - off;
        if (t > now.getTime() + 60e3 && t < best) best = t;
      }
    }
  }
  return new Date(best);
}

function build(view, data, family) {
  const now = new Date();
  const w = new ListWidget();
  if (!family.startsWith('accessory')) {
    w.backgroundColor = C.bg;
    w.setPadding(12, 14, 12, 14);
  }
  // Errors and offline data retry every 15 minutes; otherwise follow the syncs.
  w.refreshAfterDate = data.error || data.stale
    ? new Date(Date.now() + REFRESH_MINUTES * 60e3) : nextRefresh(view, now);
  if (data.error) {
    const t = w.addText(data.error);
    t.font = Font.systemFont(12);
    t.textColor = C.overdue;
    w.url = URLScheme.forRunningScript();
    return w;
  }
  if (view.kind === 'tasks') drawTasks(w, family, view, data, now);
  else drawAgent(w, family, view, data, now);
  if (!family.startsWith('accessory')) {
    w.addSpacer();
    if (data.stale) footer(w, 'Offline · as of ' + whenText(data.fetchedAt, now));
  }
  return w;
}

// A widget that always draws, for when anything above throws: plain colors
// only, so the error itself can't be what fails to render.
function errorWidget(e) {
  const w = new ListWidget();
  w.backgroundColor = new Color('#16161a');
  w.setPadding(12, 14, 12, 14);
  const t = w.addText('Focus widget');
  t.font = Font.boldSystemFont(13);
  t.textColor = new Color('#1e90ff');
  w.addSpacer(4);
  const m = w.addText(String((e && e.message) || e) + (e && e.line ? ' (line ' + e.line + ')' : ''));
  m.font = Font.systemFont(11);
  m.textColor = new Color('#ff6b6b');
  w.addSpacer(4);
  const h = w.addText('Open Scriptable, run Focus Widget, tap Run diagnostics.');
  h.font = Font.systemFont(10);
  h.textColor = new Color('#9a9aa6');
  w.addSpacer();
  w.refreshAfterDate = new Date(Date.now() + REFRESH_MINUTES * 60e3);
  return w;
}

// Every step the widget takes, timed, with no secrets in the report.
async function diagnose() {
  const out = [];
  const step = async (name, fn) => {
    const t0 = Date.now();
    try { const r = await fn(); out.push('OK   ' + name + (r ? ': ' + r : '') + ' (' + (Date.now() - t0) + ' ms)'); return true; }
    catch (e) { out.push('FAIL ' + name + ': ' + ((e && e.message) || e) + (e && e.line ? ' (line ' + e.line + ')' : '')); return false; }
  };
  out.push('Script ' + Script.name() + ', ' + Device.systemName() + ' ' + Device.systemVersion() + ', ' + Device.model());
  let token = null, auth = null, tasks = null, agents = null;
  await step('Keychain link saved', () => {
    if (!Keychain.contains(KEYCHAIN_KEY)) throw new Error('no link saved; use Paste a new link');
    token = Keychain.get(KEYCHAIN_KEY);
    return token.length + ' characters';
  });
  if (token) await step('Sign in with Google', async () => { auth = await signIn(token); return 'ok'; });
  if (auth) {
    await step('Read tasks', async () => {
      tasks = (await readDoc(auth, 'tasks', 'tasks')) || [];
      return tasks.length + ' tasks, ' + pickTasks(tasks, 'personal', new Date()).length + ' personal to do, ' + pickTasks(tasks, 'work', new Date()).length + ' work to do';
    });
    await step('Read agents', async () => {
      agents = (await readDoc(auth, 'agents', 'agents')) || {};
      const c = agents.corazon;
      return 'cards: ' + (Object.keys(agents).join(', ') || 'none') + '; corazon ' + (c ? (c.status || 'ok') + ', ' + String(c.output || '').length + ' chars' : 'missing');
    });
  }
  const sample = { personal: { tasks: tasks || [] }, work: { tasks: tasks || [] }, corazon: { agent: (agents || {}).corazon || null } };
  for (const v of ['personal', 'work', 'corazon']) {
    for (const f of ['small', 'medium', 'large', 'accessoryRectangular', 'accessoryInline']) {
      await step('Draw ' + v + ' ' + f, () => { build(parseView(v), sample[v], f); return ''; });
    }
  }
  return out.join('\n');
}

// ── Setup when run inside the app ────────────────────────────
async function setup() {
  const has = Keychain.contains(KEYCHAIN_KEY);
  const a = new Alert();
  a.title = 'Focus widget';
  a.message = has ? 'Connected. Preview a widget, check for problems, or change the connector link.'
    : 'Not connected yet.';
  const actions = has
    ? ['Preview Personal', 'Preview Work', 'Preview Corazon Butler', 'Run diagnostics', 'Paste a new link', 'Sign out of widget']
    : ['Paste your connector link', 'Run diagnostics'];
  actions.forEach((x) => a.addAction(x));
  a.addCancelAction('Done');
  const choice = actions[await a.presentSheet()];
  if (!choice) return;
  if (choice.startsWith('Preview')) {
    const view = parseView(choice.includes('Work') ? 'work' : choice.includes('Corazon') ? 'corazon' : 'personal');
    const sz = new Alert();
    sz.title = 'Which size?';
    ['Small', 'Medium', 'Large'].forEach((x) => sz.addAction(x));
    sz.addCancelAction('Cancel');
    const k = await sz.presentSheet();
    if (k < 0) return;
    const fam = ['small', 'medium', 'large'][k];
    let w;
    try { w = build(view, await load(view), fam); } catch (e) { w = errorWidget(e); }
    await (fam === 'small' ? w.presentSmall() : fam === 'medium' ? w.presentMedium() : w.presentLarge());
    return;
  }
  if (choice === 'Run diagnostics') {
    const report = await diagnose();
    const r = new Alert();
    r.title = 'Diagnostics';
    r.message = report;
    r.addAction('Copy report');
    r.addCancelAction('Close');
    if ((await r.presentAlert()) === 0) Pasteboard.copy(report);
    return;
  }
  if (choice === 'Sign out of widget') { Keychain.remove(KEYCHAIN_KEY); return; }
  const p = new Alert();
  p.title = 'Paste your Focus connector link';
  p.message = 'The link Claude uses: https://focus-proxy.vercel.app/api/mcp?t=... It is stored only in this iPhone\'s Keychain. Treat it like a password.';
  p.addSecureTextField('Connector link', '');
  p.addAction('Save');
  p.addCancelAction('Cancel');
  if ((await p.presentAlert()) !== 0) return;
  const token = extractToken(p.textFieldValue(0));
  const done = new Alert();
  if (!token) {
    done.title = 'That is not a connector link';
    done.message = 'It should end in ?t= followed by a long token.';
  } else {
    Keychain.set(KEYCHAIN_KEY, token);
    try {
      await signIn(token);
      done.title = 'Connected';
      done.message = 'Add a Scriptable widget, choose this script, and set Parameter to personal, work or corazon.';
    } catch (e) {
      Keychain.remove(KEYCHAIN_KEY);
      done.title = 'Could not sign in';
      done.message = String(e.message || e);
    }
  }
  done.addAction('OK');
  await done.presentAlert();
}

// ── Entry ────────────────────────────────────────────────────
async function main() {
  if (config.runsInWidget || config.runsInAccessoryWidget) {
    // Never leave the widget blank: any failure becomes a readable message.
    let w;
    try {
      const view = parseView(args.widgetParameter);
      w = build(view, await load(view), config.widgetFamily || 'medium');
    } catch (e) {
      w = errorWidget(e);
    }
    Script.setWidget(w);
  } else {
    try { await setup(); } catch (e) {
      const a = new Alert();
      a.title = 'Focus widget error';
      a.message = String((e && e.message) || e) + (e && e.line ? ' (line ' + e.line + ')' : '');
      a.addAction('OK');
      await a.presentAlert();
    }
  }
  Script.complete();
}

await main(); // ENTRY

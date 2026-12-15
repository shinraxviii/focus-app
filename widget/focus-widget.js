// Focus widget for iPhone (Scriptable: https://scriptable.app)
//
// One script, three widgets. Long-press the widget > Edit Widget > Parameter:
//   personal  - your Personal to-do list (the default)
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
  return { kind: 'agent', key: p === 'corazon butler' ? 'corazon' : p };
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
  if (date < today) return { text: 'Overdue', status: 'overdue' };
  if (date === today) return { text: 'Today', status: 'today' };
  if (date === ymd(tmr)) return { text: 'Tomorrow', status: null };
  const [y, m, d] = date.split('-');
  return { text: Number(m) + '/' + Number(d) + (y === String(now.getFullYear()) ? '' : '/' + y.slice(2)), status: null };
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
    const m = body.match(/^\*\*(.+?)\*\*:?\s*(.*)$/) || body.match(/^([^:]{2,40}):\s+(.+)$/);
    const label = m ? plain(m[1]).replace(/:$/, '') : null;
    last = { type: 'item', n, label, text: plain(m ? m[2] : body) };
    out.blocks.push(last);
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { last = null; continue; }
    if (/^\|?\s*:?-{3,}/.test(line)) continue;                      // table separator
    let m;
    if ((m = line.match(/^#{1,6}\s+(.*)/))) { out.blocks.push({ type: 'section', text: plain(m[1].split(' · ')[0]) }); last = null; continue; }
    if ((m = line.match(/^(\d+)[.)]\s+(.*)/))) { item(Number(m[1]), m[2]); continue; }
    if ((m = line.match(/^[-*•]\s+(.*)/))) { item(null, m[1]); continue; }
    if (/^\|.*\|$/.test(line)) {
      out.blocks.push({ type: 'text', text: line.slice(1, -1).split('|').map((c) => plain(c)).filter(Boolean).join(' · ') });
      last = null; continue;
    }
    if (last && /^\s{2,}\S/.test(raw)) { last.text += ' ' + plain(line); continue; } // wrapped item line
    const bare = plain(line);
    if (/^\*\*[^*]+\*\*:?$/.test(line) || (out.headline && bare.length <= 40 && !/[.!?]$/.test(bare))) {
      out.blocks.push({ type: 'section', text: bare.replace(/:$/, '') }); last = null; continue;
    }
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
  return out;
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

// Lines that fit each widget family.
function capacity(family) {
  return { small: 5, medium: 5, large: 13, extraLarge: 13, accessoryRectangular: 3, accessoryInline: 1, accessoryCircular: 0 }[family] ?? 5;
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
  bg: Color.dynamic(new Color('#ffffff'), new Color('#16161a')),
  text: Color.dynamic(new Color('#111114'), new Color('#f2f2f5')),
  dim: Color.dynamic(new Color('#6b6b76'), new Color('#9a9aa6')),
  accent: new Color('#1e90ff'),
  overdue: new Color('#ff4757'),
  today: new Color('#ffa502'),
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

function drawTasks(w, family, view, data, now) {
  const items = pickTasks(data.tasks, view.list, now);
  const name = view.list === 'work' ? 'Work' : 'Personal';
  const lock = family.startsWith('accessory');
  if (family === 'accessoryInline') {
    w.addText(name + ': ' + (items.length ? items[0].text : 'all clear'));
    return;
  }
  if (!lock) header(w, name, items.length ? String(items.length) : '', family);
  else {
    const t = w.addText(name + ' · ' + items.length);
    t.font = Font.boldSystemFont(12);
  }
  if (!items.length) {
    const e = w.addText('All clear');
    e.font = Font.systemFont(13);
    e.textColor = C.dim;
  }
  const cap = capacity(family);
  const shown = items.slice(0, items.length > cap ? cap - 1 : cap);
  for (const it of shown) {
    const row = w.addStack();
    row.centerAlignContent();
    row.spacing = 5;
    if (!lock) {
      const dot = row.addText(it.color ? '●' : '○');
      dot.font = Font.systemFont(9);
      dot.textColor = it.color ? new Color(it.color) : C.dim;
    }
    const t = row.addText(it.text);
    t.font = Font.systemFont(lock ? 12 : family === 'small' ? 12 : 13);
    if (!lock) t.textColor = C.text;
    t.lineLimit = 1;
    if (!lock && family !== 'small') {
      row.addSpacer();
      if (it.subs) {
        const s = row.addText(it.subs);
        s.font = Font.systemFont(10);
        s.textColor = C.dim;
      }
      if (it.due) {
        const d = row.addText(it.due.text);
        d.font = Font.mediumSystemFont(10);
        d.textColor = it.due.status === 'overdue' ? C.overdue : it.due.status === 'today' ? C.today : C.dim;
      }
    } else if (!lock && it.due && it.due.status) {
      t.textColor = it.due.status === 'overdue' ? C.overdue : C.today;
    }
    w.addSpacer(lock ? 1 : 3);
  }
  if (items.length > shown.length) {
    const more = w.addText('+' + (items.length - shown.length) + ' more');
    more.font = Font.systemFont(10);
    more.textColor = C.dim;
  }
  w.url = FOCUS_URL;
}

// How much of a digest fits: items shown, lines of detail per item.
function agentLayout(family) {
  return {
    small: { items: 3, detail: 0, headline: 3 },
    medium: { items: 2, detail: 1, headline: 1 },
    large: { items: 6, detail: 2, headline: 3 },
    extraLarge: { items: 6, detail: 2, headline: 3 },
  }[family] || { items: 2, detail: 1, headline: 2 };
}

function badge(row, n) {
  const b = row.addStack();
  b.size = new Size(16, 16);
  b.cornerRadius = 8;
  b.centerAlignContent();
  if (n != null) {
    b.backgroundColor = C.today;
    const t = b.addText(String(n));
    t.font = Font.boldSystemFont(10);
    t.textColor = Color.white();
  } else {
    const t = b.addText('•');
    t.font = Font.boldSystemFont(12);
    t.textColor = C.dim;
  }
}

function drawAgent(w, family, view, data, now) {
  const a = data.agent;
  const title = (a && a.title) || AGENT_TITLES[view.key] || view.key;
  const lock = family.startsWith('accessory');
  let d;
  if (!a) d = { headline: 'Waiting for the first sync.', blocks: [] };
  else if (a.status === 'no_run_yet') d = { headline: "Hasn't run yet.", blocks: [] };
  else d = parseDigest(a.output);
  const items = d.blocks.filter((b) => b.type === 'item');
  const link = a && /^https:\/\//.test(a.link || '') ? a.link : DUET_URL;
  w.url = link;

  if (family === 'accessoryInline') {
    w.addText(title + ': ' + (d.headline || (items[0] && (items[0].label || items[0].text)) || ''));
    return;
  }
  if (lock) {
    const t = w.addText(title);
    t.font = Font.boldSystemFont(12);
    const h = w.addText([d.headline].concat(items.map((i) => (i.n != null ? i.n + '. ' : '') + (i.label || i.text))).filter(Boolean).join('\n'));
    h.font = Font.systemFont(11);
    h.lineLimit = 3;
    return;
  }

  header(w, title, a && a.ran_at ? whenText(a.ran_at, now) : '', family);
  if (a && a.status === 'failed') {
    const f = w.addText('Last run failed');
    f.font = Font.mediumSystemFont(10);
    f.textColor = C.overdue;
    w.addSpacer(2);
  }
  const L = agentLayout(family);
  if (d.headline) {
    const h = w.addText(d.headline);
    h.font = Font.semiboldSystemFont(family === 'small' ? 12 : 13);
    h.textColor = C.text;
    h.lineLimit = L.headline;
    h.minimumScaleFactor = 0.75; // shrink a long headline before cutting it off
    w.addSpacer(family === 'small' ? 5 : 8);
  }

  // Items in order with their group headings; text blocks only when there are no items.
  const blocks = items.length ? d.blocks.filter((b) => b.type !== 'text') : d.blocks;
  let shown = 0;
  const total = blocks.filter((b) => b.type !== 'section').length;
  for (let i = 0; i < blocks.length && shown < L.items; i++) {
    const b = blocks[i];
    if (b.type === 'section') {
      // A heading only if an item under it will fit.
      const next = blocks.slice(i + 1).find((x) => x.type !== 'section');
      if (!next || family === 'small') continue;
      const s = w.addText(b.text.toUpperCase());
      s.font = Font.semiboldSystemFont(9);
      s.textColor = C.dim;
      w.addSpacer(3);
      continue;
    }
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
    badge(row, b.n);
    const col = row.addStack();
    col.layoutVertically();
    const name = col.addText(b.label || b.text);
    name.font = Font.semiboldSystemFont(family === 'small' ? 11 : 12);
    name.textColor = b.n != null ? C.text : C.dim;
    name.lineLimit = 1;
    if (L.detail && b.label && b.text) {
      const t = col.addText(b.text);
      t.font = Font.systemFont(11);
      t.textColor = C.dim;
      t.lineLimit = L.detail;
    }
    w.addSpacer(family === 'small' ? 3 : 6);
  }
  if (total > shown) {
    const more = w.addText('+' + (total - shown) + ' more in Duet');
    more.font = Font.systemFont(10);
    more.textColor = C.dim;
  }
}

function build(view, data, family) {
  const now = new Date();
  const w = new ListWidget();
  if (!family.startsWith('accessory')) {
    w.backgroundColor = C.bg;
    w.setPadding(12, 14, 12, 14);
  }
  w.refreshAfterDate = new Date(Date.now() + REFRESH_MINUTES * 60e3);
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

// ── Setup when run inside the app ────────────────────────────
async function setup() {
  const has = Keychain.contains(KEYCHAIN_KEY);
  const a = new Alert();
  a.title = 'Focus widget';
  if (has) {
    a.message = 'Connected. Preview a widget, or change the connector link.';
    ['Preview Personal', 'Preview Work', 'Preview Corazon Butler', 'Paste a new link', 'Sign out of widget']
      .forEach((x) => a.addAction(x));
    a.addCancelAction('Done');
    const i = await a.presentSheet();
    if (i >= 0 && i <= 2) {
      const view = parseView(['personal', 'work', 'corazon'][i]);
      const w = build(view, await load(view), 'large');
      await w.presentLarge();
      return;
    }
    if (i === 4) { Keychain.remove(KEYCHAIN_KEY); return; }
    if (i !== 3) return;
  }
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
    const view = parseView(args.widgetParameter);
    Script.setWidget(build(view, await load(view), config.widgetFamily || 'medium'));
  } else {
    await setup();
  }
  Script.complete();
}

await main(); // ENTRY

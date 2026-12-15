// Focus widget for iPhone (Scriptable: https://scriptable.app)
//
// One script, three widgets. Long-press the widget > Edit Widget > Parameter:
//   personal  - your Personal to-do list (the default)
//   work      - your Work to-do list
//   corazon   - the latest Corazon Butler output from the Agents tab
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

// Agent output is Markdown; a widget shows plain lines.
function mdToLines(md) {
  return String(md || '').split('\n').map((line) => {
    let l = line.trim();
    if (/^\|?\s*:?-{3,}/.test(l)) return null;                     // table separator
    if (/^\|.*\|$/.test(l)) l = l.slice(1, -1).split('|').map((c) => c.trim()).filter(Boolean).join(' · ');
    l = l.replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+/, '• ')
      .replace(/^>\s?/, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(^|[^*\w])[*_]([^*_]+)[*_](?=[^*\w]|$)/g, '$1$2')
      .replace(/`([^`]+)`/g, '$1');
    return l;
  }).filter((l, i, a) => l !== null && !(l === '' && (i === 0 || a[i - 1] === '')));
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

function drawAgent(w, family, view, data, now) {
  const a = data.agent;
  const title = (a && a.title) || AGENT_TITLES[view.key] || view.key;
  const lock = family.startsWith('accessory');
  let lines;
  if (!a) lines = ['Waiting for the first sync.'];
  else if (a.status === 'no_run_yet') lines = ["Hasn't run yet."];
  else lines = mdToLines(a.output);
  if (family === 'accessoryInline') {
    w.addText(title + ': ' + (lines.find((l) => l) || ''));
    return;
  }
  if (!lock) header(w, title, a && a.ran_at ? whenText(a.ran_at, now) : '', family);
  else {
    const t = w.addText(title);
    t.font = Font.boldSystemFont(12);
  }
  if (a && a.status === 'failed') {
    const f = w.addText('Last run failed');
    f.font = Font.mediumSystemFont(10);
    f.textColor = C.overdue;
  }
  // One text block so iOS wraps long lines; the line limit trims the end.
  const body = w.addText(lines.join('\n'));
  body.font = Font.systemFont(lock ? 11 : family === 'small' ? 11 : 12);
  if (!lock) body.textColor = C.text;
  body.lineLimit = lock ? 3 : family === 'small' ? 7 : family === 'medium' ? 6 : 22;
  const link = a && /^https:\/\//.test(a.link || '') ? a.link : DUET_URL;
  w.url = link;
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

// Focus widget loader for Scriptable.
//
// Paste this into Scriptable ONCE and point your widgets at it. Each time it
// runs it downloads the latest widget code from the Focus repo's main branch,
// so widget updates reach the phone without copying files again.
//
// - Offline or GitHub down: it runs the last copy it downloaded.
// - A download that doesn't compile is ignored; the last good copy runs.
// - Your sign-in stays in the iOS Keychain, shared with the full script.

const CODE_URL = 'https://raw.githubusercontent.com/shinraxviii/focus-app/main/widget/focus-widget.js';

const fm = FileManager.local();
const cacheFile = fm.joinPath(fm.documentsDirectory(), 'focus-widget-latest.js');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function compile(code) {
  try {
    if (!code || !/async function main\(/.test(code)) return null;
    return new AsyncFunction(code);
  } catch (e) {
    return null; // syntax error: fall back to the cached copy
  }
}

let run = null;
try {
  const req = new Request(CODE_URL + '?t=' + Math.floor(Date.now() / 300000)); // new URL every 5 min
  req.timeoutInterval = 8;
  const code = await req.loadString();
  if (req.response && req.response.statusCode === 200) {
    run = compile(code);
    if (run) fm.writeString(cacheFile, code);
  }
} catch (e) {
  // offline: use the cache below
}
if (!run && fm.fileExists(cacheFile)) run = compile(fm.readString(cacheFile));

if (run) {
  await run();
} else {
  const w = new ListWidget();
  w.backgroundColor = new Color('#16161a');
  const t = w.addText('Focus widget: could not download its code yet. Check your connection and tap to retry.');
  t.font = Font.systemFont(12);
  t.textColor = new Color('#f2f2f5');
  if (config.runsInWidget) Script.setWidget(w); else await w.presentMedium();
  Script.complete();
}

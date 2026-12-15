# Focus iPhone widget

A Home Screen and Lock Screen widget for Focus, built with [Scriptable](https://scriptable.app).
One script shows any of three views, chosen per widget:

| Parameter  | Shows |
|------------|-------|
| `personal` | Personal to-dos (To Do section) in the Corazon digest's style: a one-line summary, then **Needs you** (overdue in red, due today in orange, numbered) and **Up next** (the rest, in your Focus order, dotted in the task's color), with due dates and sub-item progress |
| `work`     | Work to-dos, the same way |
| `corazon`  | The latest Corazon Butler digest, laid out like its Duet card: the four tiles (Needs you, Overdue, Good deals, LFTO close), then House and From your other agents rows with their status pills (Overdue red, Action orange, Good deal green, FYI gray). Small shows the tiles; medium the tiles and the most urgent row; large everything that fits. `morning-brief`, `card-hunter`, `lfto` also work |

## Setup (about 5 minutes)

1. Install **Scriptable** from the App Store (free).
2. Get the script onto the phone: open `widget/focus-widget.js` on GitHub, tap **Raw**, copy everything.
   In Scriptable tap **+**, paste, and rename the script to **Focus**.
3. Get your connector link: the one Claude uses, `https://focus-proxy.vercel.app/api/mcp?t=...`.
   It's in your Focus connector's settings in Claude, or in a desktop browser on Focus open the
   console and run `copy(window._fbClaudeLink())`.
4. In Scriptable, tap the **Focus** script to run it, then paste the link. The script tests the
   sign-in and says "Connected." The link is stored in the iPhone Keychain, not in the script.
5. Long-press the Home Screen > **+** > **Scriptable** > pick a size > **Add Widget**. Long-press it >
   **Edit Widget**: Script = **Focus**, When Interacting = **Open URL**, Parameter = `personal`.
   Repeat with `work` and `corazon`, or stack them in a Smart Stack.

Lock Screen widgets (rectangular and inline) work the same way.

## Automatic updates (recommended)

Instead of pasting `focus-widget.js`, paste `focus-widget-loader.js` into a
Scriptable script (for example "Focus Widget") and point your widgets at it.
Each time a widget refreshes, the loader downloads the latest
`widget/focus-widget.js` from this repo's `main` branch and runs it, so a
change merged to `main` reaches the phone on the next refresh, with no copying.
It keeps the last good copy for when the phone is offline, and ignores a
download that doesn't compile. Tapping the widget runs the same setup menu as
before. Sign-in is shared through the Keychain, so nothing needs to be redone.

## When it refreshes

Agent widgets (Morning Brief, Corazon Butler, Card Hunter, LFTO) ask iOS to
refresh 8 and 30 minutes after each Agents tab sync: 7:02, 9:02 AM, 12:02,
2:02, 3:02 and 6:02 PM Pacific. After the evening sync they rest until the
next morning. Personal and Work refresh every 15 minutes from 6 AM to 11 PM
and hourly overnight. iOS treats these times as "no sooner than", so a refresh
can come a little later. If the sync's schedule changes, update
`SYNC_TIMES_PT` at the top of `focus-widget.js`.

## How it works

- The script swaps the connector link's Firebase refresh token for a short-lived sign-in at
  `securetoken.googleapis.com`, then reads `users/{uid}/data/tasks` and `users/{uid}/data/agents`
  from the Firestore REST API. Your Firestore security rules still apply, and there's no server in between.
- iOS refreshes widgets on its own schedule, usually every 15 to 60 minutes. Corazon Butler's card
  changes when its scheduled sync writes to the Agents tab (about 4 times a day).
- If the phone is offline, the widget shows the last data it loaded, marked "Offline · as of ...".
- Tapping a task widget opens Focus (`FOCUS_URL` at the top of the script). Tapping the Corazon widget
  runs your "Open Duet" Shortcut, the same as the Agents tab's Open in Duet button.
- Run the script in Scriptable again any time to preview a widget, paste a new link, or sign out.

If you sign out of Focus everywhere or revoke the token, the widget says the link no longer works;
run the script and paste the new link.

## If a widget is blank or shows an error

1. Open Scriptable, tap the **Focus Widget** script, then **Run diagnostics**. It checks each step
   (saved link, Google sign-in, reading tasks and agents, drawing every view and size) and lists
   OK or FAIL for each. **Copy report** puts it on the clipboard to share. It never includes the link.
2. **Preview** (Personal, Work or Corazon Butler, then a size) draws the widget inside the app.
   If the preview looks right but the Home Screen widget stays blank, the script works and iOS
   isn't running it: remove the widget and add it again, open Scriptable once, or restart the phone.
3. Any error while the widget loads now shows as red text in the widget instead of a blank box.

Known issue, fixed: on iOS 26 the widget drew only while its Smart Stack was scrolling and went
blank once it settled. The cause was light/dark switching colors (`Color.dynamic`); the script now
uses fixed dark colors, and works in a Smart Stack. Don't reintroduce `Color.dynamic`.

## The Corazon Butler format the widget reads

The Agents tab sync turns Corazon Butler's card into this Markdown, which both the Focus Agents tab and the widget read:

```
<one plain sentence: how many things need you>

- **Needs you:** 3 · house items
- **Overdue:** =!1!= · pool invoice
- **Good deals:** ==1== · from card hunter
- **LFTO close:** $27.91 · ==+3.83%==

### House
- **Pool invoice** [Overdue]: Four Seasons, $350, was due Dec 8. No payment receipt yet.

### From your other agents
- **Card Hunter** [Good deal]: X-Men #1 CGC 4.5 at $6,235, 20% under recent sales.
```

`==x==` is green and `=!x!=` is red. Rows can have the status Overdue, Action, Good deal or FYI. Older posts (numbered items, plain bullets) still work.

## The Morning Brief format

Use the parameter `morning-brief`. The sync writes the brief (or the latest check-in that posted) in the same shape:

```
<the brief's summary sentence, without the greeting>

- **Needs you:** 1 · today
- **Urgent:** =!1!= · <a few words>          (plain "0 · none" when nothing is urgent)
- **New tasks:** ==1== · on your task page    (plain 0 when none)
- **Last check:** 6:26 AM · morning brief     (or "· nothing new" / "· 2 updates" for a check-in)

### Today
- **Call C Perez about the sprinkler valve** [Action]: one or two sentences.

### Also
- **Kitchen plumber** [New task]: Added to your task page from your Dec 14 ask.
```

Statuses: Urgent (red), Action (orange), New task (green), FYI (gray). A raw brief post also displays well:
the greeting is skipped, the summary line becomes the headline, the picks become rows, and Duet's
internal `Task:` lines are hidden.


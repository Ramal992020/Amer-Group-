# Project layout — where a change actually ships

> **Read this before editing anything.** This repo used to carry two copies of
> every source file: the real one under `src/`, and a leftover flat copy at the
> repository root. The root copies are **dead code** — they are not in the build
> and editing them has no effect on production.

## What the production build actually includes

```
index.html            → loads /src/main.tsx
src/main.tsx          → the only entry point
src/App.tsx           → the app
src/components/*.tsx  → UI
src/lib/*.ts          → sync, auth, walk-in engine, excel, backups
src/utils/cn.ts
src/index.css
public/               → icons + manifest + push-sw.js (copied verbatim)
```

`vite build` bundles from `index.html` only. `tsconfig.json` also limits
type-checking to `["src", "vite.config.ts"]`, so a broken root-level `.tsx`
file would not even fail `tsc --noEmit`.

The build output is a **single file** (`vite-plugin-singlefile`): `dist/index.html`
contains the whole app inlined.

## Verifying that a fix really reached production

1. `npm run build`
2. Grep the artifact for something only your change contains:

```bash
grep -o "visibilitychange" dist/index.html          # sync foreground listener
grep -o "updated_at=lt\." dist/index.html           # revision-guarded PATCH
grep -o "return=representation" dist/index.html     # PATCH result is verified
grep -o "postgres_changes" dist/index.html          # Realtime subscription
grep -o "الفرع الآخر" dist/index.html                # shared roster (org) sync
grep -o "يظهر في الفرعين SITE و RESTA" dist/index.html # «إضافة عضو جديد» subtitle
grep -o "Shifted ❌" dist/index.html                  # receipt line for a passed-over team
grep -o "كل تيم ليه شريط لون منفصل" dist/index.html  # colour-coded team cards
grep -o "تم حفظ الدورة وتثبيتها" dist/index.html       # toast after saving the turn order
grep -o "Perry ← Ahmed Sultan" dist/index.html        # six-team automatic cycle
grep -o "الحضور المجمع" dist/index.html           # combined SITE+RESTA attendance file
grep -c 'rest/v1/`' dist/index.html                 # must be 0 — the /rest/v1/ root
                                                    # check is what killed sync
```

## Attendance screen — one visible card per team

The «الحضور» tab must never show two teams as one continuous list of names.
Every manager team is rendered by `AttendanceBoard` as its own card:

* a **solid colour band** (`TEAM_THEMES` + `teamThemeAt` in
  `src/components/AttendanceBoard.tsx`) carrying the team's running number
  (`01`, `02`, …), `تيم <manager>`, the Arabic name, the head name, the
  manager's mobile and `x/y حاضر`;
* a 2px border in the same colour and a neutral body holding that team's
  person cards.

The colour is derived from the team's position in the full roster
(`managers.findIndex`), **not** from the filtered/searched list, so a team keeps
its identity while searching and when someone is absent. `TEAM_THEMES` cycles
eight complete literal class sets (brand, sky, emerald, violet, orange, teal,
rose, indigo) — keep them as literals so Tailwind emits them. Both layouts
(«طولي» rows and «عرضي» grid) render inside the same team card; the toggle may
change the arrangement of names but must not merge two teams. The line
«كل تيم ليه شريط لون منفصل» under the intro is the build marker for this.

## Attendance Excel («تحميل Excel الحضور»)

The workbook is built by `createAttendanceWorkbook()` in
`src/lib/attendanceExcel.ts` and must stay readable on a phone in the morning:

* Layout is the team's template, **six columns, no extra columns**:
  `sales | Director | Head | Shift time | time in | Mobile Number`
  with a merged navy `Sales Team` title row (#172943), a red header row
  (#C00000), then a 39-row canvas.
* **Every cell is bold.** Attendees come first, followed by one blank row
  and absent roster members with their director, head, shift and phone details.
  Absent rows show `لم يحضر` in `time in`; only their name cell is red
  (#FF0000), with all other data cells white. Missing attendance counts as
  absence, but attendance in either branch wins when merging the two branches.
* **One font size for the whole sheet: Arial 20** (`FONT_SIZE` in
  `attendanceExcel.ts`) — the title row, the red header row and every data row
  carry the same size, so a name is readable without zooming. Excel sizes fonts
  in points; 20 pt is what the font box shows (≈ 27 px on screen — a literal 20
  px would be `FONT_SIZE = 15`).
* **Rows and columns are AutoFitted to that text** by `autoFitColumns()` /
  `autoFitRows()`: a column's width is measured from its widest cell using
  Arial's own glyph advances (`textWidthPx()`, with a fallback for Arabic) and
  converted to Excel's width unit (`wch = (px − 5) / 7`), and every row is one
  fitted line high (`hpt ≈ 1.3 × the font size` → 26 pt at size 20). No
  hard-coded column widths are left, so a longer name simply widens its column.
  The merged `Sales Team` title is excluded from the measurement — it rides all
  six columns and must not stretch column A.
* **Manager numbers live in the normal `Mobile Number` column**, on the
  manager's own attendance row — exactly like a sales number, so nothing about
  the sheet layout changes. They are edited from «الهيكل»: the manager appears
  in his team's roster chips (badge «مدير») with the same pencil as a sales
  person (name + number + shift), and the pencil next to the team name can set
  the number too. `ManagerTeam.phone` mirrors the number so it rides the shared
  roster (SITE ⇄ RESTA) and `mobileFor()` falls back to it for older rows.
* **One combined file for BOTH branches.** «تحميل Excel الحضور» merges the
  attendance of SITE and RESTA into ONE sheet, downloadable from either branch:
  `attendanceRowsFor()` builds one branch's full roster rows and
  `mergeAttendanceRows()` (both in `src/lib/attendanceExcel.ts`) keeps **one
  row per person**. On the attendance screen the manager selects SITE or RESTA
  before tapping a person; the app writes that person to the selected account
  and clears their attendance from the other account, then shows a short
  confirmation if the selected branch is the other one. The other branch's
  attendance is read from its cloud row (`pullRemote(otherWorkspace(account))`)
  and falls back to that branch's local mirror (`loadPersisted(other)`) when
  offline. The first-check-in rule is retained only to de-duplicate any legacy
  rows that were recorded in both branches before this flow; no column marks
  the branch, so the template stays six columns.

Grepping the build for `Manager Number` must return **0** and `BFBFBF` must be
absent from the sheet styling.

### Managers who are not printed in the attendance table

Some managers stay on the shared org chart — they keep their team, their
history, their mobile number in «الهيكل» and their attendance data — but their
own names must **not** appear in the attendance table (screen or Excel):

| Person | accepted spellings (matched, not printed) |
| --- | --- |
| Dina Abdo | `Dina Abdo`, `Dina Abdou`, `دينا عبده` … |
| Ahmed Sultan | `Ahmed Sultan`, `Ahmed Soltan`, `أحمد سلطان` |
| Hany Elshenawy | `Hany Elshenawy`, `Hany El Shenawy`, `هاني الشناوي` |
| Moataz Mandoh | `Moataz Mandoh`, `Moataz Mandouh`, `معتز مندوه` |

The list is `HIDDEN_FROM_ATTENDANCE` in `src/lib/attendanceVisibility.ts`, and
matching goes through `normalizeAttendanceName()` — case, spacing, hyphens,
dots, Arabic diacritics and the Arabic letter variants (`أ إ آ` → `ا`,
`ى` → `ي`, `ة` → `ه`) are all ignored. The filter is applied wherever an
attendance table is produced, so no path can leak one of those names:

* `attendanceRowsFor()` — one branch's rows (used by the screen export),
* `mergeAttendanceRows()` — the combined SITE + RESTA file,
* `createAttendanceWorkbook()` — the last gate before the `.xlsx` is written,
* `AttendanceBoard` renders `visibleAttendanceSales(sales)` instead of the raw
  roster, so a hidden manager gets no card; a team left with no visible member
  disappears, while a hidden manager who still has real sales keeps their team
  card and their names (hiding them would drop people who do attend).

Deleting those managers from «الهيكل» instead would throw away their team,
their history and their rotation slot — that is why this is a filter, not a
deletion. Their data, their phone number and their own attendance stay intact.

### Disabling / re-enabling members from «الهيكل»

Any person (sales member or manager), whole manager team, or Head group can be
temporarily disabled (`disabled: true`) and re-enabled (`disabled: false`) from
«الهيكل» (`ManageOrgPanel` → `setSalesPersonDisabled` / `setManagerDisabled` /
`setHeadDisabled` in `src/lib/org.ts`) without deleting their ID, mobile number,
shift time, team slot, or served history:

* `disabled: true` — hidden and inactive everywhere outside «الهيكل» across both
  SITE and RESTA (`activeOrg()`, `AttendanceBoard`, `attendanceRowsFor()` /
  `mergeAttendanceRows()` / `createAttendanceWorkbook()`, `computeTurnPlan()` /
  `computeNextTurn()` / `predictFullRound()`, `CurrentTurn`, `ClientExcelBuilder`,
  and the «الترتيب» tab), with any active check-in cleared automatically via
  `clearSalesAttendance()`.
* `disabled: false` — explicitly re-enabled from «الهيكل»: visible in Attendance
  and Excel (`isHiddenFromAttendance()` returns `false`, overriding
  `HIDDEN_FROM_ATTENDANCE`) with full app permissions restored immediately.
* `disabled: undefined` — untouched built-in default: active everywhere while
  `isHiddenFromAttendance()` falls back to `HIDDEN_FROM_ATTENDANCE`.

### The Director column

`directorFor(managerName, headFallback, managerId)` in `attendanceExcel.ts`
resolves, in this order:

1. `DIRECTOR_RULES` — name rules that override the Head above the manager.
   **Sayed Naser reports to Ahmed Fawzy**, so every row of his team prints
   `Ahmed Fawzy` in `Director` (matches `sayed nas…` and `سيد ناصر`, whatever
   id/head the team has — ids added from «الهيكل» are generated, not built-in).
   **Zeina Hosny's director is Hany Elshenawy**, so every row of her team prints
   `Hany Elshenawy` (matches `zeina hos…` / `hany el shen…` and the Arabic
   spellings, so the rule holds whether «الهيكل» stored the team under the
   display name «Zeina Hosny» or under «Hany Elshenawy»);
2. the built-in team id (`DIRECTORS`, e.g. `ahmed` → Sayed Magdy);
3. a known manager name (`DIRECTORS_BY_NAME`);
4. the Head's name (the old fallback).

Name lookups use `normalizeAttendanceName()`, so case, spacing and the Arabic
letter variants never break a director.

## Rotation model — team turns, manual sales choice

SITE and RESTA both rotate by **team (manager)**, never by a preselected person:

* `computeTurnPlan()` (in `src/lib/walkin.ts`) returns the whole picture of the
  turn, with attendance handled separately from the cycle:
  * `onTurn` — the team the cycle points at, **regardless of attendance**. A
    carried-over team (`carryOver.managerId`, not served today) is on turn even
    when it is absent; otherwise the turn continues after the most recently
    served team. So «الدور الحالي» always shows a team, even when nobody has
    checked in.
  * `serving` — the first team from `onTurn` (inclusive) with an available
    member, or `null` when nobody is available anywhere.
  * `shiftedTeams` — the teams between `onTurn` and `serving` that have nobody
    free, each with a reason: `absent`, `busy`, or `allAbsent` (nobody in the
    whole cycle checked in).
  `computeNextTeam()` is kept and returns only `serving`, so older callers and
  tests behave as before. The cycle order itself never moves: a passed-over team
  is simply not served this round, and the cursor moves past the served team.
* When `serving !== onTurn` the UI shows the amber notice «محدش حضر منه — المقابلة
  بالتيم التالي», and the «ابدأ المقابلة» button starts with the serving team.
  The modal receives `team` (= serving) plus `shiftedTeams`. The confirmed
  assignment records them as `Assignment.shiftedTeams`.
* The cycle order itself is a **setting chosen in the app** («طريقة ترتيب
  الأدوار» in the «الترتيب» tab), not a code constant:
  `TeamCycleSettings` is either `auto` (the built-in `AUTOMATIC_TEAM_ORDER`,
  the historical behavior) or `custom` (an explicit manager-ID order, so a
  newly joined manager can be added to the rotation without touching the
  source). The settings live on the **shared org chart** (`OrgChart.cycle`),
  so SITE and RESTA always rotate with the same order; the branch snapshots
  carry a copy as `PersistedWalkin.teamCycle` (read back by `hydrate`).
* The automatic cycle is exactly six teams, in this order:
  **Ahmed Yossry → Youssef Shehata → Rewaida → Hany Elshenawy → Perry →
  Ahmed Sultan's team → back to Ahmed Yossry.** The last slot is ONE team under
  two names: the team whose card reads «تيم Ahmed Sultan» (manager Ahmed Sultan,
  head Mohamed Ramadan) and whose sales includes **Hala Elfar**. The slot carries
  `aliases: ['Hala Elfar']`, so it resolves to that team whichever of the two
  names the roster was saved under — team named Ahmed Sultan with Hala as a
  member, or the older team named Hala with Sultan as a member.
  `teamForAutomaticSlot()` scores every candidate team instead of taking the
  first name match: own id (6) → own name held by a **member** (5) → own name on
  the team (4) → alias id (3) → alias held by a member (2) → alias on the team
  (1). So a leftover team that merely carries a name can never steal the slot
  from the team the person is actually in, and a generated `custom-…` id can
  never keep a team out of the cycle.
* Gannah Elmalah's team left the rotation: it stays in the org chart
  (attendance, history, phone numbers) but is never `Next` and never takes a
  turn.
* The sales who sits with the client is **chosen manually** from that team
  (`availableTeamMembers()` only orders the picker by fairness). Nothing in the
  engine may propose a sales name — `ComputedTurn.salesId` stays `''` for these
  workspaces and `computeNextTurn`/`predictFullRound` delegate to the team path.
* The «الترتيب» tab renders `teamRoundFrom()` — managers, one row each, with
  their roster and the arrow buttons. `teamRoundFrom()` is **exactly** the cycle
  the engine rotates with (`teamOrderFrom`), only rotated so the team on turn is
  #1: there is no second, per-device order any more. An arrow press saves the
  visible order as the shared custom cycle (`swapInCustomOrder` →
  `updateCycleSettings` → `OrgChart.cycle`), so what the tab shows at #1 and the
  team «الرئيسية» announces are always the same team, and a re-order made on one
  phone is what the other branch rotates with too. (Before this, the arrows wrote
  a local, display-only `manualOrder`: the turn order looked changed while the
  engine kept announcing a different team.) `resetOrder()` / «ترتيب تلقائي» puts
  the cycle back to `auto`.
* Two rows of that list are anchors, because moving them would change the TURN
  instead of the order: #1 (the team on turn) and the team that served last
  (the engine always resumes *after* it — `lastServedManagerId`). Their arrows
  are disabled and `moveInOrder()` refuses those moves.
* «الدور من هنا» (the small ▶ button on a row) is the only way to change who is
  on turn, and it **never touches the order**: it stores `PinnedTurn`
  (`turnPinFor()` → `PersistedWalkin.pinnedTurn`, per branch like attendance)
  and `computeTurnPlan` puts that team on turn (`TurnPlan.onTurnPinned`). Once
  the pinned team has served, the pin is released (`confirmWith`) and the
  rotation simply continues with the NEXT team of the same cycle — press ▶ on
  Hany Elshenawy and the built-in order gives Perry, then Ahmed Sultan, then
  Ahmed Yossry, … exactly as if the day had reached Hany normally. The pin
  overrides the carried turn and the "already served today" rule (the manager
  asked for it explicitly), it is ignored when the team is not in the cycle,
  and it is cleared by «بدء يوم جديد» (a still-pending pinned team is carried to
  the new day instead) and by «إلغاء التثبيت» on the tab / «الرئيسية».
  A pinned team with nobody present is still shown as the team on turn, and the
  client goes to the next team with somebody free (`shiftedTeams`).
* The order tab is rotated by `turnPlan.onTurn` (not by the serving team), so a
  pinned turn is row #1 there as well, matching «الرئيسية» word for word.
* The copy text is built by `receiptText()` (`src/lib/walkin.ts`), which
  `DoneReceipt` also displays:
  * normal visit: `Walk in (Site) Done ✅ / Sales : X Done✅ / Manager : … / Head : … / Next : …`
  * visit with passed-over teams (exact, one line per team):
    `Walk in (Site) / <team> Shifted ❌ / <sales> ✅ / Manager : … / Head : … / Next : …`
  `Next` is **always the successor team in the cycle** (`successorTeam`), even if
  that team has nobody present — it is not the serving team. For display only,
  Hany Elshenawy, Ahmed Sultan and Dina Abdo are shown as Zeina Hosny, Hala
  Elfar and Ganna Elmalah respectively, both on the home card and in `Next`.
  This does not change team selection or the roster. The spelling `Shifted ❌`
  is fixed on purpose.
* Visit type is **Site or Resta only** (no «Walk in» option in the modal). The
  default is the branch you are signed into (RESTA → `resta`, otherwise `site`)
  and it is restored after every confirmed client. `walkin` remains only as the
  legacy value stored in old history rows.
* A carry-over is consumed when its team is served (`managerId` match in
  `confirmWith`), so a served team is never pinned again.

## One roster for both branches — SITE ⇄ RESTA

The org chart (Heads + manager teams + sales roster) is **shared by the two
branches**, while attendance, history and carry-over stay **per branch**. The
team order («الترتيب» arrows) is part of that shared chart as well (`cycle`), so
both branches — and every device — rotate with the same order. A manager/Head/sales added or renamed in SITE must therefore
show up in RESTA (and the other way round) without either branch losing a day:

* The roster is published to its own row in the same table:
  `walkin_state.account = 'ORG'` (`SHARED_ORG_ACCOUNT` in `src/lib/sync.ts`).
  The two per-branch rows (`SITE`, `RESTA`) keep only their own day.
* `hydrateOrgChart` / `OrgChart` (`src/lib/walkin.ts`) is the normal form of
  that row; `applyOrgChart` (`src/lib/org.ts`) merges it into a branch:
  renames run through the rename helpers first (so this branch's `history`,
  `carryOver` and receipts print the new name), then the chart's lists become
  the roster. **Ids never change**, so attendance, counters and the fixed team
  cycle keep pointing at the same people. A member added elsewhere simply
  starts as «لم يحضر» here.
* `orgRevision` (in the branch payload, `PersistedWalkin.orgRevision`) is the
  revision of the shared chart a device already has. A branch row whose roster
  is older than that is **not** allowed to overwrite the local one — the row is
  marked dirty and republished with today's roster instead. Without this, a
  stale attendance push from one device could silently undo a rename made in
  the other branch.
* The same guard covers a **same-revision** row while this device has an
  unpublished edit (`orgDirtyRef`, e.g. a turn-order choice not yet pushed):
  `canAdoptRemoteOrg(incoming, local, localDirty)` adopts only when
  `incoming > local`, or `incoming === local && !localDirty`. Otherwise the local
  roster is kept and republished. Before this, the same-revision copy reset a
  custom turn order back to «تلقائي». Saving the order shows the toast «تم حفظ
  الدورة وتثبيتها».
* `mirrorOrgChart` copies the roster into the *other* branch's local bucket on
  the same device, so switching branch shows the new names instantly (and even
  offline). It never downgrades a bucket that already holds a fresher chart.
* **Renames and deletions of built-ins must survive hydration.** `mergeById`
  lets the SAVED copy win for the same id — otherwise every rename of a
  built-in person reverted on the next reload / cloud round-trip — and
  `removedIds` (also part of the shared chart) keeps a deleted member from
  coming back from the built-in defaults. New built-ins added in code are still
  appended.
* Sync cadence: the roster row is polled every 20s (60s when hidden) instead of
  every 4s, plus Realtime (`walkin_state` `account=eq.ORG`) and a pull when the
  app returns to the foreground. `reconcileSharedOrg()` runs on every connect:
  pending local edit → push, otherwise the fresher chart wins. When the row is
  missing (first run after this feature) it is seeded from **both** branches —
  `mergeOrgCharts` unions the two rosters so a member that only exists in one
  of them is not dropped.

## «تبديل الفرع» — one tap, from the dashboard

SITE and RESTA keep separate days (attendance, history, carry-over) on separate
cloud rows, so switching branch is not a re-login: it remounts the app on the
other workspace and pulls that row.

* Dashboard quick actions are three cards — **تبديل الفرع · تسجيل الحضور ·
  السجل** — «إسناد عميل» is **not** one of them any more (the client is assigned
  from «الدور الحالي» / the bottom bar عيّن عميل). The first card is two red
  arrows (`ArrowLeftRight`, `text-brand-600`) with «تبديل الفرع» underneath,
  plus the branch it opens (`SITE` / `RESTA`) in small type.
* `switchBranchNow()` has **no confirmation dialog**: one tap switches. It only
  fires an unsent-edit upload in the background (`flushPush`, not awaited) and
  then calls `onSwitchBranch` in `App` (`saveWorkspace` + `setWorkspace`, so
  `<WalkInApp key={workspace}>` remounts on the other branch). Nothing can be
  lost by the switch: each branch's board is already persisted in its own
  bucket, with its own revision, before the remount.
* The account badge in the header is the same button (always visible, not only
  on `sm+`), so the switch is also reachable from any tab without opening the
  drawer.
* The drawer keeps the full workspace chooser (`onSwitchWorkspace`) next to
  «يوم جديد» / خروج.

## «الهيكل» tab order

Top → bottom, and it is deliberate:

1. **إضافة عضو جديد** (`AddMemberPanel`) — first card.
2. **الهيكل الحالي** (`ManageOrgPanel`) — rename/delete in place.
3. النسخ الاحتياطي والاستعادة (`BackupPanel`) then المزامنة بين الأجهزة
   (`SyncCard`) under a small divider — the maintenance cards belong at the
   bottom of the tab, not above the daily work.

## Renaming members — edit in place, never delete + re-add

Heads, managers and sales are renamed from «إدارة الفريق» (the pencil next to
any name) through `src/lib/org.ts`:

* `renameHead` / `renameManager` / `renameSalesPerson` rewrite **only names**.
  The `id` never changes, so `salesState` (attendance, check-in order, walk
  counts), the fixed team cycle, the manual «الترتيب» order and every
  already-served turn keep pointing at the same person.
* History stores name copies (`managerName`, `headName`, `salesName`,
  `originalSalesName`), and `carryOver` stores them too — every one of them is
  updated, otherwise the leaderboard/recap/receipt would keep printing the old
  name.
* A manager is both a team and an attendance row (`${managerId}-self`, or the
  manager id itself for the built-in people): renaming a manager updates the
  team record and his own row, so the «مدير» chip never drifts from the team
  name. Never leave those two out of sync.
* Arabic labels follow the same rule: `undefined` keeps the stored `ar`,
  a cleared field falls back to the Latin name (rotation reasons print it).

## Sync layer — things that must stay true

* **Never call `GET /rest/v1/` (the PostgREST OpenAPI root) with the publishable
  key.** Supabase answers `401 Secret API key required` for `sb_publishable_…`
  keys. The old connection test did exactly that, so every device concluded
  «المفتاح غير صحيح» and sync never started in production (the `walkin_state`
  table stayed empty). Credentials are verified against the table itself.
* **Revision stamps use the server clock** (`syncNow()` in `src/lib/sync.ts`,
  learned from the `Date` response header). Comparing `Date.now()` from two
  different devices made the slower device lose its own edits.
* A guarded `PATCH` that matches zero rows is reported as `'stale'`, never as
  `'written'` (`Prefer: return=representation`).
* Polling is the source of truth; Realtime (`subscribeRemote`) only makes it
  instant when the table is in the `supabase_realtime` publication.

### A device that just opens the app must never outrank the cloud row

`src/lib/syncRevision.ts` (`decideSync`) is the only place that decides who wins
between this device's board and the row. The rules, and the bug they replaced:

* **A revision is only ever confirmed by the cloud** — it comes from a row that
  was read, or from a write the server accepted. It is never bumped because the
  screen re-rendered. The old save effect stamped `max(syncNow(), rev + 1)` on
  *every* render, including the first one after a reload and the built-in roster
  merge that ran on mount. So a phone that merely opened the app while holding
  yesterday's board appeared to be the newest writer, uploaded it, and every
  other device pulled it. That is how «فتحت من جهاز تاني فجهازي هو اللي اتغير»
  happened, and why a tap or «بدء يوم جديد» on the *other* device was ignored
  (its revision never beat the invented one until the tab was reloaded).
* **Local edits are stamped when they are made** (`nextLocalRevision`, on the
  server clock) and uploaded with that stamp. `pushRemote` compares it with the
  row (`updated_at=lt.`), so an upload that carries a board older than the row
  is answered `stale` and the row is kept — the guard actually works now that
  the stamp is the edit's, not the upload's.
* **`mode: 'connect'`** (boot and every reconnect): no pending edit ⇒ the row is
  adopted, *always*. A device with nothing new by definition has a copy of some
  older state, whatever its stored stamp says. A pending edit (offline work, a
  failed upload) only wins while it is newer than the row.
* **`mode: 'poll'`** (the 4s read): a strictly newer row is adopted; a pending
  edit is pushed; an equal revision is a no-op.
* The save effect also skips the upload when the board is byte-identical to what
  it already saved (`lastSavedStateRef`), so adopting a row — or a roster
  republish — cannot create an endless "everyone pushes the same row" loop.
* An edit that could not be uploaded is stamped in localStorage
  (`PersistedWalkin.localPendingStamp`, stripped from every payload we send), so
  a reload still resumes it instead of silently dropping the day.
* The built-in roster merge is `hydrate()`'s job (already applied by
  `loadPersisted()`); it must not be repeated in a mount effect, which would
  look like an edit and re-stamp the board right after a reload.

* **«ارفع بيانات هذا الجهاز كمرجع»** (`SyncCard`, in «الهيكل» under the sync
  card) is the one deliberate exception to the guard: it publishes the board on
  screen *over* a newer row (`referenceStamp()` in `syncRevision.ts` stamps
  strictly above both revisions), asks for confirmation first, and touches only
  this branch's row — the shared roster is unchanged. Every other device adopts
  it on its next poll with no action required. Use it to repair a row that
  drifted (or a day overwritten before this fix); the normal save/restore flow
  does not need it.

* **Sync never pops a toast.** Adopting the shared row (on boot, on a poll, or
  after a `stale` upload) happens silently — the board simply follows the other
  devices; the old «تم تحديث البيانات من جهاز آخر على نفس الحساب» banner fired
  on every such poll and covered the dashboard on the phone. The only sync
  messages left are the explicit ones (connect success/failure, «ارفع بيانات
  هذا الجهاز كمرجع», and «تم تحديث الهيكل من الفرع الآخر» when the shared
  *roster* actually changed names/members).

Markers for this fix in `dist/index.html`: `localPendingStamp` (14×),
`ارفع بيانات هذا الجهاز كمرجع` (1×), and `تم تحديث البيانات من جهاز آخر` must
appear **0** times (the banner above is gone).

If the marker is missing, the change was made in a file the build never reads.

## تذكيرات الميل — 11:55 AM و 6:55 PM

`src/lib/reminders.ts` + `src/components/ReminderCenter.tsx` add two daily
reminders in the **device's local time**:

| الميعاد | التذكير |
| --- | --- |
| `11:55 AM` | «ابعت ميل شيت الحضور» |
| `06:55 PM` | «ابعت ميل الـ Walk in اليومي» |

* `ReminderProvider` is mounted **once** inside `<ToastProvider>` in `App.tsx`,
  so there is one scheduler. The header bell (`ReminderBell`, `md+` only so the
  phone header does not overflow) and the «الهيكل» card (`ReminderSettingsCard`,
  placed after `ManageOrgPanel`) only read the same context.
* When a reminder fires the user gets **all** of: an in-app alert card
  (`role="alertdialog"`, «تم» / «بعد 5 دقايق» / replay-sound), a Web Audio chime,
  an Arabic `speechSynthesis` line, and — when permission is granted — a system
  `Notification` (`tag: amer-<id>`, `requireInteraction`).
* **One fire per reminder per local day** (`fired[id] = YYYY-MM-DD` in
  `localStorage`). A snooze clears the fired mark and sets `snoozeUntil`.
  A `firedKeyRef` guard keeps React StrictMode's double effect from firing twice.
* The scheduler ticks every 15s and also on `visibilitychange`/`focus` (exposed
  tabs are throttled by Chrome). A reminder may still fire up to
  `REMINDER_GRACE_MINUTES` (20) late, so a tab opened at 12:05 still shows the
  11:55 reminder; after that it is skipped instead of popping up hours later.
* Audio needs a user gesture: the provider listens for the first
  `pointerdown`/`keydown` anywhere and creates/resumes the `AudioContext`
  (`unlockReminderAudio`), which is why the chime can play later while the user
  is on another tab.
* Settings and the fired/snoozed log live in `localStorage`
  (`amer_reminder_settings_v1`, `amer_reminder_log_v1`) — per device, shared by
  SITE and RESTA because the email times are the same for both branches.
* The reminder cannot fire when the app is fully closed: the page must be open
  (a browser tab or the installed PWA). The settings modal says so explicitly.
  Do **not** add a service worker for this — the app deliberately unregisters
  every worker in `index.html`.

Pure scheduling helpers (`dueReminders`, `markReminderFired`, `snoozeReminder`,
`nextReminder`, `clockLabel`, `describeGap`, `localDateKey`) are covered by
`src/lib/reminders.test.ts`. Build markers: `تذكيرات الميل` and
`amer_reminder_settings_v1` must appear in `dist/index.html`.

### Web Push — the reminders keep working with the app closed

Full setup/ops details: `docs/PUSH_SETUP.md`.

```
settings modal «إشعارات Web Push» → enablePush()
  → /push-sw.js (push-only worker: no fetch, no cache)
  → push_subscriptions row (user + endpoint + timezone + switches)
pg_cron (every minute) → edge function push-reminders
  → local 11:55 / 18:55 in the subscriber's timezone
  → claim_push_slot (one send per day) → web-push encrypt + VAPID → push service
```

* **Do not** turn `/push-sw.js` into an app-shell worker. It has no fetch
  handler and no cache; `index.html`'s purge script keeps exactly this worker
  and removes every other registration/cache. That is what preserves the
  "never serve a stale build" rule while enabling push.
* The client files: `src/lib/pushUtils.ts` (pure helpers + VAPID **public**
  key, tested in `pushUtils.test.ts`) and `src/lib/push.ts` (SW registration,
  `PushManager`, Supabase RPCs, test push). The private VAPID key and the cron
  secret live only in Supabase secrets/vault.
* The push path and the in-app path are independent. Enabling Web Push turns
  the *local* `systemNotifications` switch off to avoid two OS notifications
  at 11:55; the in-app card + chime stay.
* The settings modal shows the three states: unsupported / insecure (no
  HTTPS) / enabled, plus «جرّب إشعار Web Push» (edge function with the user's
  JWT, sends to that user's devices only).
* Server side lives outside the Vite bundle:
  `supabase/functions/push-reminders/index.ts` (deployed, `verify_jwt: false`,
  guarded by `x-cron-secret` / user JWT). Database objects:
  `push_subscriptions`, `register_push_subscription`, `update_push_subscription`,
  `claim_push_slot`, `release_push_slot`; cron jobs `amer-push-reminders`
  (every minute) and `amer-push-cleanup` (daily).
* iPhone: iOS 16.4+ **and** the PWA added to the Home Screen — surface this in
  the settings copy rather than silently failing.
* Build markers: `push-sw.js` and `register_push_subscription` in
  `dist/index.html`, and `dist/push-sw.js` must exist (copied from `public/`).

## Consequence

The stale root-level duplicates (`App.tsx`, `sync.ts`, `walkin.ts`, `auth.ts`,
`excel.ts`, `backups.ts`, `supabase.ts`, `ui.tsx`, `cn.ts` and the component
copies) have been removed so that a future fix cannot be written into a file
that never ships. If you ever need a file at the root again, it must be added to
`index.html`/`tsconfig.json`/an import — otherwise it is dead weight.

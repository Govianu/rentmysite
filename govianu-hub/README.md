# Govianu Hub

The central team dashboard for **RentMySite** and **PartnerMyBusiness**:

- **Home**: two tiles. Each opens that business's dashboard (Overview · Inbox · Leads · Calls · Team · Campaign), and there's a link to the existing site admin.
- **Every WhatsApp message and call on the MyOperator number (810)** comes in through MyOperator Webhooks v2. Each one is filed under the lead and credited to the employee who handled it.
- **Inbox**: customers waiting for a human. The assigned employee is alerted at once (Hub 🔔, WhatsApp, desktop notification), reminded every 15 minutes, and admins are alerted at 30 minutes.
- **AI** replies to the customer within about 20 seconds while staff are busy, and flags qualified leads.
- **Team**: per employee, the numbers below, plus a full activity timeline.
  - leads assigned and not yet contacted
  - people contacted
  - calls out and in, connected, talk time, missed calls on their leads
  - recordings
  - WhatsApp messages sent and chats replied to, average reply time
  - customers waiting now
  - qualified and signed
- **Campaign**: imports the RentMySite sheet (CSV, Google Sheet, or the website's own sign-ups with emails). Sends an approved WhatsApp template from 810 plus an email, within a daily cap and sending hours.

## How "who did what" is decided

| Action | Credited to |
|---|---|
| WhatsApp reply typed in the Hub | the signed-in employee |
| WhatsApp reply typed in MyOperator's chat panel | the MyOperator user (`message_by`), linked to the employee |
| Call (in or out) via MyOperator | the agent in MyOperator's `call.summary` (auto-linked when the MyOperator user's email = the employee's @govianu.com email) |
| Campaign / AI messages | "Campaign" / "AI assistant" |

MyOperator users who aren't linked yet show up under **Team → MyOperator users not linked**. Link them once, and everything they did earlier is credited to them as well.

## Run locally

```bash
npm install
cp .env.example .env      # fill in values (see comments)
npm run dev               # http://localhost:4100
npm run simulate          # replays MyOperator sample webhooks (WhatsApp in, panel reply, calls)
```

With `MYOP_DRY_RUN=true`, nothing is sent to MyOperator. Without SMTP, the sign-in code is shown on screen (local only).

## How the websites use it

The team works in each website's own dashboard: **rentmysite.ai/admin.html → WhatsApp & Calls** and **partnermybusiness.ai/admin.html → WhatsApp & Calls**. Each site's `routes/hub.js` forwards the signed-in team member's requests to this Hub on `127.0.0.1:4100`, always for that site's brand. The shared secret `HUB_API_KEY` never reaches the browser. The Hub's own page (port 4100) is only for setup and the two tiles.

**Who sees what:**
- **Shared dashboard (everyone):** all leads, chats, calls and recordings.
  - The first team member who calls or WhatsApps a lead is stamped on it as **Contacted by X** (with time and how). Later contacts show as **Last contact by Y**.
  - The lead moves to the *contacted* stage on its own, and every action is kept in the activity log under that person's name.
  - Each person sees their own numbers on the Team tab.
- **Admin view:** entering the site's `ADMIN_VIEW_CODE` in the box at the top of WhatsApp & Calls opens it for 12 hours. It shows every employee's numbers and full timelines, and allows reassigning leads, imports and the campaign. The code is checked only on the website server, with 5 tries per 15 minutes.

## Deploy on the VPS (94.136.188.14)

This folder lives inside the rentmysite repo, so `git pull` in the rentmysite folder brings it along.

1. Start the Hub (first time):
   ```sh
   cd /backup/nodejsfiles/rentmysite/govianu-hub      # wherever the rentmysite repo is checked out
   npm ci --omit=dev
   cp .env.example .env && nano .env
   #   JWT_SECRET, ADMIN_EMAILS, MYOP_COMPANY_ID, MYOP_API_KEY, MYOP_WEBHOOK_TOKEN, HUB_API_KEY (random, long)
   #   MYOP_DRY_RUN=false   SMTP_*   ANTHROPIC_API_KEY   MYOP_CALL_TOKEN (recordings)
   #   RMS_DATA_FILE / PMB_DATA_FILE = the two sites' data/app-data.json (their DATA_DIR on the VPS)
   pm2 start ecosystem.config.js && pm2 save
   ```
   Later updates: `cd …/rentmysite && git pull && cd govianu-hub && npm ci --omit=dev && pm2 restart govianu-hub`.
2. In **both** sites' `.env`: `HUB_URL=http://127.0.0.1:4100` and `HUB_API_KEY=<the same value as in the Hub .env>`, then `pm2 restart rentmysite partnermybusiness`.
3. Public HTTPS address for MyOperator's webhooks. `govianu.com` is the live company website, so use **hub.govianu.com**, or `govianu.com/hub` with `BASE_PATH=/hub`:
   - DNS: **A record** `hub` → `94.136.188.14`.
   - Web server: use `deploy/nginx-hub.conf.example` (or the Apache equivalent: a ProxyPass to `127.0.0.1:4100`), then `certbot --nginx -d hub.govianu.com`. MyOperator only calls **https** webhooks.
4. MyOperator → APIs & Webhooks → **Webhooks v2 → Add new**. Don't edit the existing one: it feeds MyOperator's own integration.
   - URL: `https://hub.govianu.com/api/webhooks/myoperator`
   - Additional header: `X-Webhook-Token` = the `MYOP_WEBHOOK_TOKEN` from `.env`
   - Events: **Call events** (call.end, call.summary, disposition) and **WhatsApp events** (all)
5. Each team member opens **WhatsApp & Calls** in the site dashboard once, which adds them to the Hub. Then they enter their WhatsApp number on the Hub profile, so alerts reach them.
6. Send one WhatsApp message to 810 from any phone. The Hub learns the WhatsApp `phone_number_id` from it, and Settings shows it. Then use **Campaign → Send test to this number** before queueing real leads.
7. **Several MyOperator accounts:** add the same webhook (step 4) in every account, and list the numbers in `.env`: `MYOP_LINES=918047136491:govianu:<calling token>,91XXXXXXXXXX:rentmysite:<token>,91XXXXXXXXXX:pmb:<token>`. Each call is labelled by its number: `rentmysite` / `pmb` calls show in that website's dashboard only; every call shows on the employee dashboard for the Sales person on it. Recordings use that account's token. A number not in the list is logged as `[call] MyOperator line not in MYOP_LINES: …`.
8. For call recordings: MyOperator → Developer API → **Calling APIs** → copy the token into `MYOP_CALL_TOKEN`, then restart the hub (`pm2 restart govianu-hub`).

## WhatsApp rules (Meta)

- The first message to someone who hasn't written in the last 24 hours must be an **approved template**. The campaign and the "closed window" reply box only offer templates.
- Staff alerts sent as WhatsApp need either an approved utility template (set it in Settings → Reminders) or the employee having messaged 810 within 24 hours. Alerts always appear in the Hub 🔔 regardless.

## Files

- `lib/engine.js`: webhook processing, attribution, AI, reminders, campaign
- `lib/myop.js`: MyOperator API (send message/template, templates, recordings)
- `lib/metrics.js`: overview and per-employee numbers
- `lib/leads.js`: imports, assignment, DND/skip rules
- `public/index.html`: the dashboard
- `data/hub-data.json`: all data (back it up; keep one PM2 instance)

## Govianu Employee Dashboard (hub.govianu.com/crm)

- **Calls (Sales):** each employee adds their name and the mobile number MyOperator rings (My profile). Their MyOperator calls are matched by that number (or their email), and *Department → My calls* shows the day's calls made and answered, connected, missed (with "Call back"), leads reached, talk time and recordings (▶ Play needs `MYOP_CALL_TOKEN`). HR and admin see everyone under **Calls**.
- **Calls from the Sales team's own phones (Callyzer):** each salesperson installs the Callyzer app on their phone (company Callyzer account). Set `CALLYZER_API_TOKEN` (Callyzer → Connectors → API & Webhook → API Config) and the hub pulls new call logs every `CALLYZER_SYNC_MIN` minutes (`lib/callyzer.js`, stored in `data/callyzer.json`, kept 120 days). Optionally also add a webhook in Callyzer (Webhook Config) to `https://hub.govianu.com/crm/api/webhooks/callyzer?key=<CALLYZER_WEBHOOK_KEY>`. A call belongs to the person whose dashboard mobile number = their Callyzer phone number; HR's Sales calls page shows the sync status, a Sync now button and any Callyzer phones not linked to anyone. These calls show only on the employee dashboard (Department → My calls, Sales calls, DPR email), never on the RentMySite / PMB dashboards; recordings open Callyzer's own link.
- **Google Sheet, both ways:** the CRM keeps a **DAILY REPORTS** tab in the ALL DEPT TASKS sheet (it makes the tab if it's missing): one row per person, per day, per department. A DPR saved in the dashboard goes to its row. A row typed or edited in the sheet becomes the DPR in the dashboard (if both changed, the dashboard wins). Sales rows also get the day's call numbers. Project lines from a DPR are written into the project's row in the department tab, under today's date column, and the department tabs are imported back into project history.
- **Any sheet, any layout:** The admin sets the sheet link under the ⚙️ on the Overview. Every tab, row and column is read; each row that has an employee's name (full name, the "name in the sheet" set under Employees, or a first name nobody else has) is matched to that person (Sales sees only their own rows in Department). Re-read every sync.
- **Department tabs:** every department reads several tabs (list in `DEPARTMENTS`, `lib/crm.js`). Project tabs (`tab` + `more`, e.g. LEGAL.2027 + GOVTWRKS.2027 + CASE.2027 + DOCPROJECT.2027) become project cards; a project in several tabs is one card, and each update says which tab it came from. The project name is found by its "PROJECT NAME" header (DIGITAL.2027 has it in column C; its Claude and Drive link columns show as links). The other tabs (`tables`: SALES POTENTIALS, ONBOARD.JV, DIG.MARKETING, CASE.LEGAL, funds(acc), …) show on the Department page as searchable tables, stored in `data/crm-tables.json`. A tab with "credential" or "password" in its name is never read. **Department** has an Overview (open tasks, reports, team, department files), Tasks and DPRs (with filters; HR / admin see the whole team), and the department's tracker tabs with search and dropdown filters – a row opens in a side panel. Sales people also get *My calls*, and see **only their own rows** in the leads / JV tabs (matched on the "Lead owner" / "Handled by" / "Assigned to" / "Updated by" column, or any cell with their name).
- **Projects tab:** every project of every department in one list, filtered by status, department, handled by, "My projects" and sorted; a project opens in a side panel with its full history.
- **Summary (Projects → Summary):** the sheet's `SUMMARY…` tab – every project under its COMPLETED / ONGOING / UPCOMING / HANDOVER heading, with its Claude, project-page, Drive and map links, rating, details and each department's column (Sales count, Govt works, Legal, Cases, Funds, Accounts, Execution, Digital marketing, Web development, HR.OP). Cells are shown exactly as written; "0", "N/A" and "-" count as nothing written. Filter by department to see one department's columns.
- **Tasks from the sheet (Department → Tasks):** every task-log tab of the department (HR, Operations, Common task, Marketing, Accounts, JV, Engineers, Architects, Case tracker…) – each person sees the rows with their name in ASSIGNED TO; HR / admin see all, with a person filter. Read every sync; **Sync from sheet** reads it now (at most once a minute).
- **My sheets (Department → Tasks):** each person can add up to 20 Google Sheets and Drive folders – they share each one with the service account's email as a Viewer and paste the link. A folder brings in every sheet inside it and in its sub-folders (two levels down, up to 40 sheets in all; the list is read again every 5 minutes). A row of sheet names picks which one to view; **+ Add / remove** manages the list. Every tab and column of it shows on their Tasks page, read again every two minutes or on **Sync now**. A daily-report tab (one with a date column) shows **Day by day** – newest day first, the rating as stars, numbered points one per line, the header row people repeat above each day left out; **Table** shows the sheet as it is. HR / admin get **Team sheets**: everyone who has added a sheet, with their last entry and rating – select a name to see that person's activity. Tabs and files named credentials / password / secret are never read.
- **DPR from the employee's own Gmail (My profile → Connect my Gmail):** each person presses **Connect my Gmail** once and allows "send email on your behalf" (`gmail.send` only – the dashboard cannot read mail). Their DPR then goes from their own Gmail and shows in their Sent folder; if they never connect, or remove the access, it goes from the dashboard's mailbox in their name as before and they are asked to connect again. Tokens are stored encrypted in `data/crm.json` (`lib/gmail.js`). Privacy page: `/crm/privacy`.
  One-time setup in Google Cloud (the same project as the service account):
  1. APIs & Services → Library → enable **Gmail API**.
  2. Google Auth Platform → **Branding**: app name "Govianu Employee Dashboard", support email, home page `https://hub.govianu.com/crm`, privacy policy `https://hub.govianu.com/crm/privacy`, authorised domain `govianu.com`.
  3. **Audience**: External → **Publish app** (in "Testing", Google disconnects everyone every 7 days).
  4. **Data access** → Add scope `https://www.googleapis.com/auth/gmail.send`.
  5. **Clients** → Create client → Web application → Authorised redirect URI `https://hub.govianu.com/crm/api/gmail/callback`.
  6. Put the client ID and secret in `.env` as `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` (and `CRM_PUBLIC_URL=https://hub.govianu.com`), then run update.sh. The button appears only once these are set.
  Until the app is verified by Google (Verification centre – free, needs the privacy page and a short demo video), people see "Google hasn't verified this app" once and press Advanced → Go to hub.govianu.com; up to 100 people can connect.
- **Going out (My day):** reason (site visit, lunch, client meeting, bank / government office, personal work, other) and where, then **I’m back**. Both times are kept; HR sees them under Attendance → Out of the office, and they are listed in that day's DPR email. Logging out for the day closes an open one.
- **DPR email:** subject `DPR – name – dd-mm-yyyy – department` (no rating in the email). It is sent in the person's name from the Govianu mailbox, replies go to their own email, and they get a copy.
- **How the dashboard works tab:** the 3-minute Govianu CRM training video (`public/how-it-works.mp4`, with chapter buttons), a "New since this video" card and the day in six steps.
- **Sheet sync:** HR sees "Google Sheet synced … · 🔄 Sync now" on the Overview. The admin sets the sheet link and the Google service-account key once under the small ⚙️ next to it (the key is saved on the server as `data/google-sa.json`, never in git). The "Not signed up yet" list is on Employees.
- **Start clean:** `pm2 stop govianu-hub && node scripts/crm-reset.js --yes && pm2 start govianu-hub` (keeps a backup file; leads, WhatsApp and calls are not touched).
- **Many accounts at once:** put a roster file on the server (never in git) and run `pm2 stop govianu-hub && node scripts/crm-seed.js ~/roster.json [--sheet <link>]; pm2 start govianu-hub`. New people get a random first password, printed once; existing accounts keep theirs. See the top of the script for the file format.
- **Office rules:** 9:00 AM – 6:00 PM; logging in by 9:15 AM is on time, later is late. DPRs and POAs can be sent until midnight; HR gets the list of who has not at 11:55 PM. Forgot password: the 6-digit code goes to the person's own email (15 minutes); sign-up codes still go to HR. Signing in does **not** log the person in for the day: they press **Log in for the day** on My day (a reminder strip shows on every page until they do) and **Log out for the day** when they finish. **POA (plan of action)** on My day: what the person will do today, one per line, then **Send POA** – no ticking. It is emailed like the DPR (subject `POA – name – date – department`, from their own Gmail when connected) and listed in that day's DPR email. Tasks HR gives someone still show under the POA with a tick box. **WhatsApp buttons** next to login, logout, the POA and the DPR open WhatsApp on the phone (or WhatsApp Web) with the message already written – the person picks their group and presses send. Nothing goes through a WhatsApp API, so no cost. **WhatsApp:** pressing Log in / Log out / Send POA / Send DPR (or any green WhatsApp button) opens WhatsApp with the whole message already written; the person taps the group and presses Send. HR / admin type the two group names under Employees → WhatsApp groups (attendance: login, logout, going out, leave; POA & DPR) so the buttons say where to send. A website can't post into an existing group by itself: a group invite link opens the group with an empty box, and WhatsApp's official Groups API only works for groups the API creates, of up to 8 people. **Removing an employee** (Employees → Remove): they are signed out at once and can't sign in; no rules, reminders, emails or call matching apply to them. Everything they did stays under their name – Employees → Removed employees → View history (the last 14 / 30 days end on the day they were removed) – and **Bring back** restores the account. Late login / early logout without HR's permission shows in red and emails HR; people ask permission under Leave & permission and HR approves it under Approvals. At 9:30 AM anyone not logged in gets a "you have not logged in today" email and HR gets the list; HR gets the list of people with no DPR or no POA at the end of the day. Ticking "On leave" (Overview) stops the emails for that person; "Today is a holiday" stops them for everyone; Sunday is off. Change with `CRM_START_TIME`, `CRM_IN_TIME` (late after), `CRM_OUT_TIME`, `CRM_NOLOGIN_AT`, `CRM_DPR_CHECK_AT`, `CRM_WEEK_OFF`.
- **DPR email:** every DPR sent is emailed to `CRM_DPR_TO` (support@govianu.com) with a copy to `CRM_DPR_CC` (maheshgovianu@gmail.com), from the hub mailbox with the person's name as sender and replies going to their email.
- **My drive:** each person shares their work folder with the service account (Viewer) and pastes the link; its files (and files they own in the shared Govianu Drive) show in the dashboard, refreshed every few minutes. They can only open their own folders.
- Setup: `GOOGLE_SERVICE_ACCOUNT_FILE` in `.env`, and the sheet shared with that service account's email as an **Editor** (read-only isn't enough any more). It syncs every `CRM_SHEET_SYNC_MIN` minutes (default 5; `CRM_SHEET_SYNC=off` stops it). HR can also press **Sync now** on the Overview.

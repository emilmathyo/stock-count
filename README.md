# mathyo tyres stock count

A phone app for counting stock at Al Quoz and DIP. Counts are saved straight into the Google Sheet **LIVE - Stock Count (mathyo tyres)**.

Live address: **https://stock.mathyotyres.com**

## How it fits together

| Part | Where | Cost |
|---|---|---|
| The app (this folder) | GitHub Pages | Free |
| The database | Google Sheet "LIVE - Stock Count (mathyo tyres)" | Free |
| The link between them | Google Apps Script inside that sheet (`apps-script/Code.gs`) | Free |
| The address | `stock` subdomain of mathyotyres.com | Free (one DNS record) |

## One-time setup

### 1. Connect the Google Sheet (5 min)
1. Open the sheet **LIVE - Stock Count (mathyo tyres)**.
2. Click **Extensions → Apps Script**.
3. Delete everything in the editor, paste all of `apps-script/Code.gs` and click **Save**.
4. Click **Deploy → New deployment**. Click the gear icon and choose **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone**
5. Click **Deploy**, then **Authorize access** and allow it with the Google account that owns the sheet.
6. Copy the **Web app URL** (it ends in `/exec`).
7. Paste it into `config.js` between the quotes, then commit.

### 2. Turn on GitHub Pages (2 min)
1. In the GitHub repo, go to **Settings → Pages**.
2. Source: **Deploy from a branch**, branch **main**, folder **/ (root)**, then **Save**.
3. Under **Custom domain**, type `stock.mathyotyres.com` and click **Save**.
4. Once the DNS step below works, tick **Enforce HTTPS**.

### 3. Point the subdomain (5 min)
Wherever the DNS for mathyotyres.com is managed (Hostinger or another provider), add one record:

| Type | Name | Points to |
|---|---|---|
| CNAME | `stock` | `<your-github-username>.github.io` |

This leaves the main website alone. It can take up to an hour to start working.

## Users and PINs
- Each person has their own 4-digit PIN in the sheet's **Users** tab: Name | PIN | Locations | Active.
- **Locations** controls what they see and can save: `Al Quoz`, `DIP` or `Al Quoz, DIP`.
- To add someone, add a row. To block someone, set **Active** to `No`. To change a PIN, edit it. The phone logs them out on its next sync.
- Every add, update and delete is written to the **Activity Log** tab with the user's name, the old quantity and the new quantity.
- The team sees only the counts saved today (Dubai time) and can delete only those. Every day stays in the sheet for the office.
- The PIN is entered once a day. The phone then holds a session pass that ends at midnight (Dubai time); the PIN itself is never stored on the phone.
- Changing someone's PIN or setting Active to `No` signs them out at once, on every phone.
- After 50 wrong PINs within 15 minutes, all logins pause for 15 minutes.

## Count waves (monthly stock check)
- A **Manager** (Users tab, column E) does not count. Geema is the Manager: she starts and closes count waves, follows each zone live, can reopen a finished zone, and can mark a zone finished if the team forgot.
- When a wave is closed, the report is emailed to every address in Users column F whose Locations include that shop or are empty (zone summary in the mail, every counted item as a CSV file). A row with just a name and an email, and no PIN, only receives reports and can never log in.
- With no wave open at a shop, nobody can count there.
- Zones are counted one at a time, in any order: **Start** a zone, count it, tap **finished**. A finished zone is locked.
- While a zone is being counted, nothing is taken from it. A tyre that must be sold from it is billed in Odoo first, then the shelf is counted.
- Closing a wave makes a tab **Report <wave>** in the sheet: every zone with who counted it and when it finished, every item counted, and an empty **Odoo qty at zone finish** column. Fill it with Odoo's stock at that zone's finish time; the **Difference** column then shows what is missing or extra.
- Tabs: **Waves** (one row per wave), **Zone Status** (one row per zone per wave). Don't edit them by hand while a count is running.

## Speed
- After the first visit, the app and the product list are kept on the phone (`sw.js`), so the app opens straight away and the last list shows even on weak signal.
- Optional: in Apps Script, open **Triggers** (clock icon) → **Add trigger** → function `keepWarm`, time-driven, every 10 minutes. This keeps the script awake so saves answer faster.

## For the team
1. Open **stock.mathyotyres.com** on the phone.
2. Enter your own 4-digit PIN. The phone stays logged in until you tap **Log out**.
3. Add it to the home screen:
   - iPhone: Share → **Add to Home Screen**
   - Android: ⋮ → **Add to Home screen**

## Updating the product list
`products.json` is built from the **LIVE - Product Master Data v2** sheet (https://docs.google.com/spreadsheets/d/15N1Y4ihRadZdSGp0ZfQE9UgVHbBaq1yBloafZiOJQ2k): 7,368 tyres (incl. Truck & Bus and 16-inch light truck), each countable as 2024, 2025 or 2026 (plus any other year in the master) and 279 batteries. To refresh it, ask Claude to rebuild it from the latest export and commit the new file.

## Notes
- New tyres added through "Tyre not in the list? Add it" have the category **Tyre (NEW product)** or **Tyre (NEW year)**. Filter on these to add them to the product master.
- Column K (Key) in the Stock Count tab is used by the app to find rows. Don't edit or sort it on its own. Sorting whole rows is fine.
- Anyone who has the link can open the page, but they see nothing without a valid PIN.

## Fixing a finished zone
Anyone can tap **Reopen to fix** on a finished zone while the count wave is open (only when no other zone is being counted). Change or delete counts, then tap **Zone finished** again. Every change is in the Activity Log. Once Geema closes the wave, nothing can be changed.

## Dashboard (Geema)
Tap **Dashboard** on the shop screen to see every count wave for that shop, the stock in each zone for the latest wave (sort by zone, most stock or biggest change), a table of zones across the last 4 waves, and each wave's report.

## Tyres and batteries the team adds
When someone adds a tyre or battery that is not in the list (or a new year for a tyre), it is saved once in the **Added Products** tab of the stock sheet. From then on everyone finds it in search, marked "Added by the team".
- Office column: write **Added** once it is in the Product Master, or **Remove** to take a wrong entry out of the app.
- Next time products.json is rebuilt from the Product Master, added items that are now in the master are found there as normal.

## Automatic Code.gs deploy (GitHub Actions)
Every push that changes `apps-script/` deploys it to the live web app (same URL). One-time setup:
1. Turn on the Apps Script API: https://script.google.com/home/usersettings
2. On a computer with Node.js, run `npx @google/clasp@2.4.2 login` and sign in with the Google account that owns the script. It creates a file `.clasprc.json` in your home folder.
3. GitHub repo > Settings > Secrets and variables > Actions > New repository secret:
   - `CLASPRC_JSON` = the whole content of `.clasprc.json`
   - `SCRIPT_ID` = Apps Script > Project Settings > Script ID
4. Actions tab > Deploy Apps Script > Run workflow, to test.
Until the secrets exist, the workflow skips itself.

## Zone checks (Sachin + Geema)
The app flags only likely mistakes (yellow "!" in the list, as soon as a count is saved): a size that cannot exist (e.g. 196/65R15), a brand or model one or two letters away from a known one (Bridgstone, Primcy 4), a tyre already in the list under the same name, a year in the name, an unusual year, 0 or 100+ pcs. Real brands (built-in list of tyre brands sold worldwide and in the UAE, plus the Product Master) and new sizes or models are not flagged.
Sachin taps **Fix it** (the zone reopens and the count opens for editing), picks a suggestion, or taps **It is correct**. Geema sees the same list from the zone's "⚠ to check" button and can also tap It is correct. Confirmations are stored in the **Checks** tab. Closing a wave with unchecked items asks Geema first.

## Geema's dashboard (wave by wave)
Geema taps **Dashboard** on the shop screen and picks a wave at the top. Three tabs:
- **Stock list** – the "book": one line per tyre with all years and zones added together, grouped by size (rim, width, profile), with the split by year and zone, and the change since the previous wave. Search, sort (size, brand, most stock, biggest change), filter by zone, "Split by year", CSV download.
- **Overview** – pcs counted and change vs last wave, kinds of tyre and sizes, zones done, pcs per zone (tap to open that zone's stock), brands, rim sizes, tyre years, pcs per wave, biggest changes.
- **Team** – per person: zones, lines, pcs, time, lines per hour; per zone: who counted, when, how long.

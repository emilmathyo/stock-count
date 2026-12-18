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

## Team PIN
- The PIN is in the sheet's **Settings** tab, cell **B2**.
- To change it, type a new number there (numbers only, not starting with 0). Phones ask for the new PIN on their next save.

## For the team
1. Open **stock.mathyotyres.com** on the phone.
2. Enter the team PIN once.
3. Add it to the home screen:
   - iPhone: Share → **Add to Home Screen**
   - Android: ⋮ → **Add to Home screen**

## Updating the product list
`products.json` is built from the **LIVE - Product Master Data** sheet. To refresh it, ask Claude to rebuild it from the latest export and commit the new file.

## Notes
- New tyres added through "Tyre not in the list? Add it" have the category **Tyre (NEW product)** or **Tyre (NEW year)**. Filter on these to add them to the product master.
- Column K (Key) in the Stock Count tab is used by the app to find rows. Don't edit or sort it on its own. Sorting whole rows is fine.
- Anyone who has the link can open the page, but saving needs the PIN. Don't share the PIN outside the team.

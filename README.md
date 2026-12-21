# AKFitnessSpace — Mobile Daily Logger (GitHub Pages + Google Sheets)

A fast, zero-dependency, mobile-first PWA for logging daily nutrition, Fitbit Air vitals, workouts, weekly body measurements, and monthly Health Guardian check-ins directly into your **AKFitnessSpace** Google Sheet.

## Repository Contents

- `index.html` — Mobile-first 4-tab UI (`Today`, `Fitbit Air`, `Log & Tape`, `Sync`)
- `styles.css` — Responsive dark/light theme with thumb-friendly controls
- `app.js` — Quick-add protein/water/pushups counters, smart clipboard parser, offline queue, CORS-safe Google Apps Script sync
- `manifest.webmanifest`, `sw.js`, `icon.svg` — Installable PWA support & offline shell caching
- `apps-script/Code.gs` — Google Apps Script backend for your Sheet

---

## Step 1: Deploy the Google Apps Script Backend

1. Open your **AKFitnessSpace** Google Sheet in a browser.
2. Go to **Extensions → Apps Script**.
3. Delete any starter code in `Code.gs`, paste the contents of `apps-script/Code.gs`, and press **Save**.
4. *(Optional security)* Set `SECRET_TOKEN = "your-pin"` at the top of `Code.gs` (or in **Project Settings → Script Properties** as `SECRET_TOKEN`) so only requests with your passcode can read/write your sheet.
5. Click **Deploy → New deployment**.
   - Select type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Click **Deploy**, authorize access when prompted, and copy the **Web app URL** (it must end in `/exec`).

> **Why no CORS / "Network error"?**
> `app.js` sends `POST` requests with `Content-Type: text/plain;charset=utf-8` (a simple CORS request that skips `OPTIONS` preflight, which Google Apps Script rejects) and uses `redirect: "follow"`. If you still see an error, verify the deployment uses **Anyone** access and the URL ends in `/exec` (not `/dev`).

---

## Step 2: Push to GitHub & Enable GitHub Pages

```bash
git init
git add .
git commit -m "Initial AKFitnessSpace mobile logger"
git branch -M main
git remote add origin https://github.com/<your-username>/<repo-name>.git
git push -u origin main
```

Then in GitHub:
1. Open your repository **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
3. Select branch **`main`** and folder **`/ (root)`**, then click **Save**.
4. Wait ~1 minute and open `https://<your-username>.github.io/<repo-name>/` on your phone.

*(Tip: Keep your repo public for free GitHub Pages hosting — no sheet IDs or secrets are stored in the HTML/JS; your Apps Script URL and passcode live strictly in your phone's `localStorage`.)*

---

## Step 3: Connect & Add to Home Screen

1. Open the hosted site on your phone → go to the **Sync** tab.
2. Paste your `/exec` Web App URL (and passcode if enabled) → tap **Save & Test**.
3. Tap **Pull Targets** to sync your current `Start here` targets (calories, macros, 2.5 L water, 20:30 meal cutoff, 200 pushups, etc.).
4. Install as an app:
   - **Android (Chrome):** Menu (⋮) → **Add to Home screen / Install app**
   - **iOS (Safari):** Share button → **Add to Home Screen**

## Updating `Code.gs` Later

Whenever you edit `Code.gs` in Apps Script, click **Deploy → Manage deployments → Edit (pencil icon) → Version: New version → Deploy** so the same `/exec` URL picks up your changes.

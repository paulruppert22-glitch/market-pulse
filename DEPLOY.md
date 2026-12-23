# Deploy Market Pulse (iPhone guide)

Market Pulse needs one Node web service with a writable disk for accounts, sessions, alerts, push keys, and user data. You can deploy it from an iPhone browser in two ways:

- **Option A — Railway Free (recommended for a $0 site):** no bank card, a normal `up.railway.app` link, and a 0.5 GB volume (a small disk that keeps data when the service restarts or sleeps). The service sleeps when idle, and new accounts start with a 30-day free Trial.
- **Option B — Render (paid, always on):** about US$7.25/month for a small instance and a 1 GB persistent disk. Use this if you want no sleeping and a larger disk.

## Option A — Railway Free (iPhone guide)

This is the shortest free way to get a public link. Railway Free costs $0, needs no bank card, and keeps data on a 0.5 GB volume. See [Railway Free plan limits](#railway-free-plan-limits) below for the Trial, sleep, and credit rules.

### A1. Make a GitHub repository

Do this in Safari on the iPhone.

1. Go to **github.com/new** and sign in, or create a GitHub account first.
2. **Repository name:** `market-pulse`.
3. Turn **Add a README file** ON. GitHub Codespaces needs at least one file to open.
4. Choose **Public** or **Private**.
5. Tap **Create repository**.

If you already have a `market-pulse` repository, skip this step.

### A2. Put the updated code on GitHub with a free Codespace

A Codespace is a computer that runs in your phone browser. You do not need to install an app.

1. Open your `market-pulse` repository on GitHub.
2. Tap the green **Code** button, then **Codespaces**, then **Create codespace on main**.
3. Wait for the editor to open.
4. Tap the menu icon (☰), then **Terminal**, then **New Terminal**.
5. Put the zip file into the Codespace with one of these two methods:
   - **If you have a zip download link:** run this command, but first replace `PASTE_YOUR_ZIP_LINK` with the full link, including any `?raw=1` part:
     ```bash
     curl -fL -o app.zip "PASTE_YOUR_ZIP_LINK"
     ```
     The link must stay valid while you run the command. Links from Freebuff expire after 7 days. If your link has expired, ask for a fresh link, or use the next method.
   - **If the zip is in the iPhone Files app:** download the zip in Safari first. In the Files app, rename the zip to `app.zip` if needed. In the Codespace, tap the menu icon (☰), then **Explorer**. Tap the three-dot menu in the Explorer panel, tap **Upload...**, and choose `app.zip`. If you upload it with another name, change `app.zip` in the commands below to that name.
6. In the terminal, paste these commands and press Enter. To paste on iPhone, long-press in the terminal and tap **Paste**. Tap **Allow** if asked.

```bash
python3 -m zipfile -e app.zip .
rm app.zip
git config user.email "you@users.noreply.github.com"
git config user.name "Market Pulse"
git add -A
git commit -m "Add Market Pulse"
git push
```

7. Wait until the prompt returns. Refresh the GitHub repository page. You should see `server`, `src`, `package.json`, and other files.
8. Optional: delete the Codespace to save your free GitHub hours. Open **github.com/codespaces**, tap the three-dot menu, then **Delete**.

### A3. Make a Railway project

1. Go to **railway.com**, tap **Login**, then **Sign in with GitHub**. Approve access.
2. If Railway asks for a plan, choose **Free**. Do not enter a bank card. New Railway accounts start with a 30-day free Trial.
3. On the dashboard, tap **+ New Project**, then **Deploy from GitHub repo**.
4. If asked, connect GitHub, select `market-pulse`, then tap **Deploy Now**.
5. Wait for the service box to appear. The first build may fail before you add the settings below. That is normal.

`render.yaml` is for Option B. Railway ignores it.

### A4. Set the build and start commands

1. Tap the service box, then open **Settings**.
2. Set **Custom Build Command** to `npm ci --include=dev && npm run build`.
3. Set **Custom Start Command** to `npm start`.
4. Set **Healthcheck Path** to `/api/health`.

Railway may call these fields **Build Command**, **Start Command**, and **Healthcheck Path**. Use the same values.

### A5. Add three variables

Open the **Variables** tab. Add each of these with **+ New Variable**:

| Name | Value | Notes |
| --- | --- | --- |
| `DATA_DIR` | `/data` | Must match the volume mount path. |
| `NODE_ENV` | `production` | Enables production HTTPS cookies and behaviour. |
| `RAILWAY_RUN_UID` | `0` | Lets the server write to the mounted volume. |

Do not set `PORT`. Railway sets it for you. Leave VAPID keys unset; the server creates and saves them in `/data/vapid.json`.

### A6. Add the volume

1. Open the service **Settings**.
2. Find **Volumes** and tap **Add Volume**. On some phone layouts, tap the three-dot menu on the service box, then **Attach Volume**.
3. Set **Mount Path** to `/data` exactly.
4. Save.

The free volume is 0.5 GB. That is enough for accounts, sessions, up to 10 watchlists per user, alerts, notifications, push data, and the saved portfolio holdings. Existing accounts migrate automatically: the old watchlist becomes the first list, named "My Watchlist", and the portfolio starts empty. Portfolio screenshots for the import are read in memory and a private temp file, which is deleted right after reading. They are never saved to the volume.

### A7. Generate the public link and deploy

1. Open the service **Settings**, then **Networking**, then **Public Networking**.
2. Tap **Generate Domain**.
3. Copy the link. It looks like `https://market-pulse-production-xxxx.up.railway.app`.
4. If the service does not deploy by itself, tap **Deploy**, or open the three-dot menu and tap **Redeploy**.
5. Wait until the build and deploy finish with a green status.
6. Open the link in Safari. Check the lock icon, create an account, add a ticker, and test an alert. Tap **Add**, open the **Browse** tab, and add a leveraged fund such as **Nasdaq 100 3x (TQQQ)** and a factor fund such as **Momentum (MTUM)**. Check the warning text above the leveraged funds and check that live prices show on the Watchlist. On the Watchlist page, try creating and switching lists. Tap the three-dot menu, tap **Change priority**, and move a list up or down with the arrows. Open **News**, tap **My Stocks**, and check that stories from the top list come first and lower lists show less news. On a stock page, drag on the chart and check that the top price follows your finger, then returns to the live price when you let go.
7. Open the new **Portfolio** tab. Tap **Add holding** and add one holding with **Shares** (for example 10 AAPL at $200) and one with **Amount invested** (for example $500 at $210; the form shows the number of shares it works out). Check the total value, profit or loss, today's change, and the allocation bar. Edit and delete a holding. Open the stock page of a stock you own (for example NBIS). A small **Your position** box sits under the price and shows all lots added together, the average buy price, amount invested, current value, profit or loss, and today's change. Tap its header to fold it away. Delete the holding on the Portfolio tab and the box is gone on the stock page. Tap **Import from screenshot** and pick a PNG or JPG screenshot of a portfolio. Check the preview rows, tap **Show what I read** to see the OCR text, and tap **Add to portfolio**. Nothing is saved before that last tap. Prices update every 5 seconds.
8. Open **Account**, then **Settings**, and turn **Streamer mode** on. Open **Portfolio**: it now shows the calm streamer mode placeholder instead of holdings and values. Open the stock page of a stock you own (for example NBIS): the **Your position** box is gone. Open **Account**: the email is hidden. Reload the page and check that streamer mode is still on. Turn it off again and check that the portfolio, position box and email come back.
9. Open the new **Charts** tab. Search for any symbol (for example NBIS) and open its chart without adding it to a watchlist. Switch timeframes (1D, 1W, 1M, 5m, 15m, 1h, 1min, 10s) and check the candlesticks, volume bars, price axis, and the OHLC readout while you touch or hover the chart. On **10s**, check the **Resampled** label and the note that says the 10-second candles are built from 1-minute bars. Check that hover, zoom, pan, and drawings still work on 10s. Drag to scroll and use + / − or pinch to zoom. Draw a trend line, a horizontal line, a rectangle and a text note. Reload the page and check that the drawings are still there. Use Undo and Clear to remove drawings. Tap **Fullscreen** on the chart and check that the page header and bottom bar are hidden and the chart fills the screen. In fullscreen, check the price, timeframe tabs, OHLC readout, drawing tools, zoom and side-scroll still work, and that drawings stay after you exit. Exit with the **Exit** button, the **phone back gesture**, and **Escape** on a computer; the app must return to the same chart. On a stock page (for example BTC-USD), tap **Fullscreen** on the price chart and check the same fullscreen view and exit options. On iPhone Safari, check that fullscreen still fills the screen even if the browser has no fullscreen API. On the Watchlist page, tap **Add**, search for a symbol and tap the arrow to open its stock page without adding it to the list. Check that the watchlist did not change.
10. Open the new **Ideas** tab. Check that **Stocks to buy** and **Stocks to short** both fill with real stocks and that each card shows a score, P/E, market cap, 1-month and 3-month moves, and a plain-English reason. Tap a card and compare its price, P/E and market cap with the stock page. Check the warning line under **Stocks to short** that says shorting can go against you. Wait about a minute or tap **Refresh** and check that the lists update. On a computer, check that the two lists show in two columns. For information only — these lists are not financial advice.
11. Open the new **Newsletter** tab. On a phone the bottom bar now shows eight tabs in two rows. Check that **Today's issue** fills with real data: the market summary, the S&P 500, Nasdaq and Dow Jones moves, the 11 sector moves, top gainers and losers (stocks that moved 3% or more), the day's market news links, and the stocks from your portfolio and watchlists with their price, day move and news. Open the tab on an account with no holdings and an empty watchlist and check that it shows the general issue with a note that your lists are empty. Tap **Create newsletter now** and check that a new extra issue opens with the latest prices, that the card then says the extra issue is used for today and when it is free again (12:00 AM ET the next day), and that tapping again is refused. Reload the page: the extra issue is still in **Past issues**. Before the US market close the newest daily issue is for the last finished trading day; after the close (about 15 minutes after 4:00 PM ET, or after 1:00 PM ET on early close days) the daily issue moves to the new date. Issues are saved in the `DATA_DIR` volume under `newsletters/`. Email is not sent; issues show in the app only. For information only — not financial advice.
12. The screenshot reader uses `tesseract.js` from npm with the language data in `@tesseract.js-data/eng`. Both install with `npm ci`. No system package, no account, and no Dockerfile change are needed. The first import can take a few seconds. To check the server, open the link with `/api/health` at the end. It should show `"ok":true`.

### A8. Turn on iPhone notifications

1. Open the link in Safari.
2. Tap **Share**, then **Add to Home Screen**, then **Add**.
3. Open Market Pulse from the new Home Screen icon.
4. Sign in, open **Alerts**, tap **Enable notifications**, then **Allow**.
5. Tap **Send test push**. iPhone needs iOS 16.4 or later for web push.

### Railway Free plan limits

- **First 30 days:** free Trial, always on, with a one-time $5 credit. When the Trial ends, the service stops. Before day 30, open **railway.com/workspace/plans**, choose **Free**, then redeploy. Do the same if the service stops early because the Trial credit is spent.
- **Free plan:** $5 of usage each month, no bank card, 1 project, 0.5 GB memory, and one 0.5 GB volume. You get a normal `up.railway.app` link. A custom domain is not included on Free.
- **Sleep:** the service sleeps after 5–10 minutes with no outbound traffic. Your data stays on the volume. The next visit wakes it. The first load may take a few seconds or show an error once; reload the page. When you have active alerts, the alert checker sends price requests every 12 seconds, so the service stays awake.
- **Credit limit:** the $5 covers about 500 MB of memory around the clock, or 0.25 of a CPU, or 100 GB of traffic. CPU, memory, traffic, and volume storage all use the same $5. If the $5 runs out, the service stops until the next month, but the data stays. In a local test, the server used about 110 MB of memory, so it should fit. Check Railway's usage page after the first day.
- **Trial network limit:** if prices or push fail during the first 30 days, your Trial may have limited outbound network access. Open **railway.com/verify** to verify with GitHub, or switch to the Free plan and redeploy.
- **Address changes:** installing the app and push subscriptions are tied to the web address. If you change the address, add it to the Home Screen again and turn notifications on again.

---

## Option B — Render (paid, always on, iPhone guide)

Market Pulse runs on Render as one Node web service. Render builds the React frontend, serves it from the Node server, and keeps app data on a small persistent disk.

**Cost note:** Render persistent disks are not available on free services. The included `render.yaml` uses the paid `0.5c-512mb` instance (about US$7/month, previously called Starter) plus a 1 GB disk (about US$0.25/month). Prices can change; check Render's pricing page. Have a payment method ready.

## 1. Create a GitHub account and a repository

Do this in your phone browser.

1. Go to **github.com/signup**. Create an account, verify your email, and sign in. If you already have an account, skip this.
2. Go to **github.com/new**.
3. **Repository name:** `market-pulse`.
4. Choose **Public** or **Private** (Render works with both).
5. Leave **Add a README**, **Add .gitignore**, and **Choose a license** switched off. The repo must start empty.
6. Tap **Create repository**. Keep this page open; your repo URL is:
   `https://github.com/YOUR-GITHUB-USERNAME/market-pulse`

## 2. Push the code to GitHub

The app is already committed locally. Run these commands in a terminal in the project folder (the folder that contains `render.yaml`). Use a computer, or a phone terminal app such as Termux (Android) or iSH (iPhone).

```bash
git remote add origin https://github.com/YOUR-GITHUB-USERNAME/market-pulse.git
git branch -M main
git push -u origin main
```

Replace `YOUR-GITHUB-USERNAME` with your GitHub username.

- When Git asks for a **Username**, enter your GitHub username.
- When Git asks for a **Password**, paste a GitHub **Personal Access Token**, not your account password. To create one on your phone: GitHub profile picture → **Settings** → **Developer settings** → **Personal access tokens** → **Tokens (classic)** → **Generate new token (classic)** → tick **repo** → **Generate token** → copy it. Keep the token private and revoke it when you are done.
- If Git says the remote already exists, skip the first command, or run `git remote set-url origin https://github.com/YOUR-GITHUB-USERNAME/market-pulse.git`.
- If the push is rejected because the repo has a README, run `git pull --rebase origin main`, then `git push -u origin main`.

Refresh your GitHub repo page in the browser. You should see `render.yaml`, `package.json`, `server/`, `src/`, and the other project files on the `main` branch.

## 3. Create a Render account

1. Go to **render.com** and tap **Sign Up**.
2. Sign up with GitHub (easiest) or email. Verify your email and sign in.
3. If Render asks you to create or choose a workspace, keep the default personal/Hobby workspace.

## 4. Create the Blueprint and deploy

Do this in your phone browser at **dashboard.render.com**.

1. Tap **+ New**, then **Blueprint**.
2. Tap **Connect GitHub** (or **Connect account**). Authorize Render, choose **Only select repositories**, select `market-pulse`, and tap **Install & Authorize**.
3. Back in Render, tap **Connect** next to `YOUR-GITHUB-USERNAME/market-pulse`.
4. On the Blueprint form:
   - **Blueprint Name:** `market-pulse` (any name you like).
   - **Branch:** `main`.
   - **Blueprint Path:** `render.yaml`.
   - Check that the preview shows one Node web service, plan `0.5c-512mb`, and a **1 GB disk** mounted at `/var/data`.
5. Tap **Deploy Blueprint** (the button may say **Apply**). If Render asks for a payment method or plan confirmation, add one. Do not switch to the free plan: free services cannot attach the disk, and your data would be lost on restart.

If Render says the service **name is already taken**, open your repo on GitHub, open `render.yaml`, tap the pencil icon, change `name: market-pulse` to a unique name such as `market-pulse-paul`, tap **Commit changes**, then return to Render and let the Blueprint sync again.

## 5. Wait for the first deploy

1. Render runs `npm ci --include=dev && npm run build`, then `npm start`, and checks `/api/health`.
2. The first build usually takes 2–4 minutes. Watch the log if you are curious. Wait until the service shows **Live**.
3. Open the service's URL shown at the top of the page:
   `https://<your-service-name>.onrender.com`
4. Check that the padlock is present, the watchlist loads, and prices appear. Quotes may say **CNBC** if Yahoo is rate-limiting the server; that is normal fallback behaviour.

## 6. Environment variables and VAPID secrets

The Blueprint sets these automatically:

| Variable | Value on Render | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Enables HTTPS redirects and production behaviour. |
| `DATA_DIR` | `/var/data` | Matches the 1 GB persistent disk. |
| `PORT` | Set by Render | The server reads `PORT` and listens on `0.0.0.0`. Do not set it yourself. |
| `HOST` | Leave unset | Defaults to `0.0.0.0`, which Render needs. |

Optional variables (set them only if you need them):

| Variable | Example | Notes |
| --- | --- | --- |
| `VAPID_PUBLIC_KEY` | value from `vapid.json` | Optional. Set both VAPID keys or neither. |
| `VAPID_PRIVATE_KEY` | value from `vapid.json` | Keep secret. Never commit it. |
| `VAPID_SUBJECT` | `mailto:you@example.com` | Contact address for push. Defaults to `mailto:alerts@market-pulse.app`. |
| `PUBLIC_URL` | `https://pulse.example.com` | Optional fixed public origin for share previews. Leave empty to use the request URL. |

**Default (recommended):** on first start the server creates `/var/data/vapid.json` with new Web Push (VAPID) keys and reuses it after every restart and deploy. Push works with no extra setup.

**To set VAPID keys as secrets instead:**

1. Get the key pair from your local `data/vapid.json` (`publicKey` and `privateKey`), or from Render: open the service → **Shell** and run `cat /var/data/vapid.json`.
2. In Render, open the service → **Environment** → **Add Environment Variable**.
3. Add `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` with the two values. Add `VAPID_SUBJECT` if you want your own contact email.
4. Tap **Save Changes**. Render redeploys the service. If both keys are set, they override `vapid.json`; if only one is set, web push is disabled until you set the other or remove both.

Do not commit keys to GitHub. `.env` files, `data/state.json`, and `data/vapid.json` are ignored by Git. `.env.example` lists every variable for reference; the server reads real environment variables and does not auto-load `.env` files.

**What survives restarts:** the disk at `/var/data` stores `state.json` (accounts, sessions, and each user's watchlist, alerts, notifications, and push subscriptions) and `vapid.json`. These survive restarts and deploys as long as you keep the disk and keep `DATA_DIR=/var/data`. Each user signs in and sees only their own data. The disk requires a single instance, so each deploy restarts the service briefly.

### AUTH note

- Each person creates an account with email and password. Emails are stored in lowercase. Passwords must have at least 8 characters and are stored as salted scrypt hashes in `/var/data/state.json`.
- Sign-in creates a random 32-byte session token. The server stores only a SHA-256 hash of the token. The browser receives the token in an `HttpOnly` and `SameSite=Lax` cookie; the cookie also has `Secure` when the site uses HTTPS. A session expires after 30 days without activity, and the expiry slides forward when the user is active.
- **No extra environment variable or session secret is needed.** Sessions use random server-side tokens stored in `state.json`, so there is no signing key to manage. Keep `DATA_DIR=/var/data` and the persistent disk; that is where accounts and sessions live.
- Sign-in and sign-up allow 10 tries per 15 minutes for each IP address and email pair, plus 100 tries per 15 minutes per IP address. Signing out also turns off push for the current browser.
- There is no email verification and no password reset email yet. A user who forgets a password needs a new account until a mail service is added.
- Older single-user data: if `/var/data/state.json` came from the previous version, startup saves a copy as `/var/data/state.v1.json` and starts the accounts version with no users. The old watchlist, alerts, notifications and push devices stay in that backup but are not attached to a new account. The first user must sign up, add tickers again, create alerts again, and turn notifications on again.

## 7. Add a custom domain later

1. In Render, open the service → **Settings** → **Custom Domains** → **+ Add Custom Domain**.
2. Enter your domain, for example `pulse.example.com`, and tap **Save**. Render shows the DNS record to create. Adding `www.example.com` or `example.com` also pairs the other one and redirects between them.
3. At your domain/DNS provider, add:
   - **Subdomain** (for example `www`, `pulse`): **CNAME** pointing to `<your-service-name>.onrender.com`.
   - **Root domain** (`@`): **ALIAS**, **ANAME**, or CNAME flattening pointing to `<your-service-name>.onrender.com`. If your provider has none of those, use an **A** record pointing to `216.24.57.1`.
   - Remove any conflicting A or AAAA records. With Cloudflare, set the record to **DNS only** (grey cloud).
4. Return to Render and tap **Verify**. Wait for DNS to spread and for Render to issue the free HTTPS certificate (often a few minutes, sometimes longer).
5. Optional: in Render → **Environment**, add `PUBLIC_URL=https://your-domain.example` so link previews always use your domain.
6. Open `https://your-domain.example` and check the padlock and prices. Share-link previews use the current public address automatically, and `PUBLIC_URL` overrides it if set.

**Important for push:** installing the app and push subscriptions are tied to the web address. After changing to a custom domain, open the new address on your iPhone, add it to the Home Screen again, and turn notifications on again. Your watchlist and alerts stay on the disk, and your VAPID keys stay the same.

## 8. iPhone: Add to Home Screen and turn on push

Web push on iPhone needs **iOS 16.4 or later** and must be opened from the Home Screen app.

1. Open `https://<your-service-name>.onrender.com` (or your custom domain) in **Safari** on the iPhone.
2. Tap the **Share** button (square with an arrow), scroll down, and tap **Add to Home Screen**. Tap **Add**.
3. Open **Market Pulse** from the new Home Screen icon, not from Safari.
4. Sign in, or tap **Create account** to make your own account. Each person needs their own account.
5. Open the **Alerts** tab. Under **Turn on alert notifications**, tap **Enable notifications** (or **Turn on web push**) and tap **Allow** when asked.
6. Tap **Send test push**. Close or switch away from the app and check that the notification arrives. Tapping it should open the Alerts tab.
7. If notifications were blocked earlier, open iPhone **Settings** → **Notifications** → **Market Pulse** and allow them. You can manage devices in the app with **Turn off push** or **Send test push**.

## Troubleshooting

- **Build fails:** open the service → **Logs**. Check that Render built the `main` branch and found `render.yaml` at the repo root.
- **Disk or plan error:** make sure the plan is `0.5c-512mb` (not `free`) and that the Blueprint created the disk `market-pulse-data` at `/var/data`.
- **Page does not load yet:** wait for the deploy to reach **Live**; the first boot can take a moment while the disk is prepared. Check `/api/health` on your URL.
- **No prices:** external quote providers (Yahoo/CNBC) may be briefly rate-limited. CNBC is the normal fallback source. Try again in a minute.
- **Push is not available:** check that both VAPID keys are set or both are empty, then redeploy. On iPhone, confirm you opened the app from the Home Screen icon.

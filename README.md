# FTScript - Setting up the Firstrade Tampermonkey scripts on a new PC

Using Firefox instead of Chrome, or Firefox on Android? See [README_Firefox.md](README_Firefox.md).

```text
Each script is a pair of files:
  - Tampermonkey/stub/xxx.user.js  = small stub you install in Tampermonkey
  - Tampermonkey/code/xxx.js       = the real code, which the stub loads from GitHub (master) with @require
So you only install the three .user.js stubs. Code changes pushed to master
reach every PC automatically (Tampermonkey re-downloads the @require file).
```

## STEP 1 - Install Tampermonkey in Chrome

```text
1. Sign in to Chrome with your usual profile.
2. Install the Tampermonkey extension from the Chrome Web Store.
3. Go to chrome://extensions, click "Details" under Tampermonkey and turn ON
   "Allow user scripts".
   (If you don't see that toggle, turn ON "Developer mode" at the top right
   of chrome://extensions instead.)
   Without this, the scripts install but never run.
```

## STEP 2 - Install the three scripts

```text
Open each link in Chrome. Tampermonkey shows an install page - click "Install".
```

- **[Install FT Auto Login](https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_auto_login.user.js)** - login only: one-click login, opens the tabs
- **[Install FT Fill Alert](https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_fill_alert.user.js)** - Telegram only: alerts when any order fills + short-leg bid > 0.70 alert + short-leg bids every 5 minutes (ON / OFF buttons on the Home Positions card), /positions /orders /fills /ping
- **[Install FT Home All](https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_home_all.user.js)** - everything on the pages: Order Status, Positions and Place Order cards on Home, CNBC 1D chart + day High / Low

```text
Check the Tampermonkey dashboard: all three should be listed and enabled.
FT Spread Order was removed: if it is still in the dashboard, delete it.
```

## STEP 3 - Create the FLogin bookmark

```text
Add a bookmark named  FLogin  with this URL:
     https://invest.firstrade.com/cgi-bin/login#autologin
Clicking it logs in and opens the market tabs plus Home, Balances, Order Status,
Positions and Options.
```

## STEP 4 - Enter your saved settings again

```text
Tampermonkey stores these values per PC - they do NOT copy over.

  FT Auto Login:
    - Click FLogin. The first time, it asks for your Firstrade username and
      password and saves them in Tampermonkey.
    - Typo? Tampermonkey icon -> FT Auto Login -> "Reset saved Firstrade login",
      then click FLogin again.

  FT Fill Alert:
    - Open Firstrade, then Tampermonkey icon -> FT Fill Alert -> "Set Telegram bot".
    - Enter the bot token and chat ID (from your telegram_config.txt).
    - You should get "Firstrade fill alerts connected" in Telegram.
      Use "Send test Telegram message" to check again any time.
    - You get a message when ANY order fills: opening, closing or stop-loss, partial
      fills too. Stop and closing orders are marked STOP / CLOSE.
    - Fill alerts and the bid > 0.70 alert only run while an Order Status tab is open,
      9:25-16:30 ET, Mon-Fri.
    - The 5-minute short-leg bid message only runs while a Home tab is open, same hours.

  FT Home All: nothing to enter.
```

## STEP 5 - Check it works

```text
  - FLogin logs in and opens all tabs.
  - Positions and Order Status pages: only an Auto-refresh ON / OFF button (bottom-left, every second).
    OFF does not stop the Telegram alerts. All cards are on Home.
  - Every Auto refresh button (these pages and the Home panels) is ON each time the page loads.
    Clicking OFF lasts only until the next reload; it is not remembered.
  - Place Order panel on the Home page (how it works):
    SPX spot shows today's change next to it, e.g. "6850.12 ▲ +12.34 (+0.18%)":
    green when SPX is up today, red when down, black when flat or unknown.
    For now the panel is 10-wide only: the 20w PUT/CALL rows are hidden
    (SHOW_MAIN = false at the top of ft_home_all.js; set it to true to bring them back).
    Cash for Max Contracts: type the cash to size on in the $ box on the "Cash ==>"
    line at the top of Place Order (remembered on this PC). Leave it empty to use
    Firstrade's start-of-day cash. The same line says which one is used.
    Max Contracts (10w) = (cash - reserve) / $1,000, where reserve is the larger of
    $2,000 or $210 x the contracts you can open (stop cash per contract).
    $14,000 -> 11 (11 x $1,000 + 11 x $210 = $13,310).
    (With 20w shown it is sized on 20w the same way: $2,000 margin, $14,000 -> 6.)
    Buttons on each row: F = fill the Firstrade form only. OK = fill the form and
    open Firstrade's Preview (Max Contracts + quote checks); you click Send Order.
    Auto = find the strike, fill, Preview and send (below). The old "Preview order"
    button at the bottom was removed.
    Auto (button on each 10w row): scans the 10w spreads from spot outwards and finds
    the first sell strike where the credit is 0 (sell bid - buy ask <= 0), goes 3
    strikes (15 points) farther out (AUTO_PLACE_AWAY), fills that spread at the
    Credit box price and contracts, runs the Max Contracts and quote checks in
    Preview, and then SENDS the order by itself (one click = one real order).
    If a check fails or Firstrade rejects it, nothing is sent and the reason is shown. Example: puts 7170/7160 at 0.25/0.25 -> credit 0
    -> sells 7155 / buys 7145. ⟲ reset puts the row back to automatic.
    Slow Firstrade quotes: after OK fills a leg's strike, the script waits for
    Firstrade's bid/ask for that leg (up to ~18 s, re-asking it), and Preview
    re-checks both legs first. If Firstrade still says "Quote information for
    leg ... is incomplete or missing", Preview reloads both legs' quotes and
    tries again, up to 3 times, then shows the error.
    OK after Firstrade's own Preview (the page with Edit / Send Order) or after an
    order was sent: the script clicks Firstrade's Edit to get the spread form back
    (or, if that fails / after a sent order, reloads a fresh order form and picks
    Spread), then fills it, so you don't have to pick the strategy again yourself.
    It flips each leg to the other Put/Call and back (Firstrade only loads the
    leg details when that choice changes), after every Firstrade lookup (date list
    after the symbol, strike list after the date or Put/Call - spread and stop-loss
    forms) waits until the list stops changing, waits for the date and strike lists to
    finish reloading (after the Put/Call switch and after the date is set) before
    picking strikes, re-picks a strike if Firstrade redraws the list, waits for the form to settle, forces each leg's quote to
    reload (even when the strike is the same as before), and if anything didn't
    take, resets the form and fills it once more.
    The panel prints this calculation under the cash line.
  - The Home page shows the three FT Home All panels at the left (see below).
  - Telegram test message arrives.
```

## FT HOME ALL - the Home page panels

```text
Open https://invest.firstrade.com/cgi-bin/main#/cgi-bin/home - three panels, top to bottom:

  1) Order Status - today's orders: time, legs, price, status. Refreshes every second.
  2) Positions    - open positions: Symbol, Qty, Cost, Last (last traded price), Bid, Ask,
                    Away, P/L, ✓, Action, OTM %. Sold (short) legs show their Bid in bold,
                    bought (long) legs their Ask in bold. On each sold leg:
                      F = fill a Buy Close stop (not sent)
                      P = fill AND SEND it
                    Title bar button "Bid > 0.70 alert ON / OFF" (from FT Fill Alert): while ON,
                    Telegram gets a message when any sold (short) leg's bid goes above 0.70,
                    repeated every 10 s while it stays above. Click to switch; each switch sends a
                    Telegram confirmation. Shared by all tabs, remembered until clicked again.
                    Default ON. Threshold = SHORT_BID_ALERT at the top of ft_fill_alert.js.
                    Title bar button "5 min bids ON / OFF" (from FT Fill Alert): while ON and a Home
                    tab is open, Telegram gets one message every 5 minutes (9:30, 9:35, ...) with the
                    bid and quantity of every sold (short) option leg. No sold legs = no message.
                    A tab in the background can be up to a minute late. If Positions or Telegram
                    can't be reached it tries again every 30 s. Two Home tabs still send one message.
                    Remembered until clicked again. Default ON. Minutes = BID_UPDATE_MIN at the
                    top of ft_fill_alert.js.
  3) Place Order  - F, OK, P, loop, Auto.
  Under them, Order Form shows Firstrade's own order form while an order is prepared.

Close a panel: click ✕ at the right end of its title bar. A "+ <panel name>" button
appears in the bottom-left corner; click it to bring the panel back. Remembered on this PC.
  - Closing only hides the panel. Auto-sell long leg keeps working if it is ON; the
    "+ Positions" button then turns green and says "Auto-sell ON".
  - Order Form opens again by itself when an order needs it.
  - Place Order can't be closed while Loop / FBS / RP runs (its Stop button is there).
Clicking the title bar itself still folds / unfolds a panel.

Placing an order from Home:
  1. Pick PUT or CALL, contracts and credit.
  2. Click OK (or F). Firstrade's order form opens to the right of the panels.
  3. Check it, then click Send Order on that form yourself (after F, Preview it first).
  4. Click "Hide" to close the form. "Form" on the Place Order panel shows it again.
  P and Auto SEND a real order in one click.

Good to know:
  - Home has no order form, so the script loads the Options page in a hidden frame.
    The first order, and every F / P on a sold leg, takes a few seconds longer for this.
  - All page and card code is in Tampermonkey/code/ft_home_all.js. ft_auto_login.js is
    login only and ft_fill_alert.js is Telegram only (incl. its ON / OFF button on Home).
  - New install: try F or OK with 1 contract first.
```

## Troubleshooting

```text
  - Script not running at all     -> Step 1.3 ("Allow user scripts" / Developer mode).
  - Old code still running         -> Tampermonkey dashboard -> Utilities / script ->
                                      "Check for userscript updates", or reinstall from the link.
  - Changes to settings at the top of a .js file (e.g. SHORT_BID_ALERT) -> edit in the repo,
    push to master, then update as above on each PC.
```

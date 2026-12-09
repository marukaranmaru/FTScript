FTScript - Setting up the Firstrade Tampermonkey scripts on a new PC
=====================================================================
(Using Firefox instead of Chrome, or Firefox on Android? See README_Firefox.txt)

Each script is a pair of files:
  - Tampermonkey/stub/xxx.user.js  = small stub you install in Tampermonkey
  - Tampermonkey/code/xxx.js       = the real code, which the stub loads from GitHub (master) with @require
So you only install the four .user.js stubs. Code changes pushed to master
reach every PC automatically (Tampermonkey re-downloads the @require file).


STEP 1 - Install Tampermonkey in Chrome
---------------------------------------
1. Sign in to Chrome with your usual profile.
2. Install the Tampermonkey extension from the Chrome Web Store.
3. Go to chrome://extensions, click "Details" under Tampermonkey and turn ON
   "Allow user scripts".
   (If you don't see that toggle, turn ON "Developer mode" at the top right
   of chrome://extensions instead.)
   Without this, the scripts install but never run.


STEP 2 - Install the four scripts
---------------------------------
Open each link in Chrome. Tampermonkey shows an install page - click "Install".

  1) FT Auto Login   (one-click login, opens tabs, auto-refresh Positions / Order Status)
     https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_auto_login.user.js

  2) FT Spread Order (SPXW 0DTE credit spread panel on the Options page)
     https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_order.user.js

  3) FT Fill Alert   (Telegram alerts on fills + short-leg bid alert, /positions /orders /fills /ping)
     https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_fill_alert.user.js

  4) FT Home All     (Order Status, Positions and Place Order panels on the Home page)
     https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_home_all.user.js

Check the Tampermonkey dashboard: all four should be listed and enabled.


STEP 3 - Create the FLogin bookmark
-----------------------------------
Add a bookmark named  FLogin  with this URL:
     https://invest.firstrade.com/cgi-bin/login#autologin
Clicking it logs in and opens the market tabs plus Home, Balances, Order Status,
Positions and Options.


STEP 4 - Enter your saved settings again
----------------------------------------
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
    - Alerts only run while an Order Status tab is open, 9:25-16:30 ET, Mon-Fri.

  FT Spread Order and FT Home All: nothing to enter.


STEP 5 - Check it works
-----------------------
  - FLogin logs in and opens all tabs.
  - Positions and Order Status tabs show the Auto-refresh button (ON).
  - The Options page shows the spread order panel (buttons at bottom-left).
    SPX spot shows today's change next to it, e.g. "6850.12 ▲ +12.34 (+0.18%)":
    green when SPX is up today, red when down, black when flat or unknown.
    For now the panel is 10-wide only: the 20w PUT/CALL rows are hidden
    (SHOW_MAIN = false at the top of ft_order.js; set it to true to bring them back).
    Max Contracts (10w) = (start-of-day cash - reserve) / $1,000, where reserve is
    the larger of $1,000 (one spread, so the other side can still be opened) or
    $120 x the spreads you can open (stop loss at $1.20). $14,000 -> 12.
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


FT HOME ALL - the Home page panels
----------------------------------
Open https://invest.firstrade.com/cgi-bin/main#/cgi-bin/home - three panels, top to bottom:

  1) Order Status - today's orders: time, legs, price, status. Refreshes every second.
  2) Positions    - copy of the box on the Positions page. On each sold leg:
                      F = fill a Buy Close stop (not sent)
                      P = fill AND SEND it
  3) Place Order  - copy of the Options page panel: F, OK, P, loop, Auto, SLOrder.

Placing an order from Home:
  1. Pick PUT or CALL, contracts and credit, same as on the Options page.
  2. Click OK (or F). Firstrade's order form opens to the right of the panels.
  3. Check it, then click Send Order on that form yourself (after F, Preview it first).
  4. Click "Hide" to close the form. "Form" on the Place Order panel shows it again.
  P and Auto SEND a real order in one click. SLOrder sends after the second (confirm) click.

Good to know:
  - Home has no order form, so the script loads the Options page in a hidden frame.
    The first order, and every F / P on a sold leg, takes a few seconds longer for this.
  - It is separate from the other scripts: its own copy of the code is in
    Tampermonkey/code/ft_home_all.js. A change to ft_order.js or ft_fill_alert.js
    does not change Home, so make the same change there too if you want it.
  - New install: try F or OK with 1 contract first.


Troubleshooting
---------------
  - Script not running at all     -> Step 1.3 ("Allow user scripts" / Developer mode).
  - Old code still running         -> Tampermonkey dashboard -> Utilities / script ->
                                      "Check for userscript updates", or reinstall from the link.
  - Changes to settings at the top of a .js file (e.g. SHORT_BID_ALERT) -> edit in the repo,
    push to master, then update as above on each PC.

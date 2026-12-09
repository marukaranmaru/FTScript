FTScript - Setting up the Firstrade Tampermonkey scripts in Firefox (from scratch)
=================================================================================

Same four scripts as the Chrome setup (README.txt), installed in Mozilla Firefox.
Works in Firefox on Windows/Mac/Linux, and in Firefox for Android (see Part B).

Each script is a pair of files:
  - Tampermonkey/stub/xxx.user.js  = small stub you install in Tampermonkey
  - Tampermonkey/code/xxx.js       = the real code, loaded from GitHub (master) with @require
You only install the four .user.js stubs. Code pushed to master reaches Firefox
automatically, the same as Chrome.

Firefox keeps its own Tampermonkey storage. Your saved Firstrade login and Telegram
settings from Chrome do NOT carry over - you enter them once more in Step 5.


=====================================================================
PART A - Firefox on a PC
=====================================================================

STEP 1 - Install Firefox
------------------------
1. Download from https://www.mozilla.org/firefox/ and install.
2. Optional: sign in to a Firefox account so bookmarks sync to other devices.


STEP 2 - Install Tampermonkey
-----------------------------
1. Open https://addons.mozilla.org/firefox/addon/tampermonkey/
2. Click "Add to Firefox", then "Add" in the popup.
3. Check the "Pin to toolbar" box (or: puzzle-piece icon -> Tampermonkey -> gear
   -> "Pin to Toolbar") so the Tampermonkey icon is always visible.


STEP 3 - Give Tampermonkey access to websites   (Firefox-only step)
-----------------------------------------------
Firefox can install an add-on without letting it run on sites. Without this,
the scripts install but never run on Firstrade.

1. Go to  about:addons  -> Extensions -> Tampermonkey -> "Permissions" tab.
2. Turn ON "Access your data for all websites".
   (If you see a list of optional permissions instead, turn them all on.)
3. Also on the "Details" tab: "Run in Private Windows" -> Allow, only if you
   use Firstrade in private windows.

(The Chrome step "Allow user scripts / Developer mode" does NOT exist in Firefox.)


STEP 4 - Install the four scripts
---------------------------------
Open each link in Firefox. Tampermonkey shows an install page - click "Install".

  1) FT Auto Login   (one-click login, opens tabs, auto-refresh Positions / Order Status)
     https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_auto_login.user.js

  2) FT Spread Order (SPXW 0DTE credit spread panel on the Options page)
     https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_order.user.js

  3) FT Fill Alert   (Telegram alerts on fills + short-leg bid alert, /positions /orders /fills /ping)
     https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_fill_alert.user.js

  4) FT Home All     (Order Status, Positions and Place Order panels on the Home page)
     https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_home_all.user.js

If a link shows plain code instead of the install page:
  Tampermonkey icon -> Dashboard -> "Utilities" tab -> "Import from URL"
  -> paste the link -> Install.

Check Tampermonkey icon -> Dashboard: all four listed and enabled (green toggle).

Recommended (same as Chrome):
  Dashboard -> Settings -> set "Config mode" to Advanced, then
  - Externals -> Update Interval: Always   (new code from GitHub is picked up on reload)
  - Userscript Update -> Check Interval: every 6 hours (or what you prefer)


STEP 5 - Bookmark and saved settings
------------------------------------
1. Add a bookmark named  FLogin  with this URL:
       https://invest.firstrade.com/cgi-bin/login#autologin
   (Ctrl+Shift+O opens the bookmark library; or press Ctrl+D on the login page
    and edit the URL. Put it on the Bookmarks Toolbar: Ctrl+Shift+B shows it.)

2. FT Auto Login:
   - Click FLogin. The first time, it asks for your Firstrade username and
     password and saves them in Tampermonkey (Firefox only, never in the repo).
   - Typo? Tampermonkey icon -> FT Auto Login -> "Reset saved Firstrade login",
     then click FLogin again.
   - If Firefox asks "Allow invest.firstrade.com to open pop-up windows?" choose
     Allow (Settings -> Privacy & Security -> Permissions -> Block pop-up windows
     -> Exceptions -> add https://invest.firstrade.com).

3. FT Fill Alert:
   - Open Firstrade, then Tampermonkey icon -> FT Fill Alert -> "Set Telegram bot".
     (Or click the Telegram badge at the bottom-left of the Firstrade page.)
   - Enter the bot token and chat ID (from your telegram_config.txt).
   - You should get "Firstrade fill alerts connected" in Telegram.
   - If Tampermonkey asks to allow a cross-origin request to api.telegram.org,
     choose "Always allow domain".

   IMPORTANT - run Telegram alerts in ONE browser only.
   If Chrome and Firefox both have an Order Status tab open, both will poll the
   bot: you get duplicate alerts and the /commands fight each other.
   Either disable FT Fill Alert in the browser you are not using for trading
   (Dashboard -> toggle off), or keep Order Status open in only one browser.

4. FT Spread Order and FT Home All: nothing to enter.


STEP 6 - Check it works
-----------------------
  - FLogin logs in and opens all tabs, landing on Google Finance.
  - Positions and Order Status tabs show the Auto-refresh button (bottom-left, ON).
  - The Positions page shows the positions box and the short-bid alert button.
  - The Options page shows the spread order panel with live bid/ask.
  - The Home page shows the three FT Home All panels (how to use them: README.txt).
  - Telegram test message arrives (FT Fill Alert -> "Send test Telegram message").


Firefox notes
-------------
  - Background tabs: Firefox slows timers in tabs you haven't looked at for a
    while. Auto-refresh and alerts still run, but can lag by a few seconds.
    For the Order Status tab that sends alerts, keeping it in its own window
    (not minimized) keeps it on time.
  - Keep Firefox up to date (Menu -> Help -> About Firefox).


=====================================================================
PART B - Firefox on an Android phone (optional)
=====================================================================
Mobile Chrome has no extensions, but Firefox for Android does.

1. Install "Firefox" from the Google Play Store.
2. Firefox menu (three dots) -> Extensions (or Add-ons) -> find "Tampermonkey"
   -> Add. If it isn't in the short list, open
   https://addons.mozilla.org/android/addon/tampermonkey/ in Firefox.
3. Menu -> Extensions -> Tampermonkey -> make sure it is allowed to run on all
   sites (same as Step 3).
4. Open the four install links from Step 4 in Firefox on the phone and tap Install.
5. Log in to Firstrade, then Menu -> tick "Desktop site".
   The scripts are written for the desktop Firstrade pages; the mobile layout
   will not show the panels.
6. Set the Telegram bot again only if you want alerts from the phone - usually
   leave FT Fill Alert OFF on the phone (one browser only, see above).
7. Pinch-zoom as needed; the order panel is sized for a desktop screen.

Trading from the phone this way is untested - try it with 1 contract first.


Troubleshooting
---------------
  - Scripts not running at all    -> Step 3 (website access permission), and check
                                     the script is enabled in the Dashboard.
  - Install link shows code       -> Dashboard -> Utilities -> Import from URL.
  - Old code still running        -> Dashboard -> select the script -> "Check for
                                     userscript updates", or Settings -> Externals
                                     -> delete the cached file, then reload Firstrade.
  - Duplicate Telegram alerts     -> FT Fill Alert is running in two browsers; turn one off.
  - FLogin opens only one tab     -> allow pop-ups for invest.firstrade.com (Step 5.2).

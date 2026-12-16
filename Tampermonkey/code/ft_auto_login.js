(function () {
    if (window.top !== window) return;   // not inside the hidden order frame (FT Home All order frame)

    /* ---------- CNBC S&P 500 quote page: 1D chart + daily High / Low ---------- */
    if (location.hostname.endsWith('cnbc.com')) return cnbcQuote();
    GM_registerMenuCommand('Reset saved Firstrade login', () => {
        GM_deleteValue('ftUser'); GM_deleteValue('ftPass');
        alert('Saved login cleared. Click FLogin to enter it again.');
    });

    const MAIN = 'https://invest.firstrade.com/cgi-bin/main';
    const EXTRA_TABS = { balances: 'Balances', orders: 'Order Status', positions: 'Positions', options: 'Options' };
    // market tabs, left to right, BEFORE the Firstrade tabs.
    // The FLogin tab itself becomes the first one (it is the leftmost tab).
    const NEWS_TABS = [
        'https://www.marketwatch.com/economy-politics/calendar',
        'https://www.cnbc.com/quotes/.SPX',
        'https://www.cnbc.com/'
    ];
    const REFRESH_MS = 1000;   // auto-refresh interval (Positions + Order Status)

    // pages that auto-refresh -> per-tab memory key
    const REFRESH_PAGES = { acctpositions: 'posRefreshOn', orderstatus: 'ordRefreshOn' };
    // FLogin tab tag -> page that starts ON in that tab
    const START_ON = { positions: 'acctpositions', orders: 'orderstatus' };

    // click a menu item by its exact text (links first), retrying while the page loads
    function clickMenu(label, done) {
        const re = new RegExp('^\\s*' + label + '\\s*$', 'i'), t = Date.now();
        (function tryIt() {
            const el = [...document.querySelectorAll('a')].find(x => re.test(x.textContent)) ||
                [...document.querySelectorAll('li, span, div')]
                    .find(x => x.children.length === 0 && re.test(x.textContent));
            if (el) { el.click(); console.log('FT Auto Login: opened ' + label); return done && done(); }
            if (Date.now() - t < 10000) return setTimeout(tryIt, 300);
            console.log('FT Auto Login: "' + label + '" link not found');
        })();
    }

    /* ---------- Auto-refresh (Positions and Order Status) ----------
       ON by default only in the Positions / Order Status tabs FLogin opens.
       Other tabs (new / duplicated) start OFF. Order Status has a button to toggle; Positions has none.
       The choice is remembered per tab and per page (survives reload, not copied by Duplicate). */
    function setupRefresh(startPage) {
        let timer = null, btn = null, tabState = {};
        const curPage = () => Object.keys(REFRESH_PAGES).find(p => location.hash.includes(p));
        function clickRefresh() {
            if (document.hidden || !curPage()) return;
            const r = document.querySelector('a.but_refresh') ||
                [...document.querySelectorAll('a, span, button, div')]
                    .find(x => x !== btn && /^\s*refresh\s*$/i.test(x.textContent) &&
                        (x.tagName === 'A' || x.tagName === 'BUTTON' || x.children.length <= 1));
            if (r) r.click();
        }
        function render() {
            if (!btn) {
                btn = document.createElement('button');
                Object.assign(btn.style, {
                    position: 'fixed', left: '16px', bottom: '16px', zIndex: 99999,
                    padding: '8px 12px', border: 'none', borderRadius: '6px',
                    color: '#fff', font: '600 13px sans-serif', cursor: 'pointer',
                    boxShadow: '0 2px 6px rgba(0,0,0,.3)'
                });
                btn.onclick = () => { const p = curPage(); if (p) setOn(p, !timer); };
                document.body.appendChild(btn);
            }
            btn.textContent = timer ? '⟳ Auto-refresh ON (' + REFRESH_MS / 1000 + 's)' : '⟳ Auto-refresh OFF';
            btn.style.background = timer ? '#2e7d32' : '#757575';
            btn.style.display = curPage() === 'orderstatus' ? 'block' : 'none';   // no button on Positions
        }
        function apply() {
            const p = curPage(), on = !!(p && tabState[REFRESH_PAGES[p]]);
            clearInterval(timer);
            timer = on ? setInterval(clickRefresh, REFRESH_MS) : null;
            render();
        }
        function setOn(p, on) {
            tabState[REFRESH_PAGES[p]] = on;
            GM_saveTab(tabState);
            apply();
        }
        window.addEventListener('hashchange', apply);
        GM_getTab(t => {
            tabState = t || {};
            if (startPage) { tabState[REFRESH_PAGES[startPage]] = true; GM_saveTab(tabState); }
            apply();
        });
    }

    /* ---------- Main site pages ---------- */
    if (location.pathname.startsWith('/cgi-bin/main')) {
        const go = new URLSearchParams(location.search).get('ftgo');
        if (go) history.replaceState(null, '', location.pathname + location.hash);   // remove the tag
        setupRefresh(START_ON[go] || null);

        // 1) Extra tab opened by this script: open its page
        if (go === 'home') return;
        if (go && EXTRA_TABS[go]) return clickMenu(EXTRA_TABS[go]);

        // 2) First page right after an FLogin login: open all tabs
        const flag = GM_getValue('ftGoBalances', 0);
        if (!flag || Date.now() - flag > 60000) return;
        GM_deleteValue('ftGoBalances');
        // wanted order: Calendar | CNBC S&P 500 | CNBC | Home | Balances | blank | Order Status | Positions | Options
        // This tab is the leftmost one, so it turns into the first market tab at the end;
        // everything else opens to its right.
        const ft = k => MAIN + '?ftgo=' + k + '#/cgi-bin/home';
        const urls = [...NEWS_TABS.slice(1), ft('home'),
            ft('balances'), 'about:blank', ft('orders'), ft('positions'), ft('options')];
        // each new tab is inserted right after this tab, so open them in reverse.
        // CNBC S&P 500 opens last and becomes the active (visible) tab.
        const LAND_ON = NEWS_TABS[1];
        urls.reverse().forEach((url, i) =>
            setTimeout(() => GM_openInTab(url, { active: url === LAND_ON, insert: true }), 700 * i));
        // after the last tab has opened, turn this tab into the first market tab
        setTimeout(() => location.replace(NEWS_TABS[0]), 700 * urls.length + 500);
        return;
    }

    /* ---------- Login page ---------- */
    if (location.hash !== '#autologin') return;
    history.replaceState(null, '', location.pathname + location.search);
    const t0 = Date.now();
    const setVal = (el, v) => {
        el.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
        ['input', 'change', 'keyup', 'blur'].forEach(e => el.dispatchEvent(new Event(e, { bubbles: true })));
    };
    function findFields() {
        const p = document.querySelector('input[type=password]');
        if (!p) return {};
        const scope = p.form || document;
        const texts = [...scope.querySelectorAll('input[type=text], input[type=email], input:not([type])')]
            .filter(x => x.offsetParent !== null);
        const u = scope.querySelector('input[autocomplete=username]') ||
            texts.filter(x => x.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
        const b = [...document.querySelectorAll('button, input[type=submit]')]
            .find(x => /^\s*log\s*in\s*$/i.test(x.innerText || x.value || ''));
        return { u, p, b };
    }
    function login() {
        const { u, p, b } = findFields();
        if (!u || !p || !b) {
            if (Date.now() - t0 < 8000) return setTimeout(login, 250);
            return console.log('FT Auto Login: login form not found');
        }
        let user = (GM_getValue('ftUser') || '').trim(), pass = GM_getValue('ftPass') || '';
        if (!user || !pass) {
            user = (prompt('Firstrade username') || '').trim();
            pass = (prompt('Firstrade password (check carefully, no extra spaces)') || '').trim();
            if (!user || !pass) return;
            GM_setValue('ftUser', user); GM_setValue('ftPass', pass);
        }
        setVal(u, user); setVal(p, pass);
        GM_setValue('ftGoBalances', Date.now());
        setTimeout(() => b.click(), 400);
    }
    setTimeout(login, 1200);

    /* CNBC quote page: switch the chart to 1D and show the day's High / Low in a small box.
       High / Low come from CNBC's quote service; if that fails, from the page's "Day High" / "Day Low"
       stats. The box stays hidden when neither is available. */
    function cnbcQuote() {
        const SYM = decodeURIComponent(location.pathname.split('/quotes/')[1] || '').replace(/\/.*$/, '');
        if (!SYM) return;

        // 1) chart range -> 1D (retry while the chart loads; stop once 1D is picked or after 20s)
        const t = Date.now();
        (function pick1D() {
            const b = [...document.querySelectorAll('button, a, li, span, div')]
                .find(x => x.children.length === 0 && /^\s*1D\s*$/i.test(x.textContent) && x.offsetParent !== null);
            if (b) {
                const active = /active|selected/i.test(b.className + ' ' + (b.parentElement && b.parentElement.className)) ||
                    b.getAttribute('aria-selected') === 'true' || b.getAttribute('aria-pressed') === 'true';
                if (!active) b.click();
                console.log('FT Auto Login: CNBC chart set to 1D');
                return;
            }
            if (Date.now() - t < 60000) setTimeout(pick1D, 500);
            else console.log('FT Auto Login: CNBC 1D button not found');
        })();

        // 2) daily High / Low box
        const box = document.createElement('div');
        Object.assign(box.style, {
            position: 'fixed', right: '16px', top: '90px', zIndex: 99999, display: 'none',
            padding: '8px 12px', borderRadius: '6px', background: 'rgba(0,0,0,.82)', color: '#fff',
            font: '600 14px/1.5 sans-serif', boxShadow: '0 2px 6px rgba(0,0,0,.3)', pointerEvents: 'none'
        });
        (document.body || document.documentElement).appendChild(box);
        const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')); return isFinite(n) && n > 0 ? n : null; };
        const fmt = n => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        let got = false;
        function show(hi, lo) {
            if (hi == null && lo == null) {          // nothing yet: say so (then hide if still nothing after 30 s)
                if (got) return;
                box.innerHTML = '<div style="font-size:11px;opacity:.7">' + SYM + ' today</div><div>High / Low: loading…</div>';
                box.style.display = Date.now() - t < 30000 ? 'block' : 'none';
                return;
            }
            got = true;
            box.innerHTML = '<div style="font-size:11px;opacity:.7">' + SYM + ' today</div>' +
                '<div>High <span style="color:#66bb6a">' + (hi != null ? fmt(hi) : '—') + '</span></div>' +
                '<div>Low&nbsp; <span style="color:#ef5350">' + (lo != null ? fmt(lo) : '—') + '</span></div>';
            box.style.display = 'block';
        }
        // value next to a stats label such as "Day High" / "Day Low"
        function fromPage(label) {
            const re = new RegExp('^\\s*' + label + '\\s*$', 'i');
            const el = [...document.querySelectorAll('span, div, dt, th, li, td')]
                .find(x => x.children.length === 0 && re.test(x.textContent));
            if (!el) return null;
            let v = el.nextElementSibling;
            if (!v && el.parentElement) v = el.parentElement.nextElementSibling;
            return v ? num(v.textContent) : null;
        }
        // "Day Range" / "Today's Range" written as "low - high"
        function rangeFromPage() {
            const el = [...document.querySelectorAll('span, div, dt, th, li, td')]
                .find(x => x.children.length === 0 && /^\s*(day'?s?|today'?s)\s+range\s*$/i.test(x.textContent));
            let v = el && (el.nextElementSibling || (el.parentElement && el.parentElement.nextElementSibling));
            const m = v && v.textContent.match(/([\d,]+\.?\d*)\s*[-–]\s*([\d,]+\.?\d*)/);
            return m ? [num(m[2]), num(m[1])] : [null, null];
        }
        function fromPageBoth() {
            const hi = fromPage('(Day|Today\'?s) High'), lo = fromPage('(Day|Today\'?s) Low');
            if (hi != null || lo != null) return show(hi, lo);
            const r = rangeFromPage(); show(r[0], r[1]);
        }
        function update() {
            if (document.hidden) return;
            GM_xmlhttpRequest({
                method: 'GET', timeout: 8000,
                url: 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=' +
                    encodeURIComponent(SYM) + '&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json',
                onload: r => {
                    let q = null;
                    try { q = JSON.parse(r.responseText).FormattedQuoteResult.FormattedQuote[0]; } catch (e) { }
                    const hi = q && num(q.high), lo = q && num(q.low);
                    if (hi != null || lo != null) show(hi, lo);
                    else fromPageBoth();
                },
                onerror: fromPageBoth,
                ontimeout: fromPageBoth
            });
        }
        show(null, null);
        update();
        setTimeout(update, 5000);
        setInterval(update, 15000);
        document.addEventListener('visibilitychange', update);
    }
})();

// FT Auto Login: login only - fills in the login page and opens the tabs. Page features live in ft_home_all.js,
// Telegram in ft_fill_alert.js.
(function () {
    if (window.top !== window) return;   // not inside the hidden order frame (FT Home All order frame)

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

    /* ---------- Main site pages ---------- */
    if (location.pathname.startsWith('/cgi-bin/main')) {
        const go = new URLSearchParams(location.search).get('ftgo');
        if (go) history.replaceState(null, '', location.pathname + location.hash);   // remove the tag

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

})();

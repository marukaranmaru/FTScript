// FT Home All: everything shown on the pages (Auto Login = login only, Fill Alert = Telegram only)
//   Home page: Order Status, Positions and Place Order cards
//   Positions and Order Status pages: only an Auto-refresh ON / OFF button
//   CNBC .SPX page: 1D chart + day High / Low
// All ids here start with fth-. Home has no order form, so Place Order works on the real Firstrade
// Options page loaded in a frame: F$ = that page's jQuery, FW() = its window. $ = this (Home) page.
(function () {
    if (location.hostname.endsWith('cnbc.com')) {
        if (window.top !== window) return;
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', cnbcQuote); else cnbcQuote();
        return;
    }
    const FRAME = 'fth-order-frame';
    if (window.top !== window) {
        if (!window.name.startsWith(FRAME)) return;
        // Inside our own order frame. FT Spread Order also runs in here: don't let it pick up
        // F / P requests made on the Positions page (it would take over the form while we are filling it).
        const get = Storage.prototype.getItem;
        Storage.prototype.getItem = function (k) { return k === 'ftoFillLeg' ? null : get.call(this, k); };
        return;
    }
    // the stub runs at document-start (for the frame part above): wait for Firstrade's jQuery
    const t0 = Date.now();
    (function wait() {
        if (window.jQuery && document.body && document.readyState !== 'loading') return setTimeout(main, 1000);
        if (Date.now() - t0 < 30000) setTimeout(wait, 200); else console.log('FT Home All: jQuery not found');
    })();

    function main() {
    /* ================= SETTINGS ================= */
    const BUILD = 81;           // shown on the Order Status panel: add 1 on every change (and to ?v= in the stub)
    const ROOT = 'SPXW';
    const DISTANCE = 50;        // short strike distance from SPX spot
    const WIDTH = 20;           // main spread width (long = short -/+ 20), changed with wide ▲▼
    let WIDTH2 = (() => { const v = Number(localStorage.getItem('fthWidth')); return [5, 10, 15, 20, 25].includes(v) ? v : 10; })();   // spread width: the Width dropdown on Place Order (5-25, remembered)
    const AUTO_PLACE_AWAY = 3;  // Auto place: go this many strikes (x STEP points) farther out than the zero-credit strike
    const SHOW_MAIN = false;    // false = 10w only: the 20w PUT/CALL rows are hidden and Max Contracts is sized on 10w.
                                // Set to true to bring the 20w rows back.
    const STEP = 5;             // strike increment used for rounding
    const DEFAULT_QTY = 1;
    const DEFAULT_CREDIT = '0.05';
    const MAX_QTY = 5;          // contracts cap used only until the cash balance is read; after that the cap = 10w Max Contracts
    const LOOP_FILL_WAIT_S = 15;  // ↻ loop: seconds to wait for a fill before treating the order as pending
    const FAST_FILL_WAIT_S = 3;   // FBS / RP: seconds an order may sit open before it counts as pending (then cancel + new order)
    const RP_MAX_REPLACE = 30;    // RP: stop after this many pending→cancel→re-send in a row without a fill
    const LOOP_MAX = 20;          // ↻ loop: hard cap on orders per run
    const LOOP_SEND_WAIT_S = 180; // ↻ loop: how long to wait for you to click Send Order on each preview
    const STOP_PRICE = '1.00';  // stop price for the Buy Close stop on every sold leg
    const STOP_PER = 210;       // stop-loss cash kept per contract
    const MIN_RESERVE = 2000;   // cash always kept back, at least
    // Max Contracts = (cash you type in the Cash box on Place Order - reserve) / margin per spread, where
    //   (Cash box empty: Firstrade's start-of-day cash is used instead)
    // reserve = the larger of: MIN_RESERVE
    //                      or: the stop-loss cash for all the contracts you can open that day (STOP_PER each)
    /* ============================================ */

    const $ = window.jQuery;
    if (!$) return console.log('FT Home All: jQuery not found');
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const log = (...a) => console.log('FT Home All:', ...a);
    const onHome = () => /^#?$|^#\/cgi-bin\/home(?:[/?]|$)/.test(location.hash);

    /* ---------- Firstrade Options page in a frame (off-screen until you need to see it) ---------- */
    const FRAME_IDLE_MS = 5 * 60 * 1000;    // close an unused order frame after this long
    let frame = null, frameUsed = 0, formShown = false;
    let fastRun = false;                    // FBS / RP running: shorter pauses between orders
    const FW = () => frame && frame.isConnected ? frame.contentWindow : {};
    const F$ = (...a) => { const jq = FW().jQuery; if (!jq) throw new Error('Firstrade order form not loaded'); return jq(...a); };
    function showForm(on) {
        formShown = !!(on && frame && frame.isConnected);
        if (formShown) hideOldPanel();
        placeFrames();
        $('#fth-dock').css('display', !formShown && onHome() ? 'flex' : 'none');
        $('#fth-formbar').css('display', formShown ? 'flex' : 'none');
    }
    // Where the frames are: full size (Form button), over the slot in the Order Form panel, or off-screen.
    // They stay children of <body> (moving an iframe in the page reloads it) and are only positioned over the slot.
    let cancelFrame = null;                 // Firstrade's Order Status page while an order is being cancelled
    function placeFrames() {
        const off = { left: '-3000px', top: '0', width: '1200px', height: '900px', zIndex: 99998, clipPath: 'none', pointerEvents: 'auto' };
        const cf = cancelFrame && cancelFrame.isConnected ? cancelFrame : null, fr = frame && frame.isConnected ? frame : null;
        if (fr) hideOldPanel();
        $('#fth-closedbar').css('display', !formShown && onHome() ? 'flex' : 'none');
        const $slot = $('#fth-fslot'), was = $slot.hasClass('used'); $slot.toggleClass('used', !!(cf || fr));
        // only as tall as the form needs (140-340 px), unless you dragged the panel to a size of your own
        if (fr && !cf) try { const m = fr.contentDocument.getElementById('maincontent'), h = m ? Math.max(140, Math.min(340, Math.round(m.scrollHeight * .9) + 16)) : 200;
            if (Math.abs(h - (parseFloat($slot[0].style.height) || 0)) > 8) $slot.css('height', h + 'px'); } catch (e) {}
        let spot = null;
        if (!formShown && onHome() && $slot.is(':visible')) {
            const r = $slot[0].getBoundingClientRect(), b = $('#fth-box-form')[0].getBoundingClientRect();
            const cut = { t: Math.max(0, b.top - r.top, -r.top), b: Math.max(0, r.bottom - b.bottom, r.bottom - innerHeight), l: 0, r: Math.max(0, r.right - b.right) };
            if (r.height - cut.t - cut.b > 4) spot = { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', zIndex: 100000,
                clipPath: `inset(${cut.t}px ${cut.r}px ${cut.b}px ${cut.l}px)`, pointerEvents: busy || autoBusy || cancelling || resizing ? 'none' : 'auto' };
        }
        const put = (f, st, css) => { Object.assign(f.style, st, { borderWidth: css }); };
        if (fr) {
            if (formShown) put(fr, { ...off, left: '16px', top: '48px', width: 'calc(100vw - 32px)', height: 'calc(100vh - 64px)' }, '2px');
            else put(fr, spot && !cf ? spot : off, '0');
            compactFrame(fr, !!spot && !formShown);
        }
        if (cf) put(cf, spot || off, '0');
    }
    let resizing = false;
    // Make Firstrade's page compact inside the panel: the site header / menus are moved aside (not display:none, so
    // nothing that checks visibility changes) and the order form gets the whole width. Anything order-related stays.
    function compactFrame(f, on) {
        try {
            const d = f.contentDocument, main = d && d.getElementById('maincontent'); if (!main || !d.head) return;
            d.documentElement.classList.toggle('fth-c', on);
            if (d.getElementById('fth-cs')) return;
            const st = d.createElement('style'); st.id = 'fth-cs';
            st.textContent = 'html.fth-c{zoom:.85}html.fth-c .fth-aside{position:absolute!important;left:-99999px!important;right:auto!important;top:0!important}' +
                'html.fth-c .fth-wide{margin:0!important;padding:0!important;width:100%!important;max-width:none!important;min-width:0!important;float:none!important}html.fth-c #maincontent{padding:0 6px!important}';
            d.head.appendChild(st);
            const keep = '#opt_choice,#optionorderpageerror,.msg_bg,#sp_preview,#sp_confirmed,#optionsB_0,#optionsB_1,[id^="option_"],[id^="optionorder"]';
            for (let e = main; e && e !== d.body; e = e.parentElement) {
                e.classList.add('fth-wide');
                for (const x of e.parentElement.children)
                    if (x !== e && !/^(SCRIPT|STYLE|LINK)$/.test(x.tagName) && x.getClientRects().length && !x.matches(keep) && !x.querySelector(keep)) x.classList.add('fth-aside');
            }
        } catch (e) { log('compact form', e); }
    }
    function openFormPanel() {              // unfold the Order Form panel, also when it was closed with ✕ (the page is never scrolled)
        const b = document.getElementById('fth-box-form'); if (!b || formShown) return;
        b.classList.remove('fth-min', 'fth-closed'); closedBar(); placeFrames();
    }
    function closeForm() { showForm(false); if (frame) frame.remove(); frame = null; }
    // FT Spread Order's own panel must not show inside the frame: it would be a second set of live order buttons
    function hideOldPanel() {
        const d = FW().document;
        if (!d || !d.head || d.getElementById('fth-hide')) return;
        const st = d.createElement('style');
        st.id = 'fth-hide'; st.textContent = '#fto-panel{display:none!important}';
        d.head.appendChild(st);
    }
    async function orderForm(fresh) {       // order page loaded and ready; fresh = always reload it
        frameUsed = Date.now();
        setTimeout(openFormPanel, 0);
        if (fresh) closeForm();
        if (!frame || !frame.isConnected) {
            frame = document.createElement('iframe');
            frame.name = frame.id = FRAME;
            frame.src = '/cgi-bin/main#/cgi-bin/option_order';
            Object.assign(frame.style, { position: 'fixed', zIndex: 99998, border: '2px solid #1565c0', background: '#fff' });
            showForm(false);
            document.body.appendChild(frame);
            status('Opening the Firstrade order form…');
            try { await waitFor(() => F$('#opt_choice').is(':visible'), 20000, 'the Firstrade order form (logged out?)'); }
            catch (e) { closeForm(); throw e; }
            hideOldPanel();
            await sleep(300);
            return;
        }
        try {
            if (!FW().location.hash.includes('option_order') && FW().headerChange) FW().headerChange('/cgi-bin/option_order');
            await waitFor(() => F$('#opt_choice').length, 12000, 'the Firstrade order form (logged out?)');
        } catch (e) { closeForm(); throw e; }
    }
    const SPOT_MS = 1000;           // SPX spot refresh interval
    const QUOTE_MS = 1000;          // bid/ask refresh interval for the 4 spread rows
    const PLAN_MS = 1000;           // cash + positions refresh for the plan box
    let busy = false, lastFill = null, curSpot = NaN, goodSym = null, spotTimer = null, spotBusy = false, quoteTimer = null, quoteBusy = false, quoteWarned = false;
    // per row: 'P' / 'C' = main (20w) row, 'P2' / 'C2' = 10w row
    const fixedK = { P: null, C: null, P2: null, C2: null };   // sell strike you picked (▲▼ or dropdown); null = automatic
    const autoK = { P: null, C: null, P2: null, C2: null };    // automatic: farthest sell strike whose natural credit >= Credit box
    const AUTO_SCAN_S = 15;                // how often the automatic strike is re-scanned
    const AUTO_RANGE = 200;                // scan sell strikes up to this many points from spot
    let width = WIDTH;              // current spread width, changed with the Width ▲▼ arrows
    const MAX_WIDTH = 50;

    async function waitFor(fn, ms = 8000, label = '', poll = fastRun ? 40 : 150) {
        const t = Date.now();
        while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch (e) {} await sleep(poll); }
        throw new Error('timeout waiting for ' + label);
    }
    const etNow = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
    function todayET() {
        const d = etNow();
        return String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0') + '/' + d.getFullYear();
    }
    const strikeVal = n => n.toFixed(3);            // matches option values like "7245.000"
    const hasOpt = (sel, v) => F$(sel + ' option[value="' + v + '"]').length > 0;

    /* ---------- SPX spot ---------- */
    // SPX quote: last price plus today's change (from the change tag, or last minus previous close).
    let chgWarned = false;
    let hlWarned = false;
    function fetchQuote(sym) {
        return new Promise(res => {
            $.ajax({ type: 'GET', url: '/cgi-bin/getxml', timeout: 3000, cache: false, dataType: 'text', data: 'page=quo&quoteSymbol=' + encodeURIComponent(sym) + '&force=0',
                success: x => {
                    try {
                        const doc = typeof x === 'string' ? new DOMParser().parseFromString(x, 'text/xml') : x;
                        const q = doc.getElementsByTagName('quote')[0];
                        if (!q) return res(null);
                        const tags = {};
                        for (const t of q.getElementsByTagName('*')) tags[t.tagName.toLowerCase()] = (t.textContent || '').replace(/[,%$\s]/g, '');
                        const num = names => { for (const n of names) { const v = parseFloat(tags[n]); if (!isNaN(v)) return v; } return NaN; };
                        const last = num(['last']);
                        if (!(last > 1000 && last < 30000)) return res(null);
                        let chg = num(['change', 'chg', 'netchange', 'netchg', 'net_change', 'net']);
                        if (isNaN(chg)) { const pc = num(['prevclose', 'prev_close', 'previousclose', 'previous_close', 'pclose', 'yclose', 'close']);
                                          if (pc > 1000 && pc !== last) chg = last - pc; }
                        let pct = num(['changepercent', 'change_percent', 'pctchange', 'pct_change', 'chgpct', 'percentchange', 'percent', 'pct']);
                        if (isNaN(pct) && !isNaN(chg)) pct = chg / (last - chg) * 100;
                        if (isNaN(chg) && !chgWarned && (chgWarned = true)) log('SPX quote has no change field — raw:', String(x).slice(0, 800));
                        const hi = num(['high', 'dayhigh', 'day_high', 'todayhigh', 'today_high', 'hi', 'highprice', 'high_price']);
                        const lo = num(['low', 'daylow', 'day_low', 'todaylow', 'today_low', 'lo', 'lowprice', 'low_price']);
                        if ((isNaN(hi) || isNaN(lo)) && !hlWarned && (hlWarned = true)) log('SPX quote has no day high/low — raw:', String(x).slice(0, 800));
                        res({ last, chg, pct, hi: hi > 1000 ? hi : NaN, lo: lo > 1000 ? lo : NaN });
                    } catch (e) { res(null); }
                }, error: () => res(null) });
        });
    }
    // fallback for today's change: the S&P 500 in the page header, e.g. "6,850.12 +12.34 (+0.18%)"
    function spxHeaderChange() {
        const nums = ($('#mkt-ind-qt-sp500').text() || '').replace(/,/g, '').match(/[+-]?\d+(\.\d+)?/g) || [];
        const signed = nums.slice(1).map(parseFloat);
        return { chg: signed.length ? signed[0] : NaN, pct: signed.length > 1 ? signed[1] : NaN };
    }
    // option quote: bid/ask for one leg. Symbol like SPXW261204P07240000 (same format Firstrade uses on Order Status)
    function occSym(side, strike) {
        const d = etNow();
        return ROOT + String(d.getFullYear()).slice(2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') +
               side + String(Math.round(strike * 1000)).padStart(8, '0');
    }
    function optQuote(side, strike) {
        const sym = occSym(side, strike);
        return new Promise(res => {
            $.ajax({ type: 'GET', url: '/cgi-bin/getxml', timeout: 4000, cache: false, dataType: 'text',
                data: 'page=quo&quoteSymbol=' + encodeURIComponent(sym) + '&force=0',
                success: x => {
                    try {
                        const doc = new DOMParser().parseFromString(x, 'text/xml');
                        const q = doc.getElementsByTagName('quote')[0];
                        const tag = n => { const e = q && [...q.getElementsByTagName('*')].find(t => t.tagName.toLowerCase() === n);
                                           return e ? parseFloat(e.textContent.replace(/,/g, '')) : NaN; };
                        const bid = tag('bid'), ask = tag('ask');
                        if (isNaN(bid) && isNaN(ask) && !quoteWarned && (quoteWarned = true)) log('option quote not understood for', sym, '— raw:', String(x).slice(0, 600));
                        res({ sym, bid, ask });
                    } catch (e) { log('option quote error', sym, e); res({ sym, bid: NaN, ask: NaN }); }
                }, error: (xhr, st) => { log('option quote request failed', sym, st); res({ sym, bid: NaN, ask: NaN }); } });
        });
    }
    const fmt = v => isNaN(v) ? 'n/a' : v.toFixed(2);

    async function getSpot() {
        const syms = ['$SPX', 'SPX', '$SPX.X', '.SPX'];
        if (goodSym) syms.sort((a, b) => (b === goodSym) - (a === goodSym));   // try the one that worked first
        for (const s of syms) {
            const q = await fetchQuote(s);
            if (q) {
                goodSym = s;
                let { chg, pct } = q;
                if (isNaN(chg)) ({ chg, pct } = spxHeaderChange());
                return { spot: q.last, chg, pct, hi: q.hi, lo: q.lo, src: 'quote ' + s };
            }
        }
        const hdr = $('#mkt-ind-qt-sp500').contents().first().text().replace(/,/g, '');   // page header S&P 500
        const v = parseFloat(hdr);
        return v > 1000 ? { spot: v, ...spxHeaderChange(), src: 'page header (may lag)' } : null;
    }

    /* ---------- strikes ---------- */
    function calc(side, spot, w = width) {
        const key = side + (w === WIDTH2 && (!SHOW_MAIN || WIDTH2 !== width) ? '2' : '');
        if (side === 'P') { const short = fixedK[key] ?? autoK[key] ?? Math.floor((spot - DISTANCE) / STEP) * STEP; return { short, long: short - w }; }
        const short = fixedK[key] ?? autoK[key] ?? Math.ceil((spot + DISTANCE) / STEP) * STEP; return { short, long: short + w };
    }
    const itm = (side, short, spot) => side === 'P' ? short >= spot : short <= spot;
    function nudge(side, d) {                          // ▲▼ move both rows of this side by 5
        const spot = curSpot;
        if (!(spot > 1000)) return;
        const rows = [[side, width], [side + '2', WIDTH2]], next = {};
        for (const [key, w] of rows) {
            next[key] = calc(side, spot, w).short + d;
            if (itm(side, next[key], spot)) { status('✖ short strike would be at/through spot', 'err'); return; }   // never in the money
        }
        for (const [key] of rows) fixedK[key] = next[key];
        recompute();
    }
    function pickStrike(key, v) { fixedK[key] = v; recompute(); }
    function resetStrike(key) { fixedK[key] = null; recompute(); }

    // sell-strike dropdown: out-of-the-money strikes, 5 apart, up to 200 points from spot
    function fillSelect(side, sel, spot, short) {
        const $s = $(sel);
        if ($s.is(':focus')) return;                   // don't touch it while you are choosing
        const near = side === 'P' ? Math.ceil(spot / STEP) * STEP - STEP : Math.floor(spot / STEP) * STEP + STEP;
        const list = [];
        for (let i = 0; i <= 200 / STEP; i++) list.push(side === 'P' ? near - i * STEP : near + i * STEP);
        if (!list.includes(short)) list.push(short);
        list.sort((a, b) => side === 'P' ? b - a : a - b);
        const key = list.join(',');
        if ($s.data('key') !== key) $s.html(list.map(k => `<option value="${k}">${k}</option>`).join('')).data('key', key);
        $s.val(String(short));
    }

    /* ---------- form helpers (page context, uses Firstrade's own jQuery handlers) ---------- */
    const setVal = (sel, v, evs = ['change']) => { const e = F$(sel); e.val(v); evs.forEach(x => e.trigger(x)); };
    const pick = sel => F$(sel).prop('checked', true).trigger('click').trigger('change');

    /* ---------- Firstrade form quotes (bid/ask shown on the order form for each leg) ---------- */
    const QUOTE_TRIES = [3000, 4000, 5000, 6000];   // ms to wait on each try (about 18 s in all); Firstrade can be slow
    // visible text only (innerText): hidden parts like the old preview details still contain the strike
    // and made a leg look quoted when it wasn't
    const legQuoted = (strike, side) => (((F$('#maincontent')[0] || {}).innerText) || '').replace(/\s+/g, ' ').toUpperCase()
        .includes(strike.toFixed(2) + ' ' + (side === 'P' ? 'PUT' : 'CALL'));
    // re-ask Firstrade for one leg's quote: fire change again; from the 3rd try, switch the strike away and back
    async function kickQuote(sel, val) {
        const alt = F$(sel + ' option').filter((i, o) => o.value && o.value !== val).first().val();
        if (alt) { setVal(sel, alt); await sleep(400); await formSettled(3000); }
        setVal(sel, val);
        await sleep(300);
    }
    // set one leg's strike and wait until Firstrade shows its quote; true when the quote is there
    async function setStrike(sel, val, strike, side, alreadySet = false) {
        // same strike as already on the form (e.g. after Edit): Firstrade won't reload its quote, so switch away and back
        if (!alreadySet) { if (F$(sel).val() === val) await kickQuote(sel, val); else setVal(sel, val); }
        for (let i = 0; i < QUOTE_TRIES.length; i++) {
            if (F$(sel).val() !== val) {                             // list was redrawn and our strike dropped: wait for it, set again
                try { await waitFor(() => hasOpt(sel, val), 4000, 'strike ' + val); } catch (e) { if (FW().getStrike) FW().getStrike(sel.slice(-1)); }
                setVal(sel, val);
            }
            try { await waitFor(() => legQuoted(strike, side) && F$(sel).val() === val, QUOTE_TRIES[i], 'quote ' + strike); return true; }
            catch (e) {
                if (i === QUOTE_TRIES.length - 1) break;
                log('no Firstrade quote yet for', strike, '— try', i + 2);
                status(`Waiting for Firstrade to load the ${strike} quote… (try ${i + 2} of ${QUOTE_TRIES.length})`, 'warn');
                if (i < 1) F$(sel).trigger('change'); else await kickQuote(sel, val);
            }
        }
        return false;
    }
    // before Preview: make sure both legs on the form have their quote; reload any that are missing
    async function ensureFormQuotes(side) {
        const legs = [['#option_strike2', F$('#option_strike2').val()], ['#option_strike3', F$('#option_strike3').val()]];
        const missing = [];
        for (const [sel, val] of legs) {
            const strike = parseFloat(val);
            if (!(strike > 0) || legQuoted(strike, side)) continue;
            if (!(await setStrike(sel, val, strike, side, true))) missing.push(strike);
        }
        return missing;
    }

    // Make sure the Spread order form is on screen and editable. After Firstrade's own Preview
    // (order details with Edit / Send Order) the form is gone: click Edit to get it back.
    // If that doesn't work, or after a sent order, reload the order page and pick Spread again.
    async function ensureSpreadForm() {
        const ready = () => F$('#optionsB_1').is(':visible') && F$('#option_strike2').is(':visible') && F$('#option_strike3').is(':visible');
        if (F$('#opt_choice').val() === 'SP' && ready()) return;
        const leftForm = () => F$('#sp_preview').is(':visible') || F$('#sp_confirmed').is(':visible') || F$('.previewonly1').is(':visible') ||
                               F$('.submittedonly1').is(':visible') || F$('#optionorder_preview_content').is(':visible') ||
                               F$('#optionorder_submitted_content').is(':visible') || !F$('#opt_choice').is(':visible');
        // On Firstrade's review step (order details with Edit / Send Order): click its Edit button,
        // which brings the spread form back
        const editBtn = [...FW().document.querySelectorAll('#sp_preview a, #sp_preview button, #sp_preview input, #optionsB_1 a, #optionsB_1 button, #optionsB_1 input, ' +
                                                      '#optionorder_preview_content a, #optionorder_preview_content button, #optionorder_preview_content input, ' +
                                                      '#maincontent a, #maincontent button, #maincontent input[type=button]')]
            .find(e => F$(e).is(':visible') && /^\s*edit(\s*order)?\s*$/i.test(e.textContent || e.value || ''));
        if (editBtn && !F$('#sp_confirmed').is(':visible') && !F$('.submittedonly1').is(':visible')) {
            status('Back to the spread form (Edit)…');
            log('review step — clicking Firstrade Edit');
            editBtn.click();
            try { await waitFor(ready, 5000, 'spread form after Edit'); await sleep(300); if (F$('#opt_choice').val() === 'SP') return; }
            catch (e) { log('Edit did not bring the form back — reloading the order page'); }
        }
        if (leftForm() && FW().headerChange) {   // fallback (and after a sent order): reload the order page
            status('Back to a fresh order form…');
            log('order form not editable (preview/confirmation step) — reloading the order page');
            FW().headerChange('/cgi-bin/option_order');
            if (!fastRun) await sleep(800);
            await waitFor(() => F$('#opt_choice').is(':visible') && !F$('#sp_preview').is(':visible') && !F$('.previewonly1').is(':visible'), 10000, 'a fresh order form', fastRun ? 50 : 150);
            if (!fastRun) await sleep(500);
        }
        if (F$('#opt_choice').val() === 'SP' && !ready()) {      // Spread already picked but no form: pick another strategy, then Spread
            const other = F$('#opt_choice option').filter((i, o) => o.value && o.value !== 'SP').first().val();
            if (other) { setVal('#opt_choice', other); await sleep(400); }
        }
        if (F$('#opt_choice').val() !== 'SP') setVal('#opt_choice', 'SP');
        await waitFor(ready, 6000, 'Spread form');
    }

    // wait until Firstrade stops changing the spread form (values unchanged for ~0.6 s, at most 4 s)
    const FILL_TRIES = 2;
    const SPREAD_SELS = ['#option_transactionType2', '#option_transactionType3', '#option_contracts2', '#option_contracts3',
                         '#option_underlyingsymbol2', '#option_underlyingsymbol3', '#option_expdate2', '#option_expdate3',
                         '#option_strike2', '#option_strike3'];
    const SINGLE_SELS = ['#option_transactionType1', '#option_contracts1', '#option_underlyingsymbol1', '#option_expdate1', '#option_strike1'];
    // every dropdown that Firstrade looks up (date list after the symbol, strike list after the date or Put/Call)
    // is followed by this wait, so we never pick from a list that is still being replaced
    async function formSettled(maxMs = 4000, sels = SPREAD_SELS) {
        const snap = () => sels.map(sel => F$(sel).val() + '|' + F$(sel + ' option').length + '|' + F$(sel + ' option').first().val()).join(';') +
                           ';' + F$('#optionsB_1').is(':visible') + F$('#optionsB_0').is(':visible');
        const t0 = Date.now(); let last = snap(), same = 0;
        await sleep(300);
        while (Date.now() - t0 < maxMs) {
            await sleep(200);
            const now = snap();
            if (now === last) { if (++same >= 3) return; } else { same = 0; last = now; }
        }
    }

    // fill() keeps the buttons locked for 1.5 s after it ends; wait for that before Preview,
    // otherwise Preview sees "busy" and silently does nothing
    async function waitIdle(maxMs = 4000) { const t0 = Date.now(); while (busy && Date.now() - t0 < maxMs) await sleep(100); }

    // Open / Close on Place Order (one checkbox): ticked = Open a spread (credit); unticked = Close the spread
    // at the strikes shown (Buy Close the sold leg, Sell Close the bought leg) for a debit
    let poClose = false;
    const legsTxt = (close, side, k, qty, px) => close
        ? `BUY CLOSE ${ROOT} ${k.short}${side} / SELL CLOSE ${k.long}${side} x${qty} @ ${px} debit`
        : `SELL ${ROOT} ${k.short}${side} / BUY ${k.long}${side} x${qty} @ ${px} cr`;
    // closing: Positions must hold the sold leg (short) and the bought leg (long) for at least qty
    async function closeCheck(side, k, qty) {
        const doc = await fetchDoc('/cgi-bin/acctpositions');
        if (!doc.querySelector('.positions, #option_positiontable, tr.header_total')) return 'could not read Positions';
        const today = todayET(); let sh = 0, lg = 0;
        for (const p of parsePositions(doc).pos) {
            const o = optOf(p.raw); if (!o || o.root !== ROOT || o.exp !== today || o.sd !== side) continue;
            const q = Number(p.qty.replace(/,/g, ''));
            if (o.K === k.short) sh += q; if (o.K === k.long) lg += q;
        }
        if (-sh < qty) return `Positions has ${Math.max(0, -sh)} sold ${k.short}${side} to close, not ${qty}`;
        if (lg < qty) return `Positions has ${Math.max(0, lg)} bought ${k.long}${side} to close, not ${qty}`;
        return null;
    }
    function setPoMode(close) {
        poClose = close; lastFill = null;
        $('#fth-mode').prop('checked', !close); $('#fth-modelbl').text(close ? 'Close' : 'Open').css('color', close ? '#b71c1c' : '#1b5e20');
        $('#fth-crlbl').text(close ? 'Debit' : 'Credit');
        $('.fth-auto, .fth-loop, .fth-best, .fth-rp').prop('disabled', close).css('opacity', close ? .4 : 1);   // these only open spreads
        status(close ? 'CLOSE: both P buttons close the spread (Buy Close the sold leg, Sell Close the bought leg) for a DEBIT.' : 'OPEN: both P buttons open a new spread for a credit.', close ? 'warn' : 'info');
    }
    // ov (white P line): { k: {short, long}, qty, credit } used instead of the panel's strikes / contracts / price
    async function fill(side, w = width, ov = null) {
        if (busy) return; busy = true; setButtons(false); lastFill = null;
        try {
            await orderForm();
            const qty = ov ? ov.qty : parseInt($('#fth-qty').val(), 10);
            const credit = ov ? ov.credit : $('#fth-credit').val().trim();
            if (!(qty >= 1 && (poClose || limitOverride || qty <= qtyMax()))) throw new Error('contracts must be 1-' + qtyMax());   // closing: Positions is checked instead
            if (!(parseFloat(credit) > 0 && parseFloat(credit) < w)) throw new Error('bad credit ' + credit);
            const et = etNow(), hm = et.getHours() * 100 + et.getMinutes();
            if (!poClose && hm >= 1400) status('⚠ After 2:00 pm ET Firstrade blocks opening same-day options; preview will likely be rejected.', 'warn');

            // spot: the panel refreshes it every second, so use that (no lookup wait); fetch only if missing
            let spot = curSpot;
            if (!(spot > 1000)) { const s = await getSpot(); if (!s) throw new Error('could not read SPX'); showSpot(s); spot = s.spot; }
            const k = ov ? ov.k : calc(side, spot, w), exp = todayET(), tag = side === 'P' ? 'PUT' : 'CALL';
            if (!poClose && itm(side, k.short, spot)) throw new Error(`sell strike ${k.short} is at/through SPX ${spot.toFixed(2)}`);
            if (Math.abs(k.short - k.long) !== w) throw new Error('width check failed');
            const quotesP = Promise.all([optQuote(side, k.short), optQuote(side, k.long)]);   // sell-leg bid, buy-leg ask
            const close = poClose, tx2 = close ? 'SC' : 'BO', tx3 = close ? 'BC' : 'SO';
            status(`Filling ${tag} spread: ${legsTxt(close, side, k, qty, credit)}, exp ${exp}…`);
            log('start', { side, spot, ...k, exp, qty, credit });

            // 1) strategy = Spread, with an editable spread form (also after Firstrade's own Preview step)
            await ensureSpreadForm();
            // clear the form only if it was already used (after Edit / an earlier fill); a fresh form is left
            // as it is, so Put/Call isn't reset to Firstrade's default and then changed
            if (FW().OPT && FW().OPT.reset_order && (F$('#option_underlyingsymbol2').val() || F$('#option_underlyingsymbol3').val()))
                FW().OPT.reset_order('sp');

            // 2)-8) fill the legs. Firstrade can still be redrawing the form (e.g. right after Edit),
            // so if anything didn't take, reset the form and fill it once more.
            let sL, sS, q2, q3, quoteWarn, want, sideId, problem;
            for (let attempt = 1; attempt <= FILL_TRIES; attempt++) {
                try {
                    // 2) transactions: leg1 (2) = the long option (Buy Open, or Sell Close when closing),
                    //    leg2 (3) = the short option (Sell Open, or Buy Close when closing)
                    setVal('#option_transactionType2', tx2); setVal('#option_transactionType3', tx3);

                    // 3) contracts + symbol (page syncs the other leg on keyup)
                    setVal('#option_contracts2', String(qty), ['keyup', 'change']);
                    setVal('#option_contracts3', String(qty), ['keyup', 'change']);
                    setVal('#option_underlyingsymbol2', ROOT, ['keyup', 'change', 'blur', 'mouseout']);
                    setVal('#option_underlyingsymbol3', ROOT, ['keyup', 'change', 'blur', 'mouseout']);

                    // Same order as by hand, with no fixed pauses (Karan's rule): the only wait is for the
                    // expiry-date list (slow after the symbol). 4) date, 5) strikes, 6) Put/Call.

                    // 4) expiration = today: wait for the date list (slow), ask for it again if it doesn't come
                    try { await waitFor(() => hasOpt('#option_expdate2', exp) && hasOpt('#option_expdate3', exp), 5000, 'exp dates'); }
                    catch (e) {
                        status('Waiting for Firstrade to load the expiry dates…', 'warn');
                        if (FW().getExpDate) { FW().getExpDate('2'); FW().getExpDate('3'); }
                        await waitFor(() => hasOpt('#option_expdate2', exp) && hasOpt('#option_expdate3', exp), 12000, 'exp ' + exp + ' (no 0DTE today?)');
                    }
                    setVal('#option_expdate2', exp); setVal('#option_expdate3', exp);

                    // 5) strikes: no fixed pause, set them as soon as both values are in the lists
                    // (quotes come after Put/Call; setStrike below sets a strike again if a list reload drops it)
                    sL = strikeVal(k.long); sS = strikeVal(k.short);
                    const strikesIn = () => F$('#option_expdate2').val() === exp && F$('#option_expdate3').val() === exp &&
                                            hasOpt('#option_strike2', sL) && hasOpt('#option_strike3', sS);
                    try { await waitFor(strikesIn, 5000, 'strikes'); }
                    catch (e) {
                        if (F$('#option_expdate2').val() !== exp || F$('#option_expdate3').val() !== exp) { setVal('#option_expdate2', exp); setVal('#option_expdate3', exp); }
                        else if (FW().getStrike) { FW().getStrike('2'); FW().getStrike('3'); }
                        await waitFor(strikesIn, 8000, 'strikes ' + sL + '/' + sS);
                    }
                    setVal('#option_strike2', sL);
                    setVal('#option_strike3', sS);

                    // 6) side: pick Put/Call straight away (no switching back and forth). Not waiting for the
                    // leg quotes here: Preview (OK) checks them and reloads any that are missing.
                    const want2 = side === 'P' ? 'put' : 'call';
                    pick('#option_callputtype2_' + want2); pick('#option_callputtype3_' + want2);
                    quoteWarn = '';

                    // 7) credit (open) or debit (close) + net price
                    if (close) { const r = typeRadio('debit', '#limittype_C3'); if (!r) throw new Error('could not find "Debit" on the form'); pick(r); }
                    else pick('#limittype_C3');
                    setVal('input[name="netprice_sp"]', credit, ['keyup', 'change']);

                    // 8) read everything back before preview
                    want = {
                        '#option_transactionType2': tx2, '#option_transactionType3': tx3,
                        '#option_contracts2': String(qty), '#option_contracts3': String(qty),
                        '#option_underlyingsymbol2': ROOT, '#option_underlyingsymbol3': ROOT,
                        '#option_expdate2': exp, '#option_expdate3': exp,
                        '#option_strike2': sL, '#option_strike3': sS,
                        'input[name="netprice_sp"]': credit
                    };
                    sideId = side === 'P' ? 'put' : 'call';
                    problem = checkForm(want, sideId, close);
                    if (problem) throw new Error(problem);
                    break;
                } catch (e) {
                    if (attempt >= FILL_TRIES) throw e;
                    log('fill attempt', attempt, 'failed:', e.message, '— filling again');
                    status(`Form not ready yet (${e.message}) — filling again (${attempt + 1} of ${FILL_TRIES})…`, 'warn');
                    await sleep(800);
                    await ensureSpreadForm();
                    if (FW().OPT && FW().OPT.reset_order) FW().OPT.reset_order('sp');
                    await formSettled();
                }
            }

            // form is filled — nothing is sent (F stops here; OK goes on to Preview)
            lastFill = { want, sideId, side, k, qty, credit, close };
            const over = close ? null : limitCheck(side, w, qty);
            status(`✔ Filled: ${legsTxt(close, side, k, qty, credit)}. Click OK to fill and open Preview.` +
                   (over ? '\n⚠ Over limit — Preview will be blocked: ' + over : ''), over ? 'err' : 'ok');
            // bid/ask line added when the quotes arrive, without holding up the buttons
            quotesP.then(([qs, ql]) => { if (lastFill && lastFill.k === k && $('#fth-status').text().startsWith('✔ Filled')) {
                const nat = qs.bid - ql.ask;
                status(`✔ Filled: ${legsTxt(close, side, k, qty, credit)}.\n` + (close ? '' :
                   `Sell ${k.short}${side} bid ${fmt(qs.bid)} · Buy ${k.long}${side} ask ${fmt(ql.ask)} → natural ${isNaN(nat) ? 'n/a' : (nat >= 0 ? 'credit ' : 'debit ') + Math.abs(nat).toFixed(2)}\n`) +
                   `Form filled (nothing sent). Click OK to fill and open Preview.` + quoteWarn + (over ? '\n⚠ Over limit — Preview will be blocked: ' + over : ''),
                   over ? 'err' : quoteWarn ? 'warn' : 'ok'); } }).catch(() => {});
            log('filled', { side, ...k, exp, qty, credit, spot });
        } catch (e) {
            status('✖ ' + e.message, 'err'); log('ERROR', e);
        } finally {
            busy = false; setButtons(true);
        }
    }

    /* ---------- 🛑 Stop-loss: Buy Close STOP 1.00 DAY on every sold leg ---------- */
    const txt = el => el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
    const cellLines = td => td ? td.innerHTML.split(/<br\s*\/?>/i)
        .map(h => h.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim()).filter(Boolean) : [];
    const legKey = (sd, K) => sd + Number(K).toFixed(2);
    async function fetchDoc(url) {
        const html = await (await fetch(url, { credentials: 'same-origin', cache: 'no-store' })).text();
        return new DOMParser().parseFromString(html, 'text/html');
    }
    let otherSold = [];                                 // sold legs with another expiry (not handled)
    async function soldLegs() {                         // today's SPXW short legs from Positions
        const doc = await fetchDoc('/cgi-bin/acctpositions');
        if (!doc.querySelector('.positions, #option_positiontable, tr.header_total')) throw new Error('could not read Positions (logged out?)');
        const today = todayET(), legs = {}; otherSold = [];
        [...doc.querySelectorAll('tr')].filter(tr => tr.querySelector('td.streaming43')).forEach(tr => {
            const m = txt(tr.querySelector('td.streaming52 a') || tr.querySelector('td')).match(/^(\S+)\s+(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Call|Put)/i);
            if (!m || m[1].toUpperCase() !== ROOT) return;
            const qty = parseFloat(txt(tr.querySelector('td.streaming43')).replace(/,/g, ''));
            if (!(qty < 0)) return;
            if (m[2] !== today) { otherSold.push(`${-qty}× ${parseFloat(m[3])}${m[4][0].toUpperCase()} exp ${m[2]}`); return; }
            const sd = m[4][0].toUpperCase(), K = parseFloat(m[3]), k = legKey(sd, K);
            legs[k] = legs[k] || { sd, K, qty: 0 };
            legs[k].qty += -qty;
        });
        return Object.values(legs);
    }
    async function openStops() {                        // working Buy Close stops, per leg (qty)
        const doc = await fetchDoc('/cgi-bin/orderstatus');
        const rows = doc.querySelectorAll('#order_status tbody tr[id]');
        if (!doc.querySelector('#order_status')) return null;   // could not read
        const out = {};
        rows.forEach(tr => {
            const td = tr.querySelectorAll('td');
            if (td.length < 9) return;
            const tx = cellLines(td[1]), qty = cellLines(td[2]), sym = cellLines(td[3]), type = txt(td[4]), cell = td[8].cloneNode(true);
            cell.querySelectorAll('.can, .edi2').forEach(x => x.remove());   // the Cancel link's own text is not the status
            const st = txt(cell);
            if (tx.length !== 1 || !/buy close/i.test(tx[0]) || !/stop/i.test(type)) return;
            if (/bought|sold|filled|cancel|reject|expire/i.test(st)) return;   // only working orders
            const m = (sym[0] || '').match(/^(\S+)\s+(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Call|Put)/i);
            if (!m || m[1].toUpperCase() !== ROOT || m[2] !== todayET()) return;
            const k = legKey(m[4][0].toUpperCase(), m[3]);
            out[k] = (out[k] || 0) + (parseFloat(qty[0]) || 0);
        });
        return out;
    }
    // the Market / Limit radio of the single-order form, found by its label; null if there isn't exactly one
    function typeRadio(otype, refSel = '#option_priceType3') {
        const want = { market: /^market(\s+order)?$/i, limit: /^limit(\s+order)?$/i, debit: /debit/i }[otype];
        const ref = F$(refSel)[0]; if (!ref) return null;
        const label = r => {
            const lb = (r.id && r.ownerDocument.querySelector(`label[for="${r.id}"]`)) || r.closest('label');
            if (lb) return txt(lb);
            for (let n = r.nextSibling; n && n.nodeName !== 'INPUT'; n = n.nextSibling) if (txt(n)) return txt(n);
            return '';
        };
        const all = [...r_group(ref)], hit = all.filter(r => want.test(label(r)));
        if (hit.length !== 1) log(otype, 'price type not found. Choices:', all.map(r => `${r.id}="${label(r)}"`).join(', '));
        return hit.length === 1 ? hit[0] : null;
    }
    const r_group = ref => [...ref.ownerDocument.querySelectorAll('input[type=radio]')].filter(r => r.name === ref.name);
    // where the limit price goes on the single-order form (null if it can't be told for sure)
    function limitInput() {
        const a = [...FW().document.querySelectorAll('#optionsB_0 input')].filter(x => /^(text|number|tel)$/.test(x.type) && /limit_?price|^option_price1$/i.test(x.id));
        if (a.length !== 1) log('limit price box not found. Boxes:', [...FW().document.querySelectorAll('#optionsB_0 input')].map(x => x.id).join(', '));
        return a.length === 1 ? a[0] : null;
    }
    // leg.otype = 'stop' (default) / 'market' / 'limit', leg.price = stop or limit price (default STOP_PRICE).
    // leg.tx = transaction value (default BC = Buy Close)
    async function fillStop(leg) {
        const tx = leg.tx || 'BC', ot = leg.otype || 'stop', price = leg.price || STOP_PRICE;
        const cp = leg.sd === 'P' ? 'put' : 'call', exp = leg.exp || todayET(), sv = strikeVal(leg.K), root = leg.root || ROOT;
        if (F$('#opt_choice').val() !== 'SO') setVal('#opt_choice', 'SO');
        await waitFor(() => F$('#optionsB_0').is(':visible'), 5000, 'Single Order form');
        await formSettled(4000, SINGLE_SELS);
        setVal('#option_transactionType1', tx);
        setVal('#option_contracts1', String(leg.qty), ['keyup', 'change']);
        setVal('#option_underlyingsymbol1', root, ['keyup', 'change', 'blur', 'mouseout']);
        await sleep(300); await formSettled(6000, SINGLE_SELS);   // date list loads after the symbol
        try { await waitFor(() => hasOpt('#option_expdate1', exp), 3000, 'exp'); }
        catch (e) { if (FW().getExpDate) FW().getExpDate('1'); await waitFor(() => hasOpt('#option_expdate1', exp), 6000, 'exp ' + exp); }
        setVal('#option_expdate1', exp);
        await sleep(300); await formSettled(6000, SINGLE_SELS);   // strike list loads after the date
        pick('#option_callputtype1_' + cp);
        await sleep(300); await formSettled(6000, SINGLE_SELS);   // and again after Put/Call
        try { await waitFor(() => hasOpt('#option_strike1', sv), 3000, 'strike'); }
        catch (e) { if (FW().getStrike) FW().getStrike('1'); await waitFor(() => hasOpt('#option_strike1', sv), 6000, 'strike ' + sv); }
        setVal('#option_strike1', sv);
        await sleep(300); await formSettled(4000, SINGLE_SELS);
        if (F$('#option_strike1').val() !== sv) {                  // list redrawn and strike dropped: pick it again
            await waitFor(() => hasOpt('#option_strike1', sv), 6000, 'strike ' + sv); setVal('#option_strike1', sv); await sleep(300);
        }
        const tag = leg.K.toFixed(2) + ' ' + cp.toUpperCase();
        try { await waitFor(() => txt(F$('#optionquoteresult1')[0]).toUpperCase().includes(tag), 4000, 'quote'); }
        catch (e) { if (FW().getSingleOptionquote) FW().getSingleOptionquote('no', '1'); await sleep(1500); }
        const tr = ot === 'stop' ? '#option_priceType3' : typeRadio(ot);
        if (!tr) throw new Error(`could not find "${ot}" on the Firstrade form`);
        pick(tr);                                        // Stop, Market or Limit
        await sleep(200);
        if (ot === 'stop') setVal('#option_stopPrice1', price, ['keyup', 'change']);
        if (ot === 'limit') { const li = limitInput(); if (!li) throw new Error('could not find the limit price box'); setVal(li, price, ['keyup', 'change']); }
        setVal('#option_duration1', '0');               // Day
        setVal('#option_qualifier1', '');
        await sleep(300);
        checkSingle(leg);
    }
    // read the single-order form back; throws if anything isn't what it should be
    function checkSingle(leg) {
        const cp = leg.sd === 'P' ? 'put' : 'call', ot = leg.otype || 'stop', price = leg.price || STOP_PRICE;
        const want = { '#option_transactionType1': leg.tx || 'BC', '#option_contracts1': String(leg.qty), '#option_underlyingsymbol1': leg.root || ROOT,
                       '#option_expdate1': leg.exp || todayET(), '#option_strike1': strikeVal(leg.K), '#option_stopPrice1': price, '#option_duration1': '0' };
        if (ot !== 'stop') delete want['#option_stopPrice1'];
        if (F$('#opt_choice').val() !== 'SO') throw new Error('not on the Single Order form');
        for (const [sel, v] of Object.entries(want)) {
            const got = String(F$(sel).val() || '').toUpperCase();
            if (got !== v.toUpperCase()) throw new Error(`stop form check failed ${sel}: got "${got}", want "${v}"`);
        }
        if (!F$('#option_callputtype1_' + cp).prop('checked')) throw new Error('put/call not set on stop form');
        if (ot === 'limit') { const li = limitInput(); if (!li || li.value !== price) throw new Error('limit price not set'); }
        if (ot !== 'stop') { const r = typeRadio(ot); if (!r || !r.checked) throw new Error(ot + ' order type not selected'); }
        else if (!F$('#option_priceType3').prop('checked')) throw new Error('Stop order type not selected');
    }
    // Firstrade error box on the order page ('' if none)
    const pageError = () => { const e = F$('#optionorderpageerror'); return e.closest('.msg_bg').is(':visible') ? txt(e[0]) : ''; };
    async function freshForm() {                        // back to an empty order form after a submit
        const done = () => F$('.submittedonly1').is(':visible') || F$('.previewonly1').is(':visible') || F$('#optionorder_submitted_content').is(':visible');
        if (!done()) return;
        if (FW().headerChange) FW().headerChange('/cgi-bin/option_order');
        await sleep(800);
        await waitFor(() => F$('#option_transactionType1').length && !done(), 10000, 'a fresh order form');
        await sleep(500);
    }
    async function previewAndSend() {
        F$('#optionorderpageerror').text('');
        F$('#option_previewOrder1')[0].click();                                   // Firstrade Preview
        const p = await waitFor(() => { const e = pageError(); if (e) return { e };
            if (F$('#option_preview_submitOrder1').is(':visible')) return { ok: 1 }; }, 12000, 'order preview');
        if (p.e) throw new Error('Firstrade rejected preview: ' + p.e);
        await sleep(400);
        F$('#option_preview_submitOrder1')[0].click();                            // Send Order (on preview)
        const c = await waitFor(() => { const e = pageError(); if (e) return { e };
            if (F$('.submittedonly1').is(':visible') || F$('#optionorder_submitted_content').is(':visible')) return { ok: 1 }; },
            15000, 'order confirmation (check Order Status!)');
        if (c.e) throw new Error('Firstrade rejected order: ' + c.e);
    }
    async function stopsNeeded() {
        const [legs, stops] = await Promise.all([soldLegs(), openStops()]);
        const need = legs.map(l => ({ ...l, qty: l.qty - ((stops || {})[legKey(l.sd, l.K)] || 0) })).filter(l => l.qty > 0)
                         .sort((a, b) => a.sd === b.sd ? a.K - b.K : a.sd === 'P' ? -1 : 1);
        return { legs, need, orderStatusRead: !!stops };
    }
    const legName = l => `${l.qty}× ${l.K}${l.sd}`;
    let stopArmed = 0, stopArmTimer = null;
    const STOP_LABEL = 'SLOrder';
    function disarm() { stopArmed = 0; clearTimeout(stopArmTimer); $('#fth-stop').text(STOP_LABEL).removeClass('armed'); }

    // click 1: list the sold legs without a working stop. click 2 (within 8 s): send them all, one after another.
    async function stopLoss() {
        if (busy || autoBusy || loop) return;
        const armed = stopArmed && Date.now() - stopArmed < 8000;
        busy = true; setButtons(false);
        try {
            status('🛑 Reading sold legs and working stop orders…');
            const { legs, need, orderStatusRead } = await stopsNeeded();
            if (!orderStatusRead) { disarm(); return status('✖ Could not read Order Status, so existing stops are unknown — not sending (could duplicate). Try again.', 'err'); }
            if (!legs.length) { disarm(); return status(`No sold ${ROOT} legs expiring today (${todayET()}) — nothing to protect.` +
                (otherSold.length ? `\nFound sold legs with another expiry (skipped): ${otherSold.join(', ')}` : ''), otherSold.length ? 'warn' : 'ok'); }
            if (!need.length) { disarm(); return status('✔ Every sold leg already has a working stop.', 'ok'); }
            const list = need.map(legName).join(', ');
            if (!armed) {                                           // first click: confirm
                stopArmed = Date.now();
                $('#fth-stop').text(`Confirm SLOrder (${need.length})`).addClass('armed');
                clearTimeout(stopArmTimer); stopArmTimer = setTimeout(disarm, 8000);
                return status(`🛑 Will send BUY CLOSE · STOP ${STOP_PRICE} · DAY for: ${list}\nClick the red button again within 8 s to send.`, 'warn');
            }
            disarm();
            await orderForm(true);
            const sent = [];
            for (let i = 0; i < need.length; i++) {
                const leg = need[i];
                status(`🛑 ${i + 1}/${need.length}: BUY CLOSE ${legName(leg)} STOP ${STOP_PRICE}… (sent so far: ${sent.join(', ') || 'none'})`, 'warn');
                await freshForm();
                await fillStop(leg);
                await previewAndSend();
                sent.push(legName(leg));
                log('stop sent', leg);
                await sleep(800);
            }
            await freshForm();
            await sleep(1500);
            const after = await stopsNeeded().catch(() => null);
            const left = after && after.orderStatusRead ? after.need.map(legName).join(', ') : '?';
            status(`✔ Sent ${sent.length} stop order${sent.length > 1 ? 's' : ''} (STOP ${STOP_PRICE} DAY): ${sent.join(', ')}` +
                   (left === '' ? '\nOrder Status: every sold leg now has a working stop.' : `\n⚠ Order Status still shows without stop: ${left} (may lag a few seconds — check).`),
                   left === '' ? 'ok' : 'warn');
        } catch (e) {
            disarm(); status('✖ Stop loop stopped: ' + e.message + '\nCheck Order Status before trying again.', 'err'); log('stop error', e);
        } finally { busy = false; setButtons(true); }
    }

    /* ---------- ↻ Loop: fill + Preview the spread, YOU click Send Order, it waits for the fill,
       then previews the next one; stops when an order stays pending ----------
       Click ↻ to start, click it again (Stop) to stop.
       Before every order: fresh positions + Max Contracts check. Stops on: pending, rejected/cancelled, any error,
       Max Contracts reached, or LOOP_MAX orders. */
    let loop = null;                                   // { side, w, btn, stop, armedAt }
    const spErr = () => { const e = F$('#sp_info'); return e.is(':visible') && txt(e[0]) ? txt(e[0]) : pageError(); };
    const spDone = () => F$('#sp_confirmed').is(':visible') || F$('#sp_preview').children().length && F$('#sp_preview').is(':visible') && /submitted|received|order\s*ref/i.test(txt(F$('#sp_preview')[0]));
    async function freshSpreadForm() {
        const busyForm = () => F$('#sp_confirmed').is(':visible') || F$('.submittedonly1').is(':visible') || F$('#optionorder_submitted_content').is(':visible');
        if (!busyForm()) return;
        if (FW().headerChange) FW().headerChange('/cgi-bin/option_order');
        await sleep(800);
        await waitFor(() => F$('#opt_choice').length && !busyForm(), 10000, 'a fresh order form');
        await sleep(500);
    }
    const findSend = () => [...FW().document.querySelectorAll('#optionsB_1 a, #optionsB_1 button, #optionsB_1 input[type=button], #optionsB_1 input[type=submit], #optionorder_preview_content a, #optionorder_preview_content button')]
        .find(e => F$(e).is(':visible') && /send\s*order|place\s*order|submit\s*order/i.test(e.textContent || e.value || ''));
    // open Firstrade's spread preview. If Firstrade says a leg's quote is missing/incomplete,
    // reload both legs' quotes and try again (up to PREVIEW_TRIES times in all).
    const PREVIEW_TRIES = 3;
    async function openPreview(side) {
        for (let t = 1; ; t++) {
            F$('#sp_info').text('').hide();
            F$('#optionorderpageerror').text('');
            if (FW().OPT && FW().OPT.opt_preview) FW().OPT.opt_preview('sp'); else F$('#optionsB_1 a.preview').first().click();
            const p = await waitFor(() => { const e = spErr(); if (e) return { e }; if (findSend()) return { ok: 1 }; }, 12000, 'spread preview');
            if (!p.e) return;
            if (!/quote/i.test(p.e) || t >= PREVIEW_TRIES) throw new Error('Firstrade rejected preview: ' + p.e);
            log('preview: quote missing, reloading quotes', p.e);
            status(`Firstrade: "${p.e}" — reloading the leg quotes and trying Preview again (${t + 1} of ${PREVIEW_TRIES})…`, 'warn');
            for (const sel of ['#option_strike2', '#option_strike3']) {
                const val = F$(sel).val(), strike = parseFloat(val);
                if (!(strike > 0)) continue;
                await kickQuote(sel, val);
                await setStrike(sel, val, strike, side, true);
                await sleep(300);
            }
            await sleep(500);
        }
    }
    async function previewAndWaitForSend() {       // open Preview, then wait for YOU to click Send Order
        const side = F$('#option_callputtype3_put').prop('checked') ? 'P' : 'C';
        await openPreview(side);
        openFormPanel();                               // you check it and click Send Order there
        const t0 = Date.now();
        while (Date.now() - t0 < LOOP_SEND_WAIT_S * 1000) {
            if (loop && loop.stop) return 'stopped';
            const e = spErr(); if (e) throw new Error('Firstrade rejected order: ' + e);
            if (spDone() || F$('.submittedonly1').is(':visible') || F$('#optionorder_submitted_content').is(':visible')) return 'sent';
            await sleep(500);
        }
        return 'timeout';
    }
    async function spreadOrders() {                   // today's spread orders on Order Status: [{id, strikes, status}]
        const doc = await fetchDoc('/cgi-bin/orderstatus');
        if (!doc.querySelector('#order_status')) return null;
        return [...doc.querySelectorAll('#order_status tbody tr[id]')].map(tr => {
            const td = tr.querySelectorAll('td');
            const cell = td[8] && td[8].cloneNode(true); if (cell) cell.querySelectorAll('.can, .edi2').forEach(x => x.remove());   // the Cancel link's text is not the status
            return { id: tr.id, syms: cellLines(td[3]).join(' | ').toUpperCase(), status: cell ? txt(cell) : '' };
        });
    }
    async function waitOutcome(before, k, side, waitS = LOOP_FILL_WAIT_S, pollMs = 1000) {     // find the new order and wait for it to fill
        const cp = side === 'P' ? 'PUT' : 'CALL';
        const mine = o => !before.has(o.id) && o.syms.includes(k.short.toFixed(2) + ' ' + cp) && o.syms.includes(k.long.toFixed(2) + ' ' + cp);
        let seen = null; const t0 = Date.now();
        while (Date.now() - t0 < (waitS + 10) * 1000) {
            const list = await spreadOrders().catch(() => null);
            const o = list && list.find(mine);
            if (o) {
                seen = seen || Date.now();
                if (/cancel|reject|expire/i.test(o.status)) return { state: 'dead', o };
                if (/bought|sold|filled/i.test(o.status) && !/partial/i.test(o.status)) return { state: 'filled', o };
                if (Date.now() - seen > waitS * 1000) return { state: 'pending', o };
            }
            if (loop && loop.stop) return { state: 'stopped', o };
            await sleep(pollMs);
        }
        return { state: seen ? 'pending' : 'unknown' };
    }
    function loopLabel(btn, t, armed) { $(btn).text(t).toggleClass('armed', !!armed); }
    async function runLoop(side, w, btn) {
        const name = `${side === 'P' ? 'PUT' : 'CALL'} ${w}w`, done = [];
        try {
            for (let n = 1; n <= LOOP_MAX; n++) {
                if (loop.stop) { status(`■ Loop ${name} stopped by you after ${done.length} fill(s).`, 'warn'); return; }
                await waitFor(() => !busy, 6000, 'panel ready');
                await orderForm();
                await freshSpreadForm();
                await loadPositions(true);
                const qty = parseInt($('#fth-qty').val(), 10);
                const over = limitCheck(side, w, qty);
                if (over) { status(`■ Loop ${name} done: ${done.length} filled. Next order would break the limit — ${over}`, done.length ? 'ok' : 'err'); return; }
                const before = new Set(((await spreadOrders()) || []).map(o => o.id));
                status(`↻ Loop ${name} #${n}: filling…  (filled so far: ${done.length})`, 'warn');
                await fill(side, w);
                if (!lastFill) throw new Error('form fill failed (see message above)');
                const k = lastFill.k, credit = lastFill.credit;
                status(`↻ Loop ${name} #${n}: Preview ready — SELL ${k.short}${side} / BUY ${k.long}${side} x${qty} @ ${credit} cr.\n` +
                       `👉 Check it and click Send Order on the form. (Filled so far: ${done.length})`, 'warn');
                const sent = await previewAndWaitForSend();
                if (sent !== 'sent') {
                    status(`■ Loop ${name}: order #${n} was not sent (${sent === 'stopped' ? 'stopped by you' : 'no Send within ' + LOOP_SEND_WAIT_S + 's'}). ` +
                           `Filled before it: ${done.length}.`, 'warn');
                    return;
                }
                status(`↻ Loop ${name} #${n}: sent — checking Order Status for the fill…`, 'warn');
                const out = await waitOutcome(before, k, side);
                if (out.state === 'filled') { done.push(`${k.short}/${k.long} x${qty}`); log('loop filled', out.o);
                    status(`✔ Loop ${name} #${n} FILLED — preparing the next order…`, 'ok'); await sleep(800); continue; }
                const msg = { pending: 'is still PENDING — loop stopped, the order is left working',
                              dead: `was ${out.o && out.o.status} — loop stopped`,
                              stopped: 'sent; loop stopped by you',
                              unknown: 'was sent but not found on Order Status — loop stopped, check Order Status' }[out.state];
                status(`■ Loop ${name}: order #${n} (SELL ${k.short}${side} / BUY ${k.long}${side} x${qty}) ${msg}.\nFilled before it: ${done.length}${done.length ? ' — ' + done.join(', ') : ''}`, out.state === 'pending' ? 'warn' : 'err');
                return;
            }
            status(`■ Loop ${name}: reached ${LOOP_MAX} orders (LOOP_MAX) — stopped.`, 'warn');
        } catch (e) {
            status(`✖ Loop ${name} stopped: ${e.message}\nFilled before the error: ${done.length}. Check Order Status.`, 'err'); log('loop error', e);
        } finally {
            loop = null; loopLabel(btn, '↻'); $('.fth-loop').prop('disabled', false).css('opacity', 1);
        }
    }
    function loopClick(btn) {
        if (poClose && !loop) return status('✖ ↻ only opens spreads — tick Open first.', 'err');
        const side = $(btn).data('side'), w = $(btn).data('w') === 'main' ? width : WIDTH2;
        if (loop) {                                    // running → stop request
            if (loop.btn === btn) { loop.stop = true; loopLabel(btn, 'stopping…', true); }
            return;
        }
        if (busy) return;
        loop = { btn, side, w, stop: false };
        loopLabel(btn, 'Stop', true);
        $('.fth-loop').not(btn).prop('disabled', true).css('opacity', .4);
        runLoop(side, w, btn);
    }

    function checkForm(want, sideId, close) {
        for (const [sel, v] of Object.entries(want)) {
            const got = String(F$(sel).val() || '').toUpperCase();
            if (got !== v.toUpperCase()) return `${sel}: got "${got}", want "${v}"`;
        }
        if (!F$('#option_callputtype2_' + sideId).prop('checked') || !F$('#option_callputtype3_' + sideId).prop('checked'))
            return 'put/call radio not set';
        if (close) { const r = typeRadio('debit', '#limittype_C3'); if (!r || !r.checked) return 'Debit not selected'; }
        else if (!F$('#limittype_C3').prop('checked')) return 'Credit not selected';
        return null;
    }

    // Preview button: opens Firstrade's preview screen. You still click Send Order yourself.
    async function preview() {
        if (busy) return;
        if (!lastFill) return status('✖ click an OK button first', 'err');
        busy = true; setButtons(false);
        try {
            status('Checking positions and limit…');
            if (!fastRun) await loadPositions(true);                 // fresh "done" count (FBS / RP keep it fresh themselves)
            const f = lastFill;
            // fill doesn't wait after Put/Call any more, so Firstrade may have reloaded a list and dropped a
            // date or strike: put back any that went missing (only when the wanted value is in the list)
            for (const sel of ['#option_expdate2', '#option_expdate3', '#option_strike2', '#option_strike3'])
                if (F$(sel).val() !== f.want[sel] && hasOpt(sel, f.want[sel])) { log('re-setting', sel, f.want[sel]); setVal(sel, f.want[sel]); }
            const diff = checkForm(f.want, f.sideId, f.close);
            // use what is actually on the Firstrade form now (in case it was edited by hand)
            const side = F$('#option_callputtype3_put').prop('checked') ? 'P' : F$('#option_callputtype3_call').prop('checked') ? 'C' : f.side;
            const w = Math.abs(parseFloat(F$('#option_strike2').val()) - parseFloat(F$('#option_strike3').val()));
            const qty = parseInt(F$('#option_contracts3').val(), 10);
            if (!(w > 0) || !(qty > 0)) return status('✖ Preview blocked: could not read strikes / contracts from the form', 'err');
            const why = f.close ? await closeCheck(side, f.k, qty) : limitOverride ? null : limitCheck(side, w, qty);
            if (why) { status('✖ Preview blocked: ' + why, 'err'); log('preview blocked', why); return; }
            // Firstrade sometimes hasn't loaded a leg's bid/ask yet: reload it before previewing
            status('Checking Firstrade quotes on the form…');
            const missing = fastRun ? [] : await ensureFormQuotes(side);   // FBS / RP: straight to Preview, it retries on a missing quote
            if (missing.length) {
                status(`✖ Preview held: Firstrade still has no quote for ${missing.join(' and ')}. Click Preview again to retry, or click ⟳ on the form.`, 'err');
                log('preview held, no quote for', missing); return;
            }
            await openPreview(side);
            if (diff) status(`⚠ Form was changed since fill (${diff}). Preview opened — check it carefully.`, 'warn');
            else status(`✔ Preview: ${legsTxt(f.close, f.side, f.k, f.qty, f.credit)}. ${f.close ? 'Positions checked' : 'Within limit'}. Review, then click Send Order yourself.`, 'ok');
            log('preview requested', f);
        } catch (e) { status('✖ ' + e.message, 'err'); log('preview error', e); }
        finally { busy = false; setButtons(true); }
    }

    /* ---------- live bid/ask under each spread row ---------- */
    const QROWS = () => [['P', width, '#fth-pq'], ['P', WIDTH2, '#fth-pq2'], ['C', width, '#fth-cq'], ['C', WIDTH2, '#fth-cq2']]
        .filter(([, w, sel]) => SHOW_MAIN || sel.endsWith('2'));
    async function refreshQuotes() {
        if (quoteBusy || document.hidden || !onHome() || !(curSpot > 1000)) return;
        quoteBusy = true; refreshActivity('place', true);
        try {
            const spot = curSpot, need = {}, got = {};
            for (const [sd, w] of QROWS()) { const k = calc(sd, spot, w); need[sd + k.short] = [sd, k.short]; need[sd + k.long] = [sd, k.long]; }
            await Promise.all(Object.entries(need).map(async ([key, [sd, st]]) => { got[key] = await optQuote(sd, st); }));
            const credit = parseFloat($('#fth-credit').val());
            for (const [sd, w, sel] of QROWS()) {
                const k = calc(sd, spot, w), qs = got[sd + k.short], ql = got[sd + k.long];
                if (!qs || !ql) continue;
                const nat = qs.bid - ql.ask, ok = !isNaN(nat) && nat >= credit;
                $(sel).html(`bid <b>${fmt(qs.bid)}</b> · ask <b>${fmt(ql.ask)}</b> → ` +
                    (isNaN(nat) ? '<span style="color:#777">n/a</span>' :
                     `<span style="color:#000">${nat >= 0 ? 'cr' : 'debit'}</span> <b style="color:${ok ? '#1b5e20' : '#b71c1c'}">${Math.abs(nat).toFixed(2)}</b>`));
            }
        } finally { quoteBusy = false; refreshActivity('place', false); }
    }

    /* ---------- position-size plan from the Balances page ---------- */
    let cash = NaN, cashNow = NaN, cashChg = 0;   // cash = start-of-day value used for the plan
    const money = v => '$' + Math.round(v).toLocaleString('en-US');
    let cashBusy = false, posBusy = false;
    // Cash for Max Contracts, typed by you in the Cash box on Place Order (remembered). Empty = Firstrade start-of-day cash.
    const CASH_KEY = 'fthUserCash';
    let userCash = (() => { const v = parseFloat(localStorage.getItem(CASH_KEY)); return v > 0 ? v : NaN; })();
    const planCash = () => userCash > 0 ? userCash : cash;
    async function loadCash() {
        if (cashBusy) return; cashBusy = true; refreshActivity('place', true);
        try {
            const html = await (await fetch('/cgi-bin/acctbalance', { credentials: 'same-origin', cache: 'no-store' })).text();
            const t = new DOMParser().parseFromString(html, 'text/html').body.textContent.replace(/\s+/g, ' ');
            const m = t.match(/Cash Balance\s*\$?\s*(-?[\d,]+\.\d{2})\s*([+-])?\s*\$?\s*([\d,]+\.\d{2})?/i);
            const nb = v => parseFloat(String(v).replace(/,/g, ''));
            cashNow = m ? nb(m[1]) : NaN;
            cashChg = m && m[3] ? (m[2] === '-' ? -1 : 1) * nb(m[3]) : 0;
            cash = cashNow - cashChg;                  // start of day = current - today's change
            if (!m) log('Cash Balance not found on balance page:', t.slice(0, 400));
        } catch (e) { log('balance fetch failed', e); }
        finally { cashBusy = false; refreshActivity('place', false); }
        plan();
    }
    // today's SPXW spreads already open, read from the Positions page.
    // risk = total spread width x contracts per side (e.g. 3 x 10-wide = 30 -> 1.5 in 20w units)
    let risk = { P: NaN, C: NaN }, unpaired = { P: 0, C: 0 }, posTimer = null;
    async function loadPositions(force) {
        if (posBusy && !force) return; posBusy = true; refreshActivity('positions', true); refreshActivity('place', true);
        try {
            const html = await (await fetch('/cgi-bin/acctpositions', { credentials: 'same-origin', cache: 'no-store' })).text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            if (!doc.querySelector('.positions, #option_positiontable, tr.header_total')) {
                log('positions page not recognised:', html.slice(0, 300)); risk = { P: NaN, C: NaN };
                posError('could not read Positions (logged out?)'); return plan();
            }
            if (AR.pos || force) renderPositions(doc);   // Positions auto refresh off: only when you act
            const today = todayET(), rk = { P: 0, C: 0 }, q = { P: 0, C: 0 };
            [...doc.querySelectorAll('tr')].filter(tr => tr.querySelector('td.streaming43')).forEach(tr => {
                const sym = ((tr.querySelector('td.streaming52 a') || tr.querySelector('td')).textContent || '').trim();
                const m = sym.match(/^(\S+)\s+(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Call|Put)/i);
                if (!m || m[1].toUpperCase() !== ROOT || m[2] !== today) return;
                const qty = parseFloat(tr.querySelector('td.streaming43').textContent.replace(/,/g, '')), K = parseFloat(m[3]);
                const sd = m[4][0].toUpperCase();
                if (isNaN(qty)) return;
                // put spread max loss (SPX -> 0) = sum(-qty*K); call spread max loss (SPX -> inf) = sum(qty*K)
                rk[sd] += sd === 'P' ? -qty * K : qty * K;
                q[sd] += qty;
            });
            risk = { P: Math.max(0, rk.P), C: Math.max(0, rk.C) };
            unpaired = q;
        } catch (e) { posError(e.message); log('positions fetch failed', e); risk = { P: NaN, C: NaN }; }
        finally { posBusy = false; refreshActivity('positions', false); refreshActivity('place', false); }
        plan();
    }
    const num = v => Number.isInteger(v) ? String(v) : (Math.round(v * 10) / 10).toFixed(1);
    function limits() {
        const W = SHOW_MAIN ? Math.max(width, WIDTH2) : WIDTH2;
        const per = W * 100;                                  // margin per W-wide spread
        const C = planCash();
        let n = Math.max(0, Math.floor(C / per));
        while (n > 0 && n * per + Math.max(MIN_RESERVE, STOP_PER * n) > C + 1e-9) n--;
        return { W, baseAllowed: n, reserve: Math.max(MIN_RESERVE, STOP_PER * n) };
    }
    // returns null if OK, otherwise the reason this order would break the limit
    function limitCheck(side, w, qty) {
        if (isNaN(planCash())) return 'cash not known (type it in the Cash box) — cannot check limit';
        if (isNaN(risk[side])) return 'positions not read — cannot check limit';
        const { W, baseAllowed } = limits(), name = side === 'P' ? 'PUT' : 'CALL';
        const done = risk[side] / W, add = qty * w / W, after = done + add;
        if (after > baseAllowed + 1e-9)
            return `${name} would be ${num(after)} of max ${baseAllowed} (in ${W}w): done ${num(done)} + this order ${num(add)}` +
                   ` (${qty} × ${w}w). Max you can add now: ${Math.max(0, Math.floor((baseAllowed - done) * W / w + 1e-9))} × ${w}w.`;
        return null;
    }
    // contracts dropdown goes up to the narrowest-spread Max Contracts (e.g. 10w max 10 = 5 x 20w)
    function qtyMax() {
        if (isNaN(planCash())) return MAX_QTY;
        const { W, baseAllowed } = limits();
        return Math.max(1, baseAllowed * W / (SHOW_MAIN ? Math.min(width, WIDTH2) : WIDTH2));
    }
    function qtyOptions(n) {
        const cur = parseInt($('#fth-qty').val(), 10) || DEFAULT_QTY;
        return Array.from({ length: n }, (_, i) => `<option value="${i + 1}"${i + 1 === cur ? ' selected' : ''}>${i + 1}</option>`).join('');
    }
    function syncQtyList() {
        const n = qtyMax(), $s = $('#fth-qtysel');
        if ($s.length && $s.children().length !== n && !$s.is(':focus')) $s.html(qtyOptions(n));
    }
    function plan() {
        const el = $('#fth-plan');
        const ref = '';   // auto-refreshes every PLAN_MS, no manual button needed
        if (isNaN(planCash())) { $('#fth-cashinfo').html('<span style="color:#777">not available — type it in the box</span>' + ref); return el.html(''); }
        const sideLine = (sd, w, allowed) => {
            const name = sd === 'P' ? 'PUT' : 'CALL', col = sd === 'P' ? '#c62828' : '#2e7d32';
            const lbl = `<b class="fth-sl" style="color:${col}">${name}</b>`;
            if (isNaN(risk[sd])) return lbl + `<span class="fth-dc">Done <span style="color:#777">?</span></span><span class="fth-dc" style="color:#777">positions not read</span>`;
            const done = risk[sd] / w, open = allowed - done;
            const warn = unpaired[sd] ? ' <span style="color:#b71c1c" title="short and long contracts do not match">⚠ unpaired legs</span>' : '';
            return lbl + `<span class="fth-dc">Done <b class="fth-num">${num(done)}</b></span>` +
                   `<span class="fth-dc">Open <b class="fth-num" style="color:${open > 0 ? '#1b5e20' : '#b71c1c'}">${open >= 0 ? num(open) : 'over by ' + num(-open)}</b>${warn}</span>`;
        };
        // the plan is sized on the WIDEST spread (e.g. 20w); narrower spreads get the same total width,
        // so 10w max = 20w max x 2. Doing extra 10w can then never eat the room needed for the 20w side.
        const { W, baseAllowed, reserve } = limits();
        const block = (w, cls) => {
            const margin = w * 100, f = W / w;
            const allowed = baseAllowed * f;
            const why = reserve > MIN_RESERVE ? 'stops for ' + baseAllowed + ' × $' + STOP_PER : 'the minimum reserve';
            return `<div class="fth-pl ${cls}" title="Max = (cash − reserve ${money(reserve)}) ÷ ${money(W * 100)} margin per ${W}w spread. Reserve = the larger of ${money(MIN_RESERVE)} or $${STOP_PER} stop cash per contract; now: ${why}.">` +
                `<div class="fth-plh"><b class="fth-plw">${w}w</b> Max Contracts <b class="fth-num" style="color:#0d47a1">${allowed}</b> <span style="color:#888">${w === W ? `(reserve ${money(reserve)})` : `(= ${baseAllowed} × ${W}w)`}</span></div>` +
                sideLine('P', w, allowed) + sideLine('C', w, allowed) + `</div>`;
        };
        const c2 = v => '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        setTimeout(syncQtyList, 0);
        const C = planCash(), mine = userCash > 0;
        // the Cash line (with the box you type in) is not redrawn, so typing is never interrupted: only its info part is
        $('#fth-cashinfo').html(`<b>${c2(C)}</b> <span style="color:#777">${mine ? '(typed by you)' : '(Firstrade start of day)'}</span>` +
            (isNaN(cash) ? '' : ` <span style="color:#777">· Firstrade ${c2(cash)} <span style="color:${cashChg >= 0 ? '#1b5e20' : '#b71c1c'}">${cashChg >= 0 ? '+' : '−'}${c2(cashChg)}</span> = ${c2(cashNow)}</span>`) + ref);
        el.html(
            // the Max Contracts calculation, spelled out for review
            `<div class="fth-cash" style="font-size:11px;color:#555;border-top:1px dashed #e0d9a8">` +
            `Reserve = max(${money(MIN_RESERVE)} minimum, ${baseAllowed} × $${STOP_PER} stops = ${money(STOP_PER * baseAllowed)}) = <b>${money(reserve)}</b><br>` +
            `Max ${W}w = (${money(C)} − ${money(reserve)}) ÷ ${money(W * 100)} = ${((C - reserve) / (W * 100)).toFixed(2)} → <b>${baseAllowed}</b></div>` +
            (SHOW_MAIN ? block(width, 'fth-b1') + (WIDTH2 !== width ? block(WIDTH2, 'fth-b2') : '') : block(WIDTH2, 'fth-b2')));
    }

    /* ---------- dock: the three panels stacked on Home ---------- */
    const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    // strikes stand out everywhere: 7135C, 7135P, 7130/7140C, 7135.00 Call, 7025.00 PUT → <b class="stk">
    const STK_RE = /\b\d{4,5}(?:\.\d+)?(?:\s?\/\s?\d{4,5}(?:\.\d+)?)?\s?(?:PUT|CALL|Put|Call|P|C)\b/g;
    const hiK = html => String(html).replace(STK_RE, m => `<b class="stk">${m}</b>`);
    const pad = (t, n) => { t = String(t); return esc(t.length >= n ? t + ' ' : t.padEnd(n)); };
    const clock = () => etNow().toTimeString().slice(0, 8) + ' ET';
    const shortSym = v => { const m = v.match(/^(\S+)\s+\S+\s+([\d.]+)\s+(Call|Put)/i);
        return m ? `${m[1]} ${parseFloat(m[2])}${m[3][0].toUpperCase()}` : v; };
    /* ---------- the confirmation line, the same for every action on the three cards ----------
       Action · Short strike · Long strike · Contracts · Type · Current credit / debit · Your credit / debit · Away · Total · Expiry
       · [Send] [✕], always these cells in this order, always these words. What can't be changed for an action is a grey box.
       a = { title, legs: [askLeg(...)], text (shown when the legs can't be read), dir: 'credit' / 'debit', qty, max, editQty,
             types ([[value, text]] = choice) or type (text), price, editPrice, note, warn }.
       data = what the Send handler of that card needs. Contracts / price boxes have class q / p, the type choice t.
       Nothing is sent from here. */
    const ASKS = '#fth-oedit, #fth-slask, #fth-pask';
    // role: S = the short (sold) strike of the position, L = the long (bought) one; act = what this order does with it
    const askLeg = (role, act, root, exp, K, sd) => ({ role, act, root, exp, K: Number(K), sd });
    function askLine(sel, a, data) {
        const cell = (name, html, tip) => `<div class="cell"${tip ? ` title="${tip}"` : ''}><i>${name}</i><span>${html}</span></div>`;
        const isMkt = a.types ? a.type === 'market' : /market/i.test(a.type || '');
        const strike = r => a.legs.filter(l => l.role === r).map(l => `<span class="leg">${l.act} <b class="stk${r === 'S' ? ' sold' : ''}">${l.K}${l.sd}</b></span>`).join('') || '—';
        const exps = [...new Set(a.legs.map(l => `${l.root} ${l.exp}`))].join(', ');
        const $a = $(sel);
        $a.data('ask', a).data(data || {}).html('<div class="row">' +
            cell('Action', `<span class="act" style="display:block">${esc(a.title)}</span>`) + cell('Short strike', strike('S')) + cell('Long strike', strike('L')) +
            cell('Contracts', `<input class="q" type="number" min="1"${a.max ? ` max="${a.max}"` : ''} step="1" value="${esc(a.qty)}"${a.editQty ? '' : ' disabled'}>`) +
            cell('Type', a.types ? `<select class="t">${a.types.map(([v, t]) => `<option value="${v}"${v === a.type ? ' selected' : ''}>${t}</option>`).join('')}</select>` : esc(a.type)) +
            cell('Current ' + (a.dir || 'price'), '<span class="nat">…</span>', 'What this order would get (credit) or cost (debit) at the bid / ask right now') +
            cell('Your ' + (a.dir || 'price'), `<input class="p" type="number" min="0.05" step="0.05" value="${esc(a.price)}"${a.editPrice && !isMkt ? '' : ' disabled'}>`, 'The price this order is sent at') +
            cell('Away', '<span class="away">…</span>', 'Points from the SPX spot to the short strike') +
            cell('Total', '<span class="tot">…</span>', 'Your price × contracts × 100, before fees') + cell('Expiry', esc(exps) || '—') +
            `<div class="btns"><button type="button" class="s">Send</button><button type="button" class="x" title="Close, nothing is sent">✕</button></div></div>` +
            (a.legs.length ? '' : `<div class="note">${esc(a.text || '')}</div>`) + (a.note ? `<div class="note">${esc(a.note)}</div>` : '') + (a.warn ? `<div class="note warn">${esc(a.warn)}</div>` : '')).show();
        if (a.editPrice && !isMkt) $a.find('.p').trigger('focus').trigger('select');
        a.now = NaN; askPaint($a); askQuotes();
    }
    // Away and Total, from what is in the boxes now
    function askPaint($a) {
        const a = $a.data('ask'); if (!a) return;
        const type = a.types ? $a.find('.t').val() : a.type || '', isMkt = /market/i.test(type);
        if (a.types) $a.find('.p').prop('disabled', isMkt);
        const l = a.legs.find(x => x.role === 'S') || a.legs[0], K = l && l.K, d = l && /^SPXW?$/i.test(l.root) && curSpot > 1000 ? (l.sd === 'P' ? curSpot - K : K - curSpot) : NaN;
        $a.find('.away').text(isNaN(d) ? '—' : d > 0 ? d.toFixed(1) : 'ITM ' + (-d).toFixed(1)).css('color', d <= 0 ? '#b71c1c' : '');
        const q = a.editQty ? Number($a.find('.q').val()) : parseFloat(a.qty), p = isMkt ? a.now : a.editPrice ? Number($a.find('.p').val()) : parseFloat(a.price);
        const t = q * p * 100;
        $a.find('.tot').text(t > 0 ? `${isMkt ? '≈ ' : ''}$${t.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${a.dir}` : '—').css('color', a.dir === 'credit' ? '#1b5e20' : '#b71c1c');
    }
    // "Now": live bid / ask of the legs, every second while a line is open (today's SPXW only)
    let askBusy = false;
    async function askQuotes() {
        if (askBusy || document.hidden) return;
        askBusy = true;
        try {
            for (const el of $(ASKS).filter(':visible').toArray()) {
                const $a = $(el), a = $a.data('ask'); if (!a) continue;
                let v = NaN;
                if (a.legs.length && a.legs.every(l => /^SPXW?$/i.test(l.root) && l.exp === todayET())) try {
                    const q = await Promise.all(a.legs.map(l => optQuote(l.sd, l.K)));
                    v = a.legs.reduce((t, l, i) => t + (l.act === 'SELL' ? q[i].bid : -q[i].ask), 0);
                    if (a.dir === 'debit') v = -v;
                } catch (e) {}
                if ($a.data('ask') !== a) continue;          // another action was opened meanwhile
                a.now = v;
                $a.find('.nat').text(isNaN(v) ? '—' : v.toFixed(2));
                askPaint($a);
            }
        } finally { askBusy = false; }
    }
    setInterval(askQuotes, 1000);
    function dock() {
        if ($('#fth-dock').length) return $('#fth-dock');
        $(`<div id="fth-dock" style="position:fixed;left:16px;right:16px;top:0;z-index:99999;
             max-height:100vh;overflow-y:auto;display:flex;flex-direction:column;gap:3px">
          <style>#fth-dock .fth-refresh{display:inline-block;margin-left:4px;color:#90a4ae;font-size:14px;line-height:1;vertical-align:middle}#fth-dock .fth-refresh.active{color:#1565c0;animation:fth-refresh-spin .6s linear infinite}@keyframes fth-refresh-spin{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:reduce){#fth-dock .fth-refresh.active{animation:none;color:#1565c0}}</style>
          <style>#fth-dock .fth-box{flex-shrink:0;background:#fff;border:2px solid #1565c0;border-radius:8px;padding:8px 12px;box-shadow:0 2px 10px rgba(0,0,0,.3);box-sizing:border-box;color:#222}#fth-dock .fth-h{font:700 13px sans-serif;color:#1565c0;margin-bottom:4px}#fth-dock .fth-list{font:12px Consolas,Menlo,monospace;white-space:pre;max-height:18vh;overflow:auto}#fth-dock .fth-legf{font:700 11px sans-serif;padding:0 6px;line-height:16px;border:1px solid #b71c1c;border-radius:3px;background:#fff;color:#b71c1c;cursor:pointer}#fth-dock .fth-legf.send{margin-left:3px;border:0;background:#7f0000;color:#fff}#fth-dock .fth-box.fth-rs{resize:none;overflow:auto;min-height:60px}#fth-dock .fth-box.fth-lbox.fth-sized{display:flex;flex-direction:column}#fth-dock .fth-box.fth-lbox.fth-sized>*{flex-shrink:0}#fth-dock .fth-box.fth-lbox.fth-sized>.fth-list{max-height:none!important;flex:1 1 auto;min-height:0}</style>
          <style>
            /* Order Status + Positions: compact, columns packed together */
            #fth-dock .fth-lbox{padding:0 0 5px;border:1px solid #20528f;border-radius:6px}
            #fth-dock .fth-lbox .fth-h{margin:0;padding:2px 6px;background:#e8eff8;color:#16406f;font:700 12px/16px Lato,Arial,sans-serif}
            #fth-dock .fth-lbox .fth-h span{font-weight:400;color:#5b7088}
            #fth-dock .fth-lbox .fth-refresh{font-size:12px}
            #fth-dock .fth-hd>.fth-refresh{display:none}   /* the Auto refresh buttons replace the ↻ icons */
            #fth-dock #fth-as{margin-left:8px;height:16px;padding:0 8px;border:1px solid #90a4ae;border-radius:3px;background:#fff;color:#607d8b;font:700 11px/14px sans-serif;cursor:pointer}
            #fth-dock .fth-ar{margin-left:8px;height:16px;padding:0 7px;border:1px solid #90a4ae;border-radius:3px;background:#fff;color:#78909c;font:700 11px/14px sans-serif;cursor:pointer;vertical-align:1px}
            #fth-dock .fth-ar.on{border-color:#1565c0;background:#e3f2fd;color:#1565c0}
            #fth-dock #fth-as{vertical-align:1px}
            #fth-dock #fth-as.on{border-color:#1b5e20;background:#1b5e20;color:#fff}
            #fth-dock .fth-lbox .fth-list{font:12px/15px Lato,Arial,sans-serif;white-space:normal;font-variant-numeric:tabular-nums}
            #fth-dock .fth-lbox table{border-collapse:collapse;width:auto;margin:0;white-space:nowrap}
            #fth-dock .fth-lbox th{position:sticky;top:0;padding:0 4px;background:#20528f;color:#fff;font:700 11px/16px Lato,Arial,sans-serif;text-align:left}
            #fth-dock .fth-lbox td{padding:0 4px;color:#222;text-align:left;vertical-align:middle;border:0;border-bottom:1px solid #e1e6ec;line-height:15px}
            #fth-dock .fth-lbox th.r,#fth-dock .fth-lbox td.r{text-align:right}
            #fth-dock .fth-lbox th.c,#fth-dock .fth-lbox td.c{text-align:center}
            #fth-dock .fth-pick{margin:0;vertical-align:middle;cursor:pointer}
            #fth-dock .fth-lbox tbody tr:hover td{box-shadow:inset 0 0 0 99px rgba(21,101,192,.07)}
            #fth-dock #fth-orders tbody tr:nth-child(even) td{background:#f1f5f9}
            #fth-dock #fth-orders td.s{color:#0b62b5}
            /* Status + Action: compact, no gap between them (long status text wraps instead of widening the column) */
            #fth-dock #fth-orders td.st{padding-right:2px}
            #fth-dock #fth-orders td.st>div{white-space:normal;max-width:130px;overflow-wrap:anywhere}   /* a td ignores max-width, a div inside it doesn't */
            #fth-dock #fth-orders td.ac{white-space:nowrap;padding-left:2px}
            #fth-dock #fth-orders table{width:auto!important}
            #fth-dock #fth-orders td,#fth-dock #fth-orders th{padding:0 6px}
            #fth-dock #fth-orders td.ac button{margin:0 2px 0 0;padding:0 4px!important}
            #fth-dock #fth-orders .fth-order-c{cursor:pointer;padding:0 6px;border:1px solid #b71c1c;border-radius:3px;background:#fff;color:#b71c1c;font:700 10px/13px sans-serif}
            #fth-dock #fth-orders .fth-order-e{cursor:pointer;padding:0 6px;border:1px solid #1565c0;border-radius:3px;background:#fff;color:#1565c0;font:700 10px/13px sans-serif}
            /* confirmation line: one look for every action on Order Status, Positions and Place Order (askLine) */
            #fth-dock .fth-ask{display:none;box-sizing:border-box;margin:5px 10px 6px;padding:5px 8px 6px;background:#fffde7;border:1px solid #e0d9a8;border-radius:5px;font:700 13px/22px sans-serif;color:#222;white-space:normal}
            #fth-dock #fth-panel>#fth-pask{margin:5px 10px 6px;max-width:none}
            #fth-dock .fth-ask .row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:4px 14px}
            #fth-dock .fth-ask .cell{display:flex;flex-direction:column;white-space:nowrap}
            #fth-dock .fth-ask .cell>i{font:700 10px/13px sans-serif;color:#78909c;text-transform:uppercase;letter-spacing:.3px}
            #fth-dock .fth-ask .cell>span{height:24px;line-height:24px;font-variant-numeric:tabular-nums}
            #fth-dock .fth-ask .act{padding:0 8px;border-radius:4px;background:#16406f;color:#fff;line-height:24px}
            #fth-dock .fth-ask .leg{margin-right:8px;font-size:11px;color:#546e7a}
            #fth-dock .fth-ask .leg:last-child{margin-right:0}
            #fth-dock .fth-ask .nat{color:#0d47a1}
            #fth-dock .fth-ask .note{margin-top:3px;font:600 12px/16px sans-serif;color:#546e7a}
            #fth-dock .fth-ask .note.warn{color:#e65100}
            #fth-dock .fth-ask input,#fth-dock .fth-ask select{width:62px;height:24px;box-sizing:border-box;padding:0 4px;margin:0;font:700 13px sans-serif;border:1px solid #90a4ae;border-radius:3px;background:#fff;color:#222}
            #fth-dock .fth-ask input.q{width:52px}
            #fth-dock .fth-ask input:disabled{background:#eceff1;color:#90a4ae}
            #fth-dock .fth-ask select{width:80px}
            #fth-dock .fth-ask .btns{display:flex;gap:6px}
            #fth-dock .fth-ask button{height:24px;margin:0;padding:0 12px;border:0;border-radius:3px;background:#7f0000;color:#fff;font:700 12px sans-serif;cursor:pointer}
            #fth-dock .fth-ask button.x{background:#eceff1;color:#37474f}
            #fth-dock #fth-omsg .x{margin-left:6px;height:16px;padding:0 6px;border:1px solid #b0bec5;border-radius:3px;background:#eceff1;color:#37474f;font:700 11px/14px sans-serif;cursor:pointer}
            #fth-dock .fth-ask button.armed{background:#e65100}
            #fth-dock #fth-orders .fth-order-m{cursor:pointer;padding:0 6px;border:1px solid #e65100;border-radius:3px;background:#fff;color:#e65100;font:700 10px/13px sans-serif}
            #fth-dock #fth-pos .P0 td{background:#fff0ef}#fth-dock #fth-pos .P1 td{background:#f9d0cd}
            #fth-dock #fth-pos .C0 td{background:#eff9f0}#fth-dock #fth-pos .C1 td{background:#cbe9cd}
            #fth-dock #fth-pos .O0 td{background:#fff}#fth-dock #fth-pos .O1 td{background:#eee}
            /* Positions: taller panel, roomier rows than Order Status */
            #fth-dock #fth-box-pos:not(.fth-sized){min-height:32vh}
            #fth-dock #fth-pos{max-height:45vh;font-size:14px}
            #fth-dock #fth-pos th{padding:5px 10px;font-size:13px}
            #fth-dock #fth-pos td{padding:3px 10px;line-height:17px}
            /* drag anywhere along a panel's bottom edge to resize it, double-click it for the automatic height */
            #fth-dock .fth-rs.fth-edge,#fth-dock .fth-rs.fth-edge *{cursor:ns-resize!important}
            #fth-dock .fth-rs.fth-edge{border-bottom-color:#1565c0!important;box-shadow:0 3px 0 -1px rgba(21,101,192,.45)}
            /* Place Order: same title bar as the other panels, the contents keep their old padding */
            #fth-dock #fth-panel>:not(.fth-hd):not(style){margin-left:10px;margin-right:10px;max-width:600px}
            #fth-dock #fth-panel>#fth-planbox{margin-top:6px}
            #fth-dock #fth-panel .fth-sep{margin:5px 0}
            #fth-dock #fth-panel .fth-side .fth-fill,#fth-dock #fth-panel .fth-side .fth-ok,#fth-dock #fth-panel .fth-side .fth-loop,#fth-dock #fth-panel .fth-side .fth-auto{display:none}   /* only white P + red P */
            #fth-dock .stk{font-weight:800;color:#111;background:#fff3b0;padding:0 4px;border-radius:3px;font-size:1.12em}
            #fth-dock td .stk{background:none;padding:0;font-size:1.06em;color:#0d1b2a}
            /* strikes: the most important thing on the confirmation lines, so big; red = sell, green = buy */
            #fth-dock .fth-ask .stk{display:inline-block;box-sizing:border-box;height:24px;margin:0 0 0 3px;padding:0 7px;border-radius:4px;background:#e3f4e5;border:1px solid #81c784;color:#1b5e20;font:800 16px/22px sans-serif;vertical-align:top}
            #fth-dock .fth-ask .stk.sold{background:#ffe0dc;border-color:#e57373;color:#b71c1c}
            #fth-dock #fth-panel .fth-best:disabled,#fth-dock #fth-panel .fth-rp:disabled{cursor:not-allowed}
            #fth-dock #fth-panel .fth-rp{margin-left:4px;padding:3px 7px;border-radius:4px;border:1px solid #6a1b9a;background:#fff;color:#6a1b9a;font:700 12px sans-serif;cursor:pointer}
            #fth-dock #fth-panel .fth-rp.armed{background:#6a1b9a;color:#fff}
            #fth-dock #fth-panel .fth-best{margin-left:4px;padding:3px 7px;border-radius:4px;border:1px solid #455a64;background:#fff;color:#37474f;font:700 12px sans-serif;cursor:pointer}
            #fth-dock #fth-panel .fth-best.armed{background:#b71c1c;border-color:#b71c1c;color:#fff}
            #fth-dock #fth-panel .fth-place.armed{background:#e65100!important}
            #fth-dock #fth-panel .fth-pask{margin-left:4px;padding:3px 6px;border-radius:4px;background:#fff;font:700 12px sans-serif;cursor:pointer}
            #fth-dock #fth-panel .fth-reset{display:none}   /* reset: not needed any more */
            #fth-dock #fth-panel .fth-mode{margin-left:10px;font:700 12px sans-serif;cursor:pointer;user-select:none}
            #fth-dock #fth-panel #fth-wsel{-webkit-appearance:none;appearance:none;margin-left:4px;height:22px;padding:0 22px 0 10px;border:1px solid #90caf9;border-radius:12px;background:#e3f2fd url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20width%3D%2710%27%20height%3D%276%27%3E%3Cpath%20d%3D%27M0%200l5%206%205-6z%27%20fill%3D%27%231565c0%27/%3E%3C/svg%3E") no-repeat right 8px center/9px 6px;color:#0d47a1;font:700 13px sans-serif;cursor:pointer;outline:none;vertical-align:middle;transition:box-shadow .15s}
            #fth-dock #fth-panel .fth-combo,#fth-dock #fth-panel #fth-wsel{box-sizing:border-box;width:60px;height:24px}   /* Contracts and Width: same size */
            #fth-dock #fth-panel .fth-combo input{width:30px}
            #fth-dock #fth-panel #fth-wsel:hover,#fth-dock #fth-panel #fth-wsel:focus{box-shadow:0 0 0 2px rgba(21,101,192,.15)}
            #fth-dock #fth-panel #fth-wsel option{color:#222;background:#fff}
            #fth-dock #fth-panel .fth-mode{font:13px sans-serif;color:#222}
            #fth-dock #fth-panel #fth-modelbl{font-weight:700}
            #fth-dock #fth-panel .fth-mode input{margin:0 2px 0 0;vertical-align:-2px}
            #fth-dock #fth-panel .fth-cash{padding:3px 8px;line-height:17px}
            /* Max Contracts box: a small grid, every number in its own column */
            #fth-dock #fth-panel .fth-pl{padding:4px 8px;display:grid;grid-template-columns:auto auto auto;justify-content:start;column-gap:14px;row-gap:2px;align-items:center;white-space:nowrap;line-height:20px}
            #fth-dock #fth-panel .fth-pl>.fth-plh{grid-column:1/-1}
            #fth-dock #fth-panel .fth-pl .fth-sl,#fth-dock #fth-panel .fth-pl .fth-dc{width:auto;display:block}
            #fth-dock #fth-panel .fth-pl .fth-num{min-width:20px}
            #fth-dock #fth-panel .fth-side{padding:4px 6px 2px}
            #fth-dock #fth-panel .fth-side .fth-row>span{flex:0 1 auto}
            #fth-dock #fth-panel .fth-side .fth-row>span:first-of-type{margin-right:auto}
            #fth-dock #fth-box-form{min-height:0}
            #fth-dock #fth-fslot.used+#fth-fview{border-top:1px solid #cfd8dc}
            #fth-dock #fth-fview{font:13px/17px Lato,Arial,sans-serif;font-variant-numeric:tabular-nums;overflow-x:auto}
            #fth-dock #fth-fview table{width:100%}
            #fth-dock #fth-fview th{position:static;padding:1px 10px}
            #fth-dock #fth-fview td{padding:2px 10px}
            #fth-dock #fth-fview td.x{border-left:1px solid #cfd8dc;font-weight:700}
            #fth-dock #fth-fview .fth-fnote{padding:2px 10px;color:#777}
            #fth-dock #fth-fview .fth-fprev{padding:3px 10px;color:#37474f;font-size:12px;line-height:15px;max-height:60px;overflow:auto;border-bottom:1px solid #e1e6ec}
            #fth-dock #fth-fmsg{padding:2px 10px 0;font:600 12px/15px Lato,Arial,sans-serif;white-space:pre-line;max-height:48px;overflow-y:auto}
            #fth-dock #fth-fslot{display:none}
            #fth-dock #fth-fslot.used{display:block;height:320px;margin:4px 6px 6px;border-top:1px solid #cfd8dc;background:#fff}
            #fth-dock .fth-sized #fth-fslot.used{height:auto!important;min-height:140px;flex:1 1 auto!important}
            #fth-dock #fth-fmsg:empty{display:none}
            /* click a panel's title bar to fold / unfold it */
            #fth-dock .fth-hd{cursor:pointer;user-select:none}
            /* ✕ on every panel, and the row of buttons that brings closed panels back */
            #fth-dock .fth-lbox .fth-hd{position:relative;padding-right:30px}
            #fth-dock .fth-hd .fth-x{position:absolute;right:4px;top:2px;width:20px;height:16px;padding:0;border:1px solid #90a4ae;border-radius:3px;background:#fff;color:#546e7a;font:700 11px/14px sans-serif;cursor:pointer}
            #fth-dock .fth-hd .fth-x:hover{border-color:#b71c1c;background:#b71c1c;color:#fff}
            #fth-dock .fth-box.fth-closed{display:none!important}
            #fth-closedbar{position:fixed;left:16px;bottom:6px;z-index:100001;display:flex;flex-wrap:wrap;gap:4px}
            #fth-closedbar button{height:20px;padding:0 9px;border:1px solid #20528f;border-radius:4px;background:#e8eff8;color:#16406f;font:700 11px/18px Lato,Arial,sans-serif;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.25)}
            #fth-closedbar button.warn{border-color:#1b5e20;background:#1b5e20;color:#fff}
            #fth-dock .fth-hd::before{content:'▾';display:inline-block;width:14px}
            #fth-dock .fth-min>.fth-hd::before{content:'▸'}
            #fth-dock .fth-box.fth-min{height:auto!important;min-height:0!important;resize:none;overflow:hidden}
            #fth-dock .fth-box.fth-lbox.fth-min{padding-bottom:0}
            #fth-dock .fth-box.fth-min>:not(.fth-hd):not(style){display:none!important}
            #fth-dock .fth-spotline{padding:4px 10px;font:13px/20px Lato,Arial,sans-serif}
            #fth-dock #fth-pos tr.gs td{border-top:1px solid #90a4ae}
            #fth-dock #fth-pos .fth-legf{font-size:11px;line-height:16px;padding:0 8px;margin-right:4px}
            #fth-dock #fth-pos .fth-todo{margin-left:3px;padding:0 8px;border:1px solid #90a4ae;border-radius:3px;background:#f5f7f9;color:#78909c;font:700 11px/16px sans-serif;cursor:not-allowed}
            #fth-dock #fth-omsg{display:none;white-space:pre-line;padding:2px 6px 0;font:600 12px sans-serif}
            #fth-dock #fth-legmsg{white-space:pre-line;border-top:1px solid #cfd8dc;margin-top:2px;padding:2px 6px 0;font:600 12px sans-serif}
          </style>
          <div id="fth-box-orders" class="fth-box fth-rs fth-lbox"><div class="fth-h fth-hd">Order Status <b id="fth-build" title="Build number: goes up by 1 with every change" style="background:#16406f;color:#fff;border-radius:3px;padding:0 5px">#${BUILD}</b> · <span id="fth-otime">loading…</span> <span id="fth-orders-refresh" class="fth-refresh" role="img" aria-label="Order Status idle" title="Order Status idle">↻</span><button type="button" class="fth-ar" data-p="orders"></button></div><div id="fth-orders" class="fth-list" style="max-height:9vh"></div><div id="fth-oedit" class="fth-ask"></div><div id="fth-omsg"></div></div>
          <div id="fth-box-pos" class="fth-box fth-rs fth-lbox"><div class="fth-h fth-hd">Positions · <span id="fth-ptime">loading…</span> <span id="fth-positions-refresh" class="fth-refresh" role="img" aria-label="Positions idle" title="Positions idle">↻</span><button type="button" class="fth-ar" data-p="pos"></button><button type="button" id="fth-as" title="When a stop on a sold leg fills, automatically SELL TO CLOSE that spread's bought leg at MARKET, right away. Real orders, no confirmation."></button></div><div class="fth-spotline">SPX spot <b id="fth-spot" style="font-size:16px">…</b>
               <b id="fth-chg" style="font-size:13px;margin-left:4px"></b> <span id="fth-lh" style="margin-left:10px;font-size:12px;color:#455a64"></span> <span id="fth-src" style="color:#777;font-size:11px">loading…</span></div><div id="fth-pos" class="fth-list"></div>
            <div id="fth-slask" class="fth-ask"></div>
            <div id="fth-legmsg" style="display:none"></div></div>
        </div>`).appendTo('body');
        $('<div id="fth-closedbar"></div>').appendTo('body');      // bottom-left corner
        $(`<div id="fth-formbar" style="display:none;position:fixed;left:16px;right:16px;top:16px;height:32px;z-index:99999;background:#1565c0;color:#fff;
             align-items:center;justify-content:space-between;padding:0 10px;box-sizing:border-box;font:700 13px sans-serif">
             <span>Firstrade order form — check it and click Send Order yourself</span><button id="fth-formx" style="cursor:pointer">✕ Hide</button></div>`).appendTo('body');
        $('#fth-formx').on('click', () => { showForm(false); openFormPanel(); });
        $('#fth-orders').on('click', '.fth-order-c', function () { cancelClick(this.dataset.id, this.dataset.what); });
        $('#fth-orders').on('click', '.fth-order-e', function () { editOpen(this.dataset); });
        $('#fth-omsg').on('click', '.x', () => $('#fth-omsg').hide());
        const askKeys = (sel, go) => $(sel).on('click', '.s', go).on('click', '.x', () => $(sel).hide()).on('input change', '.q, .p, .t', () => askPaint($(sel)))
            .on('keydown', 'input', e => { if (e.key === 'Enter') go(); });
        askKeys('#fth-slask', slFill); askKeys('#fth-oedit', orderSend);
        $('#fth-orders').on('click', '.fth-order-m', function () { marketClick(this.dataset.id, this.dataset.what); });
        $('#fth-pos').on('change', '.fth-pick', function () {      // only one bought leg ticked at a time
            picked.clear(); if (this.checked) picked.add(this.dataset.sym);
            $('#fth-pos .fth-pick').not(this).prop('checked', false);
        });
        $('#fth-pos').on('click', '.fth-legf', function () { if (this.dataset.send === 'ask') return slAsk(this.dataset); if (this.dataset.send === 'sell') return sellAsk(this.dataset); if (this.dataset.send === 'add') return addAsk(this.dataset.sym); $('#fth-slask').hide(); if (/^csm?$/.test(this.dataset.send)) return closeSpread(this.dataset.sym, true); legOrder(this.dataset.sym, Number(this.dataset.qty), this.dataset.send === '1'); });
        return $('#fth-dock');
    }
    /* ---------- vertical resize of the three panels: drag the bottom-right corner; double-click it to reset ----------
       Until you drag, each panel keeps its automatic height. Heights are remembered in localStorage. */
    // fold / unfold a panel by clicking its title bar; remembered in localStorage
    const MIN_KEY = 'fthMin';
    const minLoad = () => { try { return JSON.parse(localStorage.getItem(MIN_KEY) || '{}') || {}; } catch (e) { return {}; } };
    function setupCollapse() {
        const saved = minLoad();
        $('#fth-dock .fth-box').each(function () { $(this).toggleClass('fth-min', !!saved[this.id]); });
        $('#fth-dock .fth-hd').attr('title', 'Click to fold / unfold this panel');
        $('#fth-dock').on('click', '.fth-hd', function (e) {
            if ($(e.target).closest('button').length) return;        // a button in the title bar
            const box = this.parentElement, m = minLoad(), on = !box.classList.contains('fth-min');
            box.classList.toggle('fth-min', on);
            placeFrames();
            if (on) m[box.id] = 1; else delete m[box.id];
            try { localStorage.setItem(MIN_KEY, JSON.stringify(m)); } catch (err) {}
        });
    }
    // ✕ closes a panel; a button in the bottom-left corner brings it back. Remembered in localStorage. Closing only hides the panel:
    // what it was doing (refresh, auto-sell, an order being sent) goes on.
    const CLOSED_KEY = 'fthClosed';
    const PANELS = { 'fth-box-orders': 'Order Status', 'fth-box-pos': 'Positions', 'fth-panel': 'Place Order', 'fth-box-form': 'Order Form' };
    const closedLoad = () => { try { return JSON.parse(localStorage.getItem(CLOSED_KEY) || '{}') || {}; } catch (e) { return {}; } };
    function closedBar() {
        setList('#fth-closedbar', Object.keys(PANELS).filter(id => $('#' + id).hasClass('fth-closed')).map(id => {
            const as = id === 'fth-box-pos' && asLoad().on;      // sends real orders: never let it run unseen
            return `<button type="button" data-id="${id}"${as ? ' class="warn"' : ''} title="Show the ${PANELS[id]} panel again">+ ${PANELS[id]}${as ? ' · Auto-sell ON' : ''}</button>`;
        }).join(''));
        // the panels end above the buttons, so the buttons never cover an order button
        $('#fth-dock').css('max-height', $('#fth-closedbar').children().length ? 'calc(100vh - 32px)' : '100vh');
    }
    function setClosed(id, on) {
        $('#' + id).toggleClass('fth-closed', on);
        const c = closedLoad(); if (on) c[id] = 1; else delete c[id];
        try { localStorage.setItem(CLOSED_KEY, JSON.stringify(c)); } catch (e) {}
        closedBar(); placeFrames();
    }
    function setupClose() {
        const saved = closedLoad();
        for (const id in PANELS) {
            $(`<button type="button" class="fth-x" title="Close this panel" aria-label="Close ${PANELS[id]}">✕</button>`).appendTo(`#${id}>.fth-hd`);
            $('#' + id).toggleClass('fth-closed', !!saved[id]);
        }
        $('#fth-dock').on('click', '.fth-x', function () {
            const id = $(this).closest('.fth-box')[0].id;
            // its Stop button is on this panel
            if (id === 'fth-panel' && (loop || best || rp)) return status('⚠ Loop / FBS / RP is running: click Stop before closing this panel.', 'warn');
            setClosed(id, true);
        });
        $('#fth-closedbar').on('click', 'button', function () { setClosed(this.dataset.id, false); });
        closedBar();
    }
    const RS_KEY = 'fthBoxH';
    const rsLoad = () => { try { return JSON.parse(localStorage.getItem(RS_KEY) || '{}') || {}; } catch (e) { return {}; } };
    function rsApply(box, h) {
        if (h > 0) { box.style.height = h + 'px'; box.classList.add('fth-sized'); }
        else { box.style.height = ''; box.classList.remove('fth-sized'); }
    }
    function rsSave(box) {
        const s = rsLoad(), h = parseFloat(box.style.height);
        if (h > 0) s[box.id] = Math.round(h); else delete s[box.id];
        localStorage.setItem(RS_KEY, JSON.stringify(s));
    }
    function setupResize() {
        const saved = rsLoad();
        document.querySelectorAll('#fth-dock .fth-rs').forEach(box => {
            rsApply(box, saved[box.id]);
            // the bottom edge: the last 8 px of the panel, its whole width (a scroll bar there still works)
            const onEdge = e => { if (box.classList.contains('fth-min')) return false; const r = box.getBoundingClientRect();
                return e.clientY > r.bottom - 8 && e.clientY <= r.bottom + 2 && e.clientX >= r.left && e.clientX <= r.right - (box.offsetWidth - box.clientWidth) - 2; };
            let drag = null;
            box.addEventListener('mousemove', e => { if (!drag) box.classList.toggle('fth-edge', onEdge(e)); });
            box.addEventListener('mouseleave', () => { if (!drag) box.classList.remove('fth-edge'); });
            box.addEventListener('mousedown', e => {
                if (e.button !== 0 || !onEdge(e)) return;
                e.preventDefault(); e.stopPropagation();
                drag = { y: e.clientY, h: box.offsetHeight };
                box.classList.add('fth-edge'); document.body.style.cursor = 'ns-resize';
                resizing = true; placeFrames();
            }, true);
            window.addEventListener('mousemove', e => { if (drag) rsApply(box, Math.max(40, Math.round(drag.h + e.clientY - drag.y))); });
            window.addEventListener('mouseup', () => {
                if (!drag) return;
                drag = null; box.classList.remove('fth-edge'); document.body.style.cursor = '';
                resizing = false; rsSave(box); placeFrames();
            });
            box.addEventListener('dblclick', e => { if (onEdge(e)) { rsApply(box, 0); rsSave(box); placeFrames(); } }, true);

        });
    }
    // redraw only when something changed, so a click is never lost to the once-a-second refresh
    function setList(sel, html) { const $e = $(sel); if ($e.data('html') !== html) $e.data('html', html).html(html); }
    const refreshCounts = { orders: 0, positions: 0, place: 0 };
    function refreshActivity(section, active) {
        refreshCounts[section] += active ? 1 : -1;
        const label = { orders: 'Order Status', positions: 'Positions', place: 'Place Order' }[section] +
            (refreshCounts[section] ? ' refreshing' : ' idle');
        $(`#fth-${section}-refresh`).toggleClass('active', refreshCounts[section] > 0).attr({ title: label, 'aria-label': label });
    }

    /* ---------- 1) Order Status panel ---------- */
    let ordersBusy = false;
    // C = cancel: opens the confirmation line; Send on it does what you would do by hand, on
    // Firstrade's own Order Status page in a hidden frame: the order's Cancel link, then Yes.
    let cancelling = null;
    const cancelBtn = (id, what) => cancelling === id ? 'cancelling…' :
        `<button type="button" class="fth-order-c" data-id="${esc(id)}" data-what="${esc(what)}" title="Cancel this order (asks first)">Can</button>`;
    function orderMsg(kind, msg) { formMsg(kind, msg); $('#fth-omsg').show().html(`<span class="t">${hiK(esc(msg))}</span> <button type="button" class="x" title="Close this line">✕</button>`).css('color', { ok: '#1b5e20', err: '#b71c1c', warn: '#e65100' }[kind] || '#1565c0'); }
    // what an order on Order Status is, for the confirmation line (filled in by loadOrders)
    let ordInfo = {};
    function orderInfo(td) {
        const tx = cellLines(td[1]).map(orderText).filter(Boolean), sy = cellLines(td[3]).map(orderText).filter(Boolean), sp = spLegs(td);
        const legs = sy.map((v, i) => { const m = v.match(/(\d\d\/\d\d\/\d{4}).*?([\d.]+)\s+(PUT|CALL)\b/i);
            if (!m || !tx[i]) return null;
            const buy = /^buy/i.test(tx[i]), close = /close/i.test(tx[i]);
            return askLeg(buy === close ? 'S' : 'L', buy ? 'BUY' : 'SELL', v.split(' ')[0].toUpperCase(), m[1], parseFloat(m[2]), m[3][0].toUpperCase()); });
        const ok = legs.length > 0 && legs.every(Boolean), type = orderText(txt(td[4]));
        const dir = sp ? (sp.close ? 'debit' : 'credit') : ok && legs.length === 1 ? (legs[0].act === 'BUY' ? 'debit' : 'credit') : '';
        return { legs: ok ? legs : [], dir, qty: cellLines(td[2])[0] || '', type, price: (txt(td[5]).match(/\d+\.?\d*/) || [''])[0] };
    }
    function orderAsk(id, what, more, data) {
        $('#fth-omsg').hide();
        askLine('#fth-oedit', { legs: [], type: '', ...ordInfo[id], text: what, ...more }, { id, what, kind: '', ...data });
    }
    const orderBusy = () => cancelling || marketing ? (orderMsg('warn', 'Another change is running — wait for it to finish.'), true) : false;
    function cancelClick(id, what) {
        if (!orderBusy()) orderAsk(id, what, { title: 'Cancel order', note: 'Send cancels this order.' }, { mode: 'cancel' });
    }
    // the red button (or Enter) on the Order Status confirmation line
    function orderSend() {
        const $e = $('#fth-oedit'), { id, what, mode } = $e.data();
        if (!$e.is(':visible') || orderBusy()) return;
        if (mode === 'edit') return editSave();
        if (mode === 'market' && (busy || autoBusy || loop)) return orderMsg('err', '✖ Another order is in progress — try again when it finishes.');
        $e.hide();
        if (mode === 'cancel') cancelOrder(id, what); else if (mode === 'market') replaceOrder(id, what, { otype: 'market' });
    }
    // an order's status on Order Status now ('' if it isn't listed)
    async function orderState(id) {
        const doc = await fetchDoc('/cgi-bin/orderstatus');
        if (!doc.querySelector('#order_status')) return null;
        const tr = doc.getElementById(id); if (!tr) return '';
        const td = tr.querySelectorAll('td')[8].cloneNode(true);
        td.querySelectorAll('.can, .edi2').forEach(x => x.remove());
        return txt(td);
    }
    let keptCancelFrame = null;                       // FBS / RP: the Order Status frame stays open between cancels
    function dropCancelFrame() { if (keptCancelFrame) keptCancelFrame.remove(); keptCancelFrame = null; }
    async function cancelOrder(id, what, fast = false) {
        cancelling = id;
        let sent = false;
        $('#fth-orders .fth-order-c').each(function () { if (this.dataset.id === id) $(this).prop('disabled', true).text('…'); });
        orderMsg('info', `Cancelling ${what}…`);
        const reuse = fast && keptCancelFrame && keptCancelFrame.isConnected && keptCancelFrame.contentWindow.headerChange;
        const fr = reuse ? keptCancelFrame : document.createElement('iframe');   // its own frame: works while an order is being placed
        try {
            const d = () => fr.contentWindow.document;
            if (reuse) {                                             // refresh Order Status inside the open frame
                const old = d().getElementById('order_status'); if (old) old.dataset.fthOld = '1';
                fr.contentWindow.headerChange('/cgi-bin/orderstatus');
                await waitFor(() => { const t = d().getElementById('order_status'); return t && !t.dataset.fthOld; }, 15000, 'Order Status');
            } else {
                dropCancelFrame();
                fr.name = FRAME + '-cancel';
                fr.src = '/cgi-bin/main#/cgi-bin/orderstatus';
                Object.assign(fr.style, { position: 'fixed', left: '-3000px', top: '0', width: '1200px', height: '900px', border: '0', background: '#fff' });
                document.body.appendChild(fr);
            }
            cancelFrame = fr; if (!fast) openFormPanel();
            await waitFor(() => d().getElementById(id), 15000, 'that order on Order Status', fast ? 50 : 150);
            await sleep(fast ? 150 : 500);                           // let Firstrade attach its click handlers
            const row = d().getElementById(id);
            if (row) fr.contentWindow.scrollTo(0, row.getBoundingClientRect().top + fr.contentWindow.scrollY - 60);
            const link = row && row.querySelector('.can');
            if (!link) throw new Error('Firstrade shows no Cancel for this order (already filled or cancelled?)');
            link.click();
            const ask = await waitFor(() => d().getElementById('confirm_tr'), 5000, 'Firstrade\'s cancel confirmation', fast ? 50 : 150);
            if (ask.previousElementSibling !== d().getElementById(id)) throw new Error('Firstrade is asking about a different order — not cancelled');
            const yes = ask.querySelector('.yes');
            if (!yes) throw new Error('Firstrade\'s Yes button not found — not cancelled');
            sent = true;
            yes.click();
            orderMsg('info', `Cancel sent for ${what} — checking…`);
            let st = null;
            for (const t0 = Date.now(); Date.now() - t0 < 20000;) {
                await sleep(fast ? 400 : 1000);
                st = await orderState(id).catch(() => null);
                if (st === null) continue;
                if (/cancell?ed/i.test(st)) { orderMsg('ok', `✔ CANCELLED: ${what}.`); return st; }   // the status text = cancelled for sure
                if (/bought|sold|filled/i.test(st) && !/partial/i.test(st)) return orderMsg('err', `✖ Too late — it FILLED (${st}): ${what}.`);
                if (/reject|expire/i.test(st)) return orderMsg('warn', `${what}: ${st}.`);
            }
            orderMsg('warn', `⚠ Cancel was sent for ${what}, but it still shows ${st || 'no status'}. Check Order Status.`);
        } catch (e) {
            orderMsg('err', `✖ ${sent ? 'Cancel not confirmed' : 'NOT cancelled'}: ${what} — ${e.message}${sent ? '\nCheck Order Status.' : ''}`);
            log('cancel error', e);
        } finally {
            cancelling = null; cancelFrame = null;
            if (fast && fastRun) { keptCancelFrame = fr; Object.assign(fr.style, { left: '-3000px', top: '0', clipPath: 'none' }); } else if (fr !== keptCancelFrame) fr.remove(); else dropCancelFrame();
            placeFrames(); loadOrders();
        }
    }
    /* M = market: cancel this order and place the same one at Market. E = edit: the same with a new quantity, type or
       price. Both open the confirmation line, Send on it starts the change. Single-leg closing orders only.
       Order of work: fill + check the new order (not sent) → cancel the old order and wait until Firstrade shows it
       Cancelled → check the position is still there → Preview + Send. If the cancel isn't confirmed, nothing is sent. */
    let marketing = null;
    const marketBtn = (id, what) => cancelling || marketing ? '' :
        ` <button type="button" class="fth-order-m" data-id="${esc(id)}" data-what="${esc(what)}" title="Cancel this order and place it again at MARKET (asks first)">Mkt</button>`;
    const canReplace = td => { const tx = cellLines(td[1]).filter(Boolean); return tx.length === 1 && /^(buy|sell)\s+(to\s+)?close/i.test(tx[0]); };
    const typeOf = td => { const t = txt(td[4]); return /stop.*limit|trail/i.test(t) ? '' : /stop/i.test(t) ? 'stop' : /market/i.test(t) ? 'market' : /limit/i.test(t) ? 'limit' : ''; };
    const editBtn = (id, what, td) => cancelling || marketing ? '' :
        ` <button type="button" class="fth-order-e" data-id="${esc(id)}" data-what="${esc(what)}" data-qty="${esc(cellLines(td[2])[0] || '')}" data-type="${typeOf(td)}" data-price="${esc((txt(td[5]).match(/\d+\.?\d*/) || [''])[0])}" title="Edit quantity, type or price">Edit</button>`;
    // the edit line under the orders (outside the table, so the refresh doesn't wipe what you type)
    function editOpen(d) {
        if (orderBusy()) return;
        const type = d.type || 'limit', sp = d.kind === 'sp';
        orderAsk(d.id, d.what, { title: 'Edit order', qty: d.qty, editQty: true, type, types: sp ? [['limit', 'Limit']] : [['market', 'Market'], ['limit', 'Limit'], ['stop', 'Stop']],
            price: d.price, editPrice: true, note: 'Send cancels the old order first, then places this one.' }, { mode: 'edit', kind: sp ? 'sp' : '' });
    }
    function editSave() {
        const $e = $('#fth-oedit'), qty = Number($e.find('.q').val()), otype = $e.find('.t').val(), p = Number($e.find('.p').val());
        if (cancelling || marketing) return orderMsg('warn', 'Another change is running — wait for it to finish.');
        if (busy || autoBusy || loop) return orderMsg('err', '✖ Another order is in progress — try again when it finishes.');
        if (!(Number.isInteger(qty) && qty >= 1)) return orderMsg('err', '✖ Quantity must be a whole number, 1 or more.');
        if (otype !== 'market' && !(p > 0 && Math.abs(p * 100 - Math.round(p * 100)) < 1e-6)) return orderMsg('err', '✖ Enter a price like 1.00.');
        const chg = { qty, otype, price: otype === 'market' ? '' : p.toFixed(2) };
        if ($e.data('kind') === 'sp') { $e.hide(); return replaceSpread($e.data('id'), $e.data('what'), { qty, price: p }); }
        $e.hide();
        replaceOrder($e.data('id'), $e.data('what'), chg);
    }
    function marketClick(id, what) {
        if (!orderBusy()) orderAsk(id, what, { title: 'Send at market', type: 'Market', price: '', note: 'Send cancels the old order first, then places it at market.' }, { mode: 'market' });
    }
    async function readOrder(id, chg) {      // a fresh look at one single-leg closing order, with the changes applied
        const doc = await fetchDoc('/cgi-bin/orderstatus'), tr = doc.getElementById(id);
        if (!tr) throw new Error('that order is not on Order Status any more');
        const td = tr.querySelectorAll('td');
        if (td.length < 9 || !canReplace(td)) throw new Error('only single-leg Buy Close / Sell Close orders can be changed');
        if (!tr.querySelector('.can')) throw new Error('Firstrade shows no Cancel for this order (already filled or cancelled?)');
        if (/partial|filled|bought|sold/i.test(txt(td[8]))) throw new Error('part of it is already filled — do this one by hand');
        const m = (cellLines(td[3])[0] || '').match(/^(\S+)\s+(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Call|Put)/i), qty = parseFloat((cellLines(td[2])[0] || '').replace(/,/g, ''));
        if (!m || !(qty >= 1) || !Number.isInteger(qty)) throw new Error('could not read that order');
        const buy = /^buy/i.test(cellLines(td[1])[0]);
        let others = 0;                                  // contracts of this leg already in other working closing orders
        for (const r of doc.querySelectorAll('#order_status tbody tr[id]')) {
            const c = r.querySelectorAll('td');
            if (r !== tr && c.length >= 9 && r.querySelector('.can') && canReplace(c) && /^buy/i.test(cellLines(c[1])[0]) === buy &&
                orderText(cellLines(c[3])[0]) === orderText(cellLines(td[3])[0])) others += parseFloat((cellLines(c[2])[0] || '0').replace(/,/g, '')) || 0;
        }
        return { root: m[1].toUpperCase(), exp: m[2], K: parseFloat(m[3]), sd: m[4][0].toUpperCase(), qty: chg.qty || qty, buy, others, otype: chg.otype, price: chg.price };
    }
    // contracts of that leg we can close right now (short ones for Buy Close, long ones for Sell Close)
    async function closable(o) {
        const doc = await fetchDoc('/cgi-bin/acctpositions');
        if (!doc.querySelector('.positions, #option_positiontable, tr.header_total')) throw new Error('could not read Positions');
        let held = 0;
        for (const p of parsePositions(doc).pos) {
            const m = p.raw.match(/^(\S+)\s+(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Call|Put)/i);
            if (m && m[1].toUpperCase() === o.root && m[2] === o.exp && parseFloat(m[3]) === o.K && m[4][0].toUpperCase() === o.sd) held += Number(p.qty.replace(/,/g, ''));
        }
        return (o.buy ? -held : held) - o.others;
    }
    async function replaceOrder(id, what, chg) {
        marketing = id; busy = true; setButtons(false); lastFill = null;
        let step = 'before', msg = '', name = what;            // before → cancelling → cancelled → sending → sent
        const say = orderMsg;
        try {
            const et = etNow(), hm = et.getHours() * 100 + et.getMinutes();
            if (et.getDay() % 6 === 0 || hm < 930 || hm >= 1600) throw new Error('orders can only be changed 9:30 am – 4:00 pm ET');
            const o = await readOrder(id, chg);
            name = `${o.buy ? 'BUY' : 'SELL'} CLOSE ${o.qty}× ${o.root} ${o.K}${o.sd} exp ${o.exp}, ${o.otype.toUpperCase()}${o.otype === 'market' ? '' : ' ' + o.price}`;
            if (await closable(o) < o.qty) throw new Error('Positions does not show enough contracts to close');
            say('info', `Preparing ${name} (not sent yet)…`);
            await orderForm(true);
            if (F$('#opt_choice').val() !== 'SO') setVal('#opt_choice', 'SO');
            await waitFor(() => F$('#optionsB_0').is(':visible'), 5000, 'Single Order form');
            const re = o.buy ? /buy.*close/i : /sell.*close/i;
            const opt = F$('#option_transactionType1 option').toArray().find(x => re.test(x.textContent));
            o.tx = opt ? opt.value : o.buy ? 'BC' : 'SC';
            await fillStop(o);
            if (cancelling) throw new Error('another cancel is running');
            step = 'cancelling';
            const st = await cancelOrder(id, what);
            if (!st) { msg = $('#fth-omsg .t').text(); throw new Error('the cancel was not confirmed'); }
            step = 'cancelled';
            if (/partial|filled|bought|sold/i.test(st)) throw new Error(`part of it filled before the cancel (${st})`);
            let left = NaN;
            for (let i = 0; i < 3 && isNaN(left); i++) { try { left = await closable(o); } catch (e) { await sleep(700); } }
            if (isNaN(left)) throw new Error('could not read Positions to check the contracts are still there');
            if (left < o.qty) throw new Error(`Positions now shows only ${left} contract(s) to close`);
            checkSingle(o);
            say('info', `Old order cancelled — sending ${name}…`);
            step = 'sending';
            await previewAndSend();
            step = 'sent';
            say('ok', `✔ NEW ORDER SENT: ${name}. The old order was cancelled. Check Order Status for the fill.`);
        } catch (e) {
            say('err', step === 'before' ? `✖ Nothing changed, your order is still working: ${e.message}.`
                : step === 'cancelling' ? `✖ NO new order was sent: ${e.message}. Check Order Status.\n${msg}`
                : step === 'cancelled' ? `✖ YOUR OLD ORDER IS CANCELLED and NO new order was sent: ${e.message}. This leg may have NO STOP now.`
                : `✖ YOUR OLD ORDER IS CANCELLED and the new order is NOT CONFIRMED: ${e.message}. Check Order Status before trying again — this leg may have NO STOP now.`);
            log('replace order error', step, e);
        } finally { marketing = null; busy = false; setButtons(true); loadOrders(); }
    }
    const orderText = value => String(value || '').replace(/\s+/g, ' ').trim();
    /* Edit on a spread order: the same confirmation line. Send starts at once: the old spread order is
       cancelled (must be confirmed cancelled), then the same spread is placed with the new quantity / price.
       Spreads: Limit only (credit to open, debit to close). */
    const spLegs = td => {                      // two-leg SPX spread order on Order Status → { side, short, long, close, exp }
        const tx = cellLines(td[1]).map(orderText).filter(Boolean), sy = cellLines(td[3]).map(orderText).filter(Boolean);
        if (tx.length !== 2 || sy.length !== 2) return null;
        const legs = sy.map((v, i) => { const m = v.match(/(\d\d\/\d\d\/\d{4}).*?([\d.]+)\s+(PUT|CALL)\b/i) || v.match(/(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Put|Call)/i);
            return m ? { exp: m[1], K: parseFloat(m[2]), sd: m[3][0].toUpperCase(), t: tx[i] } : null; });
        if (legs.some(x => !x) || legs[0].sd !== legs[1].sd || legs[0].exp !== legs[1].exp) return null;
        const close = legs.every(x => /close/i.test(x.t)), open = legs.every(x => /open/i.test(x.t));
        if (close === open) return null;
        const sh = legs.find(x => close ? /^buy/i.test(x.t) : /^sell/i.test(x.t)), lg = legs.find(x => x !== sh);
        if (!sh || !lg) return null;
        return { side: sh.sd, short: sh.K, long: lg.K, close, exp: sh.exp };
    };
    const spEditBtn = (id, what, td) => cancelling || marketing ? '' :
        ` <button type="button" class="fth-order-e" data-kind="sp" data-id="${esc(id)}" data-what="${esc(what)}" data-qty="${esc(cellLines(td[2])[0] || '')}" data-type="limit" data-price="${esc((txt(td[5]).match(/\d+\.?\d*/) || [''])[0])}" title="Edit quantity or price (asks first; the old order is cancelled before the new one goes out)">Edit</button>`;
    async function replaceSpread(id, what, chg) {
        if (busy || autoBusy || loop || rp || best) return orderMsg('err', '✖ Another order is in progress — try again when it finishes.');
        marketing = id;
        let step = 'before', name = what;
        const wasClose = poClose;
        try {
            const et = etNow(), hm = et.getHours() * 100 + et.getMinutes();
            if (et.getDay() % 6 === 0 || hm < 930 || hm >= 1600) throw new Error('orders can only be changed 9:30 am – 4:00 pm ET');
            const doc = await fetchDoc('/cgi-bin/orderstatus'), tr = doc.getElementById(id);
            if (!tr) throw new Error('that order is not on Order Status any more');
            const td = tr.querySelectorAll('td'), L = td.length >= 9 ? spLegs(td) : null;
            if (!L) throw new Error('could not read that spread order');
            if (!tr.querySelector('.can')) throw new Error('Firstrade shows no Cancel for this order (already filled or cancelled?)');
            if (/partial|filled|bought|sold/i.test(txt(td[8]))) throw new Error('part of it is already filled — do this one by hand');
            if (L.exp !== todayET()) throw new Error(`only today's (${todayET()}) spreads can be changed here`);
            const w = Math.abs(L.short - L.long), k = { short: L.short, long: L.long };
            if (!(chg.price > 0 && chg.price < w)) throw new Error(`the price must be above 0 and below the width (${w})`);
            name = `${L.close ? 'CLOSE' : 'OPEN'} ${L.short}/${L.long}${L.side} x${chg.qty} @ ${chg.price.toFixed(2)} ${L.close ? 'debit' : 'credit'}`;
            step = 'cancelling';
            orderMsg('info', `Cancelling ${what}…`);
            const st = await cancelOrder(id, what, true);
            if (!st) throw new Error('the cancel was not confirmed');
            step = 'cancelled';
            if (/partial|filled|bought|sold/i.test(st)) throw new Error(`part of it filled before the cancel (${st})`);
            orderMsg('info', `Old order cancelled — sending ${name}…`);
            step = 'sending';
            poClose = L.close;
            const r = await placeNow(L.side, w, { k, qty: chg.qty, credit: chg.price.toFixed(2) }, true, true);
            if (!r.sent) throw new Error($('#fth-status').text().replace(/^[✖⚠✔]\s*/, '') || 'not sent');
            const o = r.out || {};
            orderMsg('ok', `✔ NEW ORDER SENT: ${name} — ${o.state === 'filled' ? 'FILLED' : o.state === 'pending' ? 'working (open)' : 'check Order Status'}. The old order was cancelled.`);
        } catch (e) {
            orderMsg('err', step === 'before' ? `✖ Nothing changed, your order is still working: ${e.message}.`
                : step === 'cancelling' ? `✖ NO new order was sent: ${e.message}. Check Order Status.`
                : `✖ YOUR OLD ORDER IS CANCELLED and NO new order went out: ${e.message}. Check Order Status.`);
            log('replace spread error', step, e);
        } finally { poClose = wasClose; marketing = null; loadOrders(); loadPositions(true); }
    }
    const orderBtns = (id, td, what, sp) => cancelBtn(id, what) + (td ? (typeOf(td) === 'market' ? '' : marketBtn(id, what)) + editBtn(id, what, td) : sp ? spEditBtn(id, what, sp) : '');
    async function loadOrders() {
        if (ordersBusy) return; ordersBusy = true; refreshActivity('orders', true);
        try {
            const doc = await fetchDoc('/cgi-bin/orderstatus');
            if (!doc.querySelector('#order_status')) throw new Error('could not read Order Status (logged out?)');
            let rows = ''; const info = {};
            for (const tr of doc.querySelectorAll('#order_status tbody tr[id]')) {
                const td = tr.querySelectorAll('td');
                if (td.length < 9) continue;
                const col = i => cellLines(td[i]).map(v => esc(orderText(v))).join('<br>');     // one line per leg, like Firstrade
                const can = !!tr.querySelector('.can'), cell = td[8].cloneNode(true);             // .can = Firstrade's own Cancel link
                cell.querySelectorAll('.can, .edi2').forEach(x => x.remove());
                const divs = [...cell.querySelectorAll('div')].map(txt).filter(Boolean), st = divs.length ? divs : [txt(cell)];
                const all = st.filter(Boolean).join(' / ') || 'Status unavailable';
                const color = /cancel|reject|expire/i.test(all) ? '#777' : /partial/i.test(all) ? '#e65100' : /bought|sold|filled/i.test(all) ? '#d8232a' : '#0d47a1';
                const status = st.filter(Boolean).map(v => { const m = v.match(/^(.*?)(\s*@.*)$/); return m ? `<b>${esc(m[1])}</b>${esc(m[2])}` : `<b>${esc(v)}</b>`; }).join('<br>') || esc(all);
                const isOpen = can || st.some(s => /\bopen\b/i.test(s)) && !/cancel|reject|expire|filled|bought|sold/i.test(all);
                if (isOpen) info[tr.id] = orderInfo(td);
                rows += `<tr><td>${col(0).split('<br>')[0]}</td><td>${col(1)}</td><td class="r">${col(2)}</td><td class="s">${hiK(col(3))}</td><td>${col(4)}</td><td class="r">${col(5)}</td>` +
                    `<td class="st" style="color:${color}"><div>${status}</div></td><td class="ac">${isOpen ? orderBtns(tr.id, can && !/partial/i.test(all) && canReplace(td) ? td : null, `${cellLines(td[1]).map(orderText).filter(Boolean).join(' / ')} ${cellLines(td[2]).map(orderText).filter(Boolean)[0] || ''}× ${cellLines(td[3]).map(orderText).filter(Boolean).map(shortSym).join(' / ')}`, can && !/partial/i.test(all) && spLegs(td) ? td : null) : ''}</td></tr>`;
            }
            setList('#fth-orders', rows ? '<table class="fth-orders-table"><thead><tr><th>Date/Time</th><th>Transaction</th><th class="r">Qty</th><th>Symbol</th><th>Type</th>' +
                `<th class="r">Price</th><th>Status</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table>` : 'No orders.');
            $('#fth-otime').text(clock());
            ordInfo = info;
            const $e = $('#fth-oedit');                  // filled or cancelled while you were looking at its confirmation line
            if ($e.is(':visible') && !info[$e.data('id')] && !cancelling && !marketing) { $e.hide(); orderMsg('warn', `${$e.data('what')} is not working any more, so there is nothing to change.`); }
        } catch (e) { setList('#fth-orders', `<span style="color:#b71c1c">✖ ${esc(e.message)}</span>`); log('orders', e); }
        finally { ordersBusy = false; refreshActivity('orders', false); }
    }

    /* ---------- 2) Positions panel ---------- */
    function parsePositions(doc) {
        const pos = [...doc.querySelectorAll('tr')].filter(tr => tr.querySelector('td.streaming43')).map(tr => {
            const c = cls => txt(tr.querySelector('td.' + cls)), raw = txt(tr.querySelector('td.streaming52 a') || tr.querySelector('td'));
            return { sym: shortSym(raw), raw, qty: c('streaming43'), cost: c('streaming44'), last: c('streaming1'), bid: c('streaming28'), ask: c('streaming30'), pl: c('streaming49') };
        });
        const totals = [...doc.querySelectorAll('tr.header_total th')].filter(th => th.querySelector('.og')).map(th => ({
            name: (th.firstChild ? txt(th.firstChild) : '') || 'Total', mv: txt(th.querySelector('.tt')), day: txt(th.querySelector('.dg')), pl: txt(th.querySelector('.og')) }));
        return { pos, totals };
    }
    function posError(msg) { setList('#fth-pos', `<span style="color:#b71c1c">✖ ${esc(msg)}</span>`); }
    // club the legs of each spread: every sold option is paired with a bought option of the same root, expiry and
    // Put/Call (same contracts first, then the nearest strike). Returns groups in page order; unpaired legs stand alone.
    const picked = new Set();               // the ✓ ticked bought leg (by symbol, at most one), for CS / CSM
    function spreadGroups(pos, qn) {
        const info = pos.map((p, i) => { const m = p.raw.match(/^(\S+)\s+(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Call|Put)/i);
            return { i, q: qn(p), key: m ? `${m[1]}|${m[2]}|${m[4][0].toUpperCase()}` : null, K: m ? parseFloat(m[3]) : NaN }; });
        const mate = {};
        for (const s of info.filter(x => x.key && x.q < 0)) {
            const longs = info.filter(x => x.key === s.key && x.q > 0 && !(x.i in mate));
            longs.sort((a, b) => (a.q !== -s.q) - (b.q !== -s.q) || Math.abs(a.K - s.K) - Math.abs(b.K - s.K));
            if (longs.length) { mate[s.i] = longs[0].i; mate[longs[0].i] = s.i; }
        }
        const groups = [], done = new Set();
        for (const x of info) {
            if (done.has(x.i)) continue;
            const g = x.i in mate ? [x.i, mate[x.i]].sort((a, b) => a - b) : [x.i];
            g.sort((a, b) => (info[a].K - info[b].K) || a - b);      // legs low strike first
            g.forEach(i => done.add(i));
            groups.push(g);
        }
        // groups by strike, ascending (lowest leg); non-option lines last, in page order
        const lo = g => { const k = Math.min(...g.map(i => info[i].K)); return isNaN(k) ? Infinity : k; };
        groups.sort((a, b) => (lo(a) - lo(b)) || a[0] - b[0]);
        return groups.map(g => g.map(i => pos[i]));
    }
    // Away column: points from the SPX spot to each sold leg. Filled in separately from the table, so the moving
    // spot price doesn't redraw the F / P buttons every second.
    function distCell(p, leg) {
        const m = leg && p.raw.match(/^SPXW?\s+\S+\s+([\d.]+)\s+(Call|Put)/i);
        return m ? `<b class="fth-dist" data-k="${parseFloat(m[1])}" data-sd="${m[2][0].toUpperCase()}"></b>` : '';
    }
    // OTM %: chance the sold leg expires out of the money. Volatility implied by its mid price (Black-Scholes, r = 0),
    // time = until 4:00 pm ET today (0DTE); for a later expiry, until 4:00 pm that day.
    const ncdf = x => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2);
        const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
    function bsPrice(S, K, T, v, put) {
        const sd = v * Math.sqrt(T), d1 = (Math.log(S / K) + sd * sd / 2) / sd, d2 = d1 - sd;
        return put ? K * ncdf(-d2) - S * ncdf(-d1) : S * ncdf(d1) - K * ncdf(d2);
    }
    function popCell(p, leg) {
        const m = leg && p.raw.match(/^\S+\s+(\d\d)\/(\d\d)\/(\d{4})\s+([\d.]+)\s+(Call|Put)/i);
        if (!m) return '';
        const mid = (parseFloat(p.bid) + parseFloat(p.ask)) / 2;
        return `<b class="fth-pop" data-k="${parseFloat(m[4])}" data-sd="${m[5][0].toUpperCase()}" data-mid="${isNaN(mid) ? '' : mid}" data-exp="${m[3]}-${m[1]}-${m[2]}"></b>`;
    }
    function updatePop(spot) {
        const et = etNow();
        $('#fth-pos .fth-pop').each(function () {
            const K = Number(this.dataset.k), put = this.dataset.sd === 'P', mid = parseFloat(this.dataset.mid);
            const [y, mo, d] = this.dataset.exp.split('-').map(Number);
            const T = (new Date(y, mo - 1, d, 16, 0) - et) / 6e4 / (365 * 24 * 60);   // years to the close
            let t = '—', title = 'market closed / expired';
            if (spot > 1000 && T > 0 && mid > 0) {
                let lo = 0.01, hi = 5;                     // implied volatility by bisection
                const intr = Math.max(0, put ? K - spot : spot - K);
                if (mid > intr) {
                    for (let i = 0; i < 60; i++) { const v = (lo + hi) / 2; if (bsPrice(spot, K, T, v, put) > mid) hi = v; else lo = v; }
                    const v = (lo + hi) / 2, sd = v * Math.sqrt(T), d2 = (Math.log(spot / K) - sd * sd / 2) / sd;
                    const pr = put ? ncdf(d2) : ncdf(-d2);   // put OTM: S > K at expiry; call OTM: S < K
                    t = (pr * 100).toFixed(pr > 0.995 ? 1 : 0) + '%';
                    title = `implied vol ${(v * 100).toFixed(0)}%, mid ${mid.toFixed(2)}, ${Math.round(T * 365 * 24 * 60)} min left`;
                    $(this).css('color', pr >= 0.9 ? '#1b5e20' : pr >= 0.75 ? '#e65100' : '#b71c1c');
                } else { t = '<1%'; title = 'priced at or below its in-the-money value'; $(this).css('color', '#b71c1c'); }
            }
            $(this).text(t).attr('title', title);
        });
    }
    function updateDist() {
        const spot = curSpot;
        updatePop(spot);
        $('#fth-pos .fth-dist').each(function () {
            if (!(spot > 1000)) return void $(this).text('…');
            const K = Number(this.dataset.k), away = this.dataset.sd === 'P' ? spot - K : K - spot, isItm = away <= 0;
            $(this).text(isItm ? 'ITM ' + Math.abs(away).toFixed(1) : away.toFixed(1)).css('color', isItm ? '#b71c1c' : '#222')
                .attr('title', `${Math.abs(away).toFixed(2)} points ${isItm ? 'in the money' : 'from SPX spot'}`);
        });
    }
    const cost2 = t => String(t).replace(/\d[\d,]*\.?\d*|\.\d+/, n => Number(n.replace(/,/g, '')).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));   // 2 decimals
    function renderPositions(doc) {
        const { pos } = parsePositions(doc), qn = p => Number(p.qty.replace(/,/g, ''));
        for (const r of [...picked]) if (!pos.some(p => p.raw === r)) picked.delete(r);     // gone from Positions
        const plCol = v => /^\+/.test(v) ? '#1b5e20' : /^-/.test(v) ? '#b71c1c' : '#222';
        let html = '';
        if (!pos.length) html = 'No open positions.';
        else {
            const count = { P: 0, C: 0, O: 0 };       // one shade per spread: puts alternate two reds, calls two greens
            spreadGroups(pos, qn).forEach((g, gi) => g.forEach((p, li) => {
                const leg = qn(p) < 0 && /^\S+\s+\d\d\/\d\d\/\d{4}\s+[\d.]+\s+(Call|Put)/i.test(p.raw);
                const m = p.raw.match(/\s(Call|Put)\b/i), k = m ? m[1][0].toUpperCase() : 'O';
                if (li === 0) g.shade = count[k]++ % 2;
                const btn = (send, t, tip, red) => `<button class="fth-legf${red ? ' send' : ''}" data-send="${send}" data-sym="${esc(p.raw)}" data-qty="${-qn(p)}" title="${tip}">${t}</button>`;
                html += `<tr class="${k}${g.shade}${li === 0 && gi > 0 ? ' gs' : ''}"><td>${hiK(esc(p.sym))}</td><td class="r"><b style="color:${qn(p) < 0 ? '#b71c1c' : '#1b5e20'}">${esc(p.qty)}</b></td>` +
                    `<td class="r" title="${esc(p.cost)}">${esc(cost2(p.cost))}</td><td class="r">${esc(p.last)}</td><td class="r">${qn(p) < 0 ? `<b>${esc(p.bid)}</b>` : esc(p.bid)}</td><td class="r">${qn(p) > 0 ? `<b>${esc(p.ask)}</b>` : esc(p.ask)}</td><td class="r">${distCell(p, leg)}</td><td class="r"><b style="color:${plCol(p.pl)}">${esc(p.pl)}</b></td>` +
                    `<td class="c">${qn(p) > 0 ? `<input type="checkbox" class="fth-pick" data-sym="${esc(p.raw)}"${picked.has(p.raw) ? ' checked' : ''} title="Tick this bought leg, then CS / CSM on a sold leg closes the two together">` : ''}</td><td>` +
                    (leg ? btn('ask', 'SL', `Stop loss: shows a line with the quantity and stop price (${STOP_PRICE} to start) to change, then Send places a Buy Close STOP for this sold leg`) +
                           btn('add', 'Add', 'Add to this spread: shows a line opening MORE of this credit spread (this sold strike, the bought strike it is paired with, or the ✓ ticked bought leg) — change contracts / credit, then Send') +
                           btn('cs', 'CS', 'Close Spread: shows a line closing both legs of this spread, debit at the market price (sold leg ask − bought leg bid + ' + CSM_EXTRA.toFixed(2) + ') — change quantity / debit, then Send')
                         : qn(p) > 0 && /^\S+\s+\d\d\/\d\d\/\d{4}\s+[\d.]+\s+(Call|Put)/i.test(p.raw)
                         ? `<button class="fth-legf" data-send="sell" data-sym="${esc(p.raw)}" data-qty="${qn(p)}" data-bid="${esc(p.bid)}" title="Asks for quantity and limit price, then SENDS a Sell Close LIMIT order for this bought leg">Sell</button>` : '') + '</td>' + `<td class="r">${popCell(p, leg)}</td></tr>`;
            }));
            html = `<table><thead><tr>${['Symbol', 'Qty', 'Cost', 'Last', 'Bid', 'Ask', 'Away', 'P/L', '✓', 'Action', 'OTM %'].map((h, i) => `<th${i === 3 ? ' class="r" title="Last traded price"' : i > 0 && i < 8 ? ' class="r"' : i === 8 ? ' class="c" title="Tick one bought leg to close with CS / CSM"' : i === 10 ? ' class="r" title="Estimated chance the sold leg expires out of the money (SPX stays on the safe side of the strike), from the volatility implied by its mid price and the time left to the 4 pm close"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${html}</tbody></table>`;
        }
        setList('#fth-pos', html);
        updateDist();
        $('#fth-ptime').text(clock());
    }
    function legMsg(kind, msg) {
        formMsg(kind, msg);
        $('#fth-legmsg').show().html(hiK(esc(msg))).css('color', { ok: '#1b5e20', err: '#b71c1c' }[kind] || '#1565c0');
    }
    // F / P on a sold leg: Buy Close STOP for that leg, on a fresh order form in the frame. F = fill only, P = fill and SEND.
    // CS: fill an order that closes both legs of the spread at a CS_DEBIT net debit. CSM: the same at
    // (sold leg ask - bought leg bid + CSM_EXTRA). Either way you can change quantity / debit, then Send.
    const CS_DEBIT = 0.05, CSM_EXTRA = 0.10;   // CS / CSM only work out the order; Send fills, previews and sends it
    // Firstrade's spread form: leg 1 offers only Buy Open / Sell Close, leg 2 only Sell Open / Buy Close.
    // So to close: leg 1 = Sell Close the bought option, leg 2 = Buy Close the sold one.
    const CLOSE_SELS = { buy: 3, sell: 2 };
    function checkCloseSpread(c) {
        if (F$('#opt_choice').val() !== 'SP') throw new Error('not on the Spread form');
        for (const [n, K, tx] of [[CLOSE_SELS.buy, c.short, c.txB], [CLOSE_SELS.sell, c.long, c.txS]]) {
            const want = { transactionType: tx, contracts: String(c.qty), underlyingsymbol: c.root, expdate: c.exp, strike: strikeVal(K) };
            for (const [f, v] of Object.entries(want)) {
                const got = String(F$('#option_' + f + n).val() || '').toUpperCase();
                if (got !== String(v).toUpperCase()) throw new Error(`form check failed, ${f} of leg ${n - 1}: got "${got}", want "${v}"`);
            }
            if (!F$(`#option_callputtype${n}_${c.sd === 'P' ? 'put' : 'call'}`).prop('checked')) throw new Error('put/call not set');
        }
        const r = typeRadio('debit', '#limittype_C3');
        if (!r || !r.checked) throw new Error('Net Debit not selected');
        if (fVal('input[name="netprice_sp"]') !== c.price) throw new Error('price not set');
    }
    async function closeSpread(raw, send) {
        if (busy || autoBusy || loop) return legMsg('err', '✖ Another order is in progress — try again when it finishes.');
        busy = true; setButtons(false); lastFill = null;
        let sending = false;
        try {
            legMsg('info', 'Reading the spread from Positions…');
            const { pos } = parsePositions(await fetchDoc('/cgi-bin/acctpositions')), qn = p => Number(p.qty.replace(/,/g, ''));
            const parse = p => { const m = p.raw.match(/^(\S+)\s+(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Call|Put)/i); return m && { root: m[1].toUpperCase(), exp: m[2], K: parseFloat(m[3]), sd: m[4][0].toUpperCase(), q: qn(p) }; };
            let g, qty;
            const lp = pos.find(p => picked.has(p.raw) && qn(p) > 0), sp = pos.find(p => p.raw === raw && qn(p) < 0);
            if (lp) {                                    // ✓ ticked bought leg: close this sold leg together with it
                if (!sp) throw new Error('this sold leg is no longer on Positions');
                const a = parse(sp), b = parse(lp);
                if (!a || !b || a.root !== b.root || a.exp !== b.exp || a.sd !== b.sd) throw new Error(`the ticked bought leg (${shortSym(lp.raw)}) is not the same symbol, expiry and put/call as this sold leg`);
                g = [sp, lp];
                qty = Math.min(-a.q, b.q);
            } else {                                     // nothing ticked: the spread it is paired with on Positions
                g = spreadGroups(pos, qn).find(x => x.some(p => p.raw === raw));
                if (!g || g.length !== 2) throw new Error('no bought leg found to pair with this sold leg — tick the bought leg in the ✓ column');
                const a = parse(g.find(p => qn(p) < 0)), b = parse(g.find(p => qn(p) > 0));
                if (-a.q !== b.q) throw new Error(`the legs don't match (sold ${-a.q}, bought ${b.q}) — tick the bought leg to close it with in the ✓ column`);
                qty = b.q;
            }
            const s = parse(g.find(p => qn(p) < 0)), l = parse(g.find(p => qn(p) > 0));
            let debit = CS_DEBIT, how = '';
            if (send) {                                  // live quotes for today's SPXW, else the ones on Positions
                let ask = parseFloat(g.find(p => qn(p) < 0).ask), bid = parseFloat(g.find(p => qn(p) > 0).bid);
                if (s.root === ROOT && s.exp === todayET()) {
                    const [a, b] = await Promise.all([optQuote(s.sd, s.K), optQuote(l.sd, l.K)]);
                    if (!isNaN(a.ask)) ask = a.ask;
                    if (!isNaN(b.bid)) bid = b.bid;
                }
                if (!(ask > 0) || !(bid >= 0)) throw new Error('no bid/ask for these legs');
                debit = Math.max(0.05, Math.ceil((ask - bid + CSM_EXTRA) * 20 - 1e-6) / 20);
                how = ` (ask ${ask.toFixed(2)} − bid ${bid.toFixed(2)} + ${CSM_EXTRA.toFixed(2)})`;
                if (debit >= Math.abs(s.K - l.K)) throw new Error(`the quotes look wrong: a ${debit.toFixed(2)} debit on a ${Math.abs(s.K - l.K)}-wide spread`);
            }
            const price = debit.toFixed(2);
            const c = { root: s.root, exp: s.exp, sd: s.sd, qty, short: s.K, long: l.K, price };
            const name = `CLOSE SPREAD at ${price} DEBIT${how}: BUY CLOSE ${c.short}${c.sd} / SELL CLOSE ${c.long}${c.sd}, ${c.qty}× ${c.root} exp ${c.exp}`;
            const stops = await openStops().catch(() => null), st = c.root === ROOT && c.exp === todayET() && stops ? stops[legKey(c.sd, c.short)] : 0;
            const warn = st ? '\n⚠ The sold leg still has a working stop: cancel it (Can on Order Status), or Firstrade may reject this order.' : '';
            // CS and CSM: nothing goes to the order page yet. Check quantity + debit on the line under Positions, then Send
            formMsg('info', `Ready (nothing filled or sent yet): ${name}.` + warn);
            return csAsk(c, warn);
        } catch (e) { legMsg('err', sending ? `✖ Close spread NOT CONFIRMED: ${e.message}\nCheck Order Status before trying again.` : '✖ Close spread not sent: ' + e.message); log('close spread error', e); }
        finally { busy = false; setButtons(true); status(''); }
    }
    // fill the close-spread order on Firstrade's form (only once you click Send)
    async function fillCloseSpread(c) {
        await orderForm(true);
        await ensureSpreadForm();
        // Buy Close / Sell Close on the spread form: Firstrade's code (BC / SC, as on the single-order form) or the text
        const opt = (n, code, re) => {
            const all = F$('#option_transactionType' + n + ' option').toArray();
            const o = all.find(x => x.value.toUpperCase() === code) || all.find(x => re.test(x.textContent.replace(/\s+/g, ' ')));
            if (!o) throw new Error(`the spread form's leg ${n - 1} has no ${code === 'BC' ? 'Buy Close' : 'Sell Close'}. Its choices: ` +
                (all.map(x => `${x.value}="${x.textContent.trim()}"`).join(', ') || 'none'));
            return o.value;
        };
        c.txB = opt(CLOSE_SELS.buy, 'BC', /buy.*(close|cover)/i); c.txS = opt(CLOSE_SELS.sell, 'SC', /sell.*close/i);
        const ns = [CLOSE_SELS.buy, CLOSE_SELS.sell], each = fn => ns.forEach(fn);
        setVal('#option_transactionType' + CLOSE_SELS.buy, c.txB); setVal('#option_transactionType' + CLOSE_SELS.sell, c.txS);
        each(n => setVal('#option_contracts' + n, String(c.qty), ['keyup', 'change']));
        each(n => setVal('#option_underlyingsymbol' + n, c.root, ['keyup', 'change', 'blur', 'mouseout']));
        const expIn = () => ns.every(n => hasOpt('#option_expdate' + n, c.exp));
        try { await waitFor(expIn, 5000, 'exp dates'); }
        catch (e) { if (FW().getExpDate) each(n => FW().getExpDate(String(n))); await waitFor(expIn, 12000, 'exp ' + c.exp); }
        each(n => setVal('#option_expdate' + n, c.exp));
        const K = { [CLOSE_SELS.buy]: strikeVal(c.short), [CLOSE_SELS.sell]: strikeVal(c.long) };
        const kIn = () => ns.every(n => hasOpt('#option_strike' + n, K[n]));
        try { await waitFor(kIn, 5000, 'strikes'); }
        catch (e) { if (FW().getStrike) each(n => FW().getStrike(String(n))); await waitFor(kIn, 8000, 'strikes'); }
        each(n => setVal('#option_strike' + n, K[n]));
        each(n => pick(`#option_callputtype${n}_${c.sd === 'P' ? 'put' : 'call'}`));
        await formSettled(6000);
        for (const n of ns) if (F$('#option_strike' + n).val() !== K[n]) { await waitFor(() => hasOpt('#option_strike' + n, K[n]), 6000, 'strike ' + K[n]); setVal('#option_strike' + n, K[n]); }
        const r = typeRadio('debit', '#limittype_C3');
        if (!r) throw new Error('could not find "Net Debit" on the Firstrade spread form');
        pick(r);
        setVal('input[name="netprice_sp"]', c.price, ['keyup', 'change']);
        await sleep(300);
        checkCloseSpread(c);
    }
    const csName = c => `CLOSE SPREAD at ${c.price} DEBIT: BUY CLOSE ${c.short}${c.sd} / SELL CLOSE ${c.long}${c.sd}, ${c.qty}× ${c.root} exp ${c.exp}`;
    // preview + send the close-spread order that is on the form (all fields checked again first)
    async function sendCloseSpread(c, name, warn) {
        legMsg('info', `Previewing ${name}…`);
        await ensureFormQuotes(c.sd);
        checkCloseSpread(c);
        await openPreview(c.sd);
        checkCloseSpread(c);
        const btn = findSend();
        if (!btn) throw new Error('no Send Order button on the preview');
        legMsg('info', `Sending ${name}…`);
        btn.click();
        const res = await waitFor(() => { const e = spErr(); if (e) return { e };
            if (spDone() || F$('.submittedonly1').is(':visible') || F$('#optionorder_submitted_content').is(':visible')) return { ok: 1 }; },
            15000, 'order confirmation');
        if (res.e) throw new Error('Firstrade rejected it: ' + res.e + warn);
        legMsg('ok', `✔ ORDER SENT: ${name}. Check Order Status for the fill.` + warn);
        loadPositions(true);
    }
    // CS line under Positions: quantity + debit (editable) and Send
    function csAsk(c, warn) {
        $('#fth-legmsg').hide();
        askLine('#fth-slask', { title: 'Close spread', legs: [askLeg('S', 'BUY', c.root, c.exp, c.short, c.sd), askLeg('L', 'SELL', c.root, c.exp, c.long, c.sd)], dir: 'debit',
            qty: c.qty, max: c.qty, editQty: true, type: 'Limit', price: c.price, editPrice: true, warn: (warn || '').trim() }, { mode: 'cs', c, warn, max: c.qty });
    }
    async function csSend(c0, qty, price, warn) {
        if (busy || autoBusy || loop || cancelling || marketing) return legMsg('err', '✖ Another order is in progress — try again when it finishes.');
        const c = { ...c0, qty, price }, name = csName(c);
        let sending = false;
        busy = true; setButtons(false);
        try {
            legMsg('info', `Filling ${name}…`);
            await fillCloseSpread(c);                    // fill + check every field, then Preview and Send
            sending = true;
            await sendCloseSpread(c, name, warn);
        } catch (e) { legMsg('err', sending ? `✖ Close spread NOT CONFIRMED: ${e.message}\nCheck Order Status before trying again.` : '✖ Close spread not sent: ' + e.message); log('close spread send error', e); }
        finally { busy = false; setButtons(true); }
    }
    // SL?: ask at what price to close the sold leg, then fill the stop and SEND it (Send button or Enter)
    function slAsk(d) {
        $('#fth-legmsg').hide();
        const max = Math.abs(Number(d.qty));
        const o = optOf(d.sym); if (!o) return legMsg('err', '✖ Could not read that leg: ' + d.sym);
        askLine('#fth-slask', { title: 'Stop loss', legs: [askLeg('S', 'BUY', o.root, o.exp, o.K, o.sd)], dir: 'debit', qty: max, max, editQty: true,
            type: 'Stop', price: STOP_PRICE, editPrice: true }, { sym: d.sym, max, mode: 'sl' });
    }
    // Sell on a bought leg: ask quantity + limit price (starts at the bid), then SEND a Sell Close LIMIT, Day
    function sellAsk(d) {
        $('#fth-legmsg').hide();
        const max = Number(d.qty), bid = parseFloat(String(d.bid).replace(/[^\d.]/g, ''));
        const p0 = bid > 0 ? (Math.round(bid * 20) / 20 || 0.05).toFixed(2) : '0.05';
        const o = optOf(d.sym); if (!o) return legMsg('err', '✖ Could not read that leg: ' + d.sym);
        askLine('#fth-slask', { title: 'Sell long leg', legs: [askLeg('L', 'SELL', o.root, o.exp, o.K, o.sd)], dir: 'credit', qty: max, max, editQty: true,
            type: 'Limit', price: p0, editPrice: true }, { sym: d.sym, max, mode: 'sell' });
    }
    async function sellLong(raw, qty, price) {
        if (busy || autoBusy || loop || cancelling || marketing) return legMsg('err', '✖ Another order is in progress — try again when it finishes.');
        const o = optOf(raw); if (!o) return legMsg('err', '✖ Could not read that leg: ' + raw);
        const name = `SELL CLOSE ${qty}× ${o.root} ${o.K}${o.sd} exp ${o.exp}, LIMIT ${price}, Day`;
        let sending = false;
        busy = true; setButtons(false); lastFill = null;
        try {
            legMsg('info', `Placing ${name}…`);
            await orderForm(true);
            if (F$('#opt_choice').val() !== 'SO') setVal('#opt_choice', 'SO');
            await waitFor(() => F$('#optionsB_0').is(':visible'), 5000, 'Single Order form');
            const all = F$('#option_transactionType1 option').toArray();
            const op = all.find(x => x.value.toUpperCase() === 'SC') || all.find(x => /sell.*close/i.test(x.textContent));
            if (!op) throw new Error('the order form has no Sell Close');
            const l = { root: o.root, exp: o.exp, K: o.K, sd: o.sd, qty, otype: 'limit', price, tx: op.value };
            await fillStop(l);
            checkSingle(l);
            legMsg('info', `Sending ${name}…`);
            sending = true;
            await previewAndSend();
            legMsg('ok', `✔ ORDER SENT: ${name}. Check Order Status.`);
            loadPositions(true);
        } catch (e) {
            log('sell long error', e);
            legMsg('err', sending ? `✖ NOT CONFIRMED: ${name}: ${e.message}. Check Order Status before trying again.` : `✖ Not sent: ${e.message}`);
        } finally { busy = false; setButtons(true); loadOrders(); }
    }
    /* Add (sold leg): open MORE of the same credit spread. Sold strike = this leg; bought strike = the ✓ ticked bought
       leg if one is ticked (same root, expiry, put/call), else the bought leg it is paired with on Positions.
       Shows a line (contracts from the Contracts box, credit from the live bid − ask); Send places it (Open, credit). */
    async function addAsk(raw) {
        $('#fth-legmsg').hide();
        try {
            const { pos } = parsePositions(await fetchDoc('/cgi-bin/acctpositions')), qn = p => Number(p.qty.replace(/,/g, ''));
            const parse = p => { const m = p && p.raw.match(/^(\S+)\s+(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Call|Put)/i); return m && { root: m[1].toUpperCase(), exp: m[2], K: parseFloat(m[3]), sd: m[4][0].toUpperCase() }; };
            const sp = pos.find(p => p.raw === raw && qn(p) < 0), a = parse(sp);
            if (!a) throw new Error('this sold leg is no longer on Positions');
            if (a.root !== ROOT || a.exp !== todayET()) throw new Error(`only today's ${ROOT} spreads can be added to here`);
            let lp = pos.find(p => picked.has(p.raw) && qn(p) > 0), how = 'ticked';
            if (lp) { const b = parse(lp); if (!b || b.root !== a.root || b.exp !== a.exp || b.sd !== a.sd) throw new Error(`the ticked bought leg (${shortSym(lp.raw)}) is not the same symbol, expiry and put/call as this sold leg`); }
            else { const g = spreadGroups(pos, qn).find(x => x.some(p => p.raw === raw)); lp = g && g.find(p => qn(p) > 0); how = 'paired'; }
            const b = parse(lp);
            if (!b) throw new Error('no bought leg found to pair with this sold leg — tick the bought leg in the ✓ column');
            if (a.sd === 'P' ? !(b.K < a.K) : !(b.K > a.K)) throw new Error(`the bought ${b.K}${b.sd} is not ${a.sd === 'P' ? 'below' : 'above'} the sold ${a.K}${a.sd}, so it isn't a credit spread`);
            const c = { root: a.root, exp: a.exp, sd: a.sd, short: a.K, long: b.K };
            let cr = parseFloat($('#fth-credit').val());
            try { const [qs, ql] = await Promise.all([optQuote(c.sd, c.short), optQuote(c.sd, c.long)]); const v = qs.bid - ql.ask; if (v >= 0.05) cr = Math.floor(v * 20 + 1e-6) / 20; } catch (e) {}
            if (!(cr > 0)) cr = 0.05;
            const q0 = parseInt($('#fth-qty').val(), 10) || 1;
            askLine('#fth-slask', { title: 'Add to spread', legs: [askLeg('S', 'SELL', c.root, c.exp, c.short, c.sd), askLeg('L', 'BUY', c.root, c.exp, c.long, c.sd)], dir: 'credit',
                qty: q0, editQty: true, type: 'Limit', price: cr.toFixed(2), editPrice: true, note: `Opens more. Long strike: ${how === 'ticked' ? 'the one you ticked' : 'the one it is paired with'}.` }, { mode: 'add', c, max: 999 });
        } catch (e) { legMsg('err', '✖ Add: ' + e.message); }
    }
    async function addSend(c, qty, credit) {
        if (busy || autoBusy || loop || rp || best || cancelling || marketing) return legMsg('err', '✖ Another order is in progress — try again when it finishes.');
        const w = Math.abs(c.short - c.long), wasClose = poClose;
        legMsg('info', `Adding: SELL ${c.short}${c.sd} / BUY ${c.long}${c.sd} x${qty} @ ${credit} cr…`);
        poClose = false;                                  // Add always opens
        try {
            const r = await placeNow(c.sd, w, { k: { short: c.short, long: c.long }, qty, credit });
            const st = $('#fth-status').text();
            legMsg(r.sent ? (r.out && r.out.state === 'filled' ? 'ok' : 'info') : 'err', r.sent ? st : '✖ Not added: ' + st.replace(/^[✖⚠✔]\s*/, ''));
        } finally { poClose = wasClose; }
    }
    function slFill() {
        const $a = $('#fth-slask'), p = Number($a.find('.p').val()), q = Number($a.find('.q').val()), max = $a.data('max');
        if (!(Number.isInteger(q) && q >= 1 && q <= max)) return legMsg('err', `✖ Quantity must be a whole number from 1 to ${max}.`);
        if (!(p > 0 && Math.abs(p * 100 - Math.round(p * 100)) < 1e-6)) return legMsg('err', '✖ Enter a price like 1.00.');
        $a.hide();
        if ($a.data('mode') === 'cs') {
            const c = $a.data('c');
            if (p >= Math.abs(c.short - c.long)) return legMsg('err', `✖ A ${p.toFixed(2)} debit is not below the spread width (${Math.abs(c.short - c.long)}).`);
            $a.hide(); return csSend(c, q, p.toFixed(2), $a.data('warn'));
        }
        if ($a.data('mode') === 'add') {
            const c = $a.data('c');
            if (p >= Math.abs(c.short - c.long)) return legMsg('err', `✖ A ${p.toFixed(2)} credit is not below the spread width (${Math.abs(c.short - c.long)}).`);
            return addSend(c, q, p.toFixed(2));
        }
        if ($a.data('mode') === 'sell') return sellLong($a.data('sym'), q, p.toFixed(2));
        legOrder($a.data('sym'), q, true, p.toFixed(2));
    }
    async function legOrder(raw, qty, send, price = STOP_PRICE) {
        if (busy || autoBusy || loop) return legMsg('err', '✖ Another order is in progress — try again when it finishes.');
        const m = String(raw || '').match(/^(\S+)\s+(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Call|Put)/i);
        if (!m || !(qty > 0)) return legMsg('err', '✖ Could not read that leg: ' + raw);
        const leg = { root: m[1].toUpperCase(), exp: m[2], K: parseFloat(m[3]), sd: m[4][0].toUpperCase(), qty, price };
        const name = `BUY CLOSE ${leg.qty}× ${leg.root} ${leg.K}${leg.sd} exp ${leg.exp}, STOP ${price}, Day`;
        let sending = false;
        busy = true; setButtons(false); lastFill = null;
        try {
            legMsg('info', `${send ? 'Placing' : 'Filling'} ${name}…`);
            await orderForm(true);
            await fillStop(leg);
            if (!send) legMsg('ok', `✔ Filled in the background (not sent): ${name}.\nAll fields checked. Preview and send it yourself in the Order Form panel.`);
            else {
                legMsg('info', `Filled — sending ${name}…`);
                sending = true;
                await previewAndSend();
                legMsg('ok', `✔ ORDER PLACED: ${name}.\nIt's a working stop order now — see Order Status.`);
            }
        } catch (e) {
            legMsg('err', `✖ ${sending ? 'Send not confirmed' : send ? 'NOT placed' : 'Fill failed'} for ${leg.qty}× ${leg.K}${leg.sd}: ${e.message}` +
                          (sending ? '\nCheck Order Status before trying again.' : ''));
            log('leg F/P error', e);
        } finally { busy = false; setButtons(true); status(''); }
    }

    /* ---------- Auto-sell: a stop on a sold leg filled → sell the bought leg of that spread ----------
       MARKET, Day, right away (no waiting for a fill price). Sends by itself, no confirmation. Off until you turn it on.
       Only stops that were seen working while it was on count, each one once (remembered in localStorage).
       Never sells a bought option that another sold option still needs. This page must stay open. */
    const AS_KEY = 'fthAutoSell', AS_POLL_MS = 1000, AS_TRIES = 5, AS_POS_WAIT_MS = 3 * 60 * 1000;
    const asLoad = () => { let s = {}; try { s = JSON.parse(localStorage.getItem(AS_KEY) || '{}') || {}; } catch (e) {}
        return s.day === todayET() ? s : { on: !!s.on, day: todayET(), work: {}, done: {}, mate: {} }; };
    const asSave = s => localStorage.setItem(AS_KEY, JSON.stringify(s));
    const asSet = (id, v) => { const s = asLoad(); s.done[id] = v; asSave(s); };
    function asButton() { const on = asLoad().on; $('#fth-as').text('Auto-sell long leg: ' + (on ? 'ON' : 'OFF')).toggleClass('on', on); closedBar(); }
    function asToggle() {
        const on = !asLoad().on;
        asSave({ on, day: todayET(), work: {}, done: {}, mate: {} });
        asButton();
        formMsg(on ? 'warn' : 'info', on ? 'Auto-sell is ON: when a stop on a sold leg fills, the bought leg is sold to close at MARKET right away, automatically. Keep this page open.' : 'Auto-sell is OFF.');
    }
    const optOf = t => { const m = String(t || '').match(/^(\S+)\s+(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Call|Put)/i);
        return m ? { root: m[1].toUpperCase(), exp: m[2], K: parseFloat(m[3]), sd: m[4][0].toUpperCase() } : null; };
    const asKey = o => `${o.root}|${o.exp}|${o.sd}|${o.K}`;
    function asOrders(doc) {                             // single-leg orders on Order Status
        return [...doc.querySelectorAll('#order_status tbody tr[id]')].map(tr => {
            const td = tr.querySelectorAll('td'); if (td.length < 9) return null;
            const tx = cellLines(td[1]).filter(Boolean), o = optOf(cellLines(td[3])[0]); if (tx.length !== 1 || !o) return null;
            const can = !!tr.querySelector('.can'), cell = td[8].cloneNode(true); cell.querySelectorAll('.can, .edi2').forEach(x => x.remove());
            return { ...o, id: tr.id, tx: tx[0], qty: parseFloat((cellLines(td[2])[0] || '').replace(/,/g, '')), type: txt(td[4]), st: txt(cell), can };
        }).filter(Boolean);
    }
    const asWait = {};                                   // id → { tries, next, since }
    let asBusy = false;
    async function asTick() {
        if (asBusy || !asLoad().on) return;
        const et = etNow(), hm = et.getHours() * 100 + et.getMinutes();
        if (et.getDay() % 6 === 0 || hm < 930 || hm >= 1600) return;
        asBusy = true;
        try {
            // one browser tab at a time
            if (navigator.locks) await navigator.locks.request('fth-auto-sell', { ifAvailable: true }, async l => { if (l) await asCheck(); });
            else await asCheck();
        } catch (e) { log('auto-sell', e); }
        finally { asBusy = false; }
    }
    async function asCheck() {
        const doc = await fetchDoc('/cgi-bin/orderstatus');
        if (!doc.querySelector('#order_status')) return;
        const orders = asOrders(doc), s = asLoad(); if (!s.on) return;
        const stops = orders.filter(o => /^buy(\s+to)?\s+close/i.test(o.tx) && /stop/i.test(o.type));
        const filled = o => /bought|filled|executed/i.test(o.st) && !/partial|cancel|reject|expire/i.test(o.st);
        // remember working stops, and which bought leg belongs to each sold leg (while both are still there)
        const working = stops.filter(o => o.can || /\bopen\b/i.test(o.st)).filter(o => !filled(o));
        let dirty = false;
        for (const o of working) if (!s.work[o.id]) { s.work[o.id] = 1; dirty = true; }
        if (working.length) {
            const pd = await fetchDoc('/cgi-bin/acctpositions'), { pos } = parsePositions(pd);
            for (const g of spreadGroups(pos, p => Number(p.qty.replace(/,/g, '')))) {
                if (g.length !== 2) continue;
                const sp = g.find(p => /^-/.test(p.qty)), lp = g.find(p => !/^-/.test(p.qty)), a = sp && optOf(sp.raw), b = lp && optOf(lp.raw);
                if (a && b && s.mate[asKey(a)] !== b.K) { s.mate[asKey(a)] = b.K; dirty = true; }
            }
        }
        if (dirty) asSave(s);
        for (const o of stops) if (s.work[o.id] && !s.done[o.id] && filled(o)) { await asSell(o, orders); return; }
    }
    async function asSell(o, orders) {
        const w = asWait[o.id] = asWait[o.id] || { tries: 0, next: 0, since: Date.now() };
        if (Date.now() < w.next) return;
        const what = `${o.qty}× ${o.root} ${o.K}${o.sd}`, say = (k, t) => legMsg(k, t);
        const giveUp = why => { asSet(o.id, 'gave up'); say('err', `✖ AUTO-SELL DID NOT RUN. The stop on ${what} filled, but ${why}. Sell the bought leg yourself.`); };
        const pm = o.st.match(/@\s*\$?\s*([\d,]*\.?\d+)/), fill = pm ? pm[1] : '?';   // for messages only
        if (!(o.qty >= 1)) return giveUp('its quantity couldn\'t be read');
        if (busy || autoBusy || loop || cancelling || marketing || ((formShown || (frame && document.activeElement === frame)) && Date.now() - w.since < 60000))
            return formMsg('warn', `Auto-sell: the stop on ${what} filled. Waiting for the other order to finish…`);
        // what can be sold: this spread's bought leg, never more than the bought contracts no other sold leg needs
        const pd = await fetchDoc('/cgi-bin/acctpositions');
        if (!pd.querySelector('.positions, #option_positiontable, tr.header_total')) return;
        const held = parsePositions(pd).pos.map(p => ({ ...optOf(p.raw), q: Number(p.qty.replace(/,/g, '')) })).filter(p => p.root === o.root && p.exp === o.exp && p.sd === o.sd);
        const K = asLoad().mate[asKey(o)], leg = K === undefined ? null : held.find(p => p.K === K && p.q > 0);
        if (K === undefined) return giveUp('its bought leg isn\'t known');
        const sells = orders.filter(x => x.can && /^sell(\s+to)?\s+close/i.test(x.tx) && x.root === o.root && x.exp === o.exp && x.sd === o.sd);
        const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
        const spare = sum(held, p => p.q) - sum(sells, x => x.qty || 0);
        const qty = Math.min(o.qty, leg ? leg.q - sum(sells.filter(x => x.K === K), x => x.qty || 0) : 0, spare);
        if (!(qty >= 1)) {                               // Positions can lag behind the fill
            if (Date.now() - w.since > AS_POS_WAIT_MS) return giveUp('Positions shows no spare bought contracts to sell');
            return formMsg('warn', `Auto-sell: the stop on ${what} filled @ ${fill}. Waiting for Positions to update…`);
        }
        const name = `SELL CLOSE ${qty}× ${o.root} ${K}${o.sd} exp ${o.exp}, MARKET, Day`;
        let sending = false;
        busy = true; setButtons(false); lastFill = null;
        try {
            say('warn', `Auto-sell: the stop on ${what} filled @ ${fill}. Placing ${name}…`);
            await orderForm(true);
            if (F$('#opt_choice').val() !== 'SO') setVal('#opt_choice', 'SO');
            await waitFor(() => F$('#optionsB_0').is(':visible'), 5000, 'Single Order form');
            const opt = F$('#option_transactionType1 option').toArray().find(x => /sell.*close/i.test(x.textContent));
            const l = { root: o.root, exp: o.exp, K, sd: o.sd, qty, otype: 'market', tx: opt ? opt.value : 'SC' };
            await fillStop(l);
            checkSingle(l);
            if (!asLoad().on) throw new Error('Auto-sell was turned off');
            asSet(o.id, 'sending'); sending = true;      // from here on it is never tried again: no double orders
            await previewAndSend();
            asSet(o.id, 'sent');
            say('ok', `✔ AUTO-SELL SENT: ${name}. (The stop on ${what} filled @ ${fill}.) Check Order Status.`);
        } catch (e) {
            log('auto-sell error', e);
            if (sending) say('err', `✖ AUTO-SELL NOT CONFIRMED: ${name}: ${e.message}. It won't be tried again — check Order Status.`);
            else if (++w.tries >= AS_TRIES) giveUp(e.message);
            else { w.next = Date.now() + 5000; formMsg('err', `Auto-sell: ${e.message}. Trying again (${w.tries + 1} of ${AS_TRIES})…`); }
        } finally { busy = false; setButtons(true); loadOrders(); }
    }

    /* ---------- 4) Order Form panel: what is on the Firstrade form in the hidden frame right now ----------
       It only reads the form; filling, Preview and Send are done by the code above. */
    const formLog = [];
    function formMsg(kind, msg) {       // what every button is doing, newest on top
        if (!$('#fth-fmsg').length) return;
        if (!msg || (formLog[0] && formLog[0].msg === msg)) return;
        formLog.unshift({ at: clock().slice(0, 8), msg, col: { ok: '#1b5e20', err: '#b71c1c', warn: '#e65100' }[kind] || '#1565c0' });
        formLog.length = Math.min(formLog.length, 12);
        $('#fth-fmsg').html(formLog.map((l, i) => `<div style="color:${l.col}${i ? ';opacity:.6;font-weight:400' : ''}"><span style="color:#78909c">${l.at}</span> ${hiK(esc(l.msg))}</div>`).join(''))[0].scrollTop = 0;
    }
    const fSel = sel => { const o = F$(sel + ' option:selected'); return o.length ? orderText(o.text()) : ''; };
    const fVal = sel => orderText(F$(sel).val());
    const fChecked = sel => F$(sel).length > 0 && F$(sel).prop('checked');
    function formLeg(n) {
        const side = fChecked(`#option_callputtype${n}_put`) ? 'P' : fChecked(`#option_callputtype${n}_call`) ? 'C' : '', K = parseFloat(fVal('#option_strike' + n));
        return { act: fSel('#option_transactionType' + n), qty: fVal('#option_contracts' + n), sym: fVal('#option_underlyingsymbol' + n).toUpperCase(),
                 exp: fVal('#option_expdate' + n), K, side, quote: K > 0 && side ? legQuoted(K, side) : null };
    }
    function checkedType(refSel = '#option_priceType3') {        // Market / Limit 0.75: the price type picked on the single-order form
        const ref = F$(refSel)[0], r = ref && r_group(ref).find(x => x.checked); if (!r) return '—';
        const lb = r.ownerDocument.querySelector(`label[for="${r.id}"]`) || r.closest('label'), t = txt(lb) || (txt(r.nextSibling) || 'other');
        const li = refSel === '#option_priceType3' && /^limit/i.test(t) ? limitInput() : null;
        return t + (li ? ' ' + li.value : '');
    }
    function renderForm() {
        if (!panel || !onHome() || document.hidden) return;
        const show = (stage, html) => { $('#fth-fstage').text(stage); setList('#fth-fview', html); };
        const note = t => `<div class="fth-fnote">${esc(t)}</div>`;
        if (!frame || !frame.isConnected) return show('not open', note('Click any order button and the order shows here.'));
        try {
            if (!F$('#opt_choice').length) return show('opening…', note('Opening the Firstrade order form…'));
            const choice = F$('#opt_choice').val(), single = choice === 'SO';
            if (choice !== 'SP' && !single) return show('open', note('Form is open, no order on it yet.'));
            const vis = sel => F$(sel).is(':visible');
            const stage = vis('#sp_confirmed') || vis('.submittedonly1') || vis('#optionorder_submitted_content') ? 'ORDER SENT'
                : findSend() || vis('.previewonly1') || vis('#optionorder_preview_content') || vis('#option_preview_submitOrder1') ? 'PREVIEW (not sent)'
                : busy || autoBusy ? 'filling…' : 'on the form (not sent)';
            const legs = (single ? [1] : [2, 3]).map(formLeg);
            const stop = single && fChecked('#option_priceType3');
            const price = single ? (stop ? 'Stop ' + (fVal('#option_stopPrice1') || '—') : checkedType())
                                 : fChecked('#limittype_C3') ? (fVal('input[name="netprice_sp"]') || '—') + ' credit' : (t => t + (/debit/i.test(t) ? ' ' + fVal('input[name="netprice_sp"]') : ''))(checkedType('#limittype_C3'));
            const rows = legs.map((l, i) => {
                const sell = /sell/i.test(l.act);
                return `<tr><td><b style="color:${sell ? '#b71c1c' : '#1b5e20'}">${esc(l.act || '—')}</b></td><td class="r">${esc(l.qty || '—')}</td><td>${esc(l.sym || '—')}</td><td>${esc(l.exp || '—')}</td>` +
                    `<td class="r"><b>${l.K > 0 ? l.K : '—'}</b></td><td>${l.side === 'P' ? 'Put' : l.side === 'C' ? 'Call' : '—'}</td><td>${l.quote === null ? '—' : l.quote ? '<span style="color:#1b5e20">✔ loaded</span>' : 'waiting…'}</td>` +
                    (i ? '' : `<td class="x" rowspan="${legs.length}">${single ? 'Single' : 'Spread'}</td><td class="x" rowspan="${legs.length}">${esc(price)}</td>` +
                              `<td class="x" rowspan="${legs.length}">${single ? esc(fSel('#option_duration1') || '—') : '—'}</td>`) + '</tr>';
            }).join('');
            const err = spErr(), prev = vis('#sp_preview') ? orderText(F$('#sp_preview')[0].innerText).slice(0, 900) : '';
            show(stage, `<table><thead><tr>${['Action', 'Qty', 'Symbol', 'Expiry', 'Strike', 'Type', 'Quote', 'Order', 'Price', 'Duration'].map((h, i) => `<th${i === 1 || i === 4 ? ' class="r"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>` +
                (prev ? `<div class="fth-fprev">${esc(prev)}</div>` : '') + (err ? `<div class="fth-fprev" style="color:#b71c1c">${esc(err)}</div>` : ''));
        } catch (e) { show('loading…', note('Waiting for the Firstrade order form…')); }
    }
    setInterval(renderForm, 300);
    setInterval(placeFrames, 200);
    window.addEventListener('resize', placeFrames);
    document.addEventListener('scroll', placeFrames, true);

    /* ---------- 3) Place Order panel ---------- */
    let panel;
    function status(msg, kind) {
        formMsg(kind, msg);
        const c = { ok: '#1b5e20', err: '#b71c1c', warn: '#e65100' }[kind] || '#333';
        $('#fth-status').html(hiK(esc(msg))).css({ color: c, 'white-space': 'pre-line' });
    }
    function setButtons(on) { $('#fth-put, #fth-call, #fth-put2, #fth-call2, #fth-stop, .fth-auto, .fth-fill, .fth-place').prop('disabled', !on).css('opacity', on ? 1 : 0.5); if (poClose) $('.fth-auto, .fth-loop, .fth-best, .fth-rp').prop('disabled', true).css('opacity', .4); }
    function showSpot(s) {
        const first = !(curSpot > 1000);
        curSpot = s.spot;
        if (first) setTimeout(refreshQuotes, 0);      // bid/ask as soon as the panel has a spot price
        // green when SPX is up today, red when down, black when flat or unknown
        const up = s.chg > 0, down = s.chg < 0, col = up ? '#2e7d32' : down ? '#c62828' : '#000';
        $('#fth-spot').text(s.spot.toFixed(2)).css('color', col);
        $('#fth-chg').text(isNaN(s.chg) ? '' : (up ? '▲ +' : down ? '▼ ' : '') + s.chg.toFixed(2) +
                           (isNaN(s.pct) ? '' : ' (' + (s.pct > 0 ? '+' : '') + s.pct.toFixed(2) + '%)')).css('color', col);
        // day's low / high: from the quote; if Firstrade doesn't send them, the lowest / highest seen today on this page
        let lo = s.lo, hi = s.hi, seen = false;
        if (isNaN(lo) || isNaN(hi)) {
            let m = {}; try { m = JSON.parse(localStorage.getItem('fthSpxLH') || '{}'); } catch (e) {}
            if (m.d !== todayET()) m = { d: todayET(), lo: s.spot, hi: s.spot };
            m.lo = Math.min(m.lo, s.spot); m.hi = Math.max(m.hi, s.spot);
            try { localStorage.setItem('fthSpxLH', JSON.stringify(m)); } catch (e) {}
            if (isNaN(lo)) { lo = m.lo; seen = true; } if (isNaN(hi)) { hi = m.hi; seen = true; }
        }
        $('#fth-lh').html(`L <b>${lo.toFixed(2)}</b> · H <b>${hi.toFixed(2)}</b>`)
            .attr('title', seen ? "Day's low / high as seen on this page today (Firstrade's quote has no high/low)" : "Day's low / high");
        $('#fth-src').text(s.src.replace('$', '')); recompute(); updateDist();
    }
    // automatic sell strike: quote every strike from just out of the money to AUTO_RANGE away,
    // then take the FARTHEST sell strike where (sell bid - buy ask) for the 20w spread >= Credit box (default 0.05)
    let scanBusy = false, scanTimer = null, scanNote = { P: '', C: '', P2: '', C2: '' };
    async function autoScan() {
        if (scanBusy || document.hidden || !onHome() || !(curSpot > 1000)) return;
        scanBusy = true;
        try {
            const spot = curSpot, target = parseFloat($('#fth-credit').val()) || 0.05;
            for (const sd of ['P', 'C']) {
                const rows = [[sd, width], [sd + '2', WIDTH2]].filter(([key]) => fixedK[key] === null)   // rows you didn't pick by hand
                    .filter(([key]) => SHOW_MAIN || key.endsWith('2'));
                if (!rows.length) continue;
                const near = sd === 'P' ? Math.ceil(spot / STEP) * STEP - STEP : Math.floor(spot / STEP) * STEP + STEP;
                const n = AUTO_RANGE / STEP, maxW = SHOW_MAIN ? Math.max(width, WIDTH2) : WIDTH2, ks = [];
                for (let i = 0; i <= n + maxW / STEP; i++) ks.push(sd === 'P' ? near - i * STEP : near + i * STEP);
                const q = {};
                for (let i = 0; i < ks.length; i += 8)                  // 8 quotes at a time
                    await Promise.all(ks.slice(i, i + 8).map(async K => { q[K] = await optQuote(sd, K); }));
                for (const [key, w] of rows) {
                    let pick = null;
                    for (let i = n; i >= 0; i--) {                      // farthest first
                        const K = ks[i], L = sd === 'P' ? K - w : K + w;
                        const nat = q[K] && q[L] ? q[K].bid - q[L].ask : NaN;
                        if (nat >= target - 1e-9) { pick = K; break; }
                    }
                    autoK[key] = pick;
                    scanNote[key] = pick === null ? `no strike gives ${target.toFixed(2)} — using ${DISTANCE} away` : '';
                    log('auto strike', key, w + 'w', pick, 'target', target);
                }
            }
            recompute();
        } catch (e) { log('auto scan error', e); }
        finally { scanBusy = false; }
    }

    /* ---------- Auto place (10w): find where the spread's credit hits 0, go AUTO_PLACE_AWAY strikes farther out,
       fill that spread at the Credit box price, Preview (limit + quote checks) and SEND the order. ---------- */
    async function zeroCreditStrike(side, w) {
        const spot = curSpot;
        if (!(spot > 1000)) throw new Error('no SPX spot yet');
        const near = side === 'P' ? Math.ceil(spot / STEP) * STEP - STEP : Math.floor(spot / STEP) * STEP + STEP;
        const n = AUTO_RANGE / STEP, ks = [];
        for (let i = 0; i <= n + w / STEP; i++) ks.push(side === 'P' ? near - i * STEP : near + i * STEP);
        const q = {};
        for (let i = 0; i < ks.length; i += 8)                      // 8 quotes at a time
            await Promise.all(ks.slice(i, i + 8).map(async K => { q[K] = await optQuote(side, K); }));
        for (let i = 0; i <= n; i++) {                              // from spot outwards: first strike where sell bid - buy ask <= 0
            const K = ks[i], L = side === 'P' ? K - w : K + w;
            const nat = q[K] && q[L] ? q[K].bid - q[L].ask : NaN;
            if (isNaN(nat)) continue;
            if (nat <= 1e-9) return { K, L, bid: q[K].bid, ask: q[L].ask, nat };
        }
        return null;
    }
    let autoBusy = false;
    async function autoPlace(side) {
        if (poClose) return status('✖ Auto only opens spreads — tick Open first.', 'err');
        if (busy || autoBusy) return;                               // one Auto place at a time (no double orders)
        autoBusy = true; $('.fth-auto').prop('disabled', true).css('opacity', .5);
        const tag = side === 'P' ? 'PUT' : 'CALL', w = WIDTH2;
        try {
            status(`Auto place ${tag}: scanning ${w}w spreads for the strike where the credit is 0…`);
            const z = await zeroCreditStrike(side, w);
            if (!z) { status(`✖ Auto place ${tag}: no ${w}w spread within ${AUTO_RANGE} points has a 0 credit`, 'err'); return; }
            const target = side === 'P' ? z.K - AUTO_PLACE_AWAY * STEP : z.K + AUTO_PLACE_AWAY * STEP;
            log('auto place', tag, 'zero credit at', z, '→ sell', target);
            fixedK[side + '2'] = target; recompute();               // show it on the 10w row
            status(`Auto place ${tag}: credit is 0 at ${z.K}/${z.L} (bid ${fmt(z.bid)} − ask ${fmt(z.ask)}) → ` +
                   `${AUTO_PLACE_AWAY} strikes out: SELL ${target} / BUY ${side === 'P' ? target - w : target + w}. Filling…`);
            await fill(side, w);
            if (!lastFill) return;                                   // fill showed its own error
            const f = lastFill;
            await waitIdle();
            await preview();                                         // limit + quote checks, opens Firstrade Preview
            const send = findSend();
            if (!send) return;                                       // preview blocked or rejected: its message is shown
            // Auto place SENDS the order (OK stops at Preview)
            status(`Auto place ${tag}: sending SELL ${f.k.short} / BUY ${f.k.long} x${f.qty} @ ${f.credit} credit…`);
            log('auto place: sending', f);
            send.click();
            const r = await waitFor(() => { const e = spErr(); if (e) return { e };
                if (spDone() || F$('.submittedonly1').is(':visible') || F$('#optionorder_submitted_content').is(':visible')) return { ok: 1 }; },
                15000, 'order confirmation (check Order Status!)');
            if (r.e) throw new Error('Firstrade rejected order: ' + r.e);
            status(`✔ Auto place ${tag} SENT: SELL ${ROOT} ${f.k.short}${side} / BUY ${f.k.long}${side} x${f.qty} @ ${f.credit} credit. Check Order Status.`, 'ok');
            log('auto place: sent', f);
            loadPositions(true);
        } catch (e) { status('✖ Auto place: ' + e.message, 'err'); log('auto place error', e); }
        finally { autoBusy = false; $('.fth-auto').prop('disabled', false).css('opacity', 1); if (poClose) $('.fth-auto').prop('disabled', true).css('opacity', .4); }
    }

    // P: place now: fill this row's spread, Preview (limit + quote checks) and SEND, in one click
    // Over Max Contracts: warn and ask (the button turns to Sure?); a 2nd click within 6 s places it anyway
    let limitOverride = false, overArm = { key: null, at: 0 };
    function overAsk(side, w, qty, key, $btn, label) {
        if (poClose) return true;
        const over = limitCheck(side, w, qty);
        if (!over) return true;
        if (overArm.key === key && Date.now() - overArm.at < 6000) { overArm = { key: null, at: 0 }; $btn.text(label).removeClass('armed'); return 'override'; }
        overArm = { key, at: Date.now() };
        $btn.text('Sure?').addClass('armed');
        setTimeout(() => { if (overArm.key === key) { overArm = { key: null, at: 0 }; $btn.text(label).removeClass('armed'); } }, 6000);
        status(`⚠ Over Max Contracts: ${over}\nClick Sure? within 6 s to place it anyway.`, 'warn');
        return false;
    }
    // returns { sent, out } (out = waitOutcome result) so Best can follow up
    /* Best: find the best (farthest) strike that fills at the Credit box price.
       1) scan: farthest sell strike where live sell bid − buy ask >= credit (= K0)
       2) start BEST_EXTRA strikes farther out, send the spread (Contracts box, Credit box)
       3) filled → done. Pending after LOOP_FILL_WAIT_S → cancel it (must be confirmed cancelled), one strike closer, again
       Stops after trying K0, on any error, on a part fill, or when you click Best again. Opening only. */
    const BEST_EXTRA = 5;
    let best = null;                                   // { side, stop }
    async function scanK0(side, w, credit) {
        const spot = curSpot; if (!(spot > 1000)) throw new Error('no SPX price yet');
        const near = side === 'P' ? Math.floor(spot / STEP) * STEP : Math.ceil(spot / STEP) * STEP;
        const ks = []; for (let i = 1; i <= AUTO_RANGE / STEP; i++) ks.push(side === 'P' ? near - i * STEP : near + i * STEP);
        const need = new Set(); ks.forEach(k => { need.add(k); need.add(side === 'P' ? k - w : k + w); });
        const q = {}; await Promise.all([...need].map(async k => { q[k] = await optQuote(side, k); }));
        let k0 = null;
        for (const k of ks) { const l = side === 'P' ? k - w : k + w, c = q[k] && q[l] ? q[k].bid - q[l].ask : NaN; if (c >= credit - 1e-9) k0 = k; }
        return k0;
    }
    // FBS click: scan only (nothing sent) and show the plan on the confirmation line; Send starts bestRun
    async function bestPlan(side) {
        const tag = side === 'P' ? 'PUT' : 'CALL', w = WIDTH2;
        const credit = parseFloat($('#fth-credit').val()), qty = parseInt($('#fth-qty').val(), 10);
        if (poClose) return status('✖ FBS only opens spreads — tick Open first.', 'err');
        if (!(credit > 0 && credit < w) || !(qty >= 1)) return status('✖ Enter the credit and contracts first.', 'err');
        status(`FBS ${tag}: scanning for the farthest strike paying ${credit.toFixed(2)}… (nothing is sent)`, 'warn');
        try {
            const k0 = await scanK0(side, w, credit);
            if (k0 === null) return status(`✖ FBS ${tag}: no strike pays ${credit.toFixed(2)} right now.`, 'err');
            const start = k0 - (side === 'P' ? 1 : -1) * BEST_EXTRA * STEP, lg = k => side === 'P' ? k - w : k + w;
            askLine('#fth-pask', { title: 'FBS ' + tag, legs: [askLeg('S', 'SELL', ROOT, todayET(), start, side), askLeg('L', 'BUY', ROOT, todayET(), lg(start), side)], dir: 'credit',
                qty, type: 'Limit', price: credit.toFixed(2),
                note: `This is the first try. Then one strike closer each time, up to selling ${k0}${side} (pays ${credit.toFixed(2)} now).` },
                { side, mode: 'fbs', plan: { k0, start, w, qty, credit: credit.toFixed(2) } });
            status(`FBS ${tag}: plan ready — click Send to start (real orders), ✕ to drop it.`, 'info');
        } catch (e) { status(`✖ FBS ${tag}: ${e.message}`, 'err'); }
    }
    async function bestRun(side, $btn, plan) {
        const tag = side === 'P' ? 'PUT' : 'CALL', w = plan.w;
        const credit = parseFloat(plan.credit), qty = plan.qty;
        best = { side, stop: false }; fastRun = true;
        $btn.text('Stop').addClass('armed');
        const tried = [];
        try {
            if (poClose) throw new Error('FBS only opens spreads — tick Open first');
            if (!(credit > 0 && credit < w)) throw new Error('enter a credit first');
            if (!(qty >= 1)) throw new Error('enter the contracts first');
            const over = limitCheck(side, w, qty); if (over) throw new Error('over Max Contracts: ' + over);
            const k0 = plan.k0, dir = side === 'P' ? 1 : -1;  // one strike closer to the money
            let k = plan.start;
            formMsg('info', `FBS ${tag}: ${k0}${side} pays ${credit.toFixed(2)} now. Starting ${BEST_EXTRA} strikes farther, at ${k}${side}.`);
            while (true) {
                if (best.stop) { status(`■ FBS ${tag} stopped by you. Tried: ${tried.join(', ') || 'none'}.`, 'warn'); return; }
                if (itm(side, k, curSpot)) throw new Error(`${k}${side} would be in the money`);
                const kk = { short: k, long: side === 'P' ? k - w : k + w };
                status(`FBS ${tag}: trying ${kk.short}/${kk.long}${side} x${qty} @ ${credit.toFixed(2)} cr… (tried: ${tried.join(', ') || 'none'})`, 'warn');
                const r = await placeNow(side, w, { k: kk, qty, credit: credit.toFixed(2) }, false, true);
                tried.push(k + side);
                if (!r.sent) throw new Error('order not sent — see the message above');
                const out = r.out || {};
                if (out.state === 'filled') { status(`✔ BEST STRIKE: ${kk.short}/${kk.long}${side} x${qty} FILLED @ ${credit.toFixed(2)} cr. (Tried: ${tried.join(', ')}.)`, 'ok'); return; }
                if (out.state !== 'pending' || !out.o) throw new Error(`order ${out.o ? out.o.status : 'not found on Order Status'} — check Order Status`);
                status(`FBS ${tag}: ${kk.short}${side} still pending — cancelling…`, 'warn');
                const what = `${kk.short}/${kk.long}${side} x${qty} spread`;
                const c = await cancelOrder(out.o.id, what, true);
                if (!c || /partial|bought|sold|filled/i.test(c)) {
                    const st = await orderState(out.o.id).catch(() => null);
                    if (st && /bought|sold|filled/i.test(st) && !/partial|cancel/i.test(st)) { status(`✔ BEST STRIKE: ${what} FILLED while cancelling (${st}). (Tried: ${tried.join(', ')}.)`, 'ok'); return; }
                    throw new Error(`the ${kk.short}${side} order is ${st || 'not confirmed cancelled'} — stopped so no second order goes out. Check Order Status`);
                }
                if (k === k0) { status(`■ FBS ${tag}: no fill down to ${k0}${side}, where the credit was ${credit.toFixed(2)} — stopped. Tried: ${tried.join(', ')}.`, 'warn'); return; }
                k += dir * STEP;
                const over2 = limitCheck(side, w, qty); if (over2) throw new Error('over Max Contracts: ' + over2);
            }
        } catch (e) { status(`✖ FBS ${tag} stopped: ${e.message}${tried.length ? `\nTried: ${tried.join(', ')}.` : ''}`, 'err'); log('best error', e); }
        finally { best = null; fastRun = false; dropCancelFrame(); loadPositions(true); $btn.text('FBS').removeClass('armed'); }
    }
    /* RP (recurring P): send the spread at the row's strike / Credit / Contracts as it is when you click; each time it
       FILLS, send the same again. If one stays pending FAST_FILL_WAIT_S, cancel it (must be confirmed cancelled) and
       send it again. Stops when the next would go over Max Contracts, after RP_MAX_REPLACE re-sends in a row with no
       fill, on any error, or when you click RP again. Opening only. */
    let rp = null;                                     // { side, stop }
    async function rpRun(side, $btn, ov) {                // ov = the values you sent from the confirmation line
        const tag = side === 'P' ? 'PUT' : 'CALL', w = Math.abs(ov.k.short - ov.k.long);
        const credit = parseFloat(ov.credit), qty = ov.qty;
        rp = { side, stop: false }; fastRun = true;
        $btn.text('Stop').addClass('armed');
        let n = 0, k, redo = 0, posDirty = true;
        try {
            if (poClose) throw new Error('RP only opens spreads — tick Open first');
            if (!(curSpot > 1000)) throw new Error('no SPX price yet');
            if (!(credit > 0 && credit < w) || !(qty >= 1)) throw new Error('enter the credit and contracts first');
            k = ov.k;                                         // fixed for the whole run
            const name = `${k.short}/${k.long}${side} x${qty} @ ${credit.toFixed(2)} cr`;
            while (true) {
                if (rp.stop) { status(`■ RP ${tag} stopped by you after ${n} fill(s) of ${name}.`, n ? 'ok' : 'warn'); return; }
                if (posDirty) { await loadPositions(true); posDirty = false; }   // only after a fill: a cancelled order changes nothing
                const over = limitCheck(side, w, qty);
                if (over) { status(`■ RP ${tag} done: ${n} filled. The next ${name} would go over Max Contracts — ${over}`, n ? 'ok' : 'err'); return; }
                if (itm(side, k.short, curSpot)) throw new Error(`${k.short}${side} is now in the money`);
                status(`RP ${tag} #${n + 1}: sending ${name}… (filled so far: ${n})`, 'warn');
                const r = await placeNow(side, w, { k, qty, credit: credit.toFixed(2) }, false, true);
                if (!r.sent) throw new Error('order not sent — see the message above');
                const out = r.out || {};
                if (out.state === 'filled') { n++; redo = 0; posDirty = true; formMsg('ok', `RP ${tag}: #${n} filled (${name}).`); continue; }
                if (out.state !== 'pending' || !out.o) throw new Error(`order #${n + 1} ${out.o ? out.o.status : 'not found on Order Status'} — check Order Status`);
                // pending: cancel it (confirmed) and send a new one
                if (rp.stop) { status(`■ RP ${tag} stopped by you after ${n} fill(s). Order #${n + 1} (${name}) is left working.`, 'warn'); return; }
                if (redo >= RP_MAX_REPLACE) { status(`■ RP ${tag}: ${name} stayed pending ${redo} times in a row — stopped, the last order is left working. Filled: ${n}.`, 'warn'); return; }
                status(`RP ${tag} #${n + 1}: pending — cancelling and sending again… (filled so far: ${n})`, 'warn');
                const c = await cancelOrder(out.o.id, name, true);
                if (!c || /partial|bought|sold|filled/i.test(c)) {
                    const st = await orderState(out.o.id).catch(() => null);
                    if (st && /bought|sold|filled/i.test(st) && !/partial|cancel/i.test(st)) { n++; redo = 0; posDirty = true; formMsg('ok', `RP ${tag}: #${n} filled while cancelling (${name}).`); continue; }
                    throw new Error(`order #${n + 1} is ${st || 'not confirmed cancelled'} — stopped so no second order goes out. Check Order Status`);
                }
                redo++;
            }
        } catch (e) { status(`✖ RP ${tag} stopped: ${e.message}. Filled: ${n}.`, 'err'); log('rp error', e); }
        finally { rp = null; fastRun = false; dropCancelFrame(); loadPositions(true); $btn.text('RP').removeClass('armed'); }
    }
    async function placeNow(side, w, ov = null, override = false, fast = false) {
        const ret = { sent: false, out: null };
        if (busy || autoBusy) return ret;                           // one order at a time (no double orders)
        limitOverride = override;
        autoBusy = true; $('.fth-place, .fth-auto').prop('disabled', true).css('opacity', .5);
        const tag = side === 'P' ? 'PUT' : 'CALL';
        // today's orders before sending (fetched while filling, no extra wait), to spot the new one afterwards
        const beforeP = spreadOrders().catch(() => null);
        try {
            await fill(side, w, ov);
            if (!lastFill) { status('✖ NOT placed: ' + $('#fth-status').text().replace(/^✖\s*/, ''), 'err'); return; }
            const f = lastFill;
            await waitIdle();
            await preview();                                         // limit + quote checks, opens Firstrade Preview
            const send = findSend();
            if (!send) { status('✖ NOT placed: ' + $('#fth-status').text().replace(/^[✖⚠✔]\s*/, ''), 'err'); return; }
            status(`Placing ${tag}: sending ${legsTxt(f.close, side, f.k, f.qty, f.credit)}…`);
            log('place now: sending', f);
            send.click();
            const r = await waitFor(() => { const e = spErr(); if (e) return { e };
                if (spDone() || F$('.submittedonly1').is(':visible') || F$('#optionorder_submitted_content').is(':visible')) return { ok: 1 }; },
                15000, 'order confirmation (check Order Status!)', fast ? 50 : 150);
            if (r.e) throw new Error('Firstrade rejected order: ' + r.e);
            ret.sent = true;
            const what = legsTxt(f.close, side, f.k, f.qty, f.credit);
            status(`✔ ORDER PLACED: ${what}.\nChecking Order Status: executed or open…`, 'ok');
            log('place now: sent', f);
            // placed → executed (filled) or still open, from Order Status (up to ~25 s)
            const before = new Set(((await beforeP) || []).map(o => o.id));
            const out = fast ? await waitOutcome(before, f.k, side, FAST_FILL_WAIT_S, 400) : await waitOutcome(before, f.k, side);
            ret.out = out;
            const st = out.o ? out.o.status : '';
            if (out.state === 'filled') status(`✔ ORDER PLACED and EXECUTED (${st}): ${what}.`, 'ok');
            else if (out.state === 'pending') status(`⏳ ORDER PLACED, still OPEN (${st || 'pending'}): ${what}.\nNot filled yet — check Order Status.`, 'warn');
            else if (out.state === 'dead') status(`✖ ORDER PLACED but ${st.toUpperCase()}: ${what}.`, 'err');
            else status(`✔ ORDER PLACED: ${what}.\n⚠ Couldn't find it on Order Status yet — check there for executed / open.`, 'warn');
            log('place now: outcome', out);
            if (!fast) loadPositions(true);
        } catch (e) { status('✖ NOT placed: ' + e.message, 'err'); log('place now error', e); }
        finally { limitOverride = false; autoBusy = false; $('.fth-place, .fth-auto').prop('disabled', false).css('opacity', 1); if (poClose) $('.fth-auto').prop('disabled', true).css('opacity', .4); }
        return ret;
    }

    function recompute() {
        const spot = curSpot;
        if (!(spot > 1000)) return;
        const col = (n, c) => `<b style="color:${c}">${n}</b>`, RED = '#c62828', GREEN = '#2e7d32';
        for (const [sd, x] of [['P', 'p'], ['C', 'c']]) {
            const k = calc(sd, spot);
            fillSelect(sd, `#fth-${x}sel`, spot, k.short);
            $(`#fth-${x}l`).text(k.long);
            const mode = fixedK[sd] !== null ? '' : autoK[sd] !== null ? ' · auto' : '';
            $(`#fth-${x}a`).html((itm(sd, k.short, spot) ? '<b style="color:#b71c1c">ITM!</b>' : `${Math.round(Math.abs(k.short - spot))} away`) + mode);
        }
        const p2 = calc('P', spot, WIDTH2), c2 = calc('C', spot, WIDTH2);
        for (const [sd, x, k2] of [['P', 'p', p2], ['C', 'c', c2]]) {
            fillSelect(sd, `#fth-${x}sel2`, spot, k2.short);
            $(`#fth-${x}l2`).text(k2.long);
            $(`#fth-${x}a2`).html(itm(sd, k2.short, spot) ? '<b style="color:#b71c1c">ITM!</b>' : `${Math.round(Math.abs(k2.short - spot))}`)
                .attr('title', `${Math.round(Math.abs(k2.short - spot))} points from spot`);
            if (!SHOW_MAIN) {   // 10w only: the side heading shows the 10w distance
                const mode = fixedK[sd + '2'] !== null ? '' : autoK[sd + '2'] != null ? ' · auto' : '';
                $(`#fth-${x}a`).html((itm(sd, k2.short, spot) ? '<b style="color:#b71c1c">ITM!</b>' : `${Math.round(Math.abs(k2.short - spot))} away`) + mode);
                $(`#fth-${x}a2`).hide();
            }
        }
        $('.fth-wlbl').text(width);
    }
    async function refreshSpot() {          // runs every SPOT_MS while the Options page is open
        if (spotBusy || document.hidden || !onHome()) return;
        spotBusy = true; refreshActivity('place', true);
        try { const s = await getSpot();
              if (s) showSpot(s); else { $('#fth-spot, #fth-chg, #fth-pos .fth-dist').css('color', '#999'); $('#fth-src').text('quote not available (stale)'); } }
        finally { spotBusy = false; refreshActivity('place', false); }
    }

    function build() {
        panel = $(`
      <div id="fth-panel" class="fth-box fth-rs fth-lbox" style="font:13px sans-serif">
        <style>#fth-panel .fth-combo{display:inline-flex;vertical-align:middle;align-items:center;border:1px solid #90caf9;border-radius:12px;background:#e3f2fd;overflow:hidden;transition:box-shadow .15s}#fth-panel .fth-combo:hover,#fth-panel .fth-combo:focus-within{box-shadow:0 0 0 2px rgba(21,101,192,.15)}#fth-panel .fth-combo input{width:26px;border:0;background:transparent;padding:2px 0 2px 9px;font:700 13px sans-serif;color:#0d47a1;outline:none}#fth-panel .fth-combo select{-webkit-appearance:none;appearance:none;width:22px;height:22px;border:0;border-left:1px solid #bbdefb;color:transparent;cursor:pointer;outline:none;background:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20width%3D%2710%27%20height%3D%276%27%3E%3Cpath%20d%3D%27M0%200l5%206%205-6z%27%20fill%3D%27%231565c0%27/%3E%3C/svg%3E") no-repeat center/9px 6px}#fth-panel .fth-combo select option{color:#222;background:#fff}#fth-panel .fth-slbtn{margin-left:6px;padding:6px 14px;border-radius:4px;cursor:pointer;font:700 13px sans-serif;color:#fff;background:#c62828;border:0;transition:background .15s}#fth-panel .fth-slbtn:hover{background:#b71c1c}#fth-panel .fth-slbtn.armed{background:#7f0000;box-shadow:0 0 0 3px rgba(198,40,40,.35)}#fth-panel .fth-sep{border-top:1px solid #cfd8dc;margin:7px 0}#fth-panel .fth-q{margin:1px 0 4px 34px;font-size:13px;color:#555;min-height:16px}#fth-panel .fth-q b{color:#222}#fth-panel .fth-cv{color:#0d47a1}#fth-panel .fth-cash{background:#fffde7;padding:4px 8px}#fth-panel .fth-pl{border-top:3px solid #90a4ae;padding:7px 10px}#fth-panel .fth-b1{background:#e3f2fd}#fth-panel .fth-b2{background:#f3e5f5}#fth-panel .fth-sl{display:inline-block;width:44px}#fth-panel .fth-dc{display:inline-block;width:92px}#fth-panel .fth-num{font-size:13px;font-weight:700;background:#fff;border:1px solid #e0d9a8;border-radius:8px;padding:0 6px;display:inline-block;min-width:16px;text-align:center}#fth-panel .fth-plw{display:inline-block;min-width:30px;color:#1565c0}#fth-panel .fth-plan{font-size:12px;line-height:19px;border:1px solid #90a4ae;border-radius:6px;overflow:hidden}#fth-panel .fth-away{font:700 12px sans-serif;margin-bottom:3px}#fth-panel .fth-w{display:inline-block;width:30px}#fth-panel .fth-side{display:flex;align-items:stretch;border-radius:6px;padding:6px 6px 2px}#fth-panel .fth-pbox{border:1px solid #f3b5b0;background:#fff8f7}#fth-panel .fth-cbox{border:1px solid #a5d6a7;background:#f6fbf6}#fth-panel .fth-tall{display:flex;flex-direction:column;margin-right:6px}#fth-panel .fth-tall .fth-arr{flex:1;width:24px;height:auto;font-size:12px;line-height:12px;padding:0;border:1px solid #999;border-radius:3px;background:#f5f5f5;cursor:pointer}#fth-panel .fth-tall .fth-arr+.fth-arr{margin-top:2px}#fth-panel .fth-rows{flex:1}#fth-panel .fth-row{white-space:nowrap;display:flex;align-items:center;gap:4px}#fth-panel .fth-row>span{min-width:0;overflow:hidden;text-overflow:ellipsis}#fth-panel .fth-row>button{flex-shrink:0}#fth-panel .fth-sel{-webkit-appearance:none;appearance:none;font:700 13px sans-serif;padding:2px 20px 2px 9px;border-radius:12px;cursor:pointer;outline:none;background-repeat:no-repeat;background-position:right 7px center;background-size:9px 6px;transition:box-shadow .15s}#fth-panel .fth-sel:hover,#fth-panel .fth-sel:focus{box-shadow:0 0 0 2px rgba(0,0,0,.08)}#fth-panel #fth-psel,#fth-panel #fth-psel2{color:#c62828;background-color:#fdecea;border:1px solid #f3b5b0;background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20width%3D%2710%27%20height%3D%276%27%3E%3Cpath%20d%3D%27M0%200l5%206%205-6z%27%20fill%3D%27%23c62828%27/%3E%3C/svg%3E")}#fth-panel #fth-csel,#fth-panel #fth-csel2{color:#2e7d32;background-color:#e8f5e9;border:1px solid #a5d6a7;background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20width%3D%2710%27%20height%3D%276%27%3E%3Cpath%20d%3D%27M0%200l5%206%205-6z%27%20fill%3D%27%232e7d32%27/%3E%3C/svg%3E")}#fth-panel .fth-sel option{color:#222;background:#fff;font-weight:400}#fth-panel .fth-loop{margin-left:4px;padding:4px 7px;border-radius:4px;border:1px solid #90a4ae;background:#eceff1;color:#37474f;font:700 12px sans-serif;cursor:pointer;min-width:30px}#fth-panel .fth-loop.armed{background:#b71c1c;color:#fff;border-color:#b71c1c}#fth-panel .fth-away{cursor:pointer;user-select:none}#fth-panel .fth-away::after{content:' ▾';color:#777}#fth-panel .fth-side.collapsed .fth-away::after{content:' ▸'}#fth-panel .fth-side.collapsed .fth-tall,#fth-panel .fth-side.collapsed .fth-rows>:not(.fth-away){display:none}#fth-panel .fth-side.collapsed{padding-bottom:6px;opacity:.85}#fth-panel .fth-side.collapsed .fth-away{margin-bottom:0}#fth-panel .fth-reset{margin-left:8px;padding:0 7px;font:600 11px sans-serif;line-height:17px;border:1px solid #b0bec5;border-radius:9px;background:#fff;color:#455a64;cursor:pointer;vertical-align:1px}#fth-panel .fth-reset:hover{background:#eceff1}#fth-panel .fth-rowsep{border-top:1px dashed #cfa3a0;margin:2px 0 5px}#fth-panel .fth-cbox .fth-rowsep{border-top-color:#9ccc9f}#fth-panel .fth-ok{color:#fff;border:0;padding:4px 0;width:38px;border-radius:4px;cursor:pointer;font-weight:700;margin-left:4px}#fth-panel .fth-ud{display:inline-flex;flex-direction:column;vertical-align:middle;margin:0 3px}#fth-panel .fth-arr,#fth-panel .fth-carr,#fth-panel .fth-warr{padding:0 5px;font-size:8px;line-height:10px;height:12px;border:1px solid #999;border-radius:2px;background:#f5f5f5;cursor:pointer}#fth-panel .fth-ud button+button{margin-top:1px}</style>
        <div class="fth-h fth-hd">Place Order <span id="fth-place-refresh" class="fth-refresh" role="img" aria-label="Place Order idle" title="Place Order idle">↻</span><button type="button" class="fth-ar" data-p="place"></button></div>
        <div id="fth-planbox" class="fth-plan"><div class="fth-cash" style="white-space:nowrap"><b class="fth-cv">Cash ==&gt;</b> $<input id="fth-ucash" inputmode="decimal" placeholder="Firstrade" title="Cash used for Max Contracts. Leave empty to use Firstrade's start-of-day cash. Remembered on this PC." style="width:80px;margin:0 4px 0 1px;padding:0 5px;font:700 13px sans-serif;border:1px solid #90a4ae;border-radius:3px"> <span id="fth-cashinfo">loading…</span></div><div id="fth-plan"></div></div>
        <div class="fth-sep"></div>
        <div style="white-space:nowrap">Contracts <span class="fth-combo"><input id="fth-qty" value="${DEFAULT_QTY}"><select id="fth-qtysel" title="pick contracts">${
                 qtyOptions(MAX_QTY)}</select></span>
             &nbsp;<span id="fth-crlbl">Credit</span> <input id="fth-credit" value="${DEFAULT_CREDIT}" style="width:42px"><span class="fth-ud"><button class="fth-carr" data-d="1" title="+0.05">▲</button><button class="fth-carr" data-d="-1" title="-0.05">▼</button></span>
             <label class="fth-mode" title="Ticked: Open a new spread (credit). Unticked: Close the spread at the strikes shown (debit)"><input type="checkbox" id="fth-mode" checked> <span id="fth-modelbl" style="color:#1b5e20">Open</span></label>
             <label class="fth-mode" title="Spread width: the strikes, quotes, Max Contracts and orders all use it">Width <select id="fth-wsel">${[5, 10, 15, 20, 25].map(v => `<option value="${v}"${v === WIDTH2 ? ' selected' : ''}>${v}</option>`).join('')}</select></label></div>
        <div class="fth-sep"></div>
        <div class="fth-side fth-pbox" data-x="P">
          <div class="fth-tall"><button class="fth-arr" data-side="P" data-d="-${STEP}" title="strikes -${STEP}">▲</button><button class="fth-arr" data-side="P" data-d="${STEP}" title="strikes +${STEP}">▼</button></div>
          <div class="fth-rows">
            <div class="fth-away" title="click to open PUT" style="color:#c62828">PUT · <span id="fth-pa"></span><button class="fth-reset" data-side="P" title="Reset both PUT strikes to automatic">⟲ reset</button></div>
            <div class="fth-row fth-main"><b class="fth-w" style="color:#c62828"><span class="fth-wlbl">${WIDTH}</span>w</b>
                 <span id="fth-pk">sell <select id="fth-psel" class="fth-sel"></select> / buy <b id="fth-pl" style="color:#c62828"></b></span>
                 <button class="fth-fill" data-side="P" data-w="main" title="F: fill the Firstrade form only (no Preview)" style="margin-left:auto;padding:4px 7px;border-radius:4px;border:1px solid #c62828;background:#fff;color:#c62828;font:700 12px sans-serif;cursor:pointer">F</button><button id="fth-put" class="fth-ok" title="OK: fill the form and open Preview" style="background:#c62828">OK</button><button class="fth-place" data-side="P" data-w="main" title="P: fill, Preview and SEND this order in one click" style="margin-left:4px;padding:4px 7px;border-radius:4px;border:0;background:#7f0000;color:#fff;font:700 12px sans-serif;cursor:pointer">P</button><button class="fth-loop" data-side="P" data-w="main" title="Loop: Preview → you Send → if filled, next order; if pending, stop">↻</button></div>
            <div id="fth-pq" class="fth-q fth-main"></div>
            <div class="fth-rowsep fth-main"></div>
            <div class="fth-row"><b class="fth-w w2" style="color:#c62828">${WIDTH2}w</b> <span id="fth-pk2">sell <select id="fth-psel2" class="fth-sel"></select> / buy <b id="fth-pl2" style="color:#c62828"></b> <span id="fth-pa2" style="color:#777;font-size:11px"></span></span>
                 <button class="fth-fill" data-side="P" data-w="2" title="F: fill the Firstrade form only (no Preview)" style="margin-left:auto;padding:4px 7px;border-radius:4px;border:1px solid #c62828;background:#fff;color:#c62828;font:700 12px sans-serif;cursor:pointer">F</button><button id="fth-put2" class="fth-ok" title="OK: fill the form and open Preview" style="background:#c62828">OK</button><button class="fth-place" data-side="P" data-w="2" title="P: fill, Preview and SEND this order in one click" style="margin-left:4px;padding:4px 7px;border-radius:4px;border:0;background:#7f0000;color:#fff;font:700 12px sans-serif;cursor:pointer">P</button><button class="fth-pask" data-side="P" title="P: shows the price, contracts and both strikes to check / change, then Send places the order" style="border:1px solid #c62828;color:#c62828">P</button><button class="fth-best" data-side="P" title="Best: find the farthest strike paying the Credit, start ${BEST_EXTRA} strikes farther and SEND; if pending, cancel and move one strike closer until one FILLS. Click again to stop.">FBS</button><button class="fth-rp" data-side="P" title="RP (recurring P): SENDS this spread at the strike / Credit / Contracts shown, and again each time it FILLS. Stops when one stays pending, at Max Contracts, or when you click it again.">RP</button><button class="fth-loop" data-side="P" data-w="2" title="Loop: Preview → you Send → if filled, next order; if pending, stop">↻</button><button class="fth-auto" data-side="P" title="Auto place: find the strike where the put spread credit is 0, go ${AUTO_PLACE_AWAY} strikes farther out, fill, Preview and SEND the order (one click)" style="margin-left:4px;padding:4px 6px;border-radius:4px;border:1px solid #c62828;background:#fff;color:#c62828;font:700 11px sans-serif;cursor:pointer">Auto</button></div>
            <div id="fth-pq2" class="fth-q"></div>
          </div>
        </div>
        <div style="height:6px"></div>
        <div class="fth-side fth-cbox" data-x="C">
          <div class="fth-tall"><button class="fth-arr" data-side="C" data-d="-${STEP}" title="strikes -${STEP}">▲</button><button class="fth-arr" data-side="C" data-d="${STEP}" title="strikes +${STEP}">▼</button></div>
          <div class="fth-rows">
            <div class="fth-away" title="click to open CALL" style="color:#2e7d32">CALL · <span id="fth-ca"></span><button class="fth-reset" data-side="C" title="Reset both CALL strikes to automatic">⟲ reset</button></div>
            <div class="fth-row fth-main"><b class="fth-w" style="color:#2e7d32"><span class="fth-wlbl">${WIDTH}</span>w</b>
                 <span id="fth-ck">sell <select id="fth-csel" class="fth-sel"></select> / buy <b id="fth-cl" style="color:#2e7d32"></b></span>
                 <button class="fth-fill" data-side="C" data-w="main" title="F: fill the Firstrade form only (no Preview)" style="margin-left:auto;padding:4px 7px;border-radius:4px;border:1px solid #2e7d32;background:#fff;color:#2e7d32;font:700 12px sans-serif;cursor:pointer">F</button><button id="fth-call" class="fth-ok" title="OK: fill the form and open Preview" style="background:#2e7d32">OK</button><button class="fth-place" data-side="C" data-w="main" title="P: fill, Preview and SEND this order in one click" style="margin-left:4px;padding:4px 7px;border-radius:4px;border:0;background:#1b5e20;color:#fff;font:700 12px sans-serif;cursor:pointer">P</button><button class="fth-loop" data-side="C" data-w="main" title="Loop: Preview → you Send → if filled, next order; if pending, stop">↻</button></div>
            <div id="fth-cq" class="fth-q fth-main"></div>
            <div class="fth-rowsep fth-main"></div>
            <div class="fth-row"><b class="fth-w w2" style="color:#2e7d32">${WIDTH2}w</b> <span id="fth-ck2">sell <select id="fth-csel2" class="fth-sel"></select> / buy <b id="fth-cl2" style="color:#2e7d32"></b> <span id="fth-ca2" style="color:#777;font-size:11px"></span></span>
                 <button class="fth-fill" data-side="C" data-w="2" title="F: fill the Firstrade form only (no Preview)" style="margin-left:auto;padding:4px 7px;border-radius:4px;border:1px solid #2e7d32;background:#fff;color:#2e7d32;font:700 12px sans-serif;cursor:pointer">F</button><button id="fth-call2" class="fth-ok" title="OK: fill the form and open Preview" style="background:#2e7d32">OK</button><button class="fth-place" data-side="C" data-w="2" title="P: fill, Preview and SEND this order in one click" style="margin-left:4px;padding:4px 7px;border-radius:4px;border:0;background:#1b5e20;color:#fff;font:700 12px sans-serif;cursor:pointer">P</button><button class="fth-pask" data-side="C" title="P: shows the price, contracts and both strikes to check / change, then Send places the order" style="border:1px solid #2e7d32;color:#2e7d32">P</button><button class="fth-best" data-side="C" title="Best: find the farthest strike paying the Credit, start ${BEST_EXTRA} strikes farther and SEND; if pending, cancel and move one strike closer until one FILLS. Click again to stop.">FBS</button><button class="fth-rp" data-side="C" title="RP (recurring P): SENDS this spread at the strike / Credit / Contracts shown, and again each time it FILLS. Stops when one stays pending, at Max Contracts, or when you click it again.">RP</button><button class="fth-loop" data-side="C" data-w="2" title="Loop: Preview → you Send → if filled, next order; if pending, stop">↻</button><button class="fth-auto" data-side="C" title="Auto place: find the strike where the call spread credit is 0, go ${AUTO_PLACE_AWAY} strikes farther out, fill, Preview and SEND the order (one click)" style="margin-left:4px;padding:4px 6px;border-radius:4px;border:1px solid #2e7d32;background:#fff;color:#2e7d32;font:700 11px sans-serif;cursor:pointer">Auto</button></div>
            <div id="fth-cq2" class="fth-q"></div>
          </div>
        </div>
        <div class="fth-sep"></div>
        <div id="fth-pask" class="fth-ask"></div><div id="fth-status" style="font-size:12px;min-height:16px"></div>
      </div>`).appendTo(dock());
        // 4) Order Form: live read-out of the Firstrade form in the hidden frame
        $('<div id="fth-box-form" class="fth-box fth-rs fth-lbox"><div class="fth-h fth-hd">Order Form · <span id="fth-fstage">not open</span></div><div id="fth-fslot"></div><div id="fth-fview"></div><div id="fth-fmsg"></div></div>').appendTo(dock());
        setupResize();
        setupCollapse();
        setupClose();
        $('#fth-as').on('click', asToggle); asButton();
        setInterval(asTick, AS_POLL_MS);
        if (!SHOW_MAIN) panel.find('.fth-main').hide();   // 10w only for now
        $('#fth-qtysel').on('change', function () { $('#fth-qty').val(this.value); });
        $('#fth-credit').on('change', () => setTimeout(autoScan, 100));
        $('#fth-ucash').val(userCash > 0 ? String(userCash) : '').on('input', function () {
            const v = parseFloat(String(this.value).replace(/[$,\s]/g, ''));
            userCash = v > 0 ? v : NaN;
            if (userCash > 0) localStorage.setItem(CASH_KEY, String(userCash)); else localStorage.removeItem(CASH_KEY);
            plan();
        });
        $('#fth-qty').on('input', function () { const v = parseInt(this.value, 10); if (v >= 1 && v <= qtyMax()) $('#fth-qtysel').val(String(v)); });
        // OK = fill the form, then open Firstrade's Preview (you still click Send Order yourself)
        const okClick = async (side, w) => { await fill(side, w); if (lastFill) { await waitIdle(); await preview(); openFormPanel(); } };
        $('#fth-put').on('click', () => okClick('P'));
        $('#fth-call').on('click', () => okClick('C'));
        $('#fth-put2').on('click', () => okClick('P', WIDTH2));
        $('#fth-call2').on('click', () => okClick('C', WIDTH2));
        $('#fth-panel').on('click', '.fth-fill', async function () { if (busy || autoBusy || loop) return; await fill($(this).data('side'), $(this).data('w') === 'main' ? width : WIDTH2); if (lastFill) openFormPanel(); });
        $('#fth-panel').on('click', '.fth-loop', function () { loopClick(this); });
        $('#fth-panel').on('click', '.fth-auto', function () { autoPlace($(this).data('side')); });
        // white P: a line with the price (credit / debit), contracts and both strikes, editable; Send places it
        $('#fth-panel').on('click', '.fth-pask, .fth-rp', function () {
            const side = String($(this).data('side')), spot = curSpot, mode = $(this).hasClass('fth-rp') ? 'rp' : 'p';
            if (mode === 'rp' && rp) { if (rp.side === side) { rp.stop = true; $(this).text('stopping…'); } return; }   // running → stop
            if (mode === 'rp' && poClose) return;
            if (!(spot > 1000)) return status('✖ no SPX price yet', 'err');
            const k = calc(side, spot, WIDTH2), tag = side === 'P' ? 'PUT' : 'CALL', [a1, a2] = poClose ? ['BUY', 'SELL'] : ['SELL', 'BUY'];
            askLine('#fth-pask', { title: mode === 'rp' ? 'RP ' + tag : (poClose ? 'Close ' : 'Open ') + tag + ' spread', legs: [askLeg('S', a1, ROOT, todayET(), k.short, side), askLeg('L', a2, ROOT, todayET(), k.long, side)],
                dir: poClose ? 'debit' : 'credit', qty: $('#fth-qty').val(), editQty: true, type: 'Limit', price: $('#fth-credit').val(), editPrice: true,
                note: mode === 'rp' ? 'Sends the same order again each time it fills, until Max Contracts. Total is for one order.' : '' }, { side, mode, k });
        });
        const paskSend = () => {
            const $a = $('#fth-pask'), side = $a.data('side');
            if ($a.data('mode') === 'fbs') {              // FBS: start the automatic run with the plan shown
                if (rp || best || busy || autoBusy || loop) return status('✖ Another order is in progress — try again when it finishes.', 'err');
                $a.hide();
                return bestRun(side, $(`#fth-panel .fth-best[data-side="${side}"]`), $a.data('plan'));
            }
            const px = Number($a.find('.p').val()), qty = Number($a.find('.q').val()), ks = Number($a.data('k').short), kl = Number($a.data('k').long);
            const w = Math.abs(ks - kl);
            if (!(px > 0 && Math.abs(px * 100 - Math.round(px * 100)) < 1e-6)) return status('✖ Enter a price like 0.50.', 'err');
            if (!(Number.isInteger(qty) && qty >= 1)) return status('✖ Contracts must be a whole number, 1 or more.', 'err');
            if (!(ks % STEP === 0 && kl % STEP === 0)) return status(`✖ Strikes must be multiples of ${STEP}.`, 'err');
            if (side === 'P' ? !(kl < ks) : !(kl > ks)) return status(`✖ For a ${side === 'P' ? 'put' : 'call'} spread the buy strike must be ${side === 'P' ? 'below' : 'above'} the sell strike.`, 'err');
            if (!(px < w)) return status(`✖ The price must be below the spread width (${w}).`, 'err');
            if (busy || autoBusy || loop) return status('✖ Another order is in progress — try again when it finishes.', 'err');
            if ($a.data('mode') === 'rp') {             // RP: start the recurring run with these values
                if (rp || best) return status('✖ RP / FBS is already running.', 'err');
                $a.hide();
                return rpRun(side, $(`#fth-panel .fth-rp[data-side="${side}"]`), { k: { short: ks, long: kl }, qty, credit: px.toFixed(2) });
            }
            const ok = overAsk(side, w, qty, `white|${side}|${ks}|${kl}|${qty}`, $a.find('.s'), 'Send');
            if (!ok) return;
            $a.hide();
            placeNow(side, w, { k: { short: ks, long: kl }, qty, credit: px.toFixed(2) }, ok === 'override');
        };
        $('#fth-pask').on('click', '.s', paskSend).on('click', '.x', () => $('#fth-pask').hide()).on('input', '.q, .p', () => askPaint($('#fth-pask')))
            .on('keydown', 'input', e => { if (e.key === 'Enter') paskSend(); });
        $('#fth-panel').on('change', '#fth-mode', () => $('#fth-pask').hide());
        $('#fth-panel').on('change', '#fth-wsel', function () {      // new spread width: everything follows
            const v = Number(this.value); if (![5, 10, 15, 20, 25].includes(v) || v === WIDTH2) return;
            WIDTH2 = v; localStorage.setItem('fthWidth', String(v)); lastFill = null;
            $('#fth-panel .fth-w.w2').text(v + 'w');
            recompute(); plan(); setTimeout(syncQtyList, 0); requote(); autoScan();
            status(`Spread width is now ${v} points.`, 'info');
        });
        $('#fth-panel').on('change', '#fth-mode', function () { setPoMode(!this.checked); });
        $('#fth-panel').on('click', '.fth-best', function () {
            if (rp) return status('✖ RP is running — stop it first.', 'err');
            if (best) { if (best.side === String($(this).data('side'))) { best.stop = true; $(this).text('stopping…'); } return; }
            if (busy || autoBusy || loop) return status('✖ Another order is in progress — try again when it finishes.', 'err');
            bestPlan(String($(this).data('side')));
        });
        $('#fth-panel').on('click', '.fth-place', function () {
            if (busy || autoBusy || loop) return;
            const side = String($(this).data('side')), w = $(this).data('w') === 2 || $(this).data('w') === '2' ? WIDTH2 : width, qty = parseInt($('#fth-qty').val(), 10);
            const ok = overAsk(side, w, qty, `red|${side}|${w}|${qty}`, $(this), 'P');
            if (ok) placeNow(side, w, null, ok === 'override');
        });
        // PUT / CALL tiles: open one, the other closes. PUT is open when the page loads.
        const openSide = x => $('#fth-panel .fth-side').each(function () { $(this).toggleClass('collapsed', $(this).data('x') !== x); });
        $('#fth-panel').on('click', '.fth-away', function () { openSide($(this).closest('.fth-side').data('x')); });
        openSide('P');
        $('#fth-stop').on('click', stopLoss);
        $('#fth-panel').on('click', '.fth-arr', function () { nudge($(this).data('side'), Number($(this).data('d'))); $('.fth-q').css('opacity', .4); refreshQuotes().then(() => $('.fth-q').css('opacity', 1)); });
        $('#fth-panel').on('click', '.fth-carr', function () {   // credit ±0.05 (min 0.05)
            const cur = Math.round((parseFloat($('#fth-credit').val()) || 0) * 100);
            const next = Math.max(5, Math.min(width * 100 - 5, cur + 5 * Number($(this).data('d'))));
            $('#fth-credit').val((next / 100).toFixed(2));
            setTimeout(autoScan, 300);
        });
        $('#fth-panel').on('click', '.fth-warr', function () {   // spread width ±5 (5..50)
            width = Math.max(STEP, Math.min(MAX_WIDTH, width + STEP * Number($(this).data('d'))));
            $('#fth-wtitle').text(width);
            plan(); recompute(); $('.fth-q').css('opacity', .4); refreshQuotes().then(() => $('.fth-q').css('opacity', 1));
        });
        const requote = () => { $('.fth-q').css('opacity', .4); refreshQuotes().then(() => $('.fth-q').css('opacity', 1)); };
        $('#fth-panel').on('click', '.fth-reset', function (e) {   // back to automatic strikes for this side
            e.stopPropagation();                                      // don't open/close the tile
            const sd = $(this).data('side');
            fixedK[sd] = null; fixedK[sd + '2'] = null;
            recompute(); requote(); autoScan();
            status(`⟲ ${sd === 'P' ? 'PUT' : 'CALL'} strikes reset to automatic.`, 'ok');
        });
        $('#fth-psel, #fth-csel, #fth-psel2, #fth-csel2').on('change', function () {
            const key = { 'fth-psel': 'P', 'fth-csel': 'C', 'fth-psel2': 'P2', 'fth-csel2': 'C2' }[this.id];
            pickStrike(key, Number(this.value));
            this.blur(); requote();
        });
    }
    // Auto-refresh, per panel. ON every time the page loads; OFF lasts only until the next reload.
    // Off = that panel isn't refreshed on its own; anything you do still updates it.
    try { localStorage.removeItem('fthAutoRefresh'); } catch (e) {}   // old builds remembered OFF: forget it
    let AR = { orders: true, pos: true, place: true };
    function arButtons() {
        $('#fth-dock .fth-ar').each(function () { const on = AR[this.dataset.p]; $(this).toggleClass('on', on).text('Auto refresh: ' + (on ? 'ON' : 'OFF'))
            .attr('title', on ? 'Refreshes every second. Click to stop.' : 'Not refreshing on its own. Click to turn auto refresh back on.'); });
    }
    function arClick(p) {
        AR[p] = !AR[p]; arButtons();
        if (AR[p]) { if (p === 'orders') loadOrders(); else { if (p === 'place') loadCash(); loadPositions(); if (p === 'pos') refreshSpot(); } }
    }
    function toggle() {
        for (const t of [spotTimer, quoteTimer, posTimer, scanTimer]) clearInterval(t);
        spotTimer = quoteTimer = posTimer = scanTimer = null;
        if (onHome()) {
            if (!panel) build(); $('#fth-dock').css('display', 'flex');
            const reload = () => { if (AR.place) loadCash(); if (AR.pos || AR.place) loadPositions(); if (AR.orders) loadOrders(); };
            if (!toggle.started) { toggle.started = true; arButtons(); $('#fth-dock').on('click', '.fth-ar', function (e) { e.stopPropagation(); arClick(this.dataset.p); }); }
            loadCash(); loadPositions(); loadOrders();
            posTimer = setInterval(() => {
                if (!document.hidden) reload();
                if (busy || autoBusy || loop || formShown || (frame && document.activeElement === frame)) frameUsed = Date.now();
                else if (frame && Date.now() - frameUsed > FRAME_IDLE_MS) closeForm();
            }, PLAN_MS);
            refreshSpot(); spotTimer = setInterval(() => { if (AR.pos || AR.place) refreshSpot(); }, SPOT_MS);
            setTimeout(refreshQuotes, 800); quoteTimer = setInterval(() => { if (AR.place) refreshQuotes(); }, QUOTE_MS);
            setTimeout(autoScan, 1500); scanTimer = setInterval(autoScan, AUTO_SCAN_S * 1000);
        } else if (panel) {                 // left Home: hide everything (an order being placed finishes in the background)
            $('#fth-dock').hide(); showForm(false);
        }
    }

    /* ---------- Positions and Order Status pages: Auto-refresh ON / OFF button (the only thing added there) ----------
       Every second while ON. ON every time the page loads; OFF lasts only until the next reload. */
    function setupPageRefresh() {
        const REFRESH_MS = 1000, PAGES = ['acctpositions', 'orderstatus'];
        const off = {}, isOn = p => !off[p];
        for (const p of PAGES) try { localStorage.removeItem('fthPageRefresh_' + p); } catch (e) {}   // old builds remembered OFF
        const curPage = () => PAGES.find(p => location.hash.includes(p));
        let btn = null;
        function render() {
            const p = curPage();
            if (!btn) {
                if (!p) return;
                btn = document.createElement('button');
                btn.type = 'button'; btn.id = 'fth-pgrefresh';
                Object.assign(btn.style, { position: 'fixed', left: '16px', bottom: '16px', zIndex: 99999,
                    padding: '8px 12px', border: 'none', borderRadius: '6px', color: '#fff',
                    font: '600 13px sans-serif', cursor: 'pointer', boxShadow: '0 2px 6px rgba(0,0,0,.3)' });
                btn.onclick = () => { const q = curPage(); if (q) { off[q] = !off[q]; render(); } };
                document.body.appendChild(btn);
            }
            btn.style.display = p ? 'block' : 'none';
            if (!p) return;
            btn.textContent = isOn(p) ? '⟳ Auto-refresh ON' : '⟳ Auto-refresh OFF';
            btn.style.background = isOn(p) ? '#2e7d32' : '#757575';
        }
        window.addEventListener('hashchange', render);
        render();
        setInterval(() => {
            const p = curPage(); if (!p) return;
            render();                                  // another tab may have switched it
            if (document.hidden || !isOn(p)) return;
            const r = document.querySelector('#maincontent a.but_refresh, a.but_refresh');
            if (r) r.click();
        }, REFRESH_MS);
    }
    setupPageRefresh();

    window.addEventListener('hashchange', toggle);
    toggle();
    }

    /* CNBC quote page: switch the chart to 1D and show the day's High / Low next to the index's change.
       Numbers come from CNBC's quote service; whatever it doesn't give is read from the page's own stats.
       The box stays hidden when nothing is available. */
    function cnbcQuote() {
        const SYM = decodeURIComponent(location.pathname.split('/quotes/')[1] || '').replace(/\/.*$/, '');
        if (!SYM) return;

        // 1) chart range -> 1D. Uses the range row (1D 5D 1M ... ALL), not the candle-size "1D" menu above the chart.
        //    CNBC loads the chart late and then sets 1Y, so for the first minute 1D is clicked again whenever it isn't
        //    the highlighted one. Stops once 1D has stayed highlighted, or as soon as you pick a range yourself.
        const t = Date.now();
        let userPicked = false, held = 0;
        const leaf = (root, label) => [...root.querySelectorAll('*')].find(x => x.children.length === 0 &&
            x.textContent.trim().toUpperCase() === label && x.getClientRects().length);
        function rangeRow() {                          // smallest element holding all of these labels
            let e = leaf(document, 'YTD');
            while (e && e !== document.body && !['1D', '5D', '5Y'].every(l => leaf(e, l))) e = e.parentElement;
            return e && e !== document.body ? e : null;
        }
        // how a range button looks, from its text up to the row: the selected one differs from the others
        const look = (row, label) => { let out = '';
            for (let e = leaf(row, label); e && e !== row; e = e.parentElement) { const cs = getComputedStyle(e);
                out += [cs.backgroundColor, cs.color, cs.borderBottomColor, cs.borderBottomWidth, cs.fontWeight].join() + '|'; }
            return out; };
        function is1D(row) {
            const others = ['5D', '1M', '3M', '6M', 'YTD', '1Y', '5Y', 'ALL'].filter(l => leaf(row, l)).map(l => look(row, l));
            return others.every(x => x === others[0]) && look(row, '1D') !== others[0];
        }
        function press(el) {
            const r = el.getBoundingClientRect(), o = { bubbles: true, cancelable: true, composed: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
            el.dispatchEvent(new PointerEvent('pointerdown', { ...o, isPrimary: true })); el.dispatchEvent(new MouseEvent('mousedown', o));
            el.dispatchEvent(new PointerEvent('pointerup', { ...o, isPrimary: true })); el.dispatchEvent(new MouseEvent('mouseup', o));
            el.click();
        }
        document.addEventListener('click', e => { const row = e.isTrusted && rangeRow(); if (row && row.contains(e.target)) userPicked = true; }, true);
        (function pick1D() {
            if (userPicked) return;
            const row = rangeRow();
            if (row && is1D(row)) { if (++held >= 8) return console.log('FT Home All: CNBC chart set to 1D'); }
            else if (row) { held = 0; press(leaf(row, '1D')); }
            if (Date.now() - t < 60000) setTimeout(pick1D, 1000);
            else console.log('FT Home All: CNBC 1D ' + (row ? 'click had no effect' : 'button not found'));
        })();

        // 2) day High / Low box, just to the right of the index's change, e.g. "+40.66 (+0.59%)"
        const box = document.createElement('div');
        Object.assign(box.style, {
            position: 'absolute', left: '0', top: '0', zIndex: 10, display: 'none', gap: '18px', whiteSpace: 'nowrap',
            padding: '4px 10px', borderRadius: '6px', border: '1px solid #cfd8dc', background: '#fff', color: '#171717',
            font: '600 14px/1.45 sans-serif', pointerEvents: 'none'
        });
        (document.body || document.documentElement).appendChild(box);
        let hasData = false, anchor = null;
        const CHANGE = /^(UNCH|[+\-−]?[\d,]*\.?\d+\s*\(\s*[+\-−]?[\d.]+\s*%\s*\))$/i;
        function findChange() {                        // the biggest text on the page that reads like a change
            let best = null, size = 0;
            for (const e of document.querySelectorAll('span, div, p')) {
                if (e.textContent.length > 40 || box.contains(e) || !CHANGE.test(e.textContent.trim()) || !e.getClientRects().length) continue;
                const px = parseFloat(getComputedStyle(e).fontSize);
                if (px > size || (px === size && best.contains(e))) { best = e; size = px; }
            }
            return size >= 18 ? best : null;
        }
        function place() {
            if (!hasData) { box.style.display = 'none'; return; }
            if (!anchor || !anchor.isConnected || !CHANGE.test(anchor.textContent.trim())) anchor = findChange();
            if (!anchor && Date.now() - t < 10000) return;             // price not drawn yet
            box.style.display = 'flex';
            let x, y;
            if (anchor) {
                const range = document.createRange(); range.selectNodeContents(anchor);
                const a = range.getBoundingClientRect(), b = box.getBoundingClientRect();
                x = a.right + 16; y = a.top + a.height / 2 - b.height / 2;
            } else { x = document.documentElement.clientWidth - box.offsetWidth - 16; y = 90 - scrollY; }   // change not found: top right corner
            const b = box.getBoundingClientRect(), dx = x - b.left, dy = y - b.top;
            if (Math.abs(dx) > .5) box.style.left = parseFloat(box.style.left) + dx + 'px';
            if (Math.abs(dy) > .5) box.style.top = parseFloat(box.style.top) + dy + 'px';
        }
        const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')); return isFinite(n) && n > 0 ? n : null; };
        const fmt = n => n == null ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const small = txt => '<div style="font-size:11px;opacity:.7">' + txt + '</div>';
        const line = (name, n, col) => '<div style="display:flex;justify-content:space-between;gap:8px"><span>' + name + '</span><span style="color:' + col + '">' + fmt(n) + '</span></div>';
        const last = { hi: null, lo: null };       // a missed read keeps the last known number
        function show(v) {
            for (const k in last) if (v[k] != null) last[k] = v[k];
            hasData = Object.values(last).some(x => x != null);
            box.innerHTML = '<div>' + small('Today') + line('High', last.hi, '#00804c') + line('Low', last.lo, '#c62828') + '</div>';
            place();
        }
        // the text next to a stats label such as "Day High" / "Day Range"
        function labelEl(label) {
            const re = new RegExp('^\\s*' + label + '\\s*$', 'i');
            return [...document.querySelectorAll('span, div, dt, th, li, td')]
                .find(x => !box.contains(x) && x.children.length === 0 && re.test(x.textContent));
        }
        function beside(label) {
            const el = labelEl(label);
            const v = el && (el.nextElementSibling || (el.parentElement && el.parentElement.nextElementSibling));
            return v ? v.textContent : '';
        }
        // High / Low of one period: their own labels first, else "<period> Range" written as "low - high"
        function pair(period) {
            let hi = num(beside(period + ' High')), lo = num(beside(period + ' Low'));
            if (hi == null || lo == null) {
                const m = beside(period + ' Range').match(/([\d,]+\.?\d*)\s*[-–—]\s*([\d,]+\.?\d*)/);
                if (m) { const a = num(m[1]), b = num(m[2]); if (a && b) { hi = hi ?? Math.max(a, b); lo = lo ?? Math.min(a, b); } }
            }
            return [hi, lo];
        }
        function fromPage() {
            const [hi, lo] = pair("(?:Day'?s?|Today'?s)");
            return { hi, lo };
        }
        async function update() {
            if (document.hidden) return;
            const v = fromPage();
            try {
                const j = await (await fetch('https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=' +
                    encodeURIComponent(SYM) + '&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json',
                    { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(8000) })).json();
                const q = j.FormattedQuoteResult.FormattedQuote[0];
                v.hi = num(q.high) ?? v.hi; v.lo = num(q.low) ?? v.lo;
            } catch (e) { console.log('FT Home All: CNBC quote service not available, using the page', e); }
            show(v);
        }
        update();
        setInterval(place, 500);                       // the page moves while ads load, and the change gets wider / narrower
        window.addEventListener('resize', place);
        setTimeout(update, 2000);
        setTimeout(update, 5000);
        setInterval(update, 15000);
        document.addEventListener('visibilitychange', update);
    }
})();

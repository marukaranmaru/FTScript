(function () {
    /* ================= SETTINGS ================= */
    const ROOT = 'SPXW';
    const DISTANCE = 50;        // short strike distance from SPX spot
    const WIDTH = 20;           // main spread width (long = short -/+ 20), changed with wide ▲▼
    const WIDTH2 = 10;          // second, narrower spread shown under each side
    const AUTO_PLACE_AWAY = 3;  // Auto place: go this many strikes (x STEP points) farther out than the zero-credit strike
    const SHOW_MAIN = false;    // false = 10w only: the 20w PUT/CALL rows are hidden and Max Contracts is sized on 10w.
                                // Set to true to bring the 20w rows back.
    const STEP = 5;             // strike increment used for rounding
    const DEFAULT_QTY = 1;
    const DEFAULT_CREDIT = '0.05';
    const MAX_QTY = 5;          // contracts cap used only until the cash balance is read; after that the cap = 10w Max Contracts
    const LOOP_FILL_WAIT_S = 15;  // ↻ loop: seconds to wait for a fill before treating the order as pending
    const LOOP_MAX = 20;          // ↻ loop: hard cap on orders per run
    const LOOP_SEND_WAIT_S = 180; // ↻ loop: how long to wait for you to click Send Order on each preview
    const STOP_PRICE = '1.00';  // stop price for the Buy Close stop on every sold leg
    const STOP_PER = 120;       // cash needed per spread to buy back the sold leg at the stop: $1.20 x 100
    // Max Contracts = (cash - reserve) / margin per spread, where
    // reserve = the larger of: one spread's margin (so the other side can still be opened)
    //                      or: the stop-loss cash for all the spreads you can open that day (STOP_PER each)
    /* ============================================ */

    const $ = window.jQuery;
    if (!$) return console.log('FT Order: jQuery not found');
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const log = (...a) => console.log('FT Order:', ...a);
    const onOptionPage = () => location.hash.includes('option_order');
    const onPanelPage = () => onOptionPage() || /^#\/cgi-bin\/(?:home|orderstatus)(?:[/?]|$)/.test(location.hash);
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

    async function waitFor(fn, ms = 8000, label = '') {
        const t = Date.now();
        while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch (e) {} await sleep(150); }
        throw new Error('timeout waiting for ' + label);
    }
    const etNow = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
    function todayET() {
        const d = etNow();
        return String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0') + '/' + d.getFullYear();
    }
    const strikeVal = n => n.toFixed(3);            // matches option values like "7245.000"
    const hasOpt = (sel, v) => $(sel + ' option[value="' + v + '"]').length > 0;

    /* ---------- SPX spot ---------- */
    // SPX quote: last price plus today's change (from the change tag, or last minus previous close).
    let chgWarned = false;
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
                        const high = num(['high', 'dayhigh', 'day_high', 'dayhi', 'day_hi', 'highprice', 'intradayhigh', 'intradaydayhigh', 'dh', 'hi']);
                        const low = num(['low', 'daylow', 'day_low', 'daylo', 'day_lo', 'lowprice', 'intradaylow', 'intradaydaylow', 'dl', 'lo']);
                        if (isNaN(chg) && !chgWarned && (chgWarned = true)) log('SPX quote has no change field — raw:', String(x).slice(0, 800));
                        res({ last, chg, pct, high, low });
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
                return { spot: q.last, chg, pct, high: q.high, low: q.low, src: 'quote ' + s };
            }
        }
        const hdr = $('#mkt-ind-qt-sp500').contents().first().text().replace(/,/g, '');   // page header S&P 500
        const v = parseFloat(hdr);
        return v > 1000 ? { spot: v, ...spxHeaderChange(), src: 'page header (may lag)' } : null;
    }

    /* ---------- strikes ---------- */
    function calc(side, spot, w = width) {
        const key = side + (w === WIDTH2 && WIDTH2 !== width ? '2' : '');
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
    const setVal = (sel, v, evs = ['change']) => { const e = $(sel); e.val(v); evs.forEach(x => e.trigger(x)); };
    const pick = sel => $(sel).prop('checked', true).trigger('click').trigger('change');

    /* ---------- Firstrade form quotes (bid/ask shown on the order form for each leg) ---------- */
    const QUOTE_TRIES = [3000, 4000, 5000, 6000];   // ms to wait on each try (about 18 s in all); Firstrade can be slow
    // visible text only (innerText): hidden parts like the old preview details still contain the strike
    // and made a leg look quoted when it wasn't
    const legQuoted = (strike, side) => ((($('#maincontent')[0] || {}).innerText) || '').replace(/\s+/g, ' ').toUpperCase()
        .includes(strike.toFixed(2) + ' ' + (side === 'P' ? 'PUT' : 'CALL'));
    // re-ask Firstrade for one leg's quote: fire change again; from the 3rd try, switch the strike away and back
    async function kickQuote(sel, val) {
        const alt = $(sel + ' option').filter((i, o) => o.value && o.value !== val).first().val();
        if (alt) { setVal(sel, alt); await sleep(400); await formSettled(3000); }
        setVal(sel, val);
        await sleep(300);
    }
    // set one leg's strike and wait until Firstrade shows its quote; true when the quote is there
    async function setStrike(sel, val, strike, side, alreadySet = false) {
        // same strike as already on the form (e.g. after Edit): Firstrade won't reload its quote, so switch away and back
        if (!alreadySet) { if ($(sel).val() === val) await kickQuote(sel, val); else setVal(sel, val); }
        for (let i = 0; i < QUOTE_TRIES.length; i++) {
            if ($(sel).val() !== val) {                             // list was redrawn and our strike dropped: wait for it, set again
                try { await waitFor(() => hasOpt(sel, val), 4000, 'strike ' + val); } catch (e) { if (window.getStrike) getStrike(sel.slice(-1)); }
                setVal(sel, val);
            }
            try { await waitFor(() => legQuoted(strike, side) && $(sel).val() === val, QUOTE_TRIES[i], 'quote ' + strike); return true; }
            catch (e) {
                if (i === QUOTE_TRIES.length - 1) break;
                log('no Firstrade quote yet for', strike, '— try', i + 2);
                status(`Waiting for Firstrade to load the ${strike} quote… (try ${i + 2} of ${QUOTE_TRIES.length})`, 'warn');
                if (i < 1) $(sel).trigger('change'); else await kickQuote(sel, val);
            }
        }
        return false;
    }
    // before Preview: make sure both legs on the form have their quote; reload any that are missing
    async function ensureFormQuotes(side) {
        const legs = [['#option_strike2', $('#option_strike2').val()], ['#option_strike3', $('#option_strike3').val()]];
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
        const ready = () => $('#optionsB_1').is(':visible') && $('#option_strike2').is(':visible') && $('#option_strike3').is(':visible');
        if ($('#opt_choice').val() === 'SP' && ready()) return;
        const leftForm = () => $('#sp_preview').is(':visible') || $('#sp_confirmed').is(':visible') || $('.previewonly1').is(':visible') ||
                               $('.submittedonly1').is(':visible') || $('#optionorder_preview_content').is(':visible') ||
                               $('#optionorder_submitted_content').is(':visible') || !$('#opt_choice').is(':visible');
        // On Firstrade's review step (order details with Edit / Send Order): click its Edit button,
        // which brings the spread form back
        const editBtn = [...document.querySelectorAll('#sp_preview a, #sp_preview button, #sp_preview input, #optionsB_1 a, #optionsB_1 button, #optionsB_1 input, ' +
                                                      '#optionorder_preview_content a, #optionorder_preview_content button, #optionorder_preview_content input, ' +
                                                      '#maincontent a, #maincontent button, #maincontent input[type=button]')]
            .find(e => $(e).is(':visible') && /^\s*edit(\s*order)?\s*$/i.test(e.textContent || e.value || ''));
        if (editBtn && !$('#sp_confirmed').is(':visible') && !$('.submittedonly1').is(':visible')) {
            status('Back to the spread form (Edit)…');
            log('review step — clicking Firstrade Edit');
            editBtn.click();
            try { await waitFor(ready, 5000, 'spread form after Edit'); await sleep(300); if ($('#opt_choice').val() === 'SP') return; }
            catch (e) { log('Edit did not bring the form back — reloading the order page'); }
        }
        if (leftForm() && window.headerChange) {   // fallback (and after a sent order): reload the order page
            status('Back to a fresh order form…');
            log('order form not editable (preview/confirmation step) — reloading the order page');
            headerChange('/cgi-bin/option_order');
            await sleep(800);
            await waitFor(() => $('#opt_choice').is(':visible') && !$('#sp_preview').is(':visible') && !$('.previewonly1').is(':visible'), 10000, 'a fresh order form');
            await sleep(500);
        }
        if ($('#opt_choice').val() === 'SP' && !ready()) {      // Spread already picked but no form: pick another strategy, then Spread
            const other = $('#opt_choice option').filter((i, o) => o.value && o.value !== 'SP').first().val();
            if (other) { setVal('#opt_choice', other); await sleep(400); }
        }
        if ($('#opt_choice').val() !== 'SP') setVal('#opt_choice', 'SP');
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
        const snap = () => sels.map(sel => $(sel).val() + '|' + $(sel + ' option').length + '|' + $(sel + ' option').first().val()).join(';') +
                           ';' + $('#optionsB_1').is(':visible') + $('#optionsB_0').is(':visible');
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

    async function fill(side, w = width) {
        if (busy) return; busy = true; setButtons(false); lastFill = null;
        try {
            if (!onOptionPage()) throw new Error('open Trading > Options first');
            const qty = parseInt($('#fto-qty').val(), 10);
            const credit = $('#fto-credit').val().trim();
            if (!(qty >= 1 && qty <= qtyMax())) throw new Error('contracts must be 1-' + qtyMax());
            if (!(parseFloat(credit) > 0 && parseFloat(credit) < w)) throw new Error('bad credit ' + credit);
            const et = etNow(), hm = et.getHours() * 100 + et.getMinutes();
            if (hm >= 1400) status('⚠ After 2:00 pm ET Firstrade blocks opening same-day options; preview will likely be rejected.', 'warn');

            // spot: the panel refreshes it every second, so use that (no lookup wait); fetch only if missing
            let spot = curSpot;
            if (!(spot > 1000)) { const s = await getSpot(); if (!s) throw new Error('could not read SPX'); showSpot(s); spot = s.spot; }
            const k = calc(side, spot, w), exp = todayET(), tag = side === 'P' ? 'PUT' : 'CALL';
            if (Math.abs(k.short - k.long) !== w) throw new Error('width check failed');
            const quotesP = Promise.all([optQuote(side, k.short), optQuote(side, k.long)]);   // sell-leg bid, buy-leg ask
            status(`Filling ${tag} spread: SELL ${k.short} / BUY ${k.long}, exp ${exp}, x${qty} @ ${credit} credit…`);
            log('start', { side, spot, ...k, exp, qty, credit });

            // 1) strategy = Spread, with an editable spread form (also after Firstrade's own Preview step)
            await ensureSpreadForm();
            // clear the form only if it was already used (after Edit / an earlier fill); a fresh form is left
            // as it is, so Put/Call isn't reset to Firstrade's default and then changed
            if (window.OPT && OPT.reset_order && ($('#option_underlyingsymbol2').val() || $('#option_underlyingsymbol3').val()))
                OPT.reset_order('sp');

            // 2)-8) fill the legs. Firstrade can still be redrawing the form (e.g. right after Edit),
            // so if anything didn't take, reset the form and fill it once more.
            let sL, sS, q2, q3, quoteWarn, want, sideId, problem;
            for (let attempt = 1; attempt <= FILL_TRIES; attempt++) {
                try {
                    // 2) transactions: leg1 (2) = Buy Open = long, leg2 (3) = Sell Open = short
                    setVal('#option_transactionType2', 'BO'); setVal('#option_transactionType3', 'SO');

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
                        if (window.getExpDate) { getExpDate('2'); getExpDate('3'); }
                        await waitFor(() => hasOpt('#option_expdate2', exp) && hasOpt('#option_expdate3', exp), 12000, 'exp ' + exp + ' (no 0DTE today?)');
                    }
                    setVal('#option_expdate2', exp); setVal('#option_expdate3', exp);

                    // 5) strikes: no fixed pause, set them as soon as both values are in the lists
                    // (quotes come after Put/Call; setStrike below sets a strike again if a list reload drops it)
                    sL = strikeVal(k.long); sS = strikeVal(k.short);
                    const strikesIn = () => $('#option_expdate2').val() === exp && $('#option_expdate3').val() === exp &&
                                            hasOpt('#option_strike2', sL) && hasOpt('#option_strike3', sS);
                    try { await waitFor(strikesIn, 5000, 'strikes'); }
                    catch (e) {
                        if ($('#option_expdate2').val() !== exp || $('#option_expdate3').val() !== exp) { setVal('#option_expdate2', exp); setVal('#option_expdate3', exp); }
                        else if (window.getStrike) { getStrike('2'); getStrike('3'); }
                        await waitFor(strikesIn, 8000, 'strikes ' + sL + '/' + sS);
                    }
                    setVal('#option_strike2', sL);
                    setVal('#option_strike3', sS);

                    // 6) side: pick Put/Call straight away (no switching back and forth). Not waiting for the
                    // leg quotes here: Preview (OK) checks them and reloads any that are missing.
                    const want2 = side === 'P' ? 'put' : 'call';
                    pick('#option_callputtype2_' + want2); pick('#option_callputtype3_' + want2);
                    quoteWarn = '';

                    // 7) credit + net price
                    pick('#limittype_C3');
                    setVal('input[name="netprice_sp"]', credit, ['keyup', 'change']);

                    // 8) read everything back before preview
                    want = {
                        '#option_transactionType2': 'BO', '#option_transactionType3': 'SO',
                        '#option_contracts2': String(qty), '#option_contracts3': String(qty),
                        '#option_underlyingsymbol2': ROOT, '#option_underlyingsymbol3': ROOT,
                        '#option_expdate2': exp, '#option_expdate3': exp,
                        '#option_strike2': sL, '#option_strike3': sS,
                        'input[name="netprice_sp"]': credit
                    };
                    sideId = side === 'P' ? 'put' : 'call';
                    problem = checkForm(want, sideId);
                    if (problem) throw new Error(problem);
                    break;
                } catch (e) {
                    if (attempt >= FILL_TRIES) throw e;
                    log('fill attempt', attempt, 'failed:', e.message, '— filling again');
                    status(`Form not ready yet (${e.message}) — filling again (${attempt + 1} of ${FILL_TRIES})…`, 'warn');
                    await sleep(800);
                    await ensureSpreadForm();
                    if (window.OPT && OPT.reset_order) OPT.reset_order('sp');
                    await formSettled();
                }
            }

            // form is filled — nothing is sent (F stops here; OK goes on to Preview)
            lastFill = { want, sideId, side, k, qty, credit };
            const over = limitCheck(side, w, qty);
            status(`✔ Filled: SELL ${ROOT} ${k.short}${side} / BUY ${k.long}${side} x${qty} @ ${credit} cr. Click OK to fill and open Preview.` +
                   (over ? '\n⚠ Over limit — Preview will be blocked: ' + over : ''), over ? 'err' : 'ok');
            // bid/ask line added when the quotes arrive, without holding up the buttons
            quotesP.then(([qs, ql]) => { if (lastFill && lastFill.k === k && $('#fto-status').text().startsWith('✔ Filled')) {
                const nat = qs.bid - ql.ask;
                status(`✔ Filled: SELL ${ROOT} ${k.short}${side} / BUY ${k.long}${side} x${qty} @ ${credit} cr.\n` +
                   `Sell ${k.short}${side} bid ${fmt(qs.bid)} · Buy ${k.long}${side} ask ${fmt(ql.ask)} → natural ${isNaN(nat) ? 'n/a' : (nat >= 0 ? 'credit ' : 'debit ') + Math.abs(nat).toFixed(2)}\n` +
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
    async function stopOrders() {
        const doc = await fetchDoc('/cgi-bin/orderstatus');
        const rows = doc.querySelectorAll('#order_status tbody tr[id]');
        if (!doc.querySelector('#order_status')) return null;   // could not read
        const out = [], today = todayET();
        rows.forEach(tr => {
            const td = tr.querySelectorAll('td');
            if (td.length < 9) return;
            const tx = cellLines(td[1]), qty = cellLines(td[2]), sym = cellLines(td[3]), type = txt(td[4]), st = txt(td[8]);
            if (tx.length !== 1 || !/buy close/i.test(tx[0]) || !/stop/i.test(type)) return;
            const m = (sym[0] || '').match(/^(\S+)\s+(\d\d\/\d\d\/\d{4})\s+([\d.]+)\s+(Call|Put)/i);
            if (!m || m[1].toUpperCase() !== ROOT || m[2] !== today) return;
            out.push({ id: tr.id, sd: m[4][0].toUpperCase(), K: parseFloat(m[3]),
                       qty: parseFloat(qty[0]) || 0, type, status: st });
        });
        return out;
    }
    async function openStops() {                        // working Buy Close stops, per leg (qty)
        const orders = await stopOrders();
        if (!orders) return null;
        const out = {};
        for (const order of orders) {
            if (/bought|sold|filled|cancel|reject|expire/i.test(order.status)) continue;
            const k = legKey(order.sd, order.K);
            out[k] = (out[k] || 0) + order.qty;
        }
        return out;
    }
    async function showStopOrderStatus() {
        const btn = $('#fto-stop-status'), result = $('#fto-stop-status-result');
        btn.prop('disabled', true).text('Loading…');
        result.show().text('Reading SL order status…').css('color', '#333');
        try {
            const orders = await stopOrders();
            if (!orders) throw new Error('Could not read Order Status. Check that you are logged in.');
            result.text(orders.length
                ? `SL orders · ${ROOT} · exp ${todayET()}\n` + orders.map(order =>
                    `${legName(order)} · ${order.type} · ${order.status || 'Status unavailable'} (order ${order.id})`).join('\n')
                : `No Buy Close stop orders found for ${ROOT} expiring today (${todayET()}).`);
        } catch (e) {
            log('SL order status failed', e);
            result.text('SL order status failed: ' + e.message).css('color', '#b71c1c');
        } finally { btn.prop('disabled', false).text('SL order status'); }
    }
    async function fillStop(leg) {
        const cp = leg.sd === 'P' ? 'put' : 'call', exp = todayET(), sv = strikeVal(leg.K);
        if ($('#opt_choice').val() !== 'SO') setVal('#opt_choice', 'SO');
        await waitFor(() => $('#optionsB_0').is(':visible') && SINGLE_SELS.every(sel => $(sel).length), 5000, 'Single Order form');
        setVal('#option_transactionType1', 'BC');
        setVal('#option_contracts1', String(leg.qty), ['keyup', 'change']);
        setVal('#option_underlyingsymbol1', ROOT, ['keyup', 'change', 'blur', 'mouseout']);
        // Expiration options load after the symbol; wait only for that list before populating the date.
        try { await waitFor(() => hasOpt('#option_expdate1', exp), 3000, 'exp'); }
        catch (e) { if (window.getExpDate) getExpDate('1'); await waitFor(() => hasOpt('#option_expdate1', exp), 6000, 'exp ' + exp); }
        setVal('#option_expdate1', exp);
        pick('#option_callputtype1_' + cp);
        try { await waitFor(() => hasOpt('#option_strike1', sv), 3000, 'strike'); }
        catch (e) { if (window.getStrike) getStrike('1'); await waitFor(() => hasOpt('#option_strike1', sv), 6000, 'strike ' + sv); }
        setVal('#option_strike1', sv);
        if ($('#option_strike1').val() !== sv) {                  // list redrawn and strike dropped: pick it again
            await waitFor(() => hasOpt('#option_strike1', sv), 6000, 'strike ' + sv); setVal('#option_strike1', sv);
        }
        pick('#option_priceType3');                     // Stop
        setVal('#option_stopPrice1', STOP_PRICE, ['keyup', 'change']);
        setVal('#option_duration1', '0');               // Day
        setVal('#option_qualifier1', '');
        const want = { '#option_transactionType1': 'BC', '#option_contracts1': String(leg.qty), '#option_underlyingsymbol1': ROOT,
                       '#option_expdate1': exp, '#option_strike1': sv, '#option_stopPrice1': STOP_PRICE, '#option_duration1': '0' };
        for (const [sel, v] of Object.entries(want)) {
            const got = String($(sel).val() || '').toUpperCase();
            if (got !== v.toUpperCase()) throw new Error(`stop form check failed ${sel}: got "${got}", want "${v}"`);
        }
        if (!$('#option_callputtype1_' + cp).prop('checked')) throw new Error('put/call not set on stop form');
        if (!$('#option_priceType3').prop('checked')) throw new Error('Stop order type not selected');
    }
    // Firstrade error box on the order page ('' if none)
    const pageError = () => { const e = $('#optionorderpageerror'); return e.closest('.msg_bg').is(':visible') ? txt(e[0]) : ''; };
    async function freshForm() {                        // back to an empty order form after a submit
        const done = () => $('.submittedonly1').is(':visible') || $('.previewonly1').is(':visible') || $('#optionorder_submitted_content').is(':visible');
        if (!done()) return;
        if (window.headerChange) headerChange('/cgi-bin/option_order');
        await waitFor(() => $('#option_transactionType1').length && !done(), 10000, 'a fresh order form');
    }
    async function previewAndSend() {
        $('#optionorderpageerror').text('');
        $('#option_previewOrder1')[0].click();                                   // Firstrade Preview
        const p = await waitFor(() => { const e = pageError(); if (e) return { e };
            if ($('#option_preview_submitOrder1').is(':visible')) return { ok: 1 }; }, 12000, 'order preview');
        if (p.e) throw new Error('Firstrade rejected preview: ' + p.e);
        $('#option_preview_submitOrder1')[0].click();                            // Send Order (on preview)
        const c = await waitFor(() => { const e = pageError(); if (e) return { e };
            if ($('.submittedonly1').is(':visible') || $('#optionorder_submitted_content').is(':visible')) return { ok: 1 }; },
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
    function disarm() { stopArmed = 0; clearTimeout(stopArmTimer); $('#fto-stop').text(STOP_LABEL).removeClass('armed'); }

    // click 1: list the sold legs without a working stop. click 2 (within 8 s): send them all, one after another.
    async function stopLoss() {
        if (busy) return;
        if (!onOptionPage()) return status('✖ open Trading > Options first', 'err');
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
                $('#fto-stop').text(`Confirm SLOrder (${need.length})`).addClass('armed');
                clearTimeout(stopArmTimer); stopArmTimer = setTimeout(disarm, 8000);
                return status(`🛑 Will send BUY CLOSE · STOP ${STOP_PRICE} · DAY for: ${list}\nClick the red button again within 8 s to send.`, 'warn');
            }
            disarm();
            const sent = [];
            for (let i = 0; i < need.length; i++) {
                const leg = need[i];
                status(`🛑 ${i + 1}/${need.length}: BUY CLOSE ${legName(leg)} STOP ${STOP_PRICE}… (sent so far: ${sent.join(', ') || 'none'})`, 'warn');
                await freshForm();
                await fillStop(leg);
                await previewAndSend();
                sent.push(legName(leg));
                log('stop sent', leg);
            }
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
    const spErr = () => { const e = $('#sp_info'); return e.is(':visible') && txt(e[0]) ? txt(e[0]) : pageError(); };
    const spDone = () => $('#sp_confirmed').is(':visible') || $('#sp_preview').children().length && $('#sp_preview').is(':visible') && /submitted|received|order\s*ref/i.test(txt($('#sp_preview')[0]));
    async function freshSpreadForm() {
        const busyForm = () => $('#sp_confirmed').is(':visible') || $('.submittedonly1').is(':visible') || $('#optionorder_submitted_content').is(':visible');
        if (!busyForm()) return;
        if (window.headerChange) headerChange('/cgi-bin/option_order');
        await sleep(800);
        await waitFor(() => $('#opt_choice').length && !busyForm(), 10000, 'a fresh order form');
        await sleep(500);
    }
    const findSend = () => [...document.querySelectorAll('#optionsB_1 a, #optionsB_1 button, #optionsB_1 input[type=button], #optionsB_1 input[type=submit], #optionorder_preview_content a, #optionorder_preview_content button')]
        .find(e => $(e).is(':visible') && /send\s*order|place\s*order|submit\s*order/i.test(e.textContent || e.value || ''));
    // open Firstrade's spread preview. If Firstrade says a leg's quote is missing/incomplete,
    // reload both legs' quotes and try again (up to PREVIEW_TRIES times in all).
    const PREVIEW_TRIES = 3;
    async function openPreview(side) {
        for (let t = 1; ; t++) {
            $('#sp_info').text('').hide();
            $('#optionorderpageerror').text('');
            if (window.OPT && OPT.opt_preview) OPT.opt_preview('sp'); else $('#optionsB_1 a.preview').first().click();
            const p = await waitFor(() => { const e = spErr(); if (e) return { e }; if (findSend()) return { ok: 1 }; }, 12000, 'spread preview');
            if (!p.e) return;
            if (!/quote/i.test(p.e) || t >= PREVIEW_TRIES) throw new Error('Firstrade rejected preview: ' + p.e);
            log('preview: quote missing, reloading quotes', p.e);
            status(`Firstrade: "${p.e}" — reloading the leg quotes and trying Preview again (${t + 1} of ${PREVIEW_TRIES})…`, 'warn');
            for (const sel of ['#option_strike2', '#option_strike3']) {
                const val = $(sel).val(), strike = parseFloat(val);
                if (!(strike > 0)) continue;
                await kickQuote(sel, val);
                await setStrike(sel, val, strike, side, true);
                await sleep(300);
            }
            await sleep(500);
        }
    }
    async function previewAndWaitForSend() {       // open Preview, then wait for YOU to click Send Order
        const side = $('#option_callputtype3_put').prop('checked') ? 'P' : 'C';
        await openPreview(side);
        const t0 = Date.now();
        while (Date.now() - t0 < LOOP_SEND_WAIT_S * 1000) {
            if (loop && loop.stop) return 'stopped';
            const e = spErr(); if (e) throw new Error('Firstrade rejected order: ' + e);
            if (spDone() || $('.submittedonly1').is(':visible') || $('#optionorder_submitted_content').is(':visible')) return 'sent';
            await sleep(500);
        }
        return 'timeout';
    }
    async function spreadOrders() {                   // today's spread orders on Order Status: [{id, strikes, status}]
        const doc = await fetchDoc('/cgi-bin/orderstatus');
        if (!doc.querySelector('#order_status')) return null;
        return [...doc.querySelectorAll('#order_status tbody tr[id]')].map(tr => {
            const td = tr.querySelectorAll('td');
            return { id: tr.id, syms: cellLines(td[3]).join(' | ').toUpperCase(), status: td[8] ? txt(td[8]) : '' };
        });
    }
    async function waitOutcome(before, k, side) {     // find the new order and wait for it to fill
        const cp = side === 'P' ? 'PUT' : 'CALL';
        const mine = o => !before.has(o.id) && o.syms.includes(k.short.toFixed(2) + ' ' + cp) && o.syms.includes(k.long.toFixed(2) + ' ' + cp);
        let seen = null; const t0 = Date.now();
        while (Date.now() - t0 < (LOOP_FILL_WAIT_S + 10) * 1000) {
            const list = await spreadOrders().catch(() => null);
            const o = list && list.find(mine);
            if (o) {
                seen = seen || Date.now();
                if (/cancel|reject|expire/i.test(o.status)) return { state: 'dead', o };
                if (/bought|sold|filled/i.test(o.status) && !/partial/i.test(o.status)) return { state: 'filled', o };
                if (Date.now() - seen > LOOP_FILL_WAIT_S * 1000) return { state: 'pending', o };
            }
            if (loop && loop.stop) return { state: 'stopped', o };
            await sleep(1000);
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
                await freshSpreadForm();
                await loadPositions(true);
                const qty = parseInt($('#fto-qty').val(), 10);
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
            loop = null; loopLabel(btn, '↻'); $('.fto-loop').prop('disabled', false).css('opacity', 1);
        }
    }
    function loopClick(btn) {
        const side = $(btn).data('side'), w = $(btn).data('w') === 'main' ? width : WIDTH2;
        if (loop) {                                    // running → stop request
            if (loop.btn === btn) { loop.stop = true; loopLabel(btn, 'stopping…', true); }
            return;
        }
        if (busy) return;
        if (!onOptionPage()) return status('✖ open Trading > Options first', 'err');
        loop = { btn, side, w, stop: false };
        loopLabel(btn, 'Stop', true);
        $('.fto-loop').not(btn).prop('disabled', true).css('opacity', .4);
        runLoop(side, w, btn);
    }

    function checkForm(want, sideId) {
        for (const [sel, v] of Object.entries(want)) {
            const got = String($(sel).val() || '').toUpperCase();
            if (got !== v.toUpperCase()) return `${sel}: got "${got}", want "${v}"`;
        }
        if (!$('#option_callputtype2_' + sideId).prop('checked') || !$('#option_callputtype3_' + sideId).prop('checked'))
            return 'put/call radio not set';
        if (!$('#limittype_C3').prop('checked')) return 'Credit not selected';
        return null;
    }

    // Preview button: opens Firstrade's preview screen. You still click Send Order yourself.
    async function preview() {
        if (busy) return;
        if (!onOptionPage()) return status('✖ open Trading > Options first', 'err');
        if (!lastFill) return status('✖ click an OK button first', 'err');
        busy = true; setButtons(false);
        try {
            status('Checking positions and limit…');
            await loadPositions(true);                               // fresh "done" count
            const f = lastFill;
            // fill doesn't wait after Put/Call any more, so Firstrade may have reloaded a list and dropped a
            // date or strike: put back any that went missing (only when the wanted value is in the list)
            for (const sel of ['#option_expdate2', '#option_expdate3', '#option_strike2', '#option_strike3'])
                if ($(sel).val() !== f.want[sel] && hasOpt(sel, f.want[sel])) { log('re-setting', sel, f.want[sel]); setVal(sel, f.want[sel]); }
            const diff = checkForm(f.want, f.sideId);
            // use what is actually on the Firstrade form now (in case it was edited by hand)
            const side = $('#option_callputtype3_put').prop('checked') ? 'P' : $('#option_callputtype3_call').prop('checked') ? 'C' : f.side;
            const w = Math.abs(parseFloat($('#option_strike2').val()) - parseFloat($('#option_strike3').val()));
            const qty = parseInt($('#option_contracts3').val(), 10);
            if (!(w > 0) || !(qty > 0)) return status('✖ Preview blocked: could not read strikes / contracts from the form', 'err');
            const why = limitCheck(side, w, qty);
            if (why) { status('✖ Preview blocked: ' + why, 'err'); log('preview blocked', why); return; }
            // Firstrade sometimes hasn't loaded a leg's bid/ask yet: reload it before previewing
            status('Checking Firstrade quotes on the form…');
            const missing = await ensureFormQuotes(side);
            if (missing.length) {
                status(`✖ Preview held: Firstrade still has no quote for ${missing.join(' and ')}. Click Preview again to retry, or click ⟳ on the form.`, 'err');
                log('preview held, no quote for', missing); return;
            }
            await openPreview(side);
            if (diff) status(`⚠ Form was changed since fill (${diff}). Preview opened — check it carefully.`, 'warn');
            else status(`✔ Preview: SELL ${ROOT} ${f.k.short}${f.side} / BUY ${f.k.long}${f.side} x${f.qty} @ ${f.credit} cr. Within limit. Review, then click Send Order yourself.`, 'ok');
            log('preview requested', f);
        } catch (e) { status('✖ ' + e.message, 'err'); log('preview error', e); }
        finally { busy = false; setButtons(true); }
    }

    /* ---------- live bid/ask under each spread row ---------- */
    const QROWS = () => [['P', width, '#fto-pq'], ['P', WIDTH2, '#fto-pq2'], ['C', width, '#fto-cq'], ['C', WIDTH2, '#fto-cq2']]
        .filter(([, w, sel]) => SHOW_MAIN || sel.endsWith('2'));
    const activeRefreshes = new Map();
    function renderDataTable(selector, headers, rows, emptyText) {
        const target = $(selector).empty().css('color', '#333');
        if (!rows.length) { target.text(emptyText); return; }
        const table = $('<table class="fto-data-table"></table>');
        const heading = $('<tr></tr>');
        headers.forEach(header => heading.append($('<th></th>').text(header)));
        table.append($('<thead></thead>').append(heading));
        const body = $('<tbody></tbody>');
        rows.forEach(cells => {
            const row = $('<tr></tr>');
            cells.forEach(cell => row.append($('<td></td>').text(cell)));
            body.append(row);
        });
        target.append(table.append(body));
    }
    let ordersBusy = false;
    async function loadOrderStatus() {
        if (ordersBusy) return;
        ordersBusy = true; setRefreshActivity('orders', true);
        try {
            const doc = await fetchDoc('/cgi-bin/orderstatus');
            if (!doc.querySelector('#order_status')) throw new Error('Could not read Order Status (logged out?).');
            const rows = [...doc.querySelectorAll('#order_status tbody tr[id]')].filter(row => row.querySelectorAll('td').length >= 9)
                .map(row => {
                    const cells = row.querySelectorAll('td');
                    return [cellLines(cells[3]).join('\n'), cellLines(cells[1]).join('\n'),
                            cellLines(cells[2]).join('\n'), txt(cells[4]), txt(cells[8])];
                });
            renderDataTable('#fto-orders-data', ['Symbol', 'Action', 'Qty', 'Type', 'Status'], rows, 'No orders found.');
        } catch (e) {
            log('order status refresh failed', e);
            $('#fto-orders-data').text('Order Status unavailable: ' + e.message).css('color', '#b71c1c');
        } finally { ordersBusy = false; setRefreshActivity('orders', false); }
    }
    function setRefreshActivity(section, active) {
        const count = (activeRefreshes.get(section) || 0) + (active ? 1 : -1);
        if (count > 0) activeRefreshes.set(section, count); else activeRefreshes.delete(section);
        const refreshing = activeRefreshes.size > 0;
        $('#fto-refresh').toggleClass('refreshing', refreshing)
            .attr({ 'aria-label': refreshing ? 'Refreshing embedded sections' : 'Refresh embedded sections',
                    title: refreshing ? 'Refreshing embedded sections' : 'Refresh embedded sections now' })
            .find('.fto-refresh-label').text(refreshing ? 'Refreshing…' : 'Refresh');
        $(`#fto-${section}-refresh`).toggleClass('refreshing', count > 0)
            .find('.fto-refresh-label').text(count > 0 ? 'Refreshing…' : 'Refresh');
    }
    async function refreshQuotes() {
        if (quoteBusy || document.hidden || !onPanelPage() || !(curSpot > 1000)) return;
        quoteBusy = true; setRefreshActivity('quotes', true);
        try {
            const spot = curSpot, need = {}, got = {};
            for (const [sd, w] of QROWS()) { const k = calc(sd, spot, w); need[sd + k.short] = [sd, k.short]; need[sd + k.long] = [sd, k.long]; }
            await Promise.all(Object.entries(need).map(async ([key, [sd, st]]) => { got[key] = await optQuote(sd, st); }));
            const credit = parseFloat($('#fto-credit').val());
            for (const [sd, w, sel] of QROWS()) {
                const k = calc(sd, spot, w), qs = got[sd + k.short], ql = got[sd + k.long];
                if (!qs || !ql) continue;
                const nat = qs.bid - ql.ask, ok = !isNaN(nat) && nat >= credit;
                $(sel).html(`bid <b>${fmt(qs.bid)}</b> · ask <b>${fmt(ql.ask)}</b> → ` +
                    (isNaN(nat) ? '<span style="color:#777">n/a</span>' :
                     `<span style="color:#000">${nat >= 0 ? 'cr' : 'debit'}</span> <b style="color:${ok ? '#1b5e20' : '#b71c1c'}">${Math.abs(nat).toFixed(2)}</b>`));
            }
        } finally { quoteBusy = false; setRefreshActivity('quotes', false); }
    }

    /* ---------- position-size plan from the Balances page ---------- */
    let cash = NaN, cashNow = NaN, cashChg = 0;   // cash = start-of-day value used for the plan
    const money = v => '$' + Math.round(v).toLocaleString('en-US');
    let cashBusy = false, posBusy = false;
    async function loadCash() {
        if (cashBusy) return; cashBusy = true; setRefreshActivity('cash', true);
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
        finally { cashBusy = false; setRefreshActivity('cash', false); }
        plan();
    }
    // today's SPXW spreads already open, read from the Positions page.
    // risk = total spread width x contracts per side (e.g. 3 x 10-wide = 30 -> 1.5 in 20w units)
    let risk = { P: NaN, C: NaN }, unpaired = { P: 0, C: 0 }, posTimer = null;
    async function loadPositions(force) {
        if (posBusy && !force) return; posBusy = true; setRefreshActivity('positions', true);
        try {
            const html = await (await fetch('/cgi-bin/acctpositions', { credentials: 'same-origin', cache: 'no-store' })).text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            if (!doc.querySelector('.positions, #option_positiontable, tr.header_total')) {
                log('positions page not recognised:', html.slice(0, 300)); risk = { P: NaN, C: NaN };
                $('#fto-positions-data').text('Positions unavailable (logged out?).').css('color', '#b71c1c');
                return plan();
            }
            const positionRows = [...doc.querySelectorAll('tr')].filter(tr => tr.querySelector('td.streaming43'));
            renderDataTable('#fto-positions-data', ['Symbol', 'Qty'], positionRows.map(tr => [
                txt(tr.querySelector('td.streaming52 a') || tr.querySelector('td')), txt(tr.querySelector('td.streaming43'))
            ]), 'No positions found.');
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
        } catch (e) {
            log('positions fetch failed', e); risk = { P: NaN, C: NaN };
            $('#fto-positions-data').text('Positions unavailable: ' + e.message).css('color', '#b71c1c');
        }
        finally { posBusy = false; setRefreshActivity('positions', false); }
        plan();
    }
    const num = v => Number.isInteger(v) ? String(v) : (Math.round(v * 10) / 10).toFixed(1);
    function limits() {
        const W = SHOW_MAIN ? Math.max(width, WIDTH2) : WIDTH2;
        const per = W * 100;                                  // margin per W-wide spread
        let n = Math.max(0, Math.floor(cash / per));
        while (n > 0 && n * per + Math.max(per, STOP_PER * n) > cash + 1e-9) n--;
        return { W, baseAllowed: n, reserve: Math.max(per, STOP_PER * n) };
    }
    // returns null if OK, otherwise the reason this order would break the limit
    function limitCheck(side, w, qty) {
        if (isNaN(cash)) return 'cash balance not read — cannot check limit';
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
        if (isNaN(cash)) return MAX_QTY;
        const { W, baseAllowed } = limits();
        return Math.max(1, baseAllowed * W / Math.min(width, WIDTH2));
    }
    function qtyOptions(n) {
        const cur = parseInt($('#fto-qty').val(), 10) || DEFAULT_QTY;
        return Array.from({ length: n }, (_, i) => `<option value="${i + 1}"${i + 1 === cur ? ' selected' : ''}>${i + 1}</option>`).join('');
    }
    function syncQtyList() {
        const n = qtyMax(), $s = $('#fto-qtysel');
        if ($s.length && $s.children().length !== n && !$s.is(':focus')) $s.html(qtyOptions(n));
    }
    function plan() {
        const el = $('#fto-plan');
        const ref = '';   // auto-refreshes every PLAN_MS, no manual button needed
        if (isNaN(cash)) return el.html('<div class="fto-cash"><b class="fto-cv">Cash</b> balance: <span style="color:#777">not available</span>' + ref + '</div>');
        const sideLine = (sd, w, allowed) => {
            const name = sd === 'P' ? 'PUT' : 'CALL', col = sd === 'P' ? '#c62828' : '#2e7d32';
            const lbl = `<b class="fto-sl" style="color:${col}">${name}</b>`;
            if (isNaN(risk[sd])) return lbl + `<span class="fto-dc">Done <span style="color:#777">?</span></span> (positions not read)`;
            const done = risk[sd] / w, open = allowed - done;
            const warn = unpaired[sd] ? ' <span style="color:#b71c1c" title="short and long contracts do not match">⚠ unpaired legs</span>' : '';
            return lbl + `<span class="fto-dc">Done <b class="fto-num">${num(done)}</b></span>` +
                   `<span class="fto-dc">Open <b class="fto-num" style="color:${open > 0 ? '#1b5e20' : '#b71c1c'}">${open >= 0 ? num(open) : 'over by ' + num(-open)}</b></span>${warn}`;
        };
        // the plan is sized on the WIDEST spread (e.g. 20w); narrower spreads get the same total width,
        // so 10w max = 20w max x 2. Doing extra 10w can then never eat the room needed for the 20w side.
        const { W, baseAllowed, reserve } = limits();
        const block = (w, cls) => {
            const margin = w * 100, f = W / w;
            const allowed = baseAllowed * f;
            const why = reserve > W * 100 ? 'stops for ' + baseAllowed + ' × $' + STOP_PER : 'one spread for the other side';
            return `<div class="fto-pl ${cls}" title="Max = (cash − reserve ${money(reserve)}) ÷ ${money(W * 100)} margin per ${W}w spread. Reserve = the larger of one spread's margin or $${STOP_PER} stop cash per spread; now: ${why}.">` +
                `<b class="fto-plw">${w}w</b> Max Contracts <b class="fto-num" style="color:#0d47a1">${allowed}</b> <span style="color:#888">${w === W ? `(reserve ${money(reserve)})` : `(= ${baseAllowed} × ${W}w)`}</span><br>` +
                sideLine('P', w, allowed) + '<br>' + sideLine('C', w, allowed) + `</div>`;
        };
        const c2 = v => '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        setTimeout(syncQtyList, 0);
        el.html(`<div class="fto-cash"><b class="fto-cv">Cash ==&gt;</b> <b>${c2(cash)}</b> <span style="color:${cashChg >= 0 ? '#1b5e20' : '#b71c1c'}">${cashChg >= 0 ? '+' : '−'}${c2(cashChg)}</span> = <span style="color:#000">${c2(cashNow)}</span>${ref}</div>` +
            // the Max Contracts calculation, spelled out for review
            `<div class="fto-cash" style="font-size:11px;color:#555;border-top:1px dashed #e0d9a8">` +
            `Reserve = max(${money(W * 100)} other side, ${baseAllowed} × $${STOP_PER} stops = ${money(STOP_PER * baseAllowed)}) = <b>${money(reserve)}</b><br>` +
            `Max ${W}w = (${money(cash)} − ${money(reserve)}) ÷ ${money(W * 100)} = ${((cash - reserve) / (W * 100)).toFixed(2)} → <b>${baseAllowed}</b></div>` +
            (SHOW_MAIN ? block(width, 'fto-b1') + (WIDTH2 !== width ? block(WIDTH2, 'fto-b2') : '') : block(WIDTH2, 'fto-b2')));
    }

    /* ---------- panel ---------- */
    let panel;
    function status(msg, kind) {
        const c = { ok: '#1b5e20', err: '#b71c1c', warn: '#e65100' }[kind] || '#333';
        $('#fto-status').text(msg).css({ color: c, 'white-space': 'pre-line' });
    }
    function setButtons(on) { $('#fto-stop, .fto-auto, .fto-fill, .fto-place').prop('disabled', !on).css('opacity', on ? 1 : 0.5); }
    function showSpot(s) {
        const first = !(curSpot > 1000);
        curSpot = s.spot;
        if (first) setTimeout(refreshQuotes, 0);      // bid/ask as soon as the panel has a spot price
        // green when SPX is up today, red when down, black when flat or unknown
        const up = s.chg > 0, down = s.chg < 0, col = up ? '#2e7d32' : down ? '#c62828' : '#000';
        $('#fto-spot').text(s.spot.toFixed(2)).css('color', col);
        $('#fto-chg').text(isNaN(s.chg) ? '' : (up ? '▲ +' : down ? '▼ ' : '') + s.chg.toFixed(2) +
                           (isNaN(s.pct) ? '' : ' (' + (s.pct > 0 ? '+' : '') + s.pct.toFixed(2) + '%)')).css('color', col);
        const hasHigh = s.high > 1000 && s.high < 30000, hasLow = s.low > 1000 && s.low < 30000;
        $('#fto-hilo').toggle(hasHigh || hasLow);
        $('#fto-high').toggle(hasHigh).find('b').text(hasHigh ? s.high.toFixed(2) : '');
        $('#fto-low').toggle(hasLow).find('b').text(hasLow ? s.low.toFixed(2) : '');
        $('#fto-src').text(s.src.replace('$', '')); recompute();
    }
    // automatic sell strike: quote every strike from just out of the money to AUTO_RANGE away,
    // then take the FARTHEST sell strike where (sell bid - buy ask) for the 20w spread >= Credit box (default 0.05)
    let scanBusy = false, scanTimer = null, scanNote = { P: '', C: '', P2: '', C2: '' };
    async function autoScan() {
        if (scanBusy || document.hidden || !onPanelPage() || !(curSpot > 1000)) return;
        scanBusy = true;
        try {
            const spot = curSpot, target = parseFloat($('#fto-credit').val()) || 0.05;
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
        if (busy || autoBusy) return;                               // one Auto place at a time (no double orders)
        autoBusy = true; $('.fto-auto').prop('disabled', true).css('opacity', .5);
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
                if (spDone() || $('.submittedonly1').is(':visible') || $('#optionorder_submitted_content').is(':visible')) return { ok: 1 }; },
                15000, 'order confirmation (check Order Status!)');
            if (r.e) throw new Error('Firstrade rejected order: ' + r.e);
            status(`✔ Auto place ${tag} SENT: SELL ${ROOT} ${f.k.short}${side} / BUY ${f.k.long}${side} x${f.qty} @ ${f.credit} credit. Check Order Status.`, 'ok');
            log('auto place: sent', f);
            loadPositions(true);
        } catch (e) { status('✖ Auto place: ' + e.message, 'err'); log('auto place error', e); }
        finally { autoBusy = false; $('.fto-auto').prop('disabled', false).css('opacity', 1); }
    }

    // P: place now: fill this row's spread, Preview (limit + quote checks) and SEND, in one click
    async function placeNow(side, w) {
        if (busy || autoBusy) return;                               // one order at a time (no double orders)
        autoBusy = true; $('.fto-place, .fto-auto').prop('disabled', true).css('opacity', .5);
        const tag = side === 'P' ? 'PUT' : 'CALL';
        // today's orders before sending (fetched while filling, no extra wait), to spot the new one afterwards
        const beforeP = spreadOrders().catch(() => null);
        try {
            await fill(side, w);
            if (!lastFill) { status('✖ NOT placed: ' + $('#fto-status').text().replace(/^✖\s*/, ''), 'err'); return; }
            const f = lastFill;
            await waitIdle();
            await preview();                                         // limit + quote checks, opens Firstrade Preview
            const send = findSend();
            if (!send) { status('✖ NOT placed: ' + $('#fto-status').text().replace(/^[✖⚠✔]\s*/, ''), 'err'); return; }
            status(`Placing ${tag}: sending SELL ${f.k.short} / BUY ${f.k.long} x${f.qty} @ ${f.credit} credit…`);
            log('place now: sending', f);
            send.click();
            const r = await waitFor(() => { const e = spErr(); if (e) return { e };
                if (spDone() || $('.submittedonly1').is(':visible') || $('#optionorder_submitted_content').is(':visible')) return { ok: 1 }; },
                15000, 'order confirmation (check Order Status!)');
            if (r.e) throw new Error('Firstrade rejected order: ' + r.e);
            const what = `SELL ${ROOT} ${f.k.short}${side} / BUY ${f.k.long}${side} x${f.qty} @ ${f.credit} cr`;
            status(`✔ ORDER PLACED: ${what}.\nChecking Order Status: executed or open…`, 'ok');
            log('place now: sent', f);
            // placed → executed (filled) or still open, from Order Status (up to ~25 s)
            const before = new Set(((await beforeP) || []).map(o => o.id));
            const out = await waitOutcome(before, f.k, side);
            const st = out.o ? out.o.status : '';
            if (out.state === 'filled') status(`✔ ORDER PLACED and EXECUTED (${st}): ${what}.`, 'ok');
            else if (out.state === 'pending') status(`⏳ ORDER PLACED, still OPEN (${st || 'pending'}): ${what}.\nNot filled yet — check Order Status.`, 'warn');
            else if (out.state === 'dead') status(`✖ ORDER PLACED but ${st.toUpperCase()}: ${what}.`, 'err');
            else status(`✔ ORDER PLACED: ${what}.\n⚠ Couldn't find it on Order Status yet — check there for executed / open.`, 'warn');
            log('place now: outcome', out);
            loadPositions(true);
        } catch (e) { status('✖ NOT placed: ' + e.message, 'err'); log('place now error', e); }
        finally { autoBusy = false; $('.fto-place, .fto-auto').prop('disabled', false).css('opacity', 1); }
    }

    function recompute() {
        const spot = curSpot;
        if (!(spot > 1000)) return;
        const col = (n, c) => `<b style="color:${c}">${n}</b>`, RED = '#c62828', GREEN = '#2e7d32';
        for (const [sd, x] of [['P', 'p'], ['C', 'c']]) {
            const k = calc(sd, spot);
            fillSelect(sd, `#fto-${x}sel`, spot, k.short);
            $(`#fto-${x}l`).text(k.long);
            const mode = fixedK[sd] !== null ? '' : autoK[sd] !== null ? ' · auto' : '';
            $(`#fto-${x}a`).html((itm(sd, k.short, spot) ? '<b style="color:#b71c1c">ITM!</b>' : `${Math.round(Math.abs(k.short - spot))} away`) + mode);
        }
        const p2 = calc('P', spot, WIDTH2), c2 = calc('C', spot, WIDTH2);
        for (const [sd, x, k2] of [['P', 'p', p2], ['C', 'c', c2]]) {
            fillSelect(sd, `#fto-${x}sel2`, spot, k2.short);
            $(`#fto-${x}l2`).text(k2.long);
            $(`#fto-${x}a2`).html(itm(sd, k2.short, spot) ? '<b style="color:#b71c1c">ITM!</b>' : `${Math.round(Math.abs(k2.short - spot))}`)
                .attr('title', `${Math.round(Math.abs(k2.short - spot))} points from spot`);
            if (!SHOW_MAIN) {   // 10w only: the side heading shows the 10w distance
                const mode = fixedK[sd + '2'] !== null ? '' : autoK[sd + '2'] != null ? ' · auto' : '';
                $(`#fto-${x}a`).html((itm(sd, k2.short, spot) ? '<b style="color:#b71c1c">ITM!</b>' : `${Math.round(Math.abs(k2.short - spot))} away`) + mode);
                $(`#fto-${x}a2`).hide();
            }
        }
        $('.fto-wlbl').text(width);
    }
    async function refreshSpot() {          // runs every SPOT_MS while a panel page is open
        if (spotBusy || document.hidden || !onPanelPage()) return;
        spotBusy = true; setRefreshActivity('spot', true);
        try { const s = await getSpot();
              if (s) showSpot(s); else { $('#fto-spot, #fto-chg').css('color', '#999'); $('#fto-hilo').hide(); $('#fto-src').text('quote not available (stale)'); } }
        finally { spotBusy = false; setRefreshActivity('spot', false); }
    }

    function build() {
        panel = $(`
      <div id="fto-panel" style="position:fixed;left:16px;bottom:16px;z-index:99999;background:#fff;border:2px solid #1565c0;
           border-radius:8px;padding:10px 12px;font:13px sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.3);width:450px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);overflow:auto;box-sizing:border-box">
        <style>#fto-panel .fto-data-panel{border:1px solid #90a4ae;border-radius:6px;padding:6px;margin-bottom:8px}#fto-panel .fto-data-heading{display:flex;align-items:center;justify-content:space-between;font-weight:700;color:#1565c0;margin-bottom:4px}#fto-panel .fto-data-body{max-height:150px;overflow:auto;font-size:11px}#fto-panel .fto-data-table{width:100%;border-collapse:collapse}#fto-panel .fto-data-table th,#fto-panel .fto-data-table td{text-align:left;padding:4px;border-bottom:1px solid #e0e0e0;white-space:pre-line;overflow-wrap:anywhere}#fto-panel .fto-data-table th{background:#eceff1}</style>
        <style>#fto-panel .fto-quote{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px}#fto-panel .fto-hilo{display:inline-flex;align-items:center;gap:3px}#fto-panel .fto-range-title{font-size:9px;font-weight:700;letter-spacing:.35px;color:#607d8b}#fto-panel .fto-range-item{display:inline-flex;align-items:center;gap:3px;padding:1px 5px;border:1px solid #dfe5e8;border-radius:10px;background:#f7f9fa;font-size:11px;line-height:16px}#fto-panel .fto-range-item span{font-size:9px;font-weight:700;color:#78909c}#fto-panel .fto-range-item b{font-size:11px;color:#37474f}#fto-panel #fto-high span,#fto-panel #fto-high b{color:#2e7d32}#fto-panel #fto-low span,#fto-panel #fto-low b{color:#c62828}</style>
        <style>#fto-panel .fto-quote{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px}#fto-panel .fto-hilo{display:inline-flex;align-items:center;gap:3px}#fto-panel .fto-range-title{font-size:9px;font-weight:700;letter-spacing:.35px;color:#607d8b}#fto-panel .fto-range-item{display:inline-flex;align-items:center;gap:3px;padding:1px 5px;border:1px solid #dfe5e8;border-radius:10px;background:#f7f9fa;font-size:11px;line-height:16px}#fto-panel .fto-range-item span{font-size:9px;font-weight:700;color:#78909c}#fto-panel .fto-range-item b{font-size:11px;color:#37474f}#fto-panel #fto-high span,#fto-panel #fto-high b{color:#2e7d32}#fto-panel #fto-low span,#fto-panel #fto-low b{color:#c62828}#fto-panel .fto-refresh{padding:2px 6px;border:1px solid #b0bec5;border-radius:4px;background:#fff;color:#455a64;font:600 10px sans-serif;cursor:pointer}#fto-panel .fto-refresh-icon{display:inline-block}#fto-panel .fto-refresh.refreshing .fto-refresh-icon{animation:fto-spin .8s linear infinite}@keyframes fto-spin{to{transform:rotate(360deg)}}</style>
        <style>#fto-panel .fto-hilo-row{display:flex;align-items:center;gap:5px;margin-top:3px}#fto-panel .fto-hilo-row .fto-range-title{width:38px}#fto-panel .fto-hilo-row .fto-range-item{min-width:68px}</style>
        <style>#fto-panel .fto-combo{display:inline-flex;vertical-align:middle;align-items:center;border:1px solid #90caf9;border-radius:12px;background:#e3f2fd;overflow:hidden;transition:box-shadow .15s}#fto-panel .fto-combo:hover,#fto-panel .fto-combo:focus-within{box-shadow:0 0 0 2px rgba(21,101,192,.15)}#fto-panel .fto-combo input{width:26px;border:0;background:transparent;padding:2px 0 2px 9px;font:700 13px sans-serif;color:#0d47a1;outline:none}#fto-panel .fto-combo select{-webkit-appearance:none;appearance:none;width:22px;height:22px;border:0;border-left:1px solid #bbdefb;color:transparent;cursor:pointer;outline:none;background:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20width%3D%2710%27%20height%3D%276%27%3E%3Cpath%20d%3D%27M0%200l5%206%205-6z%27%20fill%3D%27%231565c0%27/%3E%3C/svg%3E") no-repeat center/9px 6px}#fto-panel .fto-combo select option{color:#222;background:#fff}#fto-panel .fto-slbtn{margin-left:6px;padding:6px 14px;border-radius:4px;cursor:pointer;font:700 13px sans-serif;color:#fff;background:#c62828;border:0;transition:background .15s}#fto-panel .fto-slbtn:hover{background:#b71c1c}#fto-panel .fto-slbtn.armed{background:#7f0000;box-shadow:0 0 0 3px rgba(198,40,40,.35)}#fto-panel .fto-sep{border-top:1px solid #cfd8dc;margin:7px 0}#fto-panel .fto-q{margin:1px 0 4px 34px;font-size:13px;color:#555;min-height:16px}#fto-panel .fto-q b{color:#222}#fto-panel .fto-cv{color:#0d47a1}#fto-panel .fto-cash{background:#fffde7;padding:4px 8px}#fto-panel .fto-pl{border-top:3px solid #90a4ae;padding:7px 10px}#fto-panel .fto-b1{background:#e3f2fd}#fto-panel .fto-b2{background:#f3e5f5}#fto-panel .fto-sl{display:inline-block;width:44px}#fto-panel .fto-dc{display:inline-block;width:92px}#fto-panel .fto-num{font-size:13px;font-weight:700;background:#fff;border:1px solid #e0d9a8;border-radius:8px;padding:0 6px;display:inline-block;min-width:16px;text-align:center}#fto-panel .fto-plw{display:inline-block;min-width:30px;color:#1565c0}#fto-panel .fto-plan{font-size:12px;line-height:19px;border:1px solid #90a4ae;border-radius:6px;overflow:hidden}#fto-panel .fto-away{font:700 12px sans-serif;margin-bottom:3px}#fto-panel .fto-w{display:inline-block;width:30px}#fto-panel .fto-side{display:flex;align-items:stretch;border-radius:6px;padding:6px 6px 2px}#fto-panel .fto-pbox{border:1px solid #f3b5b0;background:#fff8f7}#fto-panel .fto-cbox{border:1px solid #a5d6a7;background:#f6fbf6}#fto-panel .fto-tall{display:flex;flex-direction:column;margin-right:6px}#fto-panel .fto-tall .fto-arr{flex:1;width:24px;height:auto;font-size:12px;line-height:12px;padding:0;border:1px solid #999;border-radius:3px;background:#f5f5f5;cursor:pointer}#fto-panel .fto-tall .fto-arr+.fto-arr{margin-top:2px}#fto-panel .fto-rows{flex:1}#fto-panel .fto-row{white-space:nowrap;display:flex;align-items:center;gap:4px}#fto-panel .fto-row>span{min-width:0;overflow:hidden;text-overflow:ellipsis}#fto-panel .fto-row>button{flex-shrink:0}#fto-panel .fto-sel{-webkit-appearance:none;appearance:none;font:700 13px sans-serif;padding:2px 20px 2px 9px;border-radius:12px;cursor:pointer;outline:none;background-repeat:no-repeat;background-position:right 7px center;background-size:9px 6px;transition:box-shadow .15s}#fto-panel .fto-sel:hover,#fto-panel .fto-sel:focus{box-shadow:0 0 0 2px rgba(0,0,0,.08)}#fto-panel #fto-psel,#fto-panel #fto-psel2{color:#c62828;background-color:#fdecea;border:1px solid #f3b5b0;background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20width%3D%2710%27%20height%3D%276%27%3E%3Cpath%20d%3D%27M0%200l5%206%205-6z%27%20fill%3D%27%23c62828%27/%3E%3C/svg%3E")}#fto-panel #fto-csel,#fto-panel #fto-csel2{color:#2e7d32;background-color:#e8f5e9;border:1px solid #a5d6a7;background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20width%3D%2710%27%20height%3D%276%27%3E%3Cpath%20d%3D%27M0%200l5%206%205-6z%27%20fill%3D%27%232e7d32%27/%3E%3C/svg%3E")}#fto-panel .fto-sel option{color:#222;background:#fff;font-weight:400}#fto-panel .fto-loop{margin-left:4px;padding:4px 7px;border-radius:4px;border:1px solid #90a4ae;background:#eceff1;color:#37474f;font:700 12px sans-serif;cursor:pointer;min-width:30px}#fto-panel .fto-loop.armed{background:#b71c1c;color:#fff;border-color:#b71c1c}#fto-panel .fto-away{cursor:pointer;user-select:none}#fto-panel .fto-away::after{content:' ▾';color:#777}#fto-panel .fto-side.collapsed .fto-away::after{content:' ▸'}#fto-panel .fto-side.collapsed .fto-tall,#fto-panel .fto-side.collapsed .fto-rows>:not(.fto-away){display:none}#fto-panel .fto-side.collapsed{padding-bottom:6px;opacity:.85}#fto-panel .fto-side.collapsed .fto-away{margin-bottom:0}#fto-panel .fto-reset{margin-left:8px;padding:0 7px;font:600 11px sans-serif;line-height:17px;border:1px solid #b0bec5;border-radius:9px;background:#fff;color:#455a64;cursor:pointer;vertical-align:1px}#fto-panel .fto-reset:hover{background:#eceff1}#fto-panel .fto-ud{display:inline-flex;flex-direction:column;vertical-align:middle;margin:0 3px}#fto-panel .fto-arr,#fto-panel .fto-carr,#fto-panel .fto-warr{padding:0 5px;font-size:8px;line-height:10px;height:12px;border:1px solid #999;border-radius:2px;background:#f5f5f5;cursor:pointer}#fto-panel .fto-ud button+button{margin-top:1px}</style>
        <section class="fto-data-panel" aria-label="Order Status Panel">
          <div class="fto-data-heading">Order Status Panel<button id="fto-orders-refresh" class="fto-refresh" type="button" title="Refresh Order Status"><span class="fto-refresh-icon">↻</span> <span class="fto-refresh-label">Refresh</span></button></div>
          <div id="fto-orders-data" class="fto-data-body">Loading orders…</div>
        </section>
        <section class="fto-data-panel" aria-label="Position Panel">
          <div class="fto-data-heading">Position Panel<button id="fto-positions-refresh" class="fto-refresh" type="button" title="Refresh positions"><span class="fto-refresh-icon">↻</span> <span class="fto-refresh-label">Refresh</span></button></div>
          <div id="fto-positions-data" class="fto-data-body">Loading positions…</div>
        </section>
        <section aria-label="Place Order Panel">
        <div style="font-weight:700;color:#1565c0">Place Order Panel</div>
        <div class="fto-sep"></div>
        <div id="fto-plan" class="fto-plan"><div class="fto-cash">Cash balance: loading…</div></div>
        <div class="fto-sep"></div>
        <div class="fto-quote">
             <span>SPX spot <b id="fto-spot" style="font-size:14px">…</b></span>
             <b id="fto-chg" style="font-size:12px"></b>
             <span id="fto-src" style="color:#777;font-size:11px;margin-left:auto">loading…</span>
             <button id="fto-refresh" class="fto-refresh" type="button" aria-label="Refresh embedded sections" title="Refresh embedded sections now"><span class="fto-refresh-icon">↻</span> <span class="fto-refresh-label">Refresh</span></button>
        </div>
        <div id="fto-hilo" class="fto-hilo fto-hilo-row">
             <span class="fto-range-title">TODAY</span>
             <span id="fto-high" class="fto-range-item"><span>HIGH</span><b></b></span>
             <span id="fto-low" class="fto-range-item"><span>LOW</span><b></b></span>
        </div>
        <div class="fto-sep"></div>
        <div style="white-space:nowrap">Contracts <span class="fto-combo"><input id="fto-qty" value="${DEFAULT_QTY}"><select id="fto-qtysel" title="pick contracts">${
                 qtyOptions(MAX_QTY)}</select></span>
             &nbsp;Credit <input id="fto-credit" value="${DEFAULT_CREDIT}" style="width:42px"><span class="fto-ud"><button class="fto-carr" data-d="1" title="+0.05">▲</button><button class="fto-carr" data-d="-1" title="-0.05">▼</button></span></div>
        <div class="fto-sep"></div>
        <div class="fto-side fto-pbox" data-x="P">
          <div class="fto-tall"><button class="fto-arr" data-side="P" data-d="-${STEP}" title="strikes -${STEP}">▲</button><button class="fto-arr" data-side="P" data-d="${STEP}" title="strikes +${STEP}">▼</button></div>
          <div class="fto-rows">
            <div class="fto-away" title="click to open PUT" style="color:#c62828">PUT · <span id="fto-pa"></span><button class="fto-reset" data-side="P" title="Reset both PUT strikes to automatic">⟲ reset</button></div>
            <div class="fto-row fto-main"><b class="fto-w" style="color:#c62828"><span class="fto-wlbl">${WIDTH}</span>w</b>
                 <span id="fto-pk">sell <select id="fto-psel" class="fto-sel"></select> / buy <b id="fto-pl" style="color:#c62828"></b></span>
                 <button class="fto-fill" data-side="P" data-w="main" title="F: fill the Firstrade form only (no Preview)" style="margin-left:auto;padding:4px 7px;border-radius:4px;border:1px solid #c62828;background:#fff;color:#c62828;font:700 12px sans-serif;cursor:pointer">F</button><button class="fto-place" data-side="P" data-w="main" title="P: fill, Preview and SEND this order in one click" style="margin-left:4px;padding:4px 7px;border-radius:4px;border:0;background:#7f0000;color:#fff;font:700 12px sans-serif;cursor:pointer">P</button><button class="fto-loop" data-side="P" data-w="main" title="Loop: Preview → you Send → if filled, next order; if pending, stop">↻</button></div>
            <div id="fto-pq" class="fto-q fto-main"></div>
            <div class="fto-rowsep fto-main"></div>
            <div class="fto-row"><b class="fto-w" style="color:#c62828">${WIDTH2}w</b> <span id="fto-pk2">sell <select id="fto-psel2" class="fto-sel"></select> / buy <b id="fto-pl2" style="color:#c62828"></b> <span id="fto-pa2" style="color:#777;font-size:11px"></span></span>
                 <button class="fto-fill" data-side="P" data-w="2" title="F: fill the Firstrade form only (no Preview)" style="margin-left:auto;padding:4px 7px;border-radius:4px;border:1px solid #c62828;background:#fff;color:#c62828;font:700 12px sans-serif;cursor:pointer">F</button><button class="fto-place" data-side="P" data-w="2" title="P: fill, Preview and SEND this order in one click" style="margin-left:4px;padding:4px 7px;border-radius:4px;border:0;background:#7f0000;color:#fff;font:700 12px sans-serif;cursor:pointer">P</button><button class="fto-loop" data-side="P" data-w="2" title="Loop: Preview → you Send → if filled, next order; if pending, stop">↻</button><button class="fto-auto" data-side="P" title="Auto place: find the strike where the put spread credit is 0, go ${AUTO_PLACE_AWAY} strikes farther out, fill, Preview and SEND the order (one click)" style="margin-left:4px;padding:4px 6px;border-radius:4px;border:1px solid #c62828;background:#fff;color:#c62828;font:700 11px sans-serif;cursor:pointer">Auto</button></div>
            <div id="fto-pq2" class="fto-q"></div>
          </div>
        </div>
        <div style="height:6px"></div>
        <div class="fto-side fto-cbox" data-x="C">
          <div class="fto-tall"><button class="fto-arr" data-side="C" data-d="-${STEP}" title="strikes -${STEP}">▲</button><button class="fto-arr" data-side="C" data-d="${STEP}" title="strikes +${STEP}">▼</button></div>
          <div class="fto-rows">
            <div class="fto-away" title="click to open CALL" style="color:#2e7d32">CALL · <span id="fto-ca"></span><button class="fto-reset" data-side="C" title="Reset both CALL strikes to automatic">⟲ reset</button></div>
            <div class="fto-row fto-main"><b class="fto-w" style="color:#2e7d32"><span class="fto-wlbl">${WIDTH}</span>w</b>
                 <span id="fto-ck">sell <select id="fto-csel" class="fto-sel"></select> / buy <b id="fto-cl" style="color:#2e7d32"></b></span>
                 <button class="fto-fill" data-side="C" data-w="main" title="F: fill the Firstrade form only (no Preview)" style="margin-left:auto;padding:4px 7px;border-radius:4px;border:1px solid #2e7d32;background:#fff;color:#2e7d32;font:700 12px sans-serif;cursor:pointer">F</button><button class="fto-place" data-side="C" data-w="main" title="P: fill, Preview and SEND this order in one click" style="margin-left:4px;padding:4px 7px;border-radius:4px;border:0;background:#1b5e20;color:#fff;font:700 12px sans-serif;cursor:pointer">P</button><button class="fto-loop" data-side="C" data-w="main" title="Loop: Preview → you Send → if filled, next order; if pending, stop">↻</button></div>
            <div id="fto-cq" class="fto-q fto-main"></div>
            <div class="fto-rowsep fto-main"></div>
            <div class="fto-row"><b class="fto-w" style="color:#2e7d32">${WIDTH2}w</b> <span id="fto-ck2">sell <select id="fto-csel2" class="fto-sel"></select> / buy <b id="fto-cl2" style="color:#2e7d32"></b> <span id="fto-ca2" style="color:#777;font-size:11px"></span></span>
                 <button class="fto-fill" data-side="C" data-w="2" title="F: fill the Firstrade form only (no Preview)" style="margin-left:auto;padding:4px 7px;border-radius:4px;border:1px solid #2e7d32;background:#fff;color:#2e7d32;font:700 12px sans-serif;cursor:pointer">F</button><button class="fto-place" data-side="C" data-w="2" title="P: fill, Preview and SEND this order in one click" style="margin-left:4px;padding:4px 7px;border-radius:4px;border:0;background:#1b5e20;color:#fff;font:700 12px sans-serif;cursor:pointer">P</button><button class="fto-loop" data-side="C" data-w="2" title="Loop: Preview → you Send → if filled, next order; if pending, stop">↻</button><button class="fto-auto" data-side="C" title="Auto place: find the strike where the call spread credit is 0, go ${AUTO_PLACE_AWAY} strikes farther out, fill, Preview and SEND the order (one click)" style="margin-left:4px;padding:4px 6px;border-radius:4px;border:1px solid #2e7d32;background:#fff;color:#2e7d32;font:700 11px sans-serif;cursor:pointer">Auto</button></div>
            <div id="fto-cq2" class="fto-q"></div>
          </div>
        </div>
        <div style="margin-top:8px"><button id="fto-stop" class="fto-slbtn" title="Sends Buy Close STOP ${STOP_PRICE} DAY for every sold leg without a working stop (click twice to confirm)">SLOrder</button><button id="fto-stop-status" type="button" title="Read today's SPXW Buy Close stop orders without placing or changing orders" style="margin-left:6px;padding:6px 10px;border:1px solid #90a4ae;border-radius:4px;background:#fff;color:#455a64;font:600 12px sans-serif;cursor:pointer">SL order status</button></div>
        <div id="fto-stop-status-result" role="status" style="display:none;margin-top:6px;font-size:12px;white-space:pre-line;overflow-wrap:anywhere"></div>
        <div class="fto-sep"></div>
        <div id="fto-status" style="font-size:12px;min-height:16px"></div>
        </section>
      </div>`).appendTo('body');
        if (!SHOW_MAIN) panel.find('.fto-main').hide();   // 10w only for now
        $('#fto-qtysel').on('change', function () { $('#fto-qty').val(this.value); });
        $('#fto-refresh').on('click', () => {
            Promise.all([refreshSpot(), refreshQuotes(), loadCash(), loadPositions(), loadOrderStatus()])
                .catch(e => { log('manual refresh failed', e); status('✖ Refresh failed: ' + e.message, 'err'); });
        });
        $('#fto-orders-refresh').on('click', loadOrderStatus);
        $('#fto-positions-refresh').on('click', () => loadPositions());
        $('#fto-credit').on('change', () => setTimeout(autoScan, 100));
        $('#fto-qty').on('input', function () { const v = parseInt(this.value, 10); if (v >= 1 && v <= qtyMax()) $('#fto-qtysel').val(String(v)); });
        $('#fto-panel').on('click', '.fto-fill', function () { fill($(this).data('side'), $(this).data('w') === 'main' ? width : WIDTH2); });
        $('#fto-panel').on('click', '.fto-loop', function () { loopClick(this); });
        $('#fto-panel').on('click', '.fto-auto', function () { autoPlace($(this).data('side')); });
        $('#fto-panel').on('click', '.fto-place', function () { placeNow($(this).data('side'), $(this).data('w') === 2 || $(this).data('w') === '2' ? WIDTH2 : width); });
        // PUT / CALL tiles: open one, the other closes. PUT is open when the page loads.
        const openSide = x => $('#fto-panel .fto-side').each(function () { $(this).toggleClass('collapsed', $(this).data('x') !== x); });
        $('#fto-panel').on('click', '.fto-away', function () { openSide($(this).closest('.fto-side').data('x')); });
        openSide('P');
        $('#fto-stop').on('click', stopLoss);
        $('#fto-stop-status').on('click', showStopOrderStatus);
        $('#fto-panel').on('click', '.fto-arr', function () { nudge($(this).data('side'), Number($(this).data('d'))); $('.fto-q').css('opacity', .4); refreshQuotes().then(() => $('.fto-q').css('opacity', 1)); });
        $('#fto-panel').on('click', '.fto-carr', function () {   // credit ±0.05 (min 0.05)
            const cur = Math.round((parseFloat($('#fto-credit').val()) || 0) * 100);
            const next = Math.max(5, Math.min(width * 100 - 5, cur + 5 * Number($(this).data('d'))));
            $('#fto-credit').val((next / 100).toFixed(2));
            setTimeout(autoScan, 300);
        });
        $('#fto-panel').on('click', '.fto-warr', function () {   // spread width ±5 (5..50)
            width = Math.max(STEP, Math.min(MAX_WIDTH, width + STEP * Number($(this).data('d'))));
            $('#fto-wtitle').text(width);
            plan(); recompute(); $('.fto-q').css('opacity', .4); refreshQuotes().then(() => $('.fto-q').css('opacity', 1));
        });
        const requote = () => { $('.fto-q').css('opacity', .4); refreshQuotes().then(() => $('.fto-q').css('opacity', 1)); };
        $('#fto-panel').on('click', '.fto-reset', function (e) {   // back to automatic strikes for this side
            e.stopPropagation();                                      // don't open/close the tile
            const sd = $(this).data('side');
            fixedK[sd] = null; fixedK[sd + '2'] = null;
            recompute(); requote(); autoScan();
            status(`⟲ ${sd === 'P' ? 'PUT' : 'CALL'} strikes reset to automatic.`, 'ok');
        });
        $('#fto-psel, #fto-csel, #fto-psel2, #fto-csel2').on('change', function () {
            const key = { 'fto-psel': 'P', 'fto-csel': 'C', 'fto-psel2': 'P2', 'fto-csel2': 'C2' }[this.id];
            pickStrike(key, Number(this.value));
            this.blur(); requote();
        });
    }
    function toggle() {
        clearInterval(spotTimer); spotTimer = null; clearInterval(quoteTimer); quoteTimer = null; clearInterval(posTimer); posTimer = null; clearInterval(scanTimer); scanTimer = null;
        if (onPanelPage()) {
            if (!panel) build(); panel.show(); loadCash(); loadPositions(); loadOrderStatus();
            posTimer = setInterval(() => { if (!document.hidden) { loadCash(); loadPositions(); loadOrderStatus(); } }, PLAN_MS);
            refreshSpot(); spotTimer = setInterval(refreshSpot, SPOT_MS);
            setTimeout(refreshQuotes, 800); quoteTimer = setInterval(refreshQuotes, QUOTE_MS);
            setTimeout(autoScan, 1500); scanTimer = setInterval(autoScan, AUTO_SCAN_S * 1000);
        } else if (panel) panel.hide();
    }
    window.addEventListener('hashchange', toggle);
    toggle();
})();

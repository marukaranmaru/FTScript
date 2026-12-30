// FT Fill Alert: Telegram only - alerts, /commands, the Telegram ON / OFF button on the Home Order Status card and the short-leg bid alert + 5-minute bid update ON / OFF buttons on the Home Positions card. Page features live in ft_home_all.js.
(function () {
    if (window.top !== window) return;   // not inside the hidden order frame (FT Home All order frame)
    /* ================= SETTINGS ================= */
    const CHECK_MS = 1000;          // how often to read the orders and look for new fills
    const ACTIVE_FROM = 925;        // only poll between 9:25 and 16:30 ET, Mon-Fri
    const ACTIVE_TO = 1630;
    const SHORT_BID_ALERT = 0.70;   // Telegram when a SOLD leg's bid goes above this (ON / OFF button on the Home Positions card)
    const SHORT_BID_REPEAT_S = 10;  // ...and repeats every 10 s for as long as the bid stays above it
    const BID_UPDATE_MIN = 5;       // while Home is open: Telegram with the bid of every SOLD leg every 5 minutes (9:30, 9:35, ...)
    /* ============================================ */

    const log = (...a) => console.log('FT Fill Alert:', ...a);
    const onOrderStatus = () => location.hash.includes('orderstatus');
    const onHome = () => /^#?$|^#\/cgi-bin\/home(?:[/?]|$)/.test(location.hash);      // same test as ft_home_all.js
    const etNow = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));

    /* ---------- Telegram (token / chat id live only in Tampermonkey storage) ---------- */
    function askTelegram() {
        const tok = (prompt('Telegram bot token (from your Telegram config file)', GM_getValue('tgToken', '')) || '').trim();
        if (!tok) return false;
        const chat = (prompt('Telegram chat ID', GM_getValue('tgChat', '')) || '').trim();
        if (!chat) return false;
        GM_setValue('tgToken', tok); GM_setValue('tgChat', chat);
        GM_xmlhttpRequest({ method: 'POST', url: 'https://api.telegram.org/bot' + tok + '/setMyCommands',
            headers: { 'Content-Type': 'application/json' },
            data: JSON.stringify({ commands: [
                    { command: 'positions', description: 'Current positions and P/L' },
                    { command: 'orders', description: 'Open orders' },
                    { command: 'fills', description: "Today's fills" },
                    { command: 'ping', description: 'Is the Firstrade tab alive?' },
                    { command: 'help', description: 'List commands' }] }) });
        return true;
    }
    function sendTelegram(text, done) {             // done(ok, why) is optional
        const tok = GM_getValue('tgToken', ''), chat = GM_getValue('tgChat', '');
        if (!tok || !chat) { log('Telegram not set — use Tampermonkey menu "Set Telegram bot"'); if (done) done(false, 'Telegram bot not set'); return; }
        GM_xmlhttpRequest({
            method: 'POST',
            url: 'https://api.telegram.org/bot' + tok + '/sendMessage',
            headers: { 'Content-Type': 'application/json' },
            data: JSON.stringify({ chat_id: chat, text: text.length > 4000 ? text.slice(0, 3990) + '\n…' : text }),
            onload: r => { if (r.status === 200) { log('sent', text); if (done) done(true); }
                           else { log('Telegram error', r.status, r.responseText); if (done) done(false, 'Telegram error ' + r.status); } },
            onerror: e => { log('Telegram network error', e); if (done) done(false, 'network error (allow api.telegram.org in Tampermonkey?)'); }
        });
    }
    GM_registerMenuCommand('Set Telegram bot', () => { if (askTelegram()) { sendTelegram('🔔 Firstrade fill alerts connected'); } });
    GM_registerMenuCommand('Send test Telegram message', () => sendTelegram('🔔 Test from FT Fill Alert'));

    /* ---------- read the Order Status table (fetched in the background: the page on screen is not touched,
       so its Auto-refresh button can be OFF without stopping the alerts) ---------- */
    const lines = td => td ? td.innerHTML.split(/<br\s*\/?>/i)
        .map(h => h.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim()) : [];
    // "SPXW 12/04/2026 7355.00 Call" -> "SPXW 7355C"
    const shortSym = s => { const m = s.match(/^(\S+)\s+\S+\s+([\d.]+)\s+(Call|Put)/i);
        return m ? `${m[1]} ${parseFloat(m[2])}${m[3][0].toUpperCase()}` : s; };
    const isFill = t => /\b(bought|sold|filled|partial)/i.test(t);
    // automatic fill alerts go out for EVERY filled order; this only picks the 🛑 STOP / 🔒 CLOSE label in the message
    const isStopOrClose = o => /stop/i.test(o.type) ||
        o.tx.some(t => /close|\bBTC\b|\bSTC\b/i.test(t));

    async function fetchOrders() {                      // null = not the Order Status page (logged out?)
        const r = await fetch('/cgi-bin/orderstatus', { credentials: 'same-origin', cache: 'no-store' });
        const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
        return doc.querySelector('#order_status') ? readOrders(doc) : null;
    }
    function readOrders(doc) {
        const rows = doc.querySelectorAll('#order_status tbody tr[id]');
        return [...rows].map(tr => {
            const td = tr.querySelectorAll('td');
            const status = [...td[8].querySelectorAll('div')].map(d => d.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
            if (!status.length) status.push(td[8].textContent.replace(/\s+/g, ' ').trim());
            return {
                id: tr.id,
                date: (lines(td[0])[0] || '').split(' ')[0] || '',
                time: (lines(td[0])[0] || '').split(' ')[1] || '',
                dur: lines(td[6])[0] || '',
                tx: lines(td[1]).filter(Boolean), qty: lines(td[2]).filter(Boolean),
                sym: lines(td[3]).filter(Boolean).map(shortSym),
                type: lines(td[4])[0] || '', price: lines(td[5])[0] || '',
                status
            };
        });
    }

    function message(o) {
        const legs = o.tx.map((tx, i) => {
            const st = o.status[i] || o.status[0] || '';
            const px = (st.match(/@\s*([\d.]+)/) || [])[1];
            return `${tx.toUpperCase()} ${o.qty[i] || ''} ${o.sym[i] || ''}${px ? ' @ ' + px : ''}`;
        });
        let extra = o.type + (o.price ? ' ' + o.price : '');
        if (o.tx.length === 2) {                      // spread: net = sold - bought
            const px = o.status.map(s => parseFloat((s.match(/@\s*([\d.]+)/) || [])[1]));
            const sold = o.status.findIndex(s => /sold/i.test(s)), bought = o.status.findIndex(s => /bought/i.test(s));
            if (sold >= 0 && bought >= 0) {
                const net = px[sold] - px[bought];
                extra = `Net ${net >= 0 ? 'credit' : 'debit'} ${Math.abs(net).toFixed(2)}` + (o.price ? ` (limit ${o.price})` : '');
            }
        }
        const partial = o.status.some(s => /partial/i.test(s));
        const kind = /stop/i.test(o.type) ? '🛑 STOP ' : isStopOrClose(o) ? '🔒 CLOSE ' : '';
        return `${kind}${partial ? '🟡 PARTIAL FILL' : '✅ FILLED'} ${o.time} ET\n${legs.join('\n')}\n${extra}`;
    }

    /* ---------- remember what was already reported (shared by all tabs, survives reload) ---------- */
    const today = () => { const d = etNow(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
    function seenStore() {
        const s = GM_getValue('ftSeenFills', {});
        const keep = {}, cutoff = Date.now() - 3 * 864e5;
        for (const k in s) if (s[k] > cutoff) keep[k] = s[k];
        return keep;
    }

    /* =====================================================================
       Telegram commands: /positions /orders /fills /ping /help
       Only messages from YOUR chat ID are obeyed. Read-only: nothing here places or cancels orders.
       ===================================================================== */
    const isFinal = o => /bought|sold|filled|cancel|reject|expire/i.test(o.status.join(' '));
    const nowET = () => etNow().toTimeString().slice(0, 8);
    let lastCheck = '';

    async function freshOrders() {
        const orders = await fetchOrders();
        if (!orders) throw new Error('Order Status not loaded (logged out?)');
        return orders;
    }
    const orderLine = o => o.tx.map((tx, i) => `${tx.toUpperCase()} ${o.qty[i] || ''} ${o.sym[i] || ''}`).join(' / ') +
        ` · ${o.type}${o.price ? ' ' + o.price : ''} ${o.dur} · ${o.status.join(' / ')}`;

    function parsePositions(doc) {
        const txt = el => el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
        const rows = [...doc.querySelectorAll('tr')].filter(tr => tr.querySelector('td.streaming43'));
        const pos = rows.map(tr => {
            const c = cls => txt(tr.querySelector('td.' + cls));
            const symCell = tr.querySelector('td.streaming52 a') || tr.querySelector('td');
            return { sym: shortSym(txt(symCell)), raw: txt(symCell), qty: c('streaming43'), cost: c('streaming44'), last: c('streaming1'),
                bid: c('streaming28'), ask: c('streaming30'), mv: c('streaming46'), pl: c('streaming49') };
        });
        const totals = [...doc.querySelectorAll('tr.header_total th')].filter(th => th.querySelector('.og')).map(th => ({
            name: txt(th.firstChild) || 'Total', mv: txt(th.querySelector('.tt')), day: txt(th.querySelector('.dg')),
            pl: txt(th.querySelector('.og')) }));
        return { pos, totals };
    }
    async function positionsText() {
        const r = await fetch('/cgi-bin/acctpositions', { credentials: 'same-origin', cache: 'no-store' });
        const html = await r.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        if (!doc.querySelector('.positions, #option_positiontable, tr.header_total')) {
            log('positions page not recognised, length', html.length, html.slice(0, 300));
            throw new Error('could not read Positions (logged out?)');
        }
        const { pos, totals } = parsePositions(doc);
        if (!pos.length) return `📊 Positions ${nowET()} ET\nNo open positions.`;
        const lines = pos.map(p => `${p.sym}  ${Number(p.qty) > 0 ? '+' : ''}${p.qty} @${p.cost}  last ${p.last} (${p.bid}/${p.ask})  P/L ${p.pl}`);
        const tot = totals.map(t => `${t.name}: P/L ${t.pl} · day ${t.day} · MV ${t.mv}`);
        return `📊 Positions ${nowET()} ET\n${lines.join('\n')}\n${tot.join('\n')}`;
    }

    async function handle(msg) {
        if (!msg || !msg.text || String(msg.chat.id) !== String(GM_getValue('tgChat', ''))) return;   // only you
        if (msg.date * 1000 < Date.now() - 120000) return;   // ignore commands older than 2 min
        const cmd = msg.text.trim().split(/\s+/)[0].toLowerCase().replace(/@.*/, '');
        log('command', cmd);
        try {
            if (cmd === '/positions' || cmd === '/p') sendTelegram(await positionsText());
            else if (cmd === '/orders' || cmd === '/o') {
                const open = (await freshOrders()).filter(o => !isFinal(o));
                sendTelegram(open.length ? `📋 Open orders ${nowET()} ET\n` + open.map((o, i) => `${i + 1}. ${orderLine(o)}`).join('\n')
                    : `📋 No open orders (${nowET()} ET)`);
            } else if (cmd === '/fills' || cmd === '/f') {
                const d = etNow(), today = String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0') + '/' + d.getFullYear();
                const f = (await freshOrders()).filter(o => o.date === today && o.status.some(isFill));
                sendTelegram(f.length ? `✅ Fills today (${f.length})\n\n` + f.map(message).join('\n\n') : '✅ No fills today');
            } else if (cmd === '/ping') sendTelegram(`🟢 Firstrade tab alive · ${nowET()} ET · last order check ${lastCheck || 'n/a'}`);
            else if (cmd === '/cancel') sendTelegram('/cancel is not set up yet.');
            else sendTelegram('Commands:\n/positions (/p) – positions and P/L\n/orders (/o) – open orders\n/fills (/f) – today\'s fills\n/ping – is the Firstrade tab alive');
        } catch (e) { sendTelegram('✖ ' + e.message); log('command error', e); }
    }

    // long-poll Telegram for your messages. Only one Firstrade tab polls at a time.
    const botId = Math.random().toString(36).slice(2);
    function isOwner() { const o = GM_getValue('tgPollOwner', null); return !o || o.id === botId || Date.now() - o.ts > 70000; }
    function poll() {
        const tok = GM_getValue('tgToken', '');
        if (!onOrderStatus() || !tok || !GM_getValue('tgChat', '')) return setTimeout(poll, 5000);
        if (!isOwner()) return setTimeout(poll, 15000);
        GM_setValue('tgPollOwner', { id: botId, ts: Date.now() });
        GM_xmlhttpRequest({
            method: 'GET', timeout: 40000,
            url: 'https://api.telegram.org/bot' + tok + '/getUpdates?timeout=25&allowed_updates=%5B%22message%22%5D&offset=' + GM_getValue('tgOffset', 0),
            onload: r => {
                let j = null;
                try { j = JSON.parse(r.responseText); } catch (e) {}
                if (j && j.ok) {
                    for (const u of j.result) { GM_setValue('tgOffset', u.update_id + 1); handle(u.message); }
                    poll();
                } else { log('getUpdates error', r.status, r.responseText); setTimeout(poll, 15000); }
            },
            onerror: () => setTimeout(poll, 10000),
            ontimeout: () => poll()
        });
    }
    window.addEventListener('beforeunload', () => {
        const o = GM_getValue('tgPollOwner', null);
        if (o && o.id === botId) GM_setValue('tgPollOwner', null);
    });
    poll();

    let timer = null, seeded = false, missingSince = 0, warned = false;
    // Automatic Telegram fill alerts ON / OFF, button on Home (all tabs, stays until you click again).
    // While OFF, fills are still recorded as seen, so turning it back ON does not send old fills.
    const fillAlertOn = () => !GM_getValue('ftFillAlertOff', false);
    // a Telegram message confirms every switch (the OFF one too)
    // the clicked button shows the result for a few seconds: "✓ sent" or "✖ <why>"
    function toggleFillAlert(btn) {
        // bot not set yet (or lost after a reinstall): ask for it right here instead of switching
        if (!GM_getValue('tgToken', '') || !GM_getValue('tgChat', '')) {
            if (askTelegram()) sendTelegram('🔔 Firstrade fill alerts connected');
            return;
        }
        const on = !fillAlertOn();
        GM_setValue('ftFillAlertOff', !on);
        const flash = (txt, col) => { if (!btn) return; btn.dataset.flash = Date.now() + 4000; btn.textContent = txt; if (btn.id === 'fth-tg') btn.style.color = col; };
        flash((on ? '🔔 ON' : '🔕 OFF') + ' · sending…', '#1565c0');
        sendTelegram(on ? `🔔 Telegram fill alerts ON (all orders) · ${etNow().toTimeString().slice(0, 8)} ET`
                        : `🔕 Telegram fill alerts OFF · ${etNow().toTimeString().slice(0, 8)} ET`,
            (ok, why) => ok ? flash((on ? '🔔 ON' : '🔕 OFF') + ' · ✓ Telegram sent', '#2e7d32')
                            : (flash('✖ ' + why, '#b71c1c'), btn && (btn.dataset.flash = Date.now() + 10000)));
    }
    const flashing = b => b && Number(b.dataset.flash || 0) > Date.now();

    let checking = false;
    async function check() {
        if (checking || !onOrderStatus()) return;
        checking = true;
        let orders = null;
        try { orders = await fetchOrders(); } catch (e) { log('order check failed', e); }
        finally { checking = false; }
        if (!orders) {                                // page not loading -> maybe logged out
            missingSince = missingSince || Date.now();
            if (!warned && Date.now() - missingSince > 60000) {
                warned = true; if (fillAlertOn()) sendTelegram('⚠ Firstrade Order Status not loading (logged out?). Fill alerts paused.');
            }
            return;
        }
        missingSince = 0; warned = false;
        const seen = seenStore(), stamp = Date.now();
        for (const o of orders) {
            if (!o.status.some(isFill)) continue;      // any order: open, close or stop
            const key = o.id + '|' + o.status.join('/');
            if (seen[key]) continue;
            seen[key] = stamp;
            if (seeded && fillAlertOn()) sendTelegram(message(o));     // first pass only records fills that already existed
        }
        GM_setValue('ftSeenFills', seen);
        if (!seeded) { seeded = true; log('watching', orders.length, 'orders'); }
        lastCheck = etNow().toTimeString().slice(0, 8);
    }

    /* ---------- short-leg bid alert: any sold option whose bid goes above SHORT_BID_ALERT ---------- */
    // ON / OFF button on the Home Positions card (all tabs, stays until you click again). Default ON.
    const shortBidOn = () => !GM_getValue('ftShortBidOff', false);
    function toggleShortBid(btn) {
        if (!GM_getValue('tgToken', '') || !GM_getValue('tgChat', '')) {
            if (askTelegram()) sendTelegram('🔔 Firstrade fill alerts connected');
            return;
        }
        const on = !shortBidOn();
        GM_setValue('ftShortBidOff', !on);
        const lbl = on ? '⚠️ Bid alert ON' : '🔕 Bid alert OFF';
        const flash = (txt, col) => { btn.dataset.flash = Date.now() + 4000; btn.textContent = txt; btn.style.color = col; };
        flash(lbl + ' · sending…', '#1565c0');
        sendTelegram(`${on ? '⚠️' : '🔕'} Short-leg bid alert (> ${SHORT_BID_ALERT.toFixed(2)}) ${on ? 'ON' : 'OFF'} · ${etNow().toTimeString().slice(0, 8)} ET`,
            (ok, why) => ok ? flash(lbl + ' · ✓ Telegram sent', '#2e7d32') : (flash('✖ ' + why, '#b71c1c'), btn.dataset.flash = Date.now() + 10000));
    }
    let bidBusy = false;
    async function checkShortBids() {
        if (bidBusy || !shortBidOn()) return; bidBusy = true;
        try {
            const html = await (await fetch('/cgi-bin/acctpositions', { credentials: 'same-origin', cache: 'no-store' })).text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            if (!doc.querySelector('.positions, #option_positiontable, tr.header_total')) return;
            const state = GM_getValue('ftShortBid', {}), day = today();
            for (const p of parsePositions(doc).pos) {
                const qty = parseFloat(String(p.qty).replace(/,/g, '')), bid = parseFloat(p.bid);
                if (!(qty < 0) || isNaN(bid) || !/\d[PC]$/.test(p.sym)) continue;          // sold option legs only
                const key = day + '|' + p.sym, st = state[key] || {};
                if (bid > SHORT_BID_ALERT && Date.now() - (st.last || 0) >= SHORT_BID_REPEAT_S * 1000 - 500) {
                    st.last = Date.now(); state[key] = st; GM_setValue('ftShortBid', state);  // save first: no duplicates from other tabs
                    sendTelegram(`⚠️ SHORT LEG BID ${bid.toFixed(2)} > ${SHORT_BID_ALERT.toFixed(2)}\n${p.sym}  qty ${p.qty}\n` +
                                 `bid ${p.bid} / ask ${p.ask} · last ${p.last} · cost ${p.cost} · P/L ${p.pl}  (${etNow().toTimeString().slice(0, 8)} ET)`);
                }
            }
            for (const k in state) if (!k.startsWith(day + '|')) delete state[k];         // keep only today
            GM_setValue('ftShortBid', state);
        } catch (e) { log('short bid check failed', e); }
        finally { bidBusy = false; }
    }

    /* ---------- short-leg bid update: the bid of every sold option leg, every BID_UPDATE_MIN minutes, sent by the Home page ---------- */
    // ON / OFF button on the Home Positions card (all tabs, stays until you click again). Default ON.
    const bidUpdateOn = () => !GM_getValue('ftBidUpdateOff', false);
    function toggleBidUpdate(btn) {
        if (!GM_getValue('tgToken', '') || !GM_getValue('tgChat', '')) {
            if (askTelegram()) sendTelegram('🔔 Firstrade fill alerts connected');
            return;
        }
        const on = !bidUpdateOn();
        GM_setValue('ftBidUpdateOff', !on);
        const lbl = `${on ? '🕔' : '🔕'} ${BID_UPDATE_MIN} min bids ${on ? 'ON' : 'OFF'}`;
        const flash = (txt, col) => { btn.dataset.flash = Date.now() + 4000; btn.textContent = txt; btn.style.color = col; };
        flash(lbl + ' · sending…', '#1565c0');
        sendTelegram(`${on ? '🕔' : '🔕'} Short-leg bids every ${BID_UPDATE_MIN} min ${on ? 'ON' : 'OFF'} · ${nowET()} ET`,
            (ok, why) => ok ? flash(lbl + ' · ✓ Telegram sent', '#2e7d32') : (flash('✖ ' + why, '#b71c1c'), btn.dataset.flash = Date.now() + 10000));
    }
    // null = no sold option legs. The expiry is shown only when it is not today.
    function shortBidsText(pos) {
        const d = etNow(), mdy = String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0') + '/' + d.getFullYear();
        const legs = pos.filter(p => parseFloat(String(p.qty).replace(/,/g, '')) < 0 && /\d[PC]$/.test(p.sym));
        if (!legs.length) return null;
        return `🕔 Short leg bids ${nowET().slice(0, 5)} ET\n` + legs.map(p => {
            const exp = (p.raw.match(/\d\d\/\d\d\/\d{4}/) || [])[0];
            return `${p.sym}${exp && exp !== mdy ? ' ' + exp.slice(0, 5) : ''}  bid ${p.bid || 'n/a'}  qty ${p.qty}`;
        }).join('\n');
    }
    let updBusy = false, updRetryAt = 0;
    async function sendBidUpdate() {
        if (updBusy || !onHome() || !bidUpdateOn() || !marketTime() || Date.now() < updRetryAt) return;
        const slot = Math.floor(Date.now() / (BID_UPDATE_MIN * 60000)), prev = GM_getValue('ftBidUpdateSlot', 0);
        if (prev === slot) return;                    // this 5-minute slot is done (here or in another Home tab)
        updBusy = true;
        GM_setValue('ftBidUpdateSlot', slot);         // claim it first: no duplicates from other tabs
        const retry = why => { log('bid update failed, trying again in 30 s:', why); GM_setValue('ftBidUpdateSlot', prev); updRetryAt = Date.now() + 30000; };
        try {
            const html = await (await fetch('/cgi-bin/acctpositions', { credentials: 'same-origin', cache: 'no-store' })).text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            if (!doc.querySelector('.positions, #option_positiontable, tr.header_total')) return retry('Positions not loaded (logged out?)');
            const text = shortBidsText(parsePositions(doc).pos);
            if (text) sendTelegram(text, (ok, why) => { if (!ok) retry(why); });
        } catch (e) { retry(e); }
        finally { updBusy = false; }
    }
    setInterval(sendBidUpdate, 1000);

    function marketTime() {
        const et = etNow(), hm = et.getHours() * 100 + et.getMinutes(), wd = et.getDay();
        return wd >= 1 && wd <= 5 && hm >= ACTIVE_FROM && hm <= ACTIVE_TO;
    }
    function tick() { if (marketTime()) { check(); checkShortBids(); } }

    /* ---------- Telegram ON / OFF button inside the Order Status card on the Home page (FT Home All panel).
       Nothing is shown on the Order Status page itself. ---------- */
    function renderCardBtn() {
        const hd = document.querySelector('#fth-box-orders .fth-hd');
        if (!hd) return;
        let b = document.getElementById('fth-tg');
        if (!b) {
            b = document.createElement('button');
            b.type = 'button'; b.id = 'fth-tg';
            Object.assign(b.style, { marginLeft: '8px', height: '16px', padding: '0 7px', borderRadius: '3px', cursor: 'pointer',
                font: '700 11px/14px sans-serif', verticalAlign: '1px', border: '1px solid' });
            b.title = 'Telegram fill alerts (all orders) on or off.';
            b.onclick = e => { e.stopPropagation(); toggleFillAlert(b); };
            hd.appendChild(b);
        }
        const on = fillAlertOn();
        Object.assign(b.style, on ? { background: '#e8f5e9', borderColor: '#2e7d32' } : { background: '#fff', borderColor: '#90a4ae' });
        if (flashing(b)) return;
        b.textContent = on ? '🔔 Telegram ON' : '🔕 Telegram OFF';
        b.style.color = on ? '#2e7d32' : '#78909c';
    }
    // short-leg bid alert ON / OFF button in the Positions card title bar on Home
    function renderBidBtn() {
        const hd = document.querySelector('#fth-box-pos .fth-hd');
        if (!hd) return;
        let b = document.getElementById('fth-sbid');
        if (!b) {
            b = document.createElement('button');
            b.type = 'button'; b.id = 'fth-sbid';
            Object.assign(b.style, { marginLeft: '8px', height: '16px', padding: '0 7px', borderRadius: '3px', cursor: 'pointer',
                font: '700 11px/14px sans-serif', verticalAlign: '1px', border: '1px solid' });
            b.title = `Telegram message when a sold (short) leg's bid goes above ${SHORT_BID_ALERT.toFixed(2)}, repeated every ${SHORT_BID_REPEAT_S} s while it stays above. Click to turn on / off.`;
            b.onclick = e => { e.stopPropagation(); toggleShortBid(b); };
            hd.appendChild(b);
        }
        const on = shortBidOn();
        Object.assign(b.style, on ? { background: '#fff3e0', borderColor: '#e65100' } : { background: '#fff', borderColor: '#90a4ae' });
        if (flashing(b)) return;
        b.textContent = on ? `⚠️ Bid > ${SHORT_BID_ALERT.toFixed(2)} alert ON` : `🔕 Bid > ${SHORT_BID_ALERT.toFixed(2)} alert OFF`;
        b.style.color = on ? '#e65100' : '#78909c';
    }
    // 5-minute bid update ON / OFF button, next to it
    function renderUpdateBtn() {
        const hd = document.querySelector('#fth-box-pos .fth-hd');
        if (!hd) return;
        let b = document.getElementById('fth-bidupd');
        if (!b) {
            b = document.createElement('button');
            b.type = 'button'; b.id = 'fth-bidupd';
            Object.assign(b.style, { marginLeft: '8px', height: '16px', padding: '0 7px', borderRadius: '3px', cursor: 'pointer',
                font: '700 11px/14px sans-serif', verticalAlign: '1px', border: '1px solid' });
            b.title = `Telegram message with the bid of every sold (short) leg, every ${BID_UPDATE_MIN} minutes while this Home page is open. Click to turn on / off.`;
            b.onclick = e => { e.stopPropagation(); toggleBidUpdate(b); };
            hd.appendChild(b);
        }
        const on = bidUpdateOn();
        Object.assign(b.style, on ? { background: '#e8f5e9', borderColor: '#2e7d32' } : { background: '#fff', borderColor: '#90a4ae' });
        if (flashing(b)) return;
        b.textContent = `${on ? '🕔' : '🔕'} ${BID_UPDATE_MIN} min bids ${on ? 'ON' : 'OFF'}`;
        b.style.color = on ? '#2e7d32' : '#78909c';
    }
    setInterval(renderCardBtn, 1000);   // panel is built later; other tabs may switch it
    setInterval(renderBidBtn, 1000);
    setInterval(renderUpdateBtn, 1000);

    function toggle() {
        clearInterval(timer); timer = null;
        if (onOrderStatus()) {
            seeded = false; check();                   // first read only records the fills already there
            timer = setInterval(tick, CHECK_MS);
        }
    }
    window.addEventListener('hashchange', toggle);
    toggle();

})();

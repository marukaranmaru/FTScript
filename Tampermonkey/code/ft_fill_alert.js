(function () {
    if (window.top !== window) return;   // not inside the hidden order frame (FT Spread Order's background fill)
    /* ================= SETTINGS ================= */
    const CHECK_MS = 5000;          // how often to refresh Order Status and look for new fills
    const ACTIVE_FROM = 925;        // only poll between 9:25 and 16:30 ET, Mon-Fri
    const ACTIVE_TO = 1630;
    const SHORT_BID_ALERT = 0.50;   // Telegram when a SOLD leg's bid goes above this
    const SHORT_BID_REPEAT_S = 10;  // ...and repeats every 10 s for as long as the bid stays above it
    /* ============================================ */

    const log = (...a) => console.log('FT Fill Alert:', ...a);
    const onOrderStatus = () => location.hash.includes('orderstatus');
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
    function sendTelegram(text) {
        const tok = GM_getValue('tgToken', ''), chat = GM_getValue('tgChat', '');
        if (!tok || !chat) { log('Telegram not set — use Tampermonkey menu "Set Telegram bot"'); return; }
        GM_xmlhttpRequest({
            method: 'POST',
            url: 'https://api.telegram.org/bot' + tok + '/sendMessage',
            headers: { 'Content-Type': 'application/json' },
            data: JSON.stringify({ chat_id: chat, text: text.length > 4000 ? text.slice(0, 3990) + '\n…' : text }),
            onload: r => r.status === 200 ? log('sent', text) : log('Telegram error', r.status, r.responseText),
            onerror: e => log('Telegram network error', e)
        });
    }
    GM_registerMenuCommand('Set Telegram bot', () => { if (askTelegram()) { sendTelegram('🔔 Firstrade fill alerts connected'); render('ready'); } });
    GM_registerMenuCommand('Send test Telegram message', () => sendTelegram('🔔 Test from FT Fill Alert'));

    /* ---------- read the Order Status table ---------- */
    const lines = td => td ? td.innerHTML.split(/<br\s*\/?>/i)
        .map(h => h.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim()) : [];
    // "SPXW 12/04/2026 7355.00 Call" -> "SPXW 7355C"
    const shortSym = s => { const m = s.match(/^(\S+)\s+\S+\s+([\d.]+)\s+(Call|Put)/i);
        return m ? `${m[1]} ${parseFloat(m[2])}${m[3][0].toUpperCase()}` : s; };
    const isFill = t => /\b(bought|sold|filled|partial)/i.test(t);
    // automatic fill alerts go out ONLY for stop-loss orders (Stop / Stop Limit) or closing orders (Buy/Sell to Close)
    const isStopOrClose = o => /stop/i.test(o.type) ||
        o.tx.some(t => /close|\bBTC\b|\bSTC\b/i.test(t));

    function readOrders() {
        const rows = document.querySelectorAll('#order_status tbody tr[id]');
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
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const nowET = () => etNow().toTimeString().slice(0, 8);
    let lastCheck = '';

    async function freshOrders() {                      // refresh Order Status, then read it
        const r = document.querySelector('a.but_refresh');
        if (r) { r.click(); await sleep(2500); }
        if (!document.querySelector('#order_status')) throw new Error('Order Status not loaded (logged out?)');
        return readOrders();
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

    let timer = null, badge = null, seeded = false, missingSince = 0, warned = false;
    // Order Status button: automatic Telegram fill alerts ON / OFF (all tabs, stays until you click again).
    // While OFF, fills are still recorded as seen, so turning it back ON does not send old fills.
    const fillAlertOn = () => !GM_getValue('ftFillAlertOff', false);
    // both ON / OFF buttons use this; a Telegram message confirms every switch (the OFF one too)
    function toggleFillAlert() {
        const on = !fillAlertOn();
        GM_setValue('ftFillAlertOff', !on);
        sendTelegram(on ? `🔔 Telegram fill alerts ON (stop / close orders) · ${etNow().toTimeString().slice(0, 8)} ET`
                        : `🔕 Telegram fill alerts OFF · ${etNow().toTimeString().slice(0, 8)} ET`);
    }

    function check() {
        if (!onOrderStatus()) return;
        const table = document.querySelector('#order_status');
        if (!table) {                                 // page not loading -> maybe logged out
            missingSince = missingSince || Date.now();
            if (!warned && Date.now() - missingSince > 60000) {
                warned = true; if (fillAlertOn()) sendTelegram('⚠ Firstrade Order Status not loading (logged out?). Fill alerts paused.');
            }
            return;
        }
        missingSince = 0; warned = false;
        const seen = seenStore(), orders = readOrders(), stamp = Date.now();
        for (const o of orders) {
            if (!o.status.some(isFill) || !isStopOrClose(o)) continue;
            const key = o.id + '|' + o.status.join('/');
            if (seen[key]) continue;
            seen[key] = stamp;
            if (seeded && fillAlertOn()) sendTelegram(message(o));     // first pass only records fills that already existed
        }
        GM_setValue('ftSeenFills', seen);
        if (!seeded) { seeded = true; log('watching', orders.length, 'orders'); }
        lastCheck = etNow().toTimeString().slice(0, 8);
        render('last check ' + lastCheck);
    }

    /* ---------- short-leg bid alert: any sold option whose bid goes above SHORT_BID_ALERT ---------- */
    let bidBusy = false;
    const bidAlertOn = () => GM_getValue('ftShortBidOff', '') !== today();      // OFF only for the day you switched it off
    async function checkShortBids() {
        if (bidBusy || !bidAlertOn()) return; bidBusy = true;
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

    function tick() {
        const et = etNow(), hm = et.getHours() * 100 + et.getMinutes(), wd = et.getDay();
        check();                                       // read the result of the previous refresh
        if (wd >= 1 && wd <= 5 && hm >= ACTIVE_FROM && hm <= ACTIVE_TO) {
            const r = document.querySelector('#maincontent a.but_refresh, a.but_refresh');
            if (r) r.click();
            checkShortBids();
        } else render('market closed – not polling');
    }

    function render(txt) {
        if (!badge) {
            badge = document.createElement('div');
            Object.assign(badge.style, { position: 'fixed', left: '16px', bottom: '60px', zIndex: 99999,
                background: '#1565c0', color: '#fff', padding: '6px 10px', borderRadius: '6px',
                font: '600 12px sans-serif', boxShadow: '0 2px 6px rgba(0,0,0,.3)' });
            badge.style.cursor = 'pointer';
            badge.title = 'Click to set / change Telegram bot token and chat ID';
            badge.onclick = () => { if (askTelegram()) { sendTelegram('🔔 Firstrade fill alerts connected'); render('ready'); } };
            document.body.appendChild(badge);
        }
        const ok = GM_getValue('tgToken', '') && GM_getValue('tgChat', '');
        const on = fillAlertOn();
        badge.textContent = !ok ? '🔕 Telegram not set – CLICK HERE to set it'
            : (on ? '🔔 Telegram stop / close fill alerts ON · ' : '🔕 Telegram fill alerts OFF · ') + txt;
        badge.style.background = !ok ? '#b71c1c' : on ? '#1565c0' : '#757575';
        badge.style.display = onOrderStatus() ? 'block' : 'none';
        renderFillBtn();
    }

    /* ---------- Order Status page: button to switch Telegram fill alerts on / off ---------- */
    let fillBtn = null;
    function renderFillBtn() {
        if (!fillBtn) {
            fillBtn = document.createElement('button');
            Object.assign(fillBtn.style, { position: 'fixed', left: '16px', bottom: '98px', zIndex: 99999,
                padding: '8px 12px', border: 'none', borderRadius: '6px', color: '#fff',
                font: '600 13px sans-serif', cursor: 'pointer', boxShadow: '0 2px 6px rgba(0,0,0,.3)' });
            fillBtn.title = 'Turn automatic Telegram fill alerts (stop / close orders) on or off. ' +
                            'Stays as set, in every tab, until you click again. /commands still reply.';
            fillBtn.onclick = () => { toggleFillAlert(); render(lastCheck ? 'last check ' + lastCheck : 'ready'); };
            document.body.appendChild(fillBtn);
        }
        const on = fillAlertOn();
        fillBtn.textContent = on ? '🔔 Telegram ON' : '🔕 Telegram OFF';
        fillBtn.style.background = on ? '#2e7d32' : '#757575';
        fillBtn.style.display = onOrderStatus() ? 'block' : 'none';
    }
    window.addEventListener('hashchange', renderFillBtn);

    /* ---------- same Telegram ON / OFF button inside the Order Status card on the Home page (FT Home All panel) ---------- */
    function renderCardBtn() {
        const hd = document.querySelector('#fth-box-orders .fth-hd');
        if (!hd) return;
        let b = document.getElementById('fth-tg');
        if (!b) {
            b = document.createElement('button');
            b.type = 'button'; b.id = 'fth-tg';
            Object.assign(b.style, { marginLeft: '8px', height: '16px', padding: '0 7px', borderRadius: '3px', cursor: 'pointer',
                font: '700 11px/14px sans-serif', verticalAlign: '1px', border: '1px solid' });
            b.title = 'Telegram fill alerts (stop / close orders) on or off. Same switch as the button on the Order Status page.';
            b.onclick = e => { e.stopPropagation(); toggleFillAlert(); renderCardBtn(); if (badge) render(lastCheck ? 'last check ' + lastCheck : 'ready'); };
            hd.appendChild(b);
        }
        const on = fillAlertOn();
        b.textContent = on ? '🔔 Telegram ON' : '🔕 Telegram OFF';
        Object.assign(b.style, on ? { background: '#e8f5e9', color: '#2e7d32', borderColor: '#2e7d32' }
                                  : { background: '#fff', color: '#78909c', borderColor: '#90a4ae' });
    }
    setInterval(() => { renderCardBtn(); if (fillBtn && onOrderStatus()) renderFillBtn(); }, 1000);   // panel is built later; other tabs may switch it

    /* ---------- Positions page: button to switch the short-leg bid alert on / off ---------- */
    let bidBtn = null;
    const onPositions = () => location.hash.includes('acctpositions');
    function renderBidBtn() {
        if (!bidBtn) {
            bidBtn = document.createElement('button');
            Object.assign(bidBtn.style, { position: 'fixed', left: '16px', bottom: '60px', zIndex: 99999,
                padding: '8px 12px', border: 'none', borderRadius: '6px', color: '#fff',
                font: '600 13px sans-serif', cursor: 'pointer', boxShadow: '0 2px 6px rgba(0,0,0,.3)' });
            bidBtn.title = 'Telegram alert every ' + SHORT_BID_REPEAT_S + 's while a sold leg\'s bid is above ' + SHORT_BID_ALERT.toFixed(2) +
                           '. Turning it OFF lasts until you turn it back on or until tomorrow.';
            bidBtn.onclick = () => { GM_setValue('ftShortBidOff', bidAlertOn() ? today() : ''); renderBidBtn(); };
            document.body.appendChild(bidBtn);
        }
        const on = bidAlertOn();
        bidBtn.textContent = on ? `🔔 Short-bid alert ON (> ${SHORT_BID_ALERT.toFixed(2)})` : '🔕 Short-bid alert OFF';
        bidBtn.style.background = on ? '#e65100' : '#757575';
        bidBtn.style.display = onPositions() ? 'block' : 'none';
    }
    window.addEventListener('hashchange', renderBidBtn);

    /* ---------- Positions page: text block with the current positions (read from this page, every second) ---------- */
    let posBox = null;
    function renderPosBox() {
        if (!onPositions()) { if (posBox) posBox.style.display = 'none'; return; }
        if (!posBox) {
            posBox = document.createElement('div');
            Object.assign(posBox.style, { position: 'fixed', left: '16px', bottom: '104px', zIndex: 99999, background: '#fff',
                border: '2px solid #1565c0', borderRadius: '8px', padding: '8px 12px', width: '420px', boxSizing: 'border-box',
                font: '12px Consolas, Menlo, monospace', color: '#222', boxShadow: '0 2px 10px rgba(0,0,0,.3)',
                whiteSpace: 'pre', maxHeight: '45vh', overflowY: 'auto' });
            document.body.appendChild(posBox);
            // the box is redrawn every second, so listen on the box itself
            posBox.addEventListener('click', e => {
                const b = e.target.closest('.ft-legf'); if (!b) return;
                // handed to FT Spread Order, which fills the order page in a hidden frame:
                // this page stays on Positions; the result shows under the box
                const send = b.dataset.send === '1';
                if (document.getElementById('ft-bgorder') && /Filling|Placing/.test(localStorage.getItem('ftoLegResult') || '')) return;   // one at a time
                localStorage.setItem('ftoFillLeg', JSON.stringify({ raw: b.dataset.sym, qty: Number(b.dataset.qty), send, ts: Date.now() }));
                localStorage.setItem('ftoLegResult', JSON.stringify({ kind: 'info', msg: (send ? 'Placing' : 'Filling') + ' the order in the background…', ts: Date.now() }));
                let fr = document.getElementById('ft-bgorder');
                if (fr) fr.remove();                                  // fresh frame for every request
                fr = document.createElement('iframe');
                fr.id = 'ft-bgorder';
                fr.src = '/cgi-bin/main#/cgi-bin/option_order';
                Object.assign(fr.style, { position: 'fixed', width: '1200px', height: '900px', left: '-3000px', top: '0', border: '0', visibility: 'hidden' });
                document.body.appendChild(fr);
                renderPosBox();
            });
        }
        posBox.style.display = 'block';
        const { pos, totals } = parsePositions(document);
        const esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
        const plCol = v => /^\+/.test(v) ? '#1b5e20' : /^-/.test(v) ? '#b71c1c' : '#222';
        const pad = (t, n) => esc(String(t).padEnd(n));
        let html = `<div style="font:700 13px sans-serif;color:#1565c0;margin-bottom:4px">Positions · ${etNow().toTimeString().slice(0, 8)} ET</div>`;
        if (!pos.length) html += 'No open positions.';
        else {
            html += `<span style="color:#777">${pad('Symbol', 12)}${pad('Qty', 5)}${pad('Cost', 6)}${pad('Bid', 6)}${pad('Ask', 6)}P/L</span>\n`;
            for (const p of pos)
                html += `${pad(p.sym, 12)}<b style="color:${Number(p.qty) < 0 ? '#b71c1c' : '#1b5e20'}">${pad(p.qty, 5)}</b>` +
                        `${pad(p.cost, 6)}${pad(p.bid, 6)}${pad(p.ask, 6)}<b style="color:${plCol(p.pl)}">${esc(p.pl)}</b>` +
                        // F on a sold (negative) option leg: open the order page with its Buy Close stop filled in
                        (Number(p.qty) < 0 && /^\S+\s+\d\d\/\d\d\/\d{4}\s+[\d.]+\s+(Call|Put)/i.test(p.raw || '')
                            ? ` <button class="ft-legf" data-sym="${esc(p.raw)}" data-qty="${-Number(p.qty)}" title="F: fill a Buy Close stop for this leg in the background (not sent)" ` +
                              `style="font:700 11px sans-serif;padding:0 6px;line-height:16px;border:1px solid #b71c1c;border-radius:3px;background:#fff;color:#b71c1c;cursor:pointer">F</button>` +
                              `<button class="ft-legf" data-send="1" data-sym="${esc(p.raw)}" data-qty="${-Number(p.qty)}" title="P: fill AND SEND a Buy Close stop for this leg, in the background" ` +
                              `style="margin-left:3px;font:700 11px sans-serif;padding:0 6px;line-height:16px;border:0;border-radius:3px;background:#7f0000;color:#fff;cursor:pointer">P</button>`
                            : '') + '\n';
            for (const t of totals)
                html += `\n<b>${esc(t.name)}</b>  P/L <b style="color:${plCol(t.pl)}">${esc(t.pl)}</b> · day ${esc(t.day)} · MV ${esc(t.mv)}`;
        }
        // last background order result (F on a sold leg)
        try {
            const r = JSON.parse(localStorage.getItem('ftoLegResult') || 'null');
            // close the hidden order frame a minute after it finished (it keeps loading quotes while open)
            const fr = document.getElementById('ft-bgorder');
            if (fr && r && /ok|err/.test(r.kind) && Date.now() - r.ts > 60000) fr.remove();
            if (r && Date.now() - r.ts < 10 * 60 * 1000) {
                const col = { ok: '#1b5e20', err: '#b71c1c', warn: '#e65100' }[r.kind] || '#1565c0';
                html += `\n<div style="white-space:pre-line;border-top:1px solid #cfd8dc;margin-top:6px;padding-top:5px;font:600 12px sans-serif;color:${col}">${esc(r.msg)}</div>`;
            }
        } catch (e) {}
        posBox.innerHTML = html;
    }
    window.addEventListener('hashchange', renderPosBox);
    setInterval(renderPosBox, 1000);
    setTimeout(renderBidBtn, 1000);
    setInterval(() => { if (bidBtn && onPositions()) renderBidBtn(); }, 3000);   // reflect changes made in other tabs

    function toggle() {
        clearInterval(timer); timer = null;
        if (onOrderStatus()) {
            seeded = false; render('starting…'); setTimeout(check, 1500);
            timer = setInterval(tick, CHECK_MS);
        } else if (badge) badge.style.display = 'none';
    }
    window.addEventListener('hashchange', toggle);
    toggle();

})();

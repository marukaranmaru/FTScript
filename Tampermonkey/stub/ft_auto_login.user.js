// ==UserScript==
// @name         FT Auto Login
// @version      0.0
// @description  One-click Firstrade login, tab layout, auto-refresh on Positions / Order Status, CNBC S&P 500 1D chart + day High / Low
// @match        https://invest.firstrade.com/cgi-bin/login*
// @match        https://invest.firstrade.com/cgi-bin/main*
// @match        https://www.cnbc.com/quotes/.SPX*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_openInTab
// @grant        GM_registerMenuCommand
// @grant        GM_getTab
// @grant        GM_saveTab
// @grant        GM_xmlhttpRequest
// @connect      quote.cnbc.com
// @run-at       document-idle
// @require      https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/code/ft_auto_login.js?v=0.0.1
// @updateURL    https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_auto_login.user.js
// @downloadURL  https://raw.githubusercontent.com/marukaranmaru/FTScript/master/Tampermonkey/stub/ft_auto_login.user.js
// ==/UserScript==

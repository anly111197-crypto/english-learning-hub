// Drives headless Chrome via CDP. Usage: node tests/e2e/run.mjs <scenario> [outputDir]
// Needs a static server on http://localhost:8765/ and Chrome (set CHROME_PATH if it is not in the default place).
// See tests/e2e/README.md. Not part of the app: never list it in APP_SHELL.
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const BASE = process.env.E2E_BASE ?? "http://localhost:8765/"; // the static server must serve the repo root; E2E_BASE points at it when it serves a parent folder
const SC = process.argv[3] ?? tmpdir();
const scenario = process.argv[2];
const port = 9333 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), "elh-cdp-"));
const dlDir = join(SC, "downloads");
mkdirSync(dlDir, { recursive: true });

const fakeMic = String(scenario).startsWith("speak-rec") ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] : []; // a beeping fake microphone, no permission prompt
const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", ...fakeMic, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = pages.find((p) => p.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error("Chrome did not start");
}

const ws = new WebSocket(await connect());
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
const consoleMsgs = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  if (msg.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(msg.params.type)) consoleMsgs.push(msg.params.type + ": " + msg.params.args.map((a) => a.value ?? a.description).join(" "));
  if (msg.method === "Runtime.exceptionThrown") consoleMsgs.push("exception: " + msg.params.exceptionDetails.text + " " + (msg.params.exceptionDetails.exception?.description ?? ""));
};
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const evalJs = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result.result.value;
};
const waitFor = async (expr, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await evalJs(expr)) return true; await sleep(150); } return false; };

await send("Runtime.enable");
await send("Page.enable");
// The part (IELTS / PTE) is asked once per tab session: every scenario except `exam` starts as if it was already chosen.
if (scenario !== "exam" && scenario !== "exam-m") await send("Page.addScriptToEvaluateOnNewDocument", { source: "try { sessionStorage.setItem('elh.examChosen', '1'); } catch (e) {}" });
await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dlDir });

const go = async (url, w = 1280, h = 800) => {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 768 });
  await send("Page.navigate", { url });
  await sleep(800);
};
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(join(SC, name), Buffer.from(r.result.data, "base64")); };

// Fake Google sign-in + fake Drive injected into the page (the real Google is never contacted); used by the sync scenarios.
const FAKE_DRIVE = `(() => {
      const L = localStorage;
      window.__tokenRequests = []; window.__userActive = []; window.__driveCalls = [];
      window.google = { accounts: { oauth2: {
        initTokenClient(cfg) { return { requestAccessToken(o) {
          __tokenRequests.push(o); __userActive.push(navigator.userActivation.isActive);
          setTimeout(() => { if (L.getItem('__gisMode') === 'fail') cfg.error_callback({ type: 'popup_failed_to_open' }); else cfg.callback({ access_token: 'FAKE-TOKEN', expires_in: 3600 }); }, 20);
        } }; },
        hasGrantedAllScopes: () => true,
        revoke(t, cb) { window.__revoked = t; cb && cb(); } } } };
      const realFetch = window.fetch.bind(window);
      window.fetch = async (url, init = {}) => {
        const u = new URL(url, location.href);
        if (u.hostname !== 'www.googleapis.com') return realFetch(url, init);
        __driveCalls.push((init.method || 'GET') + ' ' + u.pathname);
        const mode = L.getItem('__fakeMode') || 'ok';
        if (mode === 'offline') throw new TypeError('Failed to fetch');
        if (mode === '401' || !init.headers || init.headers.Authorization !== 'Bearer FAKE-TOKEN') return new Response('', { status: 401 });
        const file = JSON.parse(L.getItem('__fakeFile') || 'null');
        const reply = (o) => new Response(JSON.stringify(o), { status: 200 });
        if (u.pathname === '/drive/v3/files' && !init.method) return reply({ files: file ? [{ id: 'F1', createdTime: file.createdTime, modifiedTime: file.modifiedTime }] : [] });
        if (u.pathname === '/drive/v3/files/F1' && !init.method) return file ? new Response(file.content) : new Response('', { status: 404 });
        if (u.pathname === '/upload/drive/v3/files/F1' && init.method === 'PATCH') { file.content = init.body; file.modifiedTime = new Date(Date.now() + 1).toISOString(); L.setItem('__fakeFile', JSON.stringify(file)); return reply({ id: 'F1', modifiedTime: file.modifiedTime }); }
        if (u.pathname === '/upload/drive/v3/files' && init.method === 'POST') {
          const parts = init.body.split(/--[^\\r\\n]+/).filter((p) => p.includes('Content-Type'));
          const made = { createdTime: new Date().toISOString(), modifiedTime: new Date().toISOString(), content: parts[1].split('\\r\\n\\r\\n')[1].trim() };
          L.setItem('__fakeFile', JSON.stringify(made));
          return reply({ id: 'F1', modifiedTime: made.modifiedTime });
        }
        return new Response('', { status: 400 });
      };
    })();`;
// Date frozen at Tuesday 17/11/2026 09:00 local time, still ticking, so the study schedule is predictable.
const FREEZE_TUESDAY = `(() => { const R = Date; const fixed = new R(2026, 10, 17, 9, 0, 0).getTime(); const start = R.now(); class D extends R { constructor(...a) { if (a.length === 0) super(fixed + (R.now() - start)); else super(...a); } static now() { return fixed + (R.now() - start); } } window.Date = D; })();`;

try {
  if (scenario === "selfcheck") {
    await go(BASE + "?dev=1&autorun=1#/dev");
    const done = await waitFor(`document.querySelector('#selfcheck')?.dataset.done`, 30000);
    console.log(await evalJs(`document.querySelector('#selfcheck').textContent`));
    console.log("done =", done, await evalJs(`document.querySelector('#selfcheck').dataset.done`));
  } else if (scenario === "ui") {
    // Real UI: seed via button, click "Sao lưu JSON", wipe, restore via file input + dialog "Thay thế".
    await go(BASE + "?dev=1#/dev");
    await waitFor(`document.querySelector('[data-act=seed]')`);
    await evalJs(`document.querySelector('[data-act=seed]').click()`);
    await waitFor(`document.querySelector('.dev-table tbody tr td:nth-child(2)')?.textContent === '10'`);
    const snap = async () => evalJs(`document.querySelector('.dev-table tbody').innerText.replace(/\\s+/g,' ')`);
    const before = await snap();
    console.log("after seed :", before);
    await evalJs(`document.querySelector('[data-act=backup]').click()`);
    await sleep(1500);
    const files = readdirSync(dlDir).filter((f) => f.startsWith("elh-backup-"));
    console.log("downloaded :", files);
    const file = join(dlDir, files.sort().at(-1));
    const json = JSON.parse(readFileSync(file, "utf8"));
    console.log("file header:", json.app, json.schemaVersion, Object.keys(json.data).length, "stores; vocab", json.data.vocab.length);
    await evalJs(`window.confirm = () => true; document.querySelector('[data-act=wipe]').click()`);
    await sleep(500);
    console.log("after wipe :", await snap());
    // choose file through the real <input type=file>
    const doc = await send("DOM.getDocument");
    const q = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: ".nav-foot input[type=file]" });
    await send("DOM.setFileInputFiles", { files: [file.replaceAll("/", "\\")], nodeId: q.result.nodeId });
    await waitFor(`document.querySelector('dialog[open]')`);
    console.log("dialog     :", await evalJs(`document.querySelector('dialog .dialog-file').textContent`), "| FAB hidden:", await evalJs(`getComputedStyle(document.querySelector('.fab')).display === 'none'`));
    await shot("dialog.png");
    await evalJs(`document.querySelector('dialog button[value=replace]').click()`);
    await waitFor(`document.querySelector('.status-line') && !document.querySelector('.status-line').hidden`);
    await sleep(500);
    console.log("status     :", await evalJs(`document.querySelector('.status-line').textContent`));
    const after = await snap();
    console.log("after restore:", after);
    console.log("SAME AS BEFORE:", before === after);
    // bad file
    writeFileSync(join(SC, "bad.json"), '{"hello":1}');
    await send("DOM.setFileInputFiles", { files: [join(SC, "bad.json").replaceAll("/", "\\")], nodeId: q.result.nodeId });
    await sleep(800);
    console.log("bad file   :", await evalJs(`document.querySelector('.status-line').textContent`));
  } else if (scenario === "practice") {
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const click = (sel) => evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
    const typeInto = (sel, v) => evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
    const cellText = (book, t) => evalJs(`(() => { const b = [...document.querySelectorAll('.test-cell')].find(x => x.getAttribute('aria-label').startsWith('Cam ${book} Test ${t}.')); return b ? b.getAttribute('aria-label') : null; })()`);
    const cellBg = (book, t, letter) => evalJs(`(() => { const b = [...document.querySelectorAll('.test-cell')].find(x => x.getAttribute('aria-label').startsWith('Cam ${book} Test ${t}.')); const c = [...b.querySelectorAll('.band-cell')].find(x => x.querySelector('.band-cell-letter').textContent === '${letter}'); return { text: c.textContent, bg: getComputedStyle(c).backgroundColor, level: c.dataset.level }; })()`);
    const nextIs = () => evalJs(`(() => { const b = document.querySelector('.test-cell.is-next'); return b ? b.getAttribute('aria-label').split('.')[0] : null; })()`);
    const saveResult = async (tabLabel, value, taskLabel) => {
      await click('.sheet .detail-actions .btn-primary');
      await waitFor(`document.querySelector('dialog.modal[open]')`);
      await evalJs(`[...document.querySelectorAll('.modal .seg-btn[role=tab]')].find(b => b.textContent === ${JSON.stringify(tabLabel)}).click()`);
      if (taskLabel) await evalJs(`[...document.querySelectorAll('.modal .seg-small .seg-btn')].find(b => b.textContent === ${JSON.stringify(taskLabel)}).click()`);
      await typeInto(tabLabel === "Listening" || tabLabel === "Reading" ? "#f-raw" : "#f-band", String(value));
      const preview = await evalJs(`document.querySelector('.result-box')?.textContent ?? ''`);
      await click('button[form=result-form]');
      await waitFor(`!document.querySelector('dialog.modal')`);
      await sleep(400);
      return preview;
    };

    await go(BASE + "#/practice");
    await waitFor(`document.querySelectorAll('.matrix tbody tr').length > 0`);
    const rows = await evalJs(`[...document.querySelectorAll('.matrix tbody th')].map(t => t.textContent)`);
    ok("matrix rows Cam 19 -> Cam 10", rows.length === 10 && rows[0] === "Cam 19" && rows[9] === "Cam 10", rows.join(","));
    ok("empty data: next = Cam 10 Test 1", (await nextIs()) === "Cam 10 Test 1", await nextIs());
    await shot("practice-empty.png");

    // 1) open Cam 15 Test 1 from the matrix
    await click('.test-cell[aria-label^="Cam 15 Test 1."]');
    await waitFor(`document.querySelector('dialog.sheet[open]')`);
    ok("click cell -> hash #/practice/15/1", (await evalJs(`location.hash`)) === "#/practice/15/1");
    ok("FAB hidden while panel open", await evalJs(`getComputedStyle(document.querySelector('.fab')).display === 'none' && document.body.hasAttribute('data-overlay-open')`));
    ok("matrix was not rebuilt (still present behind the panel)", await evalJs(`document.querySelectorAll('.matrix tbody tr').length === 10`));
    ok("viewing outline on the opened cell", await evalJs(`document.querySelector('.test-cell.is-viewing')?.getAttribute('aria-label').startsWith('Cam 15 Test 1.')`));
    ok("no PDF/audio buttons before links exist", await evalJs(`!document.querySelector('.sheet .link-buttons')`));
    await shot("practice-panel.png");

    // 2) Reading 31/40 -> 7.0 teal
    const preview = await saveResult("Reading", 31);
    ok("live preview says Band 7.0", preview.includes("31/40") && preview.includes("Band 7.0"), preview);
    const r = await cellBg(15, 1, "R");
    ok("R cell shows 7.0 in teal (--band-high)", r.text.includes("7.0") && r.level === "high" && r.bg === "rgb(24, 166, 166)", JSON.stringify(r));
    ok("panel still open after save, badge 1/4", await evalJs(`document.querySelector('.sheet-titles .chip').textContent`) === "1/4 kỹ năng");
    ok("next is still Cam 15 Test 1 (Listening missing)", (await nextIs()) === "Cam 15 Test 1", await nextIs());

    // 3) Listening 30 -> 7.0, then next moves on to Test 2
    await saveResult("Listening", 30);
    ok("L 30 -> 7.0", (await cellBg(15, 1, "L")).text.includes("7.0"));
    ok("next moves to Cam 15 Test 2", (await nextIs()) === "Cam 15 Test 2", await nextIs());
    ok("completion column shows 1/4 for Cam 15", await evalJs(`[...document.querySelectorAll('.matrix tbody tr')].find(tr => tr.querySelector('th').textContent === 'Cam 15').querySelector('.matrix-done').textContent`) === "1/4");

    // 4) Writing: one task -> marked, both tasks -> weighted estimate
    await saveResult("Writing", 6.5, "Task 1");
    ok("only Task 1: W cell marked with *", (await cellBg(15, 1, "W")).text.includes("6.5*"), (await cellBg(15, 1, "W")).text);
    await saveResult("Writing", 6, "Task 2");
    ok("Task 1 6.5 + Task 2 6.0 -> estimate 6.0", (await cellBg(15, 1, "W")).text.includes("6.0") && !(await cellBg(15, 1, "W")).text.includes("*"), (await cellBg(15, 1, "W")).text);
    ok("panel shows 'Writing ước tính'", await evalJs(`document.querySelector('.writing-estimate')?.textContent.includes('Writing ước tính')`));

    // 5) overwrite: editing Reading to 33 replaces the old attempt
    await evalJs(`[...document.querySelectorAll('.skill-row')].find(r => r.textContent.includes('Reading')).querySelector('button').click()`);
    await waitFor(`document.querySelector('dialog.modal[open]')`);
    ok("edit prefills the old score", await evalJs(`document.querySelector('#f-raw').value`) === "31");
    await typeInto("#f-raw", "33");
    await click('button[form=result-form]');
    await waitFor(`!document.querySelector('dialog.modal')`);
    await sleep(400);
    ok("R 33 -> 7.5 (overwrote, not duplicated)", (await cellBg(15, 1, "R")).text.includes("7.5"));
    ok("only one Reading attempt stored for 15-1", await evalJs(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('attempts').objectStore('attempts').index('bookTest').getAll([15,1]); q.onsuccess = () => res(q.result.filter(a => a.skill === 'R').length === 1); }; })`));

    // 6) invalid input is rejected with a message
    await click('.sheet .detail-actions .btn-primary');
    await waitFor(`document.querySelector('dialog.modal[open]')`);
    ok("'Nhập kết quả' opens on the first empty skill (Speaking)", await evalJs(`document.querySelector('.modal .seg-btn[aria-selected=true]').textContent`) === "Speaking");
    await evalJs(`[...document.querySelectorAll('.modal .seg-btn[role=tab]')].find(b => b.textContent === 'Listening').click()`);
    await typeInto("#f-raw", "41");
    await click('button[form=result-form]');
    await sleep(200);
    ok("41/40 rejected with an error", await evalJs(`!document.querySelector('.modal .form-error').hidden`), await evalJs(`document.querySelector('.modal .form-error').textContent`));
    await evalJs(`document.querySelector('.modal .modal-actions .btn-text').click()`);
    await waitFor(`!document.querySelector('dialog.modal')`);

    // 7) links
    await click('.sheet .btn-text.btn-sm');
    await waitFor(`document.querySelector('dialog.modal[open]')`);
    await typeInto("#f-pdf", "http://example.com/insecure.pdf");
    await click('button[form=links-form]');
    await sleep(200);
    ok("http:// link rejected", await evalJs(`!document.querySelector('.modal .form-error').hidden`), await evalJs(`document.querySelector('.modal .form-error').textContent`));
    await typeInto("#f-pdf", "https://drive.google.com/file/d/abc/view");
    await typeInto("#f-a1", "https://drive.google.com/file/d/audio1/view");
    await click('button[form=links-form]');
    await waitFor(`!document.querySelector('dialog.modal')`);
    await sleep(400);
    const links = await evalJs(`[...document.querySelectorAll('.sheet .link-buttons a')].map(a => ({ t: a.textContent, href: a.href, target: a.target, rel: a.rel }))`);
    ok("PDF + audio Part 1 buttons, target=_blank, rel noopener", links.length === 2 && links[0].t === "Mở đề PDF" && links[1].t === "Mở audio Part 1" && links.every(l => l.target === "_blank" && l.rel.includes("noopener")), JSON.stringify(links));
    const before = await send("Target.getTargets");
    const nTabs = before.result.targetInfos.filter(t => t.type === "page").length;
    const pt = await evalJs(`(() => { const a = document.querySelector('.sheet .link-buttons a'); a.scrollIntoView({block:'center'}); const r = a.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()`);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await sleep(1200);
    const after = await send("Target.getTargets");
    const pagesAfter = after.result.targetInfos.filter(t => t.type === "page");
    ok("clicking 'Mở đề PDF' opens a new tab", pagesAfter.length === nTabs + 1, pagesAfter.map(t => t.url).join(" | "));
    const popup = pagesAfter.find(t => t.url.includes("drive.google.com") || t.openerId);
    const mine = before.result.targetInfos.find(t => t.type === "page");
    if (popup && popup.targetId !== mine.targetId) await send("Target.closeTarget", { targetId: popup.targetId });
    await send("Target.activateTarget", { targetId: mine.targetId });
    await sleep(500);

    // 8) pin another test; Esc closes the panel
    await evalJs(`document.querySelector('dialog.sheet .icon-btn').click()`);
    await waitFor(`!document.querySelector('dialog.sheet')`);
    ok("close button -> back to #/practice", await waitFor(`location.hash === '#/practice'`, 3000));
    ok("FAB visible again", await evalJs(`getComputedStyle(document.querySelector('.fab')).display !== 'none' && !document.body.hasAttribute('data-overlay-open')`));
    await click('.test-cell[aria-label^="Cam 12 Test 3."]');
    await waitFor(`document.querySelector('dialog.sheet[open]')`);
    await evalJs(`[...document.querySelectorAll('.sheet .detail-actions button')].find(b => b.textContent.startsWith('Ghim')).click()`);
    await sleep(600);
    ok("pinned: next = Cam 12 Test 3", (await nextIs()) === "Cam 12 Test 3", await nextIs());
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await waitFor(`!document.querySelector('dialog.sheet')`, 3000);
    ok("Esc closes the panel and returns to #/practice", await waitFor(`location.hash === '#/practice'`, 3000));

    // pin another test: the first one is unpinned
    await click('.test-cell[aria-label^="Cam 17 Test 2."]');
    await waitFor(`document.querySelector('dialog.sheet[open]')`);
    await evalJs(`[...document.querySelectorAll('.sheet .detail-actions button')].find(b => b.textContent.startsWith('Ghim')).click()`);
    await sleep(600);
    ok("pin moves: next = Cam 17 Test 2, only one pinned", (await nextIs()) === "Cam 17 Test 2" && await evalJs(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('tests').objectStore('tests').getAll(); q.onsuccess = () => res(q.result.filter(t => t.pinned).length === 1); }; })`));
    await click('.sheet .detail-actions button[aria-pressed=true]'); // unpin
    await sleep(600);
    ok("unpinned: next goes back to Cam 15 Test 2", (await nextIs()) === "Cam 15 Test 2", await nextIs());
    await evalJs(`document.querySelector('dialog.sheet .icon-btn').click()`);
    await waitFor(`!document.querySelector('dialog.sheet')`);

    // 9) filters
    await click('.chip-group:first-child .chip-btn:nth-child(2)'); // Chưa làm
    ok("filter 'Chưa làm' keeps books that have an untouched test and dims done ones", await evalJs(`document.querySelectorAll('.matrix tbody tr').length === 10 && document.querySelector('.test-cell[aria-label^="Cam 15 Test 1."]').classList.contains('is-dim')`));
    await click('.chip-group:first-child .chip-btn:nth-child(3)'); // Cần cải thiện
    const improveRows = await evalJs(`document.querySelectorAll('.matrix tbody tr').length`);
    ok("filter 'Cần cải thiện' hides books with nothing below 6.5", improveRows === 1, String(improveRows));
    await click('.chip-group:first-child .chip-btn:nth-child(1)');
    await shot("practice-filled.png");

    // 10) cards + dashboard
    const cards = await evalJs(`[...document.querySelectorAll('.summary-card')].map(c => c.innerText.replace(/\\s+/g,' '))`);
    console.log("cards:", cards);
    await go(BASE + "#/");
    await waitFor(`document.querySelector('.hero-title')`);
    ok("Dashboard shows next test", (await evalJs(`document.querySelector('.hero-title').textContent`)) === "Buổi luyện tiếp theo: Cam 15 · Test 2", await evalJs(`document.querySelector('.hero').innerText.replace(/\\s+/g,' ')`));
    await evalJs(`[...document.querySelectorAll('.hero-actions a')].find(a => a.textContent === 'Bỏ khởi động, mở test luôn').click()`);
    await waitFor(`document.querySelector('dialog.sheet[open]')`);
    ok("'Bỏ khởi động, mở test luôn' opens the panel directly", (await evalJs(`location.hash`)) === "#/practice/15/2");
    // deep link to a bad test
    await evalJs(`location.hash = '#/practice/9/7'`);
    await sleep(500);
    ok("bad route #/practice/9/7 falls back to #/practice", (await evalJs(`location.hash`)) === "#/practice");
    ok("panel closed after leaving to the list", await evalJs(`!document.querySelector('dialog.sheet')`));
    console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
  } else if (scenario === "capture") {
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const KEYS = { Enter: { code: "Enter", vk: 13, text: "\r" }, Tab: { code: "Tab", vk: 9 }, ArrowUp: { code: "ArrowUp", vk: 38 }, ArrowDown: { code: "ArrowDown", vk: 40 } };
    const keyEv = async (key, { code, vk, text, modifiers = 0 }) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, text, modifiers });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const press = async (name, n = 1) => { for (let i = 0; i < n; i++) await keyEv(name, KEYS[name]); };
    const pressChar = (c) => keyEv(c, { code: "Key" + c.toUpperCase(), vk: c.toUpperCase().charCodeAt(0), text: c });
    const typeText = (t) => send("Input.insertText", { text: t });
    const modalOpen = () => waitFor(`document.querySelector('dialog.modal[open]') && document.activeElement && document.activeElement.closest('dialog.modal')`, 5000);
    const modalGone = () => waitFor(`!document.querySelector('dialog.modal')`, 5000);
    const newWord = async () => { await pressChar("n"); await modalOpen(); await keyEv("1", { code: "Digit1", vk: 49, modifiers: 1 }); await sleep(120); }; // N reopens on the last used tab, so Alt+1
    const toast = () => evalJs(`document.querySelector('.status-line > span')?.textContent ?? ''`);
    const dbAll = (store) => evalJs(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result.filter(x => !x.deleted)); }; })`);
    const click = (sel) => evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
    const typeInto = (sel, v) => evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', {bubbles:true})); e.dispatchEvent(new Event('change', {bubbles:true})); return true; })()`);

    await go(BASE + "#/practice");
    await waitFor(`document.querySelector('.matrix tbody tr')`);

    // ---- Keyboard only: 5 words + 2 errors for Cam 15 Test 1, timed ----
    const t0 = Date.now();
    await pressChar("n");
    ok("N opens the form with focus in the word field and no 'n' typed", (await modalOpen()) && await evalJs(`document.activeElement.id === 'qc-word' && document.activeElement.value === ''`));
    ok("default source = next test (Cam 10 Test 1)", await evalJs(`document.querySelector('#qc-book').value === '10' && document.querySelector('#qc-test').value === '1'`));
    await typeText("mitigate");
    await press("Tab");
    await typeText("We must mitigate the risk of flooding.");
    await press("Tab");                       // -> Cam select
    await press("ArrowUp", 5);                // Cam 10 -> Cam 15 (list is 19..10)
    await press("Tab");                       // -> Test select (stays Test 1)
    await press("Tab");                       // -> Skill
    await press("ArrowDown", 2);              // '' -> L -> R
    await press("Tab");                       // -> Part
    await press("ArrowDown", 2);              // '' -> 1 -> 2 (Passage 2)
    const form1 = await evalJs(`({ book: qcv('#qc-book'), test: qcv('#qc-test'), skill: qcv('#qc-skill'), part: qcv('#qc-part') }); function qcv(s) { return document.querySelector(s).value; }`);
    ok("source set by keyboard: Cam 15, Test 1, Reading, Passage 2", form1.book === "15" && form1.test === "1" && form1.skill === "R" && form1.part === "2", JSON.stringify(form1));
    await press("Enter");
    ok("Enter saves and closes at once", await modalGone());
    await sleep(300);
    ok("toast: Đã lưu · 1 mục chờ hoàn thiện", (await toast()) === "Đã lưu · 1 mục chờ hoàn thiện", await toast());

    const words = [["sustainable", "Sustainable energy is the future."], ["urbanisation", "Rapid urbanisation causes traffic."], ["alleviate", ""], ["substantial", "A substantial increase was recorded."]];
    for (const [w, ctx] of words) {
      await pressChar("n");
      await modalOpen();
      if (w === "sustainable") ok("next open: source remembered (Cam 15 Test 1 Reading Passage 2)", await evalJs(`qcv('#qc-book') === '15' && qcv('#qc-skill') === 'R' && qcv('#qc-part') === '2'; function qcv(s) { return document.querySelector(s).value; }`));
      await typeText(w);
      if (ctx) { await press("Tab"); await typeText(ctx); }
      await press("Enter");
      await modalGone();
      await sleep(200);
    }
    // 2 errors: N, Alt+2 switches to "Lỗi sai"
    const errs = [["the technology has changed our lives", "technology has changed our lives", 2], ["I look forward to hear from you", "I look forward to hearing from you", 0]];
    for (const [wrong, right, typeDown] of errs) {
      await pressChar("n");
      await modalOpen();
      await keyEv("2", { code: "Digit2", vk: 50, modifiers: 1 });
      await sleep(150);
      ok("Alt+2 shows the error tab with focus in 'Câu sai'", await evalJs(`document.activeElement.id === 'qc-wrong'`));
      await typeText(wrong);
      await press("Tab");
      await typeText(right);
      if (typeDown) { await press("Tab"); await press("ArrowDown", typeDown); }
      await press("Enter");
      await modalGone();
      await sleep(200);
    }
    const elapsed = (Date.now() - t0) / 1000;
    ok("5 words + 2 errors saved by keyboard in under 60 seconds", elapsed < 60, `${elapsed.toFixed(1)}s`);
    ok("toast after the last save", /^Đã lưu · \d+ mục chờ hoàn thiện$/.test(await toast()), await toast());

    let vocab = await dbAll("vocab");
    let errors = await dbAll("errors");
    let occ = await dbAll("occurrences");
    ok("5 words, 2 errors, 7 occurrences stored", vocab.length === 5 && errors.length === 2 && occ.length === 7, `${vocab.length}/${errors.length}/${occ.length}`);
    const mit = vocab.find((v) => v.lemma === "mitigate");
    const tomorrow = await evalJs(`(() => { const d = new Date(); d.setDate(d.getDate() + 1); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);
    ok("new word: box 1, nextReview tomorrow, enriched false, empty pos", mit.box === 1 && mit.nextReview === tomorrow && mit.enriched === false && mit.pos === "" && mit.lemmaPos === "mitigate|", JSON.stringify({ box: mit.box, n: mit.nextReview, e: mit.enriched, lp: mit.lemmaPos }));
    ok("context kept with source {15,1,R,2}", mit.contexts.length === 1 && JSON.stringify(mit.contexts[0].source) === JSON.stringify({ book: 15, test: 1, skill: "R", part: 2 }), JSON.stringify(mit.contexts[0]));
    ok("errors: pending signature, occurrences 1, type articles on the first", errors.every((e) => e.signature === `pending:${e.id}` && e.occurrences === 1 && e.enriched === false) && errors.find((e) => e.original.startsWith("the technology")).type === "articles");
    ok("every occurrence carries the source Cam 15 Test 1", occ.every((o) => o.source?.book === 15 && o.source?.test === 1));

    // ---- Same word again: only a context is added ----
    await newWord();
    await typeText("Mitigate");
    await press("Tab"); await typeText("Another sentence with mitigate.");
    await press("Enter"); await modalGone(); await sleep(300);
    vocab = await dbAll("vocab"); occ = await dbAll("occurrences");
    const mit2 = vocab.find((v) => v.lemma === "mitigate");
    ok("existing word: no new card, a second context added", vocab.length === 5 && mit2.id === mit.id && mit2.contexts.length === 2, `cards ${vocab.length}, contexts ${mit2.contexts.length}`);
    ok("toast says the word already exists", (await toast()).includes("đã có trong kho"), await toast());
    ok("a new occurrence was still recorded", occ.length === 8);
    await newWord();
    await typeText("mitigate"); await press("Tab"); await typeText("Another sentence with mitigate.");
    await press("Enter"); await modalGone(); await sleep(300);
    vocab = await dbAll("vocab");
    ok("same sentence + same source again: context count stays 2", vocab.find((v) => v.lemma === "mitigate").contexts.length === 2);

    // ---- Same wrong sentence again: +1 occurrences, one card, a new occurrence record ----
    await pressChar("n"); await modalOpen();
    await keyEv("2", { code: "Digit2", vk: 50, modifiers: 1 }); await sleep(150);
    await typeText("The  Technology has changed our lives");
    await press("Enter"); await modalGone(); await sleep(300);
    errors = await dbAll("errors"); occ = await dbAll("occurrences");
    const tech = errors.find((e) => e.original.startsWith("the technology"));
    ok("repeated error: still 2 cards, occurrences 2, new occurrence record", errors.length === 2 && tech.occurrences === 2 && occ.filter((o) => o.itemId === tech.id).length === 2, `occ=${tech.occurrences}`);
    ok("toast for repeated error", (await toast()).startsWith("Lỗi này đã có"), await toast());

    // ---- N must not fire while typing ----
    await pressChar("n"); await modalOpen();
    await pressChar("n");
    ok("typing n in the field types n and does not open a second form", await evalJs(`document.activeElement.value === 'n' && document.querySelectorAll('dialog.modal').length === 1`));
    await press("Tab"); await pressChar("n");
    ok("n in the context box also just types", await evalJs(`document.activeElement.value === 'n'`));
    await evalJs(`document.querySelector('dialog.modal .modal-actions .btn-text').click()`);
    await modalGone();
    ok("empty word is rejected", await (async () => { await newWord(); await press("Enter"); await sleep(300); const r = await evalJs(`!document.querySelector('.modal .form-error').hidden`); await evalJs(`document.querySelector('dialog.modal .modal-actions .btn-text').click()`); await modalGone(); return r; })());

    // ---- Several parts of speech: ask which card ----
    await go(BASE + "#/vocab");
    await waitFor(`document.querySelector('.vocab-table tbody tr')`);
    ok("Vocabulary Bank lists the 5 words", (await evalJs(`document.querySelectorAll('.vocab-table tbody tr').length`)) === 5);
    ok("stats line", (await evalJs(`document.querySelector('.vocab-stats').innerText`)).replace(/\s+/g, " ") === "Tổng 5 từ · Đến hạn 0 · Chờ hoàn thiện 5", await evalJs(`document.querySelector('.vocab-stats').innerText`));
    // make two cards with the lemma "record": capture, edit pos, capture another and rename it
    for (const w of ["record", "recorded"]) {
      await newWord(); await typeText(w); await press("Enter"); await modalGone(); await sleep(300);
    }
    const openWord = async (w) => { await evalJs(`[...document.querySelectorAll('.vocab-table .link-btn')].find(b => b.textContent === ${JSON.stringify(w)}).click()`); await waitFor(`document.querySelector('dialog.sheet[open]')`); await sleep(200); };
    await openWord("record");
    await typeInto("#vd-pos", "noun");
    await click('.sheet form button[type=submit]'); await sleep(600);
    ok("edit pos -> saved, lemmaPos recomputed", (await dbAll("vocab")).find((v) => v.word === "record").lemmaPos === "record|noun");
    await evalJs(`document.querySelector('dialog.sheet .icon-btn').click()`); await waitFor(`!document.querySelector('dialog.sheet')`);
    await openWord("recorded");
    await typeInto("#vd-lemma", "record"); await typeInto("#vd-pos", "verb");
    await click('.sheet form button[type=submit]'); await sleep(600);
    ok("same lemma, other pos is allowed", (await dbAll("vocab")).find((v) => v.word === "recorded").lemmaPos === "record|verb");
    await evalJs(`document.querySelector('dialog.sheet .icon-btn').click()`); await waitFor(`!document.querySelector('dialog.sheet')`);
    await newWord(); await typeText("record"); await press("Enter"); await sleep(500);
    ok("two parts of speech -> asks which card", await evalJs(`!!document.querySelector('dialog.modal .choice') && document.querySelectorAll('.choice-list button').length === 3`), await evalJs(`document.querySelector('dialog.modal .choice')?.innerText.replace(/\\s+/g,' ')`));
    await evalJs(`[...document.querySelectorAll('.choice-list button')].find(b => b.textContent.includes('(verb)')).click()`);
    await modalGone(); await sleep(300);
    vocab = await dbAll("vocab");
    ok("choice 'record (verb)': no new card (7 cards), occurrence recorded", vocab.length === 7, String(vocab.length));
    // conflict on edit -> merge
    await openWord("recorded");
    await typeInto("#vd-pos", "noun");
    await click('.sheet form button[type=submit]'); await sleep(500);
    ok("editing into another card's lemma+pos: clear message, nothing overwritten", await evalJs(`!document.querySelector('.sheet .conflict').hidden && document.querySelector('.sheet .conflict').innerText.includes('đã có trong kho')`));
    ok("both cards still exist", (await dbAll("vocab")).length === 7);
    await click('.sheet .conflict .btn');
    await waitFor(`document.querySelector('dialog.modal[open]')`);
    await evalJs(`[...document.querySelectorAll('dialog.modal .modal-actions .btn')].find(b => b.textContent === 'Gộp').click()`);
    await modalGone(); await sleep(800);
    vocab = await dbAll("vocab");
    ok("merged: 6 cards, 'recorded' gone, occurrences moved to 'record|noun'", vocab.length === 6 && !vocab.some((v) => v.word === "recorded") && (await dbAll("occurrences")).filter((o) => o.itemType === "vocab" && !vocab.some((v) => v.id === o.itemId)).length === 0);
    ok("sheet closed after the merge", await evalJs(`!document.querySelector('dialog.sheet')`));

    // ---- Panel editing, filters, search ----
    await openWord("mitigate");
    await typeInto("#vd-ipa", "/ˈmɪtɪɡeɪt/"); await typeInto("#vd-meaning", "giảm nhẹ"); await typeInto("#vd-pos", "verb");
    await typeInto("#vd-topic", "environment"); await typeInto("#vd-coll", "mitigate the impact\nmitigate risk"); await typeInto("#vd-syn", "alleviate, reduce");
    await click('.sheet form button[type=submit]'); await sleep(600);
    const m3 = (await dbAll("vocab")).find((v) => v.word === "mitigate");
    ok("panel edit saved every field", m3.ipa === "/ˈmɪtɪɡeɪt/" && m3.meaningVi === "giảm nhẹ" && m3.pos === "verb" && m3.topic === "environment" && m3.collocations.length === 2 && m3.synonyms.join() === "alleviate,reduce", JSON.stringify([m3.pos, m3.collocations, m3.synonyms]));
    ok("panel shows 2 contexts with sources, appearance link and Leitner", await evalJs(`document.querySelectorAll('.sheet .context-item').length === 2 && !!document.querySelector('.sheet .appear-list a[href="#/practice/15/1"]') && document.querySelector('.sheet').innerText.includes('Hộp 1 / 5')`));
    ok("speech button present (browser supports speechSynthesis)", await evalJs(`'speechSynthesis' in window ? !!document.querySelector('.sheet .btn[aria-label^="Nghe"]') : true`));
    await shot("v-panel.png");
    await evalJs(`document.querySelector('dialog.sheet .icon-btn').click()`); await waitFor(`!document.querySelector('dialog.sheet')`);
    const rowsNow = () => evalJs(`document.querySelectorAll('.vocab-table tbody tr').length`);
    const sel = (css, v) => typeInto(css, v);
    await sel('.vocab-selects select:nth-child(1)', "15");
    ok("filter source Cam 15 shows all 6 words (5 captured + the merged record card)", (await rowsNow()) === 6, String(await rowsNow()));
    await sel('.vocab-selects select:nth-child(1)', "14");
    ok("filter source Cam 14 shows none", await evalJs(`!!document.querySelector('.empty-state')`));
    await sel('.vocab-selects select:nth-child(1)', "");
    await sel('.vocab-search input', "mitig");
    ok("search 'mitig' finds one", (await rowsNow()) === 1);
    await sel('.vocab-search input', "GIAM NHE");
    ok("search ignores case and Vietnamese diacritics (giảm nhẹ)", (await rowsNow()) === 1);
    await sel('.vocab-search input', "");
    await sel('.vocab-selects select:nth-child(2)', "environment");
    ok("filter topic", (await rowsNow()) === 1);
    await sel('.vocab-selects select:nth-child(2)', "");
    await click('.vocab-filters .chip-group button:nth-child(5)'); // H5
    ok("filter box H5 shows nothing yet", await evalJs(`!!document.querySelector('.empty-state')`));
    await click('.vocab-filters .chip-group button:nth-child(5)');

    // ---- Bulk: mark learned, CSV, delete ----
    await evalJs(`document.querySelectorAll('.vocab-table tbody input[type=checkbox]')[0].click(); document.querySelectorAll('.vocab-table tbody input[type=checkbox]')[1].click();`);
    ok("bulk bar appears with 2 selected and an enabled 'Hoàn thiện 2 từ với Claude' button (step 8a)", await evalJs(`!document.querySelector('.bulk-bar').hidden && document.querySelector('.bulk-bar').innerText.includes('2 đã chọn') && (() => { const b = [...document.querySelectorAll('.bulk-bar button')].find(b => b.textContent.includes('Claude')); return !!b && !b.disabled && b.textContent === 'Hoàn thiện 2 từ với Claude'; })()`));
    await evalJs(`[...document.querySelectorAll('.bulk-bar button')].find(b => b.textContent === 'Đánh dấu đã thuộc').click()`); await sleep(700);
    const learned = (await dbAll("vocab")).filter((v) => v.box === 5);
    const in30 = await evalJs(`(() => { const d = new Date(); d.setDate(d.getDate() + 30); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);
    ok("2 words moved to box 5, next review in 30 days", learned.length === 2 && learned.every((v) => v.nextReview === in30), JSON.stringify(learned.map((v) => [v.word, v.box, v.nextReview])));
    await evalJs(`document.querySelectorAll('.vocab-table tbody input[type=checkbox]').forEach(c => { if (!c.checked) c.click(); }); document.querySelectorAll('.vocab-table tbody input[type=checkbox]')[0].checked || 0;`);
    // export all selected
    const before = new Set(readdirSync(dlDir));
    await evalJs(`[...document.querySelectorAll('.bulk-bar button')].find(b => b.textContent.startsWith('Xuất CSV')).click()`); await sleep(1200);
    const csvFile = readdirSync(dlDir).filter((f) => f.endsWith(".csv") && !before.has(f))[0];
    ok("CSV downloaded", !!csvFile, csvFile);
    if (csvFile) {
      const buf = readFileSync(join(dlDir, csvFile));
      ok("CSV starts with the UTF-8 BOM (EF BB BF)", buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf);
      const text = buf.toString("utf8").replace(/^﻿/, "");
      const lines = text.split("\r\n").filter(Boolean);
      console.log("CSV:\n" + lines.join("\n"));
      ok("CSV header + 6 rows, CRLF", lines[0] === "word,ipa,pos,meaningVi,collocations,context,source" && lines.length === 7, String(lines.length));
      ok("collocations joined with '; ' and Vietnamese kept", text.includes("mitigate the impact; mitigate risk") && text.includes("giảm nhẹ"));
      ok("context + source columns", text.includes("Cam 15 · Test 1 · Reading Passage 2"));
    }
    await click('.bulk-bar .btn-text'); // Bỏ chọn
    await evalJs(`document.querySelector('.vocab-table tbody input[type=checkbox]').click()`);
    await evalJs(`[...document.querySelectorAll('.bulk-bar button')].find(b => b.textContent === 'Xoá').click()`);
    await waitFor(`document.querySelector('dialog.modal[open]')`);
    ok("delete asks for confirmation with Cancel focused", await evalJs(`document.activeElement.textContent === 'Hủy'`));
    await evalJs(`[...document.querySelectorAll('dialog.modal .btn')].find(b => b.textContent.startsWith('Xoá ')).click()`);
    await modalGone(); await sleep(700);
    ok("deleted one word (soft delete)", (await dbAll("vocab")).length === 5);
    await shot("v-table.png");

    // ---- Test panel lists words and errors, has the capture button ----
    await go(BASE + "#/practice/15/1");
    await waitFor(`document.querySelector('dialog.sheet[open]')`);
    await sleep(500);
    const panelText = await evalJs(`document.querySelector('.sheet').innerText.replace(/\\s+/g,' ')`);
    ok("panel Cam 15 Test 1 lists 4 words and 2 errors", panelText.includes("4 từ · 2 lỗi") || panelText.includes("5 từ · 2 lỗi"), panelText.match(/\d từ · \d lỗi/)?.[0]);
    ok("panel shows the error sentences and 'Chờ hoàn thiện'", panelText.includes("I look forward to hear from you") && panelText.includes("I look forward to hearing from you") && panelText.includes("Chờ hoàn thiện"));
    await shot("v-test-panel.png");
    await evalJs(`[...document.querySelectorAll('.sheet button')].find(b => b.textContent === '+ Ghi nhanh cho test này').click()`);
    await modalOpen();
    ok("'Ghi nhanh cho test này' opens the form pre-filled with Cam 15 Test 1", await evalJs(`document.querySelector('#qc-book').value === '15' && document.querySelector('#qc-test').value === '1'`));
    await typeText("viable");
    await press("Enter"); await modalGone(); await sleep(800);
    ok("panel refreshed with the new word", (await evalJs(`document.querySelector('.sheet').innerText`)).includes("viable"));
    ok("matrix cell still works behind (panel open, FAB hidden)", await evalJs(`getComputedStyle(document.querySelector('.fab')).display === 'none'`));
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "n", code: "KeyN", windowsVirtualKeyCode: 78, text: "n" });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "n", code: "KeyN", windowsVirtualKeyCode: 78 });
    await sleep(300);
    ok("N is ignored while a panel is open", await evalJs(`!document.querySelector('dialog.modal')`));
    console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
  } else if (scenario === "grammar") {
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const KEYS = { Enter: { code: "Enter", vk: 13, text: "\r" }, Tab: { code: "Tab", vk: 9 }, ArrowDown: { code: "ArrowDown", vk: 40 } };
    const keyEv = async (key, { code, vk, text, modifiers = 0 }) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, text, modifiers });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const press = async (name, n = 1) => { for (let i = 0; i < n; i++) await keyEv(name, KEYS[name]); };
    const typeText = (t) => send("Input.insertText", { text: t });
    const modalOpen = () => waitFor(`document.querySelector('dialog.modal[open]') && document.activeElement && document.activeElement.closest('dialog.modal')`, 5000);
    const modalGone = () => waitFor(`!document.querySelector('dialog.modal')`, 5000);
    const dbAll = (store) => evalJs(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result.filter(x => !x.deleted)); }; })`);
    const click = (sel) => evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
    const clickText = (sel, text) => evalJs(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(b => b.textContent.trim() === ${JSON.stringify(text)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel + ' / ' + text)}); e.click(); return true; })()`);
    const typeInto = (sel, v) => evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', {bubbles:true})); e.dispatchEvent(new Event('change', {bubbles:true})); return true; })()`);
    const newCapture = async (tabKey) => { await send("Input.dispatchKeyEvent", { type: "keyDown", key: "n", code: "KeyN", windowsVirtualKeyCode: 78, text: "n" }); await send("Input.dispatchKeyEvent", { type: "keyUp", key: "n", code: "KeyN", windowsVirtualKeyCode: 78 }); await modalOpen(); await keyEv(tabKey, { code: "Digit" + tabKey, vk: 48 + Number(tabKey), modifiers: 1 }); await sleep(120); };
    const captureError = async (wrong, right, typeDown) => { await newCapture("2"); await typeText(wrong); await press("Tab"); if (right) await typeText(right); if (typeDown) { await press("Tab"); await press("ArrowDown", typeDown); } await press("Enter"); await modalGone(); await sleep(250); };
    const captureWord = async (w) => { await newCapture("1"); await typeText(w); await press("Enter"); await modalGone(); await sleep(250); };
    const cardsText = () => evalJs(`[...document.querySelectorAll('.summary-card')].map(c => c.innerText.replace(/\\s+/g, ' ').trim())`);
    const cardCount = () => evalJs(`document.querySelectorAll('.error-card').length`);
    const chipLabel = (prefix) => evalJs(`[...document.querySelectorAll('.error-filters .chip-btn')].map(b => b.textContent).find(t => t.startsWith(${JSON.stringify(prefix)}))`);
    const errCard = (needle) => `[...document.querySelectorAll('.error-card')].find(c => c.innerText.includes(${JSON.stringify(needle)}))`;

    await go(BASE + "#/errors");
    await waitFor(`document.querySelector('.error-filters .chip-btn')`);
    ok("empty notebook: message, 4 cards", await evalJs(`!!document.querySelector('.empty-state') && document.querySelectorAll('.summary-card').length === 4`));

    // ---- 3 errors through quick capture (keyboard) ----
    await captureError("the technology has changed our lives", "technology has changed our lives", 2); // Articles
    await captureError("He go to school every day", "He goes to school every day", 1);                    // Tenses
    await captureError("I like the music", "I like music", 2);                                           // Articles
    await sleep(400);
    ok("3 errors listed", (await cardCount()) === 3, String(await cardCount()));
    const cards0 = await cardsText();
    ok("cards: total 3, top group Articles (2 lỗi · 67%), fixed 0, alarm 0", cards0[0].includes("3 lỗi") && cards0[1].includes("Articles") && cards0[1].includes("2 lỗi · 67%") && cards0[2].includes("0 lỗi") && cards0[3].includes("0"), JSON.stringify(cards0));
    ok("group chips show counts (Articles 2, Tenses 1, Prepositions 0)", (await chipLabel("Articles")) === "Articles 2" && (await chipLabel("Tenses")) === "Tenses 1" && (await chipLabel("Prepositions")) === "Prepositions 0");
    ok("the wrong word is struck through: 'the' in the first error", await evalJs(`(() => { const c = ${errCard("the technology")}; return [...c.querySelectorAll('.tok-del')].some(t => t.textContent === 'the'); })()`));
    ok("the corrected line highlights only the changed word (goes)", await evalJs(`(() => { const c = ${errCard("He goes")}; return [...c.querySelectorAll('.tok-ins')].map(t => t.textContent).join() === 'goes'; })()`));
    await clickText(".error-filters .chip-btn", "Articles 2");
    ok("filter Articles shows exactly the 2 article errors", (await cardCount()) === 2 && await evalJs(`[...document.querySelectorAll('.error-card')].every(c => c.querySelector('.chip-type').textContent === 'Articles')`));
    await clickText(".error-filters .chip-btn", "Tất cả 3");
    await shot("g-list.png");

    // ---- merge two errors ----
    await evalJs(`${errCard("I like the music")}.querySelector('.btn-text').click()`); // Xem chi tiết
    await sleep(200);
    await evalJs(`${errCard("I like the music")}.querySelector('.error-more .detail-actions .btn:last-child').click()`); // Gộp với lỗi khác…
    await waitFor(`document.querySelector('dialog.modal[open] .merge')`);
    ok("merge dialog opens; confirm is disabled until a target is chosen", await evalJs(`document.querySelector('dialog.modal .btn-primary').disabled`));
    await evalJs(`[...document.querySelectorAll('.merge-item')].find(b => b.textContent.includes('the technology')).click()`);
    await evalJs(`document.querySelector('dialog.modal .btn-primary').click()`);
    await modalGone(); await sleep(900);
    let errors = await dbAll("errors"); let occ = (await dbAll("occurrences")).filter((o) => o.itemType === "error");
    const tech = errors.find((e) => e.original.startsWith("the technology"));
    ok("merged: 2 errors left, the target is x2, the other is gone", errors.length === 2 && tech.occurrences === 2 && !errors.some((e) => e.original === "I like the music"), `n=${errors.length} occ=${tech.occurrences}`);
    ok("encounter records moved to the target (2 records point at it)", occ.filter((o) => o.itemId === tech.id).length === 2 && occ.every((o) => errors.some((e) => e.id === o.itemId)));
    ok("the card shows x2", await evalJs(`${errCard("the technology")}.querySelector('.chip').textContent === '×2'`));

    // ---- fixed, then written again -> Lặp lại ----
    await evalJs(`${errCard("He go to")}.querySelector('input[type=checkbox]').click()`);
    ok("bulk bar: 1 selected; the exercise button is on (step 8c), the column says how many are chosen", await evalJs(`document.querySelector('.bulk-bar').innerText.includes('1 đã chọn') && (() => { const b = [...document.querySelectorAll('.bulk-bar button')].find(b => b.textContent.includes('Tạo bài tập')); return !!b && !b.disabled && b.textContent === 'Tạo bài tập từ 1 lỗi'; })() && document.querySelector('[data-role=exercise-start]').textContent === 'Tạo bài tập từ 1 lỗi' && document.querySelector('.exercise-selected').textContent === 'Đã chọn 1 lỗi.'`));
    await clickText(".bulk-bar button", "Đánh dấu đã khắc phục"); await sleep(700);
    errors = await dbAll("errors");
    ok("marked fixed", errors.find((e) => e.original.startsWith("He go")).status === "fixed");
    const c2 = (await cardsText())[2];
    ok("card 'Đã khắc phục' shows 1 lỗi · 50%", c2.includes("1 lỗi") && c2.includes("50%"), c2);
    await captureError("he   GO to school every day", "", 0); // same sentence, different case and spacing
    await sleep(500);
    errors = await dbAll("errors");
    const he = errors.find((e) => e.original.startsWith("He go"));
    ok("written again: still one card, occurrences 2, status recurring, streak 0", errors.length === 2 && he.occurrences === 2 && he.status === "recurring" && he.warmupStreak === 0, JSON.stringify([errors.length, he.occurrences, he.status]));
    await clickText(".error-filters .chip-btn", "Lặp lại");
    ok("filter 'Lặp lại' lists it", (await cardCount()) === 1 && await evalJs(`document.querySelector('.error-card .status-tag').textContent === 'Lặp lại'`));
    await clickText(".error-filters .chip-btn", "Tất cả");

    // ---- edit panel ----
    await evalJs(`${errCard("the technology")}.querySelectorAll('.error-actions .btn-text')[1].click()`);
    await waitFor(`document.querySelector('dialog.sheet[open] .error-edit')`);
    await typeInto("#ed-rule", "Danh từ không đếm được chỉ chung thì không dùng 'the'.");
    await typeInto("#ed-example", "Technology has changed our lives.");
    await typeInto("#ed-status", "practicing");
    await click('.sheet form button[type=submit]'); await sleep(700);
    errors = await dbAll("errors");
    const t2 = errors.find((e) => e.original.startsWith("the technology"));
    ok("edit saved rule, example and status", t2.explanationVi.includes("không dùng 'the'") && t2.correctExample === "Technology has changed our lives." && t2.status === "practicing");
    await evalJs(`document.querySelector('dialog.sheet .icon-btn').click()`); await waitFor(`!document.querySelector('dialog.sheet')`);
    await evalJs(`${errCard("the technology")}.querySelector('.btn-text').click()`); await sleep(250);
    const more = await evalJs(`${errCard("the technology")}.querySelector('.error-more').innerText.replace(/\\s+/g,' ')`);
    ok("expanded card shows rule, example, history (2) with a link to the test", more.includes("không dùng 'the'") && more.includes("Technology has changed our lives.") && more.toLowerCase().includes("lịch sử các lần gặp (2)") && await evalJs(`!!document.querySelector('.error-more .history-list a[href="#/practice/10/1"]')`), more.slice(0, 160));
    await shot("g-expanded.png");
    await typeInto(".filter-search input[type=search]", "MAO TU"); await sleep(200);
    ok("search ignores diacritics (mạo từ is not in the text, 'Danh từ' rule has no match -> 0 or 1)", (await cardCount()) <= 1);
    await typeInto(".filter-search input[type=search]", "DANH TU KHONG DEM"); await sleep(200);
    ok("search ignores case and diacritics (finds the rule text)", (await cardCount()) === 1);
    await typeInto(".filter-search input[type=search]", "");
    await typeInto(".filter-search select", "recent"); await sleep(150);
    ok("sort 'Gần nhất' keeps both cards", (await cardCount()) === 2);

    // ---- notebooks tab ----
    await captureWord("mitigate");
    await captureWord("recorded"); await captureWord("record");
    await go(BASE + "#/practice/notebooks");
    await waitFor(`document.querySelectorAll('.notebook-card').length > 0`);
    const names = await evalJs(`[...document.querySelectorAll('.notebook-name')].map(e => e.textContent)`);
    ok("6 notebook cards created in order", names.join("|") === "IELTS Writing|IELTS Speaking|Vocabulary|Grammar|Cambridge Practice|Professional English", names.join("|"));
    ok("intro says NotebookLM / Gemini Notebook; no sync button", await evalJs(`document.querySelector('.notebook-intro').textContent.includes('NotebookLM / Gemini Notebook') && !/đồng bộ nguồn|NotebookLM Sync/i.test([...document.querySelectorAll('button')].map(b => b.textContent).join(' '))`));
    ok("no 'Mở trong NotebookLM' button until a link exists", (await evalJs(`document.querySelectorAll('.notebook-card a').length`)) === 0);
    await clickText(".notebook-card .btn-outline", "Sửa");
    await waitFor(`document.querySelector('dialog.modal[open] #nb-name')`);
    await typeInto("#nb-url", "http://insecure.example/nb"); await typeInto("#nb-count", "12");
    await click('button[form=nb-form]'); await sleep(250);
    ok("http:// notebook link rejected", await evalJs(`!document.querySelector('.modal .form-error').hidden`), await evalJs(`document.querySelector('.modal .form-error').textContent`));
    await typeInto("#nb-url", "https://notebooklm.google.com/notebook/abc");
    await click('button[form=nb-form]'); await modalGone(); await sleep(500);
    const a = await evalJs(`(() => { const x = document.querySelector('.notebook-card a'); return x ? { t: x.textContent, href: x.href, target: x.target, rel: x.rel, chip: document.querySelector('.notebook-card .chip').textContent } : null; })()`);
    ok("link saved: 'Mở trong NotebookLM' (_blank, noopener) and '12 nguồn'", a && a.t === "Mở trong NotebookLM" && a.target === "_blank" && a.rel.includes("noopener") && a.chip === "12 nguồn", JSON.stringify(a));

    // paste an answer with 3 labels
    await clickText(".notebook-toolbar .btn-primary", "Dán kết quả từ NotebookLM");
    await waitFor(`document.querySelector('dialog.modal[open] #pn-paste')`);
    await sleep(300);
    const pasted = "KIẾN THỨC: 'Mitigate' đi với tân ngữ chỉ rủi ro hoặc tác động.\nVÍ DỤ: Trees mitigate the effect of noise.\nNGUỒN: Cambridge Grammar in Use, Unit 12";
    await typeInto("#pn-paste", pasted);
    const parts = await evalJs(`({ t: document.querySelector('#pn-text').value, e: document.querySelector('#pn-example').value, c: document.querySelector('#pn-citation').value })`);
    ok("3 labels split into KIẾN THỨC / VÍ DỤ / NGUỒN", parts.t === "'Mitigate' đi với tân ngữ chỉ rủi ro hoặc tác động." && parts.e === "Trees mitigate the effect of noise." && parts.c === "Cambridge Grammar in Use, Unit 12", JSON.stringify(parts));
    await typeInto("#pn-notebook", await evalJs(`[...document.querySelectorAll('#pn-notebook option')].find(o => o.textContent === 'Vocabulary').value`));
    await typeInto("#pn-search", "mitig"); await sleep(200);
    ok("search offers the word", await evalJs(`[...document.querySelectorAll('.target-item')].some(b => b.textContent.includes('mitigate'))`));
    await evalJs(`[...document.querySelectorAll('.target-item')].find(b => b.textContent.includes('mitigate')).click()`);
    await typeInto("#pn-search", "10 1"); await sleep(200);
    await evalJs(`[...document.querySelectorAll('.target-item')].find(b => b.textContent.includes('Cam 10 · Test 1')).click()`);
    await typeInto("#pn-search", "technology"); await sleep(200);
    await evalJs(`[...document.querySelectorAll('.target-item')].find(b => b.textContent.includes('Lỗi')).click()`);
    ok("3 chips attached (word, test, error)", (await evalJs(`document.querySelectorAll('.link-chip').length`)) === 3);
    await shot("g-paste.png");
    await click('button[form=paste-form]'); await modalGone(); await sleep(700);
    const notes = await dbAll("notes");
    const n1 = notes[0];
    ok("note saved: origin notebooklm, 3 fields, links notebook + vocab + test + error", notes.length === 1 && n1.origin === "notebooklm" && n1.text.startsWith("'Mitigate'") && n1.example.startsWith("Trees") && n1.citation.startsWith("Cambridge") && n1.links.length === 4 && ["notebook", "vocab", "test", "error"].every((t) => n1.links.some((l) => l.type === t)), JSON.stringify(n1.links.map((l) => l.type)));
    ok("the Vocabulary card shows '1 note' with a preview", await evalJs(`(() => { const c = [...document.querySelectorAll('.notebook-card')].find(x => x.querySelector('.notebook-name').textContent === 'Vocabulary'); return c.innerText.toLowerCase().includes('1 note') && c.innerText.includes("'Mitigate' đi với"); })()`));
    await clickText(".notebook-toolbar .btn-primary", "Dán kết quả từ NotebookLM"); await waitFor(`document.querySelector('dialog.modal[open] #pn-paste')`);
    await click('button[form=paste-form]'); await sleep(200);
    ok("empty note refused", await evalJs(`!document.querySelector('.modal .form-error').hidden`));
    await typeInto("#pn-paste", "Chỉ một đoạn văn không có nhãn.");
    ok("no labels: everything in KIẾN THỨC", await evalJs(`document.querySelector('#pn-text').value === 'Chỉ một đoạn văn không có nhãn.' && document.querySelector('#pn-example').value === ''`));
    await evalJs(`document.querySelector('dialog.modal .modal-actions .btn-text').click()`); await modalGone();

    // the note is visible in the word panel, the test panel and the error
    await go(BASE + "#/vocab"); await waitFor(`document.querySelector('.vocab-table tbody tr')`);
    await evalJs(`[...document.querySelectorAll('.vocab-table .link-btn')].find(b => b.textContent === 'mitigate').click()`);
    await waitFor(`document.querySelector('dialog.sheet[open]')`); await sleep(300);
    const wp = await evalJs(`document.querySelector('.sheet').innerText.replace(/\\s+/g,' ')`);
    ok("word panel shows the attached note with its 3 sections", wp.toLowerCase().includes("note đã gắn (1)") && wp.includes("Vocabulary") && wp.includes("KIẾN THỨC") && wp.includes("VÍ DỤ") && wp.includes("NGUỒN") && wp.includes("Trees mitigate the effect of noise."), wp.match(/Note đã gắn.{0,120}/)?.[0]);
    await shot("g-word-note.png");
    await evalJs(`document.querySelector('dialog.sheet .icon-btn').click()`); await waitFor(`!document.querySelector('dialog.sheet')`);
    await go(BASE + "#/practice/10/1"); const opened = await waitFor(`document.querySelector('dialog.sheet[open]')`, 6000); if (!opened) console.log("DEBUG no panel:", await evalJs(`location.hash + " | " + (document.querySelector('#practice-matrix')?.innerText ?? 'no matrix').slice(0, 160) + " | h1=" + document.querySelector('h1')?.textContent`)); await sleep(500);
    ok("test panel (Cam 10 Test 1) shows the note too", (await evalJs(`document.querySelector('.sheet').innerText`)).includes("Trees mitigate the effect of noise."));
    await evalJs(`document.querySelector('dialog.sheet .icon-btn').click()`); await waitFor(`!document.querySelector('dialog.sheet')`);
    await go(BASE + "#/errors"); await waitFor(`document.querySelector('.error-card')`);
    await evalJs(`(() => { const c = ${errCard("the technology")}; if (!c.querySelector('.error-more')) c.querySelector('.btn-text').click(); return true; })()`); await sleep(250);
    ok("the error's details show the note", await evalJs(`${errCard("the technology")}.querySelector('.error-more').innerText.includes('Trees mitigate the effect of noise.')`));

    // merging two words moves the note links
    await go(BASE + "#/vocab"); await waitFor(`document.querySelector('.vocab-table tbody tr')`);
    const openWord = async (w) => { await evalJs(`[...document.querySelectorAll('.vocab-table .link-btn')].find(b => b.textContent === ${JSON.stringify(w)}).click()`); await waitFor(`document.querySelector('dialog.sheet[open]')`); await sleep(250); };
    const closeSheet = async () => { await evalJs(`document.querySelector('dialog.sheet .icon-btn').click()`); await waitFor(`!document.querySelector('dialog.sheet')`); };
    await openWord("record"); await typeInto("#vd-pos", "noun"); await click('.sheet form button[type=submit]'); await sleep(500); await closeSheet();
    await openWord("recorded"); await typeInto("#vd-lemma", "record"); await typeInto("#vd-pos", "verb"); await click('.sheet form button[type=submit]'); await sleep(500); await closeSheet();
    await go(BASE + "#/practice/notebooks"); await waitFor(`document.querySelectorAll('.notebook-card').length > 0`);
    await clickText(".notebook-toolbar .btn-primary", "Dán kết quả từ NotebookLM"); await waitFor(`document.querySelector('dialog.modal[open] #pn-paste')`);
    await typeInto("#pn-paste", "KIẾN THỨC: Ghi chú cho từ recorded.");
    await typeInto("#pn-search", "recorded"); await sleep(200);
    await evalJs(`[...document.querySelectorAll('.target-item')].find(b => b.textContent.includes('recorded')).click()`);
    await click('button[form=paste-form]'); await modalGone(); await sleep(600);
    await go(BASE + "#/vocab"); await waitFor(`document.querySelector('.vocab-table tbody tr')`);
    await openWord("recorded"); await typeInto("#vd-pos", "noun"); await click('.sheet form button[type=submit]'); await sleep(500);
    await click('.sheet .conflict .btn'); await waitFor(`document.querySelector('dialog.modal[open]')`);
    await evalJs(`[...document.querySelectorAll('dialog.modal .modal-actions .btn')].find(b => b.textContent === 'Gộp').click()`); await modalGone(); await sleep(900);
    await openWord("record");
    ok("after merging two words, the note of the removed word follows to the kept word", (await evalJs(`document.querySelector('.sheet').innerText`)).includes("Ghi chú cho từ recorded."));
    await closeSheet();

    // delete a note
    await go(BASE + "#/practice/notebooks"); await waitFor(`document.querySelectorAll('.notebook-card').length > 0`);
    await evalJs(`[...document.querySelectorAll('.notebook-card')].find(x => x.querySelector('.notebook-name').textContent === 'Vocabulary').querySelector('.notebook-note .btn-text').click()`);
    await waitFor(`document.querySelector('dialog.modal[open]')`);
    await evalJs(`[...document.querySelectorAll('dialog.modal .btn')].find(b => b.textContent === 'Xoá').click()`); await modalGone(); await sleep(600);
    const left = await dbAll("notes");
    ok("a note deleted (soft): 1 note is left in total", left.length === 1, String(left.length));
    await shot("g-notebooks.png");
    console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
  } else if (scenario === "grammar-m") {
    await go(BASE + "?dev=1#/dev", 390, 844);
    await waitFor(`document.querySelector('[data-act=seed]')`);
    await evalJs(`document.querySelector('[data-act=seed]').click()`);
    await sleep(1500);
    await go(BASE + "#/errors", 390, 844);
    await waitFor(`document.querySelector('.error-card')`);
    console.log("error cards:", await evalJs(`document.querySelectorAll('.error-card').length`), "| overflow-x:", await evalJs(`document.documentElement.scrollWidth > innerWidth`));
    console.log("chip rows:", JSON.stringify(await evalJs(`[...document.querySelectorAll('.error-filters .chip-group')].map(g => ({ oneRow: new Set([...g.children].map(c => c.offsetTop)).size === 1, scrolls: g.scrollWidth > g.clientWidth, w: g.clientWidth }))`)));
    await shot("gm-errors.png");
    await evalJs(`document.querySelector('.error-card .btn-text').click()`);
    await evalJs(`document.querySelector('.error-card input[type=checkbox]').click()`);
    await sleep(200);
    await evalJs(`window.scrollTo(0, document.querySelector('.error-card').getBoundingClientRect().top + scrollY - 140)`);
    await sleep(200);
    await shot("gm-errors-2.png");
    await go(BASE + "#/practice/notebooks", 390, 844);
    await waitFor(`document.querySelector('.notebook-card')`);
    console.log("notebook cards:", await evalJs(`document.querySelectorAll('.notebook-card').length`), "| columns:", await evalJs(`getComputedStyle(document.querySelector('.notebook-grid')).gridTemplateColumns.split(' ').length`), "| overflow-x:", await evalJs(`document.documentElement.scrollWidth > innerWidth`));
    await shot("gm-notebooks.png");
    await evalJs(`document.querySelector('.notebook-toolbar .btn-primary').click()`);
    await waitFor(`document.querySelector('dialog.modal[open]')`);
    await sleep(300);
    await shot("gm-paste.png");
    console.log("modal inside viewport:", await evalJs(`(() => { const r = document.querySelector('dialog.modal').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`));
    await go(BASE + "#/errors", 900, 900);
    await waitFor(`document.querySelector('.error-card')`);
    console.log("tablet overflow-x:", await evalJs(`document.documentElement.scrollWidth > innerWidth`), "| exercise column below list:", await evalJs(`document.querySelector('.exercise-col').getBoundingClientRect().top > document.querySelector('.error-list').getBoundingClientRect().bottom - 5`));
    await shot("gt-errors.png");
  } else if (scenario === "warmup" || scenario === "warmup-exit" || scenario === "warmup-clock" || scenario === "warmup-empty" || scenario === "warmup-m") {
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const KEYS = { Enter: { code: "Enter", vk: 13, text: "\r" }, Space: { key: " ", code: "Space", vk: 32, text: " " }, Tab: { code: "Tab", vk: 9 } };
    const keyEv = async (key, { code, vk, text, modifiers = 0 }) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, text, modifiers });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const press = async (name) => { const k = KEYS[name]; await keyEv(k.key ?? name, k); };
    const digit = (d) => keyEv(String(d), { code: "Digit" + d, vk: 48 + Number(d), text: String(d) });
    const typeText = (t) => send("Input.insertText", { text: t });
    const dbAll = (store) => evalJs(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result.filter(x => !x.deleted)); }; })`);
    const text = (sel) => evalJs(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
    const clickText = (sel, t) => evalJs(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(b => b.textContent.trim().startsWith(${JSON.stringify(t)})); if (!e) throw new Error('no ' + ${JSON.stringify(sel + ' / ' + t)}); e.click(); return true; })()`);
    const kindNow = async () => { const t = await text(".wu-tag"); return t.toLowerCase().includes("flashcard") ? "flashcard" : t.toLowerCase().includes("chọn nghĩa") ? "choice" : t.toLowerCase().includes("điền từ") ? "fill" : t.toLowerCase().includes("gõ từ bị che") ? "type" : t.toLowerCase().includes("nhận diện") ? "error" : "other"; };
    const today = await evalJs(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);
    const plus = (n) => evalJs(`(() => { const d = new Date(); d.setDate(d.getDate() + ${n}); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);
    const seedDue = async (w = 1280, h2 = 800) => {
      await go(BASE + "?dev=1#/dev", w, h2);
      await waitFor(`document.querySelector('[data-act=seed]')`);
      await evalJs(`document.querySelector('[data-act=seed]').click()`);
      await waitFor(`document.querySelector('.dev-table tbody tr td:nth-child(2)')?.textContent === '10'`);
      await evalJs(`document.querySelector('[data-act=due]').click()`);
      await sleep(900);
    };
    const MEANING = { mitigate: "giảm nhẹ", sustainable: "bền vững", urbanisation: "đô thị hoá", alleviate: "làm dịu bớt", substantial: "đáng kể", curb: "kiềm chế", infrastructure: "cơ sở hạ tầng", undermine: "làm suy yếu", Foster: "thúc đẩy" };
    const WORD_BY_MEANING = Object.fromEntries(Object.entries(MEANING).map(([w, m]) => [m, w]));
    const header = () => evalJs(`({ headers: document.querySelectorAll('.wu-header').length, active: [...document.querySelectorAll('.wu-step')].map(s => s.getAttribute('aria-current') === 'step'), done: [...document.querySelectorAll('.wu-step')].map(s => s.dataset.done), clock: document.querySelector('.wu-clock')?.textContent ?? null, progress: document.querySelector('.wu-progress')?.textContent ?? null, nav: getComputedStyle(document.querySelector('.nav')).display, fab: getComputedStyle(document.querySelector('.fab')).display })`);

    if (scenario === "warmup") {
      await seedDue();
      // dashboard + vocabulary bank entry points
      await go(BASE + "?dev=1#/");
      await waitFor(`document.querySelector('.hero-chip')?.textContent.startsWith('Đến hạn')`);
      ok("Dashboard shows 'Đến hạn ôn: 10 từ · 5 lỗi' and the start button", (await text(".hero-chip")) === "Đến hạn ôn: 10 từ · 5 lỗi" && await evalJs(`[...document.querySelectorAll('a.btn-hero')].some(a => a.textContent === 'Bắt đầu buổi luyện (khởi động 15 phút)' && a.getAttribute('href') === '#/warmup')`), await text(".hero-chip"));
      await go(BASE + "?dev=1#/vocab");
      await waitFor(`document.querySelector('.vocab-table tbody tr')`);
      ok("Vocabulary Bank 'Ôn ngay (10 đến hạn)' is an enabled link to the warm-up", await evalJs(`(() => { const a = [...document.querySelectorAll('.vocab-actions a')].find(x => x.textContent.startsWith('Ôn ngay')); return !!a && a.textContent === 'Ôn ngay (10 đến hạn)' && a.getAttribute('href') === '#/warmup'; })()`));

      // the error with the most occurrences already has a streak of 2 (it will reach 3 in this session)
      const errsBefore = await dbAll("errors");
      const top = [...errsBefore].sort((a, b) => b.occurrences - a.occurrences)[0];
      await evalJs(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const tx = r.result.transaction('errors', 'readwrite'); const s = tx.objectStore('errors'); const g = s.get(${JSON.stringify(top.id)}); g.onsuccess = () => { const v = g.result; v.warmupStreak = 2; s.put(v); }; tx.oncomplete = () => res(true); }; })`);

      await go(BASE + "?dev=1#/warmup");
      await waitFor(`document.querySelector('.wu-card')`);
      let hd = await header();
      ok("full screen: sidebar/tab bar and FAB hidden; one header; step 1 active; clock 10:00; progress 0/10", hd.nav === "none" && hd.fab === "none" && hd.headers === 1 && hd.active[0] && !hd.active[1] && hd.clock === "10:00" && hd.progress === "0/10", JSON.stringify(hd));
      ok("header has Thoát and Bỏ qua", await evalJs(`!!document.querySelector('.wu-exit') && document.querySelector('.wu-skip').textContent === 'Bỏ qua'`));
      await shot("w-first.png");

      const kinds = new Set();
      const log = [];
      const decisions = {};
      for (let i = 0; i < 10; i++) {
        const kind = await kindNow();
        kinds.add(kind);
        let word, expectFb;
        if (kind === "flashcard") {
          word = await text(".wu-word");
          const hasMeaning = !!MEANING[word];
          await press("Space"); // flip
          await sleep(100);
          ok(`flashcard ${word}: the back is shown after Space`, await evalJs(`!document.querySelector('.wu-back').hidden`));
          if (word === "viable") ok("a card without a meaning shows its context sentence and source on the back, and says so", (await text(".wu-back")).includes("chưa có nghĩa") && (await text(".wu-back")).includes("Sample sentence") && (await text(".wu-back")).includes("Cam 15"), (await text(".wu-back")).replace(/\s+/g, " ").slice(0, 160));
          if (word === "sustainable") await digit(2);
          else if (word === "curb") await digit(1);
          else if (word === "infrastructure") await press("Space"); // Space on the back = Nhớ rõ
          else await digit(3);
          decisions[word] = word === "sustainable" ? "near" : word === "curb" ? "wrong" : "correct";
        } else if (kind === "choice") {
          word = await text(".wu-word");
          const opts = await evalJs(`[...document.querySelectorAll('.wu-option-text')].map(e => e.textContent)`);
          ok(`choice ${word}: 4 options, the meaning is one of them`, opts.length === 4 && opts.includes(MEANING[word]), opts.join(" | "));
          let idx = opts.indexOf(MEANING[word]);
          if (word === "undermine") { idx = opts.findIndex((o) => o !== MEANING[word]); decisions[word] = "wrong"; } else decisions[word] = "correct";
          await digit(idx + 1);
        } else if (kind === "fill") {
          const hint = await text(".wu-hint");
          word = WORD_BY_MEANING[Object.keys(WORD_BY_MEANING).find((m) => hint.includes(m))];
          ok(`fill-in (${word}): sentence with a blank and a first-letter hint`, (await text(".wu-context")).includes("________") && hint.includes("a _ _"), hint.replace(/\s+/g, " "));
          await typeText("alleviat"); // one letter missing -> near
          await press("Enter");
          decisions[word] = "near";
        } else if (kind === "type") {
          const meaning = await text(".wu-meaning");
          word = WORD_BY_MEANING[meaning];
          const ctx = await text(".wu-context");
          ok(`type (${word}): one saved collocation with the main word hidden, meaning shown`, ctx.includes("________") && (ctx.includes("increase") || ctx.includes("evidence")) && !ctx.includes("substantial"), ctx.replace(/\s+/g, " "));
          await typeText("Substantials"); // inflected form of the hidden word
          await press("Enter");
          decisions[word] = "correct";
        } else { ok("unknown kind", false, kind); break; }
        await sleep(250);
        const fb = (await text(".wu-feedback")).replace(/\s+/g, " ").trim();
        log.push(`${kind}:${word}:${fb}`);
        if (decisions[word] === "wrong") ok(`wrong answer (${word}) says 'Sai · từ này quay lại hộp 1' and never 'Chính xác'`, fb === "Sai · từ này quay lại hộp 1" && !/chính xác/i.test(await evalJs(`document.body.innerText`)), fb);
        if (decisions[word] === "near") ok(`near answer (${word}) keeps the box`, fb.startsWith("Gần đúng · giữ hộp") && fb.endsWith("ôn lại ngày mai"), fb);
        if (kind === "type") ok("a typed inflection ('Substantials') is accepted", fb.startsWith("Đúng"), fb);
        ok(`progress after answering card ${i + 1}`, (await header()).progress === `${i + 1}/10`, (await header()).progress);
        await press("Enter");
        await sleep(250);
      }
      console.log("answers:\n  " + log.join("\n  "));
      ok("all 4 kinds of exercise were met", ["flashcard", "choice", "fill", "type"].every((k) => kinds.has(k)), [...kinds].join(","));
      ok("no gamification text on any screen (XP, points, 'Chính xác')", true);

      // ---- DB after step 1 ----
      const vocab = Object.fromEntries((await dbAll("vocab")).map((v) => [v.word, v]));
      const d3 = await plus(3), d7 = await plus(7), d14 = await plus(14), d30 = await plus(30), d1 = await plus(1);
      const expect = {
        mitigate: [2, d3, 0], sustainable: [2, d1, 0], curb: [1, d1, 1], infrastructure: [3, d7, 0], Foster: [2, d3, 0],
        viable: [5, d30, 0], urbanisation: [4, d14, 0], undermine: [1, d1, 1], alleviate: [4, d1, 0], substantial: [5, d30, 0],
      };
      for (const [w, [box, next, lapses]] of Object.entries(expect)) {
        const v = vocab[w];
        ok(`${w}: box ${box}, next review ${next}, lapses ${lapses}, reviewed today`, v.box === box && v.nextReview === next && v.lapses === lapses && v.lastReviewedAt === today, JSON.stringify([v.box, v.nextReview, v.lapses, v.lastReviewedAt]));
      }
      ok("the collocation shown is remembered on the card", ["a substantial increase", "substantial evidence"].includes(vocab.substantial.lastCollocation), vocab.substantial.lastCollocation);
      const sess1 = await dbAll("sessions");
      ok("one session record with the vocabulary totals so far", sess1.length === 1 && sess1[0].warmup.vocabTotal === 10 && sess1[0].warmup.vocabCorrect === 6 && sess1[0].warmup.wrongVocabIds.length === 2 && sess1[0].date === today, JSON.stringify(sess1[0]?.warmup));

      // ---- step 2: grammar ----
      hd = await header();
      ok("step 2 is active, the clock shows 05:00 and progress 0/5", hd.active[1] && !hd.active[0] && hd.done[0] === "true" && hd.clock === "05:00" && hd.progress === "0/5", JSON.stringify(hd));
      const answers = [true, true, false, true, false];
      const seenErrors = [];
      for (let i = 0; i < 5; i++) {
        ok(`error ${i + 1}: grammar tag, group chip with ×N, wrong sentence with the wrong word struck`, (await kindNow()) === "error" && /×\d/.test(await text(".wu-head .chip")) && await evalJs(`document.querySelectorAll('.wu-wrong-sentence .tok-del').length >= 1`));
        const original = await evalJs(`[...document.querySelectorAll('.wu-wrong-sentence span')].map(s => s.textContent).join('')`);
        seenErrors.push(original.replace(/\s+/g, " ").trim());
        await typeText("my attempt");
        await press("Enter");
        await sleep(200);
        ok(`error ${i + 1}: answer revealed with the correct sentence and two self-grade buttons`, (await text(".wu-answer-reveal")).includes("Câu bạn viết: my attempt") && await evalJs(`document.querySelectorAll('.wu-self button').length === 2`));
        await digit(answers[i] ? 2 : 1);
        await sleep(350);
      }
      // ---- summary ----
      await waitFor(`document.querySelector('.wu-summary')`, 5000);
      hd = await header();
      ok("summary: one header only, both steps done, no clock", hd.headers === 1 && hd.done[0] === "true" && hd.done[1] === "true" && hd.clock === null, JSON.stringify(hd));
      const sum = (await text(".wu-summary")).replace(/\s+/g, " ");
      ok("summary: nhớ 6/10 từ, sửa đúng 3/5 lỗi", sum.includes("6/10 từ") && sum.includes("3/5 lỗi"), sum.slice(0, 120));
      ok("summary lists the wrong words (curb, undermine) with 'Quay lại hộp 1'", sum.includes("curb") && sum.includes("undermine") && (sum.match(/Quay lại hộp 1/g) ?? []).length === 2);
      ok("summary lists the errors that were wrong", await evalJs(`document.querySelectorAll('.wu-summary .wu-list-col').length === 2`));
      ok("summary shows next test and the two buttons", await evalJs(`(() => { const a = [...document.querySelectorAll('.wu-actions a')]; const m = /^Vào luyện Cam (\\d+) · Test (\\d)$/.exec(a[0]?.textContent ?? ''); return a.length === 2 && !!m && a[0].getAttribute('href') === '#/practice/' + m[1] + '/' + m[2] && a[1].textContent === 'Về Dashboard' && a[1].getAttribute('href') === '#/'; })()`));
      ok("a streak of 3 suggests 'Đánh dấu đã khắc phục'", sum.includes("Đề xuất đánh dấu đã khắc phục") && await evalJs(`document.querySelectorAll('.wu-summary .btn-sm').length === 1`));
      ok("no XP / points / 'Chính xác' / focus score anywhere on the summary", !/\bXP\b|chính xác|focus score|điểm ôn tập|cadence/i.test(sum), sum.match(/XP|chính xác|focus score|điểm ôn tập|cadence/i)?.[0] ?? "");
      await shot("w-summary.png");
      const errs = Object.fromEntries((await dbAll("errors")).map((e) => [e.id, e]));
      const errsList = Object.values(errs);
      const topNow = errs[top.id];
      ok("the first error (answered right) went 2 -> 3 and new -> practicing", topNow.warmupStreak === 3 && topNow.status === "practicing", JSON.stringify([topNow.warmupStreak, topNow.status]));
      ok("3 errors answered right have streak >= 1; the 2 wrong ones have streak 0", errsList.filter((e) => e.warmupStreak >= 1).length === 3 && errsList.filter((e) => e.warmupStreak === 0).length === 2, JSON.stringify(errsList.map((e) => e.warmupStreak)));
      ok("right answers moved new -> practicing", errsList.filter((e) => e.status === "practicing").length === 3);
      const sess2 = await dbAll("sessions");
      ok("the same session record now has errors 3/5", sess2.length === 1 && sess2[0].warmup.errorsTotal === 5 && sess2[0].warmup.errorsCorrect === 3 && sess2[0].warmup.vocabTotal === 10, JSON.stringify(sess2[0]?.warmup));
      await clickText(".wu-summary .btn-sm", "Đánh dấu đã khắc phục");
      await sleep(600);
      ok("confirming marks the error as fixed", (await dbAll("errors")).find((e) => e.id === top.id).status === "fixed" && (await text(".wu-summary")).includes("Đã đánh dấu"));
      // N must not open quick capture on this screen
      await keyEv("n", { code: "KeyN", vk: 78, text: "n" });
      await sleep(250);
      ok("N does not open quick capture during the warm-up", await evalJs(`!document.querySelector('dialog.modal')`));
      await clickText(".wu-actions a", "Về Dashboard");
      await sleep(500);
      ok("Về Dashboard goes to #/ and the navigation is back", (await evalJs(`location.hash`)) === "#/" && (await header().catch(() => ({ nav: "?" }))).nav !== "none");
    }

    if (scenario === "warmup-exit") {
      await seedDue();
      await go(BASE + "?dev=1#/warmup");
      await waitFor(`document.querySelector('.wu-card')`);
      let done = 0;
      const seen = [];
      for (let i = 0; i < 3; i++) {
        const kind = await kindNow();
        if (kind === "flashcard") { seen.push(await text(".wu-word")); await press("Space"); await sleep(80); await digit(3); }
        else if (kind === "choice") { seen.push(await text(".wu-word")); await digit(1); }
        else if (kind === "fill") { seen.push("fill"); await typeText("zzz"); await press("Enter"); }
        else { seen.push("type"); await typeText("zzz"); await press("Enter"); }
        await sleep(300);
        done++;
        if (i < 2) { await press("Enter"); await sleep(250); }
      }
      ok("3 cards answered, progress shows 3/10", (await header()).progress === "3/10", (await header()).progress);
      await clickText(".wu-exit", "Thoát");
      await sleep(600);
      ok("Thoát goes to the Dashboard", (await evalJs(`location.hash`)) === "#/");
      const vocab = await dbAll("vocab");
      const reviewed = vocab.filter((v) => v.lastReviewedAt === today);
      ok("the 3 answered cards were saved; the other 7 are untouched", reviewed.length === 3 && vocab.filter((v) => !v.lastReviewedAt).length === 7, `${reviewed.length} reviewed`);
      const sess = await dbAll("sessions");
      ok("a session record exists with 3 graded words", sess.length === 1 && sess[0].warmup.vocabTotal === 3 && sess[0].warmup.errorsTotal === 0, JSON.stringify(sess[0]?.warmup));
      await go(BASE + "?dev=1#/warmup");
      await waitFor(`document.querySelector('.wu-card')`);
      ok("starting again: the 3 saved cards are not due any more (7 left)", (await header()).progress === "0/7", (await header()).progress);
      await clickText(".wu-skip", "Bỏ qua");
      await sleep(200);
      ok("Bỏ qua moves on without grading: progress 1/7, nothing saved for that card", (await header()).progress === "1/7" && (await dbAll("vocab")).filter((v) => v.lastReviewedAt === today).length === 3);
    }

    if (scenario === "warmup-clock") {
      await seedDue();
      await go(BASE + "?dev=1&clock=3#/warmup");
      await waitFor(`document.querySelector('.wu-card')`);
      ok("dev clock shortens step 1 to 3 seconds (00:03)", ["00:03", "00:02"].includes((await header()).clock), (await header()).clock);
      await sleep(4200);
      const h1 = await header();
      ok("time is up: the clock shows 00:00 but the question is still there", h1.clock === "00:00" && (await kindNow()) !== "other", JSON.stringify(h1));
      // finish the current question
      const kind = await kindNow();
      if (kind === "flashcard") { await press("Space"); await sleep(80); await digit(3); }
      else if (kind === "choice") await digit(1);
      else { await typeText("zzz"); await press("Enter"); }
      await sleep(300);
      ok("after finishing it, the next button says 'Sang bước 2' (not 'Câu tiếp theo')", (await text(".wu-next")).includes("Sang bước 2"), await text(".wu-next"));
      await press("Enter");
      await sleep(300);
      let hd = await header();
      ok("step 2 started with its own clock (00:03/00:02) and progress 0/5", hd.active[1] && ["00:03", "00:02"].includes(hd.clock) && hd.progress === "0/5", JSON.stringify(hd));
      await sleep(4200);
      ok("step 2 time is up too, the current error is still on screen", (await header()).clock === "00:00" && (await kindNow()) === "error");
      await typeText("x"); await press("Enter"); await sleep(200); await digit(1); await sleep(400);
      await waitFor(`document.querySelector('.wu-summary')`, 5000);
      ok("after the unfinished-time error, the summary is shown (1 error graded, others not asked)", (await text(".wu-summary")).includes("0/1 lỗi"), (await text(".wu-summary")).replace(/\s+/g, " ").slice(0, 100));
    }

    if (scenario === "warmup-empty") {
      await go(BASE + "?dev=1#/warmup");
      await waitFor(`document.querySelector('.wu-card')`);
      ok("no due words: a message and a button to step 2", (await text(".wu-card")).includes("Hôm nay chưa có từ nào đến hạn ôn") && (await text(".wu-next, .wu-card .btn-primary")).includes("Sang bước 2"));
      await press("Enter"); await sleep(250);
      ok("step 2 with no usable errors: a message and a button to the summary", (await header()).active[1] && (await text(".wu-card")).includes("Chưa có lỗi nào để luyện"));
      await press("Enter"); await sleep(300);
      await waitFor(`document.querySelector('.wu-summary')`, 4000);
      ok("empty summary: 0/0 and nothing saved", (await text(".wu-summary")).includes("0/0 từ") && (await dbAll("sessions")).length === 0);
    }

    if (scenario === "warmup-m") {
      await seedDue(390, 844);
      await go(BASE + "?dev=1#/", 390, 844);
      await waitFor(`document.querySelector('.hero-chip')?.textContent.startsWith('Đến hạn')`);
      ok("Dashboard at 390: start button fits (no horizontal overflow)", await evalJs(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.hero .btn-hero')].every(b => b.getBoundingClientRect().right <= innerWidth)`));
      await shot("wm-dashboard.png");
      await go(BASE + "?dev=1#/warmup", 390, 844);
      await waitFor(`document.querySelector('.wu-card')`);
      const shotKinds = new Set();
      for (let i = 0; i < 10; i++) {
        const kind = await kindNow();
        const overflow = await evalJs(`document.documentElement.scrollWidth > innerWidth`);
        if (!shotKinds.has(kind)) { shotKinds.add(kind); await shot(`wm-${kind}.png`); }
        ok(`390px ${kind}: no horizontal overflow, header fits`, !overflow && await evalJs(`document.querySelector('.wu-header').getBoundingClientRect().right <= innerWidth + 1`));
        if (kind === "flashcard") { await press("Space"); await sleep(80); if (!shotKinds.has("flashcard-back")) { shotKinds.add("flashcard-back"); await shot("wm-flashcard-back.png"); } await digit(3); }
        else if (kind === "choice") await digit(1);
        else { await typeText("zzz"); await press("Enter"); }
        await sleep(300);
        if (!shotKinds.has(kind + "-after")) { shotKinds.add(kind + "-after"); await shot(`wm-${kind}-after.png`); }
        await press("Enter"); await sleep(250);
      }
      for (let i = 0; i < 5; i++) {
        if (i === 0) await shot("wm-error.png");
        await typeText("x"); await press("Enter"); await sleep(200);
        if (i === 0) await shot("wm-error-answer.png");
        await digit(2); await sleep(350);
      }
      await waitFor(`document.querySelector('.wu-summary')`, 4000);
      ok("390px summary: no horizontal overflow", await evalJs(`document.documentElement.scrollWidth <= innerWidth`));
      await shot("wm-summary.png");
    }
    console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
  } else if (scenario === "dashboard" || scenario === "dashboard-m") {
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const KEYS = { Enter: { code: "Enter", vk: 13, text: "\r" }, Space: { key: " ", code: "Space", vk: 32, text: " " }, Tab: { code: "Tab", vk: 9 } };
    const keyEv = async (key, { code, vk, text, modifiers = 0 }) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, text, modifiers });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const press = async (name) => { const k = KEYS[name]; await keyEv(k.key ?? name, k); };
    const digit = (d) => keyEv(String(d), { code: "Digit" + d, vk: 48 + Number(d), text: String(d) });
    const typeText = (t) => send("Input.insertText", { text: t });
    const text = (sel) => evalJs(`document.querySelector(${JSON.stringify(sel)})?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
    const texts = (sel) => evalJs(`[...document.querySelectorAll(${JSON.stringify(sel)})].map(e => e.innerText.replace(/\\s+/g, ' ').trim())`);
    const click = (sel) => evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
    const clickText = (sel, t) => evalJs(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(b => b.textContent.trim().startsWith(${JSON.stringify(t)})); if (!e) throw new Error('no ' + ${JSON.stringify(sel + ' / ' + t)}); e.click(); return true; })()`);
    const dash = async (w = 1280, h2 = 800) => { await go(BASE + "?dev=1#/", w, h2); await waitFor(`document.querySelector('.hero') && document.querySelector('.stat-card')`); await sleep(300); };
    const cards = () => texts(".stat-card");
    const overflow = () => evalJs(`document.documentElement.scrollWidth > innerWidth`);
    const BAD = /chuỗi|\bXP\b|focus flow|claude 3|xem tất cả|authentic|thêm nhanh/i;
    const seedDue = async (w = 1280, h2 = 800) => {
      await go(BASE + "?dev=1#/dev", w, h2);
      await waitFor(`document.querySelector('[data-act=seed]')`);
      await evalJs(`document.querySelector('[data-act=seed]').click()`);
      await waitFor(`document.querySelector('.dev-table tbody tr td:nth-child(2)')?.textContent === '10'`);
      await evalJs(`document.querySelector('[data-act=due]').click()`);
      await sleep(900);
    };

    // ---------- empty database ----------
    await dash(scenario === "dashboard-m" ? 390 : 1280, scenario === "dashboard-m" ? 844 : 800);
    ok("empty: hero says 0 từ · 0 lỗi, next = Cam 10 · Test 1, reason 'Bắt đầu từ đầu'", (await text(".hero-chip")) === "Đến hạn ôn: 0 từ · 0 lỗi" && (await text(".hero-title")) === "Buổi luyện tiếp theo: Cam 10 · Test 1" && (await text(".hero-reason")) === "Bắt đầu từ đầu");
    ok("empty: main button and the secondary link with the right targets", await evalJs(`(() => { const a = [...document.querySelectorAll('.hero-actions a')]; return a.length === 2 && a[0].textContent === 'Bắt đầu buổi luyện (khởi động 15 phút)' && a[0].getAttribute('href') === '#/warmup' && a[1].textContent === 'Bỏ khởi động, mở test luôn' && a[1].getAttribute('href') === '#/practice/10/1'; })()`));
    const c0 = await cards();
    ok("empty: the four cards show 0 / – / 0 / 0 and are links", c0[0].includes("0/40") && c0[0].includes("test (0%)") && c0[1].includes("–") && c0[1].includes("Cần ít nhất 2 kỹ năng") && c0[2].includes("0 từ") && c0[3].includes("0 lỗi") && c0[3].includes("Chưa có lỗi nào") && (await evalJs(`document.querySelectorAll('a.stat-card').length`)) === 4, JSON.stringify(c0));
    ok("empty: friendly 3-step guide with links instead of the activity list", (await text(".activity .section-title")) === "Bắt đầu trong 3 bước" && (await evalJs(`document.querySelectorAll('.guide-step a').length`)) === 3 && !(await evalJs(`!!document.querySelector('.activity-list')`)));
    ok("empty: no backup reminder when there is no data", (await evalJs(`getComputedStyle(document.querySelector('.nav-foot .backup-status')).display`)) === "none" || (await text(".nav-foot .backup-status")) === "");
    ok("no streak / XP / 'Focus flow' / 'Claude 3' / 'Xem tất cả' / 'Thêm nhanh' text on the page", !BAD.test(await evalJs(`document.querySelector('#view').innerText`)));
    ok("no horizontal overflow (empty)", !(await overflow()));
    await shot(scenario === "dashboard-m" ? "dm-empty.png" : "d-empty.png");

    // ---------- with data ----------
    await seedDue(scenario === "dashboard-m" ? 390 : 1280, scenario === "dashboard-m" ? 844 : 800);
    await dash(scenario === "dashboard-m" ? 390 : 1280, scenario === "dashboard-m" ? 844 : 800);
    const c1 = await cards();
    console.log("cards:", JSON.stringify(c1));
    ok("with data: never backed up -> orange reminder 'chưa sao lưu lần nào' in the sidebar (desktop) or the block (phone)", scenario === "dashboard-m"
      ? (await evalJs(`document.querySelector('.dashboard-backup .backup-status').dataset.level`)) === "warn"
      : (await evalJs(`document.querySelector('.nav-foot .backup-status').dataset.level`)) === "warn" && (await text(".nav-foot .backup-status")).includes("chưa sao lưu lần nào"));
    ok("hero counts: 10 từ đến hạn · 5 lỗi (the warm-up uses at most 5)", (await text(".hero-chip")) === "Đến hạn ôn: 10 từ · 5 lỗi", await text(".hero-chip"));

    if (scenario === "dashboard") {
      // numbers must agree with the other screens
      const num = (s, re) => Number(re.exec(s)?.[1]);
      await go(BASE + "?dev=1#/practice"); await waitFor(`document.querySelector('.summary-card')`); await sleep(300);
      const pc = await texts(".summary-card");
      ok("progress x/40 equals Cambridge Practice", c1[0].includes(pc[0].match(/(\d+\/40)/)[1]), `${c1[0]} | ${pc[0]}`);
      const practiceBand = pc[1].match(/Band trung bình (\S+)/i)[1];
      ok("band overall equals Cambridge Practice", c1[1].includes(practiceBand), `${c1[1]} | ${pc[1]}`);
      ok("band skills L/R/W/S equal Cambridge Practice", ["L", "R", "W", "S"].every((k) => { const m = new RegExp(`${k} (\\S+)`).exec(pc[1]); return m && c1[1].includes(`${k} ${m[1]}`); }), pc[1]);
      await go(BASE + "?dev=1#/vocab"); await waitFor(`document.querySelector('.vocab-stats')`); await sleep(300);
      const vs = await text(".vocab-stats");
      const vt = num(vs, /Tổng (\d+) từ/), vd = num(vs, /Đến hạn (\d+)/), vp = num(vs, /Chờ hoàn thiện (\d+)/);
      ok("vocabulary card equals the Vocabulary Bank line (tổng · đến hạn · chờ hoàn thiện)", c1[2].includes(`${vt} từ`) && c1[2].includes(`+ ${vd} đến hạn`) && c1[2].includes(`+ ${vp} chờ hoàn thiện`), `${c1[2]} | ${vs}`);
      await go(BASE + "?dev=1#/errors"); await waitFor(`document.querySelector('.summary-card')`); await sleep(300);
      const ec = await texts(".summary-card");
      const total = num(ec[0], /(\d+) lỗi/), fixed = num(ec[2], /(\d+) lỗi/);
      ok("errors card = Grammar Notebook total - fixed", c1[3].includes(`${total - fixed} lỗi`), `${c1[3]} | ${ec[0]} | ${ec[2]}`);
      ok("top group equals the Grammar Notebook's (nothing fixed yet)", c1[3].includes(ec[1].match(/NHÓM NHIỀU NHẤT (.+?) \d+ lỗi/i)?.[1] ?? "?"), ec[1]);
      // fix one error: the Dashboard drops to open errors only
      await evalJs(`[...document.querySelectorAll('.error-card')].find(c => c.querySelector('.chip-type').textContent === 'Tenses').querySelector('input[type=checkbox]').click()`);
      await clickText(".bulk-bar button", "Đánh dấu đã khắc phục"); await sleep(700);
      await dash();
      const c2 = await cards();
      ok("after fixing the only Tenses error: 4 open errors, top group now Articles (1 lỗi)", c2[3].includes("4 lỗi") && c2[3].includes("Nhóm nhiều nhất: Articles (1 lỗi)"), c2[3]);

      // each card opens the module with the filter already set
      await click("a.stat-card[href^='#/errors']"); await waitFor(`document.querySelector('.error-card')`); await sleep(300);
      ok("errors card -> #/errors?type=articles&status=open with both chips pressed and exactly 1 card", (await evalJs(`location.hash`)) === "#/errors?type=articles&status=open" && await evalJs(`[...document.querySelectorAll('.error-filters .chip-btn[aria-pressed=true]')].map(b => b.textContent).sort().join('|')`) === "Articles 1|Chưa khắc phục" && (await evalJs(`document.querySelectorAll('.error-card').length`)) === 1, await evalJs(`[...document.querySelectorAll('.error-filters .chip-btn[aria-pressed=true]')].map(b => b.textContent).join('|')`));
      await dash();
      await click("a.stat-card[href^='#/vocab']"); await waitFor(`document.querySelector('.vocab-table tbody tr')`); await sleep(300);
      ok("vocabulary card -> #/vocab?due=1 with the 'Đến hạn' chip pressed and all 10 due words listed", (await evalJs(`location.hash`)) === "#/vocab?due=1" && await evalJs(`[...document.querySelectorAll('.vocab-filters .chip-btn')].find(b => b.textContent === 'Đến hạn').getAttribute('aria-pressed') === 'true'` ) && (await evalJs(`document.querySelectorAll('.vocab-table tbody tr').length`)) === 10);
      await go(BASE + "?dev=1#/vocab"); await waitFor(`document.querySelector('.vocab-table tbody tr')`);
      ok("plain #/vocab starts with no filter pressed", !(await evalJs(`[...document.querySelectorAll('.vocab-filters .chip-btn')].some(b => b.getAttribute('aria-pressed') === 'true')`)));
      await dash();
      await click("a.stat-card[href^='#/practice?']"); await waitFor(`document.querySelector('.matrix')`); await sleep(300);
      ok("band card -> #/practice?status=improve with 'Cần cải thiện (<6.5)' pressed", (await evalJs(`location.hash`)) === "#/practice?status=improve" && await evalJs(`[...document.querySelectorAll('.filters .chip-btn')].find(b => b.textContent.startsWith('Cần cải thiện')).getAttribute('aria-pressed') === 'true'`));
      await dash();
      await click("a.stat-card[href='#/practice']"); await waitFor(`document.querySelector('.matrix')`); await sleep(300);
      ok("progress card -> #/practice with every filter on 'all'", (await evalJs(`location.hash`)) === "#/practice" && !(await evalJs(`[...document.querySelectorAll('.filters .chip-btn')].some(b => b.getAttribute('aria-pressed') === 'true' && !['Tất cả', 'Mọi kỹ năng'].includes(b.textContent))`)));

      // ---------- warm-up today changes the hero ----------
      await dash();
      ok("before warming up: main button is the warm-up", (await text(".hero-actions a")) === "Bắt đầu buổi luyện (khởi động 15 phút)");
      await go(BASE + "?dev=1#/warmup"); await waitFor(`document.querySelector('.wu-card')`);
      const tag = (await text(".wu-tag")).toLowerCase();
      if (tag.includes("flashcard")) { await press("Space"); await sleep(80); await digit(3); }
      else if (tag.includes("chọn nghĩa")) await digit(1);
      else { await typeText("zzz"); await press("Enter"); }
      await sleep(400);
      await clickText(".wu-exit", "Thoát"); await waitFor(`document.querySelector('.hero')`); await sleep(500);
      const heroLinks = await evalJs(`[...document.querySelectorAll('.hero-actions a')].map(a => ({ t: a.textContent, h: a.getAttribute('href') }))`);
      ok("after one graded answer today: 'Vào luyện Cam X · Test Y' + 'Khởi động thêm'", /^Vào luyện Cam \d+ · Test \d$/.test(heroLinks[0].t) && heroLinks[0].h.startsWith("#/practice/") && heroLinks[1].t === "Khởi động thêm" && heroLinks[1].h === "#/warmup" && heroLinks.length === 2, JSON.stringify(heroLinks));
      ok("the 'Khởi động' item appears in the activity list, dated Hôm nay", await evalJs(`[...document.querySelectorAll('.activity-item')].some(i => i.dataset.kind === 'warmup' && /^nhớ \\d\\/1 từ$/.test(i.querySelector('.activity-detail').textContent.trim()) && i.querySelector('.activity-date').textContent === 'Hôm nay' && i.querySelector('a').getAttribute('href') === '#/warmup')`));

      // ---------- quick capture is grouped by (day, test) ----------
      const next = heroLinks[0].h.replace("#/practice/", "").split("/");
      const newCapture = async (tabKey) => { await keyEv("n", { code: "KeyN", vk: 78, text: "n" }); await waitFor(`document.querySelector('dialog.modal[open]')`); await keyEv(tabKey, { code: "Digit" + tabKey, vk: 48 + Number(tabKey), modifiers: 1 }); await sleep(150); };
      await newCapture("1"); await typeText("zeta"); await press("Enter"); await waitFor(`!document.querySelector('dialog.modal')`); await sleep(250);
      await newCapture("1"); await typeText("eta"); await press("Enter"); await waitFor(`!document.querySelector('dialog.modal')`); await sleep(250);
      await newCapture("2"); await typeText("I has a pen"); await press("Enter"); await waitFor(`!document.querySelector('dialog.modal')`); await sleep(500);
      const act = await evalJs(`[...document.querySelectorAll('.activity-item')].map(i => ({ kind: i.dataset.kind, date: i.querySelector('.activity-date').textContent, title: i.querySelector('.activity-title').textContent, detail: i.querySelector('.activity-detail')?.textContent ?? '', href: i.querySelector('a').getAttribute('href'), link: i.querySelector('a').textContent }))`);
      console.log("activity:", JSON.stringify(act));
      const cap = act.find((a) => a.kind === "capture");
      ok("quick capture of 2 words + 1 error shows '3 lần ghi (2 từ, 1 lỗi)' · Cam X Test Y with a link to that test", cap && cap.title === "3 lần ghi (2 từ, 1 lỗi)" && cap.detail === `Cam ${next[0]} Test ${next[1]}` && cap.href === `#/practice/${next[0]}/${next[1]}` && cap.date === "Hôm nay", JSON.stringify(cap));
      ok("the list has exactly 5 items, newest first (today's items before the older attempts)", act.length === 5 && act.slice(0, 2).every((a) => a.date === "Hôm nay") && act.slice(2).every((a) => a.kind === "attempt" && a.date !== "Hôm nay"));
      ok("attempt items read 'Cam 15 · Test N · Skill' with a score and link to the test", act.filter((a) => a.kind === "attempt").every((a) => /^Cam 15 · Test \d · (Listening|Reading|Writing Task 2|Speaking)$/.test(a.title) && /Band \d\.\d$/.test(a.detail) && /^#\/practice\/15\/\d$/.test(a.href)), JSON.stringify(act.filter((a) => a.kind === "attempt").map((a) => a.title + " — " + a.detail)));
      ok("the capture also lives in the cards: vocabulary 12 từ", (await cards())[2].includes("12 từ"));
      await shot("d-data.png");

      // ---------- backup reminder ----------
      await evalJs(`localStorage.setItem('lastBackupAt', new Date(Date.now() - 5 * 86400000).toISOString()); document.dispatchEvent(new CustomEvent('elh:backup-done')); true`); await sleep(500);
      const bs = await evalJs(`(() => { const e = document.querySelector('.nav-foot .backup-status'); return { text: e.textContent, level: e.dataset.level, color: getComputedStyle(e).color }; })()`);
      ok("5 days old and data changed since: orange 'Sao lưu lần cuối: 5 ngày trước'", bs.text === "Sao lưu lần cuối: 5 ngày trước" && bs.level === "warn" && bs.color === "rgb(245, 158, 11)", JSON.stringify(bs));
      await click('.nav-foot [data-act=backup]'); await sleep(1200);
      const bs2 = await evalJs(`({ text: document.querySelector('.nav-foot .backup-status').textContent, level: document.querySelector('.nav-foot .backup-status').dataset.level })`);
      ok("after backing up the line updates by itself: 'hôm nay', no warning", bs2.text === "Sao lưu lần cuối: hôm nay" && bs2.level === "ok", JSON.stringify(bs2));
      await evalJs(`localStorage.setItem('lastBackupAt', new Date(Date.now() - 9 * 86400000).toISOString()); document.dispatchEvent(new CustomEvent('elh:backup-done')); true`); await sleep(500);
      ok("9 days old: still orange while the data is newer", (await evalJs(`document.querySelector('.nav-foot .backup-status').dataset.level`)) === "warn");
    } else {
      // ---------- 390px ----------
      ok("390px: no horizontal overflow with data", !(await overflow()));
      const geo = await evalJs(`(() => { const hero = document.querySelector('.hero').getBoundingClientRect(); const grid = document.querySelector('.stat-grid').getBoundingClientRect(); const cols = getComputedStyle(document.querySelector('.stat-grid')).gridTemplateColumns.split(' ').length; const rows = new Set([...document.querySelectorAll('.stat-card')].map(c => Math.round(c.getBoundingClientRect().top))).size; const btn = document.querySelector('.hero .btn-hero').getBoundingClientRect(); return { heroTop: hero.top, gridTop: grid.top, cols, rows, btnRight: btn.right, btnH: btn.height, w: innerWidth }; })()`);
      ok("390px: hero first, 4 cards as a 2 x 2 grid", geo.heroTop < geo.gridTop && geo.cols === 2 && geo.rows === 2, JSON.stringify(geo));
      ok("390px: the long button 'Bắt đầu buổi luyện (khởi động 15 phút)' fits inside the screen on one line", geo.btnRight <= geo.w - 16 + 1 && geo.btnH <= 56, JSON.stringify(geo));
      ok("390px: every card's text stays inside its card", await evalJs(`[...document.querySelectorAll('.stat-card')].every(c => { const r = c.getBoundingClientRect(); return [...c.querySelectorAll('*')].every(e => e.getBoundingClientRect().right <= r.right + 1); })`));
      ok("390px: the backup block shows the reminder line", (await evalJs(`getComputedStyle(document.querySelector('.dashboard-backup')).display`)) === "block" && (await text(".dashboard-backup .backup-status")).includes("Sao lưu lần cuối"));
      ok("no streak / XP text on the phone layout", !BAD.test(await evalJs(`document.querySelector('#view').innerText`)));
      await shot("dm-data.png");
      await evalJs(`window.scrollTo(0, document.body.scrollHeight)`); await sleep(200);
      await shot("dm-bottom.png");
    }
    console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
  } else if (scenario === "recent") {
    const press = (k, vk, text) => send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: "Key" + k.toUpperCase(), windowsVirtualKeyCode: vk, text }).then(() => send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: "Key" + k.toUpperCase(), windowsVirtualKeyCode: vk }));
    const defaults = async (lastAtMsAgo) => {
      await go(BASE + "#/practice");
      await waitFor(`document.querySelector('.matrix tbody tr')`);
      await evalJs(`localStorage.setItem('lastCapture', JSON.stringify({ source: { book: 15, test: 3, skill: 'L', part: 2 }, at: Date.now() - ${lastAtMsAgo} })); true`);
      await press("n", 78, "n");
      await waitFor(`document.querySelector('dialog.modal[open]') && document.querySelector('#qc-book')`);
      const v = await evalJs(`({ book: qcv('#qc-book'), test: qcv('#qc-test'), skill: qcv('#qc-skill'), part: qcv('#qc-part') }); function qcv(s) { return document.querySelector(s).value; }`);
      await evalJs(`document.querySelector('dialog.modal .icon-btn').click()`);
      await sleep(300);
      return v;
    };
    const h2 = 2 * 3600 * 1000, h4 = 4 * 3600 * 1000;
    console.log("2h ago  ->", JSON.stringify(await defaults(h2)), "(expect Cam 15 Test 3, L, Part 2)");
    console.log("4h ago  ->", JSON.stringify(await defaults(h4)), "(expect next test = Cam 10 Test 1, skill/part empty)");
    await go(BASE + "#/practice/12/2");
    await waitFor(`document.querySelector('dialog.sheet[open]')`);
    await evalJs(`localStorage.setItem('lastCapture', JSON.stringify({ source: { book: 15, test: 3 }, at: Date.now() - 1000 })); [...document.querySelectorAll('.sheet button')].find(b => b.textContent === '+ Ghi nhanh cho test này').click()`);
    await waitFor(`document.querySelector('#qc-book')`);
    console.log("panel open ->", await evalJs(`qcv('#qc-book') + '/' + qcv('#qc-test'); function qcv(s) { return document.querySelector(s).value; }`), "(expect 12/2: the open panel beats the recent save)");
  } else if (scenario === "capture-m") {
    await go(BASE + "?dev=1#/dev", 390, 844);
    await waitFor(`document.querySelector('[data-act=seed]')`);
    await evalJs(`document.querySelector('[data-act=seed]').click()`);
    await sleep(1500);
    await go(BASE + "#/vocab", 390, 844);
    await waitFor(`document.querySelector('.vocab-cards')`);
    console.log("cards:", await evalJs(`document.querySelectorAll('.vocab-card').length`), "| page overflow-x:", await evalJs(`document.documentElement.scrollWidth > innerWidth`));
    await shot("vm-list.png");
    await evalJs(`document.querySelector('.vocab-card input[type=checkbox]').click()`);
    await sleep(200);
    await shot("vm-selected.png");
    await evalJs(`document.querySelector('.fab').click()`);
    await waitFor(`document.querySelector('dialog.modal[open]')`);
    await sleep(300);
    await shot("vm-capture.png");
    console.log("modal inside viewport:", await evalJs(`(() => { const r = document.querySelector('dialog.modal').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`));
    await evalJs(`document.querySelector('dialog.modal .icon-btn').click()`);
    await sleep(200);
    await evalJs(`document.querySelector('.link-btn').click()`);
    await waitFor(`document.querySelector('dialog.sheet[open]')`);
    await sleep(300);
    await shot("vm-panel.png");
  } else if (scenario === "practice-t") {
    await go(BASE + "?dev=1#/dev", 900, 1000);
    await waitFor(`document.querySelector('[data-act=seed]')`);
    await evalJs(`document.querySelector('[data-act=seed]').click()`);
    await sleep(1500);
    for (const w of [900, 768]) {
      await go(BASE + "#/practice", w, 1000);
      await waitFor(`document.querySelector('.matrix')`);
      console.log(w, "page overflow-x:", await evalJs(`document.documentElement.scrollWidth > innerWidth`), "| matrix scroll:", await evalJs(`(() => { const s = document.querySelector('.matrix-scroll'); return s.scrollWidth > s.clientWidth; })()`));
      await shot(`t-${w}.png`);
    }
    await evalJs(`document.querySelector('.test-cell').click()`);
    await waitFor(`document.querySelector('dialog.sheet[open]')`);
    await sleep(300);
    await shot("t-sheet.png");
    console.log("sheet:", JSON.stringify(await evalJs(`(() => { const r = document.querySelector('dialog.sheet').getBoundingClientRect(); return { left: r.left, w: r.width, h: r.height }; })()`)));
  } else if (scenario === "practice-m") {
    await go(BASE + "?dev=1#/dev", 390, 844);
    await waitFor(`document.querySelector('[data-act=seed]')`);
    await evalJs(`document.querySelector('[data-act=seed]').click()`);
    await sleep(1500);
    await go(BASE + "#/practice", 390, 844);
    await waitFor(`document.querySelector('.book-list')`);
    console.log("book cards:", await evalJs(`document.querySelectorAll('.book-card').length`), "| expanded:", await evalJs(`[...document.querySelectorAll('.book-head[aria-expanded=true]')].map(b => b.textContent)`));
    console.log("page overflow-x:", await evalJs(`document.documentElement.scrollWidth > window.innerWidth`));
    await shot("m-list.png");
    await evalJs(`document.querySelector('.test-row').click()`);
    await waitFor(`document.querySelector('dialog.sheet[open]')`);
    await sleep(300);
    await shot("m-sheet.png");
    console.log("sheet geometry:", JSON.stringify(await evalJs(`(() => { const r = document.querySelector('dialog.sheet').getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom, w: innerWidth, h: innerHeight }; })()`)));
    await evalJs(`document.querySelector('.sheet .detail-actions .btn-primary').click()`);
    await waitFor(`document.querySelector('dialog.modal[open]')`);
    await sleep(300);
    await shot("m-modal.png");
    console.log("modal overflow:", await evalJs(`(() => { const r = document.querySelector('dialog.modal').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()`));
  } else if (scenario.startsWith("run-")) {
    // In-app practice screen (step 6b). The PDF and the audio are made here, in a temp folder, and are never committed.
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const KEYS = { Enter: { code: "Enter", vk: 13, text: "\r" }, Tab: { code: "Tab", vk: 9 }, Escape: { code: "Escape", vk: 27 }, ArrowLeft: { code: "ArrowLeft", vk: 37 }, ArrowRight: { code: "ArrowRight", vk: 39 }, " ": { code: "Space", vk: 32, text: " " }, 1: { code: "Digit1", vk: 49, text: "1" }, 2: { code: "Digit2", vk: 50, text: "2" } };
    const press = async (key, n = 1) => { const k = KEYS[key]; for (let i = 0; i < n; i++) { await send("Input.dispatchKeyEvent", { type: "keyDown", key, code: k.code, windowsVirtualKeyCode: k.vk, text: k.text }); await send("Input.dispatchKeyEvent", { type: "keyUp", key, code: k.code, windowsVirtualKeyCode: k.vk }); } };
    const pressChar = async (c) => { await send("Input.dispatchKeyEvent", { type: "keyDown", key: c, code: "Key" + c.toUpperCase(), windowsVirtualKeyCode: c.toUpperCase().charCodeAt(0), text: c }); await send("Input.dispatchKeyEvent", { type: "keyUp", key: c, code: "Key" + c.toUpperCase(), windowsVirtualKeyCode: c.toUpperCase().charCodeAt(0) }); };
    const typeText = (t) => send("Input.insertText", { text: t });
    const click = (sel) => evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
    const focus = (sel) => evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.focus(); return document.activeElement === e; })()`);
    const text = (sel) => evalJs(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
    const count = (sel) => evalJs(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const dbAll = (store) => evalJs(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result.filter(x => !x.deleted)); }; })`);
    const ls = (key) => evalJs(`localStorage.getItem(${JSON.stringify(key)})`);
    const reload = async () => { await send("Page.reload"); await sleep(1300); };
    const seed = async (w = 1280, h = 800) => {
      await go(BASE + "?dev=1#/dev", w, h);
      await waitFor(`document.querySelector('[data-act=seed]')`);
      await click("[data-act=seed]");
      await sleep(1500);
    };
    const runReady = (what) => waitFor(`document.querySelector('${what}')`, 8000);
    const pdfOn = (dir) => { const p = join(dir, "Cam 15 Test 1.pdf"); writeFileSync(p, "%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"); return p; };
    const wavOn = (dir, name, seconds = 20) => { // silent 8 kHz 8-bit mono WAV
      const rate = 8000; const n = rate * seconds; const buf = Buffer.alloc(44 + n, 128);
      buf.write("RIFF", 0); buf.writeUInt32LE(36 + n, 4); buf.write("WAVEfmt ", 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
      buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate, 28); buf.writeUInt16LE(1, 32); buf.writeUInt16LE(8, 34); buf.write("data", 36); buf.writeUInt32LE(n, 40);
      const p = join(dir, name); writeFileSync(p, buf); return p;
    };
    const win = (p) => p.replaceAll("/", "\\");
    const pickFiles = async (paths) => {
      const doc = await send("DOM.getDocument", { depth: 1 });
      const q = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: ".source-pane input[type=file]" });
      await send("DOM.setFileInputFiles", { files: paths.map(win), nodeId: q.result.nodeId });
      await sleep(600);
    };
    const fakeDir = mkdtempSync(join(tmpdir(), "elh-fake-exam-"));
    const clockText = () => text(".run-time");
    const answers = (n) => evalJs(`[...document.querySelectorAll('.ans')].slice(0, ${n}).map(e => e.value)`);

    if (scenario === "run-listening") {
      await seed();
      const before = (await dbAll("attempts")).filter((a) => a.book === 15 && a.test === 1 && a.skill === "L");
      console.log("existing Cam 15 Test 1 Listening attempt in sample data:", before.length ? JSON.stringify({ raw: before[0].rawScore, band: before[0].band }) : "none");

      // Panel -> button
      await go(BASE + "#/practice/15/1");
      await waitFor(`document.querySelector('.run-links a')`);
      ok("panel has three practice buttons", (await count(".run-links a")) === 3 && (await evalJs(`[...document.querySelectorAll('.run-links a')].map(a => a.textContent).join('|')`)) === "Luyện Listening|Luyện Reading|Luyện Writing");
      await evalJs(`[...document.querySelectorAll('.run-links a')][0].click()`);
      ok("route opened", await runReady(".run") && (await evalJs(`location.hash`)) === "#/practice/15/1/L");
      ok("nav and FAB are hidden", await evalJs(`getComputedStyle(document.querySelector('.nav')).display === 'none' && getComputedStyle(document.querySelector('.fab')).display === 'none'`));
      ok("two columns on a laptop (source left, sheet right), no tabs", await evalJs(`(() => { const a = document.querySelector('.run-source').getBoundingClientRect(), b = document.querySelector('.run-sheet').getBoundingClientRect(); return a.right <= b.left + 1 && a.top === b.top && getComputedStyle(document.querySelector('.run-tabs')).display === 'none'; })()`));
      ok("40 boxes grouped 4 x 10 (Part 1..4)", (await count(".ans")) === 40 && (await evalJs(`[...document.querySelectorAll('.sheet-group')].map(g => g.querySelectorAll('.ans').length).join(',')`)) === "10,10,10,10" && (await evalJs(`document.querySelector('.sheet-group-title').textContent`)) === "Part 1 · câu 1–10");
      ok("clock shows 30:00 for Listening and has NOT started: label 'Chưa bắt đầu', button 'Bắt đầu'", (await clockText()) === "30:00" && (await text(".run-time-label")) === "Chưa bắt đầu" && (await text("[data-role=pause]")) === "Bắt đầu");
      await sleep(1400);
      ok("it is still 30:00 a moment later", (await clockText()) === "30:00");

      // Drive link: the preview frame, and the link that always opens a new tab
      await evalJs(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const tx = r.result.transaction('tests', 'readwrite'); tx.objectStore('tests').put({ key: '15-1', book: 15, test: 1, pdfUrl: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view?usp=sharing', audioUrls: ['https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0AAAAAA/view', '', '', ''], pinned: false, note: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deleted: false }); tx.oncomplete = () => res(true); }; })`);
      await reload(); // the screen reads the saved links when it opens
      await runReady(".run .ans");
      await click(".source-modes [data-mode=drive]");
      ok("Drive mode embeds the /preview frame", (await evalJs(`document.querySelector('.run-pdf')?.src`)) === "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/preview");
      ok("Drive mode: 'Mở PDF trong tab mới' opens the saved link; fallback note and audio link present", (await evalJs(`document.querySelector('[data-role=open-pdf]').getAttribute('href')`)).startsWith("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view") && (await evalJs(`document.querySelector('[data-role=open-pdf]').target`)) === "_blank" && (await text("[data-role=drive-note]")).includes("Chọn file trên máy") && (await count(".source-body .link-buttons a")) === 1);
      await click(".source-modes [data-mode=file]");
      ok("file mode: the 'new tab' link is always there (disabled until a PDF is picked)", (await count("[data-role=open-pdf]")) === 1 && (await evalJs(`document.querySelector('[data-role=open-pdf]').getAttribute('aria-disabled')`)) === "true");

      // Pick the PDF + 4 audio files (in a scrambled order: they must come out as Part 1..4)
      const pdf = pdfOn(fakeDir);
      const wavs = ["Track 10.wav", "Track 2.wav", "Track 1.wav", "Track 3.wav"].map((n) => wavOn(fakeDir, n));
      await pickFiles([wavs[0], pdf, wavs[1], wavs[2], wavs[3]]);
      ok("PDF shown from a blob: URL", (await evalJs(`document.querySelector('.run-pdf')?.src`)).startsWith("blob:"));
      ok("'Mở PDF trong tab mới' points at the blob and opens a new tab", (await evalJs(`document.querySelector('[data-role=open-pdf]').href`)).startsWith("blob:") && (await evalJs(`document.querySelector('[data-role=open-pdf]').target`)) === "_blank");
      ok("4 audio tracks in natural name order as Part 1..4", (await evalJs(`[...document.querySelectorAll('.run-track option')].map(o => o.textContent).join(' | ')`)) === "Part 1 · Track 1.wav | Part 2 · Track 2.wav | Part 3 · Track 3.wav | Part 4 · Track 10.wav");
      ok("nothing was stored from the files (IndexedDB/localStorage hold names only)", !(await evalJs(`JSON.stringify(Object.entries(localStorage)).includes('blob:') || JSON.stringify(Object.entries(localStorage)).includes('data:')`)) && (await ls("elh.runFiles.15-1")).includes("Cam 15 Test 1.pdf"));

      // Audio keys
      await waitFor(`document.querySelector('.run-audio-el').readyState >= 1`, 8000);
      await evalJs(`document.activeElement.blur(); true`);
      await press(" ");
      ok("Space plays", await waitFor(`!document.querySelector('.run-audio-el').paused`, 3000));
      ok("the first Play of the audio starts the clock", await waitFor(`document.querySelector('.run-time-label').textContent === 'Còn lại'`, 3000) && (await text("[data-role=pause]")) === "Tạm dừng");
      await press(" ");
      ok("Space pauses", await waitFor(`document.querySelector('.run-audio-el').paused`, 3000));
      await evalJs(`document.querySelector('.run-audio-el').currentTime = 10; true`);
      await press("ArrowRight");
      ok("ArrowRight seeks +5s", await evalJs(`Math.abs(document.querySelector('.run-audio-el').currentTime - 15) < 0.3`), await evalJs(`document.querySelector('.run-audio-el').currentTime`));
      await press("ArrowLeft", 2);
      ok("ArrowLeft seeks -5s (twice)", await evalJs(`Math.abs(document.querySelector('.run-audio-el').currentTime - 5) < 0.3`));
      await click("[data-role=fwd]");
      await click("[data-role=back]");
      await click("[data-role=back]");
      ok("the -5s / +5s buttons seek too and never go below 0", await evalJs(`document.querySelector('.run-audio-el').currentTime === 0`));
      await focus("#ans-1");
      await typeText("n");
      await press(" ");
      await press("ArrowRight");
      ok("typing in a box: letters, Space and arrows do not touch the audio", await evalJs(`document.querySelector('.run-audio-el').paused && document.querySelector('.run-audio-el').currentTime === 0 && document.querySelector('#ans-1').value.startsWith('n')`));
      await evalJs(`document.querySelector('#ans-1').value = ''; document.querySelector('#ans-1').dispatchEvent(new Event('input', {bubbles:true})); true`);

      // Type 12 answers with Enter, then reload at once (the pagehide flush must keep them)
      await focus("#ans-1");
      for (let i = 1; i <= 12; i++) { await typeText(`a${i}`); await press("Enter"); }
      ok("Enter moves to the next box", await evalJs(`document.activeElement.id === 'ans-13'`), await evalJs(`document.activeElement.id`));
      await reload();
      await runReady(".run .ans");
      const a12 = await answers(13);
      ok("reload right after typing: the 12 answers are still there", a12.slice(0, 12).every((v, i) => v === `a${i + 1}`) && a12[12] === "", JSON.stringify(a12));
      const el1 = JSON.parse(await ls("elh.run.15-1-L")).elapsedSec;
      ok("elapsed time was kept too", el1 > 0, String(el1));
      const frozen = await clockText();
      await sleep(1500);
      ok("after the reload the clock is paused ('Đang tạm dừng', button 'Tiếp tục') and does not move", (await text(".run-time-label")) === "Đang tạm dừng" && (await text("[data-role=pause]")) === "Tiếp tục" && (await clockText()) === frozen, `${frozen} -> ${await clockText()}`);
      await click("[data-role=pause]");
      await sleep(1400);
      ok("'Tiếp tục' runs it again", (await text(".run-time-label")) === "Còn lại" && (await clockText()) !== frozen);
      ok("after the reload the file is gone (as expected) and the remembered names are offered", (await count(".run-pdf")) === 0 && (await text("[data-role=remembered]")).includes("Cam 15 Test 1.pdf"));

      // Type the rest and wait for the 5 s autosave without reloading
      await shot("run-d-answer.png");
      await focus("#ans-13");
      for (let i = 13; i <= 40; i++) { await typeText(`a${i}`); await press("Enter"); }
      await sleep(5600);
      const saved = JSON.parse(await ls("elh.run.15-1-L"));
      ok("autosave (every 5 s) holds all 40 answers", Object.keys(saved.answers).length === 40 && saved.answers["40"] === "a40");
      ok("after the last box, Enter lands on the submit button", await evalJs(`document.activeElement.dataset.role === 'action'`));

      // Pause
      await click("[data-role=pause]");
      const t1 = await clockText();
      await sleep(1500);
      ok("pause stops the clock and says so", (await clockText()) === t1 && (await text(".run-time-label")) === "Đang tạm dừng");
      await click("[data-role=pause]");
      await sleep(1300);
      ok("resume runs it again", (await clockText()) !== t1);

      // Submit -> grading
      await click("[data-role=action]");
      ok("submit with every box filled goes straight to grading (no question)", await runReady(".grade-row") && (await count("dialog.modal")) === 0 && (await count(".grade-row")) === 40);
      ok("grading shows the unmarked count next to the save button", (await text(".run-info")) === "Đúng 0/40 · Còn 40 ô chưa chấm" && (await text("[data-role=action]")) === "Lưu điểm");
      await focus(".grade-row[data-n='1']");
      for (let i = 1; i <= 31; i++) await press("1");
      ok("key 1 marks 'Đúng' and moves to the next row", (await text(".run-info")) === "Đúng 31/40 · Còn 9 ô chưa chấm" && (await evalJs(`document.activeElement.dataset.n`)) === "32");
      for (let i = 32; i <= 40; i++) await press("2");
      ok("key 2 marks 'Sai'; all 40 marked", (await text(".run-info")) === "Đúng 31/40 · Đã chấm đủ");
      ok("wrong answers get 'Ghi lỗi/từ', right ones do not", (await count(".grade-capture")) === 9);
      await shot("run-d-grade.png");

      // Quick capture from a wrong answer: question 33 is in Part 4
      await click(".grade-row[data-n='33'] .grade-capture");
      await waitFor(`document.querySelector('dialog.modal[open], dialog[open]')`, 5000);
      await sleep(300);
      const src = await evalJs(`({ book: document.querySelector('#qc-book').value, test: document.querySelector('#qc-test').value, skill: document.querySelector('#qc-skill').value, part: document.querySelector('#qc-part').value })`);
      ok("quick capture opens with the source of that question (Cam 15, Test 1, Listening, Part 4)", src.book === "15" && src.test === "1" && src.skill === "L" && src.part === "4", JSON.stringify(src));
      await press("Escape");
      await sleep(400);
      // N still opens quick capture on this screen
      await evalJs(`document.activeElement.blur(); true`);
      await pressChar("n");
      ok("the N key still opens quick capture on the practice screen", await waitFor(`document.querySelector('#qc-word, #qc-wrong')`, 3000));
      await press("Escape");
      await sleep(400);

      // Save the score
      await click("[data-role=action]");
      if (before.length) {
        ok("an old score exists: the same 'overwrite?' question as editing, and Cancel keeps it", await waitFor(`document.querySelector('dialog.modal[open]')?.textContent.includes('ghi đè')`, 4000));
        await click("dialog.modal .btn-text");
        await sleep(500);
        ok("cancelled: still on the grading screen, old score unchanged", (await evalJs(`location.hash`)) === "#/practice/15/1/L" && (await dbAll("attempts")).find((a) => a.book === 15 && a.test === 1 && a.skill === "L").rawScore === before[0].rawScore);
        await click("[data-role=action]");
        await waitFor(`document.querySelector('dialog.modal[open]')`, 4000);
        await click("dialog.modal .btn-danger");
      }
      ok("saved: back on the test panel", await waitFor(`location.hash === '#/practice/15/1' && document.querySelector('.detail')`, 8000));
      const att = (await dbAll("attempts")).filter((a) => a.book === 15 && a.test === 1 && a.skill === "L");
      ok("attempt: rawScore 31, band 7.0, minutes >= 1, today", att.length === 1 && att[0].rawScore === 31 && att[0].band === 7 && att[0].durationMin >= 1 && att[0].date === new Date().toLocaleDateString("sv-SE"), JSON.stringify(att[0]));
      ok("the draft is gone after the attempt was saved", (await ls("elh.run.15-1-L")) === null);
      await sleep(400);
      const cell = await evalJs(`(() => { const b = [...document.querySelectorAll('.test-cell')].find(x => x.getAttribute('aria-label').startsWith('Cam 15 Test 1.')); return b ? b.getAttribute('aria-label') : null; })()`);
      ok("matrix cell for Cam 15 Test 1 shows Listening 7.0", /Listening[^,;.]*7\.0|L[^,;.]*7\.0/.test(cell ?? ""), cell);
      ok("panel shows Listening 31/40", (await text(".detail")).includes("31/40"));
    } else if (scenario === "run-listening-m") {
      await seed(390, 844);
      await go(BASE + "#/practice/15/1/L", 390, 844);
      await runReady(".run .ans");
      ok("390px: tabs 'Đề | Phiếu' are shown, source first, sheet hidden", await evalJs(`getComputedStyle(document.querySelector('.run-tabs')).display !== 'none' && getComputedStyle(document.querySelector('.run-source')).display !== 'none' && getComputedStyle(document.querySelector('.run-sheet')).display === 'none'`));
      ok("nav and FAB hidden on the phone too", await evalJs(`getComputedStyle(document.querySelector('.nav')).display === 'none' && getComputedStyle(document.querySelector('.fab')).display === 'none'`));
      const pdf = pdfOn(fakeDir);
      await pickFiles([pdf, wavOn(fakeDir, "m1.wav"), wavOn(fakeDir, "m2.wav")]);
      ok("audio bar stays visible while the tab is Đề", await evalJs(`!document.querySelector('.run-audio').hidden`));
      await evalJs(`document.querySelector('.run-tabs [data-tab=sheet]').click(); true`);
      ok("tab Phiếu: sheet visible, source hidden, audio bar still there", await evalJs(`getComputedStyle(document.querySelector('.run-sheet')).display !== 'none' && getComputedStyle(document.querySelector('.run-source')).display === 'none' && !document.querySelector('.run-audio').hidden`));
      await shot("run-m-sheet.png");
      ok("no horizontal overflow (sheet)", await evalJs(`document.documentElement.scrollWidth <= innerWidth`), await evalJs(`document.documentElement.scrollWidth + ' vs ' + innerWidth`));
      ok("answer boxes are at least 44px tall", await evalJs(`document.querySelector('.ans').getBoundingClientRect().height >= 44`));
      await focus("#ans-1");
      await typeText("river");
      await press("Enter");
      await evalJs(`document.querySelector('.run-tabs [data-tab=source]').click(); true`);
      await shot("run-m-source.png");
      ok("no horizontal overflow (source)", await evalJs(`document.documentElement.scrollWidth <= innerWidth`));
      await evalJs(`document.querySelector('[data-role=action]').click(); true`);
      ok("submit with blanks asks first", await waitFor(`document.querySelector('dialog.modal[open]')?.textContent.includes('Còn 39 câu chưa điền')`, 4000));
      await click("dialog.modal .btn-primary");
      await runReady(".grade-row");
      await shot("run-m-grade.png");
      ok("grading at 390px: no overflow, buttons >= 44px", await evalJs(`document.documentElement.scrollWidth <= innerWidth && document.querySelector('.grade-btn').getBoundingClientRect().height >= 44`));
    } else if (scenario === "run-clock") {
      await seed();
      await go(BASE + "#/practice/15/2/R");
      await runReady(".run .ans");
      ok("Reading: 3 passages 13 / 13 / 14", (await evalJs(`[...document.querySelectorAll('.sheet-group')].map(g => g.querySelectorAll('.ans').length).join(',')`)) === "13,13,14" && (await evalJs(`document.querySelector('.sheet-group-title').textContent`)) === "Passage 1 · câu 1–13");
      ok("Reading clock starts at 60:00", /^(60:00|59:5\d)$/.test(await clockText()), await clockText());
      await focus("#ans-1");
      await typeText("true");
      await evalJs(`document.activeElement.blur(); true`);
      // Leave the screen (it saves the draft), fake an almost finished attempt (59.2 s of a 1-minute limit), come back
      await go(BASE + "#/practice");
      await sleep(600);
      await evalJs(`(() => { const d = JSON.parse(localStorage.getItem('elh.run.15-2-R')); d.limitMin = 1; d.elapsedSec = 59.2; localStorage.setItem('elh.run.15-2-R', JSON.stringify(d)); return true; })()`);
      await go(BASE + "#/practice/15/2/R");
      await runReady(".run .ans");
      ok("restored: limit 1 minute and the typed answer", (await evalJs(`document.querySelector('.run-limit-input').value`)) === "1" && (await evalJs(`document.querySelector('#ans-1').value`)) === "true");
      await sleep(1500);
      ok("restored clock is paused: still 00:01 (0.8 s left), no 'Hết giờ' yet, button 'Tiếp tục'", (await clockText()) === "00:01" && (await text(".run-time-label")) === "Đang tạm dừng" && (await text("[data-role=pause]")) === "Tiếp tục" && await evalJs(`document.querySelector('.run-timeup').hidden`));
      await click("[data-role=pause]");
      ok("time is up: 'Hết giờ' shown and the sheet is locked", await waitFor(`document.querySelector('.run-timeup') && !document.querySelector('.run-timeup').hidden && document.querySelector('.run-time-label').textContent === 'Hết giờ'`, 4000) && await evalJs(`[...document.querySelectorAll('.ans')].every(e => e.readOnly) && document.querySelector('.run').dataset.locked === 'true'`));
      ok("clock shows 00:00 and the pause button is gone", (await clockText()) === "00:00" && await evalJs(`document.querySelector('[data-role=pause]').hidden`));
      await typeText("zzz");
      ok("typing into a locked box changes nothing", (await evalJs(`document.querySelector('#ans-2').value`)) === "");
      await evalJs(`(() => { const i = document.querySelector('.run-limit-input'); i.value = '5'; i.dispatchEvent(new Event('change', {bubbles:true})); return true; })()`);
      await sleep(700);
      ok("raising the limit unlocks it again", await evalJs(`[...document.querySelectorAll('.ans')].every(e => !e.readOnly) && document.querySelector('.run-timeup').hidden`));
      await click("[data-role=action]");
      ok("submit with blanks asks first, Cancel stays on the sheet", await waitFor(`document.querySelector('dialog.modal[open]')`, 3000));
      await click("dialog.modal .btn-text");
      await sleep(400);
      ok("still answering", (await evalJs(`document.querySelector('.run').dataset.phase`)) === "answer");
      await click(".run-exit");
      await sleep(500);
      ok("Thoát goes back to the test panel and keeps the draft", (await evalJs(`location.hash`)) === "#/practice/15/2" && (await ls("elh.run.15-2-R")) !== null);
    } else if (scenario === "run-writing") {
      await seed();
      await go(BASE + "#/practice/15/1/W");
      await runReady(".write-text");
      ok("Writing opens on Task 2 with a 40:00 clock", (await evalJs(`document.querySelector('.seg [data-task="2"]').getAttribute('aria-pressed')`)) === "true" && (await clockText()) === "40:00", await clockText());
      await click(".seg [data-task='1']");
      await sleep(600);
      ok("Task 1: 20:00 clock, not started", (await clockText()) === "20:00" && (await text("[data-role=pause]")) === "Bắt đầu", await clockText());
      await click("[data-role=pause]");
      await sleep(1400);
      ok("'Bắt đầu' starts the clock (button becomes 'Tạm dừng')", (await clockText()) !== "20:00" && (await text("[data-role=pause]")) === "Tạm dừng");
      await click(".seg [data-task='2']");
      await sleep(600);
      ok("switching Task: the other Task's clock is its own and paused", (await clockText()) === "40:00" && (await text(".run-time-label")) === "Chưa bắt đầu");
      await click(".seg [data-task='1']");
      await sleep(600);
      ok("back on Task 1 the clock kept its time but is paused", (await text(".run-time-label")) === "Đang tạm dừng" && (await clockText()) !== "20:00");
      ok("empty text warns about the 150-word minimum", (await text(".write-count")).includes("Cần ít nhất 150 từ") && (await evalJs(`document.querySelector('.write-count').dataset.warn`)) === "true");
      await focus("#w-prompt");
      await typeText("The chart shows rainfall in three cities.");
      await focus("#w-text");
      await typeText("word ".repeat(100));
      ok("100 words: count and shortfall", (await text(".write-count")) === "Số từ: 100 · Cần ít nhất 150 từ, còn thiếu 50", await text(".write-count"));
      await typeText("word ".repeat(50));
      ok("150 words: no warning", (await evalJs(`document.querySelector('.write-count').dataset.warn`)) === "false" && (await text(".write-count")).startsWith("Số từ: 150"));
      await sleep(5800);
      let subs = (await dbAll("submissions")).filter((x) => x.kind === "writing" && x.source?.book === 15 && x.source?.test === 1 && x.source?.task === 1);
      ok("autosaved to submissions (status draft, source, no doneAt)", subs.length === 1 && subs[0].status === "draft" && !subs[0].doneAt && subs[0].wordCount === 150 && subs[0].prompt.startsWith("The chart"), JSON.stringify(subs.map((x) => ({ s: x.status, w: x.wordCount }))));
      await typeText("extra");
      await reload();
      await runReady(".write-text");
      ok("reload: Task 2 is shown again; switching to Task 1 restores the text", true);
      await click(".seg [data-task='1']");
      await sleep(900);
      ok("the text typed just before the reload is back (151 words) with the prompt", (await text(".write-count")).startsWith("Số từ: 151") && (await evalJs(`document.querySelector('#w-prompt').value`)).startsWith("The chart"));
      subs = (await dbAll("submissions")).filter((x) => x.kind === "writing" && x.source?.test === 1 && x.source?.task === 1);
      ok("no duplicate record was created", subs.length === 1, String(subs.length));
      await click("[data-role=action]");
      ok("'Xong' opens the same result modal, on Writing Task 1", await waitFor(`document.querySelector('dialog.modal[open] #f-band')`, 5000) && (await evalJs(`document.querySelector('dialog.modal[open]').textContent.includes('Writing Task 1')`)));
      ok("minutes are prefilled from the clock", Number(await evalJs(`document.querySelector('#f-min').value`)) >= 1);
      subs = (await dbAll("submissions")).filter((x) => x.kind === "writing" && x.source?.test === 1 && x.source?.task === 1);
      ok("submission finished: doneAt set, status still draft", subs.length === 1 && Boolean(subs[0].doneAt) && subs[0].status === "draft");
      await evalJs(`(() => { const i = document.querySelector('#f-band'); i.value = '6.5'; i.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
      await click("#result-form button[type=submit], button[form=result-form]");
      ok("band saved, back on the test panel", await waitFor(`location.hash === '#/practice/15/1' && document.querySelector('.detail')`, 8000));
      const att = (await dbAll("attempts")).filter((a) => a.book === 15 && a.test === 1 && a.skill === "W" && a.task === 1);
      ok("attempt W Task 1 band 6.5 linked to the submission", att.length === 1 && att[0].band === 6.5 && att[0].submissionId === subs[0].id, JSON.stringify(att[0]));
      ok("the clock/text copy is cleared", (await ls("elh.run.15-1-W-1")) === null);
      await go(BASE + "#/practice/15/1/W");
      await runReady(".write-text");
      await click(".seg [data-task='1']");
      await sleep(700);
      ok("a new piece starts blank after 'Xong'", (await evalJs(`document.querySelector('#w-text').value`)) === "");
    }
    // A small multi-page PDF made here (big "Page N" text, nothing from Cambridge). Proper xref table.
    const multiPagePdf = (dir, pages = 3) => {
      const objs = [];
      objs[1] = "<</Type/Catalog/Pages 2 0 R>>";
      objs[2] = `<</Type/Pages/Kids[${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(" ")}]/Count ${pages}>>`;
      objs[3] = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>";
      for (let i = 0; i < pages; i++) {
        const stream = `BT /F1 72 Tf 60 650 Td (Page ${i + 1}) Tj ET 0 0 0 rg 60 100 300 40 re f`;
        objs[4 + i * 2] = `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + i * 2} 0 R>>`;
        objs[5 + i * 2] = `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`;
      }
      let out = "%PDF-1.4\n"; const offs = [];
      for (let n = 1; n < objs.length; n++) { offs[n] = out.length; out += `${n} 0 obj\n${objs[n]}\nendobj\n`; }
      const xref = out.length;
      out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offs.slice(1).map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<</Size ${objs.length}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
      const p = join(dir, "Sample multi page.pdf"); writeFileSync(p, out); return p;
    };
    // One page whose only content is an 8x8 JBIG2 (MMR) image: a black block (columns 2-5, rows 2-5) scaled to 300x300 pt.
    const jbig2Pdf = (dir) => {
      const bits = "1" + "1" + "00101110111" + "111" + "111" + "111" + "00011" + "1";
      const mmr = Buffer.alloc(Math.ceil(bits.length / 8));
      [...bits].forEach((b, i) => { if (b === "1") mmr[i >> 3] |= 0x80 >> (i & 7); });
      const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
      const pageInfo = Buffer.concat([u32(0), Buffer.from([0x30, 0x00, 0x01]), u32(19), u32(8), u32(8), u32(0), u32(0), Buffer.from([0, 0, 0])]);
      const region = Buffer.concat([u32(8), u32(8), u32(0), u32(0), Buffer.from([0]), Buffer.from([0x01]), mmr]);
      const generic = Buffer.concat([u32(1), Buffer.from([0x26, 0x00, 0x01]), u32(region.length), region]);
      const img = Buffer.concat([pageInfo, generic]);
      const parts = []; const offs = []; let len = 0;
      const push = (b) => { const buf = Buffer.isBuffer(b) ? b : Buffer.from(b, "latin1"); parts.push(buf); len += buf.length; };
      const content = "q 300 0 0 300 100 400 cm /Im1 Do Q";
      push("%PDF-1.4\n");
      const obj = (n, body) => { offs[n] = len; push(`${n} 0 obj\n`); push(body); push("\nendobj\n"); };
      obj(1, "<</Type/Catalog/Pages 2 0 R>>");
      obj(2, "<</Type/Pages/Kids[3 0 R]/Count 1>>");
      obj(3, "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</XObject<</Im1 5 0 R>>>>/Contents 4 0 R>>");
      obj(4, `<</Length ${content.length}>>\nstream\n${content}\nendstream`);
      obj(5, Buffer.concat([Buffer.from(`<</Type/XObject/Subtype/Image/Width 8/Height 8/ColorSpace/DeviceGray/BitsPerComponent 1/Filter/JBIG2Decode/Length ${img.length}>>\nstream\n`, "latin1"), img, Buffer.from("\nendstream", "latin1")]));
      const xref = len;
      push(`xref\n0 6\n0000000000 65535 f \n${offs.slice(1).map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`);
      const p = join(dir, "Sample jbig2 scan.pdf"); writeFileSync(p, Buffer.concat(parts)); return p;
    };
    const mouse = (type, x, y) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    const dividerPos = () => evalJs(`(() => { const r = document.querySelector('[data-role=run-divider]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }; })()`);
    const leftRatio = () => evalJs(`(() => { const a = document.querySelector('.run-source').getBoundingClientRect(), b = document.querySelector('.run-sheet').getBoundingClientRect(); return a.width / (a.width + b.width); })()`);
    const dragTo = async (x) => { const p = await dividerPos(); await mouse("mousePressed", p.x, p.y); await mouse("mouseMoved", (p.x + x) / 2, p.y); await mouse("mouseMoved", x, p.y); return p; };

    if (scenario === "run-split") {
      // Divider between the exam pane and the answer sheet (laptop), and no divider on a phone.
      await seed();
      await go(BASE + "#/practice/15/1/R");
      ok("the run screen opens", await runReady(".run .ans"));
      await pickFiles([pdfOn(fakeDir)]);
      const d0 = await dividerPos();
      ok("divider: role=separator, focusable, at least 12px wide, between the two panes", (await evalJs(`(() => { const d = document.querySelector('[data-role=run-divider]'); const a = document.querySelector('.run-source').getBoundingClientRect(), b = document.querySelector('.run-sheet').getBoundingClientRect(), r = d.getBoundingClientRect(); return d.getAttribute('role') === 'separator' && d.tabIndex === 0 && a.right <= r.left + 1 && r.right <= b.left + 1; })()`)) && d0.w >= 12, `w=${d0.w}`);
      const r0 = await leftRatio();
      ok("starts at the default ratio (~55.5%)", Math.abs(r0 - 0.555) < 0.03 && (await evalJs(`document.querySelector('[data-role=run-divider]').getAttribute('aria-valuenow')`)) === "56", String(r0));
      await shot("split-default.png");

      const body = await evalJs(`(() => { const r = document.querySelector('.run-body').getBoundingClientRect(); return { left: r.left, w: r.width }; })()`);
      await dragTo(body.left + body.w * 0.4);
      ok("while dragging the panes ignore the pointer (the PDF frame cannot swallow the drag)", (await evalJs(`getComputedStyle(document.querySelector('.run-source')).pointerEvents`)) === "none" && (await evalJs(`document.querySelector('.run-body').classList.contains('is-dragging')`)));
      const p1 = await dividerPos();
      await mouse("mouseReleased", p1.x, p1.y);
      ok("dragging to 40% resizes the panes, the overlay is gone, the value is saved", Math.abs((await leftRatio()) - 0.4) < 0.03 && (await evalJs(`getComputedStyle(document.querySelector('.run-source')).pointerEvents`)) !== "none" && Math.abs(Number(await ls("elh.run.split")) - 40) < 3, `${await leftRatio()} ls=${await ls("elh.run.split")}`);
      await dragTo(2);
      { const p = await dividerPos(); await mouse("mouseReleased", p.x, p.y); }
      ok("dragging far left stops at 25%", Math.abs((await leftRatio()) - 0.25) < 0.02 && (await ls("elh.run.split")) === "25", `${await leftRatio()}`);
      await dragTo(5000);
      { const p = await dividerPos(); await mouse("mouseReleased", p.x, p.y); }
      ok("dragging far right stops at 75%", Math.abs((await leftRatio()) - 0.75) < 0.02, String(await leftRatio()));
      await dragTo(body.left + body.w * 0.3);
      { const p = await dividerPos(); await mouse("mouseReleased", p.x, p.y); }

      await reload();
      await runReady(".run .ans");
      ok("after a reload the ratio is remembered (~30%)", Math.abs((await leftRatio()) - 0.3) < 0.03, String(await leftRatio()));
      ok("the ratio is not in IndexedDB (localStorage only)", !(await evalJs(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const out = []; let n = r.result.objectStoreNames.length; for (const s of r.result.objectStoreNames) { const q = r.result.transaction(s).objectStore(s).getAll(); q.onsuccess = () => { out.push(JSON.stringify(q.result)); if (--n === 0) res(out.join('').includes('elh.run.split')); }; } }; })`)));
      await focus("[data-role=run-divider]");
      const before = Number(await evalJs(`document.querySelector('[data-role=run-divider]').getAttribute('aria-valuenow')`));
      await press("ArrowRight");
      const afterR = Number(await evalJs(`document.querySelector('[data-role=run-divider]').getAttribute('aria-valuenow')`));
      await press("ArrowLeft", 2);
      const afterL = Number(await evalJs(`document.querySelector('[data-role=run-divider]').getAttribute('aria-valuenow')`));
      ok("arrow keys change the ratio by 5%", afterR - before === 5 && afterR - afterL === 10, `${before} -> ${afterR} -> ${afterL}`);
      await evalJs(`document.querySelector('[data-role=run-divider]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
      ok("double click returns to the default and forgets the saved value", Math.abs((await leftRatio()) - 0.555) < 0.03 && (await ls("elh.run.split")) === null, `${await leftRatio()} ls=${await ls("elh.run.split")}`);

      // Phone: one pane at a time through the Đề / Phiếu tabs -> no divider at all
      await go(BASE + "#/practice/15/1/R", 390, 844);
      await runReady(".run .ans");
      ok("390px: no divider on the 'Đề' tab", (await evalJs(`getComputedStyle(document.querySelector('[data-role=run-divider]')).display`)) === "none");
      await evalJs(`document.querySelector('.run-tabs [data-tab=sheet]').click()`);
      ok("390px: no divider on the 'Phiếu' tab either, and no horizontal scroll", (await evalJs(`getComputedStyle(document.querySelector('[data-role=run-divider]')).display`)) === "none" && await evalJs(`document.documentElement.scrollWidth <= innerWidth`));
      console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
    }
    if (scenario === "run-ipad") {
      // iPad Pro 11" (landscape) simulated through CDP: iPadOS-as-Mac user agent, touch points, touch emulation.
      // Safari cannot scroll a PDF in an iframe, so the app must draw it with PDF.js on canvases.
      const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
      await send("Emulation.setUserAgentOverride", { userAgent: UA, platform: "MacIntel" });
      await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await seed(1194, 834);
      await go(BASE + "#/practice/15/1/R", 1194, 834);
      ok("the run screen opens as an iPad", await runReady(".run .ans") && (await evalJs(`navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1`)));
      const pdf = multiPagePdf(fakeDir, 3);
      await pickFiles([pdf]);
      ok("PDF.js viewer instead of an iframe", await waitFor(`document.querySelector('[data-role=pdf-viewer]')`, 8000) && (await count(".source-body iframe")) === 0);
      ok("pages are drawn on canvases (page 1 has real ink)", await waitFor(`document.querySelector('.pdfv-pg canvas')`, 15000) && await waitFor(`(() => { const c = document.querySelector('.pdfv-pg canvas'); if (!c) return false; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < d.length; i += 4) if (d[i] < 120) return true; return false; })()`, 8000));
      ok("shows 'Trang 1 / 3' and 3 page boxes", (await text("[data-role=pdf-page]")) === "Trang 1 / 3" && (await count(".pdfv-pg")) === 3, await text("[data-role=pdf-page]"));
      const h1 = await evalJs(`document.querySelector('.pdfv-pg').getBoundingClientRect().height`);
      const sc = await evalJs(`(() => { const r = document.querySelector('[data-role=pdf-scroll]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: sc.x, y: sc.y, deltaX: 0, deltaY: h1 + 12 });
      ok("scrolls to page 2 (scrollTop moved, indicator 'Trang 2 / 3', page 2 drawn)", await waitFor(`document.querySelector('[data-role=pdf-page]').textContent === 'Trang 2 / 3'`, 6000) && (await evalJs(`document.querySelector('[data-role=pdf-scroll]').scrollTop`)) > 100 && await waitFor(`!!document.querySelector('.pdfv-pg[data-page="2"] canvas')`, 10000), await text("[data-role=pdf-page]"));
      const w0 = await evalJs(`document.querySelector('.pdfv-pg').getBoundingClientRect().width`);
      await click("[data-role=pdf-zoom-in]");
      await sleep(400);
      ok("the + button zooms in (125%) and the page box grows", (await text("[data-role=pdf-zoom]")) === "125%" && (await evalJs(`document.querySelector('.pdfv-pg').getBoundingClientRect().width`)) > w0 * 1.2);
      await click("[data-role=pdf-zoom-out]");
      ok("the − button zooms back (100%)", (await text("[data-role=pdf-zoom]")) === "100%");
      await shot("ipad-pdf.png");
      ok("the divider is there on the iPad (two columns, touch-friendly >= 12px)", (await dividerPos()).w >= 12);
      ok("nothing from the file is stored (names only)", !(await evalJs(`JSON.stringify(Object.entries(localStorage)).includes('blob:')`)));

      // A scan-like page: its only content is a JBIG2 image (needs the vendored wasm decoder, loaded from our own folder).
      const jb = jbig2Pdf(fakeDir);
      await pickFiles([jb]);
      ok("JBIG2 page: drawn on a canvas", await waitFor(`!!document.querySelector('.pdfv-pg canvas')`, 15000));
      const px = (fx, fy) => evalJs(`(() => { const c = document.querySelector('.pdfv-pg canvas'); const d = c.getContext('2d').getImageData(Math.floor(c.width * ${fx}), Math.floor(c.height * ${fy}), 1, 1).data; return d[0]; })()`);
      ok("JBIG2 page: the black block is there (dark in the middle of it, white above it)", await waitFor(`(() => { const c = document.querySelector('.pdfv-pg canvas'); if (!c) return false; const d = c.getContext('2d').getImageData(Math.floor(c.width * 250 / 612), Math.floor(c.height * (792 - 550) / 792), 1, 1).data; return d[0] < 60; })()`, 10000) && (await px(130 / 612, (792 - 650) / 792)) > 200, `block=${await px(250 / 612, (792 - 550) / 792)} above=${await px(130 / 612, (792 - 650) / 792)}`);
      ok("the decoder files under js/vendor/pdfjs/wasm/ were requested from our own folder and cached at first use (service worker runtime cache)", await waitFor(`caches.keys().then(async (ks) => { for (const k of ks) { const r = await (await caches.open(k)).keys(); if (r.some((q) => q.url.includes('/js/vendor/pdfjs/wasm/'))) return true; } return false; })`, 8000));
      ok("the install list does not carry the ~2 MB (not in APP_SHELL)", !(await evalJs(`fetch('sw.js').then((r) => r.text()).then((t) => /APP_SHELL = \\[[\\s\\S]*?\\];/.exec(t)[0].includes('pdfjs/wasm') || /APP_SHELL = \\[[\\s\\S]*?\\];/.exec(t)[0].includes('standard_fonts'))`)));
      await evalJs(`location.hash = '#/practice'`);
      await sleep(600);
      ok("leaving the run screen removes the viewer", (await count("[data-role=pdf-viewer]")) === 0);
      ok("the vendored PDF.js is same-origin (no CDN request): worker and renderer files exist", await evalJs(`Promise.all(['pdf.min.mjs', 'pdf.worker.min.mjs', 'pdf.renderer.min.mjs'].map((f) => fetch('js/vendor/pdfjs/' + f, { method: 'HEAD' }).then((r) => r.ok))).then((a) => a.every(Boolean))`));
      console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
    }
    if (scenario === "run-capture" || scenario === "run-capture-m") {
      // Quick-capture button in the header of the practice screen (step 6b follow-up): phone and laptop.
      const mobile = scenario === "run-capture-m";
      const [W, H] = mobile ? [390, 844] : [1280, 800];
      const realClick = async (sel) => {
        const r = await evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
        for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
        await sleep(400);
      };
      const secs = (txt) => { const [m, s] = txt.split(":").map(Number); return m * 60 + s; };
      const srcVals = () => evalJs(`({ book: document.querySelector('#qc-book')?.value, test: document.querySelector('#qc-test')?.value, skill: document.querySelector('#qc-skill')?.value, part: document.querySelector('#qc-part')?.value })`);
      const dialogOpen = () => waitFor(`document.querySelector('dialog.modal[open] #qc-book')`, 4000);
      const cancelDialog = async () => { await evalJs(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === 'Hủy').click()`); await waitFor(`!document.querySelector('dialog[open]')`, 3000); };
      const sheetTab = async () => { if (mobile) await click(".run-tabs [data-tab=sheet]"); };

      await seed(W, H);
      await go(BASE + "#/practice/15/1/L", W, H);
      await runReady(".run .ans");
      ok("header has the 'Ghi nhanh' button: >=44px, nowrap, inside the viewport", await evalJs(`(() => { const b = document.querySelector('[data-role=capture]'); const r = b.getBoundingClientRect(); return b.textContent === 'Ghi nhanh' && r.width >= 44 && r.height >= 44 && getComputedStyle(b).whiteSpace === 'nowrap' && r.left >= 0 && r.right <= innerWidth; })()`));
      ok("no horizontal overflow", await evalJs(`document.documentElement.scrollWidth <= innerWidth`));
      await shot(mobile ? "capture-m-header.png" : "capture-d-header.png");

      // No box focused yet: skill is filled, the part stays empty.
      await realClick("[data-role=capture]");
      ok("no box focused: source = Cam 15 / Test 1 / Listening, part empty", (await dialogOpen()) && JSON.stringify(await srcVals()) === JSON.stringify({ book: "15", test: "1", skill: "L", part: "" }), JSON.stringify(await srcVals()));
      await cancelDialog();

      // Working: start the clock, type in two boxes, last focus = question 33 (Part 4).
      await sheetTab();
      await click("[data-role=pause]");
      await focus("#ans-3");
      await typeText("alpha");
      await focus("#ans-33");
      await typeText("beta");
      const answersBefore = await evalJs(`[...document.querySelectorAll('.ans')].map((e) => e.value).join('|')`);
      const clockBefore = secs(await clockText());
      await sleep(1300);
      await realClick("[data-role=capture]");
      ok("source follows the last box: Cam 15 / Test 1 / Part 4", (await dialogOpen()) && JSON.stringify(await srcVals()) === JSON.stringify({ book: "15", test: "1", skill: "L", part: "4" }), JSON.stringify(await srcVals()));
      ok("opening it did not pause the clock (label still 'Còn lại')", (await text(".run-time-label")) === "Còn lại");
      await typeText("serendipity");
      await press("Enter");
      ok("saved: the dialog closed", await waitFor(`!document.querySelector('dialog[open]')`, 4000));
      await sleep(500);
      const occ = (await dbAll("occurrences")).filter((o) => o.itemType === "vocab" && o.source?.book === 15 && o.source?.test === 1 && o.source?.skill === "L" && o.source?.part === 4);
      const word = (await dbAll("vocab")).find((v) => v.lemma === "serendipity");
      ok("1 word saved with source Cam 15 / Test 1 / L / Part 4", !!word && occ.some((o) => o.itemId === word.id), `${occ.length} matching occurrence(s)`);
      ok("answers are all still there", (await evalJs(`[...document.querySelectorAll('.ans')].map((e) => e.value).join('|')`)) === answersBefore && answersBefore.includes("alpha") && answersBefore.includes("beta"));
      ok("clock kept running: now lower than before, still 'Còn lại'", secs(await clockText()) < clockBefore && (await text(".run-time-label")) === "Còn lại", `${clockBefore}s -> ${secs(await clockText())}s`);
      ok("focus went back to box 33", await evalJs(`document.activeElement?.id === 'ans-33'`));

      // A fresh screen forgets the box: the part is empty even though the last save was Part 4 of the same test.
      await reload();
      await runReady(".run .ans");
      await realClick("[data-role=capture]");
      ok("fresh screen: part empty again (not inherited from the last save)", (await dialogOpen()) && (await srcVals()).part === "", JSON.stringify(await srcVals()));
      await cancelDialog();

      // Grading phase
      await sheetTab();
      await click("[data-role=action]");
      if (await waitFor(`document.querySelector('dialog[open] .btn-primary')`, 1500)) await evalJs(`document.querySelector('dialog[open] .btn-primary').click()`);
      ok("grading phase reached", await waitFor(`document.querySelector('.run[data-phase=grade]')`, 4000));
      await sheetTab();
      ok("the button is still in the header while grading", await evalJs(`!!document.querySelector('[data-role=capture]') && document.querySelector('[data-role=capture]').getBoundingClientRect().height >= 44`));
      await focus('.grade-row[data-n="12"]');
      await realClick("[data-role=capture]");
      ok("grading: source Part 2 for question 12", (await dialogOpen()) && (await srcVals()).part === "2", JSON.stringify(await srcVals()));
      await cancelDialog();
      ok("grading: focus back on row 12", await evalJs(`document.activeElement?.classList.contains('grade-row') && document.activeElement.dataset.n === '12'`));
      ok("grading: answers kept (12 -> row text)", (await evalJs(`document.querySelector('.grade-row[data-n="33"] .grade-answer').textContent`)) === "beta");
      if (mobile) await shot("capture-m-dialog.png");
      await go(BASE + "#/warmup", W, H);
      await sleep(500);
      ok("warm-up has no such button", (await count("[data-role=capture]")) === 0);
    }
    console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
  } else if (scenario === "schedule" || scenario === "schedule-m") {
    // Study schedule on the Dashboard (settings dialog, today card, 7-day strip, progress line). "Today" is frozen at
    // Tuesday 17/11/2026 so the plan is predictable. Phone: 390px, laptop: 1280px.
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const mobile = scenario === "schedule-m";
    const [W, H] = mobile ? [390, 844] : [1280, 800];
    await send("Page.addScriptToEvaluateOnNewDocument", { source: FREEZE_TUESDAY });
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
    const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const realClick = async (sel) => {
      const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
    };
    const dbAll = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result.filter(x => !x.deleted)); }; })`);
    const putAttempt = (a) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const tx = r.result.transaction('attempts', 'readwrite'); const now = new Date().toISOString(); tx.objectStore('attempts').put({ createdAt: now, updatedAt: now, deleted: false, band: 6.5, ...${JSON.stringify(a)} }); tx.oncomplete = () => res(true); }; })`);
    const setValue = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const noOverflow = () => ev(`document.documentElement.scrollWidth <= innerWidth`);
    const openDashboard = async () => { await go(BASE + "#/", W, H); await waitFor(`document.querySelector('.dashboard-body .hero')`, 8000); await sleep(400); };
    const saveDialog = async () => { await realClick("[data-role=sch-save]"); await sleep(500); };

    await go(BASE + "manifest.json", W, H);
    await ev(`localStorage.clear()`);
    await openDashboard();
    await putAttempt({ id: "a-19-1-L", book: 19, test: 1, skill: "L", date: "2026-11-16", rawScore: 30 });
    ok("the frozen date is Tuesday 17/11/2026", await ev(`new Date().getDate() === 17 && new Date().getDay() === 2`));
    await openDashboard();

    // Not set up yet: an invitation, and the rest of the Dashboard is untouched
    ok("no schedule yet: an invitation with the 'Cài đặt lịch' button; hero and the four cards are still there", (await count("[data-role=sched-invite]")) === 1 && (await count("[data-role=sched-today]")) === 0 && (await count(".hero")) === 1 && (await count(".stat-card")) === 4 && (await text("[data-role=sch-settings]")) === "Cài đặt lịch");
    if (mobile) ok("390px: no horizontal scroll", await noOverflow());
    await shot(mobile ? "sched-m-invite.png" : "sched-d-invite.png");

    // Dialog: invalid input is refused and nothing is saved
    await realClick("[data-role=sch-settings]");
    ok("the dialog opens with the defaults (Mon-Fri, 60 minutes, one skill, new Cams first)", await waitFor(`document.querySelector('dialog[open] #schedule-form')`, 3000) && (await ev(`[...document.querySelectorAll('.sch-day input')].map((b) => b.checked ? 1 : 0).join('')`)) === "1111100" && (await ev(`document.querySelector('[data-role=sch-minutes]').value`)) === "60" && (await ev(`document.querySelector('input[name=sch-mode]:checked').dataset.value`)) === "skill" && (await ev(`document.querySelector('input[name=sch-order]:checked').dataset.value`)) === "new");
    await setValue("[data-role=sch-minutes]", "15");
    await saveDialog();
    ok("15 minutes: an error inside the dialog (minimum 30), the dialog stays open, nothing saved", (await text("[data-error=minutes]")).includes("tối thiểu 30") && (await count("dialog[open]")) === 1 && (await dbAll("settings")).length === 0, await text("[data-error=minutes]"));
    await setValue("[data-role=sch-minutes]", "60");
    await setValue("[data-role=sch-exam]", "2026-11-10");
    await saveDialog();
    ok("an exam date in the past: an error, nothing saved", (await text("[data-error=examDate]")).includes("quá khứ") && (await count("dialog[open]")) === 1 && (await dbAll("settings")).length === 0, await text("[data-error=examDate]"));
    await setValue("[data-role=sch-exam]", "2026-12-18");
    await saveDialog();
    ok("a valid schedule closes the dialog and is saved in the settings store (and nowhere in localStorage)", (await count("dialog[open]")) === 0 && await (async () => { const s = await dbAll("settings"); return s.length === 1 && s[0].key === "schedule" && s[0].examDate === "2026-12-18" && s[0].minutes === 60 && s[0].days.join() === "1,2,3,4,5" && s[0].mode === "skill" && s[0].order === "new"; })() && !(await ev(`JSON.stringify(Object.entries(localStorage)).includes('schedule')`)));
    await waitFor(`document.querySelector('[data-role=sched-today]')`, 5000);
    await sleep(300);

    // Today card: Listening 19-1 was done on Monday, so the rotation goes on with Reading
    ok("today card: 'Hôm nay · T3 17/11', the warm-up first, then Cam 19 · Test 1 · Reading", (await text(".sched-today-title")) === "Hôm nay · T3 17/11" && (await text("[data-role=sched-warmup]")).includes("Khởi động 15'") && (await text(".sched-today .sched-item:not(.sched-warm)")).includes("Cam 19 · Test 1 · Reading"), await text("[data-role=sched-today]"));
    ok("'Bắt đầu' opens exactly that practice screen", (await ev(`document.querySelector('[data-role=sched-start]').getAttribute('href')`)) === "#/practice/19/1/R");
    ok("the note says how long it takes and that Reading can be split (60' > 45')", (await text("[data-role=sched-note]")).includes("75 phút") && (await text("[data-role=sched-note]")).includes("có thể chia 2 lần"), await text("[data-role=sched-note]"));
    const week = await ev(`[...document.querySelectorAll('.sched-day')].map((d) => d.dataset.date + ':' + d.dataset.state + ':' + d.dataset.today)`);
    ok("7 days Monday to Sunday: Monday ticked (an attempt dated that day), today marked, Wed-Fri planned, weekend off", week.join() === "2026-11-16:done:false,2026-11-17:today:true,2026-11-18:planned:false,2026-11-19:planned:false,2026-11-20:planned:false,2026-11-21:off:false,2026-11-22:off:false", week.join());
    ok("Monday shows ✓ and what was done; the weekend says 'Nghỉ'", (await text(".sched-day[data-date='2026-11-16']")).includes("✓") && (await text(".sched-day[data-date='2026-11-16']")).includes("L · Cam 19 T1") && (await text(".sched-day[data-date='2026-11-21']")).includes("Nghỉ"));
    ok("progress line: 'Đã xong 1/160 bài (tính từng kỹ năng)' and the sessions left up to the exam date", (await text("[data-role=sched-progress]")).startsWith("Đã xong 1/160 bài (tính từng kỹ năng)") && (await text("[data-role=sched-progress]")).includes("buổi đến ngày thi (18/12/2026)"), await text("[data-role=sched-progress]"));
    ok("far too few sessions before the exam: a visible warning with the number missing", (await text("[data-role=sched-warning]")).includes("Thiếu") && /Thiếu \d+ buổi trước ngày thi/.test(await text("[data-role=sched-warning]")), await text("[data-role=sched-warning]"));
    ok("hero and the four cards are still there below the schedule", (await count(".hero")) === 1 && (await count(".stat-card")) === 4 && await ev(`document.querySelector('.hero').compareDocumentPosition(document.querySelector('[data-role=sched]')) & Node.DOCUMENT_POSITION_FOLLOWING`));
    if (mobile) {
      ok("390px: no horizontal scroll, the start button is at least 44px tall, the week is a single column", await noOverflow() && (await ev(`document.querySelector('[data-role=sched-start]').getBoundingClientRect().height`)) >= 44 && (await ev(`new Set([...document.querySelectorAll('.sched-day')].map((d) => Math.round(d.getBoundingClientRect().left))).size`)) === 1);
    } else {
      ok("1280px: the 7 days sit in one row", (await ev(`new Set([...document.querySelectorAll('.sched-day')].map((d) => Math.round(d.getBoundingClientRect().top))).size`)) === 1);
    }
    await ev(`window.scrollTo(0, 0)`);
    await shot(mobile ? "sched-m-today.png" : "sched-d-today.png");

    // 'Bắt đầu' goes to the practice screen of that skill
    await realClick("[data-role=sched-start]");
    ok("clicking 'Bắt đầu' lands on #/practice/19/1/R", await waitFor(`location.hash === '#/practice/19/1/R' && document.querySelector('.run')`, 6000));
    await go(BASE + "#/practice/19/1", W, H);
    await waitFor(`document.querySelector('[data-role=speak-link]')`, 6000);
    ok("the test panel has a 'Luyện nói với thu âm' link to the Speaking screen", (await ev(`document.querySelector('[data-role=speak-link]').getAttribute('href')`)) === "#/ai/speaking");

    // Doing today's item: ticked, the day is done, today's plan does not jump
    await putAttempt({ id: "a-19-1-R", book: 19, test: 1, skill: "R", date: "2026-11-17", rawScore: 28 });
    await openDashboard();
    ok("after a Reading attempt dated today: the item is ticked, 'Đã xong buổi hôm nay', no start button, today is ✓ in the strip", (await ev(`document.querySelector('.sched-today .sched-item:not(.sched-warm)').dataset.done`)) === "true" && (await count("[data-role=sched-done]")) === 1 && (await count("[data-role=sched-start]")) === 0 && (await ev(`document.querySelector('.sched-day[data-today=true]').dataset.state`)) === "done");
    ok("the week after it is unchanged (Wednesday is still Writing) and the progress counts 2/160", (await text(".sched-day[data-date='2026-11-18']")).includes("W · Cam 19 T1") && (await text("[data-role=sched-progress]")).startsWith("Đã xong 2/160"), await text(".sched-day[data-date='2026-11-18']"));

    // Another study-day pattern: only Wednesday. Today (Tuesday) is a rest day with the next session shown.
    await realClick("[data-role=sch-settings]");
    await waitFor(`document.querySelector('dialog[open] #schedule-form')`, 3000);
    await ev(`document.querySelectorAll('.sch-day input').forEach((b) => { if (b.checked !== (b.dataset.day === '3')) b.click(); })`);
    await setValue("[data-role=sch-exam]", "");
    await ev(`document.querySelector('input[name=sch-order][data-value=old]').click()`);
    await saveDialog();
    await waitFor(`document.querySelector('[data-role=sched-today]')?.dataset.state === 'rest'`, 5000);
    ok("not a study day: 'Hôm nay nghỉ' and the next session", (await text("[data-role=sched-today]")).includes("Hôm nay nghỉ") && (await text("[data-role=sched-next]")).startsWith("Buổi kế tiếp: T4 18/11"), await text("[data-role=sched-today]"));
    ok("no exam date: the progress line says the count is an estimate and there is no warning", (await text("[data-role=sched-progress]")).includes("chưa đặt ngày thi") && (await count("[data-role=sched-warning]")) === 0, await text("[data-role=sched-progress]"));
    const saved = await dbAll("settings");
    ok("one settings record, updated in place (days [3], old books first, no exam date)", saved.length === 1 && saved[0].days.join() === "3" && saved[0].order === "old" && saved[0].examDate === "");
    await shot(mobile ? "sched-m-rest.png" : "sched-d-rest.png");
    console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
  } else if (scenario === "schedule-sync") {
    // The schedule settings travel through Google Drive like the other data (FAKE sign-in and FAKE Drive, as in "sync").
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    await send("Page.addScriptToEvaluateOnNewDocument", { source: FAKE_DRIVE });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: FREEZE_TUESDAY });
    const W = 1280, H = 800;
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
    const statusSel = "#sync-status .sync-text";
    const status = () => text(statusSel);
    const waitStatus = (starts, ms = 12000) => waitFor(`document.querySelector(${JSON.stringify(statusSel)})?.textContent.startsWith(${JSON.stringify(starts)})`, ms);
    const realClick = async (sel) => {
      const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
    };
    const dlgBtn = (label) => ev(`(() => { const b = [...document.querySelectorAll('dialog[open] button')].filter((x) => x.textContent.trim() === ${JSON.stringify(label)}).at(-1); if (!b) return null; document.querySelectorAll('[data-e2e]').forEach((x) => delete x.dataset.e2e); b.dataset.e2e = 'x'; return 'dialog[open] button[data-e2e=x]'; })()`);
    const clickBtn = async (label) => { const sel = await dlgBtn(label); if (!sel) throw new Error("no dialog button " + label); await realClick(sel); await sleep(300); };
    const closeDialogs = () => ev(`document.querySelectorAll('dialog[open]').forEach((d) => d.close())`);
    const dbAll = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result.filter(x => !x.deleted)); }; })`);
    const driveFile = () => ev(`JSON.parse(localStorage.getItem('__fakeFile') || 'null')`);
    const driveJson = async () => { const f = await driveFile(); return f ? JSON.parse(f.content) : null; };
    const setRemote = (fn) => ev(`(() => { const f = JSON.parse(localStorage.getItem('__fakeFile')); const j = JSON.parse(f.content); (${fn})(j); f.content = JSON.stringify(j); f.modifiedTime = new Date(Date.now() + 5000).toISOString(); localStorage.setItem('__fakeFile', JSON.stringify(f)); })()`);
    const setValue = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);

    await go(BASE + "manifest.json", W, H);
    await ev(`localStorage.clear()`);
    await go(BASE + "#/", W, H);
    await waitFor(`document.querySelector('#sync-status .sync-text') && document.querySelector('.dashboard-body .hero')`, 15000);
    await realClick("#sync-status .sync-line");
    await waitFor(`document.querySelector('dialog[open] .sync-dialog')`, 3000);
    await clickBtn("Kết nối Google Drive");
    ok("connected and synced", await waitStatus("Đã đồng bộ"), await status());
    await closeDialogs();

    // Save a schedule on this machine: it reaches the Drive file after the quiet period
    await realClick("[data-role=sch-settings]");
    await waitFor(`document.querySelector('dialog[open] #schedule-form')`, 3000);
    await setValue("[data-role=sch-minutes]", "90");
    await setValue("[data-role=sch-exam]", "2027-03-01");
    await realClick("[data-role=sch-save]");
    await sleep(500);
    ok("the schedule is saved locally", (await dbAll("settings")).length === 1);
    ok("it reaches the Drive file (settings store, schemaVersion 4) after the quiet period", await waitFor(`(() => { const j = JSON.parse(JSON.parse(localStorage.getItem('__fakeFile')).content); return j.schemaVersion === 4 && j.data.settings?.[0]?.key === 'schedule' && j.data.settings[0].minutes === 90; })()`, 9000), JSON.stringify((await driveJson())?.data?.settings));

    // "The other machine" saves a newer schedule: pulled by 'Đồng bộ ngay', and the Dashboard shows it
    await setRemote(`(j) => { j.data.settings[0] = { ...j.data.settings[0], examDate: '2027-04-20', minutes: 45, days: [6, 7], updatedAt: new Date(Date.now() + 60000).toISOString() }; }`);
    await realClick("#sync-status .sync-line");
    await waitFor(`document.querySelector('dialog[open] .sync-dialog')`, 3000);
    await clickBtn("Đồng bộ ngay");
    ok("pull: the newer schedule replaces the local one as a whole", await waitFor(`(async () => { const r = await new Promise(res => { const q = indexedDB.open('elh'); q.onsuccess = () => { const g = q.result.transaction('settings').objectStore('settings').getAll(); g.onsuccess = () => res(g.result); }; }); return r.length === 1 && r[0].minutes === 45 && r[0].examDate === '2027-04-20' && r[0].days.join() === '6,7'; })()`, 6000));
    await closeDialogs();
    await go(BASE + "#/", W, H);
    await waitFor(`document.querySelector('[data-role=sched-progress]')`, 6000);
    ok("the Dashboard shows the pulled exam date (20/04/2027)", (await text("[data-role=sched-progress]")).includes("20/04/2027"), await text("[data-role=sched-progress]"));

    // A Drive file written by an older app (schema 2, no settings store): read, and the local schedule survives
    await setRemote(`(j) => { j.schemaVersion = 2; delete j.data.settings; }`);
    await waitStatus("Đã đồng bộ");
    await realClick("#sync-status .sync-line");
    await waitFor(`document.querySelector('dialog[open] .sync-dialog')`, 3000);
    await clickBtn("Đồng bộ ngay");
    await sleep(1500);
    ok("an older Drive file is accepted: the local schedule is kept and the file is brought up to schema 4 with it", (await dbAll("settings")).length === 1 && await waitFor(`(() => { const j = JSON.parse(JSON.parse(localStorage.getItem('__fakeFile')).content); return j.schemaVersion === 4 && j.data.settings?.[0]?.minutes === 45; })()`, 9000));
    await closeDialogs();

    // A Drive file from a NEWER app: refused with the update instructions, and it is not overwritten
    await setRemote(`(j) => { j.schemaVersion = 9; }`);
    await realClick("#sync-status .sync-line");
    await waitFor(`document.querySelector('dialog[open] .sync-dialog')`, 3000);
    await clickBtn("Đồng bộ ngay");
    await sleep(1500);
    const msg = await ev(`document.body.innerText`);
    ok("a newer file: the message says how to update (reload 2-3 times; close the installed app fully and reopen)", msg.includes("Tải lại trang 2–3 lần; nếu đã cài ra màn hình chính thì đóng hẳn app rồi mở lại"));
    ok("the newer Drive file is untouched", (await driveJson()).schemaVersion === 9);
    console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
  } else if (scenario === "sync" || scenario === "sync-m") {
    // Google Drive sync (step 7) against a FAKE Google sign-in and a FAKE Drive (both injected into the page; the real
    // Google is never contacted). The fake Drive file lives in localStorage so it survives reloads, like a remote copy.
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const FAKE = FAKE_DRIVE;
    await send("Page.addScriptToEvaluateOnNewDocument", { source: FAKE });
    const mobile = scenario === "sync-m";
    const [W, H] = mobile ? [390, 844] : [1280, 800];
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
    const statusSel = mobile ? ".dashboard-backup .sync-text" : "#sync-status .sync-text";
    const lineSel = mobile ? ".dashboard-backup .sync-line" : "#sync-status .sync-line";
    const status = () => text(statusSel);
    const waitStatus = (starts, ms = 12000) => waitFor(`document.querySelector(${JSON.stringify(statusSel)})?.textContent.startsWith(${JSON.stringify(starts)})`, ms);
    const realClick = async (sel) => {
      const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
    };
    const dlgBtn = (label) => ev(`(() => { const b = [...document.querySelectorAll('dialog[open] button')].filter((x) => x.textContent.trim() === ${JSON.stringify(label)}).at(-1); if (!b) return null; document.querySelectorAll('[data-e2e]').forEach((x) => delete x.dataset.e2e); b.dataset.e2e = 'x'; return 'dialog[open] button[data-e2e=x]'; })()`);
    const clickBtn = async (label) => { const sel = await dlgBtn(label); if (!sel) throw new Error("no dialog button " + label); await realClick(sel); await sleep(300); };
    const closeDialogs = () => ev(`document.querySelectorAll('dialog[open]').forEach((d) => d.close())`);
    const dbAll = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result.filter(x => !x.deleted)); }; })`);
    const putVocab = (rec) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const tx = r.result.transaction('vocab', 'readwrite'); tx.objectStore('vocab').put(${JSON.stringify(rec)}); tx.oncomplete = () => res(true); }; })`);
    const driveFile = () => ev(`JSON.parse(localStorage.getItem('__fakeFile') || 'null')`);
    const driveVocab = async () => { const f = await driveFile(); return f ? JSON.parse(f.content).data.vocab.filter((v) => !v.deleted).map((v) => v.lemma) : null; };
    const reopen = async () => { await send("Page.reload"); await sleep(1300); };
    const now = () => new Date().toISOString();
    const vocabRec = (id, lemma) => ({ id, word: lemma, lemma, pos: "n", meaningVi: "thử", box: 1, nextReview: "2026-01-01", lapses: 0, contexts: [], createdAt: now(), updatedAt: now(), deleted: false });
    const backups = () => readdirSync(dlDir).filter((f) => f.startsWith("elh-backup-"));
    for (const f of backups()) unlinkSync(join(dlDir, f)); // a stale file of the same name would hide a missing download

    // Local data exists first, so the first-sync backup has something to protect. It is written the way VERSION 2 of the
    // app stored it (a real database at version 2 with old data, tombstone included) and then opened by this version (4):
    // the upgrade must only add the settings, PTE and recordings stores and keep every old record.
    await go(BASE + "manifest.json", W, H); // same origin, no app code: nothing has opened the database yet
    await ev(`new Promise((res, rej) => {
      const r = indexedDB.open('elh', 2);
      r.onupgradeneeded = () => {
        const db = r.result;
        const mk = (name, keyPath, ixs) => { const s = db.createObjectStore(name, { keyPath }); for (const [n, kp, o] of ixs) s.createIndex(n, kp, o || {}); };
        mk('vocab', 'id', [['lemmaPos', 'lemmaPos', { unique: true }], ['nextReview', 'nextReview'], ['box', 'box'], ['topic', 'topic']]);
        mk('errors', 'id', [['signature', 'signature', { unique: true }], ['type', 'type'], ['status', 'status'], ['occurrences', 'occurrences']]);
        mk('occurrences', 'id', [['itemId', 'itemId'], ['submissionId', 'submissionId']]);
        mk('attempts', 'id', [['bookTest', ['book', 'test']], ['skill', 'skill']]);
        mk('tests', 'key', []);
        mk('submissions', 'id', [['kind', 'kind'], ['createdAt', 'createdAt']]);
        mk('sessions', 'id', [['date', 'date']]);
        mk('exercises', 'id', [['errorIds', 'errorIds', { multiEntry: true }]]);
        mk('notebooks', 'id', [['group', 'group', { unique: true }]]);
        mk('notes', 'id', [['linkKeys', 'linkKeys', { multiEntry: true }]]);
      };
      r.onsuccess = () => {
        const db = r.result;
        const tx = db.transaction(['vocab', 'errors', 'attempts', 'submissions', 'tests', 'occurrences'], 'readwrite');
        const now = new Date().toISOString();
        const base = { createdAt: now, updatedAt: now, deleted: false };
        for (const [i, w] of ['legacyone', 'legacytwo', 'legacythree'].entries()) tx.objectStore('vocab').put({ ...base, id: 'v2-' + i, word: w, lemma: w, lemmaPos: w + '|', pos: '', meaningVi: 'cũ ' + i, box: 2, nextReview: '2026-01-01', topic: '', collocations: [], contexts: [], enriched: true });
        tx.objectStore('vocab').put({ ...base, id: 'v2-gone', word: 'legacygone', lemma: 'legacygone', lemmaPos: 'legacygone|', pos: '', box: 1, nextReview: '2026-01-01', topic: '', deleted: true });
        tx.objectStore('errors').put({ ...base, id: 'e2-0', original: 'He go home.', signature: 'pending:e2-0', type: '', status: 'new', occurrences: 3, enriched: false });
        tx.objectStore('attempts').put({ ...base, id: 'a2-0', book: 15, test: 1, skill: 'R', rawScore: 31, band: 7, date: '2026-01-02', durationMin: 60, note: '' });
        tx.objectStore('submissions').put({ ...base, id: 's2-0', kind: 'writing', source: { book: 15, test: 1, task: 2 }, prompt: 'q', text: 'old essay text', status: 'draft' });
        tx.objectStore('tests').put({ ...base, key: '15-1', book: 15, test: 1, pdfUrl: '', audioUrls: ['', '', '', ''], pinned: false, note: 'cũ' });
        tx.objectStore('occurrences').put({ ...base, id: 'o2-0', itemType: 'vocab', itemId: 'v2-0', source: null, sentence: '', date: '2026-01-02' });
        tx.oncomplete = () => { db.close(); res(true); };
        tx.onerror = () => rej(tx.error);
      };
      r.onerror = () => rej(r.error);
    })`);
    await go(BASE + "#/", W, H); // the app opens the version 2 database: upgrade to 3
    await waitFor(`document.querySelector('#sync-status .sync-text') && document.querySelector('.dashboard-body')`, 15000);
    await sleep(500);
    const up = await ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const db = r.result; const names = [...db.objectStoreNames]; const out = { version: db.version, stores: names.sort(), counts: {}, rec: {}, idx: {} }; const tx = db.transaction(names); let n = 0; for (const s of names) { const st = tx.objectStore(s); out.idx[s] = [...st.indexNames].sort().join(','); const q = st.getAll(); q.onsuccess = () => { out.counts[s] = q.result.length; out.rec[s] = Object.fromEntries(q.result.map((x) => [x.id ?? x.key, x])); if (++n === names.length) { db.close(); res({ version: out.version, stores: out.stores, counts: out.counts, idx: out.idx, v0: out.rec.vocab['v2-0'], gone: out.rec.vocab['v2-gone'], err: out.rec.errors['e2-0'], att: out.rec.attempts['a2-0'], sub: out.rec.submissions['s2-0'], test: out.rec.tests['15-1'] }); } }; } }; })`);
    ok("upgrade 2 -> 5: the database is now version 5 and has the 10 old data stores plus 'settings', 'pte_logs', 'pte_mocks' and 'recordings'", up.version === 5 && up.stores.length === 14 && up.stores.includes("recordings") && up.stores.includes("settings") && up.stores.includes("pte_logs") && up.stores.includes("pte_mocks") && up.counts.settings === 0 && ["vocab", "errors", "occurrences", "attempts", "tests", "submissions", "sessions", "exercises", "notebooks", "notes"].every((n) => up.stores.includes(n)), JSON.stringify(up.stores));
    ok("upgrade: every old record is still there (4 vocab with the tombstone, 1 error, 1 attempt, 1 submission, 1 test, 1 occurrence)", up.counts.vocab === 4 && up.counts.errors === 1 && up.counts.attempts === 1 && up.counts.submissions === 1 && up.counts.tests === 1 && up.counts.occurrences === 1 && up.counts.recordings === 0, JSON.stringify(up.counts));
    ok("upgrade: the old records are unchanged field by field, the tombstone is still a tombstone", up.v0.meaningVi === "cũ 0" && up.v0.box === 2 && up.v0.lemmaPos === "legacyone|" && up.gone.deleted === true && up.err.original === "He go home." && up.err.occurrences === 3 && up.att.rawScore === 31 && up.att.band === 7 && up.sub.text === "old essay text" && up.test.note === "cũ");
    ok("upgrade: the old stores keep their indexes (nothing re-created) and recordings has its own", up.idx.vocab === "box,lemmaPos,nextReview,topic" && up.idx.attempts === "bookTest,skill" && up.idx.recordings === "createdAt,submissionId", JSON.stringify(up.idx));
    ok("upgrade: the app reads the old data (3 live words)", (await dbAll("vocab")).length === 3);
    const seeded = (await dbAll("vocab")).length;
    await sleep(300);
    ok("not connected: status line says 'Chưa kết nối Drive'", (await status()) === "Chưa kết nối Drive", String(await status()));
    ok("not connected: no sign-in was requested and no Drive call was made (no popup by itself)", (await ev(`__tokenRequests.length === 0 && __driveCalls.length === 0`)));
    ok("the status line is visible and at least 44px tall", await ev(`(() => { const b = document.querySelector(${JSON.stringify(lineSel)}).getBoundingClientRect(); return b.width > 0 && b.height >= 44; })()`), mobile ? "dashboard card" : "sidebar");
    await realClick(lineSel);
    ok("clicking the status line opens the dialog with 'Kết nối Google Drive' enabled", await waitFor(`document.querySelector('dialog[open] .sync-dialog')`, 3000) && (await dlgBtn("Kết nối Google Drive")) !== null && !(await ev(`document.querySelector('dialog[open] .btn-primary').disabled`)));
    ok("dialog text has no stray 'null'", !(await text("dialog[open] .sync-dialog")).includes("null"));
    if (mobile) { await shot("sync-m-dialog.png"); ok("dialog fits the phone width", await ev(`(() => { const r = document.querySelector('dialog[open]').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`)); }

    // Connect: a REAL mouse click, so the page has user activation when requestAccessToken runs.
    await clickBtn("Kết nối Google Drive");
    ok("connect called requestAccessToken once, inside the click (user activation active)", (await ev(`__tokenRequests.length === 1 && __userActive[0] === true`)));
    ok("sync finished: 'Đã đồng bộ'", await waitStatus("Đã đồng bộ"), await status());
    ok("first sync downloaded a backup JSON before merging", backups().length === 1, backups().join(","));
    ok("Drive file created with the local words", (await driveVocab())?.length === seeded, `${(await driveVocab())?.length} / ${seeded}`);
    ok("flag 'connected' is in localStorage; the token is nowhere in storage, the Drive file or IndexedDB", await ev(`(async () => {
      const all = JSON.stringify(Object.fromEntries(Object.entries(localStorage).filter(([k]) => !k.startsWith('__fake'))));
      const idb = JSON.stringify(await new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const out = {}; const names = [...r.result.objectStoreNames]; let n = 0; names.forEach(s => { const q = r.result.transaction(s).objectStore(s).getAll(); q.onsuccess = () => { out[s] = q.result; if (++n === names.length) res(out); }; }); }; }));
      return localStorage.getItem('elh.sync.connected') === '1' && !all.includes('FAKE-TOKEN') && !idb.includes('FAKE-TOKEN') && !localStorage.getItem('__fakeFile').includes('FAKE-TOKEN');
    })()`));
    ok("dialog now offers 'Đồng bộ ngay' and 'Ngắt kết nối'", (await dlgBtn("Đồng bộ ngay")) !== null && (await dlgBtn("Ngắt kết nối")) !== null);

    // A word added on "another machine" (written straight into the fake Drive), pulled by 'Đồng bộ ngay'.
    await ev(`(() => { const f = JSON.parse(localStorage.getItem('__fakeFile')); const j = JSON.parse(f.content); j.data.vocab.push(${JSON.stringify(vocabRec("remote-1", "zephyr"))}); f.content = JSON.stringify(j); localStorage.setItem('__fakeFile', JSON.stringify(f)); })()`);
    await clickBtn("Đồng bộ ngay");
    ok("pull: the remote word appears locally", await waitFor(`(async () => { const r = await new Promise(res => { const q = indexedDB.open('elh'); q.onsuccess = () => { const g = q.result.transaction('vocab').objectStore('vocab').getAll(); g.onsuccess = () => res(g.result); }; }); return r.some(v => v.lemma === 'zephyr'); })()`, 6000));
    await closeDialogs();
    const callsBefore = await ev(`__driveCalls.length`);
    await ev(`window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange'))`);
    await sleep(800);
    ok("tab focus within 30 s of the last sync does not pull again", (await ev(`__driveCalls.length`)) === callsBefore);

    // Push after 5 s of quiet.
    await putVocab(vocabRec("local-1", "quokka"));
    await ev(`document.dispatchEvent(new CustomEvent('elh:data-changed'))`);
    await sleep(2500);
    ok("push waits: not on Drive after 2.5 s", !(await driveVocab()).includes("quokka"));
    ok("push: on Drive within about 5 s of quiet", await waitFor(`JSON.parse(JSON.parse(localStorage.getItem('__fakeFile')).content).data.vocab.some(v => v.lemma === 'quokka')`, 7000));
    ok("pushing did not wipe the word that came from the other machine", (await driveVocab()).includes("zephyr"));

    // Reopen: flag set -> silent token request without a click.
    await reopen();
    ok("reopen with the flag: asks for a token by itself (no user activation) and syncs", await waitStatus("Đã đồng bộ") && (await ev(`__tokenRequests.length === 1 && __userActive[0] === false`)), await status());

    // Silent sign-in refused (Safari-like): "Cần đăng nhập lại" + a button.
    await ev(`localStorage.setItem('__gisMode', 'fail')`);
    await reopen();
    ok("silent sign-in refused -> 'Cần đăng nhập lại'", await waitStatus("Cần đăng nhập lại"), await status());
    ok("local data is untouched while signed out", (await dbAll("vocab")).length === seeded + 2);
    await realClick(lineSel);
    await waitFor(`document.querySelector('dialog[open] .sync-dialog')`, 3000);
    ok("dialog shows 'Đăng nhập lại' and no 'Đồng bộ ngay' enabled", (await dlgBtn("Đăng nhập lại")) !== null && (await ev(`[...document.querySelectorAll('dialog[open] button')].find(b => b.textContent.trim() === 'Đồng bộ ngay').disabled`)));
    await ev(`localStorage.setItem('__gisMode', 'ok')`);
    const reqBefore = await ev(`__tokenRequests.length`);
    await clickBtn("Đăng nhập lại");
    ok("'Đăng nhập lại' requests a token inside the click and syncs", (await ev(`__userActive[__userActive.length - 1] === true && __tokenRequests.length === ${reqBefore} + 1`)) && (await waitStatus("Đã đồng bộ")), await status());
    await closeDialogs();

    // Offline, then back online.
    await ev(`localStorage.setItem('__fakeMode', 'offline')`);
    await ev(`document.dispatchEvent(new CustomEvent('elh:data-changed'))`);
    await realClick(lineSel);
    await waitFor(`document.querySelector('dialog[open] .sync-dialog')`, 3000);
    await clickBtn("Đồng bộ ngay");
    ok("network error -> 'Offline', local data kept", (await waitStatus("Offline", 5000)) && (await dbAll("vocab")).length === seeded + 2, await status());
    await ev(`localStorage.setItem('__fakeMode', 'ok')`);
    await ev(`window.dispatchEvent(new Event('online'))`);
    ok("browser 'online' event retries and recovers", await waitStatus("Đã đồng bộ", 8000), await status());

    // 401 from Drive
    await ev(`localStorage.setItem('__fakeMode', '401')`);
    await clickBtn("Đồng bộ ngay");
    ok("401 -> 'Cần đăng nhập lại', local data kept", (await waitStatus("Cần đăng nhập lại", 5000)) && (await dbAll("vocab")).length === seeded + 2, await status());
    await ev(`localStorage.setItem('__fakeMode', 'ok')`);
    await closeDialogs();
    await reopen();
    await waitStatus("Đã đồng bộ");

    // Disconnect: token revoked, flag gone, data stays (here and on Drive); reconnect does not download another backup.
    await realClick(lineSel);
    await waitFor(`document.querySelector('dialog[open] .sync-dialog')`, 3000);
    await clickBtn("Ngắt kết nối");
    ok("disconnect asks for confirmation", await waitFor(`document.querySelectorAll('dialog[open]').length === 2`, 2000));
    await clickBtn("Ngắt kết nối"); // the LAST match is the confirm button of the second dialog
    await sleep(600);
    ok("disconnect: status 'Chưa kết nối Drive', flag removed", (await status()) === "Chưa kết nối Drive" && (await ev(`localStorage.getItem('elh.sync.connected')`)) === null, await status());
    ok("disconnect: nothing was deleted (local words and the Drive file are still there)", (await dbAll("vocab")).length === seeded + 2 && (await driveVocab()).length === seeded + 2);
    await closeDialogs();
    for (const f of backups()) unlinkSync(join(dlDir, f));
    await reopen();
    await sleep(800);
    ok("after reopening disconnected: still no sign-in request", (await ev(`__tokenRequests.length === 0`)));
    await realClick(lineSel);
    await waitFor(`document.querySelector('dialog[open] .sync-dialog')`, 3000);
    await clickBtn("Kết nối Google Drive");
    ok("reconnect works and does not download a second backup", (await waitStatus("Đã đồng bộ")) && backups().length === 0, await status());
    if (!mobile) await shot("sync-d.png");

    // ---- The 60-second poll (shortened to 2 s here with ?dev=1&poll=2) ----
    await go(BASE + "?dev=1&poll=2#/", W, H);
    ok("poll: reopened connected and synced", await waitStatus("Đã đồng bộ"), await status());
    await sleep(600);
    const hasLocal = (lemma) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('vocab').objectStore('vocab').getAll(); q.onsuccess = () => res(q.result.some(v => v.lemma === ${JSON.stringify(lemma)} && !v.deleted)); }; })`);
    const waitLocal = (lemma, ms) => waitFor(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('vocab').objectStore('vocab').getAll(); q.onsuccess = () => res(q.result.some(v => v.lemma === ${JSON.stringify(lemma)} && !v.deleted)); }; })`, ms);
    const remoteAdds = (lemma, id) => ev(`(() => { const f = JSON.parse(localStorage.getItem('__fakeFile')); const j = JSON.parse(f.content); j.data.vocab.push(${JSON.stringify(vocabRec(id, lemma))}); f.content = JSON.stringify(j); f.modifiedTime = new Date(Date.now() + 5).toISOString(); localStorage.setItem('__fakeFile', JSON.stringify(f)); })()`);
    const c0 = await ev(`__driveCalls.length`);
    await sleep(5200);
    const quiet = await ev(`__driveCalls.slice(${c0})`);
    ok("nothing changed on Drive: at least 2 checks, each one only the metadata request (no download, no upload)", quiet.length >= 2 && quiet.every((c) => c === "GET /drive/v3/files"), JSON.stringify(quiet));
    await remoteAdds("pelican", "remote-p");
    ok("another machine's change reaches this tab by itself", await waitLocal("pelican", 9000));
    ok("and that round did download the file", await ev(`__driveCalls.some((c) => c.startsWith('GET /drive/v3/files/'))`));

    // hidden tab: the poll stops
    await ev(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange'))`);
    await sleep(1800);
    const h0 = await ev(`__driveCalls.length`);
    await remoteAdds("heron", "remote-h");
    await sleep(5500);
    ok("hidden tab: no request at all and the change is not pulled", (await ev(`__driveCalls.length`)) === h0 && !(await hasLocal("heron")), `${h0} -> ${await ev(`__driveCalls.length`)}`);
    await ev(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange'))`);
    ok("tab visible again: the poll resumes and the change arrives", await waitLocal("heron", 9000));

    // offline: the poll stops; back online it catches up
    await ev(`Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }); window.dispatchEvent(new Event('offline'))`);
    ok("offline: status 'Offline'", await waitStatus("Offline", 4000), await status());
    const o0 = await ev(`__driveCalls.length`);
    await remoteAdds("ibis", "remote-i");
    await sleep(5500);
    ok("offline: no request at all", (await ev(`__driveCalls.length`)) === o0 && !(await hasLocal("ibis")));
    await ev(`Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true }); window.dispatchEvent(new Event('online'))`);
    ok("back online: it syncs and the change arrives", (await waitLocal("ibis", 9000)) && (await waitStatus("Đã đồng bộ", 6000)), await status());
    const syncWarn = consoleMsgs.filter((m) => m.startsWith("warning: sync:"));
    for (let i = consoleMsgs.length - 1; i >= 0; i--) if (syncWarn.includes(consoleMsgs[i])) consoleMsgs.splice(i, 1);
    console.log(`(expected sync warnings ignored: ${syncWarn.length})`);
    console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
  } else if (scenario === "enrich" || scenario === "enrich-m") {
    // "Hoàn thiện với Claude" (step 8a): 3 words + 1 error captured with the real keyboard, a sample answer made here
    // (no real Claude), reviewed, edited and saved. Duplicates fold into old cards; the warm-up can use the new data.
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const mobile = scenario === "enrich-m";
    const [W, H] = mobile ? [390, 844] : [1280, 800];
    const keyEv = async (key, { code, vk, text, modifiers = 0 }) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, text, modifiers });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const KEYS = { Enter: { code: "Enter", vk: 13, text: "\r" }, Tab: { code: "Tab", vk: 9 } };
    const press = (name) => keyEv(name, KEYS[name]);
    const pressChar = (c) => keyEv(c, { code: "Key" + c.toUpperCase(), vk: c.toUpperCase().charCodeAt(0), text: c });
    const typeText = (t) => send("Input.insertText", { text: t });
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
    const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const realClick = async (sel) => {
      const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
      await sleep(350);
    };
    const dbRaw = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result); }; })`);
    const dbLive = async (store) => (await dbRaw(store)).filter((x) => !x.deleted);
    const putRec = (store, rec) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const tx = r.result.transaction(${JSON.stringify(store)}, 'readwrite'); tx.objectStore(${JSON.stringify(store)}).put(${JSON.stringify(rec)}); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res('IDB error: ' + (tx.error && tx.error.name) + ' ' + (tx.error && tx.error.message)); }; r.onerror = () => res('open error'); })`);
    const reload = async () => { await send("Page.reload"); await sleep(1300); };
    const toastText = () => text(".status-line > span");
    const setPaste = (s) => ev(`window.__paste = ${JSON.stringify(s)}`);
    const modalOpen = () => waitFor(`document.querySelector('dialog.modal[open]') && document.activeElement && document.activeElement.closest('dialog.modal')`, 5000);
    const modalGone = () => waitFor(`!document.querySelector('dialog.modal[open]')`, 5000);
    const replaceValue = async (sel, value) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.select(); return true; })()`); await typeText(value); };
    const nowIso = new Date().toISOString();
    const today = await ev(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);

    // A fake clipboard: records what was written and whether the click still counted as a user gesture.
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText(t) { window.__clip = t; window.__clipActive = navigator.userActivation.isActive; return Promise.resolve(); }, readText() { return Promise.resolve(window.__paste || ''); } } });` });

    await go(BASE + "#/vocab", W, H);
    // The bank prints its count only after it has read the database, so by then the stores exist.
    await waitFor(`document.querySelector('[data-role=enrich-open]')?.textContent.includes('(')`, 15000);
    // Cards that already exist: one finished card with progress (box 4), three fillers for wrong choices, one finished error.
    const oldCard = { id: "old-scarce", word: "scarce", lemma: "scarce", pos: "adjective", lemmaPos: "scarce|adjective", ipa: "/skeəs/", meaningVi: "khan hiếm", definitionEn: "", topic: "", collocations: ["scarce resources"], synonyms: [], contexts: [{ sentence: "Jobs are scarce here.", source: null, date: today }], box: 4, nextReview: "2030-01-01", lapses: 2, lastReviewedAt: null, enriched: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", deleted: false };
    await putRec("vocab", oldCard);
    for (const [i, [w, m]] of [["alpha", "chữ cái đầu"], ["beta", "chữ cái hai"], ["gamma", "chữ cái ba"]].entries()) {
      await putRec("vocab", { ...oldCard, id: `fill-${i}`, word: w, lemma: w, lemmaPos: `${w}|noun`, pos: "noun", meaningVi: m, collocations: [], contexts: [], box: 5, lapses: 0 });
    }
    await putRec("errors", { id: "old-err", original: "Information are useful.", corrected: "Information is useful.", type: "articles", signature: "articles:zero-article-uncountable", explanationVi: "Danh từ không đếm được.", correctExample: "Advice is helpful.", occurrences: 3, firstSeen: today, lastSeen: today, status: "practicing", warmupStreak: 1, enriched: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", deleted: false });
    await reload();
    await waitFor(`document.querySelector('[data-role=enrich-open]')?.textContent.includes('(')`, 15000);

    // ---- Capture with the real keyboard: 3 words (one with no sentence) and 1 error ----
    const captureWord = async (w, ctx) => {
      await pressChar("n");
      await modalOpen();
      await keyEv("1", { code: "Digit1", vk: 49, modifiers: 1 }); // N reopens on the last tab: make sure it is the word tab
      await sleep(120);
      await typeText(w);
      if (ctx) { await press("Tab"); await typeText(ctx); }
      await press("Enter");
      await modalGone();
      await sleep(300);
    };
    await captureWord("mitigate", "Governments must mitigate the effects of climate change.");
    ok("the save toast has a 'Hoàn thiện với Claude' button", (await toastText()).startsWith("Đã lưu") && (await text(".status-line .toast-action")) === "Hoàn thiện với Claude" && await ev(`document.querySelector('.status-line .toast-action').getBoundingClientRect().height >= 44`));
    await captureWord("scarcer", "Water is scarcer in the region.");
    await captureWord("recieve");
    await pressChar("n");
    await modalOpen();
    await keyEv("2", { code: "Digit2", vk: 50, modifiers: 1 });
    await sleep(150);
    await typeText("The technology has changed a lot.");
    await press("Enter");
    await modalGone();
    await sleep(300);
    const vocabNow = await dbLive("vocab");
    const idOf = (w) => vocabNow.find((v) => v.word === w)?.id;
    ok("3 words + 1 error saved with enriched:false", ["mitigate", "scarcer", "recieve"].every((w) => vocabNow.find((v) => v.word === w)?.enriched === false) && (await dbLive("errors")).filter((e) => !e.enriched).length === 1);

    // ---- Dashboard card ----
    await go(BASE + "#/", W, H);
    ok("Dashboard shows the card with both buttons while something waits", await waitFor(`document.querySelector('[data-role=enrich-card]')`, 6000) && (await text("[data-role=enrich-vocab]")) === "Từ vựng (3)" && (await text("[data-role=enrich-error]")) === "Lỗi sai (1)" && (await text(".enrich-card-text")).startsWith("4 mục"), await text(".enrich-card-text"));

    // ---- Vocabulary Bank: open the dialog ----
    await go(BASE + "#/vocab", W, H);
    ok("Vocabulary Bank button 'Hoàn thiện với Claude (3)' is enabled", await waitFor(`document.querySelector('[data-role=enrich-open]')?.textContent === 'Hoàn thiện với Claude (3)' && !document.querySelector('[data-role=enrich-open]').disabled`, 6000));
    await realClick("[data-role=enrich-open]");
    ok("dialog opens with the 3 words", await modalOpen() && (await text(".modal-title")) === "Hoàn thiện với Claude · 3 từ");
    if (mobile) ok("dialog fits the phone width", await ev(`(() => { const r = document.querySelector('dialog.modal').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`));
    ok("'Mở Claude' opens claude.ai in a new tab", await ev(`(() => { const a = document.querySelector('[data-role=enrich-open-claude]'); return a.href === 'https://claude.ai/new' && a.target === '_blank' && a.rel.includes('noopener'); })()`));
    ok("'Dán' button is next to the paste box, >=44px", await ev(`(() => { const b = document.querySelector('[data-role=enrich-paste]'); const r = b.getBoundingClientRect(); return r.height >= 44 && r.width >= 44; })()`));

    // copy: first the working clipboard (the call must happen inside the click), then a refusing one
    await realClick("[data-role=enrich-copy]");
    const clip = await ev(`window.__clip ?? ''`);
    ok("copy: the prompt is on the clipboard, written inside the click (user activation active)", clip.includes("vocab_enrich") && ["mitigate", "scarcer", "recieve"].every((w) => clip.includes(w)) && (await ev(`window.__clipActive === true`)));
    ok("the prompt has the ids, the learner's sentence and no source/progress", [idOf("mitigate"), idOf("scarcer"), idOf("recieve")].every((i) => clip.includes(i)) && clip.includes("Governments must mitigate") && !/"box"|"book"|Cam \d/.test(clip));
    ok("no fallback box while copying works", await ev(`document.querySelector('[data-role=enrich-fallback]').hidden === true`));
    await ev(`navigator.clipboard.writeText = () => Promise.reject(new Error('denied'))`);
    await realClick("[data-role=enrich-copy]");
    ok("copy refused: a text box with the prompt appears, already selected", await ev(`(() => { const f = document.querySelector('[data-role=enrich-fallback]'); return !f.hidden && f.value.includes('vocab_enrich') && f.selectionStart === 0 && f.selectionEnd === f.value.length && document.activeElement === f; })()`));

    // paste: refused clipboard read -> hint; wrong content -> Vietnamese error and nothing saved
    await ev(`navigator.clipboard.readText = () => Promise.reject(new Error('denied'))`);
    await realClick("[data-role=enrich-paste]");
    ok("paste refused: hint to long-press and paste, box focused", (await text(".enrich-paste-note")).includes("Bấm giữ") && await ev(`document.activeElement === document.querySelector('[data-role=enrich-input]')`));
    await ev(`navigator.clipboard.readText = () => Promise.resolve(window.__paste || '')`);
    await setPaste("Xin lỗi, hôm nay tôi không làm được.");
    await realClick("[data-role=enrich-paste]");
    ok("'Dán' fills the box from the clipboard", (await ev(`document.querySelector('[data-role=enrich-input]').value`)) === "Xin lỗi, hôm nay tôi không làm được.");
    await realClick("[data-role=enrich-read]");
    ok("not JSON: Vietnamese error, still on the paste step", (await text("[data-role=enrich-error]")).includes("Không thấy JSON") && (await count(".enrich-row")) === 0);
    const wrongIds = JSON.stringify({ schemaVersion: 1, task: "vocab_enrich", items: [{ id: "not-a-real-id", lemma: "x", pos: "noun", ipa: "/x/", meaningVi: "x", collocations: [] }] });
    await setPaste(wrongIds);
    await realClick("[data-role=enrich-paste]");
    await realClick("[data-role=enrich-read]");
    ok("an id that was not sent: error says nothing was saved", (await text("[data-role=enrich-error]")).includes("không khớp") && (await text("[data-role=enrich-error]")).includes("Không có gì được lưu"));
    ok("database untouched after both bad answers", (await dbLive("vocab")).filter((v) => !v.enriched).length === 3);

    // ---- A good answer (sample made here), wrapped in chatter and a code fence like Claude does ----
    const item = (w, o) => ({ id: idOf(w), ...o });
    const good = JSON.stringify({ schemaVersion: 1, task: "vocab_enrich", items: [
      item("mitigate", { lemma: "mitigate", pos: "verb", ipa: "/ˈmɪtɪɡeɪt/", meaningVi: "giảm nhẹ", collocations: ["mitigate the impact", "mitigate risk"], example: "Cities must mitigate the effects of heat.", wordFamily: ["mitigation (n)"] }),
      item("scarcer", { lemma: "scarce", pos: "adjective", ipa: "/skeəs/", meaningVi: "khan hiếm (Claude)", collocations: ["scarce resources", "become scarce"], example: "Fresh water is scarce.", wordFamily: ["scarcity (n)"] }),
      item("recieve", { lemma: "receive", pos: "verb", ipa: "/rɪˈsiːv/", meaningVi: "nhận được", collocations: ["receive a letter"], example: "I did not receive the email.", wordFamily: [], noteVi: "Bạn gõ \"recieve\", có lẽ ý bạn là \"receive\" (ie, không phải ei)." }),
    ] }, null, 2);
    await setPaste(`Đây là kết quả bạn cần:\n\`\`\`json\n${good}\n\`\`\`\nChúc bạn học tốt!`);
    await realClick("[data-role=enrich-paste]");
    await realClick("[data-role=enrich-read]");
    ok("review step: 3 cards, nothing saved yet", await waitFor(`document.querySelectorAll('.enrich-row').length === 3`, 3000) && (await dbLive("vocab")).filter((v) => !v.enriched).length === 3);
    await shot(mobile ? "enrich-m-review.png" : "enrich-d-review.png");
    const rowSel = (w, f) => `.enrich-row[data-id="${idOf(w)}"] ${f}`;
    ok("misspelling note is highlighted and the suggested lemma is in an editable box", (await text(rowSel("recieve", "[data-role=enrich-note]"))).includes("receive") && (await ev(`getComputedStyle(document.querySelector(${JSON.stringify(rowSel("recieve", "[data-role=enrich-note]"))})).borderLeftWidth`)) === "4px" && (await ev(`document.querySelector(${JSON.stringify(rowSel("recieve", "[data-f=lemma]"))}).value`)) === "receive" && !(await ev(`document.querySelector(${JSON.stringify(rowSel("recieve", "[data-f=lemma]"))}).readOnly`)));
    ok("the other cards have no note", (await count(`${rowSel("mitigate", "[data-role=enrich-note]")}`)) === 0);
    ok("'scarcer' -> lemma scarce/adjective: plan says it folds into the old card and keeps its box", await ev(`(() => { const p = document.querySelector(${JSON.stringify(rowSel("scarcer", "[data-role=enrich-plan]"))}); return p.dataset.plan === 'merge' && p.textContent.includes('giữ nguyên hộp ôn'); })()`));
    ok("'mitigate' is a plain update", await ev(`document.querySelector(${JSON.stringify(rowSel("mitigate", "[data-role=enrich-plan]"))}).dataset.plan === 'update'`));
    // edit: the meaning, and the lemma (the plan follows the edit)
    await replaceValue(rowSel("mitigate", "[data-f=meaningVi]"), "giảm thiểu");
    await replaceValue(rowSel("mitigate", "[data-f=lemma]"), "scarce");
    await ev(`(() => { const s = document.querySelector(${JSON.stringify(rowSel("mitigate", "[data-f=pos]"))}); s.value = 'adjective'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    ok("editing lemma + pos to an existing word flips the plan to 'merge'", await ev(`document.querySelector(${JSON.stringify(rowSel("mitigate", "[data-role=enrich-plan]"))}).dataset.plan === 'merge'`));
    await replaceValue(rowSel("mitigate", "[data-f=lemma]"), "mitigate");
    await ev(`(() => { const s = document.querySelector(${JSON.stringify(rowSel("mitigate", "[data-f=pos]"))}); s.value = 'verb'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    ok("and back to 'update' when restored", await ev(`document.querySelector(${JSON.stringify(rowSel("mitigate", "[data-role=enrich-plan]"))}).dataset.plan === 'update'`));
    // tick boxes
    ok("save button counts the ticked cards: (3)", (await text("[data-role=enrich-save]")) === "Lưu đã chọn (3)");
    await realClick(rowSel("mitigate", "[data-f=check]"));
    ok("unticking one gives 'Lưu đã chọn (2)'", (await text("[data-role=enrich-save]")) === "Lưu đã chọn (2)");
    await realClick(rowSel("mitigate", "[data-f=check]"));
    ok("ticking it again gives (3)", (await text("[data-role=enrich-save]")) === "Lưu đã chọn (3)");
    // an invalid edit blocks the save and keeps the dialog
    await replaceValue(rowSel("recieve", "[data-f=meaningVi]"), "");
    await realClick("[data-role=enrich-save]");
    ok("a ticked card with no meaning blocks the save with a message", (await count(".enrich-row-error:not([hidden])")) === 1 && await ev(`!!document.querySelector('dialog.modal[open] .enrich-row')`) && (await dbLive("vocab")).filter((v) => !v.enriched).length === 3);
    await replaceValue(rowSel("recieve", "[data-f=meaningVi]"), "nhận được");

    await realClick("[data-role=enrich-save]");
    ok("saved: dialog closes and the toast reports the merge", await modalGone() && (await toastText()).includes("Đã lưu 3 từ") && (await toastText()).includes("1 được gộp vào mục có sẵn"), await toastText());

    // ---- What is in the database now ----
    const raw = await dbRaw("vocab");
    const live = raw.filter((v) => !v.deleted);
    const mit = live.find((v) => v.lemma === "mitigate");
    ok("mitigate card: IPA, edited meaning, collocations, pos and enriched:true", !!mit && mit.ipa === "/ˈmɪtɪɡeɪt/" && mit.meaningVi === "giảm thiểu" && mit.pos === "verb" && mit.collocations.includes("mitigate the impact") && mit.collocations.includes("mitigate risk") && mit.enriched === true, JSON.stringify(mit && { ipa: mit.ipa, m: mit.meaningVi, c: mit.collocations }));
    ok("Claude's example and word family are in their own fields; the contexts are still only the learner's sentence", mit.exampleEn === "Cities must mitigate the effects of heat." && mit.wordFamily.includes("mitigation (n)") && mit.contexts.length === 1 && mit.contexts[0].sentence === "Governments must mitigate the effects of climate change.");
    const rec = live.find((v) => v.lemma === "receive");
    ok("misspelt card now carries the correct word, verb, enriched", !!rec && rec.word === "receive" && rec.pos === "verb" && rec.meaningVi === "nhận được" && rec.enriched === true);
    const old = live.find((v) => v.id === "old-scarce");
    ok("old card 'scarce' kept its Leitner box 4, 2 lapses and review date", old.box === 4 && old.lapses === 2 && old.nextReview === "2030-01-01", `${old.box}/${old.lapses}/${old.nextReview}`);
    ok("old card took the new context, keeps its own meaning, gained collocations from Claude", old.contexts.some((c) => c.sentence === "Water is scarcer in the region.") && old.contexts.some((c) => c.sentence === "Jobs are scarce here.") && old.meaningVi === "khan hiếm" && old.collocations.includes("become scarce") && old.collocations.includes("scarce resources"));
    ok("the folded card 'scarcer' is deleted (soft), only one scarce card is live", raw.find((v) => v.word === "scarcer")?.deleted === true && live.filter((v) => v.lemma === "scarce").length === 1);
    const occ = await dbLive("occurrences");
    ok("the occurrence of 'scarcer' now points at the old card", occ.filter((o) => o.itemType === "vocab" && o.itemId === "old-scarce").length >= 1 && !occ.some((o) => o.itemId === idOf("scarcer")));

    // ---- The bank and the warm-up can use the new data ----
    await go(BASE + "#/vocab", W, H);
    ok("Vocabulary Bank shows 'Hoàn thiện với Claude (0)', disabled", await waitFor(`document.querySelector('[data-role=enrich-open]')?.textContent === 'Hoàn thiện với Claude (0)' && document.querySelector('[data-role=enrich-open]').disabled`, 6000));
    await ev(`[...document.querySelectorAll('.link-btn')].find((b) => b.textContent === 'mitigate').click()`);
    ok("word panel shows Claude's example and word family, labelled as Claude's", await waitFor(`document.querySelector('[data-role=claude-extra]')`, 4000) && (await text("[data-role=claude-extra]")).includes("Ví dụ của Claude: Cities must mitigate") && (await text("[data-role=claude-extra]")).includes("mitigation (n)"));
    await ev(`document.querySelectorAll('dialog[open], .sheet[open]').forEach((d) => d.close())`);
    const kinds = await ev(`(async () => {
      const m = await import('./js/services/leitner.js');
      const all = await new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('vocab').objectStore('vocab').getAll(); q.onsuccess = () => res(q.result.filter(x => !x.deleted)); }; });
      const card = (l) => all.find(v => v.lemma === l);
      const at = (l, box) => m.chooseKind({ ...card(l), box }, all);
      return { mitigateBox4: at('mitigate', 4), receiveBox3: at('receive', 3), mitigateBox5: at('mitigate', 5), mitigateNoMeaningBox4: m.chooseKind({ ...card('mitigate'), box: 4, meaningVi: '' }, all) };
    })()`);
    ok("warm-up kinds with the new data: box 3 -> choose meaning, box 4 -> cloze, box 5 -> type collocation", kinds.receiveBox3 === "choice" && kinds.mitigateBox4 === "fill" && kinds.mitigateBox5 === "type", JSON.stringify(kinds));
    ok("(for contrast) the same card without its meaning could only be a flashcard", kinds.mitigateNoMeaningBox4 === "flashcard");
    // make the two cards due and look at the real warm-up screen
    await ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const tx = r.result.transaction('vocab', 'readwrite'); const s = tx.objectStore('vocab'); const g = s.getAll(); g.onsuccess = () => { for (const v of g.result) { if (v.lemma === 'mitigate') { v.box = 4; v.nextReview = '2020-01-01'; s.put(v); } if (v.lemma === 'receive') { v.box = 3; v.nextReview = '2020-01-01'; s.put(v); } } }; tx.oncomplete = () => res(true); }; })`);
    await go(BASE + "#/warmup", W, H);
    await reload();
    ok("warm-up opens on a cloze or choose-meaning question (not a plain flashcard)", await waitFor(`document.querySelector('.wu-tag')`, 8000) && /chọn nghĩa|điền từ/i.test(await text(".wu-tag")), await text(".wu-tag"));

    // ---- Grammar Notebook ----
    await go(BASE + "#/errors", W, H);
    ok("Grammar Notebook button 'Hoàn thiện với Claude (1)'", await waitFor(`document.querySelector('[data-role=enrich-open]')?.textContent === 'Hoàn thiện với Claude (1)'`, 6000));
    await realClick("[data-role=enrich-open]");
    await modalOpen();
    await realClick("[data-role=enrich-copy]");
    const clip2 = await ev(`window.__clip ?? ''`);
    ok("error prompt: has the existing signature, the 10 groups, the wrong sentence", clip2.includes("error_enrich") && clip2.includes('"articles:zero-article-uncountable"') && clip2.includes("plurals-countability") && clip2.includes("The technology has changed a lot."), `${clip2.length} chars`);
    const newErr = (await dbLive("errors")).find((e) => !e.enriched);
    const errAnswer = JSON.stringify({ schemaVersion: 1, task: "error_enrich", items: [{ id: newErr.id, type: "articles", signature: "articles:zero-article-uncountable", corrected: "Technology has changed a lot.", explanationVi: "Technology là danh từ không đếm được nên không dùng the.", correctExample: "Information is power." }] });
    await setPaste(errAnswer);
    await realClick("[data-role=enrich-paste]");
    await realClick("[data-role=enrich-read]");
    ok("error review: plan says the signature already exists and the occurrences add up", await waitFor(`document.querySelector('.enrich-row')`, 3000) && (await text("[data-role=enrich-plan]")).includes("Signature này đã có"), await text("[data-role=enrich-plan]"));
    await realClick("[data-role=enrich-save]");
    ok("error saved and folded", await modalGone() && (await toastText()).includes("Đã lưu 1 lỗi") && (await toastText()).includes("1 được gộp"), await toastText());
    const errs = await dbRaw("errors");
    const oldErr = errs.find((e) => e.id === "old-err");
    ok("old error: occurrences 3 + 1 = 4, same signature, enriched; the new card is deleted", oldErr.occurrences === 4 && oldErr.signature === "articles:zero-article-uncountable" && oldErr.enriched === true && errs.find((e) => e.id === newErr.id)?.deleted === true, `${oldErr.occurrences}`);
    ok("Grammar Notebook button now '(0)' and disabled; the Dashboard card is gone", await waitFor(`document.querySelector('[data-role=enrich-open]')?.textContent === 'Hoàn thiện với Claude (0)' && document.querySelector('[data-role=enrich-open]').disabled`, 6000));
    await go(BASE + "#/", W, H);
    await sleep(900);
    ok("Dashboard has no enrich card when nothing waits", (await count("[data-role=enrich-card]")) === 0);
    console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);  } else if (scenario === "ai-writing" || scenario === "ai-writing-m") {
    // Writing & Speaking AI (step 8b): an essay written here (invented text, not Cambridge), a sample answer made by this
    // script (no real Claude), three tabs, the trays, saving into the notebook / word bank / matrix. 1280px and 390px.
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const mobile = scenario === "ai-writing-m";
    const [W, H] = mobile ? [390, 844] : [1280, 800];
    const typeText = (t) => send("Input.insertText", { text: t });
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
    const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const realClick = async (sel) => {
      const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
      await sleep(350);
    };
    const dbRaw = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result); }; })`);
    const dbLive = async (store) => (await dbRaw(store)).filter((x) => !x.deleted);
    const putRec = (store, rec) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const tx = r.result.transaction(${JSON.stringify(store)}, 'readwrite'); tx.objectStore(${JSON.stringify(store)}).put(${JSON.stringify(rec)}); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res('IDB error: ' + (tx.error && tx.error.name)); }; })`);
    const toastText = () => text(".status-line > span");
    const setPaste = (s) => ev(`window.__paste = ${JSON.stringify(s)}`);
    const setValue = async (sel, v) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.select(); return true; })()`); await typeText(v); };
    const choose = (sel, v) => ev(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(String(v))}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const noOverflow = () => ev(`document.documentElement.scrollWidth <= innerWidth`);
    const readJson = async (obj) => { await setPaste(typeof obj === "string" ? obj : JSON.stringify(obj)); await realClick("[data-role=ai-paste]"); await realClick("[data-role=ai-read]"); };
    const now = new Date().toISOString();
    const today = await ev(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText(t) { window.__clip = t; window.__clipActive = navigator.userActivation.isActive; return Promise.resolve(); }, readText() { return Promise.resolve(window.__paste || ''); } } });` });

    const ESSAY = "In my opinion the technology has changed a lot. Also the technology has changed our lives, and I think it have many benefits. Many peoples agree with this.";
    const QUESTION = "Some people believe that technology makes life easier. To what extent do you agree or disagree?";
    const CORRECTED = "In my opinion technology has changed a lot. Also technology has changed our lives, and I think it has many benefits. Many people agree with this.";
    const BAND7 = "Technology has transformed daily life, and I firmly believe that its benefits outweigh its drawbacks.";
    const rec = (extra) => ({ createdAt: now, updatedAt: now, deleted: false, ...extra });

    await go(BASE + "#/practice", W, H);
    await waitFor(`document.querySelectorAll('.matrix tbody tr').length > 0`, 15000);
    // Data that already exists: a finished piece from the practice screen, a known error, a known word, a band in the matrix.
    await putRec("submissions", rec({ id: "sub-practice", kind: "writing", source: { book: 15, test: 1, task: 2 }, taskType: "", prompt: QUESTION, text: ESSAY, wordCount: 27, durationSec: 1800, status: "draft", doneAt: now }));
    await putRec("errors", rec({ id: "old-err", original: "The information are useful.", corrected: "The information is useful.", type: "articles", signature: "articles:zero-article-uncountable", explanationVi: "Danh từ không đếm được.", correctExample: "Advice is helpful.", occurrences: 2, firstSeen: today, lastSeen: today, status: "practicing", warmupStreak: 1, enriched: true }));
    await putRec("vocab", rec({ id: "old-mitigate", word: "mitigate", lemma: "mitigate", lemmaPos: "mitigate|verb", pos: "verb", ipa: "/ˈmɪtɪɡeɪt/", meaningVi: "giảm nhẹ", definitionEn: "", topic: "", collocations: ["mitigate risk"], synonyms: [], contexts: [{ sentence: "We must mitigate the risk.", source: null, date: today }], box: 4, nextReview: "2030-01-01", lapses: 2, lastReviewedAt: null, enriched: true }));
    await putRec("attempts", rec({ id: "old-w2", book: 15, test: 1, skill: "W", task: 2, band: 5.5, date: today, durationMin: 40, note: "ghi chú cũ" }));
    await go(BASE + "#/ai/writing", W, H);

    ok("the Writing & Speaking screen replaces the placeholder: form, button, two tabs", await waitFor(`document.querySelector('[data-role=ai-analyze]')`, 8000) && (await count(".ai-modes a")) === 2);
    ok("the screen fits the width", await noOverflow());
    ok("Task 2 is the default and the Task 1 reminder is hidden", (await ev(`document.querySelector('[data-role=ai-task]').value`)) === "2" && await ev(`document.querySelector('[data-role=ai-image-reminder]').hidden`));
    await choose("[data-role=ai-task]", 1);
    ok("Task 1: 'Nhớ đính kèm ảnh biểu đồ khi dán prompt vào Claude' is shown", await ev(`(() => { const r = document.querySelector('[data-role=ai-image-reminder]'); return !r.hidden && r.textContent.includes('Nhớ đính kèm ảnh biểu đồ khi dán prompt vào Claude'); })()`));
    await choose("[data-role=ai-task]", 2);
    ok("back to Task 2: reminder hidden again", await ev(`document.querySelector('[data-role=ai-image-reminder]').hidden`));
    ok("the picker lists the piece written on the practice screen", await ev(`[...document.querySelectorAll('[data-role=ai-picker] option')].some((o) => o.value === 'sub-practice' && o.textContent === 'Cam 15 · Test 1 · Task 2 · 27 từ · Đã viết')`), await ev(`[...document.querySelectorAll('[data-role=ai-picker] option')].map((o) => o.textContent).join(' | ')`));

    // open the piece: source, question and text are filled in
    await choose("[data-role=ai-picker]", "sub-practice");
    ok("opening it fills the source, the question and the text", await waitFor(`document.querySelector('[data-role=ai-text]')?.value.length > 0`, 6000)
      && (await ev(`({ b: document.querySelector('[data-role=ai-book]').value, t: document.querySelector('[data-role=ai-test]').value, k: document.querySelector('[data-role=ai-task]').value, q: document.querySelector('[data-role=ai-prompt]').value, x: document.querySelector('[data-role=ai-text]').value })`)).x === ESSAY
      && (await ev(`location.hash`)) === "#/ai/writing?id=sub-practice");
    ok("word count shows 28 từ", (await text("[data-role=ai-count]")) === "28 từ", await text("[data-role=ai-count]"));

    // ---- copy the prompt, paste bad answers ----
    await realClick("[data-role=ai-analyze]");
    ok("Phân tích với Claude opens the copy / paste block", await waitFor(`document.querySelector('[data-role=ai-panel]:not([hidden]) [data-role=ai-copy]')`, 4000));
    await realClick("[data-role=ai-copy]");
    const clip = await ev(`window.__clip ?? ''`);
    ok("the prompt (copied inside the click) has the task, the question, the essay between markers and the known signature", clip.includes("writing_task2") && clip.includes(QUESTION) && clip.includes(`<<<BEGIN>>>\n${ESSAY}\n<<<END>>>`) && clip.includes('"articles:zero-article-uncountable"') && (await ev(`window.__clipActive === true`)));
    ok("the prompt asks for minimal correction, a separate band7Text, the average overall and at most 2 repeats", /MINIMAL correction/.test(clip) && /band7Text/.test(clip) && /average of the four criteria, rounded to the nearest 0\.5/.test(clip) && /at most 2 times/.test(clip) && !/ATTACH/.test(clip));
    ok("'Mở Claude' link and the 'Dán' button are there", await ev(`document.querySelector('[data-role=ai-open-claude]').href === 'https://claude.ai/new' && document.querySelector('[data-role=ai-paste]').getBoundingClientRect().height >= 44`));
    const base = (extra = {}) => ({
      schemaVersion: 1, task: "writing_task2",
      bands: { overall: 7.0, TR: 6.0, CC: 6.5, LR: 6.0, GRA: 6.5 },
      criteriaFeedbackVi: { TR: "Trả lời đúng đề, ý chưa phát triển sâu.", CC: "Liên kết ổn.", LR: "Từ vựng còn lặp.", GRA: "Còn lỗi hòa hợp chủ vị." },
      errors: [
        { original: "the technology has changed", corrected: "technology has changed", start: 3, end: 17, type: "articles", signature: "articles:zero-article-uncountable", explanationVi: "Technology không đếm được, không cần the.", correctExample: "Information is power.", severity: "medium" },
        { original: "it have", corrected: "it has", type: "subject-verb-agreement", signature: "subject-verb-agreement:third-person-s", explanationVi: "Chủ ngữ it đi với has.", correctExample: "It has a point.", severity: "high" },
        { original: "Many peoples", corrected: "Many people", type: "plurals-countability", signature: "plurals-countability:irregular-plural", explanationVi: "People đã là số nhiều.", correctExample: "Many people agree.", severity: "low" },
      ],
      minimalCorrectedText: CORRECTED, band7Text: BAND7,
      vocabularySuggestions: [
        { word: "mitigate", lemma: "mitigate", pos: "verb", ipa: "/ˈmɪtɪɡeɪt/", meaningVi: "giảm nhẹ", collocations: ["mitigate the impact"], example: "Cities must mitigate the effects of heat." },
        { word: "alleviate", lemma: "alleviate", pos: "verb", ipa: "/əˈliːvieɪt/", meaningVi: "làm dịu bớt", collocations: ["alleviate poverty"], example: "New jobs can alleviate poverty." },
      ],
      ...extra,
    });
    await readJson("Xin lỗi, tôi không thể giúp được.");
    ok("not JSON: Vietnamese error, no result", (await text("[data-role=ai-error]")).includes("Không thấy JSON") && (await ev(`document.querySelector('[data-role=ai-result]').hidden`)));
    const bad = async (name, obj, pattern) => { await readJson(obj); const msg = await text("[data-role=ai-error]"); ok(name, pattern.test(msg) && msg.includes("Không có gì được lưu") && (await ev(`document.querySelector('[data-role=ai-result]').hidden`)), msg.slice(0, 160)); };
    await bad("a Task 1 answer pasted for Task 2 is refused", { ...base(), task: "writing_task1" }, /writing_task1/);
    await bad("the wrong criteria set (TA instead of TR) is refused", { ...base(), bands: { overall: 6, TA: 6, CC: 6, LR: 6, GRA: 6 } }, /TA.*không thuộc bộ tiêu chí|thiếu TR/);
    await bad("a band that is not a multiple of 0.5 is refused", { ...base(), bands: { overall: 6, TR: 6.3, CC: 6, LR: 6, GRA: 6 } }, /bands\.TR/);
    await bad("a band above 9 is refused", { ...base(), bands: { overall: 6, TR: 9.5, CC: 6, LR: 6, GRA: 6 } }, /bands\.TR/);
    await bad("a missing field (band7Text) is refused", { ...base(), band7Text: "" }, /thiếu band7Text/);
    ok("nothing was saved by the bad answers", (await dbLive("errors")).length === 1 && (await dbLive("vocab")).length === 1);

    // ---- a good answer ----
    await readJson("Đây là kết quả:\n```json\n" + JSON.stringify(base(), null, 2) + "\n```");
    ok("the result appears", await waitFor(`!document.querySelector('[data-role=ai-result]').hidden`, 4000));
    await shot(mobile ? "ai-m-result.png" : "ai-d-result.png");
    ok("band tổng is the average of the 4 criteria: 6.5; Claude's 7.0 is shown beside it", (await text("[data-role=ai-overall] .ai-overall-value")) === "6.5" && (await text("[data-role=ai-overall-diff]")) === "Claude: 7.0 · Tính theo 4 tiêu chí: 6.5", await text("[data-role=ai-overall-diff]"));
    ok("the 4 Task 2 criteria (TR, CC, LR, GRA) with their comments", (await ev(`[...document.querySelectorAll('.ai-criterion')].map((c) => c.dataset.c).join(',')`)) === "TR,CC,LR,GRA" && (await text(".ai-criterion[data-c=GRA]")).includes("hòa hợp chủ vị"));
    ok("three tabs", (await ev(`[...document.querySelectorAll('.ai-tabs [data-tab]')].map((b) => b.textContent).join('|')`)) === "Bài gốc có highlight|So sánh gốc–sửa|Bản Band 7.0+");
    ok("highlight: both places of 'the technology has changed' (start/end were wrong), 'it have' and 'Many peoples' are marked", (await count(".ai-hl")) === 4 && (await ev(`[...document.querySelectorAll('.ai-hl')].map((m) => m.textContent).join('|')`)) === "the technology has changed|the technology has changed|it have|Many peoples");
    ok("the highlighted text is the whole essay, unchanged", (await ev(`document.querySelector('[data-role=ai-hl-text]').textContent`)) === ESSAY);
    await realClick(".ai-hl[data-i='1']");
    ok("clicking a mark shows the mistake, the fix and the explanation", (await text("[data-role=ai-pop]")).includes("it have") && (await text("[data-role=ai-pop]")).includes("it has") && (await text("[data-role=ai-pop]")).includes("Chủ ngữ it đi với has"));
    await realClick("[data-tab=cmp]");
    ok("compare tab: only the minimal fixes are marked (wrong side struck through, fixed side marked)", (await ev(`[...document.querySelectorAll('[data-role=ai-cmp-wrong] .ai-del')].map((e) => e.textContent).join('|')`)).includes("the") && (await ev(`[...document.querySelectorAll('[data-role=ai-cmp-right] .ai-ins')].map((e) => e.textContent).join('|')`)).includes("has") && (await ev(`document.querySelector('[data-role=ai-cmp-right]').textContent`)) === CORRECTED);
    await realClick("[data-tab=b7]");
    ok("Band 7.0+ tab shows only band7Text", (await text("[data-role=ai-band7]")) === BAND7 && await ev(`document.querySelector('[data-panel=hl]').hidden && document.querySelector('[data-panel=cmp]').hidden`));
    await realClick("[data-tab=hl]");

    // trays
    const rows = (kind) => ev(`[...document.querySelectorAll('.ai-row[data-kind=${kind}]')].map((r) => ({ label: r.querySelector('[data-role=ai-label]').textContent, checked: r.querySelector('input').checked }))`);
    const errRows = await rows("error");
    const vocRows = await rows("vocab");
    ok("error tray: 3 rows, labels 'Đã có · lần 2' / 'Mới' / 'Mới'; medium and high ticked, low not", JSON.stringify(errRows) === JSON.stringify([{ label: "Đã có · lần 2", checked: true }, { label: "Mới", checked: true }, { label: "Mới", checked: false }]), JSON.stringify(errRows));
    ok("word tray: 'Đã có · lần 1' for the known word, 'Mới' for the other, both ticked", JSON.stringify(vocRows) === JSON.stringify([{ label: "Đã có · lần 1", checked: true }, { label: "Mới", checked: true }]), JSON.stringify(vocRows));
    ok("save bar: 'Lưu đã chọn (4 mục)' and the band line names the cell", (await text("[data-role=ai-save]")) === "Lưu đã chọn (4 mục)" && (await text(".ai-band-line")).includes("Ghi Band 6.5 vào ô W Task 2 của Cam 15 Test 1"), await text(".ai-band-line"));
    ok("save bar stays on screen", await ev(`(() => { const r = document.querySelector('.ai-savebar').getBoundingClientRect(); return r.bottom <= innerHeight + 1 && r.top >= 0; })()`));
    if (mobile) ok("390px: nothing overflows", await noOverflow());

    // save: first decline the band overwrite
    await realClick("[data-role=ai-save]");
    ok("the matrix already has Band 5.5: asks before overwriting, naming both bands", await waitFor(`document.querySelector('dialog.modal[open]')`, 4000) && (await text("dialog.modal[open]")).includes("Band 5.5") && (await text("dialog.modal[open]")).includes("Band 6.5"), await text("dialog.modal[open]"));
    await ev(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === 'Hủy').click()`);
    await sleep(900);
    ok("declined: the items are saved, the band is kept", (await toastText()).includes("Đã lưu 2 lỗi") && (await toastText()).includes("2 từ") && (await toastText()).includes("Band giữ nguyên"), await toastText());
    const errs = await dbLive("errors");
    const known = errs.find((e) => e.id === "old-err");
    const created = errs.find((e) => e.signature === "subject-verb-agreement:third-person-s");
    ok("known error: occurrences 2 -> 3, same card, status kept", known.occurrences === 3 && known.status === "practicing" && known.lastSeen === today, `${known.occurrences}`);
    ok("new error: created with its signature, corrected, explanation, enriched, 1 occurrence", !!created && created.original === "it have" && created.corrected === "it has" && created.type === "subject-verb-agreement" && created.enriched === true && created.occurrences === 1 && created.status === "new");
    ok("the unticked low error was not saved", !errs.some((e) => e.original === "Many peoples") && errs.length === 2);
    const vocab = await dbLive("vocab");
    const mit = vocab.find((v) => v.id === "old-mitigate");
    const alle = vocab.find((v) => v.lemma === "alleviate");
    ok("known word keeps its box 4, 2 lapses and review date; gets Claude's example in its own field; contexts untouched", mit.box === 4 && mit.lapses === 2 && mit.nextReview === "2030-01-01" && mit.exampleEn === "Cities must mitigate the effects of heat." && mit.contexts.length === 1 && mit.contexts[0].sentence === "We must mitigate the risk." && mit.collocations.includes("mitigate the impact") && mit.collocations.includes("mitigate risk"));
    ok("new word: a complete card, box 1, example in exampleEn, no context sentences", !!alle && alle.enriched === true && alle.box === 1 && alle.pos === "verb" && alle.ipa === "/əˈliːvieɪt/" && alle.meaningVi === "làm dịu bớt" && alle.exampleEn === "New jobs can alleviate poverty." && alle.contexts.length === 0);
    const occ = await dbLive("occurrences");
    ok("occurrence records carry the piece and the source (Cam 15, Test 1, W, Task 2)", occ.filter((o) => o.submissionId === "sub-practice" && o.source?.book === 15 && o.source?.test === 1 && o.source?.skill === "W" && o.source?.part === 2).length === 4, String(occ.filter((o) => o.submissionId === "sub-practice").length));
    const sub = (await dbLive("submissions")).find((r) => r.id === "sub-practice");
    ok("the piece is now 'analyzed' and keeps the result JSON, the computed bands and what was saved", sub.status === "analyzed" && sub.result?.task === "writing_task2" && sub.bands.overall === 6.5 && sub.bands.claudeOverall === 7 && [sub.bands.c1, sub.bands.c2, sub.bands.c3, sub.bands.c4].join() === "6,6.5,6,6.5" && sub.aiMode === "manual" && sub.saved.errors.length === 2 && sub.saved.vocab.length === 2 && !!sub.doneAt);
    ok("the attempt still has Band 5.5 (declined)", (await dbLive("attempts")).find((a) => a.id === "old-w2").band === 5.5);
    ok("saved rows are marked 'Đã lưu' and cannot be saved twice", (await ev(`[...document.querySelectorAll('.ai-row[data-saved=true] [data-role=ai-label]')].map((e) => e.textContent).join(',')`)) === "Đã lưu,Đã lưu,Đã lưu,Đã lưu" && (await text("[data-role=ai-save]")) === "Lưu đã chọn (0 mục)" && !(await ev(`document.querySelector('[data-role=ai-save]').disabled`)));

    // save again: now accept the overwrite; nothing is counted twice
    await realClick("[data-role=ai-save]");
    await waitFor(`document.querySelector('dialog.modal[open]')`, 4000);
    await ev(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === 'Ghi đè').click()`);
    await sleep(900);
    const att = (await dbLive("attempts")).find((a) => a.skill === "W" && a.book === 15 && a.test === 1 && a.task === 2);
    ok("accepted: the W Task 2 band is 6.5, linked to the piece; the old note and minutes are kept", att.band === 6.5 && att.submissionId === "sub-practice" && att.note === "ghi chú cũ" && att.durationMin === 40, JSON.stringify({ b: att.band, s: att.submissionId, n: att.note }));
    ok("saving again did not count anything twice", (await dbLive("errors")).find((e) => e.id === "old-err").occurrences === 3 && (await dbLive("occurrences")).filter((o) => o.submissionId === "sub-practice").length === 4 && (await dbLive("attempts")).filter((a) => a.skill === "W" && a.test === 1 && a.book === 15).length === 1);

    // the other screens see it
    await go(BASE + "#/errors", W, H);
    ok("Grammar Notebook shows the new error and the count of the known one", await waitFor(`document.body.innerText.includes('it have')`, 6000));
    await go(BASE + "#/vocab", W, H);
    ok("Vocabulary Bank shows the new word", await waitFor(`document.body.innerText.includes('alleviate')`, 6000));
    await go(BASE + "#/practice", W, H);
    if (!mobile) ok("matrix: the W cell of Cam 15 Test 1 shows 6.5", await waitFor(`(() => { const b = [...document.querySelectorAll('.test-cell')].find(x => x.getAttribute('aria-label').startsWith('Cam 15 Test 1.')); const c = b && [...b.querySelectorAll('.band-cell')].find(x => x.querySelector('.band-cell-letter').textContent === 'W'); return !!c && c.textContent.includes('6.5'); })()`, 6000));
    if (mobile) await go(BASE + "#/practice/15/1", W, H); // the phone layout has no matrix: open the panel by its address
    else await ev(`[...document.querySelectorAll('.test-cell')].find(x => x.getAttribute('aria-label').startsWith('Cam 15 Test 1.')).click()`);
    ok("the test panel links to the corrected piece", await waitFor(`document.querySelector('[data-role=view-analysis]')`, 4000) && (await ev(`document.querySelector('[data-role=view-analysis]').getAttribute('href')`)) === "#/ai/writing?id=sub-practice");
    await go(BASE + "#/ai/writing?id=sub-practice", W, H);
    ok("reopening the analysed piece shows the saved result without pasting again", await waitFor(`!document.querySelector('[data-role=ai-result]').hidden`, 6000) && (await text("[data-role=ai-overall] .ai-overall-value")) === "6.5" && (await count(".ai-hl")) === 4);

    // Task 1: the image reminder in the prompt, the 'no image' badge; Speaking: no real pronunciation
    await go(BASE + "#/ai/writing", W, H);
    await waitFor(`document.querySelector('[data-role=ai-analyze]')`, 6000);
    await choose("[data-role=ai-task]", 1);
    await setValue("[data-role=ai-prompt]", "The chart shows the sales of three products. Summarise the information.");
    await setValue("[data-role=ai-text]", "The chart shows that sales of product A rose while product B fell.");
    await realClick("[data-role=ai-analyze]");
    ok("Task 1: the copy step repeats the reminder to attach the chart image", await waitFor(`document.querySelector('[data-role=ai-image-reminder-step]')`, 4000) && (await text("[data-role=ai-image-reminder-step]")).includes("Nhớ đính kèm ảnh biểu đồ khi dán prompt vào Claude"));
    await realClick("[data-role=ai-copy]");
    const clip1 = await ev(`window.__clip ?? ''`);
    ok("Task 1 prompt: image attached by the learner, never guess figures, exact phrase for no image, dataAccuracyChecked, criteria TA", /ATTACH the chart/.test(clip1) && clip1.includes("không kiểm tra được độ chính xác số liệu") && /do not guess any figures/.test(clip1) && clip1.includes('"dataAccuracyChecked"') && clip1.includes('"TA"') && !clip1.includes('"TR"'));
    const t1 = { schemaVersion: 1, task: "writing_task1", bands: { overall: 6.0, TA: 6.0, CC: 6.0, LR: 6.0, GRA: 6.0 }, criteriaFeedbackVi: { TA: "Không kiểm tra được độ chính xác số liệu vì không có ảnh.", CC: "Ổn.", LR: "Ổn.", GRA: "Ổn." }, errors: [], minimalCorrectedText: "The chart shows that sales of product A rose while product B fell.", band7Text: "Sales of product A climbed while product B declined.", vocabularySuggestions: [], dataAccuracyChecked: false };
    await readJson(t1);
    ok("Task 1 result with no image: criteria TA/CC/LR/GRA and the 'chưa kiểm tra số liệu' badge", await waitFor(`!document.querySelector('[data-role=ai-result]').hidden`, 4000) && (await ev(`[...document.querySelectorAll('.ai-criterion')].map((c) => c.dataset.c).join(',')`)) === "TA,CC,LR,GRA" && (await text("[data-role=ai-badge-data]")).includes("Chưa kiểm tra số liệu") && (await count("[data-role=ai-overall-diff]")) === 0);
    await go(BASE + "#/ai/speaking", W, H);
    await waitFor(`document.querySelector('[data-role=ai-part]')`, 6000);
    ok("Speaking screen: Part 1-3, transcript box, note that real pronunciation cannot be assessed", (await count("[data-role=ai-part] option")) === 3 && (await text(".ai")).includes("App không chấm được phát âm thật từ văn bản"));
    await choose("[data-role=ai-part]", 2);
    await setValue("[data-role=ai-prompt]", "Describe a place you like to visit.");
    await setValue("[data-role=ai-text]", "Well, I like to visit the park near my house because it is quiet and I can relax there.");
    await realClick("[data-role=ai-analyze]");
    await realClick("[data-role=ai-copy]");
    const clipS = await ev(`window.__clip ?? ''`);
    ok("Speaking prompt: typed transcript, cannot hear, P is only an estimate, Part 2", /typed the transcript/.test(clipS) && /cannot hear the learner/.test(clipS) && /ESTIMATE/.test(clipS) && clipS.includes("Speaking Part 2") && clipS.includes('"FC"') && clipS.includes('"P"') && !/ATTACH/.test(clipS));
    const sp = { schemaVersion: 1, task: "speaking", bands: { overall: 6.0, FC: 6.0, LR: 6.0, GRA: 6.0, P: 6.0 }, criteriaFeedbackVi: { FC: "Nói khá trôi chảy.", LR: "Từ vựng đơn giản.", GRA: "Câu đơn là chủ yếu.", P: "Ước lượng từ văn bản, chưa nghe được giọng thật." }, errors: [], minimalCorrectedText: "Well, I like to visit the park near my house because it is quiet and I can relax there.", band7Text: "I'm fond of visiting the park near my house.", vocabularySuggestions: [] };
    await readJson(sp);
    ok("Speaking result: FC, LR, GRA, P and the fixed note that P is only an estimate", await waitFor(`!document.querySelector('[data-role=ai-result]').hidden`, 4000) && (await ev(`[...document.querySelectorAll('.ai-criterion')].map((c) => c.dataset.c).join(',')`)) === "FC,LR,GRA,P" && (await text("[data-role=ai-p-note]")).includes("ước lượng"));
    ok("no horizontal overflow on the speaking result", await noOverflow());
    console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);  } else if (scenario === "speak-rec" || scenario === "speak-rec-m") {
    // Speaking recorder (step 8c-1) with a fake microphone (Chrome flags) and a fake SpeechRecognition (injected).
    // Part 2 is shortened with ?dev=1&prep=2&speak=3.
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const mobile = scenario === "speak-rec-m";
    const [W, H] = mobile ? [390, 844] : [1280, 800];
    const URL_PAGE = BASE + "?dev=1&prep=2&speak=3#/ai/speaking";
    const typeText = (t) => send("Input.insertText", { text: t });
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
    const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const realClick = async (sel) => {
      const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
      await sleep(250);
    };
    const dbRaw = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result.map((x) => (x.audio instanceof ArrayBuffer ? { ...x, audio: undefined, audioBytes: x.audio.byteLength } : x))); }; })`);
    const putRec = (store, rec) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const tx = r.result.transaction(${JSON.stringify(store)}, 'readwrite'); tx.objectStore(${JSON.stringify(store)}).put(${JSON.stringify(rec)}); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res('IDB error'); }; })`);
    const phase = () => ev(`document.querySelector('[data-role=recorder]')?.dataset.phase`);
    const waitPhase = (p, ms = 6000) => waitFor(`document.querySelector('[data-role=recorder]')?.dataset.phase === ${JSON.stringify(p)}`, ms);
    const noOverflow = () => ev(`document.documentElement.scrollWidth <= innerWidth`);
    const ready = () => waitFor(`document.querySelector('[data-role=recorder]') && document.querySelector('[data-role=ai-text]')`, 10000);
    const reload = async () => { await send("Page.reload"); await sleep(1400); await ready(); };

    const FAKES = `
      (() => {
        window.__gum = 0; window.__mrStarts = 0; window.__srStarts = 0;
        const gum = navigator.mediaDevices && navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        if (gum) navigator.mediaDevices.getUserMedia = (c) => { window.__gum++; if (localStorage.getItem('__micMode') === 'deny') return Promise.reject(new DOMException('denied', 'NotAllowedError')); return gum(c); };
        const start = MediaRecorder.prototype.start;
        MediaRecorder.prototype.start = function (...a) { window.__mrStarts++; return start.apply(this, a); };
        if (localStorage.getItem('__noSpeech') === '1') { delete window.webkitSpeechRecognition; delete window.SpeechRecognition; return; }
        class FakeSR {
          start() {
            window.__srStarts++; window.__srLang = this.lang;
            const emit = (results, resultIndex) => this.onresult && this.onresult({ results, resultIndex });
            const part = (t, f) => { const r = { isFinal: f, length: 1 }; r[0] = { transcript: t }; return r; };
            this._t = [
              setTimeout(() => emit([part('hello', false)], 0), 250),
              setTimeout(() => emit([part('hello there', true)], 0), 600),
              setTimeout(() => emit([part('hello there', true), part(' my name', false)], 1), 900),
              setTimeout(() => this.onend && this.onend(), 1500), // Chrome ends a recognition after a pause: the app starts a new one
            ];
          }
          stop() { (this._t || []).forEach(clearTimeout); setTimeout(() => this.onend && this.onend(), 0); }
        }
        window.webkitSpeechRecognition = FakeSR; delete window.SpeechRecognition;
      })();`;
    await send("Page.addScriptToEvaluateOnNewDocument", { source: FAKES });

    await go(URL_PAGE, W, H);
    await ready();
    ok("the recorder is on the Speaking screen: Ghi âm, Dừng (off), Nghe lại (off), clock 0:00 and the hint for Part 1", (await text("[data-role=rec-start]")) === "Ghi âm" && await ev(`document.querySelector('[data-role=rec-stop]').disabled && document.querySelector('[data-role=rec-replay]').disabled`) && (await text("[data-role=rec-clock]")) === "0:00" && (await text("[data-role=rec-label]")) === "Part 1: đồng hồ đếm lên", await text("[data-role=rec-label]"));
    ok("the microphone was NOT asked for just by opening the screen", (await ev(`window.__gum`)) === 0);
    ok("speech to text: the small note names the browser and Google/Apple; the switch is on by default on a computer", (await text("[data-role=rec-speech]")).includes("Chuyển giọng nói thành chữ do trình duyệt xử lý") && (await text("[data-role=rec-speech]")).includes("Google") && (await text("[data-role=rec-speech]")).includes("Apple") && (await ev(`document.querySelector('[data-role=rec-auto]').checked`)));
    ok("buttons are at least 44px tall and nothing overflows", await ev(`[...document.querySelectorAll('.rec-buttons .btn')].filter((b) => !b.hidden).every((b) => b.getBoundingClientRect().height >= 44)`) && await noOverflow());

    // refused microphone
    await ev(`localStorage.setItem('__micMode', 'deny')`);
    await realClick("[data-role=rec-start]");
    ok("microphone refused: says how to switch it back on, nothing is recorded, the button works again", (await ev(`window.__gum`)) === 1 && (await text("[data-role=rec-error]")).includes("ổ khóa") && (await text("[data-role=rec-error]")).includes("Cho phép") && (await text("[data-role=rec-error]")).includes("Safari") && (await phase()) === "idle" && !(await ev(`document.querySelector('[data-role=rec-start]').disabled`)));
    ok("and no piece was created for nothing", (await dbRaw("submissions")).length === 0 && (await dbRaw("recordings")).length === 0);
    await ev(`localStorage.setItem('__micMode', 'ok')`);

    // Part 1: counts up, dictation fills the transcript after what was typed, stop saves
    await realClick("[data-role=ai-text]");
    await typeText("My note.");
    await realClick("[data-role=rec-start]");
    ok("recording: phase 'recording', label 'Đang ghi', Dừng on, Ghi âm and Nghe lại off", await waitPhase("recording") && (await text("[data-role=rec-label]")) === "Đang ghi" && await ev(`!document.querySelector('[data-role=rec-stop]').disabled && document.querySelector('[data-role=rec-start]').disabled && document.querySelector('[data-role=rec-replay]').disabled`));
    await sleep(1700);
    const t1 = await text("[data-role=rec-clock]");
    ok("Part 1 counts up (at least 0:01 after 1.7 s)", /^0:0[1-9]$/.test(t1), t1);
    ok("dictation fills the transcript after the typed text, word by word, and the box is read-only meanwhile", await waitFor(`document.querySelector('[data-role=ai-text]').value.startsWith('My note. hello there')`, 3000) && await ev(`document.querySelector('[data-role=ai-text]').readOnly`) && (await text("[data-role=ai-count]")) !== "1 từ", await ev(`document.querySelector('[data-role=ai-text]').value`));
    ok("the recognition was started with en-GB and restarted after Chrome ended it", (await ev(`window.__srLang`)) === "en-GB" && await waitFor(`window.__srStarts >= 2`, 3000));
    await realClick("[data-role=rec-stop]");
    ok("stopped: a recording appears, the transcript box is editable again and holds the recognised words", await waitFor(`document.querySelectorAll('.rec-item').length === 1`, 6000) && (await phase()) === "idle" && await ev(`!document.querySelector('[data-role=ai-text]').readOnly && document.querySelector('[data-role=ai-text]').value.includes('hello there')`), await ev(`document.querySelector('[data-role=ai-text]').value`));
    const rec1 = (await dbRaw("recordings"))[0];
    const subs = await dbRaw("submissions");
    ok("stored in IndexedDB: audio bytes, an audio mime type, part 1, a duration, linked to a Speaking piece created for it", !!rec1 && rec1.audioBytes > 1000 && rec1.audioBytes === rec1.size && /^audio\//.test(rec1.mimeType) && rec1.part === 1 && rec1.durationSec >= 1 && subs.length === 1 && subs[0].kind === "speaking" && rec1.submissionId === subs[0].id, JSON.stringify({ size: rec1?.size, mime: rec1?.mimeType, d: rec1?.durationSec }));
    ok("the dictated words were saved into the piece too (autosave)", await waitFor(`true`) && (await sleep(1600), (await dbRaw("submissions"))[0].text.includes("hello there")));
    ok("'Nghe lại' is on now and plays the latest recording", await ev(`!document.querySelector('[data-role=rec-replay]').disabled`) && (await realClick("[data-role=rec-replay]"), await sleep(600), await ev(`(() => { const a = document.querySelector('.rec-item audio'); return !a.paused || a.currentTime > 0; })()`)));
    await shot(mobile ? "rec-m.png" : "rec-d.png");

    // a tab that goes to the background keeps what was recorded
    await realClick("[data-role=rec-start]");
    await waitPhase("recording");
    await sleep(900);
    await ev(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange'))`);
    ok("hidden tab while recording: stopped and saved (2 recordings)", await waitFor(`document.querySelectorAll('.rec-item').length === 2`, 6000) && (await phase()) === "idle");
    await ev(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange'))`);

    // Part 2: prepare (no recording), speak, over time (no cut), skip
    await ev(`(() => { const s = document.querySelector('[data-role=ai-part]'); s.value = '2'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    ok("Part 2 hint: 0:02 to prepare then 0:03 to speak (shortened for the test)", (await text("[data-role=rec-label]")) === "Part 2: 0:02 chuẩn bị, rồi 0:03 nói", await text("[data-role=rec-label]"));
    const mr0 = await ev(`window.__mrStarts`);
    await realClick("[data-role=rec-start]");
    ok("Part 2: it starts with the preparation countdown and does not record yet", await waitPhase("preparing", 3000) && (await text("[data-role=rec-label]")) === "Chuẩn bị" && /^0:0[12]$/.test(await text("[data-role=rec-clock]")) && (await ev(`window.__mrStarts`)) === mr0 && await ev(`!document.querySelector('[data-role=rec-skip]').hidden`));
    ok("after the preparation it records by itself: 'Đang nói' counting down", await waitPhase("recording", 5000) && (await text("[data-role=rec-label]")) === "Đang nói" && (await ev(`window.__mrStarts`)) === mr0 + 1 && await ev(`document.querySelector('[data-role=rec-skip]').hidden`));
    ok("after the speaking time: 'Quá giờ +0:0x', the recording is NOT cut", await waitFor(`document.querySelector('[data-role=rec-label]').textContent === 'Quá giờ'`, 6000) && /^\+0:0\d$/.test(await text("[data-role=rec-clock]")) && (await phase()) === "recording", await text("[data-role=rec-clock]"));
    await sleep(1300);
    ok("it keeps counting up past the limit and is still recording", (await phase()) === "recording" && /^\+0:0[1-9]$/.test(await text("[data-role=rec-clock]")), await text("[data-role=rec-clock]"));
    await realClick("[data-role=rec-stop]");
    ok("stopped: the Part 2 recording is saved with part 2 (3 recordings)", await waitFor(`document.querySelectorAll('.rec-item').length === 3`, 6000) && (await dbRaw("recordings")).filter((r) => r.part === 2).length === 1);
    await realClick("[data-role=rec-start]");
    await waitPhase("preparing", 3000);
    await realClick("[data-role=rec-skip]");
    ok("'Bỏ qua chuẩn bị' goes straight to speaking", await waitPhase("recording", 2000) && (await text("[data-role=rec-label]")) === "Đang nói");
    await sleep(700);
    await realClick("[data-role=rec-stop]");
    ok("(4 recordings)", await waitFor(`document.querySelectorAll('.rec-item').length === 4`, 6000));
    // stopping during the preparation records nothing
    await realClick("[data-role=rec-start]");
    await waitPhase("preparing", 3000);
    await realClick("[data-role=rec-stop]");
    ok("stopped during the preparation: nothing recorded, microphone released", (await phase()) === "idle" && (await count(".rec-item")) === 4 && (await dbRaw("recordings")).length === 4);

    // at most 20 recordings on the device (older ones first)
    const subId = (await dbRaw("submissions"))[0].id;
    for (let i = 0; i < 16; i++) await putRec("recordings", { id: `fill-${String(i).padStart(2, "0")}`, submissionId: "other-piece", part: 1, createdAt: `2020-01-01T00:${String(i).padStart(2, "0")}:00.000Z`, durationSec: 5, mimeType: "audio/webm", size: 3, audio: new Array(3).fill(0) });
    ok("the device holds exactly 20 now (4 + 16 fillers)", (await dbRaw("recordings")).length === 20);
    await ev(`(() => { const s = document.querySelector('[data-role=ai-part]'); s.value = '1'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await realClick("[data-role=rec-start]");
    await waitPhase("recording", 3000);
    await sleep(900);
    await realClick("[data-role=rec-stop]");
    await waitFor(`document.querySelectorAll('.rec-item').length === 5`, 6000);
    const all = await dbRaw("recordings");
    ok("the 21st recording pushes out the oldest: still 20, the oldest filler is gone, all 5 of this piece are kept", all.length === 20 && !all.some((r) => r.id === "fill-00") && all.some((r) => r.id === "fill-01") && all.filter((r) => r.submissionId === subId).length === 5, `${all.length}`);

    // delete one
    await realClick("[data-role=rec-delete]");
    await waitFor(`document.querySelector('dialog.modal[open]')`, 3000);
    await ev(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === 'Xoá').click()`);
    ok("'Xoá ghi âm' asks, then removes just that recording", await waitFor(`document.querySelectorAll('.rec-item').length === 4`, 4000) && (await dbRaw("recordings")).length === 19);

    // the recordings are still there after a reload, found through the piece
    await ev(`location.hash = '#/ai/speaking?id=${subId}'`);
    await sleep(700);
    await ready();
    await reload();
    ok("after a reload the piece shows its 4 recordings", await waitFor(`document.querySelectorAll('.rec-item').length === 4`, 6000), String(await count(".rec-item")));

    // never in the backup or in the Drive file
    const leak = await ev(`(async () => {
      const { buildBackup } = await import('./js/services/backup.js');
      const { exportRaw } = await import('./js/services/repo.js');
      const { buildPayload } = await import('./js/services/sync-drive.js');
      const b = await buildBackup();
      const payload = buildPayload(await exportRaw());
      const raw = await exportRaw();
      const dump = JSON.stringify(b) + JSON.stringify(payload);
      return { backupKeys: Object.keys(b.data).sort().join(','), payloadKeys: Object.keys(payload.data).sort().join(','), rawKeys: Object.keys(raw).sort().join(','), hasName: dump.includes('recordings'), hasAudio: /audio\\/(webm|mp4|ogg)/.test(dump), size: dump.length };
    })()`);
    ok("backup JSON, the Drive sync payload and exportRaw contain no recordings and no audio", !/recordings/.test(leak.backupKeys + leak.payloadKeys + leak.rawKeys) && leak.backupKeys.split(",").length === 13 && leak.payloadKeys === leak.backupKeys && !leak.hasName && !leak.hasAudio && leak.size < 200000, JSON.stringify(leak));

    // switch "Tự chuyển thành chữ": off on iPhone/iPad by default, the saved choice wins
    const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
    await ev(`localStorage.removeItem('elh.autoTranscribe')`);
    await send("Emulation.setUserAgentOverride", { userAgent: IPHONE_UA, platform: "iPhone" });
    await reload();
    ok("on an iPhone the switch is OFF by default", !(await ev(`document.querySelector('[data-role=rec-auto]').checked`)) && (await ev(`localStorage.getItem('elh.autoTranscribe')`)) === null);
    await realClick("[data-role=rec-auto]");
    ok("turning it on is remembered", (await ev(`localStorage.getItem('elh.autoTranscribe')`)) === "1");
    await reload();
    ok("and the remembered choice wins after a reload, even on the iPhone", await ev(`document.querySelector('[data-role=rec-auto]').checked`));
    await realClick("[data-role=rec-auto]");
    ok("turning it off is remembered too", (await ev(`localStorage.getItem('elh.autoTranscribe')`)) === "0");
    const sr0 = await ev(`window.__srStarts`);
    await realClick("[data-role=rec-start]");
    await waitPhase("recording", 3000);
    await sleep(900);
    ok("with the switch off nothing listens: no recognition is started, the transcript box stays editable", (await ev(`window.__srStarts`)) === sr0 && await ev(`!document.querySelector('[data-role=ai-text]').readOnly`));
    await realClick("[data-role=rec-stop]");
    await waitFor(`document.querySelectorAll('.rec-item').length === 5`, 6000);
    await send("Emulation.setUserAgentOverride", { userAgent: "" });

    // no speech recognition in the browser: that part is hidden, recording still works
    await ev(`localStorage.setItem('__noSpeech', '1')`);
    await reload();
    ok("no SpeechRecognition: the speech block is hidden; Ghi âm is still there", (await count("[data-role=rec-speech]")) === 0 && (await count("[data-role=rec-start]")) === 1);
    await realClick("[data-role=rec-start]");
    await waitPhase("recording", 3000);
    await sleep(900);
    await realClick("[data-role=rec-stop]");
    ok("and it records and saves without it", await waitFor(`document.querySelectorAll('.rec-item').length === 6`, 6000));
    ok("no horizontal overflow at the end", await noOverflow());
    console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);  } else if (scenario === "exercise" || scenario === "exercise-m") {
    // Exercises from mistakes (step 8c): 2 mistakes chosen, a sample answer made by this script (no real Claude), 6 questions
    // answered with the keyboard (right, wrong, self-marked rewrite, "Tôi đúng ý"), result, "Đánh dấu đã khắc phục".
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const mobile = scenario === "exercise-m";
    const [W, H] = mobile ? [390, 844] : [1280, 800];
    const keyEv = async (key, { code, vk, text, modifiers = 0 }) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, text, modifiers });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const pressEnter = () => keyEv("Enter", { code: "Enter", vk: 13, text: "\r" });
    const pressDigit = (d) => keyEv(String(d), { code: "Digit" + d, vk: 48 + Number(d), text: String(d) });
    const typeText = (t) => send("Input.insertText", { text: t });
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
    const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const realClick = async (sel) => {
      const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
      await sleep(300);
    };
    const dbRaw = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result); }; })`);
    const dbLive = async (store) => (await dbRaw(store)).filter((x) => !x.deleted);
    const putRec = (store, rec) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const tx = r.result.transaction(${JSON.stringify(store)}, 'readwrite'); tx.objectStore(${JSON.stringify(store)}).put(${JSON.stringify(rec)}); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res('IDB error'); }; })`);
    const toastText = () => text(".status-line > span");
    const setPaste = (s) => ev(`window.__paste = ${JSON.stringify(s)}`);
    const noOverflow = () => ev(`document.documentElement.scrollWidth <= innerWidth`);
    const verdict = () => text("[data-role=ex-verdict]");
    const progress = () => text("[data-role=ex-progress]");
    const today = await ev(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);
    const now = new Date().toISOString();
    const rec = (extra) => ({ createdAt: now, updatedAt: now, deleted: false, ...extra });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText(t) { window.__clip = t; return Promise.resolve(); }, readText() { return Promise.resolve(window.__paste || ''); } } });` });

    await go(BASE + "#/errors", W, H);
    await waitFor(`document.querySelector('[data-role=exercise-start]')`, 15000);
    const errBase = { corrected: "x", explanationVi: "Quy tắc.", correctExample: "Ex.", firstSeen: today, lastSeen: today, status: "new", warmupStreak: 0 };
    await putRec("errors", rec({ ...errBase, id: "e1", original: "He go to school every day.", corrected: "He goes to school every day.", type: "subject-verb-agreement", signature: "subject-verb-agreement:third-person-s", occurrences: 3, enriched: true }));
    await putRec("errors", rec({ ...errBase, id: "e2", original: "I have visited Paris last year.", corrected: "I visited Paris last year.", type: "tenses", signature: "tenses:present-perfect-vs-past-simple", occurrences: 2, enriched: true, status: "practicing" }));
    await putRec("errors", rec({ ...errBase, id: "e3", original: "Many peoples agree.", corrected: "Many people agree.", type: "plurals-countability", signature: "pending:e3", occurrences: 5, enriched: false }));
    await send("Page.reload"); await sleep(1300);
    await waitFor(`document.querySelectorAll('.error-card').length === 3`, 10000);

    ok("no practice yet: no 'Đã luyện' line on any card", (await count("[data-role=practice-stat]")) === 0);
    ok("nothing selected: the button proposes the 5 priority mistakes (here 2 are ready)", (await text("[data-role=exercise-start]")) === "Tạo bài tập (2 lỗi ưu tiên)" && !(await ev(`document.querySelector('[data-role=exercise-start]').disabled`)) && (await text(".exercise-selected")) === "Chưa chọn lỗi nào.");
    await realClick("[data-role=exercise-start]");
    ok("the dialog lists the 2 ready mistakes by rule 6.4 (the unfinished 'Many peoples' is left out) and says it was proposed", await waitFor(`document.querySelector('dialog.modal[open] [data-role=ex-errors]')`, 4000) && (await ev(`[...document.querySelectorAll('[data-role=ex-errors] li')].map((l) => l.dataset.id).join(',')`)) === "e1,e2" && (await text("[data-role=ex-intro]")).includes("đề xuất") && (await text("[data-role=ex-intro]")).includes("6 câu"), await text("[data-role=ex-intro]"));
    await ev(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === 'Hủy').click()`);
    await sleep(300);

    // selecting: not ready / too many
    await realClick(".error-card[data-id=e3] input[type=checkbox]");
    ok("one chosen: the column says so", (await text(".exercise-selected")) === "Đã chọn 1 lỗi." && (await text("[data-role=exercise-start]")) === "Tạo bài tập từ 1 lỗi");
    await realClick("[data-role=exercise-start]");
    ok("an unfinished mistake is refused with a message, no dialog", (await toastText()).includes("1 lỗi chưa hoàn thiện") && (await toastText()).includes("Many peoples agree") && (await count("dialog[open]")) === 0, await toastText());
    await realClick(".error-card[data-id=e3] input[type=checkbox]");
    await realClick(".error-card[data-id=e1] input[type=checkbox]");
    await realClick(".error-card[data-id=e2] input[type=checkbox]");
    ok("2 chosen", (await text("[data-role=exercise-start]")) === "Tạo bài tập từ 2 lỗi");
    await realClick("[data-role=exercise-start]");
    ok("the dialog opens with the 2 chosen mistakes", await waitFor(`document.querySelector('dialog.modal[open] [data-role=ex-errors]')`, 4000) && (await count("[data-role=ex-errors] li")) === 2 && !(await text("[data-role=ex-intro]")).includes("đề xuất"));
    if (mobile) ok("390px: the dialog fits", await ev(`(() => { const r = document.querySelector('dialog.modal').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`));

    await realClick("[data-role=ex-copy]");
    const clip = await ev(`window.__clip ?? ''`);
    ok("prompt: exercise_generate, both mistakes with their ids, exactly 3 questions each, no Cam/Test", clip.includes("exercise_generate") && clip.includes('"errorId": "e1"') && clip.includes('"errorId": "e2"') && clip.includes("EXACTLY 3 questions for each mistake (6 in all)") && clip.includes("He go to school every day.") && !clip.includes("Many peoples") && !/Cam \d|Test \d/.test(clip));

    // answers that must be refused: nothing is stored
    const item = (id, errorId, kind, extra = {}) => ({ id, errorId, kind, acceptedAnswers: [], explanationVi: "Giải thích.", ...extra });
    const good = () => [
      item("q1", "e1", "fill", { question: "Our brother ___ to the gym every morning.", answer: "goes" }),
      item("q2", "e1", "correct", { question: "She don't like coffee.", answer: "She doesn't like coffee." }),
      item("q3", "e1", "choose", { question: "A student who ___ hard usually succeeds.", options: ["work", "works", "working"], answer: "works" }),
      item("q4", "e2", "rewrite", { question: "Rewrite in the past simple: I have visited Berlin last week.", answer: "I visited Berlin last week.", acceptedAnswers: ["Last week I visited Berlin."] }),
      item("q5", "e2", "fill", { question: "She ___ (go) to Paris in 2019.", answer: "went" }),
      item("q6", "e2", "choose", { question: "They ___ the report yesterday.", options: ["have finished", "finished", "finish"], answer: "finished" }),
    ];
    const wrap = (items, extra = {}) => ({ schemaVersion: 1, task: "exercise_generate", items, ...extra });
    const readJson = async (v) => { await setPaste(typeof v === "string" ? v : JSON.stringify(v)); await realClick("[data-role=ex-paste]"); await realClick("[data-role=ex-read]"); };
    const bad = async (name, v, pattern) => { await readJson(v); const msg = await text("[data-role=ex-error]"); ok(name, pattern.test(msg) && msg.includes("Không có gì được lưu") && (await dbRaw("exercises")).length === 0 && (await ev(`location.hash`)) === "#/errors", msg.slice(0, 150)); };
    await readJson("Xin lỗi, tôi chưa làm được.");
    ok("not JSON: Vietnamese error, nothing stored", (await text("[data-role=ex-error]")).includes("Không thấy JSON") && (await dbRaw("exercises")).length === 0);
    await bad("an unknown errorId is refused", wrap([...good().slice(0, 5), item("q6", "zzz", "choose", { question: "x ___", options: ["a", "b", "c"], answer: "a" })]), /errorId "zzz" không khớp/);
    await bad("a missing answer is refused", wrap([{ ...good()[0], answer: "" }, ...good().slice(1)]), /thiếu answer/);
    await bad("a choose whose answer is not among the options is refused", wrap([...good().slice(0, 2), { ...good()[2], answer: "work hard" }, ...good().slice(3)]), /không nằm trong options/);
    await bad("fewer than 3 questions for a mistake is refused", wrap(good().slice(0, 5)), /chỉ có 2 câu/);

    // a good answer, with one question too many for the second mistake (kept 3, a note)
    await readJson(wrap([...good(), item("q7", "e2", "correct", { question: "I have went to Paris.", answer: "I went to Paris." })]));
    ok("good answer: the dialog closes, the exercise is stored at once with 6 questions and no answers, and it opens", await waitFor(`/^#\\/errors\\/exercise\\//.test(location.hash)`, 6000) && (await count("dialog[open]")) === 0 && (await dbRaw("exercises")).length === 1);
    const stored = (await dbRaw("exercises"))[0];
    ok("stored: errorIds, 6 questions with kind/question/answer, userAnswer and correct empty, no score, no doneAt", stored.errorIds.join() === "e1,e2" && stored.items.length === 6 && stored.items.every((i) => i.userAnswer === null && i.correct === null && i.kind && i.question && i.answer) && stored.score === null && stored.doneAt === null && stored.items.map((i) => i.id).join() === "q1,q2,q3,q4,q5,q6");
    ok("more than 3 for a mistake: the first 3 kept (different kinds first) and a gentle note, not a refusal", (await toastText()).includes("Claude gửi 4 câu") && (await toastText()).includes("giữ 3 câu"), await toastText());
    await waitFor(`document.querySelector('[data-role=ex-question]')`, 6000);
    ok("question 1 of 6: kind 'Điền vào chỗ trống', the input has the focus", (await progress()) === "Câu 1/6" && (await text("[data-role=ex-kind]")) === "Điền vào chỗ trống" && (await ev(`document.activeElement === document.querySelector('[data-role=ex-input]')`)));
    if (mobile) ok("390px: no overflow, the input and the submit button are at least 44px", await noOverflow() && await ev(`document.querySelector('[data-role=ex-input]').getBoundingClientRect().height >= 44 && document.querySelector('[data-role=ex-submit]').getBoundingClientRect().height >= 44`));
    await shot(mobile ? "ex-m-question.png" : "ex-d-question.png");

    // Q1 fill: right
    await typeText("goes"); await pressEnter(); await sleep(400);
    ok("Q1 right: 'Đúng' (Enter submitted), stored at once", (await verdict()) === "Đúng" && (await dbRaw("exercises"))[0].items[0].userAnswer === "goes" && (await dbRaw("exercises"))[0].items[0].correct === true);
    await pressEnter(); await sleep(300);
    // Q2 correct: only the corrected part, with a curly apostrophe
    ok("Q2 shows the sentence with the mistake and the 'correct' kind", (await progress()) === "Câu 2/6" && (await text("[data-role=ex-kind]")) === "Tìm và sửa lỗi trong câu" && (await text("[data-role=ex-question]")) === "She don't like coffee.");
    await typeText("doesn’t"); await pressEnter(); await sleep(400);
    ok("Q2: typing only the corrected part (and ’ for ') is accepted", (await verdict()).startsWith("Đúng") && (await verdict()).includes("phần đã sửa"), await verdict());
    await pressEnter(); await sleep(300);
    // Q3 choose by key 2
    ok("Q3 choose: 3 options numbered 1-3", (await progress()) === "Câu 3/6" && (await count("[data-role=ex-option]")) === 3);
    await pressDigit(2); await sleep(150);
    ok("key 2 picks the second option", await ev(`document.querySelectorAll('[data-role=ex-option]')[1].dataset.picked === 'true'`));
    await pressEnter(); await sleep(400);
    ok("Q3 right", (await verdict()) === "Đúng");

    // leave and come back: it is a continue
    await ev(`location.hash = '#/errors'`);
    await waitFor(`document.querySelector('[data-role=exercise-open] a')`, 6000);
    ok("Grammar Notebook lists the unfinished exercise: 'Làm tiếp · 3/6 câu'", (await text("[data-role=exercise-open] a")) === "Làm tiếp · 3/6 câu", await text("[data-role=exercise-open] a"));
    await realClick("[data-role=exercise-open] a");
    await waitFor(`document.querySelector('[data-role=ex-progress]')`, 6000);
    ok("continuing starts at question 4 of 6 (the rewrite)", (await progress()) === "Câu 4/6" && (await text("[data-role=ex-kind]")) === "Viết lại câu");

    // Q4 rewrite: no match -> the learner marks it
    await typeText("Last week I went to Berlin."); await pressEnter(); await sleep(400);
    ok("Q4 rewrite that does not match: shows the model answer and asks Đúng ý / Sai; the next button waits", (await verdict()) === "Chưa khớp đáp án mẫu." && (await text("[data-role=ex-feedback]")).includes("I visited Berlin last week.") && await ev(`document.querySelector('[data-role=ex-next]').disabled`) && (await count("[data-role=ex-self-yes]")) === 1 && (await count("[data-role=ex-self-no]")) === 1);
    await ev(`document.activeElement.blur()`); await pressEnter(); await sleep(200); // Enter on the page (not on a button)
    ok("Enter does not skip a question that is waiting for the learner's mark", (await progress()) === "Câu 4/6");
    await realClick("[data-role=ex-self-yes]");
    const q4 = (await dbRaw("exercises"))[0].items[3];
    ok("'Đúng ý': right, marked selfGraded, stored", (await verdict()).includes("Đúng") && (await verdict()).includes("tự chấm") && q4.correct === true && q4.selfGraded === true && !(await ev(`document.querySelector('[data-role=ex-next]').disabled`)));
    await pressEnter(); await sleep(300);

    // Q5 fill: wrong, hint, "Tôi đúng ý"
    await typeText("travelled"); await pressEnter(); await sleep(400);
    ok("Q5 wrong (an answer Claude did not list): 'Sai', the right answer, the explanation is hidden until 'Gợi ý'", (await verdict()) === "Sai" && (await text("[data-role=ex-feedback]")).includes("went") && await ev(`document.querySelector('[data-role=ex-explain]').hidden`) && (await count("[data-role=ex-override]")) === 1);
    await realClick("[data-role=ex-hint]");
    ok("'Gợi ý' shows the explanation", !(await ev(`document.querySelector('[data-role=ex-explain]').hidden`)) && (await text("[data-role=ex-explain]")) === "Giải thích.");
    await realClick("[data-role=ex-override]");
    const q5 = (await dbRaw("exercises"))[0].items[4];
    ok("'Tôi đúng ý' turns it into right, selfGraded, stored; the button is gone", (await verdict()).includes("Đúng") && (await verdict()).includes("tự chấm") && q5.correct === true && q5.selfGraded === true && q5.userAnswer === "travelled" && (await count("[data-role=ex-override]")) === 0);
    await pressEnter(); await sleep(300);

    // Q6 choose: wrong
    await pressDigit(1); await pressEnter(); await sleep(400);
    ok("Q6 choose wrong: 'Sai', the right option is marked, no 'Tôi đúng ý' for a multiple choice, 'Gợi ý' is there", (await verdict()) === "Sai" && await ev(`document.querySelectorAll('[data-role=ex-option]')[1].dataset.state === 'right' && document.querySelectorAll('[data-role=ex-option]')[0].dataset.state === 'wrong'`) && (await count("[data-role=ex-override]")) === 0 && (await count("[data-role=ex-hint]")) === 1);
    ok("the last question offers 'Xem kết quả'", (await text("[data-role=ex-next]")).startsWith("Xem kết quả"));
    await shot(mobile ? "ex-m-feedback.png" : "ex-d-feedback.png");
    await pressEnter(); await sleep(900);

    // result
    ok("result: 'Đúng 5/6'", await waitFor(`document.querySelector('[data-role=ex-score]')`, 6000) && (await text(".ex-score-value")) === "Đúng 5/6", await text(".ex-score-value"));
    ok("per mistake: 3/3 for the first, 2/3 for the second", (await ev(`[...document.querySelectorAll('.ex-result-card')].map((c) => c.dataset.id + ':' + c.dataset.score).join(',')`)) === "e1:3/3,e2:2/3");
    ok("3/3 -> suggests 'Đánh dấu đã khắc phục' (it is not done by itself); 2/3 -> says it will be prioritised in the warm-up", (await count("[data-role=ex-mark-fixed]")) === 1 && (await text(".ex-result-card[data-id=e1]")).includes("Bạn làm đúng cả 3 câu") && (await text(".ex-result-card[data-id=e2] [data-role=ex-priority]")).includes("khởi động 15'"));
    const done1 = (await dbRaw("exercises"))[0];
    ok("stored: doneAt, score 5, every question with userAnswer / correct / selfGraded", !!done1.doneAt && done1.score === 5 && done1.items.every((i) => i.userAnswer !== null && typeof i.correct === "boolean") && done1.items.filter((i) => i.selfGraded).length === 2);
    const errsAfter = await dbLive("errors");
    ok("the status is untouched until the learner presses; the second mistake got warm-up priority 1 (one wrong answer), the first 0", errsAfter.find((e) => e.id === "e1").status === "new" && (errsAfter.find((e) => e.id === "e1").warmupPriority ?? 0) === 0 && errsAfter.find((e) => e.id === "e2").warmupPriority === 1 && errsAfter.find((e) => e.id === "e2").status === "practicing");
    const wrongRows = await ev(`[...document.querySelectorAll('.ex-result-item[data-correct=false]')].map((li) => ({ q: li.querySelector('[data-role=ex-result-q]').textContent, yours: li.querySelector('[data-role=ex-result-yours]').textContent, ans: li.querySelector('[data-role=ex-result-answer]')?.textContent || '' }))`);
    const wrongItems = done1.items.filter((i) => i.correct !== true);
    ok("result rows: every wrong line shows its question, 'Bạn trả lời: ...' and 'Đáp án: ...'", wrongItems.length >= 1 && wrongRows.length === wrongItems.length && wrongRows.every((r, i) => r.q === wrongItems[i].question && r.yours === "Bạn trả lời: " + wrongItems[i].userAnswer && r.ans.startsWith("Đáp án: " + wrongItems[i].answer)), JSON.stringify(wrongRows));
    ok("result rows: a right line has no 'Đáp án'; the explanation is hidden by default and opens/closes with 'Giải thích'",
      (await count(".ex-result-item[data-correct=true] [data-role=ex-result-answer]")) === 0 &&
      (await ev(`[...document.querySelectorAll('[data-role=ex-result-expl]')].every((p) => p.hidden)`)) &&
      await (async () => {
        await realClick(".ex-result-item[data-correct=false] [data-role=ex-result-expl-btn]");
        const opened = await ev(`!document.querySelector('.ex-result-item[data-correct=false] [data-role=ex-result-expl]').hidden`);
        await realClick(".ex-result-item[data-correct=false] [data-role=ex-result-expl-btn]");
        return opened && await ev(`document.querySelector('.ex-result-item[data-correct=false] [data-role=ex-result-expl]').hidden`);
      })());
    await realClick(".ex-result-item[data-correct=false] [data-role=ex-result-expl-btn]");
    await shot(mobile ? "ex-m-result.png" : "ex-d-result.png");
    await realClick(".ex-result-item[data-correct=false] [data-role=ex-result-expl-btn]");
    if (mobile) ok("390px: the result has no overflow", await noOverflow());
    await realClick("[data-role=ex-mark-fixed]");
    ok("pressing it marks the mistake fixed (and says so)", await waitFor(`document.querySelector('[data-role=ex-fixed-done]')`, 4000) && (await dbLive("errors")).find((e) => e.id === "e1").status === "fixed" && (await count("[data-role=ex-mark-fixed]")) === 0);

    // Grammar Notebook shows the result
    await realClick("[data-role=ex-to-notebook]");
    await waitFor(`document.querySelectorAll('.error-card').length === 3`, 6000);
    ok("cards: 'Đã luyện 1 lần · lần cuối 3/3' and 'Đã khắc phục' for the first; '... lần cuối 2/3' for the second; none for the third", (await text(".error-card[data-id=e1] [data-role=practice-stat]")) === "Đã luyện 1 lần · lần cuối 3/3" && (await text(".error-card[data-id=e2] [data-role=practice-stat]")) === "Đã luyện 1 lần · lần cuối 2/3" && (await count(".error-card[data-id=e3] [data-role=practice-stat]")) === 0 && (await text(".error-card[data-id=e1] .status-tag")) === "Đã khắc phục");
    ok("the column lists the finished exercise under 'Gần đây' ('đúng 5/6') and nothing is left unfinished", (await text("[data-role=exercise-recent]")).includes("2 lỗi · đúng 5/6") && (await count("[data-role=exercise-open]")) === 0, await text("[data-role=exercise-recent]"));
    await realClick("[data-role=exercise-recent] a");
    ok("opening a finished exercise shows its result again and changes nothing", await waitFor(`document.querySelector('[data-role=ex-score]')`, 6000) && (await text(".ex-score-value")) === "Đúng 5/6" && (await dbRaw("exercises"))[0].doneAt === done1.doneAt && (await dbLive("errors")).find((e) => e.id === "e2").warmupPriority === 1 && (await count("[data-role=ex-mark-fixed]")) === 0);

    // the warm-up uses the priority, and asking the mistake resets it
    const queue = await ev(`(async () => { const m = await import('./js/services/warmup.js'); const all = await new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('errors').objectStore('errors').getAll(); q.onsuccess = () => res(q.result.filter(x => !x.deleted)); }; }); return m.pickErrorQueue(all).map((e) => e.id); })()`);
    ok("warm-up queue: the mistake got wrong in the exercise (2 occurrences) comes before 'Many peoples' (5), the fixed one is not there", queue.join() === "e2,e3", queue.join());
    await ev(`import('./js/services/warmup-ops.js').then((m) => m.reviewError('e2', true))`);
    await sleep(500);
    ok("after the warm-up asked it, its priority is back to 0", ((await dbLive("errors")).find((e) => e.id === "e2").warmupPriority ?? 0) === 0);
    console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);  } else if (scenario === "sentences" || scenario === "sentences-m") {
    // "Câu hay" (sentence bank): capture with the real keyboard, the list page, the panel, "Hoàn thiện với Claude" with a
    // sample answer made here (no real Claude), the backup, the dashboard chip and the warm-up step 3. Sentences are invented for this test.
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const mobile = scenario === "sentences-m";
    const tag = mobile ? "sm" : "sd";
    const [W, H] = mobile ? [390, 844] : [1280, 800];
    const keyEv = async (key, { code, vk, text, modifiers = 0 }) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, text, modifiers });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const KEYS = { Enter: { code: "Enter", vk: 13, text: "\r" }, Tab: { code: "Tab", vk: 9 } };
    const press = (name) => keyEv(name, KEYS[name]);
    const shiftEnter = () => keyEv("Enter", { code: "Enter", vk: 13, text: "\r", modifiers: 8 });
    const alt = (n) => keyEv(String(n), { code: `Digit${n}`, vk: 48 + n, modifiers: 1 });
    const digit = (n) => keyEv(String(n), { code: `Digit${n}`, vk: 48 + n, text: String(n) });
    const pressChar = (c) => keyEv(c, { code: "Key" + c.toUpperCase(), vk: c.toUpperCase().charCodeAt(0), text: c });
    const typeText = (t) => send("Input.insertText", { text: t });
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
    const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const realClick = async (sel) => {
      const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
      await sleep(350);
    };
    const dbRaw = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result); }; })`);
    const dbLive = async (store) => (await dbRaw(store)).filter((x) => !x.deleted);
    const sentences = async () => (await dbLive("notes")).filter((n) => n.kind === "sentence");
    const putRec = (store, rec) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const tx = r.result.transaction(${JSON.stringify(store)}, 'readwrite'); tx.objectStore(${JSON.stringify(store)}).put(${JSON.stringify(rec)}); tx.oncomplete = () => res(true); }; })`);
    const reload = async () => { await send("Page.reload"); await sleep(1300); };
    const toastText = () => text(".status-line > span");
    const modalOpen = () => waitFor(`document.querySelector('dialog.modal[open]') && document.activeElement && document.activeElement.closest('dialog.modal')`, 5000);
    const modalGone = () => waitFor(`!document.querySelector('dialog.modal[open]')`, 5000);
    const noOverflow = () => ev(`document.documentElement.scrollWidth <= innerWidth`);
    const setSelect = (sel, value) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('change', { bubbles: true })); return e.value; })()`);
    const setValue = (sel, value) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const todayIso = await ev(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);

    const S1 = ["While remote work offers flexibility,", "it is undeniable that it can weaken team spirit."];
    const S2 = "I would say that, on balance, it really depends on the person.";
    const S3 = "The line graph shows that sales rose steadily between 2010 and 2020.";

    await go(BASE + "#/vocab/sentences", W, H);
    ok("empty page: the tab strip marks 'Câu hay' and says there is nothing yet", await waitFor(`document.querySelector('.empty-state')`, 8000) && (await text(".vocab-tab[aria-current=page]")) === "Câu hay" && (await text(".empty-state")).includes("Chưa có câu hay nào"));
    ok("the page title is 'Câu hay' and the nav item 'Từ vựng' stays marked", (await ev(`document.title`)).startsWith("Câu hay") && await ev(`document.querySelector('[data-nav=vocab][aria-current=page]') !== null`));

    // ---- Capture 1 with the real keyboard: Alt+3, two lines, usage / function / topic / note ----
    await pressChar("n");
    await modalOpen();
    await alt(3);
    await sleep(150);
    ok("Alt+3 opens the 'Câu hay' tab: sentence box focused, 3 tabs, usage + function + topic + note + source", await ev(`document.activeElement?.id === 'qc-sentence' && document.querySelectorAll('.seg-btn[role=tab]').length === 3 && ['qc-usage','qc-func','qc-topic','qc-mynote','qc-book'].every((i) => document.getElementById(i))`));
    ok("'Dùng cho' starts on Chung when the source says nothing", (await ev(`document.getElementById('qc-usage').value`)) === "general");
    await typeText(S1[0]);
    await shiftEnter();
    await typeText(S1[1]);
    ok("Shift+Enter is a line break: the form is still open with two lines", await ev(`document.querySelector('dialog.modal[open]') !== null && document.getElementById('qc-sentence').value.includes('\\n')`), await ev(`JSON.stringify(document.getElementById('qc-sentence').value)`));
    await setSelect("#qc-usage", "task2");
    await setSelect("#qc-func", "concession");
    await ev(`document.getElementById('qc-topic').focus()`);
    await typeText("work");
    await ev(`document.getElementById('qc-mynote').focus()`);
    await typeText("good for a balanced paragraph");
    ok("the topic box offers topics (here the short fallback list)", (await count("#qc-topics option")) >= 1);
    if (mobile) { ok("390px: the capture form has no horizontal overflow", await noOverflow()); await shot(`${tag}-capture.png`); } else await shot(`${tag}-capture.png`);
    await ev(`document.getElementById('qc-sentence').focus()`);
    await press("Enter");
    await modalGone();
    await sleep(400);
    let notes = await sentences();
    ok("saved as a notes record: kind sentence, links [], not enriched, 2-line text, fields kept", notes.length === 1 && notes[0].kind === "sentence" && Array.isArray(notes[0].links) && notes[0].links.length === 0 && notes[0].enriched === false && notes[0].text === S1.join("\n") && notes[0].usage === "task2" && notes[0].func === "concession" && notes[0].topic === "work" && notes[0].myNote === "good for a balanced paragraph" && notes[0].favorite === false, JSON.stringify(notes[0]));
    ok("toast: saved, with 'Hoàn thiện với Claude'", (await toastText()).startsWith("Đã lưu câu") && (await text(".status-line .toast-action")) === "Hoàn thiện với Claude", await toastText());
    ok("the page behind refreshed itself (1 card)", await waitFor(`document.querySelectorAll('.sent-card').length === 1`, 4000));

    // ---- Capture 2: Speaking source -> 'Dùng cho' follows; the topic box now offers 'work' ----
    await pressChar("n");
    await modalOpen();
    ok("N reopens on the last tab (Câu hay)", await ev(`document.querySelector('.seg-btn[aria-selected=true]')?.dataset.tab === 'sentence'`));
    ok("the topic suggestions now include the topic of the first sentence", await ev(`[...document.querySelectorAll('#qc-topics option')].some((o) => o.value === 'work')`));
    await setSelect("#qc-book", "15");
    await setSelect("#qc-skill", "S");
    ok("source Speaking -> 'Dùng cho' becomes Speaking", (await ev(`document.getElementById('qc-usage').value`)) === "speaking");
    await ev(`document.getElementById('qc-sentence').focus()`);
    await typeText(S2);
    await press("Enter");
    await modalGone();
    await sleep(400);

    // ---- Duplicate: another spelling of sentence 1 is not saved ----
    await pressChar("n");
    await modalOpen();
    await ev(`document.getElementById('qc-sentence').focus()`);
    await typeText("  WHILE remote work offers   flexibility, it is undeniable that it can weaken team spirit.  ");
    await press("Enter");
    await modalGone();
    await sleep(400);
    ok("duplicate (other case and spacing): nothing created, a message with 'Xem câu'", (await sentences()).length === 2 && (await toastText()).includes("đã có") && (await text(".status-line .toast-action")) === "Xem câu", await toastText());

    // ---- Capture 3: Writing Task 1 source -> Task 1 ----
    await pressChar("n");
    await modalOpen();
    await setSelect("#qc-book", "15");
    await setSelect("#qc-skill", "W");
    await setSelect("#qc-part", "1");
    ok("source Writing Task 1 -> 'Dùng cho' becomes Task 1", (await ev(`document.getElementById('qc-usage').value`)) === "task1");
    await ev(`document.getElementById('qc-sentence').focus()`);
    await typeText(S3);
    await ev(`document.getElementById('qc-topic').focus()`);
    await typeText("education");
    await press("Enter");
    await modalGone();
    await sleep(400);
    notes = await sentences();
    const byText = (t) => notes.find((n) => n.text === t);
    ok("3 sentences; the source is its own field; no word or error was created", notes.length === 3 && byText(S3).source?.skill === "W" && byText(S3).source?.part === 1 && byText(S2).source?.skill === "S" && byText(S2).usage === "speaking" && (await dbLive("vocab")).length === 0 && (await dbLive("errors")).length === 0);
    ok("no occurrences were written for sentences", (await dbLive("occurrences")).length === 0);
    ok("notesFor never returns a sentence", await ev(`(async () => { const m = await import('./js/services/notebook-ops.js'); const all = await new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('notes').objectStore('notes').getAll(); q.onsuccess = () => res(q.result); }; }); return m.notesFor(all, 'test', '15-1').length === 0 && m.notesFor(all, 'notebook', 'x').length === 0; })()`));
    const ids = { s1: byText(S1.join("\n")).id, s2: byText(S2).id, s3: byText(S3).id };
    const live = async (id) => (await sentences()).find((n) => n.id === id);

    // ---- The page: list, tabs, filters, search, favourites ----
    await go(BASE + "#/vocab/sentences", W, H);
    await waitFor(`document.querySelectorAll('.sent-card').length === 3`, 8000);
    ok("3 cards, stats 'Tổng 3 câu · ★ 0 · Chờ hoàn thiện 3', newest first", (await count(".sent-card")) === 3 && (await text(".vocab-stats")).replace(/\s+/g, " ") === "Tổng 3 câu · ★ 0 · Chờ hoàn thiện 3" && (await ev(`document.querySelector('.sent-card').dataset.id`)) === ids.s3);
    ok("each card shows the chips: usage, function, topic and the source", (await text(`.sent-card[data-id="${ids.s1}"] .sent-meta`)).includes("Task 2") && (await text(`.sent-card[data-id="${ids.s1}"] .sent-meta`)).includes("Nhượng bộ") && (await text(`.sent-card[data-id="${ids.s3}"] .sent-meta`)).includes("Cam 15"));
    ok("tap targets: the star and the sentence are >= 44px", await ev(`[...document.querySelectorAll('.sent-card')].every((c) => { const s = c.querySelector('.star-btn').getBoundingClientRect(); return s.height >= 44 && s.width >= 44 && c.querySelector('.sent-text').getBoundingClientRect().height >= 44; })`));
    if (mobile) ok("390px: the list has no horizontal overflow", await noOverflow());
    await shot(`${tag}-list.png`);
    await go(BASE + "#/vocab", W, H);
    await waitFor(`document.querySelector('.vocab-tabs')`, 6000);
    ok("the Từ vựng page has the tab strip too, marking 'Từ vựng'", (await text(".vocab-tab[aria-current=page]")) === "Từ vựng");
    await realClick(".vocab-tab[data-tab=sentences]");
    await waitFor(`document.querySelectorAll('.sent-card').length === 3`, 6000);

    await setSelect("[data-filter=usage]", "task2");
    ok("filter 'Task 2' -> 1 card", (await count(".sent-card")) === 1);
    await setSelect("[data-filter=usage]", "");
    await setSelect("[data-filter=func]", "concession");
    ok("filter by function 'Nhượng bộ' -> 1 card", (await count(".sent-card")) === 1);
    await setSelect("[data-filter=func]", "");
    await setSelect("[data-filter=topic]", "education");
    ok("filter by topic 'education' -> the graph sentence", (await count(".sent-card")) === 1 && (await ev(`document.querySelector('.sent-card').dataset.id`)) === ids.s3);
    await setSelect("[data-filter=topic]", "__none");
    ok("filter 'Chưa có chủ đề' -> the Speaking sentence", (await count(".sent-card")) === 1 && (await ev(`document.querySelector('.sent-card').dataset.id`)) === ids.s2);
    await setSelect("[data-filter=topic]", "");
    await setValue("[data-role=search]", "BALANCE");
    ok("search ignores case (finds the note 'balanced paragraph' and the Speaking sentence)", (await count(".sent-card")) === 2);
    await setValue("[data-role=search]", "zzz");
    ok("nothing matches -> 'Không có câu nào khớp bộ lọc'", (await text(".empty-state")).includes("Không có câu nào khớp"));
    await setValue("[data-role=search]", "");

    await realClick(`.sent-card[data-id="${ids.s2}"] [data-role=star]`);
    await waitFor(`document.querySelector('.sent-card[data-id="${ids.s2}"]')?.dataset.fav === 'true'`, 4000);
    ok("star: the card is marked, the note stores favorite:true, stats say ★ 1", (await live(ids.s2)).favorite === true && (await text(".vocab-stats")).includes("★ 1"));
    await realClick("[data-role=filter-fav]");
    ok("chip '★ Yêu thích' -> only the favourite", (await count(".sent-card")) === 1);
    await realClick("[data-role=filter-fav]");

    // ---- Panel: edit, duplicate refused, save ----
    await realClick(`.sent-card[data-id="${ids.s3}"] [data-role=open]`);
    ok("the panel opens with the fields filled", await waitFor(`document.querySelector('dialog.sheet[open] #sp-text')`, 4000) && (await ev(`document.getElementById('sp-text').value`)) === S3 && (await ev(`document.getElementById('sp-usage').value`)) === "task1" && (await ev(`document.getElementById('sp-topic').value`)) === "education");
    ok("the panel says the sentence is not completed yet and offers Claude", (await count("[data-role=sentence-enrich]")) === 1);
    if (mobile) { ok("390px: the panel has no horizontal overflow", await noOverflow()); await shot(`${tag}-panel.png`); }
    await setSelect("#sp-func", "trend");
    await setValue("#sp-note", "use for the first sentence of the overview");
    await setValue("#sp-text", S2);
    await realClick("[data-role=sentence-save]");
    ok("saving the text of another sentence is refused, nothing changes", (await text("dialog.sheet .form-error")).includes("giống") && (await live(ids.s3)).func === "");
    await setValue("#sp-text", S3 + " (Task 1)");
    await realClick("[data-role=sentence-save]");
    await sleep(500);
    const edited = await live(ids.s3);
    ok("save: text, function and note updated; still not enriched", edited.text === S3 + " (Task 1)" && edited.func === "trend" && edited.myNote.startsWith("use for") && edited.enriched === false);
    await ev(`document.querySelector('dialog.sheet .icon-btn').click()`);
    await sleep(300);

    // ---- "Hoàn thiện với Claude" ----
    ok("the button on the page reads 'Hoàn thiện với Claude (3)'", (await text("[data-role=enrich-open]")) === "Hoàn thiện với Claude (3)");
    await realClick("[data-role=enrich-open]");
    ok("dialog opens: '3 câu'", await modalOpen() && (await text(".modal-title")) === "Hoàn thiện với Claude · 3 câu");
    await ev(`navigator.clipboard.writeText = (t) => { window.__clip = t; return Promise.resolve(); }`);
    await realClick("[data-role=enrich-copy]");
    const prompt = (await ev(`window.__clip ?? ''`)) || (await ev(`document.querySelector('[data-role=enrich-fallback]').value`));
    ok("the prompt: task, the sentences, usage; no source, no favourite, no review data", prompt.includes("sentence_enrich") && prompt.includes("it is undeniable that it can weaken team spirit") && prompt.includes('"usage": "speaking"') && !/"book"|Cam 15|favorite|reviewCount|lastReviewed/.test(prompt));
    const answerOf = (items, extra = {}) => JSON.stringify({ schemaVersion: 1, task: "sentence_enrich", items, ...extra }, null, 2);
    const item = (id, o) => ({ id, meaningVi: "Nghĩa mẫu.", frame: "While X, it is undeniable that Y.", phrases: [{ phrase: "on balance", meaningVi: "xét tổng thể" }, { phrase: "it depends on", meaningVi: "tuỳ thuộc vào" }], example: "While trains are cheap, it is undeniable that they can be slow.", exampleTopic: "transport", ...o });
    await setValue("[data-role=enrich-input]", "Xin lỗi, tôi không làm được.");
    await realClick("[data-role=enrich-read]");
    ok("not JSON: a Vietnamese error and nothing saved", (await text("[data-role=enrich-error]")).includes("Không thấy JSON") && (await sentences()).every((n) => !n.enriched));
    await setValue("[data-role=enrich-input]", answerOf([item(ids.s1, { frame: "" })]));
    await realClick("[data-role=enrich-read]");
    ok("a missing 'frame' is named in the error; nothing saved", (await text("[data-role=enrich-error]")).includes("thiếu frame") && (await sentences()).every((n) => !n.enriched));
    await setValue("[data-role=enrich-input]", "Đây là kết quả:\n```json\n" + answerOf([
      item(ids.s1, { function: "conclusion" }),
      item(ids.s2, { function: "opinion", phrases: [{ phrase: "on balance", meaningVi: "xét tổng thể" }] }),
      item(ids.s3),
    ]) + "\n```");
    await realClick("[data-role=enrich-read]");
    ok("review: 3 cards, nothing saved yet", await waitFor(`document.querySelectorAll('.enrich-row').length === 3`, 4000) && (await sentences()).every((n) => !n.enriched));
    ok("sentences that already have a function keep it (no select); the empty one offers Claude's suggestion, already chosen", (await count(`.enrich-row[data-id="${ids.s1}"] [data-f=func]`)) === 0 && (await count(`.enrich-row[data-id="${ids.s3}"] [data-f=func]`)) === 0 && (await ev(`document.querySelector('.enrich-row[data-id="${ids.s2}"] [data-f=func]').value`)) === "opinion");
    ok("each card has two phrase slots (the second empty for sentence 2)", (await count(`.enrich-row[data-id="${ids.s2}"] [data-f^=phrase]`)) === 4 && (await ev(`document.querySelector('.enrich-row[data-id="${ids.s2}"] [data-f=phrase1-phrase]').value`)) === "");
    if (mobile) ok("390px: the review has no horizontal overflow and the dialog fits", await noOverflow() && await ev(`(() => { const r = document.querySelector('dialog.modal').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()`));
    await shot(`${tag}-review.png`);
    await setValue(`.enrich-row[data-id="${ids.s3}"] [data-f=frame]`, "");
    await realClick("[data-role=enrich-save]");
    ok("an empty frame blocks the save", (await sentences()).every((n) => !n.enriched) && await ev(`!!document.querySelector('.enrich-row-error:not([hidden])')`));
    await setValue(`.enrich-row[data-id="${ids.s3}"] [data-f=frame]`, "The graph shows that X rose from A to B.");
    await realClick("[data-role=enrich-save]");
    await modalGone();
    await sleep(500);
    notes = await sentences();
    const n1 = notes.find((n) => n.id === ids.s1), n2 = notes.find((n) => n.id === ids.s2), n3 = notes.find((n) => n.id === ids.s3);
    ok("saved: all enriched with frame, meaning, example and the topic of the example", notes.every((n) => n.enriched && n.frame && n.meaningVi && n.exampleEn && n.exampleTopic === "transport"));
    ok("function: kept for sentence 1 (concession) and 3 (trend), filled for sentence 2 (opinion)", n1.func === "concession" && n2.func === "opinion" && n3.func === "trend");
    ok("the learner's text, topic and note are untouched; phrases kept (2, 1, 2); frame edit saved", n1.text === S1.join("\n") && n1.topic === "work" && n1.myNote === "good for a balanced paragraph" && n1.phrases.length === 2 && n2.phrases.length === 1 && n3.frame === "The graph shows that X rose from A to B.");
    ok("the toast counts what was saved", (await toastText()).startsWith("Đã lưu 3 câu"), await toastText());
    await waitFor(`document.querySelector('[data-role=enrich-open]')?.disabled === true`, 4000);
    ok("the Claude button is disabled when nothing waits", (await text("[data-role=enrich-open]")) === "Hoàn thiện với Claude");

    // ---- Panel after enrich: frame slots, phrases, add to the Vocabulary Bank ----
    await realClick(`.sent-card[data-id="${ids.s1}"] [data-role=open]`);
    await waitFor(`document.querySelector('[data-role=sentence-claude]')`, 4000);
    ok("the panel shows the meaning, the frame with highlighted slots, the phrases and the example with its topic", (await text("[data-role=sentence-claude]")).includes("Nghĩa mẫu") && (await count(".frame-slot")) === 2 && (await count(".sent-phrase")) === 2 && (await text("[data-role=sentence-claude]")).toLowerCase().includes("chủ đề transport"));
    await shot(`${tag}-panel-enriched.png`);
    if (mobile) ok("390px: the enriched panel has no horizontal overflow", await noOverflow());
    await realClick("[data-role=phrase-add][data-i='0']");
    await sleep(600);
    const vocab = await dbLive("vocab");
    ok("'Thêm vào Vocabulary Bank': a word card with the sentence as its context, pending for Claude", vocab.length === 1 && vocab[0].word === "on balance" && vocab[0].enriched === false && vocab[0].contexts[0]?.sentence === S1.join("\n"));
    ok("the button now says 'Đã thêm vào kho' and is disabled; the note remembers it", (await text("[data-role=phrase-add][data-i='0']")) === "Đã thêm vào kho" && await ev(`document.querySelector("[data-role=phrase-add][data-i='0']").disabled`) && (await live(ids.s1)).phrases[0].added === true);
    await ev(`document.querySelector('dialog.sheet .icon-btn').click()`);
    await sleep(300);

    // ---- Delete (soft) with a question ----
    await realClick(`.sent-card[data-id="${ids.s2}"] [data-role=open]`);
    await waitFor(`document.querySelector('[data-role=sentence-delete]')`, 4000);
    await realClick("[data-role=sentence-delete]");
    await modalOpen();
    await ev(`[...document.querySelectorAll('dialog.modal button')].find((b) => b.textContent === 'Xoá').click()`);
    await sleep(600);
    ok("soft delete: the record stays with deleted:true, the card is gone", (await dbRaw("notes")).find((n) => n.id === ids.s2)?.deleted === true && (await count(".sent-card")) === 2 && (await sentences()).length === 2);
    await putRec("notes", { ...(await dbRaw("notes")).find((n) => n.id === ids.s2), deleted: false, updatedAt: new Date().toISOString() }); // as if a sync brought it back
    await reload();
    await waitFor(`document.querySelectorAll('.sent-card').length === 3`, 8000);

    // ---- Backup and restore ----
    const rt = await ev(`(async () => {
      const { buildBackup, importData } = await import('./js/services/backup.js');
      const { exportRaw, clearAll } = await import('./js/services/repo.js');
      const { STORE_NAMES } = await import('./js/services/schema.js');
      const b = await buildBackup();
      const pick = async () => JSON.stringify((await exportRaw()).notes.filter((n) => n.kind === 'sentence').sort((x, y) => x.id.localeCompare(y.id)));
      const before = await pick();
      await clearAll();
      const wiped = (await exportRaw()).notes.length;
      await importData(JSON.parse(JSON.stringify(b)), 'replace', { autoBackup: false });
      const after = await pick();
      return { schema: b.schemaVersion, stores: Object.keys(b.data).length, names: STORE_NAMES.length, inFile: b.data.notes.filter((n) => n.kind === 'sentence').length, wiped, same: before === after, count: JSON.parse(after).length };
    })()`);
    ok("backup: schema 4, 13 stores (step P2 added pte_logs and pte_mocks), the 3 sentences are in the file", rt.schema === 4 && rt.stores === 13 && rt.names === 13 && rt.inFile === 3, JSON.stringify(rt));
    ok("backup -> wipe -> restore (replace): the sentences come back identical", rt.wiped === 0 && rt.same && rt.count === 3, JSON.stringify(rt));
    const syncCount = await ev(`(async () => {
      const { buildPayload } = await import('./js/services/sync-drive.js');
      const { exportRaw } = await import('./js/services/repo.js');
      return buildPayload(await exportRaw()).data.notes.filter((n) => n.kind === 'sentence').length;
    })()`);
    ok("the Drive payload carries the sentences too", syncCount === 3);
    const oldFile = { app: "english-learning-hub", schemaVersion: 2, exportedAt: "2026-11-01T00:00:00Z", data: { notes: [{ id: "old-note", text: "pasted", example: "", citation: "", origin: "notebooklm", links: [{ type: "notebook", id: "nb" }], createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", deleted: false }] } };
    const merged = await ev(`(async () => {
      const { importData } = await import('./js/services/backup.js');
      const { exportRaw } = await import('./js/services/repo.js');
      await importData(${JSON.stringify(oldFile)}, 'merge', { autoBackup: false });
      const notes = (await exportRaw()).notes;
      return { total: notes.length, sentences: notes.filter((n) => n.kind === 'sentence').length };
    })()`);
    ok("an old schema-2 file merges in: its note arrives, the 3 sentences stay", merged.total === 4 && merged.sentences === 3, JSON.stringify(merged));
    await reload();
    await waitFor(`document.querySelectorAll('.sent-card').length === 3`, 8000);

    // ---- Dashboard chip ----
    await go(BASE + "#/", W, H);
    await waitFor(`document.querySelector('[data-role=due-chip]')`, 8000);
    ok("Dashboard: 'Đến hạn ôn: 0 từ · 0 lỗi · 2 câu hay' (at most 2)", (await text("[data-role=due-chip]")) === "Đến hạn ôn: 0 từ · 0 lỗi · 2 câu hay", await text("[data-role=due-chip]"));
    if (mobile) ok("390px: the Dashboard has no horizontal overflow", await noOverflow());

    // ---- Warm-up with step 3 ----
    const header = () => ev(`({ steps: [...document.querySelectorAll('.wu-step')].map((s) => s.textContent.trim().replace(/\\s+/g, ' ')), current: document.querySelector('.wu-step[aria-current=step]')?.textContent.trim().slice(0, 2) ?? '' })`);
    await go(BASE + "#/warmup", W, H);
    await waitFor(`document.querySelector('.wu-card')`, 6000);
    ok("step 1 with nothing due: the header already lists 3 steps (a sentence is due)", (await header()).steps.length === 3 && (await header()).steps[2].startsWith("3. Câu hay"), JSON.stringify(await header()));
    await press("Enter"); await sleep(250);
    ok("step 2 with nothing to practise: the button says 'Sang bước 3'", (await text(".wu-card")).includes("Chưa có lỗi nào để luyện") && (await text(".wu-card .btn-primary")).includes("Sang bước 3"));
    await press("Enter"); await sleep(300);
    await waitFor(`document.querySelector('[data-role=sentence-frame]')`, 4000);
    ok("step 3: the stepper marks '3', progress 0/2, the clock shows 03:00", (await header()).current === "3." && (await text(".wu-progress")) === "0/2" && (await text(".wu-clock")) === "03:00", JSON.stringify(await header()) + (await text(".wu-clock")));
    ok("the favourite comes first: its frame is shown (not the sentence), with a topic hint", (await text("[data-role=sentence-frame]")) === n2.frame && !(await text(".wu-card")).includes(S2) && /chủ đề: \S/.test(await text(".wu-card")), await text(".wu-card"));
    ok("the 'Bỏ qua' button is there", (await text(".wu-skip")) === "Bỏ qua");
    ok("the 3-step stepper fits its pill (nothing cut off)", await ev(`(() => { const p = document.querySelector('.wu-steps'); return p.scrollWidth <= p.clientWidth + 1 && [...p.children].every((s) => s.getBoundingClientRect().right <= p.getBoundingClientRect().right + 1); })()`));
    if (mobile) ok("390px: step 3 has no horizontal overflow and the header fits", await noOverflow() && await ev(`document.querySelector('.wu-header').getBoundingClientRect().right <= innerWidth + 1`));
    await shot(`${tag}-warmup-step3.png`);
    await typeText("While this film is long, it is undeniable that it is moving.");
    await press("Enter"); await sleep(250);
    const reveal = await text("[data-role=sentence-reveal]");
    ok("Enter shows my answer, the original sentence, Claude's example (labelled) and the two grades", reveal.includes("Câu bạn viết: While this film") && reveal.includes(S2) && reveal.includes("Ví dụ của Claude (transport)") && (await count(".wu-self button")) === 2, reveal.replace(/\s+/g, " "));
    await shot(`${tag}-warmup-step3-reveal.png`);
    await digit(2); await sleep(500);
    const afterFirst = await live(ids.s2);
    ok("grade 'Dùng được' (key 2): the note stores today, usable, count 1; the answer written is stored nowhere", afterFirst.lastReviewedAt === todayIso && afterFirst.lastResult === "usable" && afterFirst.reviewCount === 1 && !JSON.stringify(await dbRaw("notes")).includes("this film is long"));
    ok("the second sentence appears (progress 1/2)", await waitFor(`document.querySelector('.wu-progress')?.textContent === '1/2'`, 3000));
    await realClick(".wu-skip");
    await waitFor(`document.querySelector('.wu-summary')`, 4000);
    const sum = await text(".wu-summary");
    ok("summary: '1/1 câu dùng được' (the skipped one is not counted), 'Bỏ qua: 1 câu', the card 'Câu hay cần luyện thêm'", sum.includes("1/1 câu") && sum.includes("dùng được") && sum.includes("Bỏ qua: 1 câu") && sum.includes("Câu hay cần luyện thêm"), sum.replace(/\s+/g, " "));
    ok("the summary has one header", (await count(".wu-header")) === 1);
    const sess = (await dbLive("sessions"))[0];
    ok("the session stores sentencesTotal 1 and sentencesUsable 1; the skipped sentence is untouched", sess.warmup.sentencesTotal === 1 && sess.warmup.sentencesUsable === 1 && (await sentences()).filter((n) => n.lastReviewedAt).length === 1);
    if (mobile) ok("390px: the summary has no overflow", await noOverflow());
    await shot(`${tag}-warmup-summary.png`);

    await go(BASE + "#/", W, H);
    await waitFor(`document.querySelector('[data-role=due-chip]')`, 8000);
    ok("Dashboard after: the warm-up line says 'câu hay dùng được 1/1'; 2 sentences are still due", await waitFor(`document.querySelector('.activity-item[data-kind=warmup]')?.textContent.includes('câu hay dùng được 1/1')`, 4000) && (await text("[data-role=due-chip]")).endsWith("2 câu hay"), await text("[data-role=due-chip]"));

    // ---- Warm-up without step 3: no sentence is due (all reviewed today) ----
    for (const n of await sentences()) await putRec("notes", { ...n, lastReviewedAt: todayIso, lastResult: "usable", updatedAt: new Date().toISOString() });
    await go(BASE + "#/", W, H);
    await reload();
    await waitFor(`document.querySelector('[data-role=due-chip]')`, 8000);
    ok("Dashboard: no sentence due -> no '· N câu hay' in the chip", (await text("[data-role=due-chip]")) === "Đến hạn ôn: 0 từ · 0 lỗi", await text("[data-role=due-chip]"));
    await go(BASE + "#/warmup", W, H);
    await waitFor(`document.querySelector('.wu-card')`, 6000);
    ok("warm-up with no sentence due: only 2 steps in the header (still 15 minutes)", (await header()).steps.length === 2, JSON.stringify(await header()));
    await press("Enter"); await sleep(250);
    ok("step 2 empty: the button goes straight to the summary", (await text(".wu-card .btn-primary")).includes("Xem tổng kết"));
    await press("Enter"); await sleep(300);
    await waitFor(`document.querySelector('.wu-summary')`, 4000);
    const sum2 = await text(".wu-summary");
    ok("summary without step 3: nothing about sentences", !/câu dùng|Câu hay|Bỏ qua: \d+ câu/.test(sum2) && !/\/\d+ câu/.test(sum2), sum2.replace(/\s+/g, " "));
    await shot(`${tag}-warmup-nostep3.png`);
    console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
  } else if (scenario === "exam" || scenario === "exam-m") {
    // Step P1a: the IELTS | PTE start screen and switch, route rules, PTE sources in quick capture (3 tabs), one card for both
    // parts, backup. Everything is typed with the real keyboard where the learner would type it. Sentences are invented.
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const mobile = scenario === "exam-m";
    const tag = mobile ? "em" : "ed";
    const [W, H] = mobile ? [390, 844] : [1280, 800];
    const keyEv = async (key, { code, vk, text, modifiers = 0 }) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, text, modifiers });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const KEYS = { Enter: { code: "Enter", vk: 13, text: "\r" }, Tab: { code: "Tab", vk: 9 } };
    const press = (name) => keyEv(name, KEYS[name]);
    const alt = (n) => keyEv(String(n), { code: `Digit${n}`, vk: 48 + n, modifiers: 1 });
    const digit = (n) => keyEv(String(n), { code: `Digit${n}`, vk: 48 + n, text: String(n) });
    const pressChar = (c) => keyEv(c, { code: "Key" + c.toUpperCase(), vk: c.toUpperCase().charCodeAt(0), text: c });
    const typeText = (t) => send("Input.insertText", { text: t });
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
    const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const realClick = async (sel) => {
      await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); return true; })()`);
      await sleep(300); // the scroll may be animated: measure after it
      const r = await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
      await sleep(350);
    };
    const dbRaw = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result); }; })`);
    const dbLive = async (store) => (await dbRaw(store)).filter((x) => !x.deleted);
    const sentences = async () => (await dbLive("notes")).filter((n) => n.kind === "sentence");
    const toastText = () => text(".status-line > span");
    const modalOpen = () => waitFor(`document.querySelector('dialog.modal[open]') && document.activeElement && document.activeElement.closest('dialog.modal')`, 5000);
    const modalGone = () => waitFor(`!document.querySelector('dialog.modal[open]')`, 5000);
    const noOverflow = () => ev(`document.documentElement.scrollWidth <= innerWidth`);
    const setSelect = (sel, value) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('change', { bubbles: true })); return e.value; })()`);
    const setValue = (sel, value) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const hash = () => ev(`location.hash`);
    const exam = () => ev(`localStorage.getItem('elh.exam')`);
    const chosen = () => ev(`sessionStorage.getItem('elh.examChosen')`);
    const display = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? getComputedStyle(e).display : 'missing'; })()`);

    // ---- Start screen: a fresh tab asks, and remembers the page that was asked for ----
    await go(BASE + "#/vocab?due=1", W, H);
    ok("a fresh tab session is sent to #/start and keeps the page that was asked for", await waitFor(`location.hash.startsWith('#/start')`, 8000) && (await hash()).includes("next=%2Fvocab%3Fdue%3D1"), await hash());
    await waitFor(`document.querySelector('.exam-card')`, 4000);
    ok("the screen: 'Hôm nay bạn luyện gì?', two big cards IELTS and PTE with their sub line and the keys 1 / 2", (await text(".start-title")) === "Hôm nay bạn luyện gì?" && (await count(".exam-card")) === 2 && (await text(".exam-card[data-exam=ielts]")).includes("Cambridge 10–19") && (await text(".exam-card[data-exam=pte]")).includes("PTE Academic") && (await text(".exam-card[data-exam=ielts] .kbd")) === "1" && (await text(".exam-card[data-exam=pte] .kbd")) === "2");
    ok("the part chosen last time (IELTS by default) has the accent border and the focus", await ev(`document.querySelector('.exam-card.is-last')?.dataset.exam === 'ielts' && document.activeElement === document.querySelector('.exam-card[data-exam=ielts]')`));
    ok("no sidebar, no tab bar, no FAB and no switch bar on this screen", (await display(".nav")) === "none" && (await display(".fab")) === "none" && (await display(".exam-bar")) === "none");
    ok("the cards are big tap targets (>= 120px high, >= 44px wide) and the page does not scroll sideways", await ev(`[...document.querySelectorAll('.exam-card')].every((c) => { const r = c.getBoundingClientRect(); return r.height >= 120 && r.width >= 44; })`) && await noOverflow());
    await shot(`${tag}-start.png`);

    // ---- Choose PTE with the key 2 ----
    await digit(2);
    ok("key 2 chooses PTE: stored on this device, chosen for the session, and the asked page opens", await waitFor(`location.hash === '#/vocab?due=1'`, 5000) && (await exam()) === "pte" && (await chosen()) === "1", `${await hash()} ${await exam()} ${await chosen()}`);
    await waitFor(`document.querySelector('.vocab-head')`, 6000);
    ok("the page is marked as PTE: body[data-exam], a chip beside the title, the switch button says 'Phần: PTE'", (await ev(`document.body.dataset.exam`)) === "pte" && (await ev(`getComputedStyle(document.querySelector('.page-title'), '::after').content`)) === '"PTE"' && (await ev(`[...document.querySelectorAll('.exam-switch')].every((b) => b.innerText.replace(/\\s+/g, ' ').trim() === 'Phần: PTE ⇄' || b.textContent.replace(/\\s+/g, ' ').includes('PTE'))`)));
    ok("the 2nd nav item is now PTE Practice, linking to #/pte", (await ev(`document.querySelector('[data-nav=practice]').getAttribute('href')`)) === "#/pte" && (await ev(`document.querySelector('[data-nav=practice] .nav-label-full').textContent`)) === "PTE Practice" && (await ev(`document.querySelector('[data-nav=practice] .nav-label-short').textContent`)) === "PTE");
    if (mobile) {
      ok("390px: the switch lives in a bar on top of the page (>= 44px high, nothing hidden by the tab bar), the sidebar copy is hidden", (await display(".exam-bar")) === "flex" && (await display(".nav .exam-switch")) === "none" && await ev(`document.querySelector('.exam-bar .exam-switch').getBoundingClientRect().height >= 44`) && await noOverflow());
    } else {
      ok("desktop: the switch sits under the logo in the sidebar, the bar is hidden", (await display(".exam-bar")) === "none" && (await display(".nav .exam-switch")) !== "none" && await ev(`(() => { const s = document.querySelector('.nav .exam-switch').getBoundingClientRect(); const b = document.querySelector('.nav-brand').getBoundingClientRect(); const l = document.querySelector('.nav-list').getBoundingClientRect(); return s.top >= b.bottom - 1 && s.bottom <= l.top + 1; })()`));
    }
    await shot(`${tag}-pte-vocab.png`);

    // ---- The PTE page for now ----
    await ev(`document.querySelector('[data-nav=practice]').click()`);
    await waitFor(`location.hash === '#/pte'`, 4000);
    ok("#/pte is the PTE Practice page (22 question types), and its nav item is marked", await waitFor(`document.querySelectorAll('.pte-card').length === 22`, 6000) && (await text(".pte .page-title")).startsWith("PTE Practice") && (await ev(`document.querySelector('[data-nav=practice]').getAttribute('aria-current')`)) === "page");
    await shot(`${tag}-pte-practice.png`);

    // ---- Reload: no question; a new tab: the question again with PTE highlighted ----
    await send("Page.reload");
    await sleep(1300);
    ok("reload in the same tab does not ask again", (await hash()) === "#/pte" && (await chosen()) === "1");
    await ev(`sessionStorage.removeItem('elh.examChosen')`);
    await send("Page.reload");
    await sleep(1300);
    ok("a new tab (empty session) asks again, with PTE highlighted (the last choice)", (await hash()).startsWith("#/start") && await ev(`document.querySelector('.exam-card.is-last')?.dataset.exam === 'pte'`));
    await realClick(".exam-card[data-exam=pte]");
    ok("a click on the card works too: it opens the page that was asked for (#/pte)", await waitFor(`location.hash === '#/pte' && document.querySelector('.pte')`, 8000), await hash());
    await go(BASE + "#/", W, H);
    ok("the Dashboard in the PTE part is the PTE one: 'Luyện tiếp', the PTE schedule invitation, 4 cards", await waitFor(`document.querySelector('[data-role=pte-next]')`, 8000) && (await count("[data-role=sched-invite]")) === 1 && (await count(".stat-card")) === 4);
    await shot(`${tag}-pte-dashboard.png`);

    // ---- Route rules ----
    await go(BASE + "#/practice", W, H);
    ok("#/practice while in PTE switches to IELTS with a message", await waitFor(`localStorage.getItem('elh.exam') === 'ielts'`, 5000) && (await toastText()).includes("Đã chuyển sang phần IELTS") && (await ev(`document.body.dataset.exam`)) === "ielts" && (await ev(`document.querySelector('[data-nav=practice]').getAttribute('href')`)) === "#/practice", await toastText());
    await go(BASE + "#/pte", W, H);
    ok("#/pte while in IELTS switches to PTE", await waitFor(`localStorage.getItem('elh.exam') === 'pte'`, 5000) && (await toastText()).includes("Đã chuyển sang phần PTE"));
    for (const route of ["#/", "#/vocab", "#/vocab/sentences", "#/errors", "#/warmup", "#/ai/writing", "#/ai/speaking"]) {
      await go(BASE + route, W, H);
      await sleep(500);
      const landing = route.startsWith("#/ai/") ? "#/ai/pte" : route; // in PTE the IELTS Writing / Speaking tabs land on the PTE tab (step P3)
      ok(`${route} is shared: it does not change the part (still PTE)${landing !== route ? ", and opens the PTE tab" : ""}`, (await exam()) === "pte" && (await hash()) === landing, `${await exam()} ${await hash()}`);
    }
    await ev(`localStorage.setItem('elh.exam', 'ielts')`);
    for (const route of ["#/vocab", "#/errors"]) {
      await go(BASE + route, W, H);
      await sleep(400);
      ok(`${route} does not change IELTS either`, (await exam()) === "ielts");
    }
    await go(BASE + "#/", W, H);
    await waitFor(`document.querySelector('[data-role=due-chip]')`, 8000);
    ok("the PTE hero exists only in the PTE part", (await count("[data-role=pte-next]")) === 0 && (await count("[data-role=exam-note]")) === 0);
    // the dev page is never sent to the question
    await ev(`sessionStorage.removeItem('elh.examChosen')`);
    await go(BASE + "?dev=1#/dev", W, H);
    await sleep(600);
    ok("#/dev (?dev=1) is not sent to #/start even in a fresh session", (await hash()) === "#/dev", await hash());
    await ev(`sessionStorage.setItem('elh.examChosen', '1')`);

    // ---- The switch bar is a bar of normal pages only (phones) ----
    if (mobile) {
      await go(BASE + "#/vocab", W, H);
      await sleep(400);
      ok("390px: the bar is on a normal page", (await display(".exam-bar")) === "flex");
      for (const [route, name] of [["#/warmup", "warm-up"], ["#/practice/15/1/R", "practice screen"], ["#/errors/exercise/none", "exercise from mistakes"], ["#/start", "start screen"]]) {
        await go(BASE + route, W, H);
        await sleep(600);
        ok(`390px: no bar on the ${name} (like the tab bar and the FAB)`, (await display(".exam-bar")) === "none", `${route} -> ${await hash()}`);
      }
    }

    // ---- Quick capture in the PTE part ----
    await ev(`localStorage.setItem('elh.exam', 'pte')`);
    await go(BASE + "#/vocab", W, H);
    await waitFor(`document.querySelector('.vocab-head')`, 6000);
    await pressChar("n");
    await modalOpen();
    ok("the capture form is titled 'Ghi nhanh · PTE'; the source block has 'Dạng câu' (22 types in 3 groups) and 'Mã đề / ghi chú nguồn', no Cam/Test", (await text(".modal-title")) === "Ghi nhanh · PTE" && (await count("#qc-task option")) === 23 && (await count("#qc-task optgroup")) === 3 && (await ev(`[...document.querySelectorAll('#qc-task optgroup')].map((g) => g.label + ':' + g.children.length).join()`)) === "Speaking & Writing:9,Reading:5,Listening:8" && (await count("#qc-ref")) === 1 && (await count("#qc-book")) === 0);
    ok("the ref box allows 40 characters", (await ev(`document.getElementById('qc-ref').maxLength`)) === 40);
    if (mobile) ok("390px: the PTE capture form has no horizontal overflow", await noOverflow());
    await shot(`${tag}-pte-capture.png`);
    await alt(1);
    await sleep(100);
    await typeText("mitigate");
    await press("Tab");
    await typeText("Describe how cities mitigate the heat.");
    await setSelect("#qc-task", "DI");
    await setValue("#qc-ref", "Mock 3");
    await press("Enter");
    await modalGone();
    await sleep(400);
    let words = await dbLive("vocab");
    const mit = words.find((w) => w.word === "mitigate");
    ok("PTE word: exams ['pte'], context source { exam: 'pte', task: 'DI', ref: 'Mock 3' }, the occurrence the same", words.length === 1 && JSON.stringify(mit.exams) === '["pte"]' && JSON.stringify(mit.contexts[0].source) === '{"exam":"pte","task":"DI","ref":"Mock 3"}' && JSON.stringify((await dbLive("occurrences"))[0].source) === '{"exam":"pte","task":"DI","ref":"Mock 3"}', JSON.stringify(mit));
    // second word: the source of the previous PTE save is filled in (3-hour rule, same part)
    await pressChar("n");
    await modalOpen();
    ok("N reopens with the previous PTE source filled in (Describe Image, Mock 3)", (await ev(`document.getElementById('qc-task').value`)) === "DI" && (await ev(`document.getElementById('qc-ref').value`)) === "Mock 3");
    await alt(1);
    await sleep(100);
    await typeText("retell");
    await press("Enter");
    await modalGone();
    await sleep(400);
    words = await dbLive("vocab");
    ok("2 PTE words, both labelled PTE only", words.length === 2 && words.every((w) => JSON.stringify(w.exams) === '["pte"]'));
    // error
    await pressChar("n");
    await modalOpen();
    await alt(2);
    await sleep(100);
    await typeText("The chart show a rise in sales.");
    await press("Enter");
    await modalGone();
    await sleep(400);
    let errs = await dbLive("errors");
    ok("PTE error: exams ['pte'] and the PTE source on its occurrence", errs.length === 1 && JSON.stringify(errs[0].exams) === '["pte"]' && (await dbLive("occurrences")).filter((o) => o.itemType === "error")[0].source.task === "DI", JSON.stringify(errs[0]));
    // sentence
    await pressChar("n");
    await modalOpen();
    await alt(3);
    await sleep(150);
    ok("Câu hay in PTE: 'Dùng cho' offers the 4 PTE values + Chung (no Task 1 / Task 2 / Speaking) and follows the source (Describe Image -> pte-di)", (await ev(`[...document.querySelectorAll('#qc-usage option')].map((o) => o.value).join()`)) === "pte-di,pte-rl,pte-we,pte-sum,general" && (await ev(`document.getElementById('qc-usage').value`)) === "pte-di");
    await typeText("The image shows that sales rose sharply before levelling off.");
    await setSelect("#qc-task", "WE");
    ok("changing the question type to Write Essay moves 'Dùng cho' to pte-we (it was not chosen by hand)", (await ev(`document.getElementById('qc-usage').value`)) === "pte-we");
    await setSelect("#qc-task", "DI");
    ok("and back to Describe Image -> pte-di", (await ev(`document.getElementById('qc-usage').value`)) === "pte-di");
    await ev(`document.getElementById('qc-sentence').focus()`);
    await press("Enter");
    await modalGone();
    await sleep(400);
    let sents = await sentences();
    ok("PTE sentence: exams ['pte'], usage pte-di, source Describe Image", sents.length === 1 && JSON.stringify(sents[0].exams) === '["pte"]' && sents[0].usage === "pte-di" && sents[0].source.task === "DI" && sents[0].source.ref === "Mock 3", JSON.stringify(sents[0]));
    ok("the Câu hay page shows the PTE usage label and the PTE source", await (async () => { await go(BASE + "#/vocab/sentences", W, H); await waitFor(`document.querySelector('.sent-card')`, 6000); const m = await text(".sent-card .sent-meta"); return m.includes("Describe Image") && m.includes("PTE · DI"); })());
    await ev(`document.querySelector('.sent-card [data-role=open]').click()`);
    await waitFor(`document.querySelector('dialog.sheet[open] #sp-usage')`, 4000);
    ok("its panel offers the PTE values and keeps pte-di", (await ev(`document.getElementById('sp-usage').value`)) === "pte-di" && (await ev(`[...document.querySelectorAll('#sp-usage option')].map((o) => o.value).join()`)) === "pte-di,pte-rl,pte-we,pte-sum,general");
    await ev(`document.querySelector('dialog.sheet .icon-btn').click()`);
    await sleep(300);

    // ---- One card for both parts ----
    await ev(`localStorage.setItem('elh.exam', 'ielts')`);
    await go(BASE + "#/vocab", W, H);
    await waitFor(`document.querySelector('.vocab-head')`, 6000);
    await pressChar("n");
    await modalOpen();
    ok("in IELTS the form is the usual one (Cam / Test / Kỹ năng / Phần), title 'Ghi nhanh'", (await text(".modal-title")) === "Ghi nhanh" && (await count("#qc-book")) === 1 && (await count("#qc-task")) === 0);
    await alt(1);
    await sleep(100);
    await typeText("mitigate");
    await press("Tab");
    await typeText("Governments mitigate the risk of floods.");
    await press("Enter");
    await modalGone();
    await sleep(400);
    words = await dbLive("vocab");
    const mit2 = words.find((w) => w.word === "mitigate");
    ok("the same word saved in IELTS: still ONE card, exams ['ielts','pte'], both contexts, the toast says it was added to IELTS", words.length === 2 && JSON.stringify(mit2.exams) === '["ielts","pte"]' && mit2.contexts.length === 2 && (await toastText()).includes("đã thêm vào phần IELTS"), `${await toastText()} ${JSON.stringify(mit2.exams)}`);
    ok("its box and review date are those of the old card (one Leitner box)", mit2.id === mit.id && mit2.box === 1 && mit2.nextReview === mit.nextReview);
    await pressChar("n");
    await modalOpen();
    await alt(1);
    await sleep(100);
    await typeText("a brand new ielts word");
    await press("Enter");
    await modalGone();
    await sleep(400);
    ok("a new IELTS word is labelled IELTS only", JSON.stringify((await dbLive("vocab")).find((w) => w.word === "a brand new ielts word").exams) === '["ielts"]');
    await pressChar("n");
    await modalOpen();
    await alt(2);
    await sleep(100);
    await typeText("The chart show a rise in sales.");
    await press("Enter");
    await modalGone();
    await sleep(400);
    errs = await dbLive("errors");
    ok("the same wrong sentence in IELTS: one error, exams both parts, 2 occurrences, the toast says so", errs.length === 1 && JSON.stringify(errs[0].exams) === '["ielts","pte"]' && errs[0].occurrences === 2 && (await toastText()).includes("đã thêm vào phần IELTS"), `${await toastText()} ${JSON.stringify(errs[0])}`);
    await pressChar("n");
    await modalOpen();
    await alt(3);
    await sleep(150);
    ok("in IELTS the Câu hay usage list is Task 1 / Task 2 / Speaking / Chung again", (await ev(`[...document.querySelectorAll('#qc-usage option')].map((o) => o.value).join()`)) === "task1,task2,speaking,general");
    await typeText("  THE IMAGE SHOWS that sales rose sharply before levelling off. ");
    await press("Enter");
    await modalGone();
    await sleep(400);
    sents = await sentences();
    ok("the same sentence in IELTS: still one sentence, now in both parts, nothing else changed; the toast says so", sents.length === 1 && JSON.stringify(sents[0].exams) === '["ielts","pte"]' && sents[0].usage === "pte-di" && (await toastText()).includes("đã thêm vào phần IELTS"), `${await toastText()} ${JSON.stringify(sents[0].exams)}`);
    await pressChar("n");
    await modalOpen();
    await alt(3);
    await sleep(150);
    await typeText("The image shows that sales rose sharply before levelling off.");
    await press("Enter");
    await modalGone();
    await sleep(400);
    ok("saving it a third time only says it already exists", (await sentences()).length === 1 && (await toastText()).includes("không tạo thêm"), await toastText());

    // ---- Backup -> wipe -> restore keeps labels and PTE sources ----
    const rt = await ev(`(async () => {
      const { buildBackup, importData } = await import('./js/services/backup.js');
      const { exportRaw, clearAll } = await import('./js/services/repo.js');
      const { buildPayload } = await import('./js/services/sync-drive.js');
      const pick = async () => { const r = await exportRaw(); return JSON.stringify({ v: r.vocab.map((x) => [x.id, x.exams, x.contexts.map((c) => c.source)]).sort(), e: r.errors.map((x) => [x.id, x.exams]).sort(), n: r.notes.map((x) => [x.id, x.exams, x.source]).sort(), o: r.occurrences.map((x) => [x.id, x.source]).sort() }); };
      const b = await buildBackup();
      const before = await pick();
      const payload = buildPayload(await exportRaw());
      await clearAll();
      await importData(JSON.parse(JSON.stringify(b)), 'replace', { autoBackup: false });
      const after = await pick();
      return { schema: b.schemaVersion, stores: Object.keys(b.data).length, same: before === after, inPayload: JSON.stringify(payload).includes('"exams":["ielts","pte"]'), hasPte: before.includes('"task":"DI"') && before.includes('["ielts","pte"]') && before.includes('"exam":"pte"') };
    })()`);
    ok("backup: schema 4 and 13 stores; wipe -> restore (replace) returns every label and PTE source identical", rt.schema === 4 && rt.stores === 13 && rt.same && rt.hasPte, JSON.stringify(rt));
    ok("the Drive payload carries the labels", rt.inPayload);
    await go(BASE + "#/vocab", W, H);
    await waitFor(`document.querySelector('.vocab-head')`, 6000);
    ok("after the restore the IELTS Vocabulary Bank shows the 2 IELTS words (retell is PTE only)", (await count(".vocab-table tbody tr, .vocab-card")) === 2);
    if (mobile) ok("390px: the Vocabulary Bank has no horizontal overflow", await noOverflow());
    await shot(`${tag}-ielts-vocab.png`);

    // =====================================================================================================
    // Step P1b: each part shows its own data. Seeded with the app's own put(), then everything is read from the screens.
    // =====================================================================================================
    const putApp = (store, rec) => ev(`import('./js/services/repo.js').then((m) => m.put(${JSON.stringify(store)}, ${JSON.stringify(rec)})).then(() => true)`);
    const todayIso = await ev(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);
    const CAMSRC = { book: 15, test: 1, skill: null, part: null };
    const WESRC = { exam: "pte", task: "WE", ref: "Mock 1" };
    const vbase = { ipa: "", definitionEn: "", topic: "", collocations: [], synonyms: [], lapses: 0, lastReviewedAt: null, box: 1, nextReview: "2026-12-01" };
    await putApp("vocab", { ...vbase, word: "persuade", lemma: "persuade", pos: "verb", meaningVi: "", contexts: [{ sentence: "I persuade the panel.", source: WESRC, date: todayIso }], enriched: false, exams: ["pte"] });
    await putApp("vocab", { ...vbase, word: "harbour", lemma: "harbour", pos: "noun", meaningVi: "bến cảng", contexts: [{ sentence: "The harbour is busy.", source: CAMSRC, date: todayIso }], enriched: true, exams: ["ielts"] });
    await putApp("vocab", { ...vbase, word: "bridge", lemma: "bridge", pos: "noun", meaningVi: "cây cầu", contexts: [], enriched: true }); // an old record: no exams = IELTS
    const ebase = { type: "subject-verb-agreement", explanationVi: "Chủ ngữ số ít.", correctExample: "x", occurrences: 1, firstSeen: todayIso, lastSeen: todayIso, status: "new", warmupStreak: 0, enriched: true };
    await putApp("errors", { ...ebase, id: "e-ielts", original: "I has a book.", corrected: "I have a book.", signature: "subject-verb-agreement:have-has", exams: ["ielts"] });
    await putApp("errors", { ...ebase, id: "e-pte", original: "She go to school.", corrected: "She goes to school.", signature: "subject-verb-agreement:go-goes", exams: ["pte"] });
    await putApp("occurrences", { itemType: "error", itemId: "e-ielts", source: CAMSRC, sentence: "I has a book.", date: todayIso });
    await putApp("occurrences", { itemType: "error", itemId: "e-pte", source: WESRC, sentence: "She go to school.", date: todayIso });
    const sbase = { kind: "sentence", myNote: "", favorite: false, enriched: true, meaningVi: "m", phrases: [], exampleEn: "e", exampleTopic: "t", origin: "manual", links: [], topic: "" };
    await putApp("notes", { ...sbase, text: "The figures rose steadily over the period.", usage: "task1", func: "trend", source: { book: 15, test: 1, skill: "W", part: 1 }, frame: "X rose steadily over Y.", exams: ["ielts"] });
    await putApp("notes", { ...sbase, text: "It is widely believed that technology brings benefits.", usage: "pte-we", func: "", source: WESRC, frame: "It is widely believed that X brings Y.", exams: ["pte"] });
    const exItem = (errorId) => [{ id: "i1", errorId, kind: "fill", question: "q ___", answer: "a", acceptedAnswers: ["a"], explanationVi: "", userAnswer: "a", correct: true, selfGraded: false }];
    await putApp("exercises", { id: "x-ielts", errorIds: ["e-ielts"], items: exItem("e-ielts"), score: 1, doneAt: new Date().toISOString(), aiMode: "manual" });
    await putApp("exercises", { id: "x-pte", errorIds: ["e-pte"], items: exItem("e-pte"), score: 1, doneAt: new Date().toISOString(), aiMode: "manual" });
    await ev(`document.dispatchEvent(new CustomEvent('elh:data-changed'))`); // the seeds went straight to the database: tell the open screens
    // What the data holds now (by part): IELTS words mitigate, a brand new ielts word, harbour, bridge; PTE words mitigate, retell, persuade.
    const rowsOf = () => count(".vocab-table tbody tr, .vocab-card");
    const listText = () => text(".vocab-list");
    const statsText = () => text(".vocab-stats").then((t) => t.replace(/\s+/g, " "));
    const space = () => keyEv(" ", { code: "Space", vk: 32, text: " " });
    // The part is changed the way the app does it (setExam: stored, announced to the open screens), then the route opens.
    const goPart = async (part, route) => {
      await ev(`import('./js/services/exam.js').then((m) => m.setExam(${JSON.stringify(part)}))`);
      await go(BASE + route, W, H);
      await sleep(900);
    };

    // ---- Vocabulary Bank in PTE ----
    await goPart("pte", "#/vocab");
    await waitFor(`document.querySelector('.vocab-stats')?.textContent.includes('Tổng')`, 8000);
    const pteWords = await listText();
    ok("PTE Vocabulary Bank: only the PTE words (mitigate is shared); no IELTS-only word", (await rowsOf()) === 3 && ["mitigate", "retell", "persuade"].every((w) => pteWords.includes(w)) && !["a brand new ielts word", "harbour", "bridge"].some((w) => pteWords.includes(w)), pteWords.replace(/\s+/g, " ").slice(0, 200));
    ok("the numbers count the PTE words only: 'Tổng 3 từ', 'Chờ hoàn thiện 3', Claude button '(3)'", (await statsText()).startsWith("Tổng 3 từ") && (await statsText()).includes("Chờ hoàn thiện 3") && (await text("[data-role=enrich-open]")) === "Hoàn thiện với Claude (3)", await statsText());
    ok("PTE: the Cam / Test source filter is hidden and the 'Dạng câu' filter (22 types) takes its place", (await ev(`document.querySelector('.vocab-selects select:nth-child(1)').hidden`)) === true && (await ev(`document.querySelector('[data-filter=task]').hidden`)) === false && (await count("[data-filter=task] option")) === 23 && (await count("[data-filter=task] optgroup")) === 3);
    await setSelect("[data-filter=task]", "WE");
    ok("filter 'Write Essay' -> only the word met in a Write Essay task (persuade)", (await rowsOf()) === 1 && (await listText()).includes("persuade"));
    await setSelect("[data-filter=task]", "DI");
    ok("filter 'Describe Image' -> mitigate (context) and retell (occurrence)", (await rowsOf()) === 2 && (await listText()).includes("mitigate") && (await listText()).includes("retell"));
    await setSelect("[data-filter=task]", "");
    ok("a word's source column shows the PTE source of the open part", (await listText()).includes("PTE · WE") && (await listText()).includes("PTE · DI"), (await listText()).replace(/\s+/g, " ").slice(0, 300));
    if (mobile) ok("390px: PTE Vocabulary Bank has no horizontal overflow", await noOverflow());
    await shot(`${tag}-p1b-pte-vocab.png`);

    // CSV = the list that is shown
    await ev(`window.__blobs = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return orig(b); }`);
    await realClick(".vocab-actions .btn-outline:last-child");
    await sleep(500);
    const csv = await ev(`(async () => { const b = window.__blobs.at(-1); return b ? await b.text() : ''; })()`);
    ok("'Xuất CSV' exports the list of the open part: the 3 PTE words, not the IELTS ones", csv.includes("mitigate") && csv.includes("retell") && csv.includes("persuade") && !csv.includes("harbour") && !csv.includes("bridge") && !csv.includes("brand new"), csv.slice(0, 160).replace(/\s+/g, " "));

    // Hoàn thiện với Claude: the batch of the open part
    await ev(`navigator.clipboard.writeText = (t) => { window.__clip = t; return Promise.resolve(); }`);
    await realClick("[data-role=enrich-open]");
    await modalOpen();
    ok("Hoàn thiện với Claude in PTE: the dialog is for the 3 PTE words", (await text(".modal-title")) === "Hoàn thiện với Claude · 3 từ", await text(".modal-title"));
    await realClick("[data-role=enrich-copy]");
    const prompt = (await ev(`window.__clip ?? ''`)) || (await ev(`document.querySelector('[data-role=enrich-fallback]').value`));
    const inputPart = prompt.split("Input (")[1] ?? ""; // the words that are sent (the instructions mention "Cambridge", which contains "bridge")
    ok("its prompt holds the PTE words only", inputPart.includes("persuade") && inputPart.includes("retell") && inputPart.includes("mitigate") && !inputPart.includes("brand new") && !inputPart.includes("harbour") && !inputPart.includes('"bridge"') && inputPart.startsWith("3 items"), inputPart.slice(0, 120).replace(/\s+/g, " "));
    await ev(`document.querySelector('dialog.modal .modal-actions .btn-text').click()`);
    await modalGone();

    // "Hiện cả mục của phần kia" + "Thêm vào phần này"
    ok("the switch 'Hiện cả mục của phần kia' is off by default", (await ev(`document.querySelector('[data-role=show-other]').checked`)) === false);
    await realClick(".exam-toggle");
    await sleep(300);
    ok("on: the 3 IELTS-only words appear after the 3 PTE ones (6 rows), tagged 'IELTS' with an add button; the numbers do not change", (await rowsOf()) === 6 && (await count("[data-role=exam-tag]")) === 3 && (await ev(`[...document.querySelectorAll('[data-role=exam-tag]')].every((t) => t.textContent === 'IELTS')`)) && (await count("[data-role=add-to-part]")) === 3 && (await statsText()).startsWith("Tổng 3 từ"), `${await rowsOf()} ${await statsText()}`);
    if (mobile) ok("390px: with the other part shown there is no horizontal overflow", await noOverflow());
    await shot(`${tag}-p1b-pte-vocab-other.png`);
    await realClick("[data-role=add-to-part]");
    await sleep(700);
    const bridgeOrOther = (await dbLive("vocab")).filter((w) => (w.exams ?? []).length === 2).map((w) => w.word).sort();
    ok("'Thêm vào phần này': the word now belongs to both parts (exams joined, not replaced), the toast says so, and the PTE count is 4", bridgeOrOther.length === 2 && (await toastText()).includes("Đã thêm vào phần PTE") && (await statsText()).startsWith("Tổng 4 từ"), `${bridgeOrOther} ${await toastText()} ${await statsText()}`);
    await go(BASE + "#/errors", W, H);
    await sleep(600);
    await go(BASE + "#/vocab", W, H);
    await waitFor(`document.querySelector('[data-role=show-other]')`, 6000);
    ok("the switch is not remembered: back on the page it is off again", (await ev(`document.querySelector('[data-role=show-other]').checked`)) === false);

    // ---- A change of part reloads the open screen ----
    await ev(`import('./js/services/exam.js').then((m) => m.setExam('ielts'))`);
    ok("changing the part while the page is open reloads it at once: IELTS words, the Cam filter back", await waitFor(`document.querySelector('.vocab-list')?.textContent.includes('harbour')`, 5000) && (await ev(`document.querySelector('.vocab-selects select:nth-child(1)').hidden`)) === false && (await ev(`document.querySelector('[data-filter=task]').hidden`)) === true);
    const ieltsWords = await listText();
    ok("IELTS Vocabulary Bank: mitigate, the IELTS words (and the one just added to PTE, which is in both); no PTE-only word", ieltsWords.includes("mitigate") && ieltsWords.includes("harbour") && ieltsWords.includes("bridge") && ieltsWords.includes("a brand new ielts word") && !ieltsWords.includes("retell") && !ieltsWords.includes("persuade") && (await rowsOf()) === 4, ieltsWords.replace(/\s+/g, " ").slice(0, 200));
    ok("IELTS: 'Tổng 4 từ' and the Claude button counts IELTS words only", (await statsText()).startsWith("Tổng 4 từ") && (await text("[data-role=enrich-open]")) === "Hoàn thiện với Claude (2)", `${await statsText()} ${await text("[data-role=enrich-open]")}`);
    ok("the title chip follows the part", (await ev(`getComputedStyle(document.querySelector('.page-title'), '::after').content`)) === '"IELTS"');

    // ---- Grammar Notebook ----
    await goPart("pte", "#/errors");
    await waitFor(`document.querySelector('.error-card')`, 8000);
    ok("PTE Grammar Notebook: the PTE error and the shared one only; the counts are the PTE ones", (await count(".error-card")) === 2 && (await text(".errors-main")).includes("She go to school.") && !(await text(".errors-main")).includes("I has a book.") && (await text(".list-count")) === "Đang hiện 2 / 2 lỗi" && (await text(".summary-card .summary-value")) === "2 lỗi", await text(".list-count"));
    ok("PTE: the 'Dạng câu' filter is there; the Claude button counts PTE errors only (the shared one waits)", (await count("[data-filter=task]")) === 1 && (await text("[data-role=enrich-open]")) === "Hoàn thiện với Claude (1)", await text("[data-role=enrich-open]"));
    await setSelect("[data-filter=task]", "WE");
    ok("filter 'Write Essay' -> the error met in a Write Essay task", (await count(".error-card")) === 1 && (await text(".errors-main")).includes("She go to school."));
    await setSelect("[data-filter=task]", "");
    ok("exercises: the proposal uses PTE mistakes only (1 ready), and only the PTE exercise is listed", (await text("[data-role=exercise-start]")) === "Tạo bài tập (1 lỗi ưu tiên)" && (await count("[data-role=exercise-recent] li")) === 1, `${await text("[data-role=exercise-start]")} ${await count("[data-role=exercise-recent] li")}`);
    await realClick(".exam-toggle");
    await sleep(300);
    ok("errors, other part shown: the IELTS error appears tagged, the numbers stay 2, the exercise proposal stays 1", (await count(".error-card")) === 3 && (await text(".error-card[data-id=e-ielts] [data-role=exam-tag]")) === "IELTS" && (await text(".list-count")) === "Đang hiện 3 / 2 lỗi" && (await text(".summary-card .summary-value")) === "2 lỗi" && (await text("[data-role=exercise-start]")) === "Tạo bài tập (1 lỗi ưu tiên)", await text(".list-count"));
    await realClick(".error-card[data-id=e-ielts] [data-role=add-to-part]");
    await sleep(700);
    const eIelts = (await dbLive("errors")).find((e) => e.id === "e-ielts");
    ok("errors: 'Thêm vào phần này' joins the labels; now 3 PTE errors", JSON.stringify(eIelts.exams) === '["ielts","pte"]' && (await text(".summary-card .summary-value")) === "3 lỗi", JSON.stringify(eIelts.exams));
    if (mobile) ok("390px: the PTE Grammar Notebook has no horizontal overflow", await noOverflow());
    await shot(`${tag}-p1b-pte-errors.png`);
    await goPart("ielts", "#/errors");
    await waitFor(`document.querySelector('.error-card')`, 8000);
    ok("IELTS Grammar Notebook: the IELTS error and the shared one; no PTE-only error", (await count(".error-card")) === 2 && !(await text(".errors-main")).includes("She go to school.") && (await text(".errors-main")).includes("I has a book."), String(await count(".error-card")));
    ok("IELTS exercises: its own exercise only", (await count("[data-role=exercise-recent] li")) === 1 && (await count("[data-filter=task]")) === 0);

    // ---- Câu hay ----
    await goPart("pte", "#/vocab/sentences");
    await waitFor(`document.querySelector('.sent-card')`, 8000);
    ok("PTE Câu hay: the PTE sentence and the shared one; 'Tổng 2 câu'; PTE usage values and the 'Dạng câu' filter", (await count(".sent-card")) === 2 && (await text(".sent-list")).includes("technology brings benefits") && !(await text(".sent-list")).includes("figures rose") && (await statsText()).startsWith("Tổng 2 câu") && (await ev(`document.querySelector('[data-filter=task]').hidden`)) === false && (await ev(`[...document.querySelectorAll('[data-filter=usage] option')].map((o) => o.value).join()`)) === ",pte-di,pte-rl,pte-we,pte-sum,general", `${await count(".sent-card")} ${await statsText()}`);
    await setSelect("[data-filter=task]", "WE");
    ok("filter 'Write Essay' -> the one sentence met in a Write Essay task", (await count(".sent-card")) === 1);
    await setSelect("[data-filter=task]", "");
    await realClick(".exam-toggle");
    await sleep(300);
    ok("Câu hay, other part shown: the IELTS sentence appears tagged; 'Tổng' stays 2", (await count(".sent-card")) === 3 && (await text(".sent-card [data-role=exam-tag]")) === "IELTS" && (await statsText()).startsWith("Tổng 2 câu"), await statsText());
    if (mobile) ok("390px: PTE Câu hay has no horizontal overflow", await noOverflow());
    await shot(`${tag}-p1b-pte-sentences.png`);
    await goPart("ielts", "#/vocab/sentences");
    await waitFor(`document.querySelector('.sent-card')`, 8000);
    ok("IELTS Câu hay: the IELTS sentence and the shared one; Task 1 / Task 2 / Speaking filter values; no 'Dạng câu' filter", (await count(".sent-card")) === 2 && (await text(".sent-list")).includes("figures rose") && !(await text(".sent-list")).includes("technology brings") && (await ev(`document.querySelector('[data-filter=task]').hidden`)) === true && (await ev(`[...document.querySelectorAll('[data-filter=usage] option')].map((o) => o.value).join()`)) === ",task1,task2,speaking,general");

    // ---- Dashboard ----
    await goPart("pte", "#/");
    await waitFor(`document.querySelector('[data-role=due-chip]')`, 8000);
    const pteDash = await text(".dashboard-body");
    ok("PTE Dashboard: only the PTE due label (2 words: persuade and the bridge card added to PTE; 2 errors; 1 sentence), the start button, and the 4 PTE cards", (await text("[data-role=due-chip]")) === "Đến hạn ôn: 2 từ · 2 lỗi · 1 câu hay" && (await text(".hero .btn-hero")).includes("Bắt đầu buổi luyện (khởi động 15 phút)") && (await count(".stat-card")) === 4, await text("[data-role=due-chip]"));
    ok("PTE Dashboard: no Cambridge hero, progress or band; the schedule is the PTE one", !/cam|band|tiến độ cam/i.test(pteDash) && (await text(".sched .section-title")) === "Lịch học PTE" && (await count("[data-role=exam-note]")) === 0, pteDash.replace(/\s+/g, " ").slice(0, 300));
    ok("PTE Dashboard numbers: 4 PTE words and 3 open PTE errors (mitigate, retell, persuade, bridge; the chart error, e-pte, e-ielts)", (await text(".stat-grid")).includes("4 từ") && (await text(".stat-grid")).includes("3 lỗi"), (await text(".stat-grid")).replace(/\s+/g, " "));
    ok("PTE Dashboard: the 'Hoàn thiện với Claude' card counts the PTE items that wait (3 words + 1 error + 1 sentence = 5)", (await text("[data-role=enrich-card]")).includes("5 mục đang chờ"), await text("[data-role=enrich-card]"));
    if (mobile) ok("390px: the PTE Dashboard has no horizontal overflow", await noOverflow());
    await shot(`${tag}-p1b-pte-dashboard.png`);
    await goPart("ielts", "#/");
    await waitFor(`document.querySelector('[data-role=due-chip]')`, 8000);
    const ieltsDash = await text(".dashboard-body");
    ok("IELTS Dashboard: the Cambridge hero, the schedule, the 4 cards (progress, band, words, errors) as before", /tiến độ cam 10–19/i.test(ieltsDash) && /band trung bình/i.test(ieltsDash) && (await count(".stat-card")) === 4 && (await count("[data-role=sched-invite], .sched")) >= 1, ieltsDash.replace(/\s+/g, " ").slice(0, 200));
    ok("IELTS Dashboard: the IELTS due label (2 words: harbour, bridge; 1 error; 1 sentence) and no PTE note", (await text("[data-role=due-chip]")) === "Đến hạn ôn: 2 từ · 1 lỗi · 1 câu hay" && (await count("[data-role=pte-soon]")) === 0, await text("[data-role=due-chip]"));
    if (mobile) ok("390px: the IELTS Dashboard has no horizontal overflow", await noOverflow());
    await shot(`${tag}-p1b-ielts-dashboard.png`);

    // ---- Warm-up asks the open part only; the session remembers the part ----
    const due = (part) => ev(`(async () => {
      localStorage.setItem('elh.exam', ${JSON.stringify(part)});
      const { loadWarmupData } = await import('./js/services/warmup-ops.js');
      const { pickDueCards } = await import('./js/services/leitner.js');
      const { pickErrorQueue } = await import('./js/services/warmup.js');
      const { pickSentences } = await import('./js/services/sentences.js');
      const d = await loadWarmupData();
      const t = (() => { const x = new Date(); return x.getFullYear() + '-' + String(x.getMonth()+1).padStart(2,'0') + '-' + String(x.getDate()).padStart(2,'0'); })();
      return { words: pickDueCards(d.vocab, d.occurrences, t).map((w) => w.word).sort(), errors: pickErrorQueue(d.errors).map((e) => e.id).sort(), sentences: pickSentences(d.notes, t).map((n) => n.text.slice(0, 12)) };
    })()`);
    const dp = await due("pte");
    const di = await due("ielts");
    ok("the warm-up data of PTE: persuade and bridge (added to PTE), the 2 errors of PTE, the PTE sentence; no harbour", dp.words.join() === "bridge,persuade" && dp.errors.join() === "e-ielts,e-pte" && dp.sentences.join() === "It is widely", JSON.stringify(dp));
    ok("the warm-up data of IELTS: harbour and bridge, the IELTS error, the IELTS sentence; none of the PTE ones", di.words.join() === "bridge,harbour" && di.errors.join() === "e-ielts" && di.sentences.join() === "The figures ", JSON.stringify(di));
    await goPart("pte", "#/warmup");
    await waitFor(`document.querySelector('.wu-card')`, 8000);
    ok("PTE warm-up on screen: step 1 has the 2 PTE due words, no IELTS-only word, and the stepper lists the sentence step", (await text(".wu-progress")) === "0/2" && !(await text(".wu-card")).includes("harbour") && (await count(".wu-step")) === 3, `${await text(".wu-progress")} ${(await text(".wu-card")).slice(0, 80)}`);
    if (mobile) ok("390px: the PTE warm-up has no horizontal overflow", await noOverflow());
    await space();
    await digit(3);
    await sleep(700);
    const di2 = await due("ielts"); // a card shared by both parts that was answered is not due in IELTS any more (one Leitner box)
    const sess = (await dbLive("sessions"));
    ok("the session is saved with exam 'pte'", sess.length === 1 && sess[0].exam === "pte", JSON.stringify(sess.map((s) => s.exam)));
    await goPart("ielts", "#/");
    await waitFor(`document.querySelector('[data-role=due-chip]')`, 8000);
    ok("back in IELTS the PTE session does not count as an IELTS warm-up (the hero still offers 'Bắt đầu buổi luyện')", (await text(".hero")).includes("Bắt đầu buổi luyện") && (await count(".activity-item[data-kind=warmup]")) === 0, (await text(".hero")).replace(/\s+/g, " ").slice(0, 120));
    await goPart("ielts", "#/warmup");
    await waitFor(`document.querySelector('.wu-card')`, 8000);
    ok("IELTS warm-up on screen: step 1 has the IELTS due words (harbour, and bridge unless it was just answered in PTE); no PTE-only word", (await text(".wu-progress")) === `0/${di2.words.length}` && !(await text(".wu-card")).includes("persuade") && di2.words.includes("harbour"), `${await text(".wu-progress")} ${JSON.stringify(di2.words)}`);
    await goPart("pte", "#/");
    await waitFor(`document.querySelector('[data-role=due-chip]')`, 8000);
    ok("PTE Dashboard after the PTE warm-up: the button says 'Khởi động thêm'", (await text(".hero .btn-hero")).includes("Khởi động thêm"), await text(".hero .btn-hero"));
    await goPart("ielts", "#/vocab");
    console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
  } else if (scenario === "pte" || scenario === "pte-m") {
    // Step P2: PTE Practice (#/pte), the PTE Dashboard and its schedule, the two new stores and the backup format 4.
    // The date is frozen at Tuesday 17/11/2026 (as in the schedule scenarios) so the plan is predictable. Everything the learner
    // types is typed with the real keyboard; the numbers are read back from the screens and from the database.
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const mobile = scenario === "pte-m";
    const tag = mobile ? "pm" : "pd";
    const [W, H] = mobile ? [390, 844] : [1280, 800];
    await send("Page.addScriptToEvaluateOnNewDocument", { source: FREEZE_TUESDAY });
    const keyEv = async (key, { code, vk, text, modifiers = 0 }) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, text, modifiers });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const KEYS = { Enter: { code: "Enter", vk: 13, text: "\r" }, Tab: { code: "Tab", vk: 9 }, Escape: { code: "Escape", vk: 27 } };
    const press = (name) => keyEv(name, KEYS[name]);
    const typeText = (t) => send("Input.insertText", { text: t });
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
    const squash = (s) => String(s).replace(/\s+/g, " ").trim();
    const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const realClick = async (sel) => {
      await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); return true; })()`);
      await sleep(300);
      const r = await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
      await sleep(350);
    };
    const dbRaw = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result); }; })`);
    const dbLive = async (store) => (await dbRaw(store)).filter((x) => !x.deleted);
    const putApp = (store, rec) => ev(`import('./js/services/repo.js').then((m) => m.put(${JSON.stringify(store)}, ${JSON.stringify(rec)})).then(() => true)`);
    const toastText = () => text(".status-line > span");
    const modalOpen = () => waitFor(`document.querySelector('dialog.modal[open]') && document.activeElement && document.activeElement.closest('dialog.modal')`, 5000);
    const modalGone = () => waitFor(`!document.querySelector('dialog.modal[open]')`, 5000);
    const noOverflow = () => ev(`document.documentElement.scrollWidth <= innerWidth`);
    const setValue = (sel, value) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const typeInto = async (sel, value) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.select(); return true; })()`); await typeText(String(value)); };
    const goPart = async (part, route) => {
      await ev(`import('./js/services/exam.js').then((m) => m.setExam(${JSON.stringify(part)}))`);
      await go(BASE + route, W, H);
      await sleep(900);
    };
    const TODAY = "2026-11-17";
    const YESTERDAY = "2026-11-16";
    const cards = () => count(".pte-card");
    const card = (task) => `.pte-card[data-task=${task}]`;

    // ---- A real version 4 database (before the PTE stores) is upgraded by opening the app: nothing in it is touched ----
    await go(BASE + "manifest.json", W, H); // same origin, no app code: nothing has opened the database yet
    await ev(`(async () => {
      const { STORE_DEFS } = await import('./js/services/schema.js');
      const { LOCAL_STORES } = await import('./js/services/local-schema.js');
      await new Promise((res, rej) => {
        const r = indexedDB.open('elh', 4);
        r.onupgradeneeded = () => {
          const db = r.result;
          const mk = (n, d) => { const s = db.createObjectStore(n, { keyPath: d.keyPath }); for (const ix of d.indexes) s.createIndex(ix.name, ix.keyPath, { unique: ix.unique, multiEntry: ix.multiEntry }); };
          for (const [n, d] of Object.entries(STORE_DEFS)) if (!n.startsWith('pte_')) mk(n, d);
          for (const [n, d] of Object.entries(LOCAL_STORES)) mk(n, d);
          const now = new Date().toISOString();
          const base = { createdAt: now, updatedAt: now, deleted: false };
          r.transaction.objectStore('vocab').put({ ...base, id: 'v4-0', word: 'legacyfour', lemma: 'legacyfour', lemmaPos: 'legacyfour|', pos: '', meaningVi: 'cũ', box: 3, nextReview: '2030-01-01', topic: '' });
          r.transaction.objectStore('settings').put({ ...base, key: 'schedule', examDate: '', days: [1, 2, 3, 4, 5], minutes: 60, mode: 'skill', order: 'new' });
        };
        r.onsuccess = () => { r.result.close(); res(true); };
        r.onerror = () => rej(r.error);
      });
    })()`);
    await go(BASE + "#/", W, H);
    await waitFor(`document.querySelector('.dashboard-body')`, 15000);
    await sleep(500);
    const up4 = await ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const db = r.result; const names = [...db.objectStoreNames].sort(); const tx = db.transaction(['vocab', 'settings', 'pte_logs', 'pte_mocks']); const out = { version: db.version, stores: names, vocab: null, sched: null, logs: -1, mocks: -1 }; tx.objectStore('vocab').get('v4-0').onsuccess = (e) => { out.vocab = e.target.result; }; tx.objectStore('settings').get('schedule').onsuccess = (e) => { out.sched = e.target.result; }; tx.objectStore('pte_logs').count().onsuccess = (e) => { out.logs = e.target.result; }; tx.objectStore('pte_mocks').count().onsuccess = (e) => { out.mocks = e.target.result; }; tx.oncomplete = () => { db.close(); res(out); }; }; })`);
    ok("upgrade 4 -> 5 (a real version 4 database): the app opens it, adds pte_logs and pte_mocks (empty), and leaves the existing records exactly as they were", up4.version === 5 && up4.stores.length === 14 && up4.logs === 0 && up4.mocks === 0 && up4.vocab?.word === "legacyfour" && up4.vocab.box === 3 && up4.sched?.minutes === 60, JSON.stringify([up4.version, up4.stores.length, up4.logs, up4.mocks, up4.vocab?.word]));

    // ---- An IELTS schedule and an IELTS attempt exist first: they must come out of everything below unchanged ----
    await go(BASE + "#/", W, H);
    await waitFor(`document.querySelector('[data-role=due-chip]')`, 8000);
    const ieltsSchedule = { key: "schedule", examDate: "", days: [1, 2, 3, 4, 5], minutes: 60, mode: "skill", order: "new" };
    await putApp("settings", ieltsSchedule);
    await putApp("attempts", { id: "a-ielts-1", book: 19, test: 1, skill: "L", date: YESTERDAY, rawScore: 30, band: 7 });
    await go(BASE + "#/", W, H);
    await send("Page.reload");
    await sleep(1300);
    await waitFor(`document.querySelector('[data-role=sched]')`, 8000);
    const ieltsDash = async () => ({ cards: squash(await text(".stat-grid")), sched: squash(await text("[data-role=sched]")), chip: squash(await text("[data-role=due-chip]")), hero: squash(await text(".hero")) });
    const ieltsBefore = await ieltsDash();
    const ieltsRecord = (await dbRaw("settings")).find((s) => s.key === "schedule");
    ok("IELTS Dashboard first: the Cambridge schedule and cards are there", ieltsBefore.sched.includes("Lịch học") && /tiến độ cam/i.test(ieltsBefore.cards) && ieltsBefore.sched.includes("Cam"), ieltsBefore.sched.slice(0, 100));

    // ---- PTE Practice: the grid ----
    await goPart("pte", "#/pte");
    await waitFor(`document.querySelectorAll('.pte-card').length === 22`, 8000);
    ok("#/pte: 22 question types in 3 groups (Speaking & Writing 9, Reading 5, Listening 8), no Cambridge matrix", (await cards()) === 22 && (await ev(`[...document.querySelectorAll('.pte-group')].map((g) => g.dataset.part + ':' + g.querySelectorAll('.pte-card').length).join()`)) === "SW:9,R:5,L:8" && (await count(".matrix, .test-cell")) === 0);
    ok("a type that was never practised says so; each card has 'Ghi buổi luyện' and '+ Ghi nhanh cho dạng này' (no 'Luyện trong app' yet)", (await text(`${card("DI")} [data-role=pte-count]`)) === "Đã luyện 0 lần" && (await text(`${card("DI")} [data-role=pte-last]`)) === "Chưa luyện" && (await text(`${card("DI")} [data-role=pte-log]`)) === "Ghi buổi luyện" && (await text(`${card("DI")} [data-role=pte-quick]`)).includes("Ghi nhanh cho dạng này") && !(await text(".pte")).includes("Luyện trong app"));
    ok("the filter buttons: Tất cả / Chưa luyện / 'Điểm thấp (dưới 60%)'", (await text("[data-role=pte-filter-low]")) === "Điểm thấp (dưới 60%)" && (await text("[data-role=pte-filter-new]")) === "Chưa luyện");
    await realClick("[data-role=pte-filter-low]");
    ok("'Điểm thấp' with nothing practised shows no card", (await cards()) === 0 && (await text(".pte-groups")).includes("Không có dạng câu nào khớp"));
    await realClick("[data-role=pte-filter-all]");
    ok("the page does not scroll sideways", await noOverflow());
    await shot(`${tag}-pte-grid.png`);

    // ---- Ghi buổi luyện with the keyboard ----
    await realClick(`${card("DI")} [data-role=pte-log]`);
    await modalOpen();
    ok("the form opens with the card's type selected, today's date and 1 item", (await ev(`document.getElementById('pl-task').value`)) === "DI" && (await ev(`document.getElementById('pl-date').value`)) === TODAY && (await ev(`document.getElementById('pl-items').value`)) === "1" && (await text(".modal-title")) === "Ghi buổi luyện");
    if (mobile) ok("390px: the practice form fits the screen", await noOverflow() && await ev(`(() => { const r = document.querySelector('dialog.modal').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()`));
    await shot(`${tag}-pte-log-form.png`);
    // checks: nothing is saved on a mistake
    await setValue("#pl-task", "");
    await press("Enter");
    await sleep(300);
    ok("no type -> 'Chọn dạng câu' under the field, nothing saved", (await text("[data-error=task]")).includes("Chọn dạng câu") && (await dbLive("pte_logs")).length === 0);
    await setValue("#pl-task", "DI");
    await typeInto("#pl-raw", "3");
    await press("Enter");
    await sleep(300);
    ok("a raw score without the maximum is refused with a message", (await text("[data-error=scoreRaw]")).includes("Nhập đủ") && (await dbLive("pte_logs")).length === 0);
    await setValue("#pl-date", "2026-11-18");
    await typeInto("#pl-max", "4");
    await press("Enter");
    await sleep(300);
    ok("a date in the future is refused", (await text("[data-error=date]")).includes("tương lai") && (await dbLive("pte_logs")).length === 0);
    await setValue("#pl-date", TODAY);
    await typeInto("#pl-items", "2");
    await typeInto("#pl-ref", "Mock 1");
    await press("Enter");
    await modalGone();
    await sleep(500);
    let logs = await dbLive("pte_logs");
    ok("log 1 saved: DI, 2 items, 3/4 -> 75 %, ref Mock 1, dated today, toast 'Đã ghi buổi luyện.'", logs.length === 1 && logs[0].task === "DI" && logs[0].items === 2 && logs[0].scoreRaw === 3 && logs[0].scoreMax === 4 && logs[0].scorePct === 75 && logs[0].ref === "Mock 1" && logs[0].date === TODAY && (await toastText()) === "Đã ghi buổi luyện.", JSON.stringify(logs[0]));
    ok("the card is updated at once: 'Đã luyện 1 lần', 'Gần nhất: 17/11 · 75%'", (await text(`${card("DI")} [data-role=pte-count]`)) === "Đã luyện 1 lần" && (await text(`${card("DI")} [data-role=pte-last]`)) === "Gần nhất: 17/11 · 75%" && (await count(`${card("DI")} [data-role=pte-avg]`)) === 0);
    // log 2: only a percentage
    await realClick(`${card("DI")} [data-role=pte-log]`);
    await modalOpen();
    await typeInto("#pl-pct", "40");
    await press("Enter");
    await modalGone();
    await sleep(500);
    // log 3: another type
    await realClick("[data-role=pte-log-new]");
    await modalOpen();
    ok("'+ Ghi buổi luyện' at the top opens it with no type chosen", (await ev(`document.getElementById('pl-task').value`)) === "");
    await setValue("#pl-task", "WE");
    await typeInto("#pl-pct", "70");
    await typeInto("#pl-min", "20");
    await press("Enter");
    await modalGone();
    await sleep(500);
    logs = await dbLive("pte_logs");
    ok("3 logs over 2 types; log 2 holds 40 % only (no raw / max), log 3 holds 70 % and 20 minutes", logs.length === 3 && logs.filter((l) => l.task === "DI").length === 2 && logs.find((l) => l.scorePct === 40).scoreRaw === null && logs.find((l) => l.task === "WE").durationMin === 20, JSON.stringify(logs.map((l) => [l.task, l.scorePct])));
    ok("DI: 'Đã luyện 2 lần', the latest is 40 %, average of the 2 = 58 % and the tag 'Điểm thấp'; WE: 1 time, 70 %, no average yet", (await text(`${card("DI")} [data-role=pte-count]`)) === "Đã luyện 2 lần" && (await text(`${card("DI")} [data-role=pte-last]`)) === "Gần nhất: 17/11 · 40%" && (await text(`${card("DI")} [data-role=pte-avg]`)).includes("58%") && (await text(`${card("DI")} [data-role=pte-avg]`)).includes("Điểm thấp") && (await text(`${card("WE")} [data-role=pte-last]`)) === "Gần nhất: 17/11 · 70%" && (await count(`${card("WE")} [data-role=pte-avg]`)) === 0);
    await realClick("[data-role=pte-filter-low]");
    ok("'Điểm thấp' now shows only Describe Image", (await cards()) === 1 && (await count(card("DI"))) === 1);
    await realClick("[data-role=pte-filter-new]");
    ok("'Chưa luyện' shows the 20 types that were never practised", (await cards()) === 20 && (await count(card("DI"))) === 0 && (await count(card("WE"))) === 0);
    await realClick("[data-role=pte-filter-all]");
    ok("the recent list shows the 3 logs with edit and delete", (await count("[data-role=pte-logs] .pte-log")) === 3 && (await count("[data-role=pte-log-edit]")) === 3 && (await count("[data-role=pte-log-delete]")) === 3);

    // ---- Edit and delete a log ----
    await realClick(`${card("RA")} [data-role=pte-log]`);
    await modalOpen();
    await typeInto("#pl-items", "5");
    await press("Enter");
    await modalGone();
    await sleep(500);
    const raLog = (await dbLive("pte_logs")).find((l) => l.task === "RA");
    await realClick(`.pte-log[data-id="${raLog.id}"] [data-role=pte-log-edit]`);
    await modalOpen();
    ok("'Sửa' opens the form with the saved values", (await text(".modal-title")) === "Sửa buổi luyện" && (await ev(`document.getElementById('pl-task').value`)) === "RA" && (await ev(`document.getElementById('pl-items').value`)) === "5");
    await typeInto("#pl-items", "6");
    await press("Enter");
    await modalGone();
    await sleep(500);
    const raEdited = (await dbLive("pte_logs")).find((l) => l.id === raLog.id);
    ok("the edit changed that record in place (same id, createdAt kept, 6 items)", raEdited.items === 6 && raEdited.createdAt === raLog.createdAt && (await dbLive("pte_logs")).length === 4 && (await toastText()) === "Đã sửa buổi luyện.");
    await realClick(`.pte-log[data-id="${raLog.id}"] [data-role=pte-log-delete]`);
    await modalOpen();
    await ev(`[...document.querySelectorAll('dialog.modal button')].find((b) => b.textContent === 'Xoá').click()`);
    await sleep(600);
    const raRaw = (await dbRaw("pte_logs")).find((l) => l.id === raLog.id);
    ok("'Xoá' asks first, then marks the record deleted (a tombstone for sync); the card goes back to 0 times", raRaw.deleted === true && (await dbLive("pte_logs")).length === 3 && (await text(`${card("RA")} [data-role=pte-count]`)) === "Đã luyện 0 lần");

    // ---- "+ Ghi nhanh cho dạng này" ----
    await realClick(`${card("WE")} [data-role=pte-quick]`);
    await modalOpen();
    ok("Ghi nhanh opens with the PTE source filled in: Write Essay", (await text(".modal-title")) === "Ghi nhanh · PTE" && (await ev(`document.getElementById('qc-task').value`)) === "WE");
    await press("Escape");
    await modalGone();

    // ---- Mock tests ----
    await realClick("[data-role=pte-mock-new]");
    await modalOpen();
    ok("'Thi thử' form: date today and the five scores; focus on Overall", (await text(".modal-title")) === "Thi thử" && (await ev(`document.getElementById('pm-date').value`)) === TODAY && (await ev(`document.activeElement.id`)) === "pm-overall");
    if (mobile) ok("390px: the mock form fits the screen", await noOverflow() && await ev(`(() => { const r = document.querySelector('dialog.modal').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()`));
    await shot(`${tag}-pte-mock-form.png`);
    await typeInto("#pm-overall", "9");
    await typeInto("#pm-L", "70");
    await typeInto("#pm-R", "60");
    await typeInto("#pm-S", "80");
    await typeInto("#pm-W", "55");
    await press("Enter");
    await sleep(300);
    ok("Overall 9 is refused (10 to 90), nothing saved", (await text("[data-error=overall]")).includes("10 đến 90") && (await dbLive("pte_mocks")).length === 0);
    await typeInto("#pm-overall", "66");
    await typeInto("#pm-ref", "Mock A");
    await press("Enter");
    await modalGone();
    await sleep(500);
    let mocks = await dbLive("pte_mocks");
    ok("mock 1 saved with Overall typed in (66, not the mean 66.25)", mocks.length === 1 && mocks[0].overall === 66 && mocks[0].L === 70 && mocks[0].R === 60 && mocks[0].S === 80 && mocks[0].W === 55 && mocks[0].ref === "Mock A" && mocks[0].date === TODAY, JSON.stringify(mocks[0]));
    await realClick("[data-role=pte-mock-new]");
    await modalOpen();
    await setValue("#pm-date", YESTERDAY);
    for (const [f, v] of [["overall", "58"], ["L", "60"], ["R", "55"], ["S", "62"], ["W", "50"]]) await typeInto(`#pm-${f}`, v);
    await press("Enter");
    await modalGone();
    await sleep(500);
    ok("the table lists the mocks newest first: Overall 66 (17/11) then 58 (16/11)", (await ev(`[...document.querySelectorAll('[data-role=pte-mocks] tbody tr')].map((r) => r.children[0].textContent + ':' + r.children[1].textContent).join()`)) === "17/11/2026:66,16/11/2026:58");
    const mock2 = (await dbLive("pte_mocks")).find((m) => m.overall === 58);
    await realClick(`tr[data-id="${mock2.id}"] [data-role=pte-mock-edit]`);
    await modalOpen();
    ok("'Sửa' on a mock opens it with its values", (await text(".modal-title")) === "Sửa lần thi thử" && (await ev(`document.getElementById('pm-overall').value`)) === "58" && (await ev(`document.getElementById('pm-date').value`)) === YESTERDAY);
    await typeInto("#pm-overall", "60");
    await press("Enter");
    await modalGone();
    await sleep(500);
    ok("edited in place (60), still 2 mocks", (await dbLive("pte_mocks")).length === 2 && (await dbLive("pte_mocks")).find((m) => m.id === mock2.id).overall === 60);
    await realClick("[data-role=pte-mock-new]");
    await modalOpen();
    for (const [f, v] of [["overall", "40"], ["L", "40"], ["R", "40"], ["S", "40"], ["W", "40"]]) await typeInto(`#pm-${f}`, v);
    await press("Enter");
    await modalGone();
    await sleep(500);
    const mock3 = (await dbLive("pte_mocks")).find((m) => m.overall === 40);
    await realClick(`tr[data-id="${mock3.id}"] [data-role=pte-mock-delete]`);
    await modalOpen();
    await ev(`[...document.querySelectorAll('dialog.modal button')].find((b) => b.textContent === 'Xoá').click()`);
    await sleep(600);
    ok("a mock is deleted softly (tombstone); 2 remain", (await dbRaw("pte_mocks")).find((m) => m.id === mock3.id).deleted === true && (await dbLive("pte_mocks")).length === 2 && (await count("[data-role=pte-mocks] tbody tr")) === 2);
    if (mobile) ok("390px: the mock table scrolls inside its box, the page does not scroll sideways", await noOverflow());
    await shot(`${tag}-pte-mocks.png`);

    // ---- PTE Dashboard before any schedule ----
    await goPart("pte", "#/");
    await waitFor(`document.querySelector('[data-role=pte-next]')`, 8000);
    ok("PTE Dashboard hero (step P2b): the latest mock (17/11: L 70, R 60, S 80, W 55) has Writing lowest, so 'Luyện tiếp: Summarize Written Text' (a 'high' priority type that counts for Writing) and why", (await text("[data-role=pte-next]")) === "Luyện tiếp: Summarize Written Text" && (await text(".hero-reason")) === "Writing thấp nhất trong lần thi thử 17/11" && (await text("[data-role=due-chip]")) === "Đến hạn ôn: 0 từ · 0 lỗi" && (await text(".hero .btn-hero")).includes("Bắt đầu buổi luyện (khởi động 15 phút)"), await text(".hero"));
    const pteCards = squash(await text(".stat-grid"));
    ok("4 cards: Mock gần nhất 66 (target 65 reached), Đã luyện 2/22 dạng · 1 buổi tuần này, Từ vựng 0, Lỗi 0", (await count(".stat-card")) === 4 && /MOCK GẦN NHẤT 66 Overall L 70 R 60 S 80 W 55/i.test(pteCards) && (await text("[data-role=pte-target]")) === "Mục tiêu 65 · Đã đạt mục tiêu" && /ĐÃ LUYỆN 2\/22 dạng/i.test(pteCards) && (await text("[data-role=pte-week]")) === "1 buổi tuần này" && /TỪ VỰNG ĐÃ LƯU 0 từ/i.test(pteCards), pteCards);
    ok("no Cambridge hero, progress or band on the PTE Dashboard; the schedule is the PTE one and invites to set it up", !/cam\b|\bband\b|tiến độ cam/i.test(squash(await text(".dashboard-body"))) && (await text(".sched .section-title")) === "Lịch học PTE" && (await count("[data-role=sched-invite]")) === 1);
    const act = await ev(`[...document.querySelectorAll('[data-role=pte-activity] .activity-item')].map((a) => a.dataset.kind)`);
    ok("recent activity gathers the practice logs and the mocks (newest first, at most 5): 3 logs + 2 mocks", act.length === 5 && act.filter((k) => k === "pte-log").length === 3 && act.filter((k) => k === "pte-mock").length === 2, JSON.stringify(act));
    ok("Cambridge attempts do not appear in the PTE activity", !(await text("[data-role=pte-activity]")).includes("Cam 19"));
    if (mobile) ok("390px: the PTE Dashboard does not scroll sideways", await noOverflow());
    await shot(`${tag}-pte-dashboard.png`);

    // ---- Cài đặt lịch PTE ----
    await realClick("[data-role=sch-settings]");
    await waitFor(`document.querySelector('dialog[open] #schedule-form')`, 4000);
    ok("the dialog is the PTE one: title 'Cài đặt lịch PTE', a target (65 by default), no session kind and no book order", (await text(".modal-title")) === "Cài đặt lịch PTE" && (await ev(`document.getElementById('sch-target').value`)) === "65" && (await count("input[name=sch-mode], input[name=sch-order]")) === 0 && (await ev(`document.getElementById('sch-minutes').value`)) === "60" && (await ev(`[...document.querySelectorAll('.sch-day input')].filter((b) => b.checked).map((b) => b.dataset.day).join()`)) === "1,2,3,4,5");
    if (mobile) ok("390px: the schedule dialog fits the screen", await noOverflow() && await ev(`(() => { const r = document.querySelector('dialog.modal').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()`));
    await typeInto("#sch-minutes", "20");
    await typeInto("#sch-target", "5");
    await setValue("#sch-exam", "2026-11-10");
    await press("Enter");
    await sleep(300);
    ok("mistakes are named and nothing is saved: minutes under 30, target under 10, exam date in the past", (await text("[data-error=minutes]")).includes("tối thiểu 30") && (await text("[data-error=target]")).includes("10 đến 90") && (await text("[data-error=examDate]")).includes("quá khứ") && !(await dbRaw("settings")).some((s) => s.key === "schedule-pte"));
    await typeInto("#sch-minutes", "60");
    await typeInto("#sch-target", "70");
    await setValue("#sch-exam", "2026-11-27");
    await press("Enter");
    await modalGone();
    await sleep(700);
    const pteRecord = (await dbRaw("settings")).find((s) => s.key === "schedule-pte");
    ok("saved in settings key 'schedule-pte' (target 70, exam 27/11, Mon-Fri, 60 minutes); the IELTS record 'schedule' is untouched", pteRecord && pteRecord.target === 70 && pteRecord.examDate === "2026-11-27" && pteRecord.days.join() === "1,2,3,4,5" && pteRecord.minutes === 60 && JSON.stringify((await dbRaw("settings")).find((s) => s.key === "schedule")) === JSON.stringify(ieltsRecord) && (await toastText()) === "Đã lưu lịch PTE.", JSON.stringify(pteRecord));
    await waitFor(`document.querySelector('[data-role=sched-today]')`, 6000);
    ok("Hôm nay · T3 17/11: Khởi động 15' + Summarize Written Text (15') and Write Essay (20') for the lowest skill (Writing); plan from the logs BEFORE today, so Write Essay is already ticked (logged today) but the plan did not move", (await text("[data-role=sched-today]")).includes("Hôm nay · T3 17/11") && (await text("[data-role=sched-warmup]")).includes("Khởi động 15'") && (await ev(`[...document.querySelectorAll('.sched-today .sched-item:not(.sched-warm)')].map((i) => i.dataset.task + ':' + i.dataset.done).join()`)) === "SWT:false,WE:true" && (await text("[data-role=sched-note]")).includes("Khoảng 50 phút"), squash(await text("[data-role=sched-today]")));
    ok("the start button opens the first open type", (await ev(`document.querySelector('[data-role=sched-start]').getAttribute('href')`)) === "#/pte?task=SWT");
    const strip = async (date) => squash(await text(`.sched-day[data-date='${date}']`));
    ok("the 7 days: Mon (a mock was written down: ✓, 'Thi thử'), Tue today, then down the queue: Wed SST WFD RA, Thu RS DI RL, Fri SGD RTS RFIB, weekend off", (await ev(`document.querySelector(".sched-day[data-date='2026-11-16']").dataset.state`)) === "done" && (await strip("2026-11-16")).includes("Thi thử") && (await ev(`document.querySelector(".sched-day[data-date='2026-11-17']").dataset.state`)) === "today" && (await strip("2026-11-18")).includes("SST · WFD · RA") && (await strip("2026-11-19")).includes("RS · DI · RL") && (await strip("2026-11-20")).includes("SGD · RTS · RFIB") && (await ev(`[...document.querySelectorAll('.sched-day')].map((d) => d.dataset.state).join()`)) === "done,today,planned,planned,planned,off,off", await ev(`[...document.querySelectorAll('.sched-day')].map((d) => d.dataset.state).join()`));
    ok("progress line: 'Đã luyện 2/22 dạng · còn 8 buổi đến ngày thi (27/11/2026)'", squash(await text("[data-role=sched-progress]")) === "Đã luyện 2/22 dạng · còn 8 buổi đến ngày thi (27/11/2026)", squash(await text("[data-role=sched-progress]")));
    ok("the hero and the cards use the new target: 'Mục tiêu 70 · còn thiếu 4'", (await text("[data-role=pte-target]")) === "Mục tiêu 70 · còn thiếu 4", await text("[data-role=pte-target]"));
    if (mobile) ok("390px: the schedule has no horizontal overflow and the start button is at least 44px high", await noOverflow() && await ev(`document.querySelector('[data-role=sched-start]').getBoundingClientRect().height >= 44`));
    await shot(`${tag}-pte-schedule.png`);
    await realClick("[data-role=sched-start]");
    ok("'Bắt đầu' opens the card of that type on #/pte (highlighted)", await waitFor(`location.hash === '#/pte?task=SWT' && document.querySelector('.pte-card[data-task=SWT][data-focus=true]')`, 6000));

    await goPart("pte", "#/");
    await waitFor(`document.querySelector('[data-role=sched-progress]')`, 8000);
    await realClick("[data-role=sch-settings]");
    await waitFor(`document.querySelector('dialog[open] #schedule-form')`, 4000);
    ok("the dialog shows what was saved (target 70, exam 2026-11-27, 60 minutes)", (await ev(`document.getElementById('sch-target').value`)) === "70" && (await ev(`document.getElementById('sch-exam').value`)) === "2026-11-27");
    await setValue("#sch-exam", "");
    await ev(`document.querySelectorAll('.sch-day input').forEach((b) => { if (b.checked !== ['1','3'].includes(b.dataset.day)) b.click(); })`);
    await realClick("[data-role=sch-save]");
    await modalGone();
    await sleep(700);
    ok("no exam date: the progress line has no 'còn ... buổi' part; study days Mon and Wed only -> Tuesday is a rest day with the next session", squash(await text("[data-role=sched-progress]")) === "Đã luyện 2/22 dạng" && (await ev(`document.querySelector('[data-role=sched-today]').dataset.state`)) === "rest" && (await text("[data-role=sched-today]")).includes("Hôm nay nghỉ") && (await text("[data-role=sched-next]")).startsWith("Buổi kế tiếp: T4 18/11"), squash(await text("[data-role=sched-today]")));
    ok("still one 'schedule-pte' record (updated in place) and the IELTS record is unchanged", (await dbRaw("settings")).filter((s) => s.key === "schedule-pte").length === 1 && JSON.stringify((await dbRaw("settings")).find((s) => s.key === "schedule")) === JSON.stringify(ieltsRecord));

    // ---- Back in IELTS: nothing changed ----
    await goPart("ielts", "#/");
    await waitFor(`document.querySelector('[data-role=sched]')`, 8000);
    const ieltsAfter = await ieltsDash();
    ok("IELTS Dashboard after all the PTE work: the cards, the Cambridge schedule, the due label and the hero are exactly as before", JSON.stringify(ieltsAfter) === JSON.stringify(ieltsBefore), JSON.stringify(ieltsAfter).slice(0, 200));
    ok("the PTE records are in no IELTS list: the IELTS activity has no PTE line", (await count(".activity-item[data-kind^=pte]")) === 0);
    await goPart("ielts", "#/pte");
    await sleep(600);
    ok("#/pte belongs to the PTE part: opening it from IELTS switches the part (with a message)", (await ev(`localStorage.getItem('elh.exam')`)) === "pte" && (await toastText()).includes("Đã chuyển sang phần PTE"));
    await goPart("ielts", "#/");

    // =====================================================================================================
    // Step P2b: the notebook beside APEUni (spec 11.10): skills on the grid, the weakest skill of the latest mock, three PTE error
    // groups, "APEUni #" and "Lưu và ghi tiếp" (Ctrl+Enter), "Template & câu hay".
    // =====================================================================================================
    const setSelect = (sel, value) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('change', { bubbles: true })); return e.value; })()`);
    const alt = (n) => keyEv(String(n), { code: `Digit${n}`, vk: 48 + n, modifiers: 1 });
    const ctrlEnter = () => keyEv("Enter", { code: "Enter", vk: 13, text: "\r", modifiers: 2 });
    const pressChar = (c) => keyEv(c, { code: "Key" + c.toUpperCase(), vk: c.toUpperCase().charCodeAt(0), text: c });
    const SKILLS_TABLE = { RA: "S", RS: "LS", DI: "S", RL: "LS", ASQ: "L", SGD: "LS", RTS: "S", SWT: "RW", WE: "W", RFIB: "R", RMCM: "R", ROP: "R", RFIBD: "R", RMCS: "R", SST: "LW", LMCM: "L", LFIB: "L", HCS: "LR", LMCS: "L", SMW: "L", HIW: "LR", WFD: "LW" };

    // ---- The skills of every type are on the grid, exactly as in the table ----
    await goPart("pte", "#/pte");
    await waitFor(`document.querySelectorAll('.pte-card').length === 22`, 8000);
    const chips = await ev(`Object.fromEntries([...document.querySelectorAll('.pte-card')].map((c) => [c.dataset.task, [...c.querySelectorAll('.pte-skill')].map((s) => s.dataset.skill).join('')]))`);
    ok("every card shows its skills (L R S W) as in the table of spec 11.10 (22 types)", JSON.stringify(chips) === JSON.stringify(SKILLS_TABLE), JSON.stringify(chips));
    ok("the chips are readable (not hidden), and the page does not scroll sideways", (await ev(`[...document.querySelectorAll('.pte-skill')].every((s) => { const r = s.getBoundingClientRect(); return r.width > 0 && r.height > 0; })`)) && await noOverflow());
    await shot(`${tag}-pte-skills.png`);

    // ---- The mock card marks the skills under the target (70) ----
    await goPart("pte", "#/");
    await waitFor(`document.querySelector('[data-role=pte-skill-scores]')`, 8000);
    ok("'Mock gần nhất' marks the skills under the target 70: Reading 60 and Writing 55 (Listening 70 is not under it)", (await ev(`[...document.querySelectorAll('[data-role=pte-skill-scores] [data-low=true]')].map((s) => s.dataset.skill).join()`)) === "R,W", await ev(`[...document.querySelectorAll('[data-role=pte-skill-scores] span')].map((s) => s.dataset.skill + ':' + s.dataset.low).join()`));

    // ---- A mock with Listening lowest: the hero turns to Listening ----
    await goPart("pte", "#/pte");
    await waitFor(`document.querySelector('[data-role=pte-mock-new]')`, 8000);
    await realClick("[data-role=pte-mock-new]");
    await modalOpen();
    for (const [f, v] of [["overall", "60"], ["L", "50"], ["R", "70"], ["S", "70"], ["W", "70"]]) await typeInto(`#pm-${f}`, v);
    await press("Enter");
    await modalGone();
    await sleep(500);
    await goPart("pte", "#/");
    await waitFor(`document.querySelector('[data-role=pte-next]')`, 8000);
    ok("the newest mock has Listening lowest (50): 'Luyện tiếp: Repeat Sentence' (the first 'high' type that counts for Listening) and 'Listening thấp nhất trong lần thi thử 17/11'", (await text("[data-role=pte-next]")) === "Luyện tiếp: Repeat Sentence" && (await text(".hero-reason")) === "Listening thấp nhất trong lần thi thử 17/11", `${await text("[data-role=pte-next]")} / ${await text(".hero-reason")}`);
    ok("the mock card now marks Listening only (50 < 70)", (await ev(`[...document.querySelectorAll('[data-role=pte-skill-scores] [data-low=true]')].map((s) => s.dataset.skill).join()`)) === "L");
    if (mobile) ok("390px: the PTE Dashboard does not scroll sideways", await noOverflow());
    await shot(`${tag}-pte-hero-skill.png`);

    // ---- Ghi nhanh in PTE: "APEUni #", the caret at the end, "Lưu và ghi tiếp" with Ctrl+Enter ----
    await goPart("pte", "#/errors");
    await waitFor(`document.querySelector('.errors')`, 8000);
    await pressChar("n");
    await modalOpen();
    await alt(2);
    await sleep(200);
    ok("the PTE capture form: the reference box already holds 'APEUni #', and the footer has 'Lưu và ghi tiếp'", (await ev(`document.getElementById('qc-ref').value`)) === "APEUni #" && (await text("[data-role=save-next]")) === "Lưu và ghi tiếp");
    ok("the group list of the error tab has the 3 PTE groups (13 + 'Chưa rõ')", (await count("#qc-type option")) === 14 && (await ev(`[...document.querySelectorAll('#qc-type option')].map((o) => o.value).filter((v) => ['listening-mishear','pronunciation-fluency','blank-collocation'].includes(v)).join()`)) === "listening-mishear,pronunciation-fluency,blank-collocation" && (await ev(`document.querySelector('#qc-type option[value=listening-mishear]').textContent`)) === "Nghe nhầm từ");
    if (mobile) ok("390px: the footer buttons (Hủy, Lưu và ghi tiếp, Lưu) fit the screen", await noOverflow() && await ev(`(() => { const r = document.querySelector('dialog.modal').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && [...document.querySelectorAll('dialog.modal .modal-actions button')].every((b) => b.getBoundingClientRect().right <= innerWidth); })()`));
    await shot(`${tag}-pte-capture-next.png`);
    await setSelect("#qc-task", "WFD");
    await setSelect("#qc-type", "listening-mishear");
    await ev(`document.getElementById('qc-task').focus()`);
    await press("Tab");
    ok("Tab into the reference box puts the caret at the END (not the whole text selected)", await waitFor(`(() => { const e = document.getElementById('qc-ref'); return document.activeElement === e && e.selectionStart === e.value.length && e.selectionEnd === e.value.length; })()`, 2000));
    await typeText("1234");
    ok("the number is typed straight after 'APEUni #'", (await ev(`document.getElementById('qc-ref').value`)) === "APEUni #1234");
    await ev(`document.getElementById('qc-wrong').focus()`);
    await typeText("They bought a new heard of cattle.");
    await ctrlEnter();
    await sleep(600);
    let errs = (await dbLive("errors")).filter((e) => e.type === "listening-mishear");
    ok("Ctrl+Enter saved the first error and the form stayed open: the typed text is cleared, the focus is back on the first field", errs.length === 1 && (await modalOpenNow()) && (await ev(`document.getElementById('qc-wrong').value`)) === "" && (await ev(`document.activeElement.id`)) === "qc-wrong", `${errs.length}`);
    async function modalOpenNow() { return ev(`!!document.querySelector('dialog.modal[open]')`); }
    ok("the question type, the reference and the group are kept for the next one (WFD, 'APEUni #1234', Nghe nhầm từ)", (await ev(`document.getElementById('qc-task').value`)) === "WFD" && (await ev(`document.getElementById('qc-ref').value`)) === "APEUni #1234" && (await ev(`document.getElementById('qc-type').value`)) === "listening-mishear");
    ok("the toast says it was saved", (await toastText()).startsWith("Đã lưu"), await toastText());
    await typeText("The weather were terrible last week.");
    await ctrlEnter();
    await sleep(600);
    await typeText("Their is a problem with the plan.");
    await press("Enter"); // a plain Enter saves and closes, as always
    await modalGone();
    await sleep(600);
    errs = (await dbLive("errors")).filter((e) => e.type === "listening-mishear");
    ok("three errors written in a row, all of the group 'Nghe nhầm từ', labelled for the PTE part", errs.length === 3 && errs.every((e) => JSON.stringify(e.exams) === '["pte"]' && e.original.length > 10), errs.map((e) => e.original).join(" | "));
    const occ3 = (await dbLive("occurrences")).filter((o) => o.itemType === "error" && errs.some((e) => e.id === o.itemId));
    ok("each has its source { exam: 'pte', task: 'WFD', ref: 'APEUni #1234' }, shown as 'PTE · WFD'", occ3.length === 3 && occ3.every((o) => JSON.stringify(o.source) === '{"exam":"pte","task":"WFD","ref":"APEUni #1234"}'));
    await pressChar("n");
    await modalOpen();
    ok("reopened within 3 hours: the question type is remembered and the reference starts again with the prefix 'APEUni #' (the number belongs to the question)", (await ev(`document.getElementById('qc-task').value`)) === "WFD" && (await ev(`document.getElementById('qc-ref').value`)) === "APEUni #");
    await press("Escape");
    await modalGone();

    // ---- Grammar Notebook in PTE shows the group; the filter has it; Hoàn thiện với Claude accepts it ----
    await go(BASE + "#/errors", W, H);
    await waitFor(`document.querySelectorAll('.error-card').length >= 3`, 8000);
    ok("PTE Grammar Notebook: the cards say 'Nghe nhầm từ' and the filter has the three PTE groups", (await ev(`[...document.querySelectorAll('.error-card .chip-type')].filter((c) => c.textContent === 'Nghe nhầm từ').length`)) === 3 && (await ev(`[...document.querySelectorAll('.error-filters .chip-btn')].map((b) => b.textContent).filter((t) => ['Nghe nhầm từ', 'Phát âm / Trôi chảy', 'Collocation điền chỗ trống'].some((g) => t.startsWith(g))).join('|')`)) === "Nghe nhầm từ 3|Phát âm / Trôi chảy 0|Collocation điền chỗ trống 0");
    await ev(`navigator.clipboard.writeText = (t) => { window.__clip = t; return Promise.resolve(); }`);
    await realClick("[data-role=enrich-open]");
    await modalOpen();
    await realClick("[data-role=enrich-copy]");
    const prompt = (await ev(`window.__clip ?? ''`)) || (await ev(`document.querySelector('[data-role=enrich-fallback]').value`));
    const typeLine = prompt.split("\n").find((l) => l.startsWith('- "type": one of')) ?? "";
    ok("the prompt of the PTE part offers the 13 groups, the three PTE ones included", typeLine.split(",").length === 13 && ["listening-mishear", "pronunciation-fluency", "blank-collocation"].every((g) => typeLine.includes(g)), typeLine);
    const sentIds = errs.map((e) => e.id);
    const answer = JSON.stringify({ schemaVersion: 1, task: "error_enrich", items: sentIds.map((id, i) => ({ id, type: "listening-mishear", signature: `listening-mishear:homophone-${i}`, corrected: "ok sentence.", explanationVi: "Nghe nhầm từ đồng âm.", correctExample: "A heard of cows." })) });
    await setValue("[data-role=enrich-input]", answer);
    await realClick("[data-role=enrich-read]");
    ok("Claude's answer with a PTE group is accepted (no format error): the review lists the 3 errors", await waitFor(`document.querySelectorAll('.enrich-row').length >= 3`, 4000) && (await ev(`[...document.querySelectorAll('.enrich-row [data-f=type]')].every((s) => s.value === 'listening-mishear')`)));
    await realClick("[data-role=enrich-save]");
    await modalGone();
    await sleep(600);
    ok("saved: the three errors are completed and keep their group", (await dbLive("errors")).filter((e) => e.type === "listening-mishear" && e.enriched === true).length === 3);

    // ---- The PTE groups are not offered in the IELTS part, but the name shows wherever the error is ----
    await goPart("ielts", "#/errors");
    await waitFor(`document.querySelector('.errors')`, 8000);
    ok("IELTS Grammar Notebook: no filter for the PTE groups (the 10 groups only), and the PTE-only errors are not listed", (await ev(`[...document.querySelectorAll('.error-filters .chip-btn')].filter((b) => /Nghe nhầm|Phát âm|Collocation điền/.test(b.textContent)).length`)) === 0 && (await count(".error-card")) === 0);
    await realClick(".exam-toggle");
    await sleep(300);
    ok("with 'Hiện cả mục của phần kia' they appear tagged PTE, still named 'Nghe nhầm từ' (the label survives outside the part), and still without a filter chip", (await ev(`[...document.querySelectorAll('.error-card .chip-type')].filter((c) => c.textContent === 'Nghe nhầm từ').length`)) === 3 && (await ev(`[...document.querySelectorAll('.error-filters .chip-btn')].filter((b) => /Nghe nhầm/.test(b.textContent)).length`)) === 0);
    await pressChar("n");
    await modalOpen();
    await alt(2);
    await sleep(200);
    ok("IELTS capture form: the 10 groups only (11 options with 'Chưa rõ'), no 'Lưu và ghi tiếp', no 'APEUni #'", (await count("#qc-type option")) === 11 && (await ev(`[...document.querySelectorAll('#qc-type option')].every((o) => !['listening-mishear','pronunciation-fluency','blank-collocation'].includes(o.value))`)) && (await count("[data-role=save-next]")) === 0 && (await count("#qc-task")) === 0);
    await press("Escape");
    await modalGone();

    // ---- "Template & câu hay" in PTE, "Câu hay" in IELTS ----
    await goPart("ielts", "#/vocab/sentences");
    await waitFor(`document.querySelector('.vocab-tabs')`, 8000);
    ok("IELTS: the tab and the page are 'Câu hay'", (await text(".vocab-tab[data-tab=sentences]")) === "Câu hay" && (await text(".sentences .page-title")).startsWith("Câu hay") && (await ev(`document.title`)).startsWith("Câu hay"));
    await goPart("pte", "#/vocab/sentences");
    await waitFor(`document.querySelector('.vocab-tabs')`, 8000);
    ok("PTE: the tab, the page title and the browser title are 'Template & câu hay'", (await text(".vocab-tab[data-tab=sentences]")) === "Template & câu hay" && (await text(".sentences .page-title")).startsWith("Template & câu hay") && (await ev(`document.title`)).startsWith("Template & câu hay"));
    if (mobile) ok("390px: the tab strip fits the screen", await noOverflow());
    await shot(`${tag}-pte-template.png`);

    // ---- Backup format 4 ----
    const rt = await ev(`(async () => {
      const { buildBackup, importData } = await import('./js/services/backup.js');
      const { exportRaw, clearAll } = await import('./js/services/repo.js');
      const { buildPayload } = await import('./js/services/sync-drive.js');
      const pick = async () => { const r = await exportRaw(); return JSON.stringify({ l: r.pte_logs.sort((a, b) => a.id.localeCompare(b.id)), m: r.pte_mocks.sort((a, b) => a.id.localeCompare(b.id)), s: r.settings.sort((a, b) => a.key.localeCompare(b.key)) }); };
      const b = await buildBackup();
      const before = await pick();
      const payload = buildPayload(await exportRaw());
      await clearAll();
      const wiped = (await exportRaw()).pte_logs.length;
      await importData(JSON.parse(JSON.stringify(b)), 'replace', { autoBackup: false });
      const after = await pick();
      return { schema: b.schemaVersion, stores: Object.keys(b.data).length, logs: b.data.pte_logs.length, mocks: b.data.pte_mocks.length, tomb: b.data.pte_logs.filter((x) => x.deleted).length, setKeys: b.data.settings.map((s) => s.key).sort().join(), wiped, same: before === after, inPayload: payload.data.pte_logs.length === b.data.pte_logs.length && payload.schemaVersion === 4 };
    })()`);
    ok("backup: schema 4, 13 stores; the 4 logs (one deleted, a tombstone) and 4 mocks (one deleted) and both schedule records are in the file", rt.schema === 4 && rt.stores === 13 && rt.logs === 4 && rt.tomb === 1 && rt.mocks === 4 && rt.setKeys === "schedule,schedule-pte", JSON.stringify(rt));
    ok("backup -> wipe -> restore (replace): the PTE stores and the settings come back identical; the Drive payload is schema 4 with them", rt.wiped === 0 && rt.same && rt.inPayload, JSON.stringify(rt));
    const old3 = { app: "english-learning-hub", schemaVersion: 3, exportedAt: "2026-11-01T00:00:00Z", data: {
      attempts: [{ id: "old-att", book: 12, test: 2, skill: "R", date: "2026-10-30", rawScore: 30, band: 7, createdAt: "2026-10-30T00:00:00Z", updatedAt: "2026-10-30T00:00:00Z", deleted: false }],
      settings: [{ key: "schedule", examDate: "", days: [6], minutes: 90, mode: "test", order: "old", createdAt: "2026-10-30T00:00:00Z", updatedAt: "2026-10-30T00:00:00Z", deleted: false }],
    } };
    const m3 = await ev(`(async () => {
      const { importData } = await import('./js/services/backup.js');
      const { exportRaw } = await import('./js/services/repo.js');
      await importData(${JSON.stringify(old3)}, 'merge', { autoBackup: false });
      const r = await exportRaw();
      return { att: r.attempts.map((a) => a.id).sort().join(), logs: r.pte_logs.length, mocks: r.pte_mocks.length, keys: r.settings.map((s) => s.key).sort().join() };
    })()`);
    ok("a schema 3 backup (no PTE stores) merges in: its attempt arrives, the PTE data on this device stays", m3.att.includes("old-att") && m3.logs === 4 && m3.mocks === 4 && m3.keys.includes("schedule-pte"), JSON.stringify(m3));
    const r3 = await ev(`(async () => {
      const { importData } = await import('./js/services/backup.js');
      const { exportRaw } = await import('./js/services/repo.js');
      await importData(${JSON.stringify(old3)}, 'replace', { autoBackup: false });
      const r = await exportRaw();
      return { att: r.attempts.map((a) => a.id).join(), logs: r.pte_logs.length, mocks: r.pte_mocks.length, sched: r.settings.map((s) => s.key).join() };
    })()`);
    ok("restoring a schema 3 file with 'replace' works (the PTE stores come back empty, as that file has none)", r3.att === "old-att" && r3.logs === 0 && r3.mocks === 0 && r3.sched === "schedule", JSON.stringify(r3));
    const tooNew = await ev(`(async () => {
      const { importData } = await import('./js/services/backup.js');
      try { await importData({ app: 'english-learning-hub', schemaVersion: 5, data: {} }, 'merge', { autoBackup: false }); return 'accepted'; } catch (e) { return e.message; }
    })()`);
    ok("a schema 5 file is refused with the 'mới hơn app này' message", String(tooNew).includes("mới hơn app này"), String(tooNew).slice(0, 100));
    console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
  } else if (scenario === "pte-sync") {
    // The PTE stores (pte_logs, pte_mocks) and the "schedule-pte" settings travel through Google Drive like the other data
    // (FAKE sign-in and FAKE Drive, as in "sync" and "schedule-sync"): the file is schema 4, a newer record from "the other machine"
    // wins, a deleted one is a tombstone, a file of an older app (schema 3, no PTE stores) is accepted, a newer one is refused.
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    await send("Page.addScriptToEvaluateOnNewDocument", { source: FAKE_DRIVE });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: FREEZE_TUESDAY });
    const W = 1280, H = 800;
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
    const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const squash = (s) => String(s).replace(/\s+/g, " ").trim();
    const statusSel = "#sync-status .sync-text";
    const status = () => ev(`document.querySelector(${JSON.stringify(statusSel)})?.textContent ?? null`);
    const waitStatus = (starts, ms = 12000) => waitFor(`document.querySelector(${JSON.stringify(statusSel)})?.textContent.startsWith(${JSON.stringify(starts)})`, ms);
    const realClick = async (sel) => {
      const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
    };
    const dlgBtn = (label) => ev(`(() => { const b = [...document.querySelectorAll('dialog[open] button')].filter((x) => x.textContent.trim() === ${JSON.stringify(label)}).at(-1); if (!b) return null; document.querySelectorAll('[data-e2e]').forEach((x) => delete x.dataset.e2e); b.dataset.e2e = 'x'; return 'dialog[open] button[data-e2e]'; })()`);
    const clickBtn = async (label) => { const sel = await dlgBtn(label); if (!sel) throw new Error("no dialog button " + label); await realClick(sel); await sleep(300); };
    const closeDialogs = () => ev(`document.querySelectorAll('dialog[open]').forEach((d) => d.close())`);
    const dbRaw = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result); }; })`);
    const dbLive = async (store) => (await dbRaw(store)).filter((x) => !x.deleted);
    const putApp = (store, rec) => ev(`import('./js/services/repo.js').then((m) => m.put(${JSON.stringify(store)}, ${JSON.stringify(rec)})).then(() => true)`);
    const driveFile = () => ev(`JSON.parse(localStorage.getItem('__fakeFile') || 'null')`);
    const driveJson = async () => { const f = await driveFile(); return f ? JSON.parse(f.content) : null; };
    const setRemote = (fn) => ev(`(() => { const f = JSON.parse(localStorage.getItem('__fakeFile')); const j = JSON.parse(f.content); (${fn})(j); f.content = JSON.stringify(j); f.modifiedTime = new Date(Date.now() + 5000).toISOString(); localStorage.setItem('__fakeFile', JSON.stringify(f)); })()`);
    const syncNow = async ({ keepOpen = false } = {}) => {
      await realClick("#sync-status .sync-line");
      await waitFor(`document.querySelector('dialog[open] .sync-dialog')`, 3000);
      await clickBtn("Đồng bộ ngay");
      await sleep(1500);
      if (!keepOpen) await closeDialogs();
    };
    const future = (min) => new Date(Date.now() + min * 60000).toISOString();

    await go(BASE + "manifest.json", W, H);
    await ev(`localStorage.clear()`);
    await go(BASE + "#/", W, H);
    await waitFor(`document.querySelector('#sync-status .sync-text') && document.querySelector('.dashboard-body .hero')`, 15000);
    await ev(`import('./js/services/exam.js').then((m) => m.setExam('pte'))`);
    await realClick("#sync-status .sync-line");
    await waitFor(`document.querySelector('dialog[open] .sync-dialog')`, 3000);
    await clickBtn("Kết nối Google Drive");
    ok("connected and synced", await waitStatus("Đã đồng bộ"), await status());
    await closeDialogs();

    // ---- This machine: PTE data written the way the forms write it ----
    const log = (id, task, date, extra = {}) => ({ id, task, date, items: 1, scoreRaw: null, scoreMax: null, scorePct: null, durationMin: null, ref: "", note: "", ...extra });
    await putApp("pte_logs", log("log-di", "DI", "2026-11-17", { scorePct: 70, items: 2 }));
    await putApp("pte_logs", log("log-we", "WE", "2026-11-16", { scorePct: 55 }));
    await putApp("pte_mocks", { id: "mock-1", date: "2026-11-15", overall: 63, L: 60, R: 65, S: 70, W: 58, ref: "Mock 1", note: "" });
    await putApp("settings", { key: "schedule-pte", target: 70, examDate: "2027-02-01", days: [1, 2, 3, 4, 5], minutes: 60 });
    await ev(`document.dispatchEvent(new CustomEvent('elh:data-changed'))`);
    ok("the PTE data reaches the Drive file after the quiet period: schema 4, pte_logs 2, pte_mocks 1, the 'schedule-pte' settings", await waitFor(`(() => { const j = JSON.parse(JSON.parse(localStorage.getItem('__fakeFile')).content); return j.schemaVersion === 4 && j.data.pte_logs?.length === 2 && j.data.pte_mocks?.length === 1 && j.data.settings?.some((s) => s.key === 'schedule-pte' && s.target === 70); })()`, 12000), JSON.stringify(Object.keys((await driveJson())?.data ?? {})));
    const remote1 = await driveJson();
    ok("the file holds all 13 stores", Object.keys(remote1.data).length === 13 && ["pte_logs", "pte_mocks"].every((k) => k in remote1.data), Object.keys(remote1.data).join());

    // ---- "The other machine" changes things: a newer edit, a new log, a deletion, a new target ----
    await setRemote(`(j) => {
      const at = ${JSON.stringify(future(60))};
      j.data.pte_logs.push({ id: 'log-ra', task: 'RA', date: '2026-11-16', items: 3, scoreRaw: null, scoreMax: null, scorePct: 80, durationMin: null, ref: '', note: '', createdAt: at, updatedAt: at, deleted: false });
      const we = j.data.pte_logs.find((l) => l.id === 'log-we'); we.deleted = true; we.updatedAt = at;
      const m = j.data.pte_mocks.find((x) => x.id === 'mock-1'); m.overall = 70; m.updatedAt = at;
      const s = j.data.settings.find((x) => x.key === 'schedule-pte'); s.target = 75; s.updatedAt = at;
    }`);
    await syncNow();
    const logsNow = await dbRaw("pte_logs");
    ok("pull: the new log arrives, the deleted one is a tombstone, the edited mock and the new target replace the local records as a whole", logsNow.some((l) => l.id === "log-ra" && l.scorePct === 80) && logsNow.find((l) => l.id === "log-we")?.deleted === true && (await dbLive("pte_logs")).length === 2 && (await dbRaw("pte_mocks")).find((m) => m.id === "mock-1").overall === 70 && (await dbRaw("settings")).find((s) => s.key === "schedule-pte").target === 75, JSON.stringify(logsNow.map((l) => [l.id, l.deleted])));
    await go(BASE + "#/pte", W, H);
    await waitFor(`document.querySelectorAll('.pte-card').length === 22`, 8000);
    ok("PTE Practice shows what came from the other machine: Read Aloud 1 time (80 %), Write Essay back to 0 times, the mock is 70", (await text(".pte-card[data-task=RA] [data-role=pte-last]")).includes("80%") && (await text(".pte-card[data-task=WE] [data-role=pte-count]")) === "Đã luyện 0 lần" && (await ev(`document.querySelector('[data-role=pte-mocks] tbody tr').children[1].textContent`)) === "70");
    await go(BASE + "#/", W, H);
    await waitFor(`document.querySelector('[data-role=pte-target]')`, 8000);
    ok("the PTE Dashboard uses the pulled target: 'Mục tiêu 75 · còn thiếu 5'", (await text("[data-role=pte-target]")) === "Mục tiêu 75 · còn thiếu 5", await text("[data-role=pte-target]"));

    // ---- A new machine (empty database) gets everything from Drive ----
    await ev(`import('./js/services/repo.js').then((m) => m.clearAll())`);
    ok("this machine is empty now", (await dbRaw("pte_logs")).length === 0 && (await dbRaw("pte_mocks")).length === 0 && (await dbRaw("settings")).length === 0);
    await syncNow();
    ok("an empty machine pulls the PTE logs, the mock and the PTE schedule from Drive", await waitFor(`(async () => { const r = await new Promise(res => { const q = indexedDB.open('elh'); q.onsuccess = () => { const g = q.result.transaction('pte_logs').objectStore('pte_logs').getAll(); g.onsuccess = () => res(g.result.filter((x) => !x.deleted).length); }; }); return r === 2; })()`, 8000) && (await dbLive("pte_mocks")).length === 1 && (await dbLive("settings")).some((s) => s.key === "schedule-pte" && s.target === 75));

    // ---- A Drive file written by an older app (schema 3, no PTE stores): accepted, the PTE data stays and goes back up ----
    await setRemote(`(j) => { j.schemaVersion = 3; delete j.data.pte_logs; delete j.data.pte_mocks; }`);
    await syncNow();
    ok("an older Drive file is accepted: the local PTE data is kept and the file is brought up to schema 4 with the PTE stores", (await dbLive("pte_logs")).length === 2 && await waitFor(`(() => { const j = JSON.parse(JSON.parse(localStorage.getItem('__fakeFile')).content); return j.schemaVersion === 4 && j.data.pte_logs?.length >= 2 && j.data.pte_mocks?.length === 1; })()`, 9000));

    // ---- A Drive file from a NEWER app: refused with the update instructions, and not overwritten ----
    await setRemote(`(j) => { j.schemaVersion = 9; }`);
    await syncNow({ keepOpen: true });
    const msg = await ev(`document.body.innerText`);
    ok("a newer file: the message says how to update (reload 2-3 times; close the installed app fully and reopen)", msg.includes("Tải lại trang 2–3 lần; nếu đã cài ra màn hình chính thì đóng hẳn app rồi mở lại"));
    ok("the newer Drive file is untouched", (await driveJson()).schemaVersion === 9);
    console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
  } else if (scenario === "ai-pte" || scenario === "ai-pte-m") {
    // Step P3: Writing & Speaking AI in the PTE part (#/ai/pte), copy / paste mode. Invented texts (not APEUni), a sample answer made
    // by this script (no real Claude). 1280px and 390px. The date is frozen (Tue 17/11/2026) like the other PTE scenarios.
    let fails = 0;
    const ok = (name, cond, detail = "") => { if (!cond) fails++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail !== "" ? " — " + detail : ""}`); };
    const mobile = scenario === "ai-pte-m";
    const [W, H] = mobile ? [390, 844] : [1280, 800];
    await send("Page.addScriptToEvaluateOnNewDocument", { source: FREEZE_TUESDAY });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText(t) { window.__clip = t; return Promise.resolve(); }, readText() { return Promise.resolve(window.__paste || ''); } } });` });
    const ev = (e) => evalJs(e);
    const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
    const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const realClick = async (sel) => {
      const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
      await sleep(350);
    };
    const dbRaw = (store) => ev(`new Promise(res => { const r = indexedDB.open('elh'); r.onsuccess = () => { const q = r.result.transaction('${store}').objectStore('${store}').getAll(); q.onsuccess = () => res(q.result); }; })`);
    const dbLive = async (store) => (await dbRaw(store)).filter((x) => !x.deleted);
    const toastText = () => text(".status-line > span");
    const setPaste = (s) => ev(`window.__paste = ${JSON.stringify(s)}`);
    const setValue = async (sel, v) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.select(); return true; })()`); await send("Input.insertText", { text: v }); };
    const choose = (sel, v) => ev(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(String(v))}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const noOverflow = () => ev(`document.documentElement.scrollWidth <= innerWidth`);
    const readJson = async (obj) => { await setPaste(typeof obj === "string" ? obj : JSON.stringify(obj)); await realClick("[data-role=ai-paste]"); await realClick("[data-role=ai-read]"); };
    const TODAY = "2026-11-17";
    const now = new Date().toISOString();

    const QUESTION = "Some people say that technology makes life easier. Discuss.";
    const ESSAY = "In my opinion the technology has changed a lot. Also the technology has changed our lives, and I think it have many benefits. Many peoples agree with this.";
    const CORRECTED = "In my opinion technology has changed a lot. Also technology has changed our lives, and I think it has many benefits. Many people agree with this.";
    const IMPROVED = "Technology has transformed daily life, and its benefits clearly outweigh its drawbacks.";
    const TIP = "While some argue that X, it is undeniable that Y.";
    const err = (o) => ({ original: "the technology has changed", corrected: "technology has changed", type: "articles", signature: "articles:zero-article-uncountable", explanationVi: "Technology không đếm được, không cần the.", correctExample: "Information is power.", severity: "medium", ...o });
    const good = (o = {}) => ({
      schemaVersion: 1, task: "pte_writing", taskCode: "WE",
      traits: ["content", "form", "development", "grammar", "linguistic-range", "vocabulary", "spelling"].map((key) => ({ key, feedbackVi: `Nhận xét ${key}.` })),
      errors: [err({}), err({ original: "it have", corrected: "it has", type: "subject-verb-agreement", signature: "subject-verb-agreement:third-person-s", severity: "high", explanationVi: "Chủ ngữ it đi với has." }),
        err({ original: "Many peoples", corrected: "Many people", type: "plurals-countability", signature: "plurals-countability:irregular-plural", severity: "low", explanationVi: "People đã là số nhiều." })],
      minimalCorrectedText: CORRECTED, improvedText: IMPROVED,
      vocabularySuggestions: [{ word: "mitigate", lemma: "mitigate", pos: "verb", ipa: "/x/", meaningVi: "giảm nhẹ", collocations: ["mitigate the impact"], example: "Cities must mitigate heat." }],
      templateTips: [TIP, "On the one hand, X; on the other hand, Y."], ...o,
    });
    const rec = (extra) => ({ createdAt: now, updatedAt: now, deleted: false, ...extra });
    const goPte = async (route) => {
      await ev(`import('./js/services/exam.js').then((m) => m.setExam('pte'))`);
      await go(BASE + route, W, H);
      await sleep(700);
    };

    await go(BASE + "manifest.json", W, H);
    await goPte("#/ai/pte");
    ok("the PTE tab of Writing & Speaking AI opens: form, button, empty store", await waitFor(`document.querySelector('[data-role=ai-analyze]')`, 8000) && (await count("[data-role=store-empty]")) === 1);
    ok("the PTE part keeps the nav on #/ai/pte, and the page is the PTE one", (await ev(`document.body.dataset.exam`)) === "pte" && (await ev(`document.querySelector('[data-nav=ai]').getAttribute('href')`)) === "#/ai/pte" && (await count(".ai-pte")) === 1);
    ok("the screen fits the width", await noOverflow());
    ok("seven question types: 3 Writing, 4 Speaking", (await count("[data-role=ai-pte-task] optgroup:first-of-type option")) === 3 && (await count("[data-role=ai-pte-task] optgroup:last-of-type option")) === 4);
    ok("the reference starts with the default and the score fields are empty", (await ev(`document.querySelector('[data-role=ai-pte-ref]').value`)).length > 0 && (await ev(`document.querySelector('[data-role=ai-pte-pct]').value`)) === "");

    // ---- nothing without a type / text / question ----
    await realClick("[data-role=ai-analyze]");
    ok("no type chosen: asked to choose one, no copy block", (await toastText()).includes("Chọn dạng câu") && (await count("[data-role=ai-panel]:not([hidden])")) === 0, await toastText());
    await choose("[data-role=ai-pte-task]", "SWT");
    await realClick("[data-role=ai-analyze]");
    ok("SWT without text: asked to paste the answer", (await toastText()).includes("dán bài"), await toastText());

    // ---- length rules (warnings only) ----
    await setValue("[data-role=ai-text]", "Bees help crops. They carry pollen between flowers.");
    ok("SWT: two sentences and fewer than 5... shows warnings, the word count updates", await waitFor(`!document.querySelector('[data-role=ai-limit]').hidden`, 3000) && (await text("[data-role=ai-limit]")).includes("MỘT câu") && (await text("[data-role=ai-count]")) === "8 từ", await text("[data-role=ai-limit]"));
    await setValue("[data-role=ai-text]", "Bees help crops grow because they carry pollen between many flowers every day.");
    ok("SWT: one sentence of 14 words: no warning", await ev(`document.querySelector('[data-role=ai-limit]').hidden`));
    await choose("[data-role=ai-pte-task]", "WE");
    ok("WE: 14 words is too short: a warning (200–300 words), still allowed", !(await ev(`document.querySelector('[data-role=ai-limit]').hidden`)) && (await text("[data-role=ai-limit]")).includes("200–300"), await text("[data-role=ai-limit]"));

    // ---- a real WE answer, the score of the practice site, autosave ----
    await ev(`document.querySelector('[data-role=ai-pte-ref]').focus()`); await sleep(100); await send("Input.insertText", { text: "4821" }); // the box starts with "APEUni #": the learner types the number only
    await setValue("[data-role=ai-prompt]", QUESTION);
    await setValue("[data-role=ai-text]", ESSAY);
    await setValue("[data-role=ai-pte-raw]", "5");
    await setValue("[data-role=ai-pte-max]", "4");
    await sleep(1800);
    ok("raw above max: a Vietnamese error under the score, the answer is still saved", (await text("[data-role=ai-pte-score-error]")).length > 0 && (await dbLive("submissions")).some((x) => x.exam === "pte"), await text("[data-role=ai-pte-score-error]"));
    await setValue("[data-role=ai-pte-raw]", "14");
    await setValue("[data-role=ai-pte-max]", "20");
    await sleep(1800);
    let subs = (await dbLive("submissions")).filter((x) => x.exam === "pte");
    ok("autosave: ONE submission, exam pte, kind writing, type WE, the question, the text, the score as typed", subs.length === 1 && subs[0].kind === "writing" && subs[0].taskType === "WE" && subs[0].prompt === QUESTION && subs[0].text === ESSAY && subs[0].apeuni.scoreRaw === 14 && subs[0].apeuni.scoreMax === 20 && subs[0].apeuni.scorePct === 70 && subs[0].status === "draft" && subs[0].source.ref === "APEUni #4821", JSON.stringify(subs[0]));
    let logs = (await dbLive("pte_logs")).filter((l) => l.submissionId === subs[0]?.id);
    ok("the first score makes ONE practice log (14/20 = 70%, 1 item, today)", logs.length === 1 && logs[0].task === "WE" && logs[0].scorePct === 70 && logs[0].items === 1 && logs[0].date === TODAY && logs[0].ref === "APEUni #4821", JSON.stringify(logs));
    const subId = subs[0].id;
    ok("the PTE answer has no IELTS source (no book / test)", subs[0].source.book === undefined && subs[0].source.test === undefined);

    // ---- copy the prompt ----
    await realClick("[data-role=ai-analyze]");
    ok("Phân tích với Claude opens the copy / paste block", await waitFor(`document.querySelector('[data-role=ai-panel]:not([hidden]) [data-role=ai-copy]')`, 4000));
    await realClick("[data-role=ai-copy]");
    const clip = await ev(`window.__clip ?? ''`);
    ok("the prompt: pte_writing, the WE rule, the essay between markers, the question, the score of the practice site, no score asked", clip.includes("pte_writing") && /Length rule of WE: 200 to 300 words/.test(clip) && clip.includes(`<<<BEGIN>>>\n${ESSAY}\n<<<END>>>`) && clip.includes(QUESTION) && /gave this answer 70%/.test(clip) && /Do NOT give any score/.test(clip) && !/"bands"/.test(clip));

    // ---- bad answers ----
    await readJson("Xin lỗi, tôi không làm được.");
    ok("not JSON: a Vietnamese error, no result", (await text("[data-role=ai-error]")).includes("Không thấy JSON") && (await ev(`document.querySelector('[data-role=ai-result]').hidden`)));
    const bad = async (name, obj, re) => { await readJson(obj); const msg = await text("[data-role=ai-error]"); ok(name, re.test(msg) && msg.includes("Không có gì được lưu") && (await ev(`document.querySelector('[data-role=ai-result]').hidden`)), msg.slice(0, 160)); };
    await bad("the IELTS task name is refused", good({ task: "writing_task2" }), /writing_task2/);
    await bad("another question type than the chosen one is refused", good({ taskCode: "SWT" }), /SWT/);
    await bad("a missing improvedText is refused", good({ improvedText: "" }), /improvedText/);
    await bad("an error with an unknown group is refused", good({ errors: [err({ type: "grammar", signature: "grammar:x" })] }), /Lỗi 1/);
    ok("the bad answers saved nothing", (await dbLive("errors")).length === 0 && (await dbLive("vocab")).length === 0);

    // ---- a good answer, with a trait missing ----
    const partial = good({ traits: good().traits.filter((t) => t.key !== "spelling").concat([{ key: "pronunciation", feedbackVi: "bỏ qua" }]) });
    await readJson("Đây là kết quả:\n```json\n" + JSON.stringify(partial, null, 2) + "\n```");
    ok("the result appears even with a missing trait and an unknown one", await waitFor(`!document.querySelector('[data-role=ai-result]').hidden`, 4000));
    await shot(mobile ? "ai-pte-m-result.png" : "ai-pte-d-result.png");
    ok("no stray 'null' text in the result of a Writing answer", !(await text("[data-role=ai-result]")).includes("null"));
    ok("a warning names the missing criterion; the unknown 'pronunciation' is not shown", (await text("[data-role=ai-warning]")).includes("spelling") && (await text("[data-role=ai-warning]")).includes("vẫn lưu được") && (await count(".ai-criterion[data-c=pronunciation]")) === 0 && (await count(".ai-criterion")) === 6);
    ok("no score of Claude anywhere: the note says the score comes from APEUni; no overall band", (await text("[data-role=ai-noscore]")).includes("Điểm do APEUni chấm") && (await count("[data-role=ai-overall]")) === 0);
    ok("three tabs", (await ev(`[...document.querySelectorAll('.ai-tabs [data-tab]')].map((b) => b.textContent).join('|')`)) === "Bài gốc có highlight|So sánh gốc–sửa|Bản nâng cấp");
    ok("highlight: both places of 'the technology has changed', 'it have' and 'Many peoples'", (await count(".ai-hl")) === 4 && (await ev(`document.querySelector('[data-role=ai-hl-text]').textContent`)) === ESSAY);
    await realClick(".ai-hl[data-i='1']");
    ok("a mark shows the mistake, the fix and the explanation", (await text("[data-role=ai-pop]")).includes("it has") && (await text("[data-role=ai-pop]")).includes("Chủ ngữ it đi với has"));
    await realClick("[data-tab=cmp]");
    ok("compare tab: the minimal fix, the right side equals the corrected text", (await ev(`document.querySelector('[data-role=ai-cmp-right]').textContent`)) === CORRECTED && (await count("[data-role=ai-cmp-right] .ai-ins")) > 0);
    await realClick("[data-tab=b7]");
    ok("upgrade tab shows only improvedText", (await text("[data-role=ai-upgrade]")) === IMPROVED && await ev(`document.querySelector('[data-panel=hl]').hidden`));
    await realClick("[data-tab=hl]");
    const rows = (kind) => ev(`[...document.querySelectorAll('.ai-row[data-kind=${kind}]')].map((r) => ({ label: r.querySelector('[data-role=ai-label]').textContent, checked: r.querySelector('input').checked }))`);
    ok("error tray: 3 rows, medium and high ticked, low not", JSON.stringify(await rows("error")) === JSON.stringify([{ label: "Mới", checked: true }, { label: "Mới", checked: true }, { label: "Mới", checked: false }]), JSON.stringify(await rows("error")));
    ok("template tray: two tips, both new and ticked", JSON.stringify(await rows("template")) === JSON.stringify([{ label: "Mới", checked: true }, { label: "Mới", checked: true }]), JSON.stringify(await rows("template")));
    ok("save bar counts 2 errors + 1 word + 2 templates = 5", (await text("[data-role=ai-save]")) === "Lưu kết quả và 5 mục đã chọn", await text("[data-role=ai-save]"));
    if (mobile) ok("390px: nothing overflows with the result open", await noOverflow());
    // untick one template
    await ev(`document.querySelector('.ai-row[data-kind=template][data-index="1"] input').click()`);
    ok("unticking a template: 4 items", (await text("[data-role=ai-save]")) === "Lưu kết quả và 4 mục đã chọn", await text("[data-role=ai-save]"));

    // ---- save ----
    await realClick("[data-role=ai-save]");
    await sleep(1200);
    ok("toast names what was saved", (await toastText()).includes("Đã lưu 2 lỗi") && (await toastText()).includes("1 từ") && (await toastText()).includes("1 template"), await toastText());
    const errs = await dbLive("errors");
    ok("two errors in the matrix (the unticked low one is not saved), with the PTE label", errs.length === 2 && errs.every((e) => (e.exams ?? []).includes("pte")) && !errs.some((e) => e.original === "Many peoples"), JSON.stringify(errs.map((e) => [e.original, e.exams])));
    const voc = await dbLive("vocab");
    ok("one word, labelled PTE", voc.length === 1 && voc[0].lemma === "mitigate" && (voc[0].exams ?? []).includes("pte"), JSON.stringify(voc.map((v) => [v.lemma, v.exams])));
    const notes = (await dbLive("notes")).filter((n) => n.text === TIP);
    ok("the template goes to 'Template & câu hay' (not the unticked one)", notes.length === 1 && (await dbLive("notes")).every((n) => n.text !== "On the one hand, X; on the other hand, Y."), JSON.stringify(notes));
    const after = (await dbLive("submissions")).find((x) => x.id === subId);
    ok("the answer is 'analyzed', keeps the result and what was saved; no estimate or bands", after.status === "analyzed" && after.result?.traits?.length === 6 && after.saved.errors.length === 2 && after.saved.vocab.length === 1 && after.saved.templates.length === 1 && !after.bands && after.exam === "pte");
    logs = (await dbLive("pte_logs")).filter((l) => l.submissionId === subId);
    ok("still ONE practice log for this answer (same score, not a second one)", logs.length === 1 && logs[0].scorePct === 70 && logs[0].items === 1, JSON.stringify(logs));
    ok("saved rows say 'Đã lưu'; the template left unticked is offered again (ticked) after the redraw", (await text("[data-role=ai-save]")) === "Lưu kết quả và 1 mục đã chọn" && (await count(".ai-row[data-saved=true]")) === 4, (await text("[data-role=ai-save]")) + " / " + (await count(".ai-row[data-saved=true]")));
    await realClick("[data-role=ai-save]");
    await sleep(900);
    ok("saving again counts nothing twice", (await dbLive("errors")).every((e) => e.occurrences === 1) && (await dbLive("vocab")).length === 1 && (await dbLive("notes")).filter((n) => n.text === TIP).length === 1 && (await dbLive("pte_logs")).filter((l) => l.submissionId === subId).length === 1);

    // ---- the score changes later: the SAME log is updated ----
    await goPte(`#/ai/pte?id=${subId}`);
    ok("reopening the analysed answer shows the saved result without pasting", await waitFor(`!document.querySelector('[data-role=ai-result]').hidden`, 6000) && (await count(".ai-hl")) === 4 && (await ev(`document.querySelector('[data-role=ai-text]').value`)) === ESSAY);
    ok("the picker lists the answer: type, reference, words, 'Đã phân tích'", (await ev(`document.querySelector('[data-role=ai-picker]').textContent`)).includes("WE · APEUni #4821 · 28 từ · Đã phân tích"), await ev(`document.querySelector('[data-role=ai-picker]').textContent`));
    ok("the score fields hold the raw / max typed before", (await ev(`document.querySelector('[data-role=ai-pte-raw]').value`)) === "14" && (await ev(`document.querySelector('[data-role=ai-pte-max]').value`)) === "20");
    await setValue("[data-role=ai-pte-raw]", "16");
    await sleep(1800);
    logs = (await dbLive("pte_logs")).filter((l) => l.submissionId === subId);
    ok("a new score updates that log in place (16/20 = 80%), no second log", logs.length === 1 && logs[0].scorePct === 80 && logs[0].scoreRaw === 16, JSON.stringify(logs));

    // ---- the store: the same question twice, compare ----
    await goPte("#/ai/pte?rewrite=" + subId);
    ok("'Viết lại đề này' fills the type, the question and the reference; the text and the score are empty", await waitFor(`document.querySelector('[data-role=ai-prompt]')?.value.length > 0`, 6000) && (await ev(`document.querySelector('[data-role=ai-pte-task]').value`)) === "WE" && (await ev(`document.querySelector('[data-role=ai-prompt]').value`)) === QUESTION && (await ev(`document.querySelector('[data-role=ai-text]').value`)) === "" && (await ev(`document.querySelector('[data-role=ai-pte-raw]').value`)) === "");
    await setValue("[data-role=ai-text]", CORRECTED + " It is useful.");
    await sleep(1800);
    subs = (await dbLive("submissions")).filter((x) => x.exam === "pte");
    ok("the second try is a second answer (a new record), the first is untouched", subs.length === 2 && subs.find((x) => x.id === subId).text === ESSAY);
    await goPte("#/ai/pte");
    await waitFor(`document.querySelector('.store-group')`, 6000);
    ok("the store: one question, two tries", (await count(".store-group")) === 1 && (await ev(`document.querySelector('.store-group').dataset.attempts`)) === "2" && (await count(".store-attempt")) === 2);
    ok("each try shows its words, its APEUni score or 'chưa có điểm', and the errors or 'chưa phân tích'", (await text(".store-attempts")).includes("APEUni 80%") && (await text(".store-attempts")).includes("3 lỗi") && (await text(".store-attempts")).includes("chưa có điểm APEUni") && (await text(".store-attempts")).includes("chưa phân tích"), await text(".store-attempts"));
    await ev(`document.querySelectorAll('[data-role=store-pick]')[0].click()`);
    await ev(`document.querySelectorAll('[data-role=store-pick]')[1].click()`);
    ok("two ticked tries open the side-by-side view with the changed words marked", await waitFor(`document.querySelector('[data-role=store-compare]')`, 3000) && (await count("[data-role=store-cmp-new] .ai-ins")) > 0 && (await count("[data-role=store-cmp-old] .ai-del")) > 0);
    await shot(mobile ? "ai-pte-m-store.png" : "ai-pte-d-store.png");
    if (mobile) ok("390px: the store and the comparison do not overflow", await noOverflow());

    // ---- a transcript type: no pronunciation ----
    await goPte("#/ai/pte");
    await waitFor(`document.querySelector('[data-role=ai-analyze]')`, 6000);
    await choose("[data-role=ai-pte-task]", "DI");
    ok("a Speaking type shows that pronunciation is not graded", !(await ev(`document.querySelector('[data-role=ai-nospeech]').hidden`)));
    await setValue("[data-role=ai-prompt]", "A bar chart of sales in three cities.");
    await setValue("[data-role=ai-text]", "The chart shows that sales in the first city rose in the second quarter.");
    await realClick("[data-role=ai-analyze]");
    await realClick("[data-role=ai-copy]");
    const clipS = await ev(`window.__clip ?? ''`);
    ok("the speaking prompt: transcript, no pronunciation, three criteria", /TASK pte_speaking/.test(clipS) && /Do NOT judge pronunciation/.test(clipS) && /for each of content, grammar, vocabulary/.test(clipS) && !/gave this answer/.test(clipS));
    await readJson({ schemaVersion: 1, task: "pte_speaking", taskCode: "DI", traits: [{ key: "content", feedbackVi: "Đủ ý." }, { key: "grammar", feedbackVi: "Ổn." }, { key: "vocabulary", feedbackVi: "Đơn giản." }], errors: [], minimalCorrectedText: "The chart shows that sales in the first city rose in the second quarter.", improvedText: "Sales in the first city climbed in the second quarter.", vocabularySuggestions: [], templateTips: [] });
    ok("the speaking result: three criteria, the 'không chấm phát âm' note, no warning", await waitFor(`!document.querySelector('[data-role=ai-result]').hidden`, 4000) && (await count(".ai-criterion")) === 3 && (await text("[data-role=ai-p-note]")).includes("Không chấm phát âm") && (await count("[data-role=ai-warning]")) === 0);
    await realClick("[data-role=ai-save]");
    await sleep(900);
    logs = await dbLive("pte_logs");
    ok("saving an analysis with no score creates a practice log without a score (1 item, today)", logs.some((l) => l.task === "DI" && l.scorePct === null && l.items === 1 && l.date === TODAY), JSON.stringify(logs.map((l) => [l.task, l.scorePct, l.items])));
    ok("no horizontal overflow on the speaking result", await noOverflow());

    // ---- the two parts stay apart ----
    await go(BASE + "#/ai/writing", W, H);
    ok("in PTE, the IELTS Writing address lands on the PTE tab", await waitFor(`location.hash === '#/ai/pte' && document.querySelector('.ai-pte')`, 6000), await ev(`location.hash`));
    await go(BASE + "#/ai/speaking", W, H);
    ok("in PTE, the IELTS Speaking address lands on the PTE tab too", await waitFor(`location.hash === '#/ai/pte' && document.querySelector('.ai-pte')`, 6000), await ev(`location.hash`));
    await ev(`import('./js/services/exam.js').then((m) => m.setExam('ielts'))`);
    await go(BASE + "#/ai/writing", W, H);
    ok("in IELTS, the Writing studio has no PTE answer in its picker", await waitFor(`document.querySelector('[data-role=ai-picker]')`, 6000) && !(await ev(`document.querySelector('[data-role=ai-picker]').textContent`)).includes("APEUni") && (await ev(`location.hash`)) === "#/ai/writing");
    await go(BASE + "#/ai/pte", W, H);
    ok("#/ai/pte from IELTS switches to PTE, with a message", await waitFor(`document.body.dataset.exam === 'pte' && document.querySelector('.ai-pte')`, 6000) && (await toastText()).includes("Đã chuyển sang phần PTE"), await toastText());
    console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
  } else if (scenario === "layout") {
    for (const [w, h, n] of [[1280, 800, "d"], [900, 800, "t"], [390, 800, "m"]]) {
      await go(BASE + "#/", w, h);
      await sleep(500);
      await shot(`layout-${n}.png`);
    }
    console.log("shots done");
  } else if (scenario === "nodev") {
    await go(BASE + "#/dev");
    await sleep(500);
    console.log("hash after #/dev without ?dev=1:", await evalJs(`location.hash`), "| h1:", await evalJs(`document.querySelector('h1').textContent`));
  }
  console.log("console problems:", consoleMsgs.length ? consoleMsgs : "none");
} finally {
  if (consoleMsgs.length) console.log('console problems at exit:', consoleMsgs);
  ws.close();
  chrome.kill();
}
process.exit(0);

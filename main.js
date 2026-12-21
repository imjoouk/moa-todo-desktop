// M:OA 할 일 — 회사 PC(Windows)에 띄워 두는 작은 창.
// 화면은 m-oa.vercel.app 의 할 일을 그대로 띄운다(화면 수정은 앱 업데이트 없이 바로 반영).
// 이 껍데기가 하는 일: 창 · 항상 위 · 트레이 · 단축키 · 기본 브라우저 로그인 넘겨받기 · 업데이트(창 아래 막대에서 한 번 누르면 설치).
const { app, BrowserWindow, Tray, Menu, ipcMain, shell, globalShortcut, nativeImage, screen, dialog, net } = require("electron");
const { autoUpdater } = require("electron-updater");
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// 저장 폴더 — 이름에 ':' 가 있으면 Windows 에서 폴더를 못 만들어 앱이 뜨지 않는다(1.0.1 문제). 고정된 영문 폴더를 쓴다
app.setName("MOA 할 일");
app.setPath("userData", path.join(app.getPath("appData"), "moa-todo-desktop"));

// 시작하다 막히면 조용히 꺼지지 않게 기록하고 알린다
function logError(e) {
  try { fs.mkdirSync(app.getPath("userData"), { recursive: true }); fs.appendFileSync(path.join(app.getPath("userData"), "error.log"), `[${new Date().toISOString()}] ${(e && e.stack) || e}\n`); } catch {}
}
process.on("uncaughtException", e => {
  logError(e);
  try { dialog.showErrorBox("MOA 할 일", `문제가 생겼어요.\n${(e && e.message) || e}`); } catch {}
});

const ORIGIN = "https://m-oa.vercel.app";
const HOME = `${ORIGIN}/?app=todo`;
const CLIENT_ID = "moa-desktop";
const SHORTCUT = "Control+Alt+T";
const AUTH_KEY = "pobi-auth"; // M:OA 화면의 Supabase 세션 저장 이름(lib/supabase.js)

let win = null, tray = null, quitting = false;
let update = { state: "idle" };

/* ── 설정(창 위치 · 항상 위) ── */
const SETTINGS = () => path.join(app.getPath("userData"), "settings.json");
function readSettings() { try { return JSON.parse(fs.readFileSync(SETTINGS(), "utf8")); } catch { return {}; } }
function saveSettings(patch) { try { fs.writeFileSync(SETTINGS(), JSON.stringify({ ...readSettings(), ...patch })); } catch {} }

function deskState() { return { onTop: !!(win && win.isAlwaysOnTop()), update }; }
function sendState() { if (win && !win.isDestroyed()) win.webContents.send("desk:state", deskState()); }

/* ── 창 ── */
function boundsOk(b) {
  if (!b || typeof b.x !== "number") return false;
  return screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return b.x < a.x + a.width - 40 && b.x + b.width > a.x + 40 && b.y >= a.y - 10 && b.y < a.y + a.height - 40;
  });
}
function createWindow() {
  const s = readSettings();
  const b = boundsOk(s.bounds) ? s.bounds : { width: 400, height: 720 };
  win = new BrowserWindow({
    ...b, minWidth: 320, minHeight: 420,
    title: "M:OA 할 일",
    icon: path.join(__dirname, "build", "icon.png"),
    alwaysOnTop: !!s.onTop,
    autoHideMenuBar: true,
    backgroundColor: "#ffffff",
    // 퀵메모처럼 — Windows 테두리 · 창 버튼 없이, 제목 줄과 '—' 'X' 는 화면(M:OA)이 그린다
    frame: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.setMenuBarVisibility(false);
  win.loadURL(HOME);
  win.once("ready-to-show", () => win.show());
  // 할 일 화면 밖(로그인 · 오류 화면)에도 끌 수 있는 맨 위 줄과 '—' 'X' 를 붙인다. 할 일 화면은 자기 제목 줄을 그리고 이것을 지운다
  win.webContents.on("dom-ready", () => {
    win.webContents.executeJavaScript(`(() => { if (document.getElementById("dk-drag") || document.querySelector(".dk-title")) return;
      const d = document.createElement("div"); d.id = "dk-drag";
      d.style.cssText = "position:fixed;left:0;right:0;top:0;height:32px;-webkit-app-region:drag;z-index:59;display:flex;justify-content:flex-end;align-items:center;padding-right:4px";
      const b = (t, f) => { const x = document.createElement("button"); x.textContent = t; x.onclick = f;
        x.style.cssText = "-webkit-app-region:no-drag;width:32px;height:26px;border:0;background:transparent;color:#888;font:14px system-ui;cursor:pointer"; d.appendChild(x); };
      if (window.moaDesk) { b("\u2014", () => window.moaDesk.minimize()); b("\u2715", () => window.moaDesk.close()); }
      document.documentElement.appendChild(d); })()`).catch(() => {});
  });
  // 인터넷이 끊겼거나 막혔을 때 빈 창 대신 안내와 다시 시도
  win.webContents.on("did-fail-load", (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return; // -3 = 다른 주소로 넘어가며 취소됨
    logError(`load ${url} ${code} ${desc}`);
    const html = `<!doctype html><meta charset="utf-8"><body style="font-family:system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#111"><div style="text-align:center"><h3 style="font-weight:500">M:OA 에 연결하지 못했어요</h3><p style="color:#666;font-size:13px">${String(desc).replace(/[<>&]/g, "")} (${code})</p><p><a href="${HOME}" style="color:#312dfb">다시 시도</a></p></div>`;
    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });

  // M:OA 밖 주소는 기본 브라우저로
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(ORIGIN)) { e.preventDefault(); shell.openExternal(url); }
  });
  const keep = () => { if (win && !win.isMinimized() && !win.isMaximized()) saveSettings({ bounds: win.getBounds() }); };
  win.on("resize", keep);
  win.on("move", keep);
  // 닫기 = 트레이로 숨기기(끄려면 트레이 메뉴의 '끝내기')
  win.on("close", e => { if (!quitting) { e.preventDefault(); win.hide(); } });
}
function showWindow() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
function toggleWindow() { if (!win) return; if (win.isVisible() && win.isFocused()) win.hide(); else showWindow(); }
function setOnTop(on) {
  if (!win) return;
  win.setAlwaysOnTop(!!on, "floating");
  saveSettings({ onTop: !!on });
  refreshTray();
  sendState();
}

/* ── 컴퓨터 켜면 실행(Windows 시작 프로그램) ── */
// 설치판에서만 등록한다(개발 실행 때 electron.exe 가 등록되지 않게). 처음 한 번만 켜 두고, 뒤로는 트레이 체크로 바꾼다
// 작업 관리자 · Windows 설정에서 끈 것은 존중한다 — 매번 다시 켜지 않는다
function autoStartOn() {
  if (!app.isPackaged) return false;
  try {
    const s = app.getLoginItemSettings();
    return !!s.openAtLogin && !(s.launchItems || []).some(i => i.enabled === false);
  } catch { return false; }
}
function setAutoStart(on) {
  if (!app.isPackaged) return;
  try { app.setLoginItemSettings({ openAtLogin: !!on, enabled: !!on }); } catch (e) { logError(e); }
  saveSettings({ autoStart: !!on });
  refreshTray();
}
function setupAutoStart() {
  if (!app.isPackaged) return;
  if (readSettings().autoStart === undefined) setAutoStart(true);
}

/* ── 트레이 ── */
function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "열기", click: showWindow },
    { label: "항상 위", type: "checkbox", checked: !!(win && win.isAlwaysOnTop()), click: m => setOnTop(m.checked) },
    { label: "컴퓨터 켜면 실행", type: "checkbox", checked: autoStartOn(), enabled: app.isPackaged, click: m => setAutoStart(m.checked) },
    { type: "separator" },
    { label: `판 ${app.getVersion()}`, enabled: false },
    { label: "새 판 확인", click: () => checkUpdate() },
    { type: "separator" },
    { label: "끝내기", click: () => { quitting = true; app.quit(); } },
  ]));
}
function createTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, "build", "tray.png")).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip(`M:OA 할 일 (${SHORTCUT.replace("Control", "Ctrl")})`);
  tray.on("click", toggleWindow);
  refreshTray();
}

/* ── 로그인: 기본 브라우저에서 확인 → 내 컴퓨터 주소로 일회용 코드 → 세션을 받아 창에 넣기 ── */
const b64u = buf => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
let loginServer = null;
function page(title, body) {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#111"><div style="text-align:center"><h2 style="font-weight:500">${title}</h2><p style="color:#666">${body}</p></div>`;
}
async function login() {
  if (loginServer) { try { loginServer.close(); } catch {} loginServer = null; }
  const verifier = b64u(crypto.randomBytes(32));
  const challenge = b64u(crypto.createHash("sha256").update(verifier).digest());
  const state = b64u(crypto.randomBytes(16));
  const server = http.createServer();
  loginServer = server;
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const redirect = `http://127.0.0.1:${server.address().port}/callback`;
  const timer = setTimeout(() => { try { server.close(); } catch {} }, 10 * 60 * 1000);

  server.on("request", async (req, res) => {
    const u = new URL(req.url, redirect);
    if (u.pathname !== "/callback") { res.writeHead(404); res.end(); return; }
    const code = u.searchParams.get("code");
    if (u.searchParams.get("state") !== state || !code) {
      const why = u.searchParams.get("error") ? `취소됨(${u.searchParams.get("error")})` : "요청이 맞지 않아요(state)";
      logError(`login callback: ${why}`);
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      res.end(page("연결하지 못했어요", `앱에서 다시 로그인해 주세요.<br><small>${why.replace(/[<>&]/g, "")}</small>`));
      return;
    }
    try {
      // Chromium 네트워크(net.fetch)로 보낸다 — 회사 프록시 · 보안 인증서를 브라우저처럼 따른다(Node fetch 는 막힐 수 있음)
      const r = await net.fetch(`${ORIGIN}/api/desk/token`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: redirect }),
      });
      const s = await r.json().catch(() => ({}));
      if (!r.ok || !s.access_token) throw new Error(`서버 응답 ${r.status} ${s.error || ""}`.trim());
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(page("연결됐어요", "이 창은 닫아도 돼요. M:OA 할 일 앱으로 돌아가세요."));
      // 세션을 M:OA 화면 저장소에 넣고 다시 읽기
      await win.loadURL(`${ORIGIN}/api/version`);
      await win.webContents.executeJavaScript(`localStorage.setItem(${JSON.stringify(AUTH_KEY)}, ${JSON.stringify(JSON.stringify(s))}); true`);
      await win.loadURL(HOME);
      showWindow();
    } catch (e) {
      logError(e);
      const why = String((e && e.message) || e).replace(/[<>&]/g, "").slice(0, 160);
      res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
      res.end(page("연결하지 못했어요", `앱에서 다시 로그인해 주세요.<br><small>${why}</small>`));
    } finally {
      clearTimeout(timer);
      setTimeout(() => { try { server.close(); } catch {} }, 500);
      if (loginServer === server) loginServer = null;
    }
  });

  const q = new URLSearchParams({
    response_type: "code", client_id: CLIENT_ID, redirect_uri: redirect, state,
    code_challenge: challenge, code_challenge_method: "S256", scope: "todo",
  });
  shell.openExternal(`${ORIGIN}/api/mcp/authorize?${q}`);
}

/* ── 업데이트: 새 판은 알아서 받아 두고, 창 아래 막대의 '지금 업데이트'를 누르면 설치하고 다시 켠다 ── */
function setUpdate(u) { update = u; sendState(); }
function checkUpdate() {
  if (!app.isPackaged) { setUpdate({ state: "none" }); return; }
  autoUpdater.checkForUpdates().catch(() => setUpdate({ state: "error" }));
}
function setupUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("checking-for-update", () => setUpdate({ state: "checking" }));
  autoUpdater.on("update-not-available", () => setUpdate({ state: "none" }));
  autoUpdater.on("update-available", i => setUpdate({ state: "available", version: i.version }));
  autoUpdater.on("download-progress", p => setUpdate({ state: "downloading", version: update.version, percent: p.percent }));
  autoUpdater.on("update-downloaded", i => setUpdate({ state: "ready", version: i.version }));
  autoUpdater.on("error", () => setUpdate({ state: "error" }));
  checkUpdate();
  setInterval(checkUpdate, 60 * 60 * 1000);
}

/* ── IPC (preload 의 window.moaDesk) ── */
ipcMain.on("desk:version", e => { e.returnValue = app.getVersion(); });
ipcMain.handle("desk:state", () => deskState());
ipcMain.handle("desk:on-top", (_e, on) => { setOnTop(on); return deskState(); });
ipcMain.handle("desk:check", () => { checkUpdate(); return deskState(); });
ipcMain.handle("desk:install", () => {
  if (update.state !== "ready") return false;
  quitting = true;
  // 설치 진행 창을 보여 주고(조용히 깔면 꺼진 것처럼 보임), 끝나면 다시 켠다
  setImmediate(() => autoUpdater.quitAndInstall(false, true));
  return true;
});
ipcMain.handle("desk:login", () => { login(); return true; });
// 창 바탕을 화면 테마에 맞춤(창을 늘릴 때 비치는 색)
ipcMain.handle("desk:theme", (_e, c) => {
  const ok = v => typeof v === "string" && /^#[0-9a-f]{3,8}$|^rgb/i.test(v.trim());
  if (!win || !c || !ok(c.bg)) return false;
  try { win.setBackgroundColor(c.bg.trim()); } catch {}
  return true;
});
ipcMain.handle("desk:minimize", () => { if (win) win.minimize(); return true; });
ipcMain.handle("desk:close", () => { if (win) win.hide(); return true; }); // 닫기 = 트레이로 숨기기

/* ── 시작 ── */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.setAppUserModelId("com.imjoouk.moatodo");
  app.whenReady().then(() => {
    createWindow();
    try { setupAutoStart(); } catch (e) { logError(e); }
    try { createTray(); } catch (e) { logError(e); }
    try { globalShortcut.register(SHORTCUT, toggleWindow); } catch (e) { logError(e); }
    try { setupUpdater(); } catch (e) { logError(e); }
  }).catch(e => { logError(e); dialog.showErrorBox("MOA 할 일", String((e && e.message) || e)); });
  app.on("before-quit", () => { quitting = true; });
  app.on("will-quit", () => globalShortcut.unregisterAll());
  app.on("window-all-closed", () => {}); // 트레이에 남는다
}

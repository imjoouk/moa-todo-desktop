// M:OA 화면(m-oa.vercel.app)에만 window.moaDesk 를 건넨다 — 항상 위 · 업데이트 · 로그인
const { contextBridge, ipcRenderer } = require("electron");

const ORIGIN = "https://m-oa.vercel.app";
if (location.origin === ORIGIN) {
  contextBridge.exposeInMainWorld("moaDesk", {
    version: ipcRenderer.sendSync("desk:version"),
    overlay: true,
    frameless: true,
    minimize: () => ipcRenderer.invoke("desk:minimize"),
    close: () => ipcRenderer.invoke("desk:close"),
    setTheme: c => ipcRenderer.invoke("desk:theme", c),
    getState: () => ipcRenderer.invoke("desk:state"),
    onState: cb => {
      const fn = (_e, st) => cb(st);
      ipcRenderer.on("desk:state", fn);
      return () => ipcRenderer.removeListener("desk:state", fn);
    },
    setOnTop: on => ipcRenderer.invoke("desk:on-top", !!on),
    checkUpdate: () => ipcRenderer.invoke("desk:check"),
    installUpdate: () => ipcRenderer.invoke("desk:install"),
    login: () => ipcRenderer.invoke("desk:login"),
  });
}

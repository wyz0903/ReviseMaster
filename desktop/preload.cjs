const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("reviseMaster", {
  invoke: (action, data) => ipcRenderer.invoke("rm:action", { action, data }),
  checkUpdate: () =>
    ipcRenderer.invoke("rm:action", { action: "update:check", data: {} }),
  downloadUpdate: (data = {}) =>
    ipcRenderer.invoke("rm:action", { action: "update:download", data }),
  openReleasePage: (url) =>
    ipcRenderer.invoke("rm:action", {
      action: "update:openRelease",
      data: { url },
    }),
  getTheme: () =>
    ipcRenderer.invoke("rm:action", { action: "theme:get", data: {} }),
  setTheme: (preference) =>
    ipcRenderer.invoke("rm:action", {
      action: "theme:set",
      data: { preference },
    }),
  subscribe: (callback) => {
    const handler = (_, state) => callback(state);
    ipcRenderer.on("rm:state", handler);
    return () => ipcRenderer.removeListener("rm:state", handler);
  },
  onClosing: (callback) => {
    const handler = async (_event, ticket) => {
      let saved = false;
      try {
        saved = (await callback()) === true;
      } finally {
        ipcRenderer.send("rm:flushed", ticket, saved);
      }
    };
    ipcRenderer.on("rm:closing", handler);
    return () => ipcRenderer.removeListener("rm:closing", handler);
  },
});

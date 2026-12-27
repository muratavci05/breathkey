import { contextBridge, ipcRenderer } from "electron";
import type { BreathKeyBridge, BreathKeyConfig } from "../app/bridge.ts";

const api: BreathKeyBridge = {
  getConfig: () => ipcRenderer.invoke("bk:getConfig") as Promise<BreathKeyConfig>,
  saveConfig: (patch) => ipcRenderer.invoke("bk:saveConfig", patch) as Promise<void>,
  translate: (text, from, to) => ipcRenderer.invoke("bk:translate", text, from, to) as Promise<string | null>,
  warmSpeech: (from, to, gender) => ipcRenderer.invoke("bk:warmSpeech", from, to, gender) as Promise<void>,
  prepareSpeech: (text, lang, gender) => ipcRenderer.invoke("bk:prepareSpeech", text, lang, gender) as Promise<boolean>,
  speak: (text, lang, gender) => ipcRenderer.invoke("bk:speak", text, lang, gender) as Promise<boolean>,
  voiceInfo: (lang, gender) => ipcRenderer.invoke("bk:voiceInfo", lang, gender) as Promise<{ name: string | null; exact: boolean }>,
  stopSpeaking: () => ipcRenderer.invoke("bk:stopSpeaking") as Promise<void>,
  requestCamera: () => ipcRenderer.invoke("bk:requestCamera") as Promise<boolean>,
  releaseCamera: () => ipcRenderer.invoke("bk:releaseCamera") as Promise<void>,
  eraseLocalData: () => ipcRenderer.invoke("bk:eraseLocalData") as Promise<void>,
  saveRecording: (name, json) => ipcRenderer.invoke("bk:saveRecording", name, json) as Promise<string | null>,
};

contextBridge.exposeInMainWorld("breathkey", api);

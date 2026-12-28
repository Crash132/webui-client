import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { AppBridge } from '../shared/types'

function listen<T>(channel: string) {
  return (handler: (value: T) => void): (() => void) => {
    const wrapped = (_event: IpcRendererEvent, value: T): void => handler(value)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.off(channel, wrapped)
  }
}

const bridge: AppBridge = {
  state: () => ipcRenderer.invoke('state'),
  connect: (url) => ipcRenderer.invoke('connect', url),
  trustCertificate: (host, fingerprint) => ipcRenderer.invoke('trust-certificate', host, fingerprint),
  signIn: (credentials) => ipcRenderer.invoke('sign-in', credentials),
  verifyCode: (code, recovery) => ipcRenderer.invoke('verify-code', code, recovery),
  browserSignIn: () => ipcRenderer.invoke('browser-sign-in'),
  cancelBrowserSignIn: () => ipcRenderer.invoke('cancel-browser-sign-in'),
  signOut: () => ipcRenderer.invoke('sign-out'),
  request: (method, path, body) => ipcRenderer.invoke('request', method, path, body),
  upload: (name, type, bytes) => ipcRenderer.invoke('upload', name, type, bytes),
  dataUrl: (path) => ipcRenderer.invoke('data-url', path),
  startChat: (id, body) => ipcRenderer.send('chat-start', id, body),
  stopChat: (id) => ipcRenderer.send('chat-stop', id),
  answerLive: (ack, value) => ipcRenderer.send('live-answer', ack, value),
  setSettings: (patch) => ipcRenderer.invoke('set-settings', patch),
  saveText: (name, text) => ipcRenderer.invoke('save-text', name, text),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  notify: (title, body) => ipcRenderer.send('notify', title, body),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  installUpdate: () => ipcRenderer.send('install-update'),
  onUpdates: listen('updates'),
  onChat: listen('chat'),
  onLive: listen('live'),
  onSignedOut: listen('signed-out'),
  onCommand: listen('command')
}

contextBridge.exposeInMainWorld('app', bridge)

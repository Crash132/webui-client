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
  upload: (name, type, bytes, read) => ipcRenderer.invoke('upload', name, type, bytes, read),
  dataUrl: (path) => ipcRenderer.invoke('data-url', path),
  startChat: (id, body) => ipcRenderer.send('chat-start', id, body),
  stopChat: (id) => ipcRenderer.send('chat-stop', id),
  answerLive: (ack, value) => ipcRenderer.send('live-answer', ack, value),
  declineLive: (ack) => ipcRenderer.send('live-decline', ack),
  setSettings: (patch) => ipcRenderer.invoke('set-settings', patch),
  captureScreen: () => ipcRenderer.invoke('capture-screen'),
  sizeQuick: (height) => ipcRenderer.send('quick-size', height),
  hideQuick: () => ipcRenderer.send('quick-hide'),
  handOver: (chat) => ipcRenderer.send('quick-hand-over', chat),
  onHandOver: listen('hand-over'),
  onSettings: listen('settings'),
  saveText: (name, text) => ipcRenderer.invoke('save-text', name, text),
  pointAtImage: (address, name) => ipcRenderer.send('point-at-image', address, name),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  openArtifact: (key, id, look) => ipcRenderer.invoke('artifact-open', key, id, look),
  placeArtifact: (place) => ipcRenderer.send('artifact-place', place),
  pictureArtifact: () => ipcRenderer.invoke('artifact-picture'),
  tellArtifact: (key, page, message) => ipcRenderer.send('artifact-tell', key, page, message),
  chooseSites: (key, sites, choice) => ipcRenderer.invoke('artifact-sites', key, sites, choice),
  printArtifact: (key) => ipcRenderer.invoke('artifact-print', key),
  saveArtifact: (key, title) => ipcRenderer.invoke('artifact-save', key, title),
  closeArtifact: () => ipcRenderer.send('artifact-close'),
  onArtifact: listen('artifact'),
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

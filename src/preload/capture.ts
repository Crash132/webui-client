import { contextBridge, ipcRenderer } from 'electron'
import type { CaptureBridge } from '../shared/capture'

const bridge: CaptureBridge = {
  shot: () => ipcRenderer.invoke('capture-shot'),
  ready: () => ipcRenderer.send('capture-ready'),
  choose: (area) => ipcRenderer.send('capture-choose', area)
}

contextBridge.exposeInMainWorld('capture', bridge)

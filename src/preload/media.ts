import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('remoteMediaHost', {
  init: () => ipcRenderer.invoke('remote-media:host', 'init'),
  approve: () => ipcRenderer.invoke('remote-media:host', 'approve'),
  stop: () => ipcRenderer.invoke('remote-media:host', 'stop'),
  offer: (sdp: string) => ipcRenderer.invoke('remote-media:host', 'offer', sdp),
  live: () => ipcRenderer.invoke('remote-media:host', 'live'),
  error: (message: string) => ipcRenderer.invoke('remote-media:host', 'error', message),
  onAnswer: (listener: (sdp: string) => void) => ipcRenderer.on('remote-media:answer', (_event, sdp: string) => listener(sdp))
})

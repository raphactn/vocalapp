import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Bridge } from '@shared/types'

const bridge: Bridge = {
  invoke: async (channel, ...args) => {
    try {
      return await ipcRenderer.invoke(channel, ...args)
    } catch (error) {
      // Remove o prefixo técnico que o Electron acrescenta à mensagem.
      throw new Error((error as Error).message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, ''))
    }
  },
  on: (event, listener) => {
    const handler = (_e: unknown, payload: any): void => listener(payload)
    ipcRenderer.on(event, handler)
    return () => void ipcRenderer.removeListener(event, handler)
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
  platform: process.platform
}
contextBridge.exposeInMainWorld('bridge', bridge)

// MessagePorts não atravessam o contextBridge; seguem por window.postMessage.
ipcRenderer.on('recording:port', (e, id: string) => {
  window.postMessage({ type: 'recording:port', id }, window.location.origin, e.ports)
})

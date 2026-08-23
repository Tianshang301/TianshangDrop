import './styles/style.css'
import { FileEngine } from './core/file/FileEngine'
import { RtcEngine } from './core/rtc/RtcEngine'
import { createResumeStore } from './core/file/resumeStore'
import { ConnectionService } from './domain/connection/ConnectionService'
import { TextService } from './domain/text/TextService'
import { TransferService } from './domain/transfer/TransferService'
import { fetchClientConfig, fetchLanAddress } from './data/api/apiClient'
import { SignalingClient } from './data/signaling/SignalingClient'
import { createConnectScreen } from './ui/screens/connectScreen'
import { createTextPanel } from './ui/screens/textPanel'
import { createTransferScreen } from './ui/screens/transferScreen'
import { createInitialState, createStore } from './state/store'

async function bootstrap(): Promise<void> {
  const [clientConfig, lanAddress] = await Promise.all([fetchClientConfig(), fetchLanAddress()])

  const store = createStore(createInitialState(lanAddress))
  const signaling = new SignalingClient()
  const rtc = new RtcEngine(clientConfig.iceServers)
  const resumeStore = createResumeStore()
  const transfers = new TransferService({ store, rtc, fileEngine: new FileEngine(), resumeStore })
  const texts = new TextService({ store, rtc })
  const connection = new ConnectionService({ store, signaling, rtc, transfers, texts })

  createTransferScreen({ store, transfers })
  createTextPanel({ store, texts })
  createConnectScreen({ store, connection })

  registerServiceWorker()

  // 页面卸载时释放资源
  window.addEventListener('beforeunload', () => {
    connection.leave()
    transfers.dispose()
  })
}

/** 仅生产模式注册 Service Worker（PWA 离线缓存） */
function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('Service Worker 注册失败:', err)
    })
  })
}

bootstrap().catch((err) => {
  console.error('应用启动失败:', err)
})

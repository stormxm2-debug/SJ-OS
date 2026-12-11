import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import { resetDemoDataOnce } from './services/system/resetDemoData'
import { startAppUpdateWatcher } from './services/system/appUpdate'
import { startNoBrowserAutofill } from './services/system/noBrowserAutofill'

// Clear seeded practice data once, before first render, so a real employee starts clean.
resetDemoDataOnce()

// Web/PWA: reload once when a newer deploy is detected (no-op in dev/Electron).
startAppUpdateWatcher()

// 브라우저가 저장해 둔 엉뚱한 이름·전화번호 추천이 입력칸에 뜨지 않게 한다.
startNoBrowserAutofill()

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)

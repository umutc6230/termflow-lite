import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import '@xterm/xterm/css/xterm.css'
import './styles/app.css' // app.css diğer stilleri de import eder

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary name="TermFlow" root>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)

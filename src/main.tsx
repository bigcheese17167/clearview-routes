import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AuthProvider } from './lib/auth'
import PublicInvoice from './pages/PublicInvoice'

// Customers open their invoice at /i/<token> without signing in.
const invoiceToken = /^\/i\/([A-Za-z0-9_-]{22})\/?$/.exec(window.location.pathname)?.[1]

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {invoiceToken ? <PublicInvoice token={invoiceToken} /> : (
      <AuthProvider>
        <App />
      </AuthProvider>
    )}
  </StrictMode>,
)

if ('serviceWorker' in navigator && import.meta.env.PROD && !invoiceToken) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}))
}

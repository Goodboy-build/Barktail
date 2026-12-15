import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import './styles.css'

import { TooltipProvider } from '@/components/ui/tooltip'

import { App } from './barktail-app'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider>
      <App />
    </TooltipProvider>
  </StrictMode>,
)

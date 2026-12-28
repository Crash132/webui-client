import 'katex/dist/katex.min.css'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { start } from './lib/store'
import './styles.css'

createRoot(document.getElementById('root')!).render(<App />)
void start()

import 'katex/dist/katex.min.css'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Quick } from './components/Quick'
import { start } from './lib/store'
import './styles.css'

/** Which window this is; see src/main/quick.ts. */
const quick = location.hash === '#quick'
createRoot(document.getElementById('root')!).render(quick ? <Quick /> : <App />)
void start(quick)

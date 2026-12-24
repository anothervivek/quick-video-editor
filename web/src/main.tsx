import './lib/platform'; // first: the styles depend on the class it sets
import './css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './lib/ai';

createRoot(document.getElementById('root')!).render(<App />);

// window.__qveDebug, for automated checks and the console.
import('./debug').catch(() => {});

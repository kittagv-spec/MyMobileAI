import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

// Register Service Worker for offline Android/iOS PWA support
try {
  registerSW({immediate: true});
} catch {
  // Ignore SW registration failures in restricted frames
}

createRoot(document.getElementById('root')!).render(<App />);

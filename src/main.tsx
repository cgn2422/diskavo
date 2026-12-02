import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { HudOverlay } from './components/HudOverlay';
import { RadialPicker } from './components/RadialPicker';
import { OverlayPanel } from './components/OverlayPanel';
// Fontlar pakete gömülüdür (çevrimdışı, CSP 'self'); yalnız Latin + Latin Ext (Türkçe) alt kümeleri.
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-ext-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-ext-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-sans/latin-ext-600.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-ext-400.css';
import './index.css';
import { applyStoredTheme } from './theme';
import { I18nProvider } from './i18n';

applyStoredTheme();

const isHud = typeof window !== 'undefined' && window.location.hash === '#hud';
const isRadial = typeof window !== 'undefined' && window.location.hash.startsWith('#radial');
const isOverlay = typeof window !== 'undefined' && window.location.hash === '#overlay';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <I18nProvider>
      {isHud ? <HudOverlay /> : isRadial ? <RadialPicker /> : isOverlay ? <OverlayPanel /> : <App />}
    </I18nProvider>
  </React.StrictMode>,
);

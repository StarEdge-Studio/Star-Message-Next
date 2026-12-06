// Fonts are bundled, not fetched: `connect-src`/`font-src` in the CSP allow only
// 'self', and a page whose whole point is that its code is the code you were
// given should not be pulling anything from a third party at runtime.
import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/noto-sans-sc';
import '@fontsource-variable/plus-jakarta-sans';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.js';
import './styles.css';

const container = document.getElementById('root');
if (!container) throw new Error('root element missing');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

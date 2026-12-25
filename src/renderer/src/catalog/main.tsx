/// <reference types="vite/client" />
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/tokens.css';
import '../styles/layout.css';
import '../components/modals/modals.css';
import './catalog.css';
import { CatalogApp } from './CatalogApp';
import { installCatalogMockBridge } from './mock-bridge';

installCatalogMockBridge();

const rootEl = document.getElementById('root');
if (rootEl === null) {
  throw new Error('WorldPass UI Catalog failed to mount: #root element not found.');
}

createRoot(rootEl).render(
  <StrictMode>
    <CatalogApp />
  </StrictMode>,
);

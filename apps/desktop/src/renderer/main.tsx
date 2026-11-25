import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

if (location.hash === '#map-export') {
  void import('./views/MapExport.ts').then((m) => m.runMapExport());
} else {
  createRoot(document.getElementById('root')!).render(<App />);
}

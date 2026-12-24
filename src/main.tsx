import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {initWebVitalsObserver, markPerf} from './utils/performance';

markPerf('app_init');
initWebVitalsObserver();

createRoot(document.getElementById('root')!).render(<App />);

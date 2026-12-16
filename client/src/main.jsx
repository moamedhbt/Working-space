import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import TvKiosk from './components/TvKiosk';
import './index.css';

// /tv = écran TV autonome (sans menu ni souris) ; tout le reste = application normale.
const isTvRoute = window.location.pathname.replace(/\/+$/, '') === '/tv';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {isTvRoute ? <TvKiosk /> : <App />}
  </React.StrictMode>
);

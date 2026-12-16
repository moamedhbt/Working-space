import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Tv, KeyRound, RefreshCw } from 'lucide-react';
import TvView from './TvView';
import { setAuthToken, getAuthToken } from '../api';

/* Page /tv : écran TV autonome (aucun menu, aucune souris).
   - La 1re fois : on tape le code à 8 chiffres généré par le directeur (une seule fois).
   - Ensuite : la TV se reconnecte toute seule pendant 90 jours, et s'affiche plein écran.
   - Si la session expire : retour à l'écran « code ».
   La session TV est stockée à part (localStorage atelier_tv_token) : elle ne se mêle pas au compte du poste. */
const TV_TOKEN_KEY = 'atelier_tv_token';

function readTvToken() {
  try { return window.localStorage.getItem(TV_TOKEN_KEY) || ''; } catch { return ''; }
}
function writeTvToken(token) {
  try { if (token) window.localStorage.setItem(TV_TOKEN_KEY, token); else window.localStorage.removeItem(TV_TOKEN_KEY); } catch {}
}

export default function TvKiosk() {
  const [token, setToken] = useState(readTvToken);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(!!readTvToken());
  const inputRef = useRef(null);

  // Quand la page /tv s'ouvre, la session TV devient la session active de l'API.
  useEffect(() => {
    if (token) setAuthToken(token);
  }, [token]);

  // Vérifie la session TV au démarrage (et que le rôle tv est bien actif).
  useEffect(() => {
    if (!token) { setChecking(false); return; }
    let alive = true;
    fetch('/api/tv/board', { headers: { Authorization: `Bearer ${token}` } })
      .then(res => {
        if (!alive) return;
        if (res.status === 401) { writeTvToken(''); setToken(''); setAuthToken(''); setError('Session TV expirée. Demandez un nouveau code au directeur.'); }
        else setChecking(false);
      })
      .catch(() => { if (alive) setChecking(false); }); // pas de réseau : on réessaie via TvView
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Formatage automatique du code pendant la saisie (4 chiffres + espace + 4 chiffres).
  function onCodeChange(value) {
    const digits = value.replace(/\D/g, '').slice(0, 8);
    setCode(digits.length > 4 ? `${digits.slice(0, 4)} ${digits.slice(4)}` : digits);
    setError('');
  }

  async function submit(e) {
    e?.preventDefault?.();
    const raw = code.replace(/\D/g, '');
    if (raw.length !== 8 || loading) return;
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/tv/pairing/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: raw }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Code TV invalide ou expiré.');
      writeTvToken(data.token); setAuthToken(data.token); setToken(data.token); setChecking(false);
    } catch (err) {
      setError(err?.message || 'Connexion impossible. Vérifiez le réseau puis réessayez.');
      setCode('');
      inputRef.current?.focus();
    } finally { setLoading(false); }
  }

  const sessionLost = useCallback(() => {
    writeTvToken(''); setAuthToken(''); setToken(''); setChecking(false);
    setError('Session TV expirée. Demandez un nouveau code au directeur.');
  }, []);

  if (checking) {
    return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#071018', color: '#9fb7c2', fontFamily: 'Inter, sans-serif', fontSize: 14 }}>
      Connexion de l’écran TV…
    </div>;
  }

  if (!token) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#071018', color: '#edf7fa', fontFamily: 'Inter, sans-serif', padding: 24 }}>
        <form onSubmit={submit} style={{ width: 'min(560px, 92vw)', textAlign: 'center' }}>
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}>
            <div style={{ width: 72, height: 72, display: 'grid', placeItems: 'center', borderRadius: 18, background: 'linear-gradient(140deg,#164552,#0e2835)', border: '1px solid #266577', color: '#5fe4eb' }}>
              <Tv size={34} />
            </div>
          </div>
          <div style={{ fontSize: 13, letterSpacing: '.22em', color: '#62cbd0', fontWeight: 800 }}>ATELIER MANAGER · ÉCRAN TV</div>
          <h1 style={{ fontSize: 'clamp(26px, 4vw, 40px)', margin: '10px 0 6px', fontWeight: 750 }}>Connexion de l’écran</h1>
          <p style={{ color: '#9fb7c2', fontSize: 'clamp(14px, 1.6vw, 17px)', margin: '0 0 26px', lineHeight: 1.5 }}>
            Demandez un code à 8 chiffres au directeur<br />et tapez-le ci-dessous avec la télécommande. <b>Une seule fois.</b>
          </p>
          <div style={{ position: 'relative' }}>
            <KeyRound size={26} style={{ position: 'absolute', left: 20, top: '50%', transform: 'translateY(-50%)', color: '#62cbd0' }} />
            <input
              ref={inputRef}
              autoFocus
              inputMode="numeric"
              pattern="[0-9 ]*"
              autoComplete="one-time-code"
              value={code}
              onChange={e => onCodeChange(e.target.value)}
              placeholder="0000 0000"
              aria-label="Code TV à 8 chiffres"
              style={{ width: '100%', padding: '20px 20px 20px 60px', fontSize: 'clamp(30px, 5vw, 48px)', letterSpacing: '.18em', textAlign: 'center', borderRadius: 16, border: '2px solid #294756', background: '#0b1b25', color: '#f6fcff', fontVariantNumeric: 'tabular-nums', outline: 'none', boxSizing: 'border-box' }}
            />
          </div>
          {error && <div role="alert" style={{ marginTop: 14, padding: '12px 16px', borderRadius: 12, background: '#53351b', border: '1px solid #9a6436', color: '#ffcf9b', fontSize: 15, fontWeight: 650 }}>{error}</div>}
          <button type="submit" disabled={code.replace(/\D/g, '').length !== 8 || loading}
            style={{ marginTop: 22, width: '100%', padding: '18px 20px', fontSize: 'clamp(18px, 2.4vw, 24px)', fontWeight: 750, borderRadius: 14, border: 'none', cursor: 'pointer', background: code.replace(/\D/g, '').length === 8 ? '#0f8ea3' : '#16303c', color: code.replace(/\D/g, '').length === 8 ? '#fff' : '#6f8b98' }}>
            {loading ? 'Connexion…' : 'Afficher l’atelier'}
          </button>
          <p style={{ color: '#5f7b89', fontSize: 13, marginTop: 20 }}>
            <RefreshCw size={12} style={{ verticalAlign: '-1px', marginRight: 6 }} />
            Ensuite l’écran se connecte tout seul et se met en plein écran automatiquement.
          </p>
        </form>
      </div>
    );
  }

  return <TvView kiosk onSessionLost={sessionLost} />;
}

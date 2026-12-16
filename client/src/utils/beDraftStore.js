// Brouillon du Studio 3D (Bureau d'études) conservé SUR LE POSTE (localStorage),
// par compte utilisateur. Rien n'est envoyé au serveur tant que l'utilisateur
// ne clique pas sur « Enregistrer ». Le brouillon survit au changement de panneau,
// au rafraîchissement de la page et à la fermeture du navigateur.

const PREFIX = 'atelier_be_draft_v1:';
const EVENT_NAME = 'atelier-be-draft';

function keyFor(userId) {
  return PREFIX + (userId || 'anon');
}

let sourceSeq = 0;
export function newDraftSourceId() {
  sourceSeq += 1;
  return `s${Date.now()}_${sourceSeq}`;
}

export function readDraft(userId) {
  try {
    const raw = window.localStorage.getItem(keyFor(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

// owner = identifiant de l'écran qui écrit (permet de distinguer ses propres écritures
// de celles d'un écran précédent, par exemple quand l'IA répond après un changement de panneau).
export function writeDraft(userId, draft, owner = '') {
  try {
    if (draft) window.localStorage.setItem(keyFor(userId), JSON.stringify({ ...draft, userId: userId || 'anon', owner }));
    else window.localStorage.removeItem(keyFor(userId));
  } catch {
    // stockage plein ou désactivé : le brouillon reste en mémoire au moins
  }
  try {
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { userId: userId || 'anon', owner } }));
  } catch {}
}

export function clearDraft(userId, owner = '') {
  writeDraft(userId, null, owner);
}

export function onDraftChange(handler) {
  const fn = e => handler(e.detail || {});
  window.addEventListener(EVENT_NAME, fn);
  return () => window.removeEventListener(EVENT_NAME, fn);
}

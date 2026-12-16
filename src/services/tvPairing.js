// Appairage d'un écran TV : le directeur génère un code court à usage unique,
// la TV l'échange une seule fois contre une session de longue durée (rôle « tv »).
// Évite de taper un mot de passe à la télécommande et de laisser traîner un mot de passe sur la TV.
const crypto = require('crypto');
const { queryOne, queryAll, runSql, logAudit, hashPassword } = require('../db/database');
const { signToken } = require('../middleware/auth');

const TV_USER_ID = 'tv_ecran';
const CODE_TTL_MS = 10 * 60 * 1000;       // un code exprime après 10 minutes
const TV_SESSION_DAYS = 90;               // session TV : 90 jours (rouverte automatiquement ensuite)
const MAX_ATTEMPTS = 8;                   // essais infructueux avant blocage définitif du code

const sha256 = v => crypto.createHash('sha256').update(String(v)).digest('hex');
// Le code est comparé sans espaces (« 4821 9357 » et « 48219357 » sont le même code).
const normalizeCode = v => String(v || '').replace(/\s+/g, '');

// Code lisible à la télécommande : 8 chiffres groupés par 4 (ex. « 4821 9357 »).
function generateCode() {
  const n = crypto.randomInt(0, 100000000).toString().padStart(8, '0');
  return `${n.slice(0, 4)} ${n.slice(4)}`;
}

// Récupère (ou créé une seule fois) le compte d'affichage « Écran TV ».
async function ensureTvAccount() {
  let user = await queryOne('SELECT id, nom, username, role, actif FROM users WHERE id = ?', [TV_USER_ID]);
  if (user) return user;
  const randomPassword = crypto.randomBytes(24).toString('hex'); // jamais communiqué : connexion impossible par mot de passe
  await runSql(
    'INSERT INTO users (id, nom, username, passwordhash, "role", actif) VALUES (?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING',
    [TV_USER_ID, 'Écran TV', 'tv', hashPassword(randomPassword), 'tv', 1]
  );
  user = await queryOne('SELECT id, nom, username, role, actif FROM users WHERE id = ?', [TV_USER_ID]);
  return user;
}

// Nettoie les vieux codes expirés/consommés (garde la table petite).
async function cleanupPairingCodes() {
  await runSql('DELETE FROM tv_pairing_codes WHERE expiresat < ? OR (usedat IS NOT NULL AND usedat < ?)', [Date.now() - CODE_TTL_MS, Date.now() - 24 * 3600 * 1000]).catch(() => {});
}

// Nouveau code (réservé au directeur). Un seul code actif à la fois : les précédents sont révoqués.
async function createPairingCode(director) {
  await ensureTvAccount();
  await cleanupPairingCodes();
  await runSql('DELETE FROM tv_pairing_codes WHERE usedat IS NULL', []);
  const code = generateCode();
  const now = Date.now();
  await runSql(
    'INSERT INTO tv_pairing_codes (codehash, createdbyid, createdbynom, createdat, expiresat, attempts) VALUES (?,?,?,?,?,0)',
    [sha256(normalizeCode(code)), director.id, director.nom, now, now + CODE_TTL_MS]
  );
  await logAudit(director, 'CODE TV GÉNÉRÉ', 'Nouveau code d’appairage de l’écran TV (valable 10 minutes).');
  const active = await tvSessionInfo();
  return { code, expiresAt: now + CODE_TTL_MS, active };
}

async function tvSessionInfo() {
  const row = await queryOne('SELECT MAX(lastloginat) AS last FROM tv_sessions');
  return row?.last ? { lastLoginAt: Number(row.last) } : null;
}

async function pairingStatus() {
  const row = await queryOne('SELECT expiresat, attempts FROM tv_pairing_codes WHERE usedat IS NULL ORDER BY createdat DESC LIMIT 1');
  return {
    pending: !!row && Number(row.expiresat) > Date.now() && Number(row.attempts) < MAX_ATTEMPTS,
    expiresAt: row ? Number(row.expiresat) : 0,
    tv: await tvSessionInfo()
  };
}

// La TV échange le code contre une session longue. Réponse identique code faux ou expiré
// (pas d'indice exploitable), blocage définitif après plusieurs essais.
async function exchangeCode(rawCode) {
  const codeHash = sha256(normalizeCode(rawCode));
  const row = await queryOne('SELECT * FROM tv_pairing_codes WHERE codehash = ?', [codeHash]);
  const now = Date.now();
  if (!row || row.usedat !== null || Number(row.expiresat) < now || Number(row.attempts) >= MAX_ATTEMPTS) {
    // Compte l'essai sur le code actif, s'il existe, pour limiter le bourrage.
    const active = await queryOne('SELECT codehash, attempts FROM tv_pairing_codes WHERE usedat IS NULL ORDER BY createdat DESC LIMIT 1');
    if (active && Number(active.attempts) < MAX_ATTEMPTS) {
      const attempts = Number(active.attempts) + 1;
      await runSql('UPDATE tv_pairing_codes SET attempts = ? WHERE codehash = ?', [attempts, active.codehash]);
      if (attempts >= MAX_ATTEMPTS) await runSql('DELETE FROM tv_pairing_codes WHERE codehash = ?', [active.codehash]);
    }
    return { ok: false, error: 'Code TV invalide ou expiré. Demandez un nouveau code au directeur.' };
  }
  await runSql('UPDATE tv_pairing_codes SET usedat = ? WHERE codehash = ?', [now, codeHash]);
  const tv = await ensureTvAccount();
  if (!tv || !tv.actif) return { ok: false, error: 'Compte Écran TV désactivé. Réactivez-le dans Comptes & Audit.' };
  const token = signToken({ id: tv.id, nom: tv.nom, username: tv.username, role: 'tv', iat: now, exp: now + TV_SESSION_DAYS * 86400000 });
  const sessionId = 'tvs_' + crypto.randomBytes(12).toString('hex');
  await runSql('INSERT INTO tv_sessions (id, createdat, lastloginat) VALUES (?,?,?)', [sessionId, now, now]);
  await logAudit({ id: tv.id, nom: 'Écran TV', role: 'tv' }, 'TV APPAIRÉE', 'Session TV ouverte par code d’appairage (90 jours).');
  return { ok: true, token, user: { id: tv.id, nom: tv.nom, username: tv.username, role: 'tv' } };
}

// Fin de session TV : la TV prévient le serveur (touche retour de la télécommande), et le directeur peut aussi déconnecter toutes les TV.
async function revokeAllTvSessions(director) {
  const now = Date.now();
  await runSql('DELETE FROM tv_pairing_codes', []);
  await runSql('DELETE FROM tv_sessions', []);
  // Tout jeton TV émis avant cet instant est refusé (vérifié par le middleware auth).
  await runSql('INSERT INTO atelier_settings ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO UPDATE SET value=excluded.value', ['tv_sessions_revoked_at', String(now)]);
  if (director) await logAudit(director, 'SESSIONS TV DÉCONNECTÉES', 'Nouveau code requis pour tous les écrans TV.');
  return { ok: true };
}

// Instant de révocation des sessions TV (0 si aucune).
async function tvRevokedAt() {
  const row = await queryOne('SELECT value FROM atelier_settings WHERE "key" = ?', ['tv_sessions_revoked_at']);
  return Number(row?.value || 0) || 0;
}

module.exports = { TV_USER_ID, ensureTvAccount, createPairingCode, exchangeCode, pairingStatus, revokeAllTvSessions, tvRevokedAt };

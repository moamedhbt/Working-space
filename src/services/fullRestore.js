// Restauration complète depuis une archive ZIP « Base + fichiers (.ZIP) » téléchargée par le directeur.
// - Vérifie l'archive (manifeste, empreintes SHA-256, chemins) AVANT de toucher à quoi que ce soit.
// - Remet la base PostgreSQL (restoreDBFromBuffer, qui crée d'abord une copie de sécurité).
// - Remet les fichiers envoyés (photos, plans, STL…) : l'ancien dossier est conservé de côté.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { inspect } = require('../../scripts/inspect-backup');

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

// Déplace le dossier uploads actuel vers une copie de sécurité, installe le nouveau.
function swapUploads(newDir, uploadsDir, backupDir) {
  const parent = path.dirname(uploadsDir);
  if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
  let kept = '';
  if (fs.existsSync(uploadsDir)) {
    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
    kept = path.join(backupDir, `uploads-avant-restauration-${stamp()}`);
    try { fs.renameSync(uploadsDir, kept); } catch { fs.cpSync(uploadsDir, kept, { recursive: true }); fs.rmSync(uploadsDir, { recursive: true, force: true }); }
  }
  if (newDir && fs.existsSync(newDir)) fs.cpSync(newDir, uploadsDir, { recursive: true });
  else fs.mkdirSync(uploadsDir, { recursive: true });
  return kept;
}

async function restoreFullBackup(buffer, { uploadsDir, backupDir, restoreDb }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-restore-full-'));
  try {
    const zipPath = path.join(tmp, 'sauvegarde.zip');
    fs.writeFileSync(zipPath, buffer, { mode: 0o600 });
    const dest = path.join(tmp, 'extrait');
    // Vérifie manifeste, tailles, empreintes et format de la base AVANT toute modification.
    const info = await inspect(zipPath, dest);
    const dbJson = fs.readFileSync(path.join(dest, 'database.json'));
    await restoreDb(dbJson);
    const kept = swapUploads(path.join(dest, 'uploads'), uploadsDir, backupDir);
    return { ok: true, createdAt: info.createdAt, files: info.files, missingReferencedUploads: info.missingReferencedUploads || [], previousUploadsKeptAt: kept ? path.basename(kept) : '' };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { restoreFullBackup, swapUploads };

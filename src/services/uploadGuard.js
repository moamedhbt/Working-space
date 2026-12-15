// Garde-fous unifiés pour tous les uploads (photos opérateur, fichiers BE, plan client).
// - taille max par fichier (MAX_UPLOAD_MB, défaut 15 Mo)
// - quota total du répertoire uploads (MAX_UPLOADS_MB, défaut 1024 Mo)
// - validation de la signature binaire réelle (magic bytes) selon l'extension
// - anti-doublon : si un fichier au contenu identique existe déjà dans le dossier cible,
//   on renvoie l'URL existante au lieu d'écrire une deuxième copie.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MB = 1024 * 1024;
const MAX_FILE_BYTES = Math.max(1, Number(process.env.MAX_UPLOAD_MB) || 15) * MB;
const TOTAL_QUOTA_BYTES = Math.max(1, Number(process.env.MAX_UPLOADS_MB) || 1024) * MB;

const TEXT_EXTS = new Set(['.dxf', '.step', '.stp', '.nc', '.tap', '.gcode', '.txt']);
const BINARY_STL = '.stl';

function startsWith(buf, bytes) {
  if (!buf || buf.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) if (buf[i] !== bytes[i]) return false;
  return true;
}

function magicValid(ext, buf) {
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return startsWith(buf, [0xff, 0xd8, 0xff]);
    case '.png':
      return startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case '.webp':
      return buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
    case '.pdf':
      return buf.length >= 5 && buf.toString('ascii', 0, 5) === '%PDF-';
    case BINARY_STL:
      // STL texte ("solid") ou binaire (80 octets d'en-tête) : les deux sont acceptés.
      return buf.length > 0;
    default:
      if (TEXT_EXTS.has(ext)) {
        // Fichiers texte/CAO : aucun octet NUL dans les 4 premiers Ko.
        const head = buf.subarray(0, Math.min(buf.length, 4096));
        for (let i = 0; i < head.length; i++) if (head[i] === 0) return false;
        return true;
      }
      return false;
  }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Parcourt le dossier cible : renvoie l'URL du fichier identique s'il existe déjà,
// ou null. Les dossiers contiennent peu de fichiers (un OF = quelques dizaines).
function findDuplicate(dir, sha) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(dir, entry.name);
    try {
      const stat = fs.statSync(full);
      if (stat.size === 0) continue;
      const existing = sha256(fs.readFileSync(full));
      if (existing === sha) return entry.name;
    } catch {
      // fichier supprimé entre-temps : on ignore
    }
  }
  return null;
}

let quotaCache = { at: 0, bytes: 0 };
function directorySize(dir, refresh = false) {
  if (!refresh && Date.now() - quotaCache.at < 30000) return quotaCache.bytes;
  let total = 0;
  const walk = d => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {}
      }
    }
  };
  walk(dir);
  quotaCache = { at: Date.now(), bytes: total };
  return total;
}

// Vérifie buffer + extension + quota. Renvoie { error, status } ou null si OK.
function checkUpload(uploadsDir, ext, buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { error: 'Fichier vide ou illisible.', status: 400 };
  }
  if (buf.length > MAX_FILE_BYTES) {
    return {
      error: `Fichier trop volumineux (${Math.ceil(buf.length / MB)} Mo). Maximum autorisé : ${Math.round(MAX_FILE_BYTES / MB)} Mo.`,
      status: 413
    };
  }
  if (!magicValid(ext, buf)) {
    return { error: `Le contenu du fichier ne correspond pas au format ${ext}.`, status: 400 };
  }
  const used = directorySize(uploadsDir, true);
  if (used + buf.length > TOTAL_QUOTA_BYTES) {
    return {
      error: `Espace de stockage des fichiers saturé (quota ${Math.round(TOTAL_QUOTA_BYTES / MB)} Mo). Contactez l'administrateur.`,
      status: 507
    };
  }
  return null;
}

// Décode base64, valide, et écrit le fichier — ou renvoie l'URL existante si doublon.
// Retourne { error, status } ou { url, sizeBytes, deduped }.
function saveUpload({ uploadsDir, safeId, subFolder, filename, base64, namePrefix }) {
  const safeName = path.basename(String(filename)).replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = path.extname(safeName).toLowerCase();
  const raw = String(base64).includes(',') ? String(base64).split(',')[1] : String(base64);
  const buf = Buffer.from(raw, 'base64');
  const invalid = checkUpload(uploadsDir, ext, buf);
  if (invalid) return invalid;

  const dir = path.join(uploadsDir, safeId, subFolder);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const digest = sha256(buf);
  const duplicate = findDuplicate(dir, digest);
  if (duplicate) {
    quotaCache.at = Date.now(); // invalide le cache de quota au prochain calcul
    return {
      url: `/uploads/${safeId}/${subFolder}/${duplicate}`,
      sizeBytes: buf.length,
      deduped: true,
      filename: safeName
    };
  }

  const stampedName = `${Date.now()}_${namePrefix || ''}${safeName}`;
  fs.writeFileSync(path.join(dir, stampedName), buf);
  quotaCache.bytes += buf.length;
  return {
    url: `/uploads/${safeId}/${subFolder}/${stampedName}`,
    sizeBytes: buf.length,
    deduped: false,
    filename: safeName,
    storedName: stampedName
  };
}

module.exports = {
  MAX_FILE_BYTES,
  TOTAL_QUOTA_BYTES,
  magicValid,
  sha256,
  checkUpload,
  saveUpload,
  directorySize
};

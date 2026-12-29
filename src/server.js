console.log('Démarrage Atelier : chargement des modules.');
const express = require('express');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { initDB, UPLOADS_DIR } = require('./db/database');
const {recoverGithub}=require('../scripts/github-recover');
const authRoutes = require('./routes/auth.routes');
const piecesRoutes = require('./routes/pieces.routes');
const planningRoutes = require('./routes/planning.routes');
const adminRoutes = require('./routes/admin.routes');
const pushRoutes = require('./routes/push.routes');
const {manager:githubBackup}=require('./services/githubAutoBackup');
const {auth,requireRole}=require('./middleware/auth');

const PORT = process.env.PORT || 3000;
const app = express();

app.use(express.json({ limit: '25mb' }));
// Files are private to an authenticated account; TV-only accounts have no file access.
app.use('/uploads', (req, res, next) => {
  if (!req.headers.authorization) {
    const pair = String(req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('atelier_media='));
    if (pair) req.headers.authorization = `Bearer ${decodeURIComponent(pair.slice('atelier_media='.length))}`;
  }
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  next();
}, auth, requireRole('directeur', 'chef', 'be', 'operateur'), express.static(UPLOADS_DIR, { fallthrough: false }));

// Serve OpenCASCADE WASM gzip-compressed (7.3 MB instead of 22.9 MB!) with immutable cache headers
let cachedWasmGzPath = null;
app.get('/occt/replicad_single.wasm', (req, res) => {
  const wasmPath = require.resolve('replicad-opencascadejs/wasm');
  if (!fs.existsSync(wasmPath)) {
    return res.status(404).send('OCCT WASM not installed locally');
  }
  res.setHeader('Content-Type', 'application/wasm');
  res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
  res.setHeader('Vary', 'Accept-Encoding');

  const acceptsGzip = /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
  if (acceptsGzip && req.method === 'GET') {
    try {
      const gzTarget = path.join('/tmp', 'replicad_single.wasm.gz');
      if (!cachedWasmGzPath || !fs.existsSync(gzTarget)) {
        const raw = fs.readFileSync(wasmPath);
        fs.writeFileSync(gzTarget, zlib.gzipSync(raw, { level: 6 }));
        cachedWasmGzPath = gzTarget;
      }
      res.setHeader('Content-Encoding', 'gzip');
      return res.sendFile(cachedWasmGzPath);
    } catch {
      // Fallback to raw file if /tmp write fails
    }
  }
  res.sendFile(wasmPath);
});

const DIST_DIR = process.env.CLIENT_DIST_DIR ? path.resolve(process.env.CLIENT_DIST_DIR) : path.join(__dirname, '../client/dist');

// Serve hashed Vite assets with immutable caching; NEVER cache index.html so Render deploys pick up new worker hashes immediately!
app.use('/assets', express.static(path.join(DIST_DIR, 'assets'), {
  maxAge: '1y',
  immutable: true,
  fallthrough: true
}));
// Missing hashed JS/CSS/WASM asset must return 404 (NOT index.html text/html!) so module workers fail cleanly instead of MIME mismatch
app.use('/assets', (req, res) => {
  res.status(404).type('text/plain').send('Asset not found (new deployment — please refresh page)');
});

app.use(express.static(DIST_DIR, {
  setHeaders(res, filePath) {
    if (filePath.endsWith('index.html')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    // Le service worker (notifications) doit toujours être rechargé pour prendre les mises à jour.
    if (filePath.endsWith('sw.js')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Service-Worker-Allowed', '/');
    }
  }
}));

// Best effort after API mutations; responses are not held until upload succeeds.
app.use('/api',(req,res,next)=>{
 if(['POST','PUT','PATCH','DELETE'].includes(req.method)&&!req.path.startsWith('/login')&&!req.path.startsWith('/admin/github-backup')){
  res.once('finish',()=>{if(res.statusCode>=200&&res.statusCode<400)githubBackup.changed()});
 }
 next();
});
app.use('/api', authRoutes);
app.use('/api', pushRoutes);
app.use('/api', piecesRoutes);
app.use('/api', planningRoutes);
app.use('/api', adminRoutes);

// Unknown API endpoint -> clean JSON 404 (never fall through to the SPA HTML).
app.use('/api', (req, res) => {
  res.status(404).json({ error: `Route API inconnue : ${req.method} ${req.originalUrl}` });
});

// Global JSON error handler for API routes
app.use('/api', (err, req, res, next) => {
  console.error('API Error:', err);
  res.status(err.status || 500).json({ error: err.message || 'Erreur interne du serveur' });
});

app.use((req, res) => {
  if (/\.(js|mjs|css|wasm|map|json|png|jpe?g|svg|ico|webp)$/i.test(req.path)) {
    return res.status(404).type('text/plain').send('Not found');
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(DIST_DIR, 'index.html'));
});

async function initializeSafely(){
  console.log('Démarrage Atelier : initialisation de la base PostgreSQL.');
  if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL manquant : cette application nécessite PostgreSQL (plus de SQLite).');
  await initDB();
  const backupChoice=await require('./db/database').queryOne('SELECT value FROM atelier_settings WHERE "key"=?',['backup_github_auto_active']);
  if(backupChoice?.value==='1')githubBackup.setEnabled(true);else if(backupChoice?.value==='0')githubBackup.setEnabled(false);
  console.log('Démarrage Atelier : base PostgreSQL initialisée, ouverture du port.');
}
// Fichiers envoyés (photos, plans…) : sur un disque éphémère ils disparaissent à chaque déploiement.
// Si BACKUP_GITHUB_RESTORE_FILES=1 et que des fichiers référencés manquent, on récupère en arrière-plan
// (sans jamais toucher à la base) la dernière sauvegarde GitHub. Le site s'ouvre sans attendre.
function maybeRestoreUploads(){
  if(process.env.BACKUP_GITHUB_RESTORE_FILES!=='1')return;
  const uploadsRestore=require('./services/uploadsRestore');
  if(!uploadsRestore.configured())return;
  const { queryAll }=require('./db/database');
  setTimeout(async()=>{
    try{
      const refs=await queryAll("SELECT url FROM be_files WHERE url LIKE '/uploads/%' UNION SELECT photodebut FROM pieces WHERE photodebut LIKE '/uploads/%' UNION SELECT photofin FROM pieces WHERE photofin LIKE '/uploads/%' UNION SELECT photodebut FROM operations WHERE photodebut LIKE '/uploads/%' UNION SELECT photofin FROM operations WHERE photofin LIKE '/uploads/%'");
      const missing=refs.map(r=>Object.values(r)[0]).filter(url=>typeof url==='string'&&url.startsWith('/uploads/')&&!fs.existsSync(path.join(UPLOADS_DIR,url.slice('/uploads/'.length))));
      if(!missing.length){console.log('Fichiers : aucun fichier manquant, rien à restaurer.');return;}
      console.log(`Fichiers : ${missing.length} fichier(s) manquant(s) après déploiement, restauration depuis la sauvegarde GitHub…`);
      const result=await uploadsRestore.runRestore(null,{uploadsDir:UPLOADS_DIR});
      if(result.ok)console.log(`Fichiers : ${result.added} fichier(s) restauré(s) (${result.skipped} déjà présents).`);
      else console.warn('Fichiers : restauration impossible —',result.error);
    }catch(e){console.warn('Fichiers : vérification impossible —',e.message)}
  },4000).unref?.();
}

initializeSafely().then(() => {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Atelier Manager Pro (Express + PostgreSQL) running on http://0.0.0.0:${PORT}`);
    maybeRestoreUploads();
    // La purge est idempotente et ne s'exécute qu'après le délai complet.
    const purgeTrash=()=>require('./services/ofTrash').purgeExpired().catch(e=>console.error('Corbeille : purge reportée.',e.message));
    setTimeout(purgeTrash,15000).unref?.();
    setInterval(purgeTrash,60*60*1000).unref?.();
    if(process.env.INSIGHT_PUSH_DISABLED!=='1') require('./services/insightPushWorker').start();
  });
}).catch(err => {
  console.error('Échec initialisation DB:', err);
  process.exit(1);
});

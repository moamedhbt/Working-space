const express = require('express');
const { queryOne } = require('../db/database');
const { verifyPassword, signToken, auth } = require('../middleware/auth');

const router = express.Router();

// File links, images and PDFs cannot attach the bearer header themselves.
// Restrict this HttpOnly cookie to /uploads; normal API authorization remains bearer-only.
const mediaCookieOptions = { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/uploads', maxAge: 7 * 86400000 };
function setMediaCookie(res, token) { res.cookie('atelier_media', token, mediaCookieOptions); }


router.post('/login', (req, res) => {
  const { username, password } = req.body || {};
  const user = queryOne('SELECT * FROM users WHERE username = ?', [(username || '').trim()]);
  if (!user || !user.actif || !verifyPassword(password || '', user.passwordHash)) {
    return res.status(401).json({ error: 'Identifiant ou mot de passe incorrect' });
  }
  const token = signToken({
    id: user.id,
    nom: user.nom,
    username: user.username,
    role: user.role,
    exp: Date.now() + 7 * 86400000
  });
  setMediaCookie(res, token);
  res.json({
    token,
    user: { id: user.id, nom: user.nom, username: user.username, role: user.role }
  });
});

router.get('/me', auth, (req, res) => {
  const token=(req.headers.authorization||'').slice(7);
  setMediaCookie(res, token);
  res.json({ user: req.user });
});

router.post('/logout', (req, res) => {
  res.clearCookie('atelier_media', {httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production',path:'/uploads'});
  res.set('Cache-Control','no-store').json({ok:true});
});

module.exports = router;

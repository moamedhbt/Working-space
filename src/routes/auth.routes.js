const express = require('express');
const { queryOne } = require('../db/database');
const { sqliteUsers } = require('../db/users');
const users = sqliteUsers({queryOne});
const { verifyPassword, signToken, auth } = require('../middleware/auth');

const router = express.Router();

// File links, images and PDFs cannot attach the bearer header themselves.
// Restrict this HttpOnly cookie to /uploads; normal API authorization remains bearer-only.
const mediaCookieOptions = { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/uploads', maxAge: 7 * 86400000 };
function setMediaCookie(res, token) { res.cookie('atelier_media', token, mediaCookieOptions); }


router.post('/login', async (req, res, next) => {
  try {
  const { username, password } = req.body || {};
  const user = await users.byUsername((username || '').trim());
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
  } catch(error) { next(error); }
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

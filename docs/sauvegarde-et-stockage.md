# Stockage et sauvegarde atelier — état et limites

## Important

L'application utilise SQLite et des fichiers locaux. Sur un hébergement au disque éphémère, ces fichiers peuvent disparaître. L'export « base + fichiers » doit être téléchargé et conservé hors de ce serveur. L'archive n'est **pas chiffrée** et contient des données sensibles (dont les paramètres d'IA et les comptes dans SQLite). Elle ne doit pas être mise dans un dépôt Git, envoyé par messagerie non protégée ou conservée sur le même serveur comme unique copie.

L'export prend un instantané SQLite en ligne puis lit les fichiers : ce n'est pas une capture atomique entre la base et les fichiers. Il échoue si un fichier change pendant sa lecture ou si la liste change, mais ne peut pas détecter toutes les écritures concurrentes. Effectuer l'export lorsque l'atelier est à l'arrêt et vérifier le manifeste. Il est limité à 64 Mio non compressés et 10 000 fichiers. `manifest.json` liste les empreintes SHA-256 ; `missingReferencedUploads` signale les fichiers manquants détectés dans les références de plans BE et photos, pas toutes les références possibles.

L'interface restaure actuellement **uniquement une base .db** et ne restaure pas le dossier des fichiers ; elle remplace la base courante. N'utilisez pas cette fonction comme restauration complète. Il n'y a pour l'instant ni automatisation hors site, ni chiffrement, ni restauration complète via ZIP, ni garantie de restauration en production.

## Vérification et extraction hors production

Sur une copie isolée, avec Node et `npm ci` installés :

```sh
node scripts/inspect-backup.js /chemin/vers/sauvegarde.zip /chemin/vers/nouveau-dossier-isole
```

La destination doit être inexistante et ne doit pas être un répertoire utilisé par l'application en production. Le script contrôle les chemins, tailles, empreintes et l'intégrité SQLite, puis extrait les fichiers. Il ne restaure pas un serveur et ne répare pas les fichiers manquants. Ne pas utiliser une archive non fiable dans un environnement privilégié.

## Stockage persistant (à configurer et valider avec l'hébergeur)

`DATA_DIR` est facultatif : s'il est défini, la base est `DATA_DIR/atelier.db`, les fichiers sont `DATA_DIR/uploads` et les copies serveur `DATA_DIR/backups`. `DB_FILE`, `UPLOADS_DIR`, `BACKUP_DIR` priment individuellement. Sans `DATA_DIR`, les chemins existants restent inchangés.

**Ne pas activer DATA_DIR en production avant migration :** un répertoire vide sera interprété comme une nouvelle installation et les données actuelles ne seront pas automatiquement copiées. La migration nécessite une fenêtre d'arrêt, une copie vérifiée de la base et de tous les fichiers, des sauvegardes hors du serveur, la configuration du disque sur une offre compatible et un test de redémarrage. L'application ne vérifie pas automatiquement si un chemin est persistant. Configurer un `APP_SECRET` stable de façon sécurisée pour éviter de perdre les sessions après redémarrage ; ne pas l'inclure dans le dépôt ou dans les archives non chiffrées.

## À terminer avant de promettre une reprise complète

- Une vraie capture cohérente base + fichiers, avec blocage ou versionnement des écritures pendant la capture.
- Chiffrement et sauvegarde automatique hors site vers une destination choisie, avec clé conservée séparément.
- Prévisualisation, validation et restauration complète protégée avec sauvegarde préalable et retour arrière vérifié.
- Tests complets de restauration sur copies représentatives, incluant fichiers manquants, volumes importants et pannes.
- Surveillance et date de dernière sauvegarde hors site réussie.

## Maintien éveillé facultatif

`scripts/keep-awake.js` est un outil facultatif à exécuter sur un autre hébergement fiable ; il ne démarre pas automatiquement et n'a pas été déployé. Exemple :

```sh
KEEPALIVE_URL=https://adresse-publique-de-votre-application.onrender.com/ node scripts/keep-awake.js
```

Il envoie une requête toutes les 10 minutes. Cela peut réduire les mises en veille dues à l'inactivité mais ne garantit pas la disponibilité et ne protège **en rien** contre un redémarrage, une suppression ou la perte des fichiers. Les quotas et conditions de l'hébergeur s'appliquent. Ne jamais mettre de mot de passe ou de clé dans l'URL.

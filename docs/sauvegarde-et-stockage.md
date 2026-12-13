# Stockage et sauvegarde atelier — état et limites

## Important

L'application utilise SQLite et des fichiers locaux. Sur un hébergement au disque éphémère, ces fichiers peuvent disparaître. L'export « base + fichiers » doit être téléchargé et conservé hors de ce serveur. L'archive n'est **pas chiffrée** et contient des données sensibles (dont les paramètres d'IA et les comptes dans SQLite). Elle ne doit pas être mise dans un dépôt Git, envoyé par messagerie non protégée ou conservée sur le même serveur comme unique copie.

L'export prend un instantané SQLite en ligne puis lit les fichiers : ce n'est pas une capture atomique entre la base et les fichiers. Il échoue si un fichier change pendant sa lecture ou si la liste change, mais ne peut pas détecter toutes les écritures concurrentes. Effectuer l'export lorsque l'atelier est à l'arrêt et vérifier le manifeste. Il est limité à 64 Mio non compressés et 10 000 fichiers. `manifest.json` liste les empreintes SHA-256 ; `missingReferencedUploads` signale les fichiers manquants détectés dans les références de plans BE et photos, pas toutes les références possibles.

L'interface restaure actuellement **uniquement une base .db** et ne restaure pas le dossier des fichiers ; elle remplace la base courante. N'utilisez pas cette fonction comme restauration complète. L'outil externe de chiffrement et d'envoi doit être configuré et planifié séparément : il n'est pas activé automatiquement. Il n'y a pas de restauration complète via ZIP dans l'application ni de garantie de restauration en production.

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

## Outil de sauvegarde chiffrée hors site — à configurer, non activé par défaut

`scripts/offsite-backup.js` fonctionne sur une **autre machine fiable**, allumée à l'heure prévue, avec Node, `npm ci` et rclone configuré. Il télécharge via HTTPS avec un compte directeur, vérifie l'archive dans un dossier temporaire isolé, la chiffre en AES-256-GCM avec une clé aléatoire de 256 bits, envoie la copie chiffrée sur une destination rclone et relit chaque copie envoyée. Il peut faire une deuxième copie vers une autre destination rclone. Aucune destination ni planification n'est configurée automatiquement. GitHub n'est pas requis ni intégré : si une copie GitHub est souhaitée, elle nécessite une intégration distincte et prudente (dépôt privé séparé, limites de taille et rétention). Ne jamais y envoyer l'archive en clair.

Variables à fournir au processus, de préférence par le gestionnaire de secrets de la machine (ne jamais les committer, ni les mettre dans une URL) :

- `BACKUP_APP_URL` : origine HTTPS de l'application.
- `BACKUP_USERNAME` et `BACKUP_PASSWORD` : compte directeur actif, utilisé seulement par l'outil externe.
- `BACKUP_KEY_HEX` : 64 caractères hexadécimaux, générés aléatoirement par exemple avec `openssl rand -hex 32`. Conserver la clé séparément, dans un coffre-fort et une copie de secours ; **sans elle les sauvegardes sont irrécupérables**. Une perte ou rotation de clé rend nécessaire de conserver l'ancienne pour les anciennes archives.
- `BACKUP_REMOTE` : dossier distant rclone préconfiguré, par exemple `sauvegarde:atelier`.
- Facultatif `BACKUP_SECONDARY_REMOTE` : autre dossier rclone. Utiliser idéalement un autre fournisseur ou compte ; deux dossiers du même compte ne protègent pas contre sa perte.

Exécuter `node scripts/offsite-backup.js backup` ; une sortie JSON `ok: true` signifie que toutes les destinations configurées ont été relues après envoi. Si une seconde destination échoue, la première copie peut déjà exister et le processus échoue. Pour inspecter une copie récupérée séparément : `node scripts/offsite-backup.js inspect copie.atbackup nouveau-dossier-isole` avec la même clé. Ce test déchiffre, contrôle empreintes et SQLite, et extrait dans un nouveau dossier ; il ne remplace pas la production et n'est pas un essai complet de reprise.

Pour une automatisation, configurer le planificateur de la machine externe (cron ou équivalent), transmettre les secrets de manière sécurisée et alerter sur tout code de sortie non nul ainsi que sur l'absence de lancement. L'outil imprime un état pour les journaux de cette machine ; l'interface atelier ne reçoit pas cet état et ne peut pas afficher la date de la dernière sauvegarde externe réussie. Contrôler aussi l'espace et définir une rétention externe : l'outil ne supprime aucune ancienne copie. Ne pas exposer les journaux ou fichiers temporaires. La vérification utilise temporairement des fichiers **en clair** sur cette machine ; utiliser un stockage chiffré, privé et maîtrisé. Une suppression de ces fichiers ne garantit pas leur effacement physique.

Limites : mêmes limites de taille et de cohérence non atomique que l'export ; le signalement de fichiers manquants ne couvre pas toutes les références. Les comptes et données sensibles peuvent être envoyés vers les destinations configurées, sous forme chiffrée uniquement. Tester la récupération et les droits du fournisseur choisi, puis refaire régulièrement des essais isolés.

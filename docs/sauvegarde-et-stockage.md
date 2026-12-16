# Stockage et sauvegarde atelier — état et limites

## Important

L'application utilise **PostgreSQL uniquement** (`DATABASE_URL`, ex. base Neon en production) et des fichiers locaux sur le disque de l'instance (`UPLOADS_DIR`). Sur un hébergement au disque éphémère, les fichiers téléversés peuvent disparaître ; la base PostgreSQL, elle, est persistante. L'export « base + fichiers » doit être téléchargé et conservé hors de ce serveur. L'archive n'est **pas chiffrée** et contient des données sensibles (dont les paramètres d'IA et les comptes de la base). Elle ne doit pas être mise dans un dépôt Git, envoyé par messagerie non protégée ou conservée sur le même serveur comme unique copie.

L'export exporte la base en JSON logique (`database.json`, format `atelier-pg-backup`, 22 tables) puis lit les fichiers : ce n'est pas une capture atomique entre la base et les fichiers. Il échoue si un fichier change pendant sa lecture ou si la liste change, mais ne peut pas détecter toutes les écritures concurrentes. Effectuer l'export lorsque l'atelier est à l'arrêt et vérifier le manifeste. Il est limité à 64 Mio non compressés et 10 000 fichiers. `manifest.json` liste les empreintes SHA-256 ; `missingReferencedUploads` signale les fichiers manquants détectés dans les références de plans BE et photos, pas toutes les références possibles.

L'interface restaure actuellement **uniquement une sauvegarde JSON de la base** (`atelier-pg-backup`, fichier `.json` téléchargé via « Sauvegarde base ») et ne restaure pas le dossier des fichiers ; elle remplace la base PostgreSQL courante. N'utilisez pas cette fonction comme restauration complète. L'outil externe de chiffrement et d'envoi doit être configuré et planifié séparément : il n'est pas activé automatiquement. Il n'y a pas de restauration complète via ZIP dans l'application ni de garantie de restauration en production.

## Vérification et extraction hors production

Sur une copie isolée, avec Node et `npm ci` installés :

```sh
node scripts/inspect-backup.js /chemin/vers/sauvegarde.zip /chemin/vers/nouveau-dossier-isole
```

La destination doit être inexistante et ne doit pas être un répertoire utilisé par l'application en production. Le script contrôle les chemins, tailles, empreintes et la présence du dump PostgreSQL (`database.json`, tables `users` et `pieces`), puis extrait les fichiers. Il ne restaure pas un serveur et ne répare pas les fichiers manquants. Ne pas utiliser une archive non fiable dans un environnement privilégié.

## Stockage persistant (à configurer et valider avec l'hébergeur)

La base est exclusivement PostgreSQL via `DATABASE_URL` (obligatoire : le serveur refuse de démarrer sans). `DATA_DIR` est facultatif : s'il est défini, les fichiers téléversés sont `DATA_DIR/uploads` et les copies serveur `DATA_DIR/backups`. `UPLOADS_DIR` et `BACKUP_DIR` priment individuellement. Le TLS PostgreSQL est exigé hors `localhost` (sauf `DATABASE_ALLOW_LOCAL=1` ou `NODE_ENV=test`).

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

Exécuter `node scripts/offsite-backup.js backup` ; une sortie JSON `ok: true` signifie que toutes les destinations configurées ont été relues après envoi. Si une seconde destination échoue, la première copie peut déjà exister et le processus échoue. Pour inspecter une copie récupérée séparément : `node scripts/offsite-backup.js inspect copie.atbackup nouveau-dossier-isole` avec la même clé. Ce test déchiffre, contrôle empreintes et le dump PostgreSQL (`database.json`), et extrait dans un nouveau dossier ; il ne remplace pas la production et n'est pas un essai complet de reprise.

Pour une automatisation, configurer le planificateur de la machine externe (cron ou équivalent), transmettre les secrets de manière sécurisée et alerter sur tout code de sortie non nul ainsi que sur l'absence de lancement. L'outil imprime un état pour les journaux de cette machine ; l'interface atelier ne reçoit pas cet état et ne peut pas afficher la date de la dernière sauvegarde externe réussie. Contrôler aussi l'espace et définir une rétention externe : l'outil ne supprime aucune ancienne copie. Ne pas exposer les journaux ou fichiers temporaires. La vérification utilise temporairement des fichiers **en clair** sur cette machine ; utiliser un stockage chiffré, privé et maîtrisé. Une suppression de ces fichiers ne garantit pas leur effacement physique.

Limites : mêmes limites de taille et de cohérence non atomique que l'export ; le signalement de fichiers manquants ne couvre pas toutes les références. Les comptes et données sensibles peuvent être envoyés vers les destinations configurées, sous forme chiffrée uniquement. Tester la récupération et les droits du fournisseur choisi, puis refaire régulièrement des essais isolés.

## Copie GitHub chiffrée : prototype de publication manuelle

`scripts/github-backup.js` est un premier outil de publication manuelle d'une archive ZIP téléchargée depuis l'application, depuis une machine fiable dotée de Node et Git. Il vérifie l'archive (empreintes et format `atelier-pg-backup` de `database.json`), refuse les fichiers référencés manquants détectés, chiffre en AES-256-GCM et pousse vers un dépôt dédié dont il vérifie le caractère privé auprès de GitHub. Le dépôt doit être **distinct du dépôt de code**, déjà initialisé avec une branche `main` et ne contenir à sa racine qu'un éventuel `README.md` et le dossier `snapshots`. Il n'emploie jamais `push --force`. Une authentification GitHub à droits limités sur ce seul dépôt est nécessaire. Une confidentialité modifiée après la vérification n'est pas détectée en permanence. Les métadonnées Git (dates, noms de fichiers et taille) restent visibles.

Préparer le processus avec `BACKUP_GITHUB_REPO=proprietaire/depot`, `BACKUP_GITHUB_TOKEN` (jeton limité au dépôt privé) et `BACKUP_KEY_HEX` (64 caractères hexadécimaux aléatoires). Ne jamais copier ces secrets dans le code, le dépôt, l'URL ou les journaux. Lancer `node scripts/github-backup.js chemin/archive.zip`. Conserver la clé séparément : sans elle, toutes les copies sont illisibles. Pour contrôler une archive `.atbackup` récupérée séparément, voir la commande `inspect` de l'outil offsite ci-dessus.

**Limites essentielles :** ce script ne s'exécute pas tout seul, ne journalise pas chaque action, ne donne pas d'état à l'application et ne restaure rien au démarrage. Il n'a été testé qu'avec un dépôt Git local simulé, pas avec GitHub réel. Une copie ZIP reflète la base et les fichiers disponibles au moment de l'export et n'est pas atomique. Les secrets de déploiement, variables Render, configurations externes, fournisseurs et clés de chiffrement ne sont pas capturés automatiquement ; ils nécessitent un inventaire et une sauvegarde sécurisée séparés. L'application exporte des données potentiellement sensibles non chiffrées avant que cet outil ne les chiffre : la machine source et ses fichiers temporaires doivent être protégés. L'historique Git grossit à chaque copie ; les quotas GitHub s'appliquent et une politique de rétention doit être définie. Aucune garantie de reprise après la dernière action n'est donnée.

### File d'envoi intégrée expérimentale (désactivée par défaut)

Le code contient une file asynchrone optionnelle, activable uniquement par `BACKUP_GITHUB_AUTO=1` avec les variables de dépôt, jeton et clé ci-dessus sur le serveur. Elle regroupe les modifications API réussies et déclenche aussi une copie toutes les 10 minutes pendant que le serveur fonctionne, puis lance l'outil GitHub ; en cas d'erreur elle réessaie. Le minuteur s'arrête quand Render est en veille et ne réveille pas le service. Les copies complètes font grossir rapidement le dépôt, y compris si les données ne changent pas. Le panneau Direction affiche l'état en mémoire de l'instance courante. Les réponses aux utilisateurs ne sont pas bloquées pendant l'envoi : **une réponse réussie ne signifie pas que GitHub a reçu l'action**. Les données et la file peuvent disparaître si l'instance redémarre avant envoi. Ce n'est pas un journal transactionnel : certains changements hors requêtes API ne sont pas suivis, les écritures concurrentes peuvent rendre la capture non atomique et l'état est perdu au redémarrage. Le processus peut consommer de la mémoire et l'historique du dépôt croît continuellement.

Ne pas activer en production tant qu'une procédure de restauration complète et un test de reprise n'ont pas été réalisés. Une récupération au démarrage expérimentale existe mais reste désactivée et n'a pas été testée contre GitHub réel ou en production. Ne pas mettre une clé de chiffrement ni un jeton dans les fichiers suivis par Git. Le dépôt des sauvegardes et le dépôt de code doivent rester différents. Sur Render Free, aucun de ces mécanismes ne corrige le risque de disparition du disque local ni ne garantit la récupération des dernières actions.

### Récupération au démarrage expérimentale — non activée

La récupération d'une archive GitHub (script `scripts/github-recover.js`, fonction `recoverFile`/`recoverGithub`) extrait une copie vérifiée vers un **nouvel emplacement** (jamais par-dessus l'existant) : elle vérifie que le dépôt est privé, choisit la dernière archive ajoutée dans l'historique, vérifie le chiffrement, les empreintes, le dump PostgreSQL (`database.json`) et les références manquantes détectées. Elle refuse d'écraser un `database.json` déjà présent ou un dossier uploads non vide. Le fichier `database.json` récupéré s'importe ensuite dans la base via `POST /api/admin/restore-db` (base64) ou un import direct. En mode PostgreSQL, la récupération au démarrage n'est plus automatique (la base est fournie par `DATABASE_URL`).

Ce mode est **expérimental et désactivé par défaut**. Il ne doit pas être activé avant tests complets sur une copie et une procédure d'exploitation validée. Une base locale déjà présente, y compris sur un disque persistant, bloque volontairement la récupération : ce mode n'est pas utilisable tel quel pour redémarrer un stockage persistant. Une archive valide peut néanmoins être ancienne ; il n'y a ni preuve anti-retour arrière, ni garantie que toutes les dernières actions ou tous les fichiers soient présents. Le dossier d'extraction temporaire est en clair. L'accès et les secrets du fournisseur nécessitent une configuration séparée, non incluse dans l'archive. GitHub peut être indisponible ou refuser l'opération.

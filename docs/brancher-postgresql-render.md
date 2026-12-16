# Brancher la base PostgreSQL sur Render — pas à pas

> Pourquoi ? Depuis le passage à PostgreSQL, l'application **refuse de démarrer sans la
> variable `DATABASE_URL`**. C'est exactement ce que dit le journal Render :
> `Échec initialisation DB: Error: DATABASE_URL manquant`.
> Tant que la variable n'est pas ajoutée, chaque déploiement s'arrête avant d'ouvrir le port
> (statut **Failed**). Le code, lui, est bon.

---

## Étape 1 — Copier la chaîne de connexion depuis Neon

1. Ouvre ton tableau de bord **Neon** (https://console.neon.tech).
2. Clique sur ta base (le projet que tu utilises pour l'atelier).
3. Clique sur le bouton **Connect** (en haut de la page du projet).
4. Dans « Connection string », l'onglet **Node.js** est déjà sélectionné : copie la chaîne.
   Elle ressemble à ceci :

   ```
   postgresql://utilisateur:motdepasse@ep-xxxx-12345.eu-central-1.aws.neon.tech/neondb?sslmode=require
   ```

5. Copie **toute** la chaîne, du début `postgresql://` jusqu'à la fin (`?sslmode=require`).

⚠️ Ne remplace pas `?sslmode=require` par `sslmode=disable` : l'application **refuse** une
connexion non chiffrée.

---

## Étape 2 — Ajouter la variable sur Render

1. Ouvre **Render** (https://dashboard.render.com) et clique sur le service **Working-space**.
2. Dans le menu de gauche, clique sur **Environment**.
3. Regarde la liste des variables :
   - S'il existe déjà une `DATABASE_URL` : clique sur la ligne pour la modifier (poubelle puis
     recréer, ou crayon) et **remplace sa valeur** par celle copiée à l'étape 1.
   - Sinon : clique sur **+ Add Environment Variable**.
     - Key : `DATABASE_URL`
     - Value : la chaîne copiée à l'étape 1
4. Pendant que tu y es, vérifie qu'il n'y a **aucune** variable `SEED_DEMO_DATA`
   (si tu en vois une, supprime-la : c'est elle qui ferait revenir les données d'exemple).
5. Clique sur **Save Changes** (en bas).

---

## Étape 3 — Relancer le déploiement

1. En haut à droite du service, clique sur **Manual Deploy** → **Deploy latest commit**.
2. Attends ~30 secondes. Le statut doit passer à **Live** (pastille verte) avec le commit
   `c809aba` (ou un plus récent).
3. Dans **Logs**, tu dois voir ces lignes (et non plus l'erreur) :

   ```
   Démarrage Atelier : chargement des modules.
   Démarrage Atelier : initialisation de la base PostgreSQL.
   Démarrage Atelier : base PostgreSQL initialisée, ouverture du port.
   Atelier Manager Pro (Express + PostgreSQL) running on http://0.0.0.0:10000
   ```

---

## Étape 4 — Nettoyer les vieilles données d'exemple (une seule fois)

Les données de démonstration qui étaient déjà dans ta base Neon y sont toujours.
Sur ta machine, avec la même chaîne de connexion Neon :

```bash
# 1) regarder ce qui sera supprimé (rien n'est touché)
DATABASE_URL="postgresql://…ta chaîne Neon…" node scripts/remove-demo-data.js --dry-run

# 2) si la liste te convient, supprimer pour de bon
DATABASE_URL="postgresql://…ta chaîne Neon…" node scripts/remove-demo-data.js
```

Il supprime les 3 OF de démonstration (`OF-2026-0101/0102/0103`), leurs opérations, pannes et
événements liés, et recale le compteur de numérotation. **Tes vraies pièces ne sont pas touchées.**

---

## Si ça bloque encore — les erreurs possibles dans les Logs

| Message dans les logs | Ce que ça veut dire | Solution |
|---|---|---|
| `DATABASE_URL manquant` | La variable n'est pas enregistrée sur Render | Refais l'étape 2, puis **Save Changes** + **Manual Deploy** |
| `password authentication failed` | Mot de passe faux dans la chaîne | Recopie la chaîne depuis Neon (**Connect**) sans rien modifier |
| `getaddrinfo ENOTFOUND …neon.tech` | L'adresse de la chaîne est mauvaise ou incomplète | Recopie la chaîne complète depuis Neon |
| `sslmode=disable interdit` | La chaîne contient `sslmode=disable` | Utilise la chaîne telle que Neon la donne (`sslmode=require`) |
| `Port scan timeout… no open ports` | Le serveur s'est arrêté avant d'ouvrir le port | C'est la conséquence de l'une des lignes ci-dessus |

---

## Bon à savoir

- Sur l'offre gratuite, Render **met le service en veille** après une période d'inactivité : la
  première visite peut prendre 30 à 50 secondes, c'est normal (message violet sur l'écran Render).
- `APP_SECRET` : si tu ne le définis pas, l'application en génère un et le garde dans un fichier
  local. Sur Render, ce fichier peut disparaître à chaque redéploiement, ce qui déconnecte tout
  le monde. Pour éviter ça, ajoute dans **Environment** une variable `APP_SECRET` avec une longue
  chaîne aléatoire (par exemple 64 caractères hexadécimaux) — facultatif mais recommandé.

# Déployer gratuitement & installer sur Android (0 € garanti)

Ce guide permet de mettre **Bitcoin MVRV Z-Score** en ligne sur **GitHub Pages + GitHub Actions** :
- **0 € garanti, sans carte bancaire**.
- **Aucune requête API depuis le téléphone des utilisateurs** : un seul robot cloud met à jour les données **toutes les 2 heures** (12 appels/jour max au total, même avec 1 000+ utilisateurs).
- **Installable comme une vraie application Android** (icône sur l'écran d'accueil, mode plein écran, fonctionne même hors-ligne).

---

## Étape 1 — Créer un dépôt public gratuit sur GitHub

1. Connecte-toi (ou crée un compte gratuit) sur [github.com](https://github.com) — aucune carte bancaire demandée.
2. Clique sur **New repository** (le bouton `+` en haut à droite).
3. Nomme le dépôt : **`perpendiculuspicus`**.
4. Sélectionne **Public** *(obligatoire pour GitHub Pages & GitHub Actions gratuits)*.
5. **Ne coche pas** « Add a README » / « .gitignore » (ils sont déjà prêts dans ton dossier).
6. Clique sur **Create repository**.

---

## Étape 2 — Envoyer le projet sur GitHub

Dans l'app **Terminal** de ton Mac, copie-colle ces 3 lignes (en remplaçant `TON-PSEUDO` par ton nom d'utilisateur GitHub) :

```bash
cd /Users/sebastienbrigy/.gemini/antigravity/scratch/btc-mvrv-zscore
git remote add origin https://github.com/TON-PSEUDO/perpendiculuspicus.git
git push -u origin main
```

---

## Étape 3 — Activer GitHub Pages (hébergement gratuit)

1. Sur ton dépôt GitHub, va dans **Settings** → **Pages** (menu de gauche).
2. Sous **Build and deployment → Source**, choisis **GitHub Actions**.

---

## Étape 4 — Lancer la 1re mise à jour automatique

1. Va dans l'onglet **Actions** du dépôt.
2. Clique sur **Update & Deploy MVRV Z-Score** (à gauche).
3. Clique sur **Run workflow** → **Run workflow** (vert).
4. Patiente ~30 secondes : une coche verte apparaît ✅.
5. Ton application est maintenant en ligne sur :
   ```text
   https://TON-PSEUDO.github.io/perpendiculuspicus/
   ```
   *(Elle se mettra désormais à jour automatiquement toutes les 2 heures, sans rien faire. Un fichier `robots.txt` et une balise `noindex` sont déjà inclus pour éviter l'indexation par les moteurs de recherche.)*

---

## Étape 5 — Installer l'application sur ton téléphone Android

1. Ouvre **`https://TON-PSEUDO.github.io/perpendiculuspicus/`** dans **Google Chrome** sur Android.
2. Appuie sur le bouton orange **Installer l’app** en haut de la page  
   *(ou bien sur le menu **`⋮`** en haut à droite de Chrome → **Installer l'application** / **Ajouter à l'écran d'accueil**)*.
3. Valide **Installer** : l'icône **MVRV Z-Score** apparaît sur ton écran d'accueil et s'ouvre en plein écran comme une application native.

> **Bon à savoir :** si tu partages ce lien à 10, 100 ou 10 000 personnes, tout le monde lit le même fichier statique pré-calculé (`mvrv.json`). Aucune API payante ni clé privée n'est exposée, et le bouton **Actualiser** dans l'app ne fait que recharger la dernière version publiée par le robot cloud.

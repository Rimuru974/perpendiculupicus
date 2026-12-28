# Bitcoin MVRV Z-Score — Application Android (PWA) & Cloud 0 €

Application web progressive (**PWA**) installable sur **Android** (icône dédiée, plein écran, hors-ligne) et hébergeable gratuitement sur **GitHub Pages + GitHub Actions** sans carte bancaire et sans risque de facturation API, même avec 1 000+ utilisateurs.

## Architecture 0 € garantie

1. **Un seul robot cloud (`GitHub Actions`)** s'exécute automatiquement **toutes les 2 heures** (12 fois/jour) :
   - Met à jour le cache incrémental `data/cache.json` via `Coin Metrics Community API` (`PriceUSD`, `CapMrktCurUSD`, `CapMVRVCur`, `SplyCur`, avec `Realized Cap = CapMrktCurUSD / CapMVRVCur`).
   - Récupère le prix spot BTC/USD via une chaîne de secours gratuite (`Coinbase → Kraken → CoinGecko → Binance`).
   - Génère atomiquement `site/data/mvrv.json` et `site/data/btc_mvrv_zscore.csv`.
2. **L'application Android (`site/`)** lit uniquement ce fichier statique pré-calculé (`./data/mvrv.json`).
   - **Zéro appel API externe depuis le téléphone des utilisateurs**, même lorsqu'ils appuient sur **Actualiser**.

## Déployer sur GitHub Pages & installer sur Android

Consulte le guide pas à pas : **[DEPLOIEMENT_ANDROID.md](./DEPLOIEMENT_ANDROID.md)**.

## Utilisation locale (Mac)

- **Aperçu web local** :
  ```bash
  ./start.command
  ```
  *(ou `python3 server.py --open`, accessible sur `http://127.0.0.1:8765`)*
- **Régénérer les données manuellement** :
  ```bash
  python3 server.py --fetch-only
  ```
  *(ou `python3 scripts/update_data.py`)*
- **Régénérer les icônes Android** :
  ```bash
  python3 scripts/generate_icons.py
  ```
- **Lancer les tests unitaires** :
  ```bash
  python3 -m unittest discover -s tests -v
  ```

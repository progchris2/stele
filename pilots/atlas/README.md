# Atlas · rapports hôteliers synthétiques

Atlas est une API de lecture en POO stricte. Les deux hôtels et toutes les prévisions sont fictifs. L’archive autonome embarque le paquet vérifié de `stele-core` sous `vendor/`. Depuis une copie du dépôt, exécuter d’abord `bun run pilots:prepare` à la racine, puis entrer dans `pilots/atlas`. Utiliser Bun 1.4.2 ou ultérieur.

## Démarrage

Dans ce répertoire, exécuter les commandes suivantes. Prévoir environ 500 Mo libres pour les fichiers JSON.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run test
bun run openapi > openapi.json
export ALBA_TOKEN="$(openssl rand -hex 32)"
export LUNA_TOKEN="$(openssl rand -hex 32)"
export ATLAS_DIR="$PWD/data"
bun run seed
bun main.ts &
atlas_pid=$!
```

Le générateur refuse d’écraser un répertoire existant. Pour redémarrer, conserver les données et omettre `bun run seed`. Pour une autre série, choisir un nouveau chemin `ATLAS_DIR` sous un répertoire existant. Garder les fichiers et leurs manifestes en lecture seule pendant le service.

Attendre l’annonce du port, puis interroger le serveur depuis le même terminal.

```sh
curl -fsS http://127.0.0.1:4603/health/ready
curl -fsS -H "Authorization: Bearer $ALBA_TOKEN" \
  'http://127.0.0.1:4603/hotels/alba/reports?page=2&limit=25'
curl -fsS -H "Authorization: Bearer $LUNA_TOKEN" \
  http://127.0.0.1:4603/hotels/luna/reports/42
curl -fsS -H "Authorization: Bearer $ALBA_TOKEN" \
  http://127.0.0.1:4603/hotels/alba/reports/all -o /dev/null -w '%{size_download} octets\n'
kill -TERM "$atlas_pid"
wait "$atlas_pid"
```

## Contrat HTTP

`HOST` et `PORT` valent par défaut `127.0.0.1` et `4603`. Chaque requête métier exige le jeton Bearer de son hôtel, `alba` ou `luna`. Utiliser deux valeurs différentes de 32 à 128 caractères alphanumériques, tirets ou soulignés. Un jeton manquant ou invalide donne 401. Un jeton de l’autre hôtel donne 403. Les réponses métier réussies portent `Cache-Control: private, no-store`.

| GET | Résultat |
| --- | --- |
| `/hotels/:hotel/reports` | Objet `{page, limit, total, items}` avec les résumés par identifiant croissant. Première page par défaut, 50 éléments. |
| `/hotels/:hotel/reports?page=2&limit=25` | Identifiants 26 à 50. Pages de 1 à 9 999, tailles 25, 50 ou 100. Une page au-delà du dernier élément est vide. |
| `/hotels/:hotel/reports/:id` | Objet `{summary, days}` avec les prévisions quotidiennes sur 365 jours. Identifiant décimal de 1 à 6 chiffres sans zéro initial. |
| `/hotels/:hotel/reports/all` | Tableau des 5 000 résumés de l’hôtel, destiné aux exports complets et aux comparaisons. |
| `/health/live`, `/health/ready` | Sondes publiques. La seconde relit les deux index et le premier rapport de chaque hôtel. |

Les paramètres invalides, inconnus ou répétés donnent 400. Un identifiant bien formé absent du catalogue donne 404. Pour un fichier référencé indisponible ou différent de son empreinte, Atlas renvoie 503 et `Retry-After: 1`. Une sonde réussie ne garantit pas la disponibilité de tous les fichiers.

## Données et limites

Chaque hôtel dispose de 5 000 simulations déterministes pour 2025, d’un index et d’un manifeste SHA-256. Le chiffre d’affaires des chambres est exprimé en centimes et le taux d’occupation en points de base (10 000 pour 100 %). Le générateur produit les totaux du résumé à partir des journées. Ensemble, les deux hôtels représentent 3 650 000 journées.

Au démarrage, Atlas contrôle les index, leur ordre et l’identité des hôtels. Une page découpe l’index validé en mémoire. Un détail ou un export complet relit le fichier sur disque, contrôle son empreinte puis transmet les octets JSON. Le manifeste local est supposé fiable. Une restauration des données impose un redémarrage pour recharger les index. Les tests créent un jeu réduit temporaire de 101 rapports par hôtel et couvrent aussi les erreurs de stockage.

Le banc de charge se lance depuis la racine du dépôt avec `bun run benchmark:atlas`. Il construit une archive indépendante et génère ses propres données dans un conteneur OrbStack isolé. Il ne consulte aucun serveur existant.

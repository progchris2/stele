# Vigie · suivi de stations

API HTTP de télémétrie pour `north` et `south`. L’archive embarque le cœur Stele vérifié sous `vendor/`. Depuis les sources du dépôt, lancer d’abord `bun run pilots:prepare` à sa racine. Le projet peut ensuite être déplacé et lancé seul avec Bun 1.4.2 et Redis 7.4.

## Démarrage local

Utiliser une instance Redis de test. L’exemple démarre un conteneur temporaire accessible sur la boucle locale. Exécuter les commandes dans le même terminal.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run openapi > openapi.json
redis_id=$(docker run --rm -d -p 127.0.0.1::6379 redis:7.4.9 redis-server --save '' --appendonly no)
export REDIS_URL="redis://$(docker port "$redis_id" 6379/tcp)"
export API_TOKEN="$(openssl rand -hex 32)"
bun run test
bun main.ts &
vigie_pid=$!
```

Après l’annonce du port, publier une mesure et lire son historique.

```sh
curl -i http://127.0.0.1:4602/stations/north/readings \
  -H "Authorization: Bearer $API_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"temperature":21.5,"humidity":54}'
curl 'http://127.0.0.1:4602/stations/north/readings?limit=5'
curl -N -H 'Last-Event-ID: 0-0' http://127.0.0.1:4602/stations/north/events
```

Interrompre le dernier appel avec Ctrl+C puis arrêter le pilote et le Redis de l’exemple.

```sh
kill -TERM "$vigie_pid"
wait "$vigie_pid"
docker stop "$redis_id"
```

## Contrat

- L’écriture exige un jeton Bearer de 32 à 128 caractères alphanumériques, tirets ou soulignés. La température est comprise entre −80 et 80 °C, l’humidité entre 0 et 100 %. La réponse 201 inclut un identifiant Redis. En cas de délai dépassé, vérifier l’historique avant de rejouer une écriture dont l’issue est incertaine.
- L’historique et le flux sont publics. Chaque station conserve ses 500 derniers événements. L’historique renvoie les plus récents en premier, par défaut 20, au maximum 50.
- Le flux SSE démarre à la dernière mesure connue. Avec `Last-Event-ID`, il rejoue les événements conservés strictement postérieurs à l’identifiant. Une coupure plus longue que la rétention peut laisser un trou. Une panne pendant la lecture du flux produit un événement `unavailable` puis sa fermeture.
- Le quota par adresse et par processus vaut 360 appels par minute par défaut (`MAX_REQUESTS`). Les sondes intégrées restent hors quota. En cas de panne Redis, `/health/live` reste disponible et `/health/ready` répond 503. Le client HTTP doit respecter `Retry-After`.
- `HOST`, `PORT` et `REDIS_PREFIX` sont configurables. Utiliser un préfixe distinct par environnement. Les tests créent un préfixe aléatoire et suppriment uniquement leur clé de mesures. Le conteneur fourni en exemple perd ses données à l’arrêt.

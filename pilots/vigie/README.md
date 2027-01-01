# Vigie · suivi de stations

API HTTP de télémétrie pour `north` et `south`. L’archive embarque Stele Core et `stele-sse` sous `vendor/`. Depuis les sources du dépôt, lancer d’abord `bun run pilots:prepare` à sa racine. Le projet peut ensuite être déplacé et lancé seul avec Bun 1.4.2 et Redis 7.4.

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
- L’historique, la vue et le flux sont publics. Chaque station conserve ses 500 dernières mesures. L’historique renvoie les plus récentes en premier, par défaut 20, au maximum 50.
- Sans curseur, `GET /stations/north/events` suit les prochaines mesures. Ce profil historique utilise les identifiants Redis bruts pour `id` et `Last-Event-ID`. Envoyer `Last-Event-ID: 0-0` pour relire tout l’historique disponible.
- Le quota par adresse et par processus vaut 360 appels par minute par défaut (`MAX_REQUESTS`). Les sondes intégrées restent hors quota. En cas de panne Redis, `/health/live` reste disponible et `/health/ready` répond 503. Le client HTTP doit respecter `Retry-After`.
- `HOST`, `PORT` et `REDIS_PREFIX` sont configurables. Utiliser un préfixe distinct par environnement. Les tests créent un préfixe aléatoire et suppriment uniquement leur clé de mesures. Le conteneur fourni en exemple perd ses données à l’arrêt.

## Reprendre un flux après une coupure

1. Lire `GET /stations/north/snapshot`. Remplacer la vue locale par `samples` (20 mesures au plus, de la plus récente à la plus ancienne). La même lecture fournit `cursor`, même si la station est vide.
2. Ouvrir `GET /stations/north/events?v=2&after=<cursor>` avec ce curseur encodé pour l’URL. Les événements `reading` arrivent dans l’ordre chronologique, strictement après la position demandée. Le champ `id` du flux devient le nouveau curseur après application de la mesure. L’identifiant de la mesure dans `data` reste celui de Redis.
3. En cas de coupure, reprendre avec le dernier curseur appliqué. Lors d’une reconnexion native, `Last-Event-ID` prime sur `after`. Un curseur v2 mal formé, de plus de 256 octets, d’une autre station ou réduit à un ID Redis brut entraîne une réponse 400. Le curseur opaque identifie la version, la station et la position. Il ne confère aucun droit. Pour un flux privé, vérifier à chaque ouverture les droits et le rattachement au locataire et à la portée autorisée.

Dans les deux profils, si la position a disparu, le serveur envoie `reset` puis ferme le flux. C’est aussi le cas si la station était vide au démarrage du suivi en direct ou lors de la lecture de la vue v2 et contient déjà 500 mesures au premier lot. Seule la demande explicite `Last-Event-ID: 0-0` du profil historique relit alors les mesures disponibles. Après `reset`, fermer l’ancien lecteur et repartir de l’étape 1.

Si Redis devient indisponible, le serveur envoie `unavailable` puis ferme le flux. Conserver le dernier curseur et attendre avant de réessayer. Ces deux événements contiennent `{}` et ne remplacent pas le curseur.

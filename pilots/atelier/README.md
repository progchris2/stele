# Atelier · réservations de salles

API HTTP privée pour deux salles, `studio` et `loft`. L’archive contient le cœur Stele vérifié sous `vendor/`. Depuis une copie du dépôt, exécuter d’abord `bun run pilots:prepare` à sa racine. Le projet peut ensuite être déplacé et lancé seul avec Bun 1.4.2.

## Démarrage local

Dans ce répertoire, lancer ces commandes dans le même terminal.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run test
bun run openapi > openapi.json
export API_TOKEN="$(openssl rand -hex 32)"
export BOOKING_DB="$PWD/atelier.sqlite"
bun main.ts &
atelier_pid=$!
```

Dès que le serveur annonce son port, créer une réservation puis consulter le planning.

```sh
curl -i http://127.0.0.1:4601/bookings \
  -H "Authorization: Bearer $API_TOKEN" \
  -H 'Idempotency-Key: demo-atelier-01' \
  -H 'Content-Type: application/json' \
  -d '{"room":"studio","subject":"Dessin","startsAt":"2028-04-04T10:00:00+02:00","minutes":60}'
curl -i -H "Authorization: Bearer $API_TOKEN" \
  'http://127.0.0.1:4601/bookings?day=2028-04-04&room=studio'
kill -TERM "$atelier_pid"
wait "$atelier_pid"
```

## Contrat

- L’accès métier exige un jeton Bearer de 32 à 128 caractères alphanumériques, tirets ou soulignés. Les contrôles `GET /health/live` et `GET /health/ready` sont publics. `HOST` et `PORT` permettent de changer l’écoute locale. Les origines CORS éventuelles sont séparées par des virgules dans `CORS_ALLOWED_ORIGINS`.
- `POST /bookings` exige une clé de 8 à 96 caractères de ce même alphabet et un corps JSON. Durée de 15 à 480 minutes, date ISO avec décalage explicite ou Z, sujet de 1 à 120 caractères. Le premier appel renvoie 201 et un en-tête `Location`. Une demande équivalente renvoie 200 et le même identifiant. Une clé réutilisée avec un autre contenu ou un chevauchement renvoie 409. Deux créneaux contigus sont permis. En cas de contention entre processus, le service réessaie pendant 750 ms au maximum en rendant la main entre les tentatives. En cas de verrou SQLite prolongé, attendre le délai `Retry-After` de la réponse 503 avant de réessayer avec la même clé.
- `GET /bookings/:id` renvoie la réservation, même annulée. `DELETE /bookings/:id` annule et renvoie 204, y compris si l’annulation avait déjà eu lieu. Un identifiant valide inconnu donne 404. La clé reste réservée après annulation.
- Le planning liste les créneaux actifs qui croisent la journée UTC demandée. Les instants JSON sont en millisecondes depuis l’époque Unix.

Le module de stockage ouvre SQLite en mode WAL avec synchronisation complète et un seuil de checkpoint de 256 pages. Les nouvelles réservations utilisent des UUIDv7. Les identifiants existants restent valides. Quand deux demandes se suivent à moins de 5 ms sur disque, le service peut attendre 5 ms pour regrouper les écritures. Il traite jusqu’à 32 demandes par transaction et accepte jusqu’à 128 demandes en attente. En cas de saturation, réessayer après la réponse 503 avec la même clé.

Les conflits métier sont individuels. Une erreur de stockage annule le lot et aucun succès n’est envoyé avant validation par SQLite. L’arrêt du service attend la fin des réservations admises.

La transaction immédiate protège la vérification et l’écriture entre processus partageant un fichier local. Les tests utilisent une base temporaire. Prévoir sauvegarde, conservation des annulations et gestion des identités avant un usage partagé avec des données personnelles.

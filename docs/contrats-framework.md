# Contrats cibles du framework

> Spécification proposée, pas référence d'API disponible. Chaque contrat doit avoir ses tests avant d'être annoncé comme livré. Voir [audit](./audit.md) et [suivi](./suivi.md).

## Frontières et API publique

Le core ne doit importer aucun namespace applicatif `@/…`. PostgreSQL, Redis et OIDC sont des intégrations optionnelles fournies par l'application ou un package séparé.

Les exports de package constituent l'API supportée. Les chemins internes ne doivent pas devenir des imports documentés. Les alias du tsconfig du dépôt ne doivent pas être nécessaires chez le consommateur.

Publier les sources TypeScript pour Bun est un choix possible. Compiler en JavaScript n'est pas une obligation ; dans les deux cas, tester le contenu exact de l'archive et sa résolution hors workspace.

## Cycle de requête

Ordre cible : contexte/request ID → protections globales et CORS → matching → middleware de route → validation → handler → finalisation de réponse. Les exceptions de tout le pipeline passent par la même frontière d'erreur.

Un middleware peut retourner une réponse sans appeler `next`. Un second appel à `next` doit être détecté. L'ordre, les exceptions et les réponses anticipées doivent être testés.

Les métriques et logs doivent couvrir aussi 404, 405, 413, preflight, refus middleware et 500. Une réponse streamée ne doit pas être consommée pour calculer ses métriques ; préciser si la durée mesure les headers ou la fin du flux.

## Routage

| Décision à contractualiser | Cible proposée | Preuve |
|---|---|---|
| Route statique / paramètre / wildcard | Priorité déterministe, indépendante de l'ordre des fichiers | Tests de collision et permutation |
| Doublon méthode + pattern | Échec au démarrage avec provenance | Test multi-modules/YAML |
| Chemin trouvé, méthode absente | 405 et `Allow` correct | Matrice de méthodes |
| HEAD | Politique explicite, pas de body sur le réseau | Test sur socket |
| Encodage invalide | Réponse contrôlée, aucune exception hors frontière HTTP | URL malformée |
| Slash final, query répétée, paramètres optionnels | Politique publiée avant stabilisation | Tests de chaque convention |
| YAML invalide ou handler inconnu | Échec avant écoute, jamais ignoré silencieusement | Fichier invalide + smoke startup |

Le typage des paramètres doit couvrir la grammaire réellement supportée. Ne pas annoncer un typage bout en bout si une chaîne YAML ou une conversion en `Record<string, string>` supprime l'inférence.

## Validation et body

Préférer un contrat Standard Schema avec adaptateurs testés ; ne pas imposer simultanément Zod et Valibot comme dépendances du noyau.

Valider body, params, query et headers dans un contexte typé distinct des données brutes. Une conversion doit être explicite : la chaîne `"false"` ne doit pas devenir vraie par coercition JavaScript implicite.

Distinguer JSON invalide (400), média non accepté (415), body trop grand (413) et violation de schéma (400 par convention proposée). Documenter les champs inconnus et les clés query répétées.

Limiter la lecture effective du body, pas seulement `Content-Length`. Tester absence de longueur, chunked, body interrompu et consommation unique. Ne pas imposer un parsing JSON aux routes streamées.

## Erreurs publiques

Adopter Problem Details, **RFC 9457**, qui remplace RFC 7807. Les exemples de classes `HttpError` de l'audit initial sont des propositions, pas des exports existants.

Contrat cible : `application/problem+json`, `type`, `title`, `status` et extensions documentées `code`/`requestId`. `detail` et les erreurs de champs sont filtrés ; `instance` ne doit pas exposer une URL contenant des secrets.

Une erreur connue n'autorise pas automatiquement la publication de son message ou de ses `details`. Les erreurs inattendues retournent un message générique et gardent la cause dans un log expurgé.

Tester 400/401/403/404/405/409/413/415/429/500/503, cohérence statut/body et headers spécifiques : `WWW-Authenticate`, `Allow`, `Retry-After` lorsque requis par le contrat.

## DI et lifecycle

Documenter token, scope, ownership et règle de remplacement avant d'ajouter du request scope. La résolution concurrente d'un singleton doit produire une seule instance et une seule initialisation.

Détecter les cycles et tokens manquants avec un diagnostic de dépendances. Décider si une factory échouée peut être retentée ; un cache de Promise rejetée ne doit pas créer une panne sans voie de récupération documentée.

Démarrer les ressources dans un ordre stable. En cas d'échec, fermer les ressources déjà acquises en ordre inverse. En arrêt, tenter chaque fermeture même si l'une échoue ; agréger les erreurs.

Un seul propriétaire orchestre signaux, drain HTTP et ressources. Les appels répétés à start/stop doivent avoir un comportement défini. Aucun listener ni timer ne doit fuir entre deux tests.

## Deadlines et annulation

Une deadline borne l'attente ; elle ne tue pas une Promise ni une requête SQL. Propager un AbortSignal lorsque le contrat le permet, et définir le traitement des opérations qui ne coopèrent pas.

Tester rejet tardif, timer nettoyé, interruption client, startup et shutdown bloqués. Ne pas confondre timeout d'initialisation, de requête, de probe et d'arrêt.

## Sécurité et observabilité

- CORS : allowlist, `Vary: Origin`, preflight et credentials ; jamais wildcard avec credentials.
- Proxy : aucun header IP transmis n'est fiable sans politique de proxies de confiance.
- Request ID : limiter format et longueur d'une valeur entrante ; générer une valeur sûre si invalide.
- Rate limit : stockage mémoire borné et expiré ; portée par processus publiée ; adaptateur partagé pour déploiement multi-instance.
- Headers : HSTS réservé au déploiement HTTPS ; CSP adaptée au contenu, pas une valeur universelle.
- Logs : masquer credentials, cookies, tokens et bodies sensibles ; ne pas loguer automatiquement un objet Request complet.
- Métriques : pattern de route, méthode et classe/statut bornés ; aucun identifiant utilisateur, query, URL brute ou tenant libre dans les labels.
- Tracing : interface optionnelle pour propagation ; aucun exporteur imposé au core.

## Harnais de test

Cible : application en mémoire avec le même pipeline HTTP et lifecycle que la production, overrides DI explicites et fermeture garantie. `createTestApp` et `inject` restent à concevoir ; leurs signatures ne sont pas stabilisées.

Conserver des tests réseau séparés pour body limit Bun, streaming, HEAD, SIGTERM, drain et connexions interrompues. Un test en mémoire ne prouve pas ces propriétés.

## Vérification

Avant livraison d'un contrat : test positif, test de panne, test de types si pertinent, exemple consommateur hors monorepo et entrée de changelog. Commandes baseline : `bun run test` et `bun run typecheck`.

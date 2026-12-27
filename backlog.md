# Backlog Stele : noyau minimal et paquets officiels

Base : branche `develop` (commit `419a61c`, `stele-core` 1.1.1), lecture du code et des docs le 22/12/2026. Aucun test n’a été exécuté.

## Principes

1. Le noyau reste centré sur HTTP, DI, cycle de vie et sécurité. Une fonctionnalité optionnelle va dans un paquet `stele-*`.
2. Un paquet officiel n’utilise que l’API publique de `stele-core`.
3. Les défauts restent sûrs : toute ouverture (corps plus gros, détails d’erreur) est explicite.
4. Runtime visé : Bun uniquement.

**Priorités :** P0 = bloque des usages courants ou les paquets suivants ; P1 = attendu pour l’adoption ; P2 = ensuite.
**Tailles (relatives) :** S, M, L.

## Constats de l’audit v1.0.1 revus

| Constat | État sur `develop` |
|---|---|
| Corps limité à 16 Kio | Confirmé (`transport.ts`, `http/validation.ts`) |
| Erreurs 500 sans message ni stack | Confirmé, mais **volontaire** (confidentialité des logs) |
| Pas de WebSockets | Confirmé |
| Pas d’ORM | **Dépassé** : `stele-database`, `stele-orm`, `stele-mongodb` |
| OpenAPI | Présent, sans déduction de l’authentification ni des réponses |
| Logger et métriques non injectables | Non vérifié |

## P0 : débloquer le noyau

| ID | Taille | Travail | Critères d’acceptation |
|---|---|---|---|
| GOV-01 | S | Mettre `docs/suivi.md` à jour | Statuts de SEC-01, SEC-02, OBS-01, TYPE-01 et G3 alignés sur le code publié |
| EXT-01 | L | Contrat d’extension public : providers, middlewares, routes, cycle de vie, sondes | Un paquet externe s’installe sans import interne ; compatibilité de versions documentée et testée |
| HTTP-03 | M | Limite de corps configurable par route | 16 Kio par défaut ; plafond serveur explicite ; 413 testé sur vrai port ; la hausse d’une route n’affecte pas les autres |
| OBS-03 | S | Diagnostic des erreurs 500 | Hook `onError` recevant l’erreur et le `requestId` ; réponse toujours expurgée ; aucun message arbitraire dans les logs par défaut ; un hook qui échoue ne change pas la réponse |

## P1 : parité attendue

| ID | Taille | Travail | Paquet | Dépend de | Critères d’acceptation |
|---|---|---|---|---|---|
| HTTP-04 | L | Lecture du corps en flux | core | HTTP-03 | Mémoire bornée, annulation et drain testés |
| UP-01 | M | Uploads `multipart/form-data` | `stele-upload` | HTTP-04, EXT-01 | Quotas par fichier et total, noms assainis, fichiers temporaires nettoyés en cas d’échec |
| AUTH-01 | L | Authentification JWT / OIDC | `stele-auth` | EXT-01 | Signature, `iss`, `aud`, `exp`, rotation JWKS testés ; guards typés |
| REDIS-01 | M | `QuotaStore` Redis | `stele-redis` | EXT-01 | Quota partagé entre deux instances ; comportement en panne défini |
| API-01 | M | OpenAPI : réponses et sécurité | core | AUTH-01 pour la sécurité | Schémas de réponse et `securitySchemes` présents ; document validé en CI |
| DI-03 | M | Exposer logger et métriques à la DI, après vérification | core | EXT-01 | Injection par `static inject` ; surcharge possible en test |

## P2 : extensions

| ID | Taille | Travail | Paquet | Dépend de | Critères d’acceptation |
|---|---|---|---|---|---|
| WS-01 | L | WebSockets | core (point d’upgrade) + `stele-ws` | EXT-01 | Auth à l’upgrade, contre-pression, quotas, fermeture au drain |
| STAT-01 | M | Fichiers statiques (vérifier d’abord ce que couvre `stele-view`) | `stele-static` | EXT-01 | Traversée de chemin refusée ; cache et `Range` testés |
| TRACE-01 | M | Traces OpenTelemetry | `stele-otel` | EXT-01 | Propagation W3C ; aucune donnée sensible |
| QUEUE-01 | L | Files de messages | `stele-queue` | EXT-01 | Retry, DLQ, arrêt gracieux ; un premier transport choisi |

## Adoption (tickets G3 existants, à mener en parallèle)

`CI-01`, `DOC-01`, `OSS-01`, `REL-01`, `PILOT-01` : voir `docs/suivi.md`. Sans utilisateurs externes ni maintenance visible, les fonctionnalités seules ne suffiront pas face aux frameworks établis.

## Définition de « terminé »

- Tests en mémoire, et sur vrai port pour tout ce qui touche au transport.
- Documentation FR et EN avec un exemple vérifié.
- `bun run verify` réussi, changelog renseigné.
- Pas de régression sur les benchmarks existants.

# Stele, phase 5 — gRPC et Protobuf — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Exposer une réservation et des consultations de stock en gRPC natif depuis Bun, avec des clients générés et les quatre formes d’appel vérifiées dans les deux sens.

**Architecture:** Le fichier `.proto` définit le contrat réseau. L’extension privée `stele-grpc` traduit les appels vers les opérations Stele et gère le canal HTTP/2. Core conserve l’injection, les politiques et le suivi du travail jusqu’à sa fin réelle. On introduit le support générique des flux avec son premier consommateur en 5C.

**Tech Stack:** Bun 1.4.2, TypeScript strict, Vitest, Protobuf, gRPC sur HTTP/2, Python avec `grpcio` et `grpcio-tools` uniquement pour les essais indépendants. Choix de la pile TypeScript après 5A.

**Spec:** [Architecture validée](../specs/2027-01-01-multitransport-event-sourcing-design.md), sections « Contrats de transport » et « Découpage des livraisons ». Le [plan TCP et UDP](2027-01-01-tcp-et-udp.md) fournit le précédent de qualification. Référence de lecture `8cd2c35` sur la [PR #38](https://github.com/progchris2/stele/pull/38). Vérifier le commit réellement fusionné avant l’exécution.

## Global Constraints

- **Proposition à valider.** Quatre PR successives vers `develop`. Commencer 5A après la fusion de la phase 4B, puis chaque lot depuis le `develop` actualisé après fusion du précédent. Inclure ce plan dans le premier commit de 5A. Aucune fusion automatique, publication npm ni modification de version existante dans ce plan.
- En 5A, isoler les candidats dans un projet autonome hors des workspaces. À partir de 5B, créer `stele-grpc@0.1.0` privé avec les pairs `stele-core@1.3.0` et `stele-transport@0.1.0` issus des mêmes sources. Core et `stele-transport` ne dépendent d’aucun moteur RPC. Pas de dépendance de production à Python, TCP Stele, UDP, WebSocket, SQL ou Event Sourcing.
- Utiliser exclusivement les points d’entrée publics et des classes injectées. Déclarer une politique ou `access: "public"`. Aucune identité fabriquée à partir du contenu ou des métadonnées. Une portée isolée par RPC, conservée jusqu’au nettoyage réel. Valider à l’exécution les messages entrants et les réponses distantes.
- `inspect()` et `start()` n’ouvrent aucun port. `listen()` avec `httpListen: false` active les seuls écouteurs déclarés. `listen(0)` active aussi HTTP. Port gRPC distinct, `127.0.0.1` et port `0` pour les essais. TLS vérifié hors boucle locale. L’échec d’une liaison annule le démarrage. La perte définitive d’un écouteur requis retire toute l’application.
- Aucun rejeu automatique de commande, même après reconnexion. Réutiliser un canal par cible et configuration de confiance dans un `Service`, ouvert à la demande et fermé dans `stop()`. Les justificatifs restent propres à chaque appel. Journaux et métriques sans corps, jetons, identités ni identifiants de corrélation.
- Les limites et signatures ci-dessous sont proposées pour validation. Par défaut, 64 appels simultanés par transport, 65 536 octets par message décompressé dans chaque sens, 8 192 octets de métadonnées par bloc, 32 messages et 256 Kio en attente par sens et par flux. Valider les limites avant ouverture. Pas de compression dans ce lot. Borner le travail avant décodage et avant authentification.
- À chaque tâche, écrire le test, constater l’échec ciblé, implémenter puis vérifier le succès. Exécuter le typage et le lint des paquets touchés, `git diff --cached --check` et une revue indépendante avant de poursuivre. Utiliser des barrières contrôlées et des délais de sécurité. Appliquer la qualification du lot avant sa PR.

## Review Focus

1. Un client indépendant reçoit un statut gRPC non nul dans les trailers après une réponse HTTP 200. Faire échouer l’appel et conserver le statut, même après des messages valides (T2, T7).
2. Deux appels sur le même canal ont des identités distinctes. Un justificatif doublé, expiré ou manquant ne réutilise jamais l’identité du voisin (T4, T7).
3. La réservation est enregistrée, puis la réponse se perd. Le client signale l’incertitude sans exécuter une seconde commande (T5).
4. Une annulation ou un arrêt survient pendant une lecture, une écriture bloquée ou le nettoyage d’un générateur. Réveiller les attentes, garder la portée jusqu’à la fin et ne libérer qu’une fois (T6–T8).
5. Un client cesse de lire, continue d’envoyer ou termine seulement son côté écriture. Borner la mémoire et préserver le sens encore ouvert ainsi que les autres RPC (T7–T9).

---

## Choix proposés

| Sujet | Recommandation | Autre option et compromis |
| --- | --- | --- |
| Livraisons | 5A autonome pour décider sur des preuves, 5B unaire, 5C flux serveur, 5D flux client et duplex | Réunir 5A et 5B réduit le nombre de PR, mais risque de coupler l’API à un prototype à écarter. |
| Moteur | Essayer d’abord [grpc-js](https://github.com/grpc/grpc-node/tree/master/packages/grpc-js) avec [ts-proto](https://github.com/stephenh/ts-proto), puis [Connect-Node](https://connectrpc.com/docs/node/getting-started/) avec Protobuf-ES en mode gRPC natif | Le premier expose les primitives gRPC directement. Le second fournit des descripteurs TypeScript et des itérateurs. Mesurer les deux avec le même contrat avant de retenir un seul moteur. |
| Flux | Une portée RPC avec lecture autorisée par message et écriture attendue | Répéter une opération unaire par message serait plus simple pour des mesures indépendantes, mais perdrait la portée commune et la fin partielle du flux. |
| Interface réseau | Port gRPC dédié, commandes de génération locales et code généré reproductible | Partager le port HTTP ou ajouter gRPC-Web élargirait les exigences de négociation et de déploiement. À étudier séparément. |

La [compatibilité Node de Bun](https://bun.com/docs/runtime/nodejs-compat) évolue. Les résultats sur Bun **1.4.2** et les deux systèmes cibles tranchent. Le protocole Connect, gRPC-Web et une simple communication entre deux instances du même moteur ne suffisent pas comme preuves.

## Carte des travaux

| Lot et branche proposée | Tâches | Livrable et condition de sortie |
| --- | --- | --- |
| 5A · `spike/grpc-interop` | T1–T2 | Contrat, deux prototypes isolés et matrice reproductible. Décision documentée avant toute dépendance du framework. |
| 5B · `feat/grpc-unary` | T3–T5 | Réservation réellement accessible depuis un autre langage, client typé, TLS, arrêt et archive installée. |
| 5C · `feat/grpc-server-stream` | T6–T7 | Suivi de stock, pression d’écriture, annulation et libération de la portée. |
| 5D · `feat/grpc-duplex` | T8–T9 | Agrégation d’un flux client, échanges simultanés et qualification finale des quatre modes. |

Les commandes partent de la racine. Chaque tâche doit recevoir les sections « Contrat et critères communs » et « Qualification avant chaque PR » en plus des contraintes globales. `lab/` désigne `experiments/grpc-interop/`, `grpc/` désigne `packages/stele-grpc/`, `core/` désigne `packages/core/`. Les fichiers d’infrastructure du laboratoire sont exclus des archives de production.

## Contrat et critères communs

Le fichier unique `lab/proto/stele/inventory/v1/inventory.proto` déclare le package `stele.inventory.v1` et le service `Inventory`. Il reste un exemple applicatif. L’adaptateur doit accepter d’autres services sans connaître le stock.

| RPC | Entrée | Sortie | Comportement contrôlé |
| --- | --- | --- | --- |
| `Reserve` | `ReserveRequest` | `Receipt` | Une seule confirmation pour la dernière unité concurrente. |
| `WatchStock` | `StockQuery` | `stream StockLevel` | État initial puis changements autorisés jusqu’à annulation. |
| `CountStock` | `stream CountLine` | `CountSummary` | Une seule somme après la fin des envois. Flux vide accepté avec total zéro. |
| `CheckStock` | `stream StockQuery` | `stream StockLevel` | Première réponse lisible avant le second envoi. Réponses restantes après la fin des envois. |

- Le schéma de test utilise les messages `ReserveRequest(sku:string=1, quantity:uint32=2)`, `Receipt(confirmed:bool=1, optional reservation_id:string=2)`, `StockQuery(sku:string=1)`, `StockLevel(sku:string=1, available:uint32=2, revision:uint64=3)`, `CountLine(sku:string=1, quantity:uint32=2)`, `CountSummary(total:uint64=1)`. Conserver les `uint64` en `bigint` côté Stele. Valider le domaine, notamment les quantités positives et les bornes, avant tout effet.
- Chemin complet de référence `/stele.inventory.v1.Inventory/Reserve`. Autoriser l’évolution additive des messages et réserver les anciens numéros et noms supprimés. Aucun champ d’identité. Les exemples utilisent le même stock en mémoire et la même règle d’accès que la réservation HTTP de phase 4, sans importer son application ni ses paquets.
- Accepter comme [métadonnées applicatives](https://grpc.io/docs/guides/metadata/) `authorization`, `x-correlation-id`, `x-command-id` en valeur unique. Expurger les secrets, refuser les doublons ambigus et les champs d’identité forgés. Laisser au moteur les champs réservés `grpc-*`. Seul le vérificateur de confiance produit le principal. Transmettre `commandId` uniquement pour une commande authentifiée. Aucune déduplication persistante implicite.
- [Échéance](https://grpc.io/docs/guides/deadlines/) effective au plus tôt entre celle du client, le plafond local et l’expiration de l’accès. Inclure l’authentification. Proposer 5 s pour l’unaire et 60 s au total pour un flux, configurables. Utiliser le délai restant pour tout appel sortant et propager l’annulation du parent.
- Traduire les erreurs publiques de Core en [statuts gRPC](https://grpc.io/docs/guides/status-codes/) selon les correspondances `invalid → INVALID_ARGUMENT`, `denied → PERMISSION_DENIED`, `overloaded → RESOURCE_EXHAUSTED`, `unavailable → UNAVAILABLE`, `cancelled → CANCELLED`, `internal → INTERNAL`. Distinguer une échéance dépassée (`DEADLINE_EXCEEDED`), un justificatif invalide, absent ou expiré sur un appel protégé (`UNAUTHENTICATED`) et une méthode inconnue (`UNIMPLEMENTED`). Ne jamais exposer les exceptions internes.

## Étapes d’implémentation

### Task 1 — 5A, contrat et pair de référence

**Fichiers.** Créer dans `lab/` le fichier Protobuf ci-dessus, `package.json`, `bun.lock`, `buf.yaml`, `buf.gen.yaml`, `vitest.config.ts`, `python/requirements.lock`, `python/peer.py`, `scripts/generate.ts`, `scripts/reference.ts`, `tests/contract.test.ts`, `tests/baseline.binpb`, `README.md` et `.gitignore`.

**Interfaces.** `bun run --cwd experiments/grpc-interop generate` produit les clients, services et descripteurs à partir du seul fichier Protobuf. `bun run --cwd experiments/grpc-interop reference` lance les deux rôles du [pair Python](https://grpc.io/docs/languages/python/basics/) dans des processus distincts.

- [x] **1.** Écrire `preserves the service paths and streaming flags` et `round-trips an integer above 2^53`. Tester `9_007_199_254_740_993n` et le rejet d’une renumérotation incompatible.
- [x] **2.** Lancer `bun run --cwd experiments/grpc-interop test tests/contract.test.ts` avec un script `test` exécutant `bun --bun vitest run` et une configuration propre au laboratoire. Constater l’absence de descripteur généré.
- [x] **3.** Générer les liaisons Python et TypeScript avec versions exactes, plugins locaux et installation figée. Vérifier deux générations identiques et [la compatibilité du schéma](https://buf.build/docs/breaking/) contre le descripteur initial versionné `tests/baseline.binpb`. Une variante de test renumérotée doit échouer sans réécrire cette référence. Conserver les fichiers temporaires, l’environnement Python et les certificats hors Git.
- [x] **4.** Exécuter le pair Python contre lui-même sur ports éphémères. Synchroniser par un signal de disponibilité, imposer un délai de sécurité et libérer les processus dans `finally`. Exiger les quatre modes et la valeur entière exacte.
- [x] **5.** Rejouer les tests du contrat puis commit `test(grpc): define the inventory contract and reference peers`.

### Task 2 — 5A, qualification de Bun et décision

**Fichiers.** Créer `lab/candidates/grpc-js.ts`, `lab/candidates/connect-node.ts`, `lab/scripts/interop.ts`, `lab/tests/interop.test.ts`, `lab/decision.md`. Modifier [la CI](../../../.github/workflows/ci.yml) pour exécuter la qualification sur Linux et macOS, avec les dépendances de test isolées et verrouillées.

**Interfaces.** `bun run --cwd experiments/grpc-interop interop` orchestre la matrice. Chaque scénario fournit moteur, versions, système, direction, mode, résultat, statut observé et durée. Le rapport ne contient ni justificatif ni message métier. Dans le laboratoire, le script `test` exécute les tests Vitest du contrat et du banc d’essai.

- [x] **1.** Écrire les scénarios contre des connecteurs vides. Exiger l’échec si un rôle est absent, si un statut final est ignoré ou si un test est sauté. Vérifier ensuite que la commande échoue pour la raison attendue.
- [x] **2.** Pour chaque candidat, lancer un client Bun contre le serveur Python et le client Python contre le serveur Bun. Couvrir les quatre RPC en boucle locale et vérifier TLS avec une autorité éphémère, puis une autorité inconnue et un nom incorrect. Aucun justificatif ne doit atteindre le serveur en cas de refus TLS.
- [x] **3.** Vérifier les métadonnées initiales et finales, le statut non nul après une réponse partielle, l’expiration avant et pendant l’appel, l’annulation dans chaque sens, la lecture lente, la fin du seul sens d’écriture et la réutilisation du port. Simuler une perte après mutation et compter les exécutions. Vérifier la désactivation des [nouvelles tentatives](https://grpc.io/docs/guides/retry/) et la limite avant désérialisation.
- [x] **4.** Répéter trois fois chaque couple direction et mode sur Linux et macOS. Isoler un défaut Bun d’un défaut du pair avec la même sonde sous Node. Rejeter tout candidat avec échec fonctionnel, fuite, dépendance à une API privée ou contournement de TLS. À égalité, retenir la génération la plus simple puis le coût mesuré le plus faible.
- [x] **5.** Consigner dans [`decision.md`](../../../experiments/grpc-interop/decision.md) les versions, résultats, limites et commande de reproduction. Conserver les résultats du candidat rejeté. Utiliser une première exécution de la PR 5A pour recueillir les deux plateformes, puis figer le choix sur cette PR. La CI doit ensuite exiger une matrice complète et verte pour le moteur retenu. Si aucun ne satisfait les critères, livrer le diagnostic 5A et réexaminer la stratégie avec l’utilisateur avant 5B. Commit `test(grpc): qualify Bun against independent gRPC peers`.

### Task 3 — 5B, relier les méthodes générées aux opérations

**Fichiers.** Créer dans `grpc/` `package.json`, `tsconfig.json`, `LICENSE`, `README.md`, `src/index.ts`, `src/method.ts`, `src/codec.ts`, `tests/method.test.ts` et `tests/types.ts`. Modifier `bun.lock`, `vitest.config.ts` et le générateur du laboratoire pour produire un exemple sous `grpc/examples/generated/`.

**Interfaces.** `RpcMethod<I,O,K>` associe le chemin, la cardinalité `K`, les codecs générés et les conversions validées entre Protobuf et objets métier. `K` vaut `"unary"`, `"server"`, `"client"` ou `"bidi"` selon le descripteur. `unary(method: RpcMethod<I,O,"unary">, binding: OperationBinding<I,O>): GrpcRoute`. Exporter les contrats serveur depuis `stele-grpc` et le client depuis `stele-grpc/client` en T5.

- [x] **1.** Écrire `rejects duplicate paths and mismatched methods before bind` et des tests de types pour entrée, réponse et cardinalité incompatibles. Tester quantité nulle, valeur entière trop grande, identifiant absent sur un refus ou sur une confirmation et message incomplet. Seul le refus peut omettre l’identifiant.
- [x] **2.** Lancer `bun --bun vitest run packages/stele-grpc/tests/method.test.ts`. Constater l’absence de déclaration exploitable.
- [x] **3.** Installer seulement le moteur retenu. Construire les routes depuis les descripteurs générés. Séparer chemin RPC et nom d’opération. Refuser les doublons ambigus et les conversions avec perte. Tester un deuxième service sans dépendance au stock.
- [x] **4.** Rejouer le test, `bun run --cwd packages/stele-grpc typecheck` et la génération depuis un répertoire vide. Exiger zéro différence pour les sources générées suivies. Commit `feat(grpc): bind generated unary methods to Stele operations`.

### Task 4 — 5B, écouteur unaire, identité et erreurs

**Fichiers.** Créer `grpc/src/{adapter,server,metadata,status}.ts` et `grpc/tests/{server,auth,status}.test.ts`. Compléter `grpc/src/index.ts`.

**Interfaces.** `grpc(options: GrpcOptions): TransportDefinition` utilise `defineTransport`, un manifeste et `endpoint: { kind: "listener", port }`. Options obligatoires `name`, `port`, `routes: readonly GrpcRoute[]`, `authenticate: "public" | ((credential: string, signal: AbortSignal) => Promise<SessionGrant>)`. Options facultatives `hostname`, `tls`, `onBound(port)`, `maxInFlight`, `maxMessageBytes`, `maxMetadataBytes` et `timeoutMs`.

- [ ] **1.** Écrire `isolates principals on one channel`, `rejects before admission` et `releases a late bind`. Tester port occupé, authentification suspendue, identité injectée, refus de politique, annulation et panne d’écoute. Tester les six erreurs de Core et les statuts spécifiques du contrat.
- [ ] **2.** Lancer `bun --bun vitest run packages/stele-grpc/tests`. Vérifier l’échec du nouveau serveur, T3 restant vert.
- [ ] **3.** Créer une instance par exécution. Réserver la capacité avant vérification, recontrôler `host.accepting?.()` et l’échéance après chaque attente. Envoyer uniquement les données métier sérialisables à `host.dispatch`, avec `principal`, `correlationId`, `commandId`, `signal` et `deadlineMs` validés. Tester la limite exacte et un octet de trop dans les deux sens. Vérifier qu’un message excessif ne parvient pas au décodeur et qu’un flux HTTP/2 fragmenté ne produit qu’un appel.
- [ ] **4.** Au retrait, refuser les nouveaux RPC y compris sur un canal existant. Annuler les vérifications, préserver les appels admis jusqu’au budget d’arrêt et suivre les tâches non coopératives. Tester une coupure de client sans perte de disponibilité et une perte d’écouteur avec `host.fatal`. Libérer ports, canaux et temporisateurs une seule fois. Vérifier `host.sessionMetrics` pour les connexions, les files et les rejets avant distribution. Ne pas recompter les résultats déjà mesurés par Core.
- [ ] **5.** Vérifier les tests T4 et le client Python contre ce véritable serveur Stele. Exiger zéro entrée métier sur refus et un seul statut terminal par appel. Commit `feat(grpc): serve authenticated unary calls through Core`.

### Task 5 — 5B, client typé, réservation et première archive

**Fichiers.** Créer `grpc/src/client.ts`, `grpc/examples/reservation.ts`, `grpc/tests/{client,reservation}.test.ts`, `grpc/tests/consumer.ts.txt` et `grpc/scripts/{load,measure}.ts`. Raccorder `lab/scripts/interop.ts` au véritable adaptateur en mode `--target stele`. Compléter `grpc/package.json`, `grpc/README.md`, `CHANGELOG.md` et [le vérificateur de paquets](../../../packages/core/scripts/verify-package.ts).

**Interfaces.** `connectGrpc(options: GrpcClientOptions): Promise<GrpcClient>`, `client.unary<I,O>(method: RpcMethod<I,O,"unary">, input: NoInfer<I>, options?: CallOptions): Promise<O>`, `client.close(): Promise<void>`. `CallOptions` porte signal, délai, justificatif, corrélation et identifiant de commande. `GrpcError` porte le statut gRPC et `indeterminate: boolean`. `GrpcClientOptions` comprend `hostname`, `port`, `tls?`, `timeoutMs?`, `maxInFlight?`, `maxMessageBytes?` et `maxMetadataBytes?`. Le client généré de l’exemple expose `inventory.reserve(request, options)` et partage le canal contrôlé par Stele.

- [ ] **1.** Écrire `does not replay a committed reservation` et `shares the last unit across HTTP and gRPC`. Couper la réponse après mutation et exiger un seul effet. Vérifier deux locataires, le même refus HTTP, RPC et `unaryHarness`, et une seule réservation gagnante entre `app.fetch()` et un véritable client RPC.
- [ ] **2.** Lancer les tests du paquet avant client. Constater l’échec, puis utiliser le client généré, une ouverture partagée à la demande et une fermeture idempotente. Vérifier la chaîne et le nom du certificat avant transmission du justificatif. Tester annulation avant émission, échéance distante et sortie invalide.
- [ ] **3.** Signaler une issue incertaine dès qu’une commande a pu atteindre le serveur sans confirmation fiable. Une validation locale refusée avant émission est définitive. N’ajouter ni file de rejeu ni répétition à la reconnexion.
- [ ] **4.** Installer les archives dans un consommateur isolé, sans alias. Vérifier le client généré et un vrai appel depuis ces archives, les types positifs et négatifs, l’absence du pilote chez Core seul et le rejet d’une archive privée renommée. Rejouer la matrice unaire contre le véritable adaptateur dans les deux directions.
- [ ] **5.** Lancer `bun run packages/stele-grpc/examples/reservation.ts` et la qualification 5B. Exiger une confirmation, une seule ouverture de canal par service et aucune ressource résiduelle. Commit `feat(grpc): ship typed unary calls and a shared reservation example`.

### Task 6 — 5C, conserver la portée pendant un flux

**Fichiers.** Créer `core/application/stream-dispatch.ts`, `core/__tests__/stream-dispatch.test.ts` et `packages/stele-transport/tests/streams.test.ts`. Modifier `core/application/{transport-contract,transport-registry,operation-dispatch,transport-runtime}.ts`, `core/index.ts`, `packages/stele-transport/src/testing.ts`, les deux README et les tests de consommateurs installés. Mettre à jour `core/scripts/verify-package.ts`, les notes de migration et `CHANGELOG.md`.

**Point de départ.** Le [répartiteur actuel](../../../packages/core/application/operation-dispatch.ts) copie l’entrée via `node:v8`, puis libère la portée à la fin de `handle`. Passer un itérateur à travers cette copie ou rendre un générateur après fermeture de la portée compromettrait l’isolation et le nettoyage.

**Interfaces proposées.** `streamOperation({ name, parse, handler, access })` produit un `StreamBinding<I,O>` qui étend `OperationBinding<I,O>` et porte un marqueur de flux. Le registre conserve la distinction dans les deux sens. `StreamHandler<I,O>` étend `Service` et expose `handle(call: OperationStream<I,O>, ctx: OperationContext): Promise<void>`. Le gestionnaire lit `call.input: AsyncIterable<I>` et attend `call.send(output: O): Promise<void>`. `TransportHost.dispatchStream?(name: string, io: OperationStream<unknown,unknown>, meta?: OperationMeta): Promise<void>` reçoit la source brute et une écriture attendue. Les adaptateurs existants peuvent ignorer ce point d’entrée facultatif. Aucune classe gRPC dans Core.

- [ ] **1.** Écrire `keeps scope through the last write` et `retains a cancelled stream until cleanup`. Bloquer l’écriture puis le nettoyage. Vérifier une portée, un seul nettoyage, zéro libération anticipée et le partage du plafond entre appels unaires et flux.
- [ ] **2.** Lancer `bun --bun vitest run packages/core/__tests__/stream-dispatch.test.ts packages/stele-transport/tests/streams.test.ts`. Vérifier l’échec de la déclaration de flux.
- [ ] **3.** Distinguer les liaisons dans le registre et refuser le mauvais répartiteur avant tout effet. Réutiliser la comptabilité de l’[OperationDispatcher](../../../packages/core/application/operation-dispatch.ts) et la même admission. Suivre la lecture, les écritures et le nettoyage dans `scope.run`. Copier chaque valeur métier, jamais la source ni les fonctions d’entrée et sortie.
- [ ] **4.** Pour un flux protégé, exiger `access: { open: Component<OperationPolicy<void>>, message: Component<OperationPolicy<I>> }`. Autoriser l’ouverture avant le gestionnaire, puis valider et autoriser chaque entrée avant de la livrer. Pour un flux public, déclarer `access: "public"`. Pour un abonnement serveur, contrôler la ressource demandée avant toute émission. Refuser toute écriture après terminaison. Tester le refus au milieu du flux, l’annulation de la lecture et la fermeture du producteur dans `finally`.
- [ ] **5.** Ajouter `streamHarness` dans `stele-transport/testing` avec les mêmes politiques et des tests d’archives pour les nouvelles interfaces. Rejouer les tests ci-dessus, `operation-dispatch`, `operation-scope`, `transport-registry`, `transport-runtime` et les pilotes existants. Un hôte sans `dispatchStream` doit encore servir l’unaire et refuser un flux déclaré dès l’ouverture. Commit `feat(core): keep streaming operations scoped through completion`.

### Task 7 — 5C, suivre le stock depuis le serveur

**Fichiers.** Créer `grpc/src/{stream,flow-control}.ts`, `grpc/examples/watch-stock.ts`, `grpc/tests/{server-stream,backpressure}.test.ts`. Étendre les routes, le serveur, le client, le consommateur et la documentation de 5B. Ajouter les limites `maxQueuedMessages` et `maxQueuedBytes` au client et au serveur.

**Interfaces.** `serverStream(method, binding)` lie un `RpcMethod<I,O,"server">` à un `StreamBinding<I,O>`. `client.serverStream<I,O>(method: RpcMethod<I,O,"server">, input: NoInfer<I>, options?: CallOptions): AsyncIterable<O>` libère l’appel sur `return()`. Le serveur reçoit une seule entrée. `call.send` attend la capacité du transport.

- [ ] **1.** Écrire `stops producing for a slow reader` et `keeps non-OK trailers after valid messages`. Faire lire un seul événement puis quitter la boucle. Exiger l’annulation côté serveur, la fin de l’abonnement et la disponibilité d’un appel unaire voisin.
- [ ] **2.** Lancer `bun --bun vitest run packages/stele-grpc/tests`. Vérifier que les nouveaux tests échouent sur la cardinalité manquante.
- [ ] **3.** Implémenter `WatchStock` avec une source locale bornée. Suspendre la production sous pression, limiter aussi les octets et terminer par `RESOURCE_EXHAUSTED` si la source ne peut ralentir. Sur retrait, signaler la fin au producteur. Sur [annulation](https://grpc.io/docs/guides/cancellation/) ou expiration de l’accès, interrompre les lectures et écritures en attente. Tester le [contrôle de flux](https://grpc.io/docs/guides/flow-control/) du moteur sans continuer à remplir une file applicative. Tester les deux limites séparément et un consommateur qui ne lit plus.
- [ ] **4.** Vérifier sur Bun et avec Python l’état initial, les changements ordonnés, le refus inter-locataires, le statut final, la fin anticipée et le redémarrage. Qualifier l’archive et les performances 5C. Commit `feat(grpc): stream stock changes with bounded flow control`.

### Task 8 — 5D, flux client et échanges bidirectionnels

**Fichiers.** Créer `grpc/src/duplex.ts`, `grpc/examples/count-stock.ts`, `grpc/examples/check-stock.ts`, `grpc/tests/{client-stream,duplex}.test.ts`. Étendre les liaisons, le client, le serveur, les tests de types et l’archive.

**Interfaces.** `clientStream(method, binding)` et `bidi(method, binding)` associent les cardinalités `"client"` et `"bidi"`. `client.clientStream<I,O>(method: RpcMethod<I,O,"client">, input: AsyncIterable<NoInfer<I>>, options?: CallOptions): Promise<O>`. `client.bidi<I,O>(method: RpcMethod<I,O,"bidi">, options?: CallOptions)` expose `send(input: I): Promise<void>`, `end(): Promise<void>`, `responses: AsyncIterable<O>` et `cancel(): void`.

- [ ] **1.** Écrire `returns one total after half-close` et `reads replies while input remains open`. Tester zéro entrée, trois lignes dont le total est connu, refus d’une ligne, zéro ou deux réponses illégales à un flux client et annulation pendant une écriture bloquée.
- [ ] **2.** Lancer les tests du paquet et constater l’absence de ces deux méthodes. Implémenter `CountStock` avec accumulation bornée, sans mémoriser le flux complet. Rejeter les dépassements de `uint64`. Valider exactement une réponse finale.
- [ ] **3.** Implémenter `CheckStock` avec lecture et écriture indépendantes. Rendre `end()` idempotent et interdire tout nouvel envoi après celui-ci. Une fin d’écriture laisse la lecture ouverte. Une annulation arrête les deux sens. Fermer les itérateurs, libérer les attentes et transmettre un seul statut final.
- [ ] **4.** Rejouer les deux directions contre Python, avec alternance puis émission simultanée. Vérifier le plafonnement des files et l’absence d’interblocage quand un sens ralentit. Commit `feat(grpc): support client streams and bidirectional calls`.

### Task 9 — 5D, arrêt mixte et qualification finale

**Fichiers.** Créer `grpc/tests/mixed.test.ts`. Compléter `grpc/scripts/{load,measure}.ts`, `grpc/tests/consumer.ts.txt`, `grpc/README.md`, `CHANGELOG.md`, `lab/scripts/interop.ts` et les contrôles CI. Utiliser TCP et UDP uniquement comme dépendances de développement pour les essais mixtes. Modifier `grpc/package.json` et `bun.lock` en conséquence.

**Interfaces.** `bun run --cwd experiments/grpc-interop interop --target stele` vérifie les modes livrés. `bun run packages/stele-grpc/scripts/measure.ts` compare les deux processus HTTP.

- [ ] **1.** Écrire `rolls back HTTP TCP UDP and gRPC` et `drains all four RPC modes`. Tester séparément un port occupé à l’ouverture et la perte d’un écouteur déjà actif. Vérifier retrait de disponibilité, réutilisation des ports et isolation des anciens callbacks au redémarrage.
- [ ] **2.** Lancer `bun --bun vitest run packages/stele-grpc/tests/mixed.test.ts`. Reproduire un arrêt concurrent avec appel unaire, lecteur lent, flux entrant sans fin et duplex actif. Contrôler le refus de nouveaux appels sur canal existant, la fin du travail coopératif et l’annulation à l’échéance. Retenir une dépendance utilisée par un gestionnaire non coopératif jusqu’au second `stop()`.
- [ ] **3.** Corriger tout défaut mis en évidence dans le cycle de vie, puis rejouer les essais mixtes et la matrice complète avec les archives installées hors monorepo. Exiger les deux directions, les quatre modes, zéro test ignoré et aucune dépendance TCP ou UDP en production. Vérifier qu’un projet HTTP seul conserve ses routes et son graphe de dépendances.
- [ ] **4.** Exécuter la qualification 5D ci-dessous. Documenter les limites observées, les commandes de génération et l’évolution des contrats. Commit `test(grpc): qualify mixed shutdown and cross-language clients`.

## Qualification avant chaque PR

- **5A.** Installation figée dans le laboratoire (`bun install --cwd experiments/grpc-interop --frozen-lockfile` et environnement virtuel Python avec `pip install --require-hashes` sur le verrou), génération reproductible, tests de référence, matrice et décision par système. Les commandes `generate`, `reference`, `test` et `interop` doivent être décrites et exécutables depuis un clone propre. Vérifier que le verrou racine et les dépendances des applications sont inchangés.
- **5B à 5D.** Rejouer `bun run --cwd experiments/grpc-interop interop --target stele` avec les méthodes du lot. Sur le même hôte, relever `bun run benchmark:load --runs=3` avant et après le lot, puis `bun run benchmark:compare "$baseline" "$candidate"`. Lancer `bun run packages/stele-grpc/scripts/measure.ts` pour mesurer séparément la même route HTTP seule et avec écouteur gRPC actif dans deux processus, après 100 échauffements et trois séries de 1 000 requêtes par mode. Examiner les écarts reproductibles.
- **Charge réseau à partir de 5B.** `bun run packages/stele-grpc/scripts/load.ts` exécute 1 000 appels unaires sur dix clients, puis les flux disponibles, dont un lecteur bloqué et un client sain. Pour 5B, remplacer le flux bloqué par une opération unaire lente et vérifier la borne de capacité. Rapporter réussites, refus prévus, erreurs, p95, RSS, maximum en file, durée d’arrêt et compteurs résiduels. Exiger zéro rejeu, absence de famine du client sain et zéro appel, abonnement ou octet en attente après nettoyage. Répéter pression et arrêt trois fois sur Linux et macOS.
- **Contrôles communs.** `bun install --frozen-lockfile`, `bun run view:prepare`, `bun audit`, `bun run verify`, `git diff --check`. Conserver `bun run test:persistence`, `bun run realtime:browser`, `bun run realtime:load`, `bun run pilots:verify` et `bun run site:verify`. Dans un répertoire temporaire privé créé avec `stage=$(mktemp -d)`, exécuter `STELE_CANDIDATE_DIR="$stage" bun run packages/core/scripts/verify-package.ts`. Inspecter les manifestes, puis retirer uniquement les fichiers temporaires de cet essai. Ne laisser aucun secret, certificat ou rapport brut suivi.
- **Sortie.** Ouvrir la PR du lot vers `develop` avec résultats, commandes et limites, cases de publication décochées. Garder les tâches des lots suivants ouvertes. CQRS, persistance des commandes, Event Sourcing et génération de projets CLI restent dans leurs phases respectives.

# Stele, phase 3 — Événements locaux — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permettre à plusieurs services de réagir à une réservation confirmée, dans l’ordre prévu, sans émettre de notification si la transaction est annulée.

**Architecture:** `stele-events` fournit un service par application et des contrats typés. Une publication directe attend ses abonnés. Le parcours transactionnel recueille les événements pendant l’écriture et attend la confirmation de la transaction principale avant de les transmettre.

**Tech Stack:** Bun 1.4.2, TypeScript strict, Vitest, `stele-core`, SQLite en mémoire via `stele-database` pour les tests et la démonstration.

**Spec:** [Architecture validée](../specs/2027-01-01-multitransport-event-sourcing-design.md), sections « Exemple directeur », « Découpage et dépendances » et « Découpage des livraisons ». Le [plan de phase 2](2027-01-01-sse-et-websocket.md) fournit le scénario de réservation. Référence examinée à `704ed85` sur la [PR #35](https://github.com/progchris2/stele/pull/35).

## Global Constraints

- Hypothèse de livraison à valider avec le plan. Une branche `feat/local-events` et une PR vers `develop` après intégration de la phase 2B. Inclure ce plan dans le premier commit de cette branche. Recontrôler le diff depuis `704ed85` avant de coder. Conserver les versions existantes et le statut privé des extensions expérimentales.
- Uniquement des imports publics. Classes et `static inject`. Aucun changement de comportement de Core, du pilote SQL ou des clients SSE et WebSocket. Fonctionnement local sans base ni écoute réseau obligatoire.
- La publication est attendue par son appelant. Aucune file de fond, persistance implicite, relance automatique ou diffusion interprocessus. Une panne entre commit et notification peut perdre un événement. Le journal relève de la phase 7, l’outbox et la reprise des phases 8 et 9.
- Les chemins abrégés dans les tâches sont relatifs à `packages/stele-events/`. Les commandes partent de la racine. Préparer avec `bun install --frozen-lockfile` puis `bun run view:prepare`. Avant T1, relever la référence HTTP seule avec `bun run benchmark:load --runs=3` et conserver l’identifiant du rapport hors Git.
- Pour chaque tâche, observer l’échec ciblé avant le changement, puis rejouer les tests. Avant chaque commit, exiger zéro échec de `bun run --cwd packages/stele-events typecheck`, `bun run --cwd packages/stele-events lint` et `git diff --cached --check` sur les seuls fichiers de la tâche.

## Review Focus

1. Un abonné se retire, en ajoute un autre ou modifie les données pendant la diffusion. Les autres reçoivent la valeur initiale, les changements d’inscription prennent effet à la publication suivante (T1).
2. Deux abonnés échouent de façons différentes. Les suivants sont attendus et les deux causes restent accessibles dans l’ordre d’appel (T1).
3. L’application s’arrête pendant un traitement. Le travail accepté se termine et le redémarrage ne double aucun abonnement (T2, T3).
4. Une opération rejointe réussit puis la transaction principale échoue, y compris au commit. Aucun abonné ni destinataire externe ne voit la réservation (T3, T4).
5. La base a confirmé la réservation mais un destinataire échoue. Le stock reste débité une seule fois et aucune donnée privée ne passe à un autre locataire (T3, T4).

---

## Choix proposés

| Décision | Recommandation | Autre option et compromis |
| --- | --- | --- |
| Ordre et erreurs | Appeler les abonnés en série par ordre d’inscription et regrouper les erreurs à la fin. Un abonné lent retarde les suivants. | L’arrêt à la première erreur est plus simple, mais prive les abonnés suivants de l’événement. |
| Transaction | Confier la transaction principale à `events.transaction(db, work)`. Ce point d’entrée rend la frontière de commit explicite et testable. | Publier manuellement après `await db.transaction(...)` réduit l’API, mais chaque service doit garantir l’ordre et distinguer les échecs après commit. |

## Carte des travaux

| Tâche | Responsabilité | Preuve |
| --- | --- | --- |
| T1 | `src/contract.ts` et `src/local-events.ts` | Contrats typés, isolation et ordre observables |
| T2 | Service injectable et cycle de vie | Deux applications indépendantes, arrêt et reprise |
| T3 | `src/transaction.ts` | Zéro diffusion sur annulation, résultat conservé après commit |
| T4 | `examples/reservation.ts` | Une seule réservation, notification publique filtrée |
| T5 | Consommateur installé, mesures et documentation | Extension facultative et archives de production intactes |

### Task 1 — Définir les contrats et la publication locale

**Fichiers.** Créer `packages/stele-events/` avec `package.json`, `tsconfig.json`, `LICENSE`, `README.md`, `src/index.ts`, `src/contract.ts`, `src/local-events.ts`, `tests/local-events.test.ts` et `tests/types.ts`. Modifier `vitest.config.ts` et `bun.lock` à la racine.

**Interfaces.** Exporter `EventType<T>` avec `readonly name: string` et `readonly parse: (raw: unknown) => T`, `event<T>(name: string, parse: (raw: unknown) => T): EventType<T>` et `LocalEvents extends Service`. Méthodes `subscribe<T>(type: EventType<T>, handler: (data: Readonly<T>) => void | Promise<void>): () => void` et `publish<T>(type: EventType<T>, value: NoInfer<T>): Promise<void>`. Utiliser le même objet contrat pour souscrire et publier.

- [x] **1.** Reprendre la configuration stricte de [stele-transport](../../../packages/stele-transport/package.json) avec `private: true`, version initiale proposée `0.1.0`, seul export `.` et pair `stele-core@1.3.0`. Ajouter l’alias Vitest, inclure sources, tests et exemples dans TypeScript. Exécuter `bun install` et contrôler le diff du verrou.
- [x] **2.** Écrire `awaits handlers in registration order`. Bloquer A par une promesse contrôlée, vérifier `expect(trace).toEqual(["A"])`, libérer A puis attendre `["A", "B", "C"]`. Dans `collects sync and async failures`, A lève `first`, B rejette avec `second` et C réussit. Vérifier `expect(error.errors).toEqual([first, second])` et `expect(callsC).toBe(1)`.
- [x] **3.** Écrire `snapshots handlers and values` et `keeps duplicate registrations independent`. Retirer deux fois une inscription et en ajouter une pendant A. Attendre `["A","B"]` puis `["A","C"]`. Modifier un champ imbriqué côté appelant et côté A, vérifier la valeur initiale côté B. Deux contrats de même nom restent indépendants. Sans abonné, une donnée invalide ou contenant de la mémoire partagée doit encore être refusée. Vérifier qu’un envoi indépendant termine pendant que A attend. Dans `tests/types.ts`, exiger `@ts-expect-error` pour une mauvaise charge et un abonné incompatible.
- [x] **4.** Lancer `bun --bun vitest run packages/stele-events/tests/local-events.test.ts`. Vérifier que la publication attendue manque, puis isoler les assertions avec des signatures minimales.
- [x] **5.** Dans `src/contract.ts`, refuser un nom vide, figer le contrat et valider la donnée une fois. Dans `src/local-events.ts`, indexer les inscriptions par identité de contrat, prendre une copie de la liste à l’envoi et isoler les données avec `structuredClone` avant le premier `await` puis par abonné. Limiter le contrat aux primitives JSON, tableaux et objets de données simples, sans prototype métier, cycle, accesseur ni mémoire partagée. Refuser les formes non prises en charge avant la diffusion. Attendre chaque appel, puis rejeter avec `AggregateError` si nécessaire. Deux publications indépendantes peuvent progresser simultanément.
- [x] **6.** Rejouer T1 et le contrôle de types. Vérifier une publication valide sans abonné et l’absence de rejeu à une inscription tardive. Commit `feat(events): add typed ordered local publications`.

### Task 2 — Lier les abonnements au cycle de vie de l’application

**Fichiers.** Modifier `src/local-events.ts` et `tests/local-events.test.ts`. Créer `tests/lifecycle.test.ts`. S’appuyer sur [Service](../../../packages/core/application/components.ts) et [Application](../../../packages/core/application/application.ts).

**Interfaces.** `LocalEvents.start(): Promise<void>` et `LocalEvents.stop(): Promise<void>`. L’abonné est un `Service` qui injecte `LocalEvents`, s’inscrit dans `start()` et libère son inscription dans `stop()`. Les tests directs démarrent et arrêtent explicitement le service.

- [ ] **1.** Écrire `isolates applications and restarts once` avec deux applications déclarant le même contrat. Après `inspect()`, attendre `expect(starts).toBe(0)`. Publier dans A, attendre `expect([hitsA, hitsB]).toEqual([1,0])`. Arrêter puis redémarrer A, republier et attendre `[2,0]`. Simuler aussi un échec au démarrage après inscription.
- [ ] **2.** Écrire `drains accepted publications and rejects new work`. Suspendre un abonné, demander deux arrêts, vérifier `expect(stopped).toBe(false)` et le rejet d’un nouvel envoi. Libérer l’abonné en succès puis en erreur dans deux essais. Vérifier la fin des deux arrêts et la restitution de l’erreur à l’appelant.
- [ ] **3.** Lancer `bun --bun vitest run packages/stele-events/tests/lifecycle.test.ts`. Observer l’admission indue ou l’arrêt prématuré.
- [ ] **4.** Accepter les inscriptions et publications uniquement entre démarrage et fermeture. Compter le travail avant d’appeler le premier abonné, le libérer dans `finally`. Partager l’attente entre arrêts concurrents et vider les inscriptions après vidange. Ne conserver aucune requête ni identité dans le service.
- [ ] **5.** Rejouer `bun --bun vitest run packages/stele-events/tests`. Vérifier aussi un appel depuis `app.fetch()` suspendu pendant `app.stop()` et l’absence d’écoute réseau. Commit `feat(events): scope subscriptions and drain work per application`.

### Task 3 — Attendre la confirmation de la transaction principale

**Fichiers.** Créer `src/transaction.ts` et `tests/transaction.test.ts`. Modifier `src/local-events.ts`, `src/index.ts`, `package.json` et `bun.lock`. Ajouter `stele-database` comme dépendance de développement uniquement. Utiliser [DatabaseService.transaction](../../../packages/stele-database/src/database.service.ts) et son [adaptateur SQL](../../../packages/stele-database/src/bun-sql.adapter.ts).

**Interfaces.** Exporter `TransactionOwner<S>` avec `transaction<R>(work: (tx: S) => Promise<R>): Promise<R>`, `PendingEvents` avec `add<T>(type: EventType<T>, value: NoInfer<T>): void` et `LocalEvents.transaction<S,R>(owner: TransactionOwner<S>, work: (tx: S, pending: PendingEvents) => Promise<R>): Promise<R>`. Exporter `CommittedPublicationError<R> extends AggregateError` avec `readonly committed: true` et `readonly result: R`.

- [ ] **1.** Écrire `waits for the outer commit` sous SQLite `sqlite://:memory:`. Insérer une ligne via `db.withTransaction` dans le travail principal, ajouter l’événement puis lever une erreur. Attendre `expect(rows).toHaveLength(0)` et `expect(calls).toEqual([])`. Tester aussi le refus d’une transaction imbriquée et un propriétaire simulé qui rejette après le retour du travail. Vérifier `expect(error).toBe(commitFailure)` et aucun appel. Le propriétaire doit exécuter le travail une seule fois et ne résoudre qu’après commit.
- [ ] **2.** Écrire `reports failure after commit without retry`. Ajouter A puis B, faire échouer un abonné à A. Vérifier `expect(error.committed).toBe(true)`, `expect(error.result).toEqual(receipt)`, `expect(calls).toEqual(["A","B"])` et une seule ligne visible depuis un abonné. Suspendre le commit, demander l’arrêt puis le confirmer. L’envoi accepté doit se terminer avant l’arrêt.
- [ ] **3.** Écrire `isolates pending batches` avec deux transactions simulées entrelacées dont une annulée. Vérifier `expect(calls).toEqual(["committed"])`. Refuser un ajout tardif, une donnée invalide, une publication directe sur le même service pendant le travail et le 65e événement. Exiger `expect(seen).toHaveLength(64)` exactement à la limite et aucun appel pour chaque transaction rejetée. Un appel extérieur concurrent doit rester libre de publier.
- [ ] **4.** Lancer `bun --bun vitest run packages/stele-events/tests/transaction.test.ts`. Observer l’absence de frontière transactionnelle, puis confirmer qu’un envoi au retour de `work` échoue au test de rejet tardif.
- [ ] **5.** Dans `src/transaction.ts`, créer un lot par appel, limité initialement à 64 événements. Valider et copier à `add`, fermer le lot au retour du travail, abandonner le lot si le propriétaire rejette. Utiliser `owner.transaction` une seule fois. `withTransaction` peut rejoindre une transaction ouverte et son retour ne prouve aucun commit. Utiliser `AsyncLocalStorage` par instance pour refuser `publish` dans ce travail, y compris depuis un service appelé indirectement.
- [ ] **6.** Dans `src/local-events.ts`, compter la transaction et sa diffusion comme un seul travail admis. Après résolution du propriétaire, transmettre chaque événement dans l’ordre via le mécanisme interne de T1. Conserver les erreurs de chaque publication en ordre dans `CommittedPublicationError` avec le résultat métier. Propager intacte l’erreur du propriétaire si la confirmation manque. Ne jamais réexécuter le travail.
- [ ] **7.** Rejouer `bun --bun vitest run packages/stele-events/tests packages/stele-database/tests`. Vérifier que le paquet public n’importe aucun pilote. Commit `feat(events): dispatch pending events after a confirmed commit`.

### Task 4 — Prouver la séparation des données sur la réservation

**Fichiers.** Créer `examples/reservation.ts` et `tests/reservation.test.ts`. Reprendre le scénario et les noms de [la réservation de phase 2B](../../../packages/stele-websocket/examples/reservation.ts) sans modifier les extensions réseau.

**Interfaces.** Dans l’exemple, `StockReserved` porte `{ tenant: string, subject: string, sku: string, remaining: number }`. Le service `AvailabilitySubscriber` injecte `LocalEvents` et un destinataire de test `AvailabilitySink` avec `send(tenant: string, data: { sku: string, remaining: number }): Promise<void>`. Exposer `reservationDemo(sink: AvailabilitySink, overrides: readonly ServiceOverride[] = []): Application` et la route `POST /reserve` via `app.fetch()`.

- [ ] **1.** Écrire `sends one public availability per confirmed reservation`. Pour deux demandes de la dernière unité A chez `north`, exiger une seule confirmation et `expect(sent).toEqual([["north",{sku:"A",remaining:0}]])`. Vérifier que `south` garde son unité. Une session invalide ou un corps indiquant un locataire produit zéro écriture et zéro envoi.
- [ ] **2.** Écrire `does not notify on rollback` en provoquant une erreur SQL après `pending.add` avec `ServiceOverride` et une sous-classe de `DatabaseService` qui exécute une requête invalide juste avant le commit du premier achat. Vérifier `expect(sent).toEqual([])` puis la réussite du prochain achat. Dans `keeps the receipt when the sink fails`, faire rejeter `send`, attendre une confirmation et un seul diagnostic sans donnée métier dans `InMemoryLoggerAdapter`, puis vérifier que l’unité reste vendue.
- [ ] **3.** Lancer `bun --bun vitest run packages/stele-events/tests/reservation.test.ts`. Vérifier l’échec si la disponibilité contient `tenant` ou `subject`, ou si l’envoi précède le commit.
- [ ] **4.** Construire une application sans port, avec identités de démonstration résolues côté serveur et SQLite en mémoire. Accepter uniquement `{sku:"A"}` pour une session de test active, en déduire le locataire côté serveur, décrémenter conditionnellement le stock par locataire et SKU dans T3 et ajouter `StockReserved` uniquement si une ligne change. En cas de `CommittedPublicationError`, restituer le reçu et signaler l’échec de diffusion séparément.
- [ ] **5.** Inscrire `AvailabilitySubscriber` selon T2. Construire explicitement `{ sku, remaining }` et utiliser le locataire uniquement pour le routage. Exécuter le scénario avec `bun run packages/stele-events/examples/reservation.ts`, vérifier une seule notification publique puis `app.stop()` dans `finally`. Rejouer T4. Commit `feat(events): demonstrate tenant-safe stock notifications`.

### Task 5 — Qualifier le paquet installé et mesurer son coût

**Fichiers.** Créer `tests/consumer.ts.txt` et `scripts/measure.ts`. Modifier `README.md`, `tsconfig.json` pour inclure le script et [verify-package.ts](../../../packages/core/scripts/verify-package.ts).

**Interfaces.** Le consommateur importe `stele-events` et `stele-core` depuis leurs archives. Le script `bun run packages/stele-events/scripts/measure.ts` compare la même route HTTP sans extension, puis avec un abonné local attendu, dans deux processus distincts.

- [ ] **1.** Ajouter `stele-events` à l’union des noms et aux appels de `verifyExtensionPackage`, puis fournir le consommateur installé. Compiler et exécuter un abonnement, une publication puis un désabonnement. Exiger `assert.deepEqual(seen, ["A"])` après deux envois. Vérifier que le consommateur Core seul ne résout pas `stele-events` et que celui de l’extension ne résout pas `stele-database`.
- [ ] **2.** Lancer `STELE_CANDIDATE_DIR="$(mktemp -d)" bun run packages/core/scripts/verify-package.ts` avant le classement expérimental. Vérifier que la présence de l’archive privée dans les candidats fait échouer la qualification.
- [ ] **3.** Ajouter `stele-events` à `experimental`, vérifier `private: true` et rejouer T5 dans un répertoire temporaire neuf. Contrôler que l’archive privée est testée hors monorepo et absente des candidats. Vérifier qu’une copie renommée placée parmi les candidats est refusée par son manifeste.
- [ ] **4.** Documenter en anglais les deux modes, un exemple minimal sans base, les commandes de démonstration et les erreurs. Préciser qu’un `publish` direct hors de T3 est immédiat, même dans une transaction SQL ouverte séparément. Documenter les données clonables, l’ordre limité à une publication, la limite de lot et la fenêtre de perte après commit. Aucun générateur CLI nécessaire pour utiliser le service.
- [ ] **5.** Exécuter `bun run packages/stele-events/scripts/measure.ts` avec 100 appels d’échauffement puis trois séries de 1 000 requêtes séquentielles par mode sur `listen(0)`, même corps et même réponse. Rapporter nombre d’appels, nombre d’effets, p95, RSS et erreurs. Exiger un effet par appel réussi avec l’extension et zéro sans elle. Comparer les rapports HTTP de référence et du candidat via `bun run benchmark:load --runs=3` puis `bun run benchmark:compare` avec leurs deux identifiants. Examiner toute régression reproductible avant stabilisation.
- [ ] **6.** Exécuter `bun run verify`, `bun run test:persistence` sur des services jetables, `bun run realtime:browser`, `bun run realtime:load`, `bun run pilots:verify` et `bun run site:verify`. Vérifier les 900 réponses rapides sans doublon et l’absence de session résiduelle en phase 2B. Consigner les contrôles manquants, garder les rapports hors Git et vérifier `git diff --check`. Commit `test(events): qualify the installed extension and measure delivery cost`.

## Critère de sortie

Une réservation annulée n’atteint aucun abonné. Une réservation confirmée produit une disponibilité filtrée pour son seul locataire. Si un abonné échoue, les autres terminent, l’appelant distingue la confirmation de l’échec de diffusion et la commande n’est jamais rejouée automatiquement. L’application redémarre sans doublon. Le paquet installé fonctionne sans pilote SQL et Core seul conserve ses dépendances et son comportement.

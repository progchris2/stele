# Socle multitransport de Stele · Phase 1 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permettre à une application Stele d’exécuter deux adaptateurs de test, seuls ou avec HTTP, en partageant ses services tout en isolant chaque opération.

**Architecture:** Core possède l’admission, l’injection et le cycle de vie de l’application. Une extension facultative fournit les outils de déclaration, les clients de test et deux adaptateurs en mémoire. Un écouteur de test sur la boucle locale vérifie les échecs réels de réservation de port.

**Tech Stack:** Bun 1.4.2, TypeScript strict, Vitest exécuté par Bun, API Web `AbortSignal` et `Response`, espaces de travail Bun. Aucune nouvelle bibliothèque réseau.

**Spec:** [Architecture validée](../specs/2027-01-01-multitransport-event-sourcing-design.md), sections « Contrats de transport » et « Découpage des livraisons ». Point de départ du code `66c994c`.

## Bilan de la phase 1

Les huit lots sont implémentés et ont fait l’objet de revues indépendantes. La vérification complète du 1er janvier 2027 a réussi avec Redis et MongoDB temporaires, soit 1 325 tests sur 124 fichiers, sans exclusion. Les contrôles du site, des projets générés et des archives installées hors du monorepo ont réussi. L’archive expérimentale reste exclue de la publication.

L’[exemple de réservation](../../../packages/stele-transport/README.md) est exécuté par le contrôle des archives. Le [guide Core](../../../packages/core/README.md) décrit les modes de démarrage et le retrait des écouteurs. Appeler `stop()` après un démarrage interrompu pour récupérer une éventuelle erreur tardive de nettoyage avant de redémarrer.

## Global Constraints

- Conserver les classes TypeScript, `static inject`, les fournisseurs et les points d’entrée de Core. Aucun décorateur, import interne de Core depuis une extension ou dépendance de Core vers un pilote.
- Par défaut, `start()` reste en mémoire et `listen(port?)` active HTTP. `inspect()` garde son type `Promise<RouteCatalog>`. Préserver les requêtes en mémoire, les sondes, les métriques et les flux suivis par `ctx.track`.
- Chaque écouteur requis qui signale une perte définitive provoque le retrait global et l’arrêt. Toutes les nouvelles opérations déclarent une politique partagée ou un accès public explicite.
- La clé d’idempotence est commune aux transports. La phase 1 établit son identité et sa propagation. La déduplication atomique, l’empreinte métier et le résultat persistant arrivent avec le journal en phase 7. Aucune répétition automatique.
- La phase 2 couvre SSE puis WebSocket, les clients navigateur, la reprise et les groupes. TCP, UDP, gRPC, brokers, CQRS et Event Sourcing suivent leurs phases respectives. Aucune publication npm, modification du workflow de release ou génération CLI dans ce lot expérimental.

## Review Focus

1. Une dépendance indirecte à `HttpContext` dans un gestionnaire de message échoue à la compilation du graphe, avant toute écoute (T2).
2. Une opération protégée est refusée aussi via le client en mémoire, même si sa charge utile prétend contenir une identité privilégiée (T3 et T6).
3. Un adaptateur finit de démarrer après expiration du délai. Il est libéré sans jamais accepter de trafic (T4 et T7).
4. Une panne provenant d’une ancienne exécution ne peut pas arrêter une application qui a redémarré (T7).
5. Un gestionnaire ignore l’annulation ou un flux HTTP reste actif. Le premier arrêt ne détruit pas les services utilisés et le second termine le nettoyage (T7).

---

## Carte des fichiers et ordre des travaux

Tous les chemins partent de la racine. Les répertoires indiqués dans les tâches servent de préfixes aux fichiers. Les chemins nouveaux font partie du plan.

| Lot | Fichiers principaux | Responsabilité | Dépend de |
| --- | --- | --- | --- |
| T1 | `packages/core/application/transport-contract.ts`, `transport-registry.ts` | Déclarations et validation statique | — |
| T2 | `packages/core/application/injection.ts` | Durée de vie par opération | — |
| T3 | `packages/core/application/operation-dispatch.ts` | Autorisation, limites et exécution | T1, T2 |
| T4 | `packages/core/application/transport-runtime.ts` | Acquisition, admission, retrait et nettoyage | T1, T3 |
| T5 | `packages/core/application/application.ts`, `packages/core/transport.ts` | Intégration du serveur HTTP et des modes | T4 |
| T6 | `packages/stele-transport/src/` | Extension facultative et clients typés de test | T5 |
| T7 | `packages/core/integration-tests/` | Pannes réelles, arrêt et redémarrage | T5, T6 |
| T8 | `packages/core/scripts/verify-package.ts`, guides et consommateurs | Contrat public hors monorepo | T7 |

Un commit par tâche, avec uniquement ses fichiers. Écrire le test avant le code, constater le défaut attendu puis repasser le même test au vert. Les noms des tests ci-dessous servent de filtres Vitest. Les commandes se lancent à la racine. Commencer sur une branche de travail issue de la révision contenant ce plan et une copie de travail propre. Exécuter `bun install --frozen-lockfile` puis `bun run view:prepare`. Avec Docker disponible, lancer `bun run benchmark:load --runs=3` avant T1 et conserver le relevé HTTP de référence pour T8.

## T1 — Déclarer les adaptateurs et rejeter les configurations invalides

**Fichiers.** Créer les deux fichiers T1 de la carte et `packages/core/__tests__/transport-registry.test.ts`. Modifier `packages/core/router/router.ts`. Réutiliser `packages/core/application/extension.ts` sans changer la version du contrat d’extension existant.

**Entrées et sorties.** Le registre reçoit des déclarations immuables et un manifeste par extension. Le noyau expose à terme les types suivants. Les définitions restent internes jusqu’au raccordement en T5.

```ts
type Principal = Readonly<{ tenant: string; subject: string }>
type OperationContext = Readonly<{
  id: string; transport: string; operation: string; correlationId: string
  principal?: Principal; commandId?: string; deadlineMs?: number
  signal: AbortSignal; draining: AbortSignal
}>
type OperationMeta = Partial<Pick<OperationContext,
  "principal" | "commandId" | "correlationId" | "deadlineMs" | "signal">>
type Access<I> = "public" | Component<OperationPolicy<I>>
declare const bindingTypes: unique symbol
interface OperationBinding<I = unknown, O = unknown> {
  readonly name: string
  readonly [bindingTypes]: readonly [I, O]
}
interface TransportInstance {
  open(): Promise<void>
  withdraw(): void
  close(): Promise<void>
  hasPendingWork(): boolean
}
interface TransportDefinition {
  readonly name: string
  readonly manifest: ExtensionManifest
  readonly endpoint: { kind: "local" } | { kind: "listener"; port: number }
    | { kind: "http"; path: string }
  readonly operations: readonly OperationBinding[]
  create(host: TransportHost): TransportInstance
}
```

- [x] **1.** Écrire `rejects invalid declarations before creation`. Pour un nom vide ou dupliqué, un manifeste incompatible, deux opérations homonymes dans le même adaptateur, deux ports fixes identiques ou deux chemins HTTP identiques, vérifier `expect(compile).toThrow()` et `expect(created).toBe(0)`. Accepter deux ports éphémères `0` et la même opération sur deux transports.
- [x] **2.** Lancer `bun --bun vitest run packages/core/__tests__/transport-registry.test.ts`. Le nouveau registre manque.
- [x] **3.** Dans `transport-contract.ts`, définir `OperationHandler<I,O>` et `OperationPolicy<I>` comme classes abstraites dérivant de `Service`. Leurs méthodes sont `handle(input: I, ctx: OperationContext): Promise<O>` et `allows(input: I, ctx: OperationContext): Promise<boolean>`. La fabrique `operation<I,O>(spec: { name: string; parse(raw: unknown): I; handler: Component<OperationHandler<I,O>>; access: Access<I> }): OperationBinding<I,O>` garde les classes et le parseur dans une fermeture interne. Le symbole privé sert uniquement au typage. Vérifier la provenance des liaisons et refuser une imitation créée en JavaScript.
- [x] **4.** Définir `TransportHost` avec `mode: "memory" | "network"`, `signal: AbortSignal` pour interrompre une acquisition, `draining: AbortSignal`, `dispatch(operation: string, input: unknown, meta?: OperationMeta): Promise<unknown>` et `fatal(error: Error): void`. `OperationMeta` contient les champs facultatifs de contexte et le signal appelant. Le nom du transport et l’identifiant d’opération viennent de Core. Seul l’adaptateur authentifié peut fournir le principal.
- [x] **5.** Dans `transport-registry.ts`, implémenter `compileTransports(defs: readonly TransportDefinition[], router: HttpRouter): TransportRegistry`. Le registre interne conserve les définitions validées dans l’ordre et indexe leurs opérations par nom. Utiliser `assertCoreCompatibility`, copier et figer les déclarations, vérifier les méthodes de prototype, les noms et les ports entiers de 0 à 65535. Réserver les chemins HTTP littéraux absolus. Extraire du routeur sa recherche sans exécution dans `Router.matches(method: "GET" | "HEAD", path: string): boolean`. Tester que `/stock/42` entre en conflit avec `GET /stock/:id`, ainsi qu’avec `HEAD /stock/42`. Vérifier les ports effectifs et le mode en T5.
- [x] **6.** Rejouer le test T1 et `bun run --cwd packages/core typecheck`. Les deux passent. Commit `feat(core): validate transport declarations before startup`.

## T2 — Partager la gestion des portées sans fabriquer de requête HTTP

**Fichiers.** Modifier `packages/core/application/injection.ts`. Ajouter `packages/core/__tests__/operation-scope.test.ts`. Conserver la couverture de `packages/core/__tests__/scopes.test.ts`.

**Interface.** Le graphe fournit `prepareOperation<T extends Service>(type: Component<T>): RouteBinding<T>` et `operation(): OperationScope`. Le contexte est passé à la méthode métier. Il ne devient pas un nouveau fournisseur global.

- [x] **1.** Écrire `isolates concurrent operation scopes` avec deux promesses contrôlées. Vérifier `expect(a.shared).toBe(b.shared)`, `expect(a.local).not.toBe(b.local)`, deux résolutions identiques dans une opération et l’ordre inverse des arrêts. Ajouter `rejects transitive HttpContext` via un fournisseur transitoire et `rolls back a failing scoped start`.
- [x] **2.** Lancer `bun --bun vitest run packages/core/__tests__/{operation-scope,scopes}.test.ts`. Seuls les nouveaux cas échouent initialement.
- [x] **3.** Extraire de `RequestScope` une base interne commune qui conserve le cache, les services empruntés, la liste des démarrages et leur libération inverse. Conserver le traitement de `BufferedResponse`, `getResponseWork` et `trackResponseWork` dans `RequestScope.run`.
- [x] **4.** Propager un marqueur `requiresHttpContext` depuis le plan du contexte HTTP à travers les dépendances compilées. Le vérifier dans `prepareOperation`. Les fournisseurs `.request()` indépendants de HTTP vivent une fois par message. Les singletons et les remplacements existants restent partagés.
- [x] **5.** Implémenter `OperationScope.run<T>(work: () => Promise<T>): Promise<T>` et `get<T>(binding: RouteBinding<T>): Promise<T>`. Terminer la libération même sur rejet. Si travail et fermeture échouent, conserver les deux erreurs. Rejouer T2 et le test d’arrêt HTTP `bun --bun vitest run packages/core/integration-tests/application-drain.integration.test.ts`. Commit `refactor(core): share scoped service ownership across operations`.

## T3 — Unifier le passage des messages et les contrôles d’accès

**Fichiers.** Créer `packages/core/application/operation-dispatch.ts` et `packages/core/__tests__/operation-dispatch.test.ts`. Compléter `transport-registry.ts`, `transport-contract.ts` et `packages/core/services/metrics-registry.ts`.

**Interface.** `OperationDispatcher` compile les liaisons T1 avec le graphe T2, avant le démarrage des singletons. Il fournit `dispatch` au format T1, `withdraw(): void`, `abort(reason: Error): void`, `settled(): Promise<void>` et `hasPendingWork(): boolean` par instance.

- [x] **1.** Écrire `denies spoofed identities before handler invocation`. Vérifier le refus d’une opération sans politique à la compilation, d’une identité falsifiée dans la charge et d’une politique qui lève une exception. Vérifier `expect(handlerCalls).toBe(0)` et la libération des services de politique. Pour les singletons, tester l’absence d’appel métier, leur construction pouvant être anticipée.
- [x] **2.** Ajouter `propagates command identity across transports`. Comparer les tuples `[tenant, subject, operation, commandId]` d’un appel ponctuel et d’un message. Changer le locataire, vérifier que les tuples diffèrent. Vérifier les identifiants de corrélation, deux identifiants d’exécution distincts et zéro nouvelle tentative après erreur.
- [x] **3.** Ajouter `bounds concurrent operations and honors cancellation`. Fixer la limite à 1, bloquer le premier appel, vérifier le refus immédiat du suivant. Une échéance passée empêche l’appel. Un traitement annulé qui continue compte toujours dans le travail en cours. Lancer `bun --bun vitest run packages/core/__tests__/operation-dispatch.test.ts` et constater l’absence du répartiteur.
- [x] **4.** Résoudre dans cet ordre admission, opération déclarée, validation, politique puis gestionnaire. Une opération sans `access` est invalide même en JavaScript. Pour une politique protégée, refuser une identité absente. Exiger une identité stable pour toute clé de commande. Employer le même nom métier sur les deux transports. Les guards HTTP actuels continuent de fonctionner indépendamment.
- [x] **5.** Fixer `deadlineMs` comme instant Unix en millisecondes. Combiner annulation appelante et expiration, libérer les minuteries, suivre toute promesse jusqu’à la fin du nettoyage. Ajouter `maxInFlight?: number` par déclaration, entier positif, valeur initiale proposée 64, sans file d’attente. Distinguer erreurs d’entrée, refus, surcharge, indisponibilité, annulation et erreur interne. Ne jamais transmettre de trace interne au client.
- [x] **6.** Compter appels actifs, refus, erreurs et durées par transport déclaré, avec catégories fermées. Vérifier que les données, identités et noms d’opérations inconnus n’apparaissent pas dans les métriques. Rejouer T1 à T3 au vert. Commit `feat(core): enforce policy and admission for every transport operation`.

## T4 — Coordonner les écouteurs d’une exécution

**Fichiers.** Créer `packages/core/application/transport-runtime.ts` et `packages/core/__tests__/transport-runtime.test.ts`. Réutiliser `packages/core/services/deadline.ts`.

**Interface.** Un `TransportRuntime` par exécution reçoit le registre, les répartiteurs, le signal de retrait et le rappel de panne du propriétaire. Il expose `open(mode: "memory" | "network"): Promise<void>`, `activate(): void`, `accepting(): boolean`, `withdraw(): void`, `close(deadline: number): Promise<void>` et `hasPendingWork(): boolean`. L’échéance interne est un instant monotone selon `performance.now()`.

- [x] **1.** Écrire `rolls back partial acquisition in reverse`. Le second adaptateur réserve une ressource puis rejette son démarrage. Vérifier `expect(closed).toEqual(["second", "first"])`. Un appel avant activation doit échouer sans invoquer le gestionnaire. Ajouter `closes a late acquisition after withdrawal` en retardant `open` avec une promesse contrôlée.
- [x] **2.** Lancer `bun --bun vitest run packages/core/__tests__/transport-runtime.test.ts`. Constater l’absence du coordinateur.
- [x] **3.** Créer les instances dans l’ordre déclaré. Enregistrer chaque instance avant son `open`. La fabrique est synchrone et sans effet de bord. Créer un hôte lié à l’instance, activer toutes les admissions en une seule transition après le dernier succès. Après tout `await`, vérifier le retrait. Une expiration interrompt l’attente du demandeur et conserve la propriété des acquisitions tardives.
- [x] **4.** Fermer l’admission de tous les répartiteurs avant tout arrêt asynchrone. Signaler le retrait à toutes les instances, puis attendre la fin des opérations et la libération inverse des ressources dans le temps restant. À expiration, annuler les opérations et conserver les références aux travaux actifs. Un nouvel appel de fermeture rejoint la fermeture en cours ou reprend les seules ressources restantes. Agréger les causes sans perdre l’erreur initiale.
- [x] **5.** Vérifier `expect(runtime.hasPendingWork()).toBe(false)` après nettoyage, y compris si un retrait a levé une erreur. Rejouer T4. Commit `feat(core): coordinate transport acquisition and rollback`.

## T5 — Brancher le socle sur Application et HTTP

**Fichiers.** Modifier `packages/core/application/application.ts`, `packages/core/transport.ts`, `packages/core/index.ts`. Créer `packages/core/__tests__/application-transports.test.ts`. Réutiliser les classes de `packages/core/modules/composite-application-module.ts` et `packages/core/services/readiness.ts`.

**Interface.** Ajouter `ApplicationOptions.transports?: readonly TransportDefinition[]` et `ApplicationOptions.httpListen?: boolean` avec valeurs par défaut `[]` et `true`. Préserver l’option existante `transport?: HttpTransportOptions`. Publier les contrats T1, les classes de politique et de gestionnaire et la fabrique `operation` depuis `stele-core`. Le registre, le graphe et le coordinateur restent internes.

- [x] **1.** Écrire `preserves HTTP defaults and separates memory from network` avec la matrice ci-dessous. Lancer `bun --bun vitest run packages/core/__tests__/application-transports.test.ts`. Le compteur d’ouverture des adaptateurs manque.
- [x] **2.** Compiler les déclarations et l’injection dans `Application.compile()` avant de constituer la liste des services. `inspect()` valide aussi les déclarations et garde uniquement les routes HTTP dans son résultat. Construire de nouvelles instances dans chaque exécution, jamais lors de l’inspection. À l’appel de `listen()`, vérifier les collisions avec les ports actifs de HTTP et des métriques en tenant compte du port explicite, de `PORT`, de `METRICS_PORT` et du cas `0`. Refuser un port HTTP explicite avec `httpListen: false`, une écoute sans aucun écouteur et un adaptateur HTTP sans serveur HTTP. En phase 1, le type `http` permet de tester les réservations de chemins. Rejeter explicitement toute tentative de le mettre en écoute tant que la phase 2 n’a pas fourni le raccordement au serveur.
- [x] **3.** Dans `Application.open()`, démarrer les ressources, préparer les extensions, ouvrir le serveur HTTP si demandé, puis activer l’admission. En mode mémoire, transmettre le mode aux extensions et ne démarrer aucun écouteur. Dans `HttpTransport`, ajouter un prédicat d’admission interne, ouvert par défaut pour les consommateurs existants. Avant l’activation ou après le retrait, répondre 503 sans dispatch métier. Le signal de santé d’une sonde et l’état d’admission restent distincts.
- [x] **4.** Dans `Application.stop()` et `release()`, retirer immédiatement la disponibilité et les admissions, puis coordonner les fermetures HTTP et extensions. Préserver la protection des flux HTTP non suivis. Attendre également `inFlight` et les sondes avant la destruction des services et du conteneur. Inclure les nouvelles ressources dans `hasPendingWork()`. Respecter le budget partagé des opérations en cours, y compris lorsque plusieurs adaptateurs sont lents. Conserver la fermeture forcée HTTP existante et son délai de sécurité.
- [x] **5.** Si `fatal(error)` arrive pendant l’ouverture, invalider l’acquisition et remonter la cause. Après activation, retirer la disponibilité immédiatement, journaliser une seule fois sans données privées, puis rejoindre `stop()` en observant tout rejet. Ignorer les notifications d’une exécution déjà retirée. Ne jamais terminer le processus depuis Core.
- [x] **6.** Rejouer T5 avec `bun --bun vitest run packages/core/__tests__/application{,-transports}.test.ts packages/core/integration-tests/{readiness,transport-options,server-lifecycle}.integration.test.ts`. Tous les cas doivent passer. Commit `feat(core): support mixed and standalone transport lifecycles`.

| Scénario | Assertions minimales |
| --- | --- |
| `inspect()` | Catalogue HTTP inchangé, zéro ouverture de pilote et zéro démarrage de service. |
| `start()` avec ou sans HTTP | `expect(app.port).toBeUndefined()`, `fetch()` et appels locaux fonctionnels, aucun socket ouvert. |
| `listen(0)` HTTP seul puis hybride | Port attribué, requête réelle réussie, disponibilité après la dernière activation. |
| `listen()` avec `httpListen: false` et écouteur propre | Aucun serveur HTTP ou métriques, `ready()` et `fetch()` en mémoire utilisables. |
| Écoute incohérente ou collision de port fixe | Rejet avant acquisition, aucune requête traitée. |

## T6 — Fournir les clients et les deux adaptateurs de conformité

**Fichiers.** Créer sous `packages/stele-transport/` les fichiers `package.json`, `tsconfig.json`, `LICENSE`, `README.md`, `src/index.ts`, `src/testing.ts`, `tests/clients.test.ts`. Mettre à jour `bun.lock` et l’alias Vitest dans `vitest.config.ts` pour garantir une seule identité des classes Core dans les tests. Le workspace racine inclut déjà `packages/*`.

**Interface.** Le point d’entrée principal fournit `defineTransport(definition: TransportDefinition): TransportDefinition` pour vérifier la forme et copier la déclaration. Le sous-chemin `stele-transport/testing` fournit les deux fabriques suivantes. L’adaptateur de test obtient l’identité de sa configuration et sélectionne explicitement les champs autorisés dans les options, même pour les appels JavaScript.

```ts
type CallOptions = Omit<OperationMeta, "principal">
type HarnessOptions<I,O> = {
  name: string
  operation: OperationBinding<I,O>
  parseResponse(raw: unknown): O
  principal?: Principal
}
type Call<I,O> = (input: I, options?: CallOptions) => Promise<O>
type Session<I,O> = { send: Call<I,O>; close(): Promise<void> }
declare function unaryHarness<I,O>(options: HarnessOptions<I,O>):
  { definition: TransportDefinition; client: { call: Call<I,O> } }
declare function sessionHarness<I,O>(options: HarnessOptions<I,O>):
  { definition: TransportDefinition; client: { connect(): Session<I,O> } }
```

- [x] **1.** Écrire `shares one stock service across two clients` et `checks the same policy for HTTP and local clients`. Un contrôleur HTTP et les deux adaptateurs utilisent le même service de décision. Vérifier un succès, trois refus pour le même appelant interdit, une réponse invalide rejetée côté client, une session fermée qui rejette un nouvel envoi et deux messages concurrents avec portées distinctes. Révoquer les droits entre deux messages de la même session, injecter un faux `principal` dans les options du second et vérifier `expect(handlerCalls).toBe(1)`.
- [x] **2.** Lancer `bun --bun vitest run packages/stele-transport/tests/clients.test.ts`. Constater l’absence des clients.
- [x] **3.** Créer le paquet expérimental privé, version de travail `0.1.0`, avec Core comme dépendance pair et `workspace:*` en développement. Pour les essais locaux, cibler la version exacte du Core candidat du dépôt et employer les archives locales en T8. Valider le minimum publié avant toute ouverture du paquet au registre. Reprendre les scripts de typecheck et de lint de `packages/stele-orm/package.json`. Exécuter `bun install --lockfile-only`, examiner le diff, puis `bun install --frozen-lockfile`.
- [x] **4.** Conserver les types d’entrée et de sortie via `OperationBinding<I,O>` retourné par `operation`. Stocker dans le registre la vue commune effacée, sans exposer de gestionnaire appelable au client. Les deux bancs passent par le même `host.dispatch`. Interdire le partage simultané d’une même instance de banc entre applications. Une session créée avant un redémarrage ne se rattache jamais au nouvel hôte.
- [x] **5.** Rejouer T6 et `bun --bun vitest run packages/core/integration-tests/extension-contract.integration.test.ts`. Contrôler le typage avec `bun run --cwd packages/stele-transport typecheck`. Commit `feat(transport): provide typed unary and session test clients`.

## T7 — Prouver la sûreté sous panne et pendant l’arrêt

**Fichiers.** Créer `packages/core/integration-tests/multitransport.integration.test.ts` et `packages/core/integration-tests/fixtures/transport-listener.ts`. Ajuster le coordinateur et le raccordement T5 si le test révèle une faille. Les doubles réseau de Core utilisent ses contrats publics, sans importer le paquet facultatif.

- [x] **1.** Écrire `releases the first listener when the second port is occupied`. Réserver une socket sur `127.0.0.1` avec un port éphémère, garder le propriétaire ouvert, puis provoquer le conflit sur le second écouteur. Vérifier le rejet du démarrage, la réouverture immédiate du premier port et la survie du propriétaire initial. Libérer chaque ressource dans `finally`.
- [x] **2.** Écrire `withdraws globally on fatal listener loss` et `ignores stale fatal callbacks`. Bloquer une opération, déclencher la panne, vérifier `expect(await app.ready()).toBe(false)`, le refus des nouvelles opérations et un seul arrêt du singleton. Redémarrer puis déclencher l’ancien rappel. La nouvelle exécution reste disponible. Tester aussi une déconnexion client et une sonde négative sans retrait permanent.
- [x] **3.** Écrire `retains dependencies until a second stop`. Lancer une opération qui ignore l’annulation et une réponse HTTP suivie par `ctx.track`. Dépasser le délai, vérifier le rejet de `stop()`, `expect(app.hasPendingWork()).toBe(true)` et le refus du redémarrage. Libérer séparément les deux promesses puis vérifier la réussite du second arrêt et une seule destruction par service.
- [x] **4.** Lancer `bun --bun vitest run packages/core/integration-tests/{multitransport,application-drain,server-lifecycle}.integration.test.ts`. Compléter par un test d’acquisition tardive au niveau Application et deux arrêts simultanés. Utiliser des barrières déterministes plutôt que des pauses pour ordonner les événements. Corriger tout écart, puis rejouer trois fois la suite sans fuite de port. Commit `test(core): cover listener failures and shutdown races`.

## T8 — Valider les archives et documenter le contrat

**Fichiers.** Modifier `packages/core/scripts/verify-package.ts`, `packages/core/README.md` et `packages/stele-transport/README.md`. Créer `packages/stele-transport/tests/consumer.ts.txt`. Conserver les contrôles HTTP et les consommateurs des extensions existantes.

- [x] **1.** Ajouter un consommateur isolé qui importe les deux points d’entrée de l’extension et Core depuis les archives. Exécuter un appel typé sur les deux bancs et l’arrêt. Tester avec `@ts-expect-error` un mauvais type d’entrée, une politique manquante et une identité forgée dans les options. Vérifier séparément que le consommateur HTTP seul fonctionne sans installation de l’extension.
- [x] **2.** Raccorder ce consommateur à `verifyExtensionPackage`, y compris l’union des noms et l’appel. Exécuter `bun run packages/core/scripts/verify-package.ts`. Comparer les exports de l’archive aux imports attendus et corriger toute dépendance au workspace. Garder l’archive expérimentale dans le répertoire temporaire, hors des artefacts de publication dans `STELE_CANDIDATE_DIR`.
- [x] **3.** Documenter la matrice T5, les politiques et limites, un exemple de réservation en mémoire, la durée de vie des sessions et la conduite à tenir en cas d’arrêt incomplet. Indiquer clairement que la persistance des commandes et les transports réseau de production arrivent plus tard.
- [x] **4.** Exécuter `bun run verify`, `bun run site:verify` et `git diff --check`. Préparer les dépendances du site avec `bun run site:install` si nécessaire. Les trois contrôles doivent sortir avec le code 0. Comparer un même parcours HTTP sans extension avant et après sur la même machine, avec les mêmes paramètres et durées via `bun run benchmark:load --runs=3`. Consigner les erreurs, le p95 et la mémoire observée. Examiner les écarts reproductibles avant de stabiliser l’API. Ne revendiquer aucune compatibilité à partir du seul typage.
- [x] **5.** Vérifier que les fichiers générés, rapports locaux et secrets sont absents du diff. Commit `docs(transport): qualify packaged consumers and document lifecycle guarantees`.

## Critère de sortie

La phase est terminée lorsque les huit lots ont leurs preuves, que les deux clients utilisent le même service sans fuite de contexte, qu’une panne fatale retire tous les points d’entrée et qu’un projet HTTP existant passe encore les contrôles sans le nouveau paquet. La phase 2 commence alors par le flux SSE du pilote Vigie et sa reprise après coupure.

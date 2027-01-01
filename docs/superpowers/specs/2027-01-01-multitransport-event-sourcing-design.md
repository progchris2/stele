# Stele multitransport et Event Sourcing

**Proposition du 1er janvier 2027, à valider avant implémentation.** Référence du dépôt `66c994c`. Les noms et les signatures qui suivent décrivent des API envisagées.

## Décisions et objectifs

Une équipe doit pouvoir exposer la même opération métier par HTTP, WebSocket ou RPC, puis choisir comment conserver son état. Un service peut aussi fonctionner seul, sans serveur HTTP public. Une application HTTP existante conserve son démarrage, ses dépendances et ses routes. L’utilisateur a retenu les clients et serveurs typés, un socle commun avec des API par protocole, une livraison progressive et une solution événementielle complète et facultative.

| Choix étudié | Bénéfice | Coût et décision |
| --- | --- | --- |
| Tout intégrer dans Core | Une installation | Alourdit chaque application et lie les versions de tous les pilotes. Écarté. |
| Développer chaque extension isolément, avec quelques primitives événementielles | Première livraison rapide | Chaque équipe doit traiter la reprise, la concurrence et les erreurs. Écarté. |
| Définir les contrats communs et livrer les modules séparément | Même modèle de services et de tests, choix du stockage et du protocole | Nécessite des tests de compatibilité interpaquets. Retenu, y compris CQRS, agrégats, projections, snapshots et sagas. |

Les contrats communs sont conçus ensemble. Seules les interfaces éprouvées par une première utilisation deviennent publiques. Les applications CRUD restent prises en charge. La découverte de services, l’orchestration de déploiement et une garantie universelle de livraison exactement une fois sont hors périmètre.

## Exemple directeur

Une commande HTTP ou WebSocket demande de réserver un article. Le même service vérifie le stock et les droits. Le client fournit un identifiant de commande stable à chaque tentative. En mode Event Sourcing, le service recharge le flux de l’article, décide et enregistre `StockReserved` à la révision attendue. Il renvoie l’identifiant et la révision confirmée après validation de la transaction. Un conflit de révision exige une nouvelle décision métier.

Une projection alimente la disponibilité affichée. Un client SSE reçoit une vue publique de la disponibilité, limitée aux articles qu’il peut consulter. Après une coupure, il reprend à son curseur ou recharge la vue si l’historique a expiré. La projection peut être en retard sur la réponse à la commande. Son résultat indique la dernière révision appliquée pour cet article.

La première démonstration utilise un service en mémoire et un flux borné. Elle vérifie le parcours réseau sans dépendance de stockage. La même démonstration passe ensuite à une base durable. Le test final lance deux réservations concurrentes pour la dernière unité et vérifie qu’une seule est confirmée, même après redémarrage et renvoi de la commande gagnante.

## Découpage et dépendances

| Brique proposée | Contrat public et responsabilités |
| --- | --- |
| `stele-core` | Déclarations par classes, injection, cycle de vie, HTTP et points d’intégration minimaux pour les extensions. Aucun import de pilote facultatif. |
| `stele-transport` | Enregistrement des adaptateurs, contexte d’exécution, arrêt, contrôle d’admission et banc de tests en mémoire. Les adaptateurs utilisent la même instance de Core via une dépendance pair. |
| `stele-sse`, `stele-websocket` | Flux HTTP et sessions bidirectionnelles. Chacun fournit son client typé. La partie navigateur doit pouvoir être importée sans Bun ni le conteneur serveur. |
| `stele-tcp`, `stele-udp`, `stele-grpc` | Connexions, datagrammes et appels RPC. Chaque extension expose les capacités de son protocole. |
| `stele-events` | Contrats d’événements typés et abonnements en processus. Une publication locale attend les abonnés et remonte les échecs. Aucune persistance implicite. |
| `stele-cqrs` | Une commande ou une requête possède un seul gestionnaire. Vérifier les doublons au démarrage. Fonctionne avec un dépôt CRUD ou événementiel. |
| `stele-event-sourcing` | Agrégats, journal, relecture, snapshots, projections et coordination durable des sagas. Adaptateurs de stockage séparés. Utilisable sans réseau ni CQRS. |
| `stele-outbox` et pilotes de messagerie | Publication fiable, déduplication et intégrations RabbitMQ, NATS, Kafka et MQTT. Capacités de confirmation et de reprise déclarées par pilote. |

Le modèle métier dépend de ports TypeScript. Il ne reçoit ni socket, ni session SQL, ni `HttpContext` obligatoire. Les types des clients dérivent des contrats ou des fichiers Protobuf. Les données entrantes sont validées à l'exécution, y compris les réponses des services distants.

## Contrats de transport

### Démarrage, exploitation et arrêt

Aujourd’hui [Application](../../../packages/core/application/application.ts) construit un [HttpTransport](../../../packages/core/transport.ts) unique. Conserver `start()` sans écoute réseau pour les transports gérés et `listen(port?)` pour activer les écouteurs. Garder `transport` pour les réglages HTTP. Proposer une liste déclarative `transports` sur l’application et une désactivation explicite du serveur HTTP pour les processus autonomes. Vérifier la configuration au démarrage, y compris les collisions de noms, routes et ports. `inspect()` n’ouvre aucune connexion.

Un adaptateur avec écouteur propre réserve sa ressource, signale sa disponibilité, cesse d’accepter du travail puis libère ses ressources. Les adaptateurs partageant HTTP s’enregistrent avant l’ouverture du serveur. L’application n’accepte les opérations métier qu’une fois tous les écouteurs requis prêts. En cas d’échec, fermer dans l’ordre inverse, y compris l’écouteur partiellement ouvert. Une application sans extension suit le parcours HTTP existant.

**Panne après démarrage, proposition à valider.** Au premier lot, chaque écouteur déclaré est requis. La perte définitive de l’un d’eux invalide la disponibilité de l’ensemble, ferme les admissions et déclenche l’arrêt ordonné. Le superviseur externe peut redémarrer le processus. Un client déconnecté, un refus de message ou une sonde temporairement négative ne constituent pas une perte d’écouteur. Isoler seulement le protocole défaillant préserverait les autres points d’entrée au prix d’un mode dégradé à définir.

À l’arrêt, retirer la disponibilité, arrêter les admissions, notifier les flux et attendre le travail en cours dans le budget d’arrêt. Annuler les opérations restantes à l’échéance. Conserver les dépendances encore utilisées et permettre une nouvelle tentative de `stop()`. Tester l’arrêt concurrent, les échecs partiels et le redémarrage sans fuite de ports.

### Frontière proposée pour le premier lot

Core est propriétaire du contrat minimal d’extension. Il vérifie le [manifeste](../../../packages/core/application/extension.ts) lors de la compilation et confie la résolution des classes à son graphe d’injection. Les extensions importent les seuls points d’entrée publics. Le paquet de transport dépend de Core et fournit les outils réutilisables de validation, de routage et de test. L’application déclare les extensions dans le code au même titre que les modules. Les secrets et adresses dépendent de la configuration d’exécution.

| Phase | Ce que Core demande à l’adaptateur | Preuve |
| --- | --- | --- |
| Compilation | Décrire les points d’entrée, les capacités et les classes nécessaires sans effet de bord | Une déclaration en double est rejetée avant toute ouverture. Le catalogue HTTP reste inchangé. |
| Acquisition | Créer une instance par exécution. En mode mémoire, enregistrer uniquement les appels locaux. En écoute, réserver les ports puis attendre le signal commun d’admission. | Une acquisition tardive après expiration se referme. Aucun traitement métier ne démarre pendant un échec partiel. |
| Exécution | Transmettre au répartiteur un message décodé avec son contexte et le gestionnaire déclaré. Signaler une panne fatale au propriétaire de l’instance. | Deux opérations concurrentes partagent le singleton métier et voient des identités distinctes. |
| Arrêt | Fermer les admissions, vider ou annuler le travail, libérer les ressources. Rendre la fermeture répétable et signaler le travail restant. | Un second arrêt après expiration nettoie les ressources sans double libération. |

L’actuelle [portée de requête](../../../packages/core/application/injection.ts) dépend de la réponse HTTP. Extraire la gestion de durée de vie commune et laisser le suivi du corps de réponse dans la couche HTTP. Pour le premier lot, les doubles de test couvrent un appel ponctuel et une connexion à plusieurs messages. Vérifier aussi un véritable port local occupé. La désactivation de l’écoute HTTP conserve les tests en mémoire via `fetch()` et la vérification programmatique via `ready()`. Refuser une extension nécessitant l’écoute HTTP si celle-ci est désactivée en mode réseau.

### Exécution et sécurité

Le contexte commun porte un identifiant d’opération, le nom du transport, un signal d’annulation, une échéance éventuelle, une identité authentifiée éventuelle et un identifiant de corrélation. Les métadonnées du client ne peuvent pas fabriquer l’identité. Le protocole apporte séparément ses fonctions de réponse, diffusion, flux ou acquittement.

Chaque message ou appel reçoit une portée d’injection isolée, libérée à la fin du travail, y compris en erreur. La connexion conserve seulement l’état de session explicitement prévu. Une requête SSE garde sa portée HTTP jusqu’à la fin du producteur. Refuser les dépendances à durée de vie incompatible. Les clients sortants partagent les connexions gérées par l’application, avec délai, annulation et fermeture. Aucune répétition automatique d’une commande dont l’effet est incertain sans clé d’idempotence.

**Autorisation, proposition à valider.** Exiger pour chaque nouvelle opération une politique commune sur l’identité, l’action et la ressource, ou une déclaration publique explicite. À défaut, refuser l’enregistrement. L’appliquer également aux appels en mémoire et à la reprise de flux. Les guards et middlewares HTTP existants restent attachés au parcours HTTP. Pour partager une règle, l’extraire dans un service injectable que les différents points d’entrée appellent. Tester le refus avec la même identité sur HTTP et WebSocket et l’absence de contournement par appel direct à un client local.

Limiter la taille avant décodage, authentifier la connexion, valider le message et autoriser chaque opération et abonnement. Vérifier l’origine WebSocket pour les clients web, l’expiration des accès et l’isolation des locataires lors des reprises. Chiffrer les communications hors environnement local selon le déploiement. Borner les files en octets et en nombre de messages. Suspendre la production si possible, sinon rejeter ou fermer explicitement un client lent. Exposer compteurs de refus, connexions actives, latence, files et erreurs sans contenu métier, jetons ni identifiants à forte cardinalité.

### Spécificités par protocole

- **SSE**. Une route HTTP renvoie une `Response` construite par un helper de `stele-sse` à partir d’un `AsyncIterable`. Conserver `ctx.track`, `ctx.signal` et `ctx.draining` comme dans [Vigie](../../../pilots/vigie/src/feed.ts). Accepter `Last-Event-ID` après validation et autorisation. Un curseur opaque appartient à un abonnement. La source assure la continuité entre historique et direct. En cas de curseur expiré, émettre `reset` et faire recharger la vue avec son curseur avant réouverture. En mode direct seul, documenter l’absence de reprise. Battement configurable inférieur au délai d’inactivité effectif, proposé à 5 s pour les 10 s HTTP par défaut. Gérer les commentaires, lignes multiples, UTF-8 fragmenté, annulation et `HEAD`. Client navigateur via EventSource, client Bun via fetch et lecture incrémentale.
- **WebSocket**. Partager le serveur HTTP via un point d’extension explicite pour la négociation. Valider avant l’upgrade et libérer la portée HTTP après transfert. Gérer ouverture, messages, fermeture, groupes autorisés, pression d’écriture et reconnexion. Groupes locaux par défaut. Une reconnexion n’implique aucune relecture automatique.
- **TCP et UDP**. Pour TCP, proposer un préfixe de longueur de 4 octets en ordre réseau et un décodeur remplaçable. Tester trames fragmentées, groupées ou excessives. UDP conserve les limites des datagrammes, sans garantie d’ordre, de livraison ou d’identité de session.
- **gRPC**. Contrats Protobuf et clients générés, appels unaires puis flux serveur, client et bidirectionnels. Vérifier en amont l’interopérabilité Bun avec un client et un serveur indépendants, les délais, métadonnées, statuts et annulations. Choisir la bibliothèque après cette vérification.

## Contrats de persistance et de messagerie

Les signatures suivantes expriment les garanties à tester. Les types auxiliaires et noms de méthodes restent à préciser.

```ts
interface EventStore {
  read(stream: StreamKey, after: Revision): AsyncIterable<StoredEvent>
  append(stream: StreamKey, expected: Revision, batch: EventBatch): Promise<Commit>
  subscribe(after: Checkpoint, signal: AbortSignal): AsyncIterable<CommittedBatch>
}
```

- **Journal**. Un flux est identifié par locataire, type et identifiant d’agrégat. La révision zéro désigne un flux vide. Chaque ajout non vide est atomique sur un flux, avec révisions contiguës et contrôle de la révision attendue en base. Conserver identifiant d’événement, type stable, version de schéma, charge utile, date et corrélation. Distinguer version du schéma, révision métier et curseur de lecture.
- **Nouvelle tentative, proposition à valider**. La clé est unique par locataire, appelant authentifié stable, type de commande et identifiant de commande, tous transports confondus. L’empreinte couvre aussi la cible. Une commande HTTP renvoyée par WebSocket avec la même identité et la même clé doit donner le même résultat. Revérifier les droits avant de le restituer. Conserver l’identifiant de commande, l’empreinte de sa demande métier et le résultat dans la transaction. Avant de rejouer une commande déjà validée, rendre son résultat si la demande correspond, sinon refuser la réutilisation de la clé. Tester la perte de réponse après commit et les courses sur une même clé.
- **Relecture**. Les agrégats appliquent les événements sans entrées-sorties ni émission secondaire. Convertir les anciens schémas à la lecture. Arrêter explicitement sur une version inconnue. Un snapshot indique sa révision et son format. En cas d’incompatibilité, reconstruire depuis le journal.
- **Projections**. Une souscription fournit les lots validés après un curseur opaque et continue en direct sans sauter de transaction tardive. Un simple numéro attribué avant commit ne suffit pas. Sauvegarder la vue et son point de reprise ensemble ou dédupliquer par événement si le stockage est distinct. Rejouer dans une vue isolée, comparer puis basculer. Une reconstruction ne déclenche aucun paiement, envoi ou webhook.
- **Intégration**. Enregistrer les messages publics dans l’outbox au sein de la transaction métier, puis les distribuer après commit avec reprise et déduplication côté réception. Un pilote sans atomicité commune doit refuser ce mode. Les consommateurs durables acquittent après sauvegarde. Borner les tentatives et isoler les échecs persistants. Un événement métier interne ne devient public qu’après transformation explicite.
- **Sagas**. Persister état, corrélation, échéances et commandes sortantes. Dédupliquer les entrées, reprendre après panne et rendre les compensations idempotentes. Une compensation est une nouvelle action métier.
- **Stockage**. Commencer par une implémentation en mémoire pour les tests, puis PostgreSQL via [DatabaseService](../../../packages/stele-database/src/database.service.ts). Vérifier l’atomicité, le verrouillage concurrent et la reprise avec deux processus. SQLite, MySQL, MongoDB et KurrentDB sont des candidats ultérieurs soumis au même banc de conformité. Le flux Redis à rétention limitée de Vigie ne garantit pas la reconstruction d’un agrégat.

## Découpage des livraisons et preuves attendues

| Étape | Résultat observable |
| --- | --- |
| 1. Socle | Deux adaptateurs de test partagent le même service. En mémoire, aucun port. En écoute mixte, une panne du second libère le premier. HTTP seul reste compatible. |
| 2. SSE puis WebSocket | Vigie reprend après coupure et signale une lacune. Une réservation envoyée par WebSocket produit la même réponse métier que par HTTP. Test navigateur et client Bun, déconnexion lente et arrêt inclus. |
| 3. Événements locaux | Abonnement, désabonnement, ordre et erreurs testés. Aucun événement externe lors d’une transaction annulée. |
| 4 et 5. TCP, UDP puis gRPC | Tests sur sockets réelles, fragmentation, limites, annulation et interopérabilité RPC. |
| 6. CQRS | Même commande depuis deux protocoles, lecture indépendante, rejet des gestionnaires ambigus. |
| 7. Event Sourcing | Concurrence sur le stock, relecture, snapshots et reconstruction de projections après panne validés en mémoire et sous PostgreSQL. |
| 8 et 9. Outbox, inbox et brokers | Panne entre envoi et acquittement sans double effet. Qualifier chaque pilote séparément avec un serveur jetable. |
| 10. Sagas | Reprendre une réservation interrompue, expirer et compenser une seule fois du point de vue métier. |

Chaque livraison inclut types publics, exemples exécutables, documentation des limites, tests de panne, commandes CLI pertinentes et vérification des archives installées hors monorepo. Comparer les coûts en mémoire et en latence à une application HTTP seule avant de stabiliser les API. Préserver les tests de charge et d’arrêt existants. La maintenance supplémentaire porte surtout sur les pilotes, leur matrice de versions et la reprise après panne.

**Première étape à planifier après validation** : définir les interfaces minimales du cycle de vie et du contexte, écrire les tests de conformité avec deux adaptateurs de test, puis raccorder le socle à Core. Les API d’agrégats et les dépendances réseau restent hors de ce premier lot. Les versions, les noms définitifs des packages, les bibliothèques et les valeurs des limites par pilote seront choisis au moment de leur qualification.

# Stele 1.0.0 · retour des deux applications pilotes

Le 17 décembre 2026, [Atelier](../pilots/atelier/README.md) et [Vigie](../pilots/vigie/README.md) ont passé les essais locaux après quatre corrections du cœur et une correction de gestion des verrous dans Atelier. La [preuve d’exécution](evidence/pilotes-1.0.0-2026-12-17.json) contient les empreintes des trois archives, les réponses observées et les durées des deux arrêts.

La [campagne de charge et d’endurance](charge-pilotes-1.0.0.md) documente les optimisations ultérieures. Les empreintes et les décomptes de cette première campagne restent attachés à sa révision.

## Périmètre et hypothèses

- Les deux pilotes sont des API métier TypeScript indépendantes. Chacune peut être extraite et installée seule, avec son propre verrou et la copie du paquet dans `vendor/`. Aucune ne fait appel à l’autre ni à un alias du monorepo.
- La POO stricte concerne les points d’extension de Stele. L’application, les modules, groupes de routes, contrôleurs, services, gardes, validateurs, sondes et middlewares utilisés sont des classes. Les routes désignent les méthodes par leur nom. Les schémas Zod restent des données de validation. Les fichiers d’entrée construisent l’application et raccordent les signaux du processus.
- Les essais utilisent des requêtes HTTP locales, des processus Bun distincts, un fichier SQLite et une instance Redis dédiée. Les données et le trafic sont synthétiques. Le scénario Docker de retour arrière du dépôt utilise l’exemple sans état fourni avec Stele.
- Le numéro local 1.0.0 est conservé avant publication. Le [premier paquet](evidence/stele-1.0.0-2026-12-17/macos-SHA256SUMS) porte l’empreinte SHA-256 `005a6960…cdda02fa6`. Le paquet corrigé porte l’empreinte `910cfdce446a260c3b421bc0f3e84bba98ea6ce7eaa2a244c511a47a9e86788a`. Les résultats de la [campagne initiale](qualification-1.0.md) restent attachés à leur archive.

## Incidents par priorité

| Priorité | Incident reproduit | Correction et adoption | Contrôle |
| --- | --- | --- | --- |
| Haute | Vigie dépassait ses 1 600 ms d’arrêt avec un flux SSE ouvert. Des travaux demeuraient actifs. | `HttpContext.draining` signale l’arrêt dès `stop()`. Le producteur écoute ce signal et celui du client, termine le flux et laisse `track()` attendre la fin du travail en cours. | Arrêt avec lecteur connecté, sortie 0, redémarrage avec signal neuf |
| Haute | Le quota épuisé entraînait un 429 sur la sonde de vie, même avec Redis disponible. | Vigie active `rateLimit.excludeHealth`. L’exemption cible les deux GET intégrés. Le quota reste actif par défaut, sur les routes personnalisées et sur les autres verbes. | Deux appels autorisés, troisième limité, sondes disponibles. Pendant la panne, la disponibilité renvoie 503. |
| Haute | Une écriture SQLite bloquée par un tiers produisait une erreur 500 après environ deux secondes. | Atelier limite l’attente synchrone en service à 100 ms et traduit les verrouillages temporaires en 503 avec `Retry-After: 1`. | Nouvelle tentative avec la même clé acceptée après libération |
| Moyenne | Une méthode acceptant `HttpContext` refusait le contexte typé d’un validateur partiel sous TypeScript strict. | Le type générique respecte les emplacements facultatifs. Les champs déclarés du validateur restent typés et les champs absents sont refusés à la compilation sur une action spécialisée. | Compilation de Vigie et du consommateur de l’archive avec test de type négatif |
| Moyenne | Le corps obligatoire de la réservation était facultatif dans le contrat OpenAPI. | Les deux validateurs de création déclarent `override readonly bodyRequired = true`. La même option commande le rejet du corps vide et l’export de `requestBody.required`. | Corps absent refusé, JSON `null` laissé au schéma et option sans schéma rejetée |

Les [tests de régression du cœur](../packages/core/__tests__/pilots.test.ts) fixent les règles communes. Les [tests Atelier](../pilots/atelier/test/calendar.test.ts) et [tests Vigie](../pilots/vigie/test/readings.test.ts) couvrent les usages métier. Une application existante peut adopter les trois nouvelles options et propriétés séparément. Prévoir une limitation en amont si les sondes exemptées sont accessibles depuis Internet.

## Résultats

| Scénario | Observation |
| --- | --- |
| Deux processus Atelier, même salle et même créneau | 32 demandes avec des clés distinctes, 1 création et 31 conflits |
| Deux processus, même clé et même contenu | 1 création et 31 réponses avec l’identifiant initial |
| Arrêt des deux processus puis réouverture SQLite | Les deux réservations ont été relues par identifiant |
| Vigie en parallèle | 40 écritures concurrentes, 40 identifiants distincts et les mêmes mesures après reprise et redémarrage de l’application |
| Pause réelle du conteneur Redis | Historique et disponibilité à 503, vie à 200, événement SSE `unavailable` puis fin du flux. Atelier a servi une réservation avec le statut 200. |
| Reprise de Redis | Disponibilité à 200, historique inchangé, reprise exclusive depuis `Last-Event-ID` |
| Deux SIGTERM avec lecteur connecté | Fin de flux et sortie 0 en 15 et 14 ms lors du dernier essai sur macOS |
| Rétention dans une série séparée | Après 501 écritures, 500 événements conservés et premier identifiant absent |

Avec Bun 1.4.2, les 575 tests du dépôt dans 60 fichiers et les 7 tests des pilotes ont réussi sur macOS et Linux ARM64. Les deux environnements ont aussi validé les types, la construction locale et les exports OpenAPI. Le scénario multiprocessus incluant la suspension de Redis a été piloté depuis macOS. Les contrôles Docker du dépôt ont confirmé le refus d’une version indisponible, la promotion de la version saine et le retour à l’image initiale.

## Reproduction et limites

Le [mode d’emploi](../pilots/README.md) détaille les commandes. Après `bun run release:local`, lancer `bun run pilots:verify` pour reconstruire les archives et tester leurs installations hors dépôt. Les horodatages des fichiers peuvent faire varier les empreintes tar des pilotes entre deux constructions. Comparer les résultats au manifeste du même essai.

Deux difficultés d’outillage ont été corrigées. Lors du remplacement en place du paquet, Bun avait conservé une ancienne empreinte dans les verrous. Les verrous ont été régénérés et la qualification compare maintenant l’intégrité du paquet et le contenu installé. La suppression automatique du conteneur Redis pouvait également se terminer après le retour de la commande d’arrêt. Le contrôle attend sa disparition pendant une durée bornée.

Les tests ne mesurent ni une disponibilité de longue durée ni la capacité maximale. La reprise de Vigie suppose que les événements sont encore conservés. Une écriture Redis interrompue peut avoir été exécutée avant que le client reçoive la réponse. Les jetons partagés, les sauvegardes et la rétention des données sont à adapter à l’environnement cible. Les retours d’équipes externes et la CI distante restent à obtenir.

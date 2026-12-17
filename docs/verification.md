# Vérification de Stele

## Développement

Avec Bun 1.4.2, lancer `bun install --frozen-lockfile` puis `bun run verify` à la racine. Le [workflow](../.github/workflows/ci.yml) reprend ces étapes sur macOS et Linux. Les pilotes sont vérifiés sous Linux. Voir [la procédure de livraison](publication.md) pour les trois autres workflows. Les tests utilisent des ports locaux éphémères. Les installations isolées nécessitent un accès au registre.

| Commande | Usage |
|---|---|
| `bun run test:app` | Développer sur les packages, sans les suites de `packages/core/scripts` |
| `bun run test:tooling` | Vérifier les outils et protocoles du cœur, dont le remplacement d'un serveur réel |
| `bun run test` | Exécuter les deux ensembles |
| `bun run build` | Vérifier les archives temporaires et les consommateurs du cœur et du CLI |
| `bun run bench:router` | Observer les performances locales du routeur sans lancer une campagne de charge |
| `bun run qualify:perf:r3` | Exiger le contrat machine R3 pour le test de supervision uniquement |

La supervision portable transmet la description de l'hôte courant aux processus enfants et vérifie leur concordance avant et après remplacement. Le mode strict exige les valeurs historiques, notamment Darwin 27.0.0. Un écart rend ce contrôle strict rouge. Les campagnes chiffrées conservent leurs propres contrats.

## Vérification de Stele 1.0.0

Le [rapport de la version](qualification-1.0.md) conserve les résultats et les limites. `bun run verify` inclut désormais le lint des fichiers distribués du cœur. `bun run release:local` ajoute les audits du verrouillage et du projet consommateur, le test de charge et la copie des archives effectivement testées. La commande `bun run qualify:deployment` utilise le bundle généré et Docker. Elle crée des ressources éphémères pour la campagne courante.

## Vérification de Stele 0.2.0

Les tests de la façade objet sont regroupés dans [application.test.ts](../packages/core/__tests__/application.test.ts). Le contrôle des archives vérifie les imports, les contrats TypeScript positifs et négatifs, l’injection et le traitement HTTP. Les deux projets générés passent par le typage, les tests en mémoire et l’écoute HTTP. Le script compile aussi l’exemple de déploiement avec l’archive installée et vérifie sur deux ports locaux le retrait de disponibilité, le maintien des ressources et l’ordre de fermeture.

Le 17 décembre 2026, `bun install --frozen-lockfile` puis `bun run verify` ont réussi avec Bun 1.4.2 sur les deux environnements suivants.

| Environnement | Tests | Typage et archives |
|---|---|---|
| macOS ARM64 | 556 sur 556 dans 57 fichiers | Réussis |
| Linux ARM64 dans un conteneur temporaire depuis une copie propre | 556 sur 556 dans 57 fichiers | Réussis |

Chaque exécution inclut les 54 assertions des sondes, les 442 assertions de journalisation et les trois scénarios d’arrêt sous trafic. Le parcours du README a également été exécuté sous Linux, de la génération du projet au résultat de `GET /hello/Stele`. Les deux environnements partagent le même hôte. Les campagnes historiques de déploiement Docker et de performance restent attachées à leur révision initiale. Ces résultats ne valent ni publication au registre, ni exécution du workflow distant, ni qualification générale de production.

## Exécution locale 0.1 du 17 décembre 2026

| Environnement | Installation gelée et typage | Tests | Archives du cœur et du CLI |
|---|---|---|---|
| macOS ARM64, Darwin 27.2.0, Bun 1.4.2 | Réussis | 547/547, 56 fichiers | Réussies |
| Linux ARM64 en conteneur Bun 1.4.2, copie propre sans node_modules | Réussis | 547/547, 56 fichiers | Réussies |

Les installations consommatrices hors monorepo, les 54 assertions de readiness et 442 assertions de journalisation, les exemples HTTP et validation, les deux modèles du CLI et les signaux pendant le démarrage ont réussi. Les trois scénarios de trafic du modèle incluent les sorties attendues 0, 1 et 137. Le contrôle Redis séparé a réussi avec l'image locale épinglée. Le test strict R3 a refusé la différence de noyau prévue.

Le conteneur Linux partage l'hôte physique du test macOS. Le workflow distant n'a pas été exécuté. Aucune publication en registre ni nouvelle qualification générale de production. La résolution du package depuis le registre a renvoyé 404 pendant l'essai, d'où les instructions d'installation locale.

## Correctifs du 17 décembre 2026

Le [rapport initial](audit-stele-2026-12-17.md) décrit les défauts avant correction. Les décisions de qualification restent distinctes de ces vérifications.

| Périmètre | Contrôle reproductible |
|---|---|
| Routage | [Ordres de déclaration inversés](../packages/core/__tests__/router.test.ts), racine, chemin de base, paramètre obligatoire et repli HEAD |
| Durée de vie des réponses | [HEAD réel](../packages/core/integration-tests/server-lifecycle.integration.test.ts), règlement du producteur et de l'annulation dans les deux ordres, plus [middleware](../packages/core/DI/__tests__/application-container.test.ts) |
| Signaux en cours de démarrage | [Vérification du CLI empaqueté](../packages/create-stele/scripts/verify-scaffold.ts) avec ressource suspendue, SIGTERM et SIGINT, une fermeture et sortie naturelle |
| Ressources | [Fermetures séquentielles, rollback et erreurs tardives](../packages/core/modules/__tests__/lifecycle-deadline.test.ts) et [durée de vie DI du harnais](../packages/core/__tests__/test-application.test.ts) |
| SEC-01 | [Politique de réponse](../packages/core/http/__tests__/security-policy.test.ts) et [contrôle des origines et erreurs](../packages/core/integration-tests/security-policy.integration.test.ts) |
| SEC-02 | [Expiration, saturation, relais et adaptateur](../packages/core/http/__tests__/rate-limit.test.ts). Quotas désactivés par défaut. L'adaptateur distribué concret reste à la charge de l'application |
| OBS-01 | [Registres par Kernel et refus HTTP](../packages/core/integration-tests/server-lifecycle.integration.test.ts), [cardinalité et échappement](../packages/core/__tests__/operational-budgets.test.ts). Voir la [migration des métriques](../packages/core/README.md#métriques-et-santé) |
| TYPE-01 | [Compilation du consommateur](../packages/core/scripts/verify-package.ts) sur archive avec assertions positives et négatives, plus [validation du YAML](../packages/core/__tests__/routes-loader.test.ts) |
| Compatibilité | JSON historique par défaut pour 404/405, Problem Details sur option. Une sonde brute échoue par rejet, `booleanProbe` adapte les prédicats. Voir le [guide](../packages/core/README.md) |

## Mesures de routage

Mesure exploratoire locale sur Mac ARM64 avec Bun 1.4.2, même série de chemins statiques que l'audit et même protocole de chauffe. Un appel de construction par taille et médiane de cinq séries de 1 000 requêtes après 100 appels de chauffe. La colonne dynamique utilise un seul pattern ajouté aux routes statiques.

| Routes statiques | Construction (ms) | Dernière route (µs) | 404 (µs) | Dynamique (µs) |
|---:|---:|---:|---:|---:|
| 10 | 1,86 | 0,94 | 0,45 | 0,58 |
| 100 | 0,20 | 0,58 | 0,54 | 0,45 |
| 500 | 0,40 | 0,33 | 0,49 | 0,43 |
| 1 000 | 0,58 | 0,32 | 0,37 | 0,37 |

Le dernier chemin statique à 1 000 routes prenait 35,56 µs lors de l'audit. Les chemins exacts sont désormais indexés. Les routes dynamiques restent parcourues par méthode, avec tri différé après ajout. Les coûts de démarrage et le compilateur à la volée influencent ces mesures. Elles ne prédisent ni le débit HTTP ni la capacité sous charge.

## Campagnes et preuves historiques

- [Extraits des anciens README du monorepo](historique/monorepo.md) et [du cœur](historique/core.md). Les [preuves originales](evidence) et leurs fichiers de gel restent inchangés. Les empreintes de sources antérieures ne représentent plus le code courant.
- [Qualification de déploiement et limites](production.md) et [suivi des tickets](suivi.md). Les campagnes Docker de déploiement et PERF-01 R6 ne font pas partie de `verify`.
- Redis est une dépendance de développement du script de qualification. Pour le rejouer, vérifier la disponibilité de l'image Linux ARM64 épinglée dans [le script](../packages/core/scripts/verify-redis-readiness.ts), puis exécuter `bun run packages/core/scripts/verify-redis-readiness.ts --run --evidence /tmp/stele-redis-nouveau.json` avec un chemin neuf. Cette commande crée, arrête, redémarre, suspend et supprime son propre conteneur temporaire. Elle ne modifie aucune preuve archivée.

# Audit du dépôt — Stele 0.1.0

> Le nom du cœur a été actualisé en `stele-core` pour la 1.0.1. Les anciennes versions et les sous-chemins cités ici décrivent le projet à la date des essais.

> **17 décembre 2026** — [Correctifs et contrôles](verification.md) · [Guide actuel](../packages/core/README.md) · [Statut des tickets](suivi.md). Les campagnes précédentes décrivent leur révision respective.

> Revue du 5 octobre 2026. Cible : dépôt local, core et create-stele. Diagnostic documentaire et produit, sans correction du runtime. Les versions sont celles des manifests, pas une preuve de publication.
>
> **Mise à jour du 7 octobre 2026 :** ce document reste le constat historique initial. Après régression et correction, G0 est réaccepté sur a7654c7 : qualification depuis clone propre et archives core/CLI avec Bun 1.4.2/macOS arm64. Les résultats rouges et recommandations ci-dessous ne décrivent pas tous l'état courant ; consulter le [suivi](./suivi.md) et l'[évaluation de maturité](./evaluation-marche.md). Provenance originale et autorisation MIT confirmées ; production non qualifiée.
>
> **Décision courante du 2026-10-25 :** après audit indépendant sans blocker, HTTP-01, HTTP-02 et TEST-02 sont acceptés sur leurs périmètres étroits. HTTP-01 couvre l'exception boundary avant/après middleware exactement une fois par défaut, avec headers contractuels, headers inconnus privés, remplacement du service supporté et duplication manuelle d'intercepteur non supportée. HTTP-02 ne s'étend pas aux percent-encodings malformés, permutations de chevauchement, provenances de réponse ou bodies 204 au-delà de sa checklist exacte. TEST-02 couvre pipeline applicatif partagé, DI/cleanup et snippets littéraux empaquetés, pas la parité transport. Depuis, VAL-01 est accepté étroitement. La validation parent finale observée le 2026-10-25 compte 507 tests / 53 fichiers réussis à 23:08:22 en 3,25 s ; les deux typechecks, `verify-package` avec exemples littéraux README HTTP + VAL et consommateur empaqueté, `verify-scaffold --packed-cli` et `git diff --check` ont tous réussi. 502/53 avant les corrections finales reste historique. Cette clôture documentaire n'ajoute ni code, ni preuve, ni commit. G1 reste bloqué par SEC-01, SEC-02, OBS-01 et TYPE-01 du [suivi](./suivi.md).

## Verdict Product Owner

**Stele n'est pas encore un framework autonome ni qualifié production.** Son architecture est une base intéressante, mais les blocages d'extraction et de distribution passent avant l'ajout de fonctionnalités.

La proposition différenciante est la combinaison Bun natif + modules + DI asynchrone + lifecycle sans décorateurs. La robustesse doit devenir une propriété démontrée du produit installé, pas une note attribuée à ses fichiers.

L'audit initial parlait de « socle solide » et notait le serveur 9/10. Ces notes sans protocole sont retirées. Les axes validation, erreurs, middleware, testing, types, observabilité et CLI sont conservés dans le [backlog](./suivi.md).

## Périmètre et limites

- Lecture des README, manifests, tsconfig, sources core/CLI et tests pertinents.
- Vérification locale de l'import public ; baseline tests/types lancée séparément.
- Aucun `.git` dans le dossier fourni : historique, commits et origine non vérifiables ici.
- Aucune vérification registry, CI distante, Docker, benchmark, déploiement ou archive publiée.
- Aucun fichier CONVENTIONS, CLAUDE ou specs de pilotage présent ; `docs/` porte le cadrage de cette révision.

## Constats bloquants vérifiés

| Constat | Preuve dans le dépôt | Impact | Priorité |
|---|---|---|---|
| Dépendances runtime absentes du manifest core | Imports `pino`, `pino-pretty`, `yaml` ; pas de `dependencies` dans [package.json](../packages/core/package.json) | Installation autonome non fiable ; import public échoue localement | P0 |
| Core lié à l'application d'origine | [routes-loader](../packages/core/router/routes-loader.ts) importe `@/conf/guard` ; [health-module](../packages/core/modules/health-module.ts) importe Prisma, Redis, signing-key sous `@/modules/…` | Framework non réutilisable sans code privé | P0 |
| Alias internes à vérifier dans l'archive | `@stele/*` défini dans [tsconfig core](../packages/core/tsconfig.json), exports vers sources `.ts` | Réussite workspace ne prouverait pas résolution chez le consommateur | P0 |
| Tests dépendants de sources externes au core | Tests readiness/database/recovery/abstract-controller/health utilisent `@/…` ; imports vitest/testcontainers/pg/ioredis sans dépendances de test déclarées | Suite non autonome ; présence des tests n'est pas preuve de réussite | P0 |
| Licence non matérialisée | MIT dans manifests, aucun fichier LICENSE | Droits/provenance à confirmer avant distribution | P0 |

## Défauts de sûreté confirmés par lecture

Deux blocages supplémentaires ont été vérifiés dans les sources ; aucune reproduction dynamique de ces scénarios n'a été exécutée :

- **DI concurrente** : [Container.resolve](../packages/core/DI/container.ts) attend la factory avant de remplir le cache. Deux résolutions simultanées peuvent donc construire deux instances du même singleton. Réenregistrer un singleton ne purge pas non plus l'ancienne instance.
- **Démarrage non transactionnel** : `Server.start` ouvrait le listener principal avant celui des métriques, sans rollback si le second échouait. Le premier restait actif, et un nouvel appel retournait puisque `instance` existait. Les appels start/stop concurrents n'étaient pas sérialisés. Ce constat historique vise l'ancienne implémentation supprimée ; aucun lien vers un fichier courant ne lui est attribué.

Ces défauts passent en P0 dans le suivi, avant qualification de nouvelles fonctionnalités.

## Protections existantes et limites précises

La revue technique indépendante a lu les sources et tests core. Elle confirme les protections suivantes, sans assimiler inspection et preuve réseau :

- Le serveur borne le body entre 1 et 16 384 octets, sa lecture à 5 secondes et configure un timeout socket de 10 secondes. L'arrêt gracieux attend au plus 10 secondes, puis l'arrêt forcé est borné à 1 seconde.
- Le listener métriques écoute sur `127.0.0.1`. Les compteurs sont globaux et spécialisés OIDC ; les routes génériques deviennent `other`. La cardinalité est déjà bornée, mais la classification n'est pas adaptée au framework.
- Le conteneur composite possède rollback, fermeture inverse et agrégation d'erreurs ; plusieurs assertions de rollback passent dans la baseline. Sa concurrence et les opérations tardives après timeout restent à qualifier.
- Le routeur gère déjà 404/405 avec `Allow`, paramètres, segments optionnels, wildcard nommé et ordre de spécificité. HEAD→GET et OPTIONS ne sont pas automatiques ; slashes répétés/finaux sont ignorés et paramètres conservés encodés.
- Readiness borne et mutualise les probes. Son contrat actuel signale une panne par rejet ; une résolution `false` n'est pas interprétée comme une panne.
- La factory de logs production filtre fortement messages/contextes. Un logger injecté ou un adaptateur construit directement n'hérite pas nécessairement de cette protection.

Limites à documenter : le compteur de requêtes baisse à l'obtention de la Response, pas à la fin du flux ; `createServerApp` n'applique pas les protections réseau/body de `Server`. Le serveur ne possède pas de listeners SIGTERM/SIGINT : ceux-ci relèvent actuellement du point d'entrée généré.

Les imports Prisma/Redis/signing-key du module health sont des imports de types, pas des chargements runtime. Ils empêchent néanmoins un typecheck autonome ; les clés DI concrètes conservent le couplage applicatif. Le guard du loader est, lui, un import runtime.

## Inventaire de maturité

| Domaine | Code présent | Ce qui reste à prouver ou construire |
|---|---|---|
| HTTP Bun | Server et gestion d'arrêt | Installation, drain réseau, arrêt borné, ownership des signaux |
| Routes | YAML/programmatique, matching et middleware | Découplage guards, contrat doublons/méthodes/encoding, inférence |
| DI | Conteneur asynchrone et tests | Résolution concurrente, cycles, échec factory et ownership |
| Modules/resources | Composition, rollback et fermeture inverse avec tests | Concurrence, budgets de démarrage et nettoyage tardif |
| Configuration | Accesseurs typés et budgets | Schéma/diagnostics fail-fast et politique de compatibilité |
| Logs | Contrat, adaptateurs Pino et mémoire | Dépendances déclarées, redaction et corrélation |
| Probes | Readiness et module health | Probes génériques indépendantes de DB/OIDC privés |
| Métriques | Service Prometheus | Retrait noms/URI OIDC, cardinalité et couverture des erreurs |
| Erreurs | Intercepteur HTTP | Hiérarchie publique et format RFC 9457 unifié |
| Validation | Pas de couche déclarative dédiée | Standard Schema, politique de parsing, inférence et erreurs |
| Sécurité HTTP | Limite de body dans le serveur | Middlewares standards, proxy policy et preuves réseau |
| Testing public | Tests internes | Harnais officiel en mémoire + tests consommateurs |
| CLI | Templates base/module, installation optionnelle | Tests, protection cible existante, lifecycle et readiness des templates |
| Communauté/release | Manifests 0.1.0 et README | CI, archives, sécurité, contribution, migrations, pilotes |

La présence d'une primitive n'atteste pas toute sa sémantique. Les contrats détaillés sont dans [contrats-framework.md](./contrats-framework.md).

## Audit du parcours CLI

Les fichiers [template](../packages/create-stele/src/template.ts), [scaffold](../packages/create-stele/src/scaffold.ts), [cli](../packages/create-stele/src/cli.ts) et [validate](../packages/create-stele/src/validate.ts) ont été lus.

- La validation du nom interdit slash et traversée depuis l'interface CLI ; elle ne vérifie pas que la cible est absente.
- `mkdir({ recursive: true })` puis `writeFile` peuvent écraser des fichiers existants. Refuser la cible occupée et tester la conservation des données.
- Les templates proposent `/health/ready` en réponse statique 200. Ce n'est pas une probe des ressources ; corriger avant de recommander le scaffold en production.
- Le template module appelle `app.start()` avant `server.start()` ; il faut garantir la fermeture si le serveur échoue et traiter SIGINT comme SIGTERM.
- Le CLI possède un shebang Bun et utilise `Bun.spawn`. La possibilité npm/pnpm concerne l'installation, pas une compatibilité runtime Node.
- Le template dépend du cœur en version `^0.1.0` ; publication et contenu registry non vérifiés.
- Aucun script ni fichier de test CLI présent. Le choix des templates n'est donc pas validé par une suite dédiée.

## Preuves locales

Environnement de l'import : Bun **1.4.2**, macOS arm64.

```sh
bun -e 'import("./packages/core/index.ts").then(() => console.log("IMPORT_OK"))'
```

Résultat : sortie **1**, `Cannot find package 'pino'` depuis `services/logger/logger.adapter.ts`. Cela suffit à invalider la promesse d'import immédiat dans cet environnement.

Baseline terminée dans l'environnement local existant, sans réinstallation des dépendances :

| Commande | Résultat observé |
|---|---|
| `bun run test` | Sortie 1 ; 46 pass, 9 fail, 9 errors ; 55 tests répartis sur 16 fichiers selon Bun |
| `bun run typecheck` | Sortie 2 ; les deux packages échouent avec TS2688 : définition `bun-types` introuvable |

Les échecs de chargement comprennent `yaml` et des modules privés `@/shared/…` et `@/modules/oidc/…`. Les tests effectivement exécutés couvrent notamment routage, résolution d'entrée, readiness et rollback des modules.

Ces résultats ne sont pas ceux d'une installation propre avec lockfile figé. Ils confirment une baseline locale rouge ; un clone propre et un smoke d'archive restent nécessaires après réparation. Le typecheck bloqué en configuration ne permet pas de conclure sur les autres erreurs de types.

Aucun benchmark n'a été exécuté. Aucune affirmation de débit, de latence ou de supériorité sur un autre framework n'est retenue.

## Arbitrage recommandé

1. **G0 : rendre le package autonome, sûr et distribuable.** Retirer imports métier, déclarer dépendances, réparer baseline, unicité DI et rollback du serveur ; tester les archives/scaffolds indépendants.
2. **G1 : stabiliser le parcours API.** Erreurs, pipeline, harnais de test et validation avant générateurs ou nouvelles intégrations.
3. **G2 : qualifier sous panne.** Lifecycle, probes, logs, charge, réseau et rollback avec preuves.
4. **G3 : ouvrir une beta supportable.** Documentation anglaise, sécurité, contribution, CI et utilisateurs pilotes.
5. Reporter WebSockets, OpenAPI et plugins officiels jusqu'à réussite des gates précédents.

Ne pas ajouter une dependency pour masquer un couplage applicatif ; ne pas supprimer un test de panne uniquement pour verdir la suite. Déplacer les intégrations spécifiques avec leur contrat et conserver les scénarios génériques dans le core.

## Documentation issue de cette revue

- [Vision produit](./vision-produit.md) : publics, valeur, périmètre et métriques de validation.
- [Suivi](./suivi.md) : tickets, priorités, gates et critères d'acceptation.
- [Contrats](./contrats-framework.md) : garanties à spécifier/tester, non API disponibles.
- [Production](./production.md) : partage des responsabilités et qualification.
- [Communauté](./communaute.md) : contribution, versionnement, sécurité et gouvernance proposés.

Prochaine action recommandée : traiter PKG-01/02 et TEST-01, puis tester un import depuis une archive installée hors du dépôt.

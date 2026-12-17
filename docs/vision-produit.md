# Vision produit — Stele

> **Référence 1.0.0** — Consulter le [guide du cœur](../packages/core/README.md), le [suivi actuel](suivi.md) et le [rapport du 17 décembre](qualification-1.0.md). Les propositions et campagnes historiques ci-dessous restent attachées à leur révision.

> Proposition de cadrage du Product Owner, 5 octobre 2026. Les capacités cibles ne sont pas des API disponibles. État réel : [audit](./audit.md). Livraison : [suivi](./suivi.md).

## Problème et positionnement

Les équipes Bun ont besoin d'organiser leurs API et leurs ressources sans réinventer leur démarrage, leur arrêt et leurs tests. Un routeur rapide seul ne résout pas ce problème.

**Stele doit devenir un framework HTTP Bun-native, modulaire et sans décorateurs, dont les contrats opérationnels sont explicites et testables.** Sa valeur : une application compréhensible, vérifiable et exploitable, pas un record de débit.

Le noyau doit fonctionner hors de ce monorepo. Un exemple qui dépend du tsconfig local ou d'un service OIDC privé n'est pas un produit réutilisable.

## Utilisateurs prioritaires

| Public | Besoin | Parcours à réussir |
|---|---|---|
| Développeur Bun indépendant | Construire une API sans assemblage fragile | Créer une app, ajouter une route, valider une entrée, tester |
| Équipe backend | Structurer des modules et leurs dépendances | Composer deux modules, injecter une ressource, isoler un test |
| Responsable exploitation | Déployer et diagnostiquer sans surprises | Vérifier readiness, interrompre proprement, enquêter sans fuite de secrets |
| Contributeur open source | Comprendre et améliorer un contrat | Installer depuis un clone propre, lancer les tests, proposer une PR |

## Choix de produit proposés

1. **Bun est le runtime contractuel.** npm/pnpm peuvent installer des packages ; cela ne promet aucune exécution sous Node.js.
2. **Petit noyau, extensions explicites.** HTTP, modules, DI, lifecycle et contrats d'observabilité dans le core. OIDC, ORM et clients de persistance hors du core.
3. **Une source de vérité des routes.** Les routes TypeScript portent les types ; le YAML reste une entrée optionnelle validée au démarrage, sans promesse d'inférence statique équivalente.
4. **Web standards.** Conserver Request, Response et AbortSignal. Ne pas créer un protocole propriétaire ni masquer le streaming.
5. **Sûr par contrat.** Une erreur inattendue ne révèle pas de stack ; un timeout ne promet pas l'arrêt d'une opération qui ignore son signal.
6. **Distribution avant extension.** Le test déterminant est celui du package installé dans une application indépendante.
7. **Pas d'intégration obligatoire à une base ou à un fournisseur d'identité.** Les probes de dépendances sont enregistrées par l'application.

Ces choix sont des recommandations à ratifier par les mainteneurs, pas des comportements déjà garantis.

## Périmètre de la première version publique fiable

### Inclus

- Installation depuis les artefacts publiables, exports utilisables et dépendances explicites.
- Routage déterministe, erreurs HTTP documentées et pipeline middleware testable.
- Validation d'entrée avec types inférés et adaptateurs Standard Schema.
- Lifecycle avec rollback de démarrage, arrêt borné et probes réellement branchées.
- Logs structurés, request ID et métriques sans dépendance métier.
- Harnais HTTP en mémoire, tests réseau dédiés et exemple de déploiement reproductible.
- Documentation d'installation, de contribution, de sécurité et de migration.

### Différé

WebSockets, génération de code, catalogue de plugins, client RPC typé, ORM officiel, tâches distribuées et SSR. Ces axes de l'audit initial restent utiles après les gates de fiabilité.

### Hors promesse

Compatibilité universelle Node/Deno, authentification automatique, durabilité d'un rate limiter en mémoire, haute disponibilité fournie par le framework, conformité réglementaire et performance supérieure sans benchmark comparable.

## Validation de la valeur

Les seuils suivants sont des objectifs proposés, non des résultats mesurés.

| Signal | Cible de validation | Méthode |
|---|---|---|
| Premier succès | 3 utilisateurs Bun externes sur 5 servent et testent une route en moins de 15 min | Session depuis un environnement propre, sans assistance |
| Distribution | Tous les exports documentés importables hors monorepo | Smoke des archives core/CLI dans un dossier temporaire |
| Compréhension | Un utilisateur sait expliquer readiness et shutdown depuis les guides | Revue du tutoriel et scénario d'arrêt |
| Fiabilité | Aucun P0 ouvert et gates techniques verts | Rapport CI joint à la candidate de release |
| Adoption utile | Deux applications pilotes indépendantes avec retour documenté | Incidents, friction et migrations consignés |

Téléchargements et étoiles ne prouvent ni l'usage réel ni la robustesse.

## Critères pour décider

Prioriser d'abord un risque bloquant l'installation ou la sûreté, puis le parcours utilisateur complet. Reporter une fonctionnalité qui ajoute une deuxième manière de faire sans améliorer ces parcours.

Chaque proposition doit préciser : utilisateur, problème, comportement public, scénario de panne, coût de maintenance et preuve attendue. La vitesse d'exécution seule ne suffit pas.

## Prochaine étape

G0 est réaccepté sur a7654c7 pour les artefacts locaux. Prioriser DI-02/LIFE-01 et compléter le parcours G1 du [suivi](./suivi.md), puis faire essayer une application générée à des utilisateurs Bun externes. Réviser ce cadrage à partir des retours, pas d'une liste de fonctionnalités concurrentes.

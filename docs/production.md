# Production : conditions de qualification

> Checklist cible, pas certification. Au 7 octobre 2026, G0 est réaccepté sur a7654c7 (Bun 1.4.2/macOS arm64), mais aucune qualification production n'est établie. Voir les risques actuels dans l'[évaluation de maturité](./evaluation-marche.md) et le [suivi](./suivi.md), distincts de l'audit historique.

## Responsabilités

| Framework | Application | Infrastructure |
|---|---|---|
| Pipeline HTTP, limites documentées, lifecycle, probes composables | AuthN/AuthZ, secrets, validation métier, transactions, dépendances | TLS, isolation réseau, proxy, ressources, sauvegardes, orchestration |
| Logs/mesures sûrs par défaut | Redaction métier, choix des SLO et alertes | Collecte, rétention et accès aux logs |
| Signal et drain testés | Opérations annulables ou bornées | Grace period et routage hors des instances non prêtes |

Le framework ne garantit ni disponibilité de la base, ni livraison exactement une fois, ni redémarrage sans perte d'état applicatif.

## Avant de déployer

- [x] Installer l'archive candidate dans une application propre ; aucun alias privé ni dépendance implicite.
- [ ] Épingler Bun, dépendances et lockfile ; installer avec `bun install --frozen-lockfile`.
- [ ] Passer tests unitaires, types, tests de distribution et intégrations sur les plateformes supportées.
- [x] Vérifier chaque export documenté et les deux templates du CLI.
- [ ] Publier limites connues, migration et versions validées.
- [x] Confirmer la provenance du code et l'autorisation de distribution sous MIT.
- [ ] Auditer les licences des dépendances transitives avant publication registry.

Le manifest déclare actuellement Bun `>=1.0.0`. Ce n'est pas une matrice testée. Définir une version minimale depuis des preuves, puis vérifier la version stable courante à chaque release.

## Démarrage et probes

Une liveness confirme que le processus peut répondre. Une readiness décide s'il peut recevoir du trafic métier. Une réponse YAML statique 200 à `/health/ready` n'établit pas l'état des dépendances.

Les templates utilisent désormais `HealthModule` et ses handlers injectés. Sans probe applicative, readiness confirme seulement qu'aucune dépendance n'a été déclarée ; une application avec DB, cache ou service externe doit injecter ses probes et tester leurs pannes.

Contrat cible : readiness false pendant startup et drain, probes bornées, erreurs et dépendances présentées sans secrets. Liveness ne doit pas déclencher de coûteuse cascade vers la base.

- [ ] Échec de configuration : sortie non nulle et diagnostic sûr avant écoute.
- [ ] Échec d'acquisition : rollback des ressources déjà démarrées.
- [ ] Dépendance indisponible : readiness 503, processus encore diagnostiquable.
- [ ] Retour de la dépendance : récupération testée sans fuite de connexions.

## Arrêt

Séquence cible : retirer readiness → arrêter l'admission → drainer les requêtes dans un budget → fermer les ressources en ordre inverse → fermer télémétrie et listeners.

Le délai de l'orchestrateur doit dépasser le budget total d'arrêt plus une marge mesurée. Ne pas additionner arbitrairement des délais par ressource sans borne globale.

- [ ] SIGTERM et SIGINT testés dans un processus enfant.
- [ ] Appels stop répétés sûrs ; un seul propriétaire des handlers de signaux.
- [ ] Requête longue et stream interrompu testés.
- [ ] Ressource dont stop échoue : les autres fermetures ont quand même lieu.
- [ ] Budget dépassé : politique de sortie documentée ; aucun succès silencieux.

Le serveur n'enregistre pas lui-même les signaux. Les deux scaffolds en possèdent l'orchestration et leur smoke en processus enfant vérifie SIGTERM pour le template base et SIGINT pour le template module. Les requêtes lentes, streams et dépassements de budget restent à qualifier.

## Exposition réseau et données

- Exposer l'application derrière TLS. Le serveur écoute par défaut sur `0.0.0.0`, pas uniquement localhost.
- Garder le port métriques privé et contrôler son accès si activé.
- Définir proxies de confiance avant de baser quotas ou audits sur l'IP transmise.
- Borner body, headers, temps de traitement, connexions et queues selon le cas d'usage.
- Prévoir validation, rate limiting et limites au proxy tant que les protections framework ne sont pas livrées.
- Ne pas écrire tokens, cookies, mots de passe ou données personnelles dans les logs/labels.
- Injecter les secrets à l'exécution ; ne pas copier `.env` dans une image ou une archive.

Les noms exacts de configuration disponibles se trouvent dans le code et les README. Les budgets de cette checklist ne sont pas tous configurables aujourd'hui.

## Observabilité et essais de charge

Mesurer débit, erreurs, latence p50/p95/p99, RSS, CPU, connexions et comportement sous saturation. Définir les seuils pour une application représentative ; ne pas annoncer un débit universel.

Un benchmark doit joindre Bun, OS/architecture, matériel, concurrence, payload, durée, échauffement, commit ou hash d'artefact et configuration. Comparer des fonctionnalités équivalentes, pas une route nue à une API validée.

Tester trafic nominal, dépassement de body, JSON invalide, refus de quotas, base lente, base coupée, client interrompu et redémarrage sous charge. Mesurer la récupération et la mémoire après retour au calme.

Les métriques actuelles contiennent des préfixes OIDC et des URI spécifiques. Ne pas construire un dashboard générique sur ces noms avant la refonte et une migration documentée.

## Livraison et rollback

Avant promotion : candidate installable, smoke des routes/probes, rapport de tests, note des ruptures et essai de retour à la version précédente.

Commencer par une application pilote non critique. Une migration de base relève de l'application ; le rollback du framework ne restaure pas automatiquement ses données.

Dockerfile, manifeste Kubernetes et CI ne sont pas fournis actuellement. Les ajouter seulement avec un smoke exécuté ; un exemple YAML seul n'est pas une preuve de déploiement.

## Preuves à archiver par release

| Preuve | Résultat attendu |
|---|---|
| Archive + empreinte | Installation indépendante reproductible |
| CI unité/types/distribution | Zéro erreur sur la matrice annoncée |
| Tests réseau et fault injection | Drain, limite body, récupération démontrés |
| Rapport de charge | Environnement et seuils explicites |
| Audit de dépendances/sécurité | Aucun risque critique non accepté |
| Smoke et rollback pilote | Parcours métier intact après retour arrière |

## Vérification locale disponible

```sh
bun --version
bun run test
bun run typecheck
bun run test:package
```

Ces commandes sont des premières vérifications, pas les gates complets ci-dessus. Le [suivi](./suivi.md) indique les preuves encore absentes.

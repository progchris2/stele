# Contribution et maintenance communautaire

> **Référence 1.0.0** — Consulter le [guide du cœur](../packages/core/README.md), le [suivi actuel](suivi.md) et le [rapport du 17 décembre](qualification-1.0.md). Les propositions et campagnes historiques ci-dessous restent attachées à leur révision.

> Politique proposée pour préparer l'ouverture du projet. Les rôles, canaux de sécurité et automatisations doivent être activés par les mainteneurs avant toute release publique qualifiée.

## Parcours contributeur actuel

Depuis la racine, avec Bun installé :

```sh
bun install --frozen-lockfile
bun run test
bun run typecheck
```

La baseline sur a7654c7 est verte depuis clone propre : 148 tests, types et qualification des archives core/CLI réussis avec Bun 1.4.2/macOS arm64. G0 est réaccepté ; voir le [suivi](./suivi.md) pour les preuves et limites. Ne pas contourner un échec en installant localement une dépendance non déclarée sans corriger le manifest.

Le dépôt est versionné ; la qualification courante ne prouve pas l'existence d'une CI de release ni d'un guide de contribution racine opérationnel. L'URL GitHub présente dans le template n'a pas été vérifiée ; ne pas la traiter comme canal de support officiel.

## Proposition de contribution

1. Décrire le problème utilisateur et fournir une reproduction minimale.
2. Pour une nouvelle API, ouvrir une proposition de contrat : types, erreurs, ordre lifecycle, compatibilité et alternatives.
3. Ajouter un test qui échoue avant la correction, puis le correctif minimal.
4. Mettre à jour la documentation et les exemples affectés ; vérifier le package depuis une application externe.
5. Soumettre une PR avec résultats des commandes, risques, changements publics et migration si nécessaire.

Les mainteneurs doivent fournir des modèles d'issues bug/feature et une checklist PR. Les contributions de documentation, exemples et reproductions ont la même valeur que de nouvelles fonctions.

## Definition of Done

- [ ] Critères d'acceptation du ticket reproduits et satisfaits.
- [ ] Tests positifs, de panne et de types pertinents ajoutés.
- [ ] Tests et typecheck verts ; intégrations exécutées si le changement touche leur contrat.
- [ ] Aucun import applicatif dans le core, aucune dépendance utilisée mais non déclarée.
- [ ] Contrat public, changelog et migration mis à jour.
- [ ] Aucun secret dans code, logs, snapshots ou exemples.
- [ ] Exemple consommateur ou scaffold testé si exports/templates changent.
- [ ] Revue indépendante ; responsable de maintenance identifié.

Un pourcentage de couverture ne remplace pas des assertions sur les pannes, la distribution et l'arrêt.

## Versions et compatibilité

Proposition : utiliser SemVer et un changelog par package. Durant la série 0.x, annoncer toute rupture avant publication et fournir une migration ; ne pas supposer que « pré-1.0 » dispense de compatibilité.

La version 1.0 signifie : API publique explicitée, gates de production satisfaits, politique de maintenance annoncée et utilisateurs pilotes. Ce n'est pas une date de calendrier.

Publier une matrice Bun minimum/stable × OS/architecture réellement testée. Les versions non testées sont « non qualifiées », pas implicitement compatibles. Distinguer runtime Bun et gestionnaires de packages.

Définir avant release : fenêtre de support, traitement des correctifs critiques, politique de dépréciation et statut des plugins tiers. Ne pas promettre une LTS sans capacité de maintenance.

## Sécurité et confiance

Créer `SECURITY.md` avec un canal privé réellement surveillé, versions supportées et procédure de divulgation coordonnée. Ne jamais inventer une adresse ni demander de publier un exploit contenant des secrets en issue publique.

Définir le propriétaire des accès registry, protéger les releases et documenter récupération des comptes. Activer publication avec provenance lorsque l'infrastructure le permet et tester ce mécanisme.

La provenance originale et l'autorisation MIT sont confirmées dans le suivi ; les archives core et CLI contiennent leur LICENSE. Toute nouvelle source ou dépendance doit conserver une provenance et des droits de distribution vérifiables.

Un audit de dépendances complète la revue des flux et des logs ; il ne garantit pas l'absence de vulnérabilités. Les dépendances runtime du core sont déclarées et l'installation indépendante est qualifiée. L'audit des dépendances et de leurs licences transitives reste à réaliser avant publication registry.

## Gouvernance proposée

| Rôle à nommer | Responsabilité |
|---|---|
| Mainteneur core | Arbitrage des API, revues et contrats HTTP/lifecycle |
| Responsable release | Gates, archives, compatibilité et notes de migration |
| Référent sécurité | Canal privé, qualification et coordination des correctifs |
| Référent communauté | Parcours débutant, triage et retour des applications pilotes |

Une personne peut cumuler ces rôles au départ, mais aucun rôle ne doit être prétendu assuré sans nomination. Les délais de réponse sont à publier lorsque la capacité est connue.

## Documentation pour Bun

Conserver le cadrage produit en français si utile à l'équipe. Avant beta communautaire, proposer en anglais le getting started, la référence API, les erreurs, la contribution et les migrations.

Chaque exemple doit être exécutable et testable. Marquer séparément « disponible », « expérimental » et « proposé ». Éviter les badges de disponibilité ou performance sans preuve.

## Gate d'ouverture

Vérifier : README depuis une machine propre, LICENSE confirmée, CONTRIBUTING/SECURITY actifs, CI sur PR, archives installables, exemples testés, mainteneurs nommés et limites publiques.

Lancer ensuite une beta avec applications pilotes ; mesurer les frictions définies dans la [vision produit](./vision-produit.md) avant d'élargir le catalogue.

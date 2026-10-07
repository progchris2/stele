# Documentation Stele

**Stele 0.1.0 est un socle extrait en consolidation, pas un framework qualifié production.** Cette documentation distingue code présent, preuves obtenues et contrats proposés.

## Parcours de lecture

| Document | Question traitée | Nature |
|---|---|---|
| [Audit](./audit.md) | Quels constats et preuves historiques ont motivé le plan ? | Diagnostic historique |
| [Évaluation maturité et marché](./evaluation-marche.md) | Le produit actuel est-il adoptable et quelles preuves manquent ? | Référence évolutive, actualisée le 7 octobre 2026 |
| [Vision produit](./vision-produit.md) | Pour qui construire Stele et pourquoi ? | Cadrage PO proposé |
| [Suivi et gates](./suivi.md) | Que livrer ensuite et comment accepter une livraison ? | Backlog priorisé |
| [Contrats framework](./contrats-framework.md) | Quelles garanties stabiliser ? | Spécification cible |
| [Production](./production.md) | Quelles preuves réunir avant de déployer ? | Qualification cible |
| [Communauté](./communaute.md) | Comment contribuer et maintenir le produit ? | Politique proposée |
| [README core](../packages/core/README.md) | Quelle structure et quelle API sont présentes ? | Présentation technique avec réserves |

## Règles documentaires

- « Présent » signifie observable dans le code ; « vérifié » exige une commande et son résultat.
- Un statut livré exige tests, exemple indépendant, documentation et revue.
- Une proposition d'API n'est pas un import utilisable. Ne pas copier un contrat cible comme exemple de production.
- Aucun pourcentage subjectif ni date de livraison inventée. L'ordre des gates détermine la séquence.
- Un seul suivi : les IDs et statuts restent dans `suivi.md`, pas dans plusieurs checklists concurrentes.
- Remplacer les liens `file:///Users/…` par des chemins relatifs utilisables après clonage.

## Mise à jour

À chaque changement public : corriger le guide concerné, joindre les preuves, mettre à jour le ticket du suivi et publier la migration si nécessaire. À chaque revue de maturité ou candidate de release, actualiser l'[évaluation marché](./evaluation-marche.md) selon son protocole ; conserver les résultats antérieurs dans le journal du suivi. Après régression et correction, G0 est réaccepté sur a7654c7 : clone propre et artefacts core/CLI qualifiés sur Bun 1.4.2/macOS arm64. Les résultats historiques ne remplacent pas les tableaux courants du suivi.

Vérification minimale : `bun run test`, `bun run typecheck`, puis smoke des exemples modifiés. Ces commandes ne prouvent pas seules la qualification production.

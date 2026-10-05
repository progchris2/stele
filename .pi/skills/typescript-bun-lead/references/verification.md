# Matrice de vérification TypeScript/Bun

Sélectionne les lignes affectées par la demande. Ce tableau guide les tests ; il ne déclare aucun comportement implémenté.

| Domaine | Succès | Panne / concurrence | Preuve adaptée |
|---|---|---|---|
| Singleton DI | Une instance séquentielle | Résolutions parallèles, factory rejetée, provider remplacé | Test de compteur factory, identité et politique de retry |
| Startup | Tous les listeners/ressources ouverts | Deuxième acquisition échoue, start/start, start/stop | Tests de ressources + processus/socket réels |
| Shutdown | Fermeture inverse complète | SIGINT/SIGTERM, stop/stop, fermeture rejetée/bloquée | Processus enfant, observation des ports et timers |
| HTTP | Route et middleware attendus | 404/405/HEAD, doublons, double next, erreur middleware | Pipeline complet et réseau pour sémantique transport |
| Body | Payload accepté | Trop grand, longueur absente, upload lent, interruption | Vraie requête réseau ; mémoire bornée |
| Streaming | Flux consommable | Client interrompu, shutdown avant fin du flux | Connexion réelle et observation de fermeture |
| Validation | Données inférées après validation | JSON invalide, coercition booléenne, query répétée | Tests runtime et compilation |
| Scaffold | Deux templates générés | Cible occupée, symlink, option invalide, écriture partielle | Dossiers temporaires ; données préexistantes inchangées |
| Installation CLI | Gestionnaire réussi | Binaire absent, stderr volumineux, code non nul, annulation | Sous-processus contrôlé et borné, sans service distant obligatoire |
| Distribution | Chaque export importable | Dépendance oubliée, alias local, archive incomplète | Installation des archives hors workspace |
| Logs | Corrélation requête/erreur | Tokens/cookies/PII, adapter qui échoue | Assertions sur sortie expurgée et comportement HTTP |
| Métriques | Compteurs/durée cohérents | Route inconnue, erreurs précoces, cardinalité | Nombre borné de séries ; définition de durée documentée |
| Probes | Ready après acquisition | Dépendance lente/coupée, récupération, drain | Tests de pannes ; distinguer liveness et readiness |

## Discipline de preuve

- Note version Bun et environnement, commande, résultat, scénario et prérequis.
- Présente un résultat de lecture comme tel ; ne le transforme pas en test exécuté.
- Les mocks peuvent vérifier l'ordre, pas prouver le comportement réseau de Bun.
- Un package installé par lien workspace ne qualifie pas une archive registry.
- Un cache ne doit pas masquer les scénarios réseau, distribution et lifecycle de qualification.
- Une erreur de configuration du compilateur empêche de conclure sur le reste des types.
- Ne copie jamais un secret réel dans une fixture, un rapport ou un snapshot.

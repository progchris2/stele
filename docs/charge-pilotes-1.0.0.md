# Stele 1.0.0 · charge et endurance d’Atelier et Vigie

**17 décembre 2026.** Les deux pilotes ont tenu simultanément dix minutes à 150 requêtes métier par seconde chacun après une pointe de cinq secondes à 2 400/s chacun. Sur cette [campagne complète](evidence/charge-pilotes-2026-12-17/endurance.json), les 239 500 demandes planifiées ont été émises et validées. Aucun échec inattendu ni écart dans les données n’a été observé. Les deux optimisations sont dans les services applicatifs, sans changement du cœur Stele ni de son contrat de classes.

**Limite importante** — La pointe ne passe pas de façon reproductible avec abandon immédiat côté générateur. Sur trois répétitions, deux ont comporté des demandes non émises. Les trois essais comparatifs avec une file d’attente bornée côté client ont validé les 178 500 demandes prévues. La file est optionnelle et indépendante du serveur Stele. La section [Répétitions et limites de capacité](#répétitions-et-limites-de-capacité) détaille les écarts.

## Dix minutes d’endurance

| Mesure hors paliers préalables | Atelier | Vigie |
| --- | ---: | ---: |
| Appels métier validés | 90 000 | 90 000 |
| Débit observé | 150/s | 150/s |
| Médiane | 2,9 ms | 3,3 ms |
| p95 | 5,1 ms | 5,6 ms |
| p99 | 6,3 ms | 6,9 ms |
| Maximum | 41,70 ms | 55,50 ms |
| Mémoire résidente maximale échantillonnée | 58,28 Mio | 79,69 Mio |
| Médiane des 30 premiers relevés | 51,11 Mio | 62,41 Mio |
| Médiane des 30 derniers relevés | 43,89 Mio | 50,47 Mio |
| Évolution entre fenêtres | −7,22 Mio | −11,94 Mio |
| Utilisation CPU moyenne du processus | 0,09 cœur | 0,08 cœur |

![Évolution de la mémoire résidente des deux processus sur les dix minutes](evidence/charge-pilotes-2026-12-17/endurance.svg)

Atelier a répondu 63 000 fois avec le statut 200, 18 000 fois avec le statut 201 et 9 000 fois avec le statut 409 et le code métier attendu `ROOM_BUSY`. Vigie a servi 72 000 lectures et enregistré 18 000 mesures. La mémoire des processus ne montre pas de hausse durable sur ces 301 relevés. Un échantillonnage toutes les deux secondes peut manquer des pics brefs. Ces valeurs excluent le générateur et le processus Redis.

## Intégrité sur les paliers et l’endurance réunis

- **Atelier** a persisté ses 23 950 créations. Le fichier contient 73 951 réservations en incluant l’historique et la réservation témoin. Tous les identifiants attendus ont été retrouvés et aucun intervalle actif ne se chevauche dans une salle.
- **Vigie** a traité 23 950 écritures après la mesure témoin. Chacun des huit flux a reçu exactement la même séquence de 23 950 identifiants et valeurs. Les 319 ouvertures et fermetures supplémentaires n’ont laissé aucune connexion métier inattendue au repos.
- Après trois secondes de repos, les jauges indiquaient zéro requête active pour Atelier et huit pour Vigie. Vigie a clos ses huit flux et quitté proprement en 77 ms après SIGTERM. Le conteneur Redis temporaire a été retiré.

| Palier de la campagne complète | Atelier p95 / p99 | Vigie p95 / p99 |
| --- | ---: | ---: |
| 150/s, préchauffage | 5,2 / 6,4 ms | 5,8 / 7,2 ms |
| 400/s | 5,4 / 24,6 ms | 11,8 / 84,1 ms |
| 1 200/s | 5,2 / 9 ms | 5,7 / 8 ms |
| 2 400/s | 4,7 / 6,1 ms | 5,7 / 6,5 ms |
| 200/s, récupération | 5 / 5,8 ms | 5,4 / 6 ms |

La variabilité à 400/s mérite d’être surveillée. Sur la campagne complète, le p99 de Vigie a atteint 84,1 ms sur ce palier tout en restant sous le seuil de 100 ms. La pointe de cinq secondes ne donne pas une capacité soutenable à 2 400/s.

## Protocole reproductible

Les deux applications ont tourné simultanément dans des processus Bun 1.4.2 distincts sur macOS ARM64. Le générateur utilise leurs archives extraites hors du dépôt avec installation figée, des ports HTTP de bouclage, des jetons privés, un fichier SQLite et une instance Redis 7.4.9 dans Docker. L’empreinte SHA-256 du cœur reste `910cfdce446a260c3b421bc0f3e84bba98ea6ce7eaa2a244c511a47a9e86788a`. Les corrections de performance portent sur les deux applications. Les composants Stele restent des classes.

| Scénario par application | Durée | Demandes prévues par seconde | Total prévu |
| --- | ---: | ---: | ---: |
| Préchauffage | 5 s | 150 | 750 |
| Régime courant | 10 s | 400 | 4 000 |
| Charge haute | 10 s | 1 200 | 12 000 |
| Pointe | 5 s | 2 400 | 12 000 |
| Retour au calme | 5 s | 200 | 1 000 |
| Endurance sur les mêmes processus | 600 s | 150 | 90 000 |

**Atelier** démarre avec 50 000 réservations réparties entre les deux salles et une réservation témoin. Le trafic mélange 40 % de lectures unitaires, 20 % de consultations du planning, 20 % de créations, 10 % de répétitions avec la même clé et 10 % de conflits attendus. Après arrêt, une lecture directe de SQLite vérifie les identifiants persistés et les intervalles.

**Vigie** reçoit 20 % d’écritures et 80 % de lectures des dix dernières mesures. Huit abonnés suivent la station nord en continu. Le générateur ouvre et referme aussi des connexions à la station sud pendant les relevés. Chaque lecteur vérifie les identifiants des trames et calcule une empreinte sur les valeurs ordonnées. La référence provient des écritures confirmées, triées par identifiant de flux. La réponse finale sur les 50 mesures les plus récentes est également contrôlée. Le quota local est réglé à 200 000 requêtes par minute dans le seul processus de charge pour représenter plusieurs clients derrière une seule adresse. Les contrôles fonctionnels exercent séparément les refus 429.

**Mesure** — Le générateur planifie les deux flux de requêtes indépendamment des réponses, avec au plus 64 appels métier simultanés par application. Le temps mesuré va de l’échéance prévue à la lecture et à la validation de la réponse. Il inclut donc le retard de l’émetteur. Chaque demande non émise faute de place est comptée à part. Les percentiles sont calculés sur les appels terminés par rang supérieur et arrondis au dixième de milliseconde supérieur. Les sondes, les relevés des métriques et les abonnements SSE sont hors des totaux métier.

Les seuils locaux fixés dans le [scénario](../packages/core/scripts/pilot-load.ts) sont un p95 maximal de 50 ms, un p99 maximal de 100 ms et une hausse médiane de la mémoire résidente au plus égale à 32 Mio pendant l’endurance. Les contrôles exigent aussi zéro demande abandonnée, zéro erreur inattendue, aucune perte de données détectée et le retour au nombre prévu de requêtes actives après trois secondes de repos. Ces seuils servent à comparer les exécutions sur cet hôte.

## Incidents et corrections

Sur le [passage initial](evidence/charge-pilotes-2026-12-17/initial.json), 726 des 59 500 demandes prévues n’ont pas pu être émises. Les 58 774 réponses reçues ont satisfait leurs contrôles. Les omissions correspondent à la saturation du plafond du client. Ce sont des échecs du scénario, distincts des refus ou erreurs HTTP.

| Mesure | Avant | [Après correction](evidence/charge-pilotes-2026-12-17/charge.json) |
| --- | ---: | ---: |
| Atelier, demandes non émises à la pointe | 517 | 0 |
| Atelier, p95 / p99 à la pointe | 41,8 / 57,5 ms | 4,8 / 8,2 ms |
| Vigie, demandes non émises à 1 200/s | 209 | 0 |
| Vigie, p95 / p99 à 1 200/s | 4,9 / 96,4 ms | 5,7 / 7,2 ms |
| Redis, appels XRANGE sur les cinq paliers | 5 851 | 756 |

- **SQLite** — La recherche de conflit pouvait parcourir un historique croissant. Dans une salle, les créneaux actifs sont disjoints. Le [service Calendar](../pilots/atelier/src/calendar.ts) cherche donc le dernier début antérieur à la fin demandée, sous la transaction immédiate existante. Pour le planning, il inclut le dernier créneau antérieur à minuit s’il déborde sur le jour courant. Les [tests du calendrier](../pilots/atelier/test/calendar.test.ts) vérifient les limites UTC et comparent l’algorithme à une recherche exhaustive sur 8 000 demandes, 727 annulations et 800 plannings. Une importation externe doit préserver cette absence de chevauchements.
- **Redis et SSE** — Les abonnés déclenchaient des requêtes identiques. Le [service History](../pilots/vigie/src/history.ts) partage uniquement une lecture en cours pour une station et un curseur identiques. Les abonnés au repos partagent un délai par station. Chaque lecteur conserve son curseur, sa gestion de la contre-pression et sa fin de flux. Les lectures XRANGE observées reculent de 87,1 %. Les lectures d’historique XREVRANGE et les écritures XADD ne sont pas incluses dans cet indicateur.
- **Outillage** — La compression tar sous macOS ajoutait l’heure de création à l’en-tête gzip. La [préparation des archives](../packages/core/scripts/pilot-runtime.ts) sépare désormais l’assemblage tar de la compression. Deux préparations successives sur le même arbre ont produit le même manifeste. Les métadonnées des fichiers peuvent encore varier d’une machine à l’autre.

Les deux campagnes ont conservé le même plafond d’appels, les mêmes cadences et les mêmes seuils. Les durées varient selon le système hôte. Sur le premier passage corrigé, à 400/s, le retard maximal d’émission a dépassé 109 ms pour les deux pilotes. Les p99 respectifs de 50,4 et 55,9 ms incluent ce retard. Les résultats d’un seul palier ne permettent pas d’attribuer tous les écarts à une modification du code.

## Répétitions et limites de capacité

Le [contre-essai](evidence/charge-pilotes-2026-12-17/contre-essai.json) a enregistré 18 demandes non émises sur les 12 000 prévues pour Atelier à la pointe, alors que le p99 des appels effectués était de 13,3 ms. Trois séries locales de 8 000 écritures directes dans SQLite ont culminé sous 7 ms, sans reproduire les 39,37 ms observées sur HTTP. Ces mesures n’isolent pas une cause unique. Les paramètres de durabilité SQLite sont restés inchangés.

Le [générateur](../packages/core/scripts/pilot-measure.ts) vérifiait les échéances toutes les 4 ms. Au débit maximal, cela groupait en moyenne près de dix appels au même instant. Il adapte désormais ce délai entre 1 et 4 ms au débit demandé. La phase d’endurance conserve ses 4 ms. Les échéances initiales, la limite de 64 appels simultanés et les seuils sont inchangés.

Un second mode, sélectionné avec `--queue`, traite les attentes dans l’ordre d’arrivée. La file côté client accepte 256 demandes supplémentaires par pilote avec une expiration à 200 ms. Elle n’augmente pas la concurrence HTTP. Chaque appel reste chronométré à partir de son échéance initiale. Un débordement ou une expiration fait échouer le contrôle. Les mesures de ce mode doivent être distinguées du mode avec abandon immédiat.

| Mode | Demandes en attente | Non émises Atelier | Non émises Vigie | Échecs parmi les appels émis | Pire p99 par palier |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Direct 1](evidence/charge-pilotes-2026-12-17/confirmation-1.json) | 0 | 0 | 139 | 0 | 18,2 ms |
| [Direct 2](evidence/charge-pilotes-2026-12-17/confirmation-2.json) | 0 | 20 | 138 | 0 | 52,9 ms |
| [Direct 3](evidence/charge-pilotes-2026-12-17/confirmation-3.json) | 0 | 0 | 0 | 0 | 6,6 ms |
| [File 1](evidence/charge-pilotes-2026-12-17/file-1.json) | 0 | 0 | 0 | 0 | 67 ms |
| [File 2](evidence/charge-pilotes-2026-12-17/file-2.json) | 27 | 0 | 0 | 0 | 16,3 ms |
| [File 3](evidence/charge-pilotes-2026-12-17/file-3.json) | 13 | 0 | 0 | 0 | 66,5 ms |

En mode direct, les trois répétitions totalisent 297 demandes non émises. Avec la file, 40 demandes ont attendu avant envoi et aucune n’a expiré. La profondeur maximale observée a été de 26. Les essais sont successifs sur le même hôte avec de nouveaux processus. Les 40 attentes ne peuvent donc pas être assimilées aux 297 demandes des autres passages.

Les comptes couvrent chaque série de 59 500 demandes sur cinq paliers. Les appels métier en erreur et les demandes jamais parties sont comptés séparément. Les données permettent de voir la variabilité sur un hôte partagé. Un bon p99 n’exclut pas un événement de saturation plus rare. L’origine exacte des pauses intermittentes, notamment la part du système hôte, du moteur Bun et du trajet vers Redis dans Docker, reste indéterminée.

## Rejouer et interpréter

Les contrôles finaux ont réussi sur les 582 tests du dépôt (61 fichiers), les 5 tests d’Atelier et les 5 tests de Vigie. Les essais multiprocessus avec pause et reprise de Redis, les exports OpenAPI, les contrôles de typage et les audits des installations ont également réussi.

Le [guide des pilotes](../pilots/README.md) fournit les prérequis Docker et les commandes. Les contrôles usuels sont `bun run verify` puis `bun run pilots:verify`. Les commandes `bun run pilots:load`, `bun run pilots:load --queue` et `bun run pilots:soak` exécutent les profils de performance à la demande. Les preuves datées sont conservées dans [le dossier de cette campagne](evidence/charge-pilotes-2026-12-17/).

Les archives distribuées après l’endurance incluent le test supplémentaire de comparaison exhaustive et la correction de compression. Le code exécuté par les deux applications, leurs dépendances verrouillées et l’archive Stele ont été comparés octet par octet à ceux du passage de dix minutes.

Pour dimensionner un déploiement, retenir les 150 demandes par seconde et par pilote comme un niveau observé pendant dix minutes avec ces données et ce matériel. Mesurer à nouveau sur l’infrastructure cible avec le trafic et les quotas réels. Le scénario local ne couvre ni les accès réseau distants, ni une journée complète d’exploitation, ni la capacité maximale de Stele.

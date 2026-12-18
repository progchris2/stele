# Qualification locale de Stele View 1.0.0

Campagne du 18 décembre 2026 sur macOS ARM64 avec Bun 1.4.2. Les résultats portent sur les archives locales. La [procédure de livraison](publication.md) conserve l’approbation individuelle de chaque paquet.

## Reproduire les contrôles

Depuis la racine du dépôt, avec Node.js 26 et Chrome installés, exécuter les commandes suivantes.

```bash
bun install --frozen-lockfile
bun run release:local
(cd dist/1.0.1 && shasum -a 256 -c SHA256SUMS)
BROWSER_CHANNEL=chrome LOG_LEVEL=error bun run view:verify --browser --bench --keep
cmp dist/1.0.1/stele-view-1.0.0.tgz dist/view/stele-view-1.0.0.tgz
```

Le dossier de sortie de `release:local` porte la version du cœur. Le moteur Twig est préparé depuis les dépendances verrouillées. Une seconde reconstruction à partir des seuls fichiers de l’index Git, après `bun install --frozen-lockfile --ignore-scripts`, a donné des archives identiques octet pour octet pour les trois paquets avec le contrôle `release-target.ts`.

| Archive | SHA-256 local |
| --- | --- |
| `stele-view-1.0.0.tgz` | `84e9343a3fb767b275fe9a85a8bf2c92cf17896a0db1e2c48324d77c0eceff70` |
| `create-stele-1.1.0.tgz` | `40b09f0d7bb0eb997f7202f73caf1c6651d3a265bd4224805410731e80f9c732` |
| `stele-core-1.0.1.tgz` | `1c276777b6eeb27d0609b19bc0f904c964b8f2e1e58051b85c6faf3ada502fb5` |

Pour npm, relever l’empreinte sur la release GitHub du commit fusionné. Les empreintes locales documentent uniquement cette campagne.

## Contrôles fonctionnels

- Le dépôt passe le contrôle des types, le lint et 644 tests dans 66 fichiers. `bun audit` ne signale aucune vulnérabilité connue lors de la campagne, y compris dans les quatre applications installées.
- Le générateur installé depuis son archive crée quatre projets isolés. Les contrôles portent sur les imports publics, les usages TypeScript interdits, la compilation Vite, les tests de chaque application et les réponses HTTP. Une écriture sans jeton CSRF valable reçoit 403. Un fichier absent du manifeste reçoit 404.
- Chrome vérifie le rendu mobile à 375 px. Le carnet affiche les balises de la note comme du texte et accepte une saisie continue de 120 caractères. Le compteur se reconnecte sans doubler ses événements. Les trois clients Inertia enregistrent un atelier et reviennent à la liste sans recharger le document.
- Les régressions couvertes incluent l’échappement HTML des blocs hérités, des macros et des inclusions, la conservation du cache après une erreur de compilation, l’isolation des requêtes simultanées et le rejet d’une écriture tardive après rotation de session.
- La documentation passe neuf scénarios navigateur. Les guides français et anglais utilisent directement les fichiers du générateur. Les contrôles du site comparent le texte visible et le contenu du bouton de copie aux sources.

## Mesure HTTP courte

Chaque application reçoit 1 200 requêtes GET sur la boucle locale, avec douze clients concurrents et une même session, après un contrôle fonctionnel. Le carnet sert du HTML. Les agendas alternent HTML et JSON Inertia. Le chronométrage inclut la lecture et la vérification du corps. Les 4 800 réponses ont satisfait les assertions.

| Application | Requêtes/s | Latence p95 |
| --- | ---: | ---: |
| Carnet Twig | 12 792 | 1,49 ms |
| Agenda Vue | 22 762 | 0,95 ms |
| Agenda React | 22 162 | 1,06 ms |
| Agenda Svelte | 22 063 | 1,00 ms |

Le client et le serveur tournent sur la même machine. Le test mesure le traitement HTTP sans rendu navigateur, TLS, base de données ou stockage distant. Les trois agendas utilisent le même contrôleur serveur. Leurs écarts ne permettent pas de classer les bibliothèques clientes. Cette mesure courte ne prédit ni le débit en production ni la tenue dans le temps.

## Limites de la version

Le dialecte de template est celui de Twing 7.3.1, avec des adaptations contrôlées à la construction. Toute mise à niveau du moteur nécessite de revoir ces adaptations. Le rendu Inertia s’effectue côté navigateur. Les sessions par défaut résident dans un seul processus. Voir la [référence Stele View](../packages/stele-view/README.md) pour le contrat de chaque classe.

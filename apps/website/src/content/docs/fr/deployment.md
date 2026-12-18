---
title: "Déploiement et cycle de vie"
description: "Démarrez un conteneur Bun, vérifiez sa disponibilité, observez-le et arrêtez-le proprement."
---

Pour un projet créé avec le gestionnaire Bun, conservez `bun.lock`, `package.json`, `main.ts` et `src/` ensemble. Cet exemple lance l’application générée avec l’utilisateur non privilégié de l’image Bun.

```dockerfile
FROM oven/bun:1.4.2
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile --ignore-scripts
COPY src/ ./src/
COPY main.ts ./
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4444
USER bun
EXPOSE 4444
CMD ["bun", "main.ts"]
```

## Démarrer et vérifier

```bash
docker build -t stele-demo .
docker run --rm -d --name stele-demo -p 127.0.0.1:4444:4444 stele-demo
curl --fail http://127.0.0.1:4444/health/ready
docker stop --time 45 stele-demo
```

Le service écoute sur toutes les interfaces du conteneur. Docker expose uniquement le port local dans cet exemple. Pour le trafic public, prévoyez un frontal TLS et configurez les [origines](../configuration/) des clients web.

## Santé et disponibilité

- `GET /health/live` vérifie la vie du service. `GET /health/ready` indique sa capacité à recevoir du trafic. `health: false` désactive les deux routes.
- Implémentez `Probe.check()` avec un contrôle de dépendance borné qui renvoie true en cas de succès. Déclarez la classe dans `probes`. Par défaut, le délai est de 750 ms et le cache de 250 ms.
- Redéfinissez `protected acceptsTraffic()` pour retirer l’instance selon vos règles. Consultez `app.metrics` ou utilisez une écoute privée pour les métriques.

## Remplacer une instance

Démarrez la nouvelle version, attendez sa disponibilité et vérifiez une requête métier. Si elle échoue, conservez l’ancienne image. Sinon, basculez le trafic, envoyez SIGTERM à l’ancien processus et laissez le temps nécessaire au nettoyage. Le point d’entrée généré appelle `stop()`.

## Ordre de démarrage et d’arrêt

1. Stele construit le graphe des composants. Le démarrage et l’inspection disposent de 30 secondes par défaut. Évitez les entrées-sorties dans les constructeurs.
2. Les services démarrent après leurs dépendances. Ouvrez les ressources dans `start()` et prévoyez le nettoyage d’une acquisition partielle dans `stop()`. Si le démarrage se termine trop tard, Stele retire l’instance puis libère ses ressources.
3. Une fois l’application démarrée, vérifiez sa disponibilité avant de lui envoyer du trafic.
4. L’appel à `stop()` retire la disponibilité et déclenche `ctx.draining`. Terminez les flux et surveillez `ctx.signal` en cas de déconnexion du client.
5. Le serveur termine les connexions, puis attend les requêtes en mémoire et les sondes. Le délai par défaut est de 10 secondes par phase concernée. L’expiration peut déclencher une annulation. Un traitement qui ignore le signal peut continuer.
6. Les services s’arrêtent dans l’ordre inverse avec un budget de nettoyage distinct. Si l’arrêt échoue et que `hasPendingWork()` reste vrai, attendez la fin du travail et réessayez `stop()` avant de redémarrer. Un superviseur doit gérer les opérations qui ne se terminent jamais.

Consultez la [configuration](../configuration/) et les [limites](../limits/) pour les options et les flux.

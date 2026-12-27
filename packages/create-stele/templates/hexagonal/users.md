
## Créer et retrouver un utilisateur

Ce modèle nécessite `stele-core@^1.2.0`. Démarre le serveur puis lance cette commande dans un second terminal.

```sh
curl -i http://127.0.0.1:4444/users -H 'Content-Type: application/json' -d '{"username":"Ada"}'
```

La réponse 201 contient `user` et `requestId`. Copie le chemin de l’en-tête `Location` à la place de `/users/ID` dans la commande suivante.

```sh
curl -i http://127.0.0.1:4444/users/ID
```

Le nom commence par une lettre et comporte de 3 à 32 lettres ASCII, chiffres ou traits de soulignement. Les noms sont enregistrés en minuscules. Répéter la création renvoie 409. Un champ absent ou de type incorrect donne 400, un nom interdit donne 422 et un identifiant inconnu donne 404.

## Ports et adaptateurs

- `src/domain` contient les règles de l’entité User et les ports UserRepository et IdGenerator.
- `src/application/use-cases` contient CreateUser et GetUser. Lance `bun test tests/users.test.ts` pour les exercer sans Stele.
- `src/infrastructure` implémente les ports et traduit les erreurs métier en réponses HTTP. Lance `bun test tests/http.test.ts` pour vérifier les routes.
- `src/bootstrap/providers.ts` relie les ports aux adaptateurs. Pour changer de stockage, implémente UserRepository et adapte le branchement dans `src/bootstrap/persistence.ts`. Garantis l’unicité du nom au moment de l’insertion.

Le dépôt singleton partage les utilisateurs entre les requêtes. Les tests HTTP utilisent un dépôt en mémoire isolé.

CreateUser est créé par requête et reçoit un nouveau générateur d’identifiants à chaque injection (`transient`). GetUser reste singleton. La factory de REQUEST_ID lit le contexte HTTP. Stele propage automatiquement la portée `request` au contrôleur. Vérifie que le champ `requestId` correspond à l’en-tête `x-request-id` et change entre les requêtes.

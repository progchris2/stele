---
title: "Patterns architecturaux"
description: "Découvrez comment structurer votre application Stele avec les DTOs, mappers et principes d'architecture propre."
---

Une création de tâche manipule trois représentations. Le DTO d’entrée transporte le titre, l’objet du domaine ajoute l’identifiant et la ligne en base reprend les noms des colonnes. Deux fonctions de conversion relient le domaine et la base. Cette séparation permet de conserver la même opération en changeant de moteur de stockage.

## Suivre une requête

Le contrôleur transmet les données validées au cas d’utilisation. Celui-ci vérifie le titre et appelle le port du dépôt. Le présentateur HTTP construit la réponse sans conserver de données de requête dans un service partagé.

```ts
type CreateTask = { title: string };
type Task = { id: string; title: string };
type Row = { task_id: string; label: string };

export interface Repository {
  save(task: Task): Promise<void>;
  find(id: string): Promise<Task | undefined>;
}

const toRow = (task: Task): Row => ({ task_id: task.id, label: task.title });
const toTask = (row: Row): Task => ({ id: row.task_id, title: row.label });

class MemoryRepository implements Repository {
  private rows = new Map<string, Row>();
  async save(task: Task) {
    this.rows.set(task.id, toRow(task));
  }
  async find(id: string) {
    const row = this.rows.get(id);
    return row && toTask(row);
  }
}

class Create {
  constructor(private readonly tasks: Repository) {}
  async run(input: CreateTask): Promise<Task> {
    const title = input.title.trim();
    if (!title) throw new Error("Missing title");
    const task = { id: crypto.randomUUID(), title };
    await this.tasks.save(task);
    return task;
  }
}

function present(task: Task): Response {
  return Response.json(task, {
    status: 201,
    headers: { Location: "/tasks/" + task.id },
  });
}

const repository = new MemoryRepository();
const task = await new Create(repository).run({ title: "  Ship  " });
const response = present(task);
const saved = await repository.find(task.id);
if (response.status !== 201 || saved?.title !== "Ship") throw new Error("Round trip failed");
```

## Assembler l’application

Pour une petite fonctionnalité, conservez la commande d’écriture et la requête de lecture dans le même port. Séparez-les si le modèle de lecture ou les droits divergent. Dans un module plus large, placez l’entrée et l’opération dans la couche applicative, les règles métier dans le domaine, puis le dépôt et le présentateur HTTP dans les adaptateurs. Le [modèle hexagonal](../cli/) assemble ces dépendances au démarrage.

## Tester chaque frontière

Exécutez le cas d’utilisation avec le dépôt en mémoire. Vérifiez le refus d’un titre composé d’espaces avant de vous connecter à la base. Rejouez les assertions de sauvegarde et de lecture avec le véritable adaptateur sur une base jetable. Un test HTTP vérifie le statut, l’en-tête Location, les autorisations et le corps de la réponse. Voir les [tests](../testing/) et les [services](../services/).

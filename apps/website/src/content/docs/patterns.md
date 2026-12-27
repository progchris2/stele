---
title: "Architectural patterns"
description: "Learn how to structure your Stele application with DTOs, mappers, and clean architecture principles."
---

A task creation request has three representations. The input DTO carries the title, the domain object adds the identifier, and the database row uses physical column names. A mapper translates between the last two. Keeping this boundary explicit lets you use the same operation with different storage engines.

## Follow one request

The controller passes validated data to the use case. The use case owns the rule for an empty title and calls a repository port. The HTTP presenter builds the response without storing request data on a shared service.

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

## Connect the application

Keep the command (save) and query (find) together for a small feature. Separate their ports if the read model or access policy differs. In a larger module, put the input and operation in the application layer, business rules in the domain, and the repository and HTTP presenter in adapters. The [hexagonal template](../cli/) assembles these dependencies at startup.

## Test each boundary

Run the use case with the memory repository. Check whitespace-only input before opening a database connection. Then run the same save and find assertions against the real adapter with a disposable database. Use an HTTP test to check the status, Location header, authorization and response body. See [testing](../testing/) and [services](../services/).

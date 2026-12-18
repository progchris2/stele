---
title: "Release notes"
description: "Choose a Stele release and understand changes to the framework and generator."
---

## 1.1.0 · Core candidate

The [injection checks](../services/) reject incompatible dependency tuples when registering a route. The new `Inject` type also checks declarations independently. Add `as const` to multi-service lists before upgrading. See [migration steps](../migration/). This site still uses the published 1.0.1 package for its API reference.

The [HTTP comparison](../benchmarks/) measures the candidate against the earlier pipeline. [Atlas](../examples/#atlas) demonstrates how to keep two hotels’ JSON reports separate and when to paginate a list. See [versions and limits](../limits/) for the compatibility policy.

## Stele View 1.0.0 and create-stele 1.1.0 candidates

The [web templates](../view/) add a Twig notebook and Inertia agendas for Vue, React and Svelte. They use the optional `stele-view` package. Try the local archives while the npm quickstart remains on 1.0.1.

## 1.0.1 · Public npm packages

- [stele-core 1.0.1](https://github.com/progchris2/stele/releases/tag/core-v1.0.1) uses the unscoped npm name. Update the dependency and imports. The class API stays the same.
- [create-stele 1.0.1](https://github.com/progchris2/stele/releases/tag/create-stele-v1.0.1) generates both templates with `stele-core@^1.0.1`. Projects already generated retain their existing files.

The two packages have independent versions. This documentation covers the pair above. Read the [migration guide](../migration/) before upgrading.

## 1.0.0 · First stable API

Introduced route inspection, OpenAPI 3.1.1 export, explicit required bodies, cooperative draining and injectable configuration. Loopback became the default listening address. The original CLI pointed to the earlier scoped dependency. Use 1.0.1 for new applications.

## 0.2.0 · Class-based components

Introduced constructor injection, controller actions, route groups, middleware, guards, validators and in-memory testing. Removed public YAML, function-based and container entry points.

[Full repository history](https://github.com/progchris2/stele/blob/develop/CHANGELOG.md)

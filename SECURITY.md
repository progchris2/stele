# Security policy

## Reporting privately

Do not put vulnerabilities, credentials, personal data or live service details in public issues or pull requests. If the repository hosting your copy has [private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) enabled, use **Security → Report a vulnerability**. Otherwise contact the repository owner privately through a verified channel. If neither route exists, request a private contact without disclosing the finding.

Include the package and Bun versions, the affected configuration, impact and a minimal sanitized reproduction. The maintainer should reproduce the issue in isolation, agree on disclosure timing with the reporter, add a regression test and document the fixed version and upgrade steps.

The 1.x line is the target for fixes. No public reporting endpoint, named security team or response-time commitment has been verified for this local checkout. Verify the reporting path before public distribution.

## Operating an application

- Default to loopback. Configure allowed origins and trusted proxy addresses explicitly. Use application guards for access control and isolate management ports.
- Keep secrets out of public error details, request IDs, routes, log messages and fixtures. Log filtering does not make arbitrary application strings safe to publish.
- Set driver timeouts and handle cancellation in application services. Check readiness and wait for drainage before releasing dependencies.
- Run `bun audit` on both the workspace and the consumer lockfile. Review advisories before upgrades and test the affected dependency paths. See the [Bun audit guide](https://bun.com/docs/pm/cli/audit) and [OWASP REST guidance](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html).

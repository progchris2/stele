-- Review before applying to sqlite.

CREATE TABLE "users" (
  "id" VARCHAR(36) NOT NULL PRIMARY KEY,
  "username" VARCHAR(32) NOT NULL UNIQUE
);

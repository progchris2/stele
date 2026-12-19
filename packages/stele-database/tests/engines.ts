export const engines = [
  ["sqlite", "sqlite://:memory:"],
  ["postgres", process.env.STELE_TEST_POSTGRES_URL],
  ["mysql", process.env.STELE_TEST_MYSQL_URL],
] as const;

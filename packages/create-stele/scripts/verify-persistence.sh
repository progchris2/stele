#!/usr/bin/env bash
# Run only against fresh, loopback-only databases, including separate CLI catalogs.
set -euo pipefail

containers=()
cleanup() {
  if (( ${#containers[@]} )); then
    docker stop --time 10 "${containers[@]}" >/dev/null
  fi
}
trap cleanup EXIT

# PostgreSQL 17, MySQL 8.4 and MongoDB 8.0. Use the same images in CI and locally.
pg=$(docker run --rm -d -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=stele_test -e POSTGRES_DB=stele \
  postgres@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67)
containers+=("$pg")
mysql=$(docker run --rm -d -p 127.0.0.1::3306 -e MYSQL_ROOT_PASSWORD=stele_root \
  -e MYSQL_DATABASE=stele -e MYSQL_USER=stele -e MYSQL_PASSWORD=stele_test \
  mysql@sha256:563602a18ffd5be220968e8508d84c9dcd80fbffe69e28af51572db29e3285b2)
containers+=("$mysql")
mongo=$(docker run --rm -d -p 127.0.0.1::27017 \
  mongo@sha256:409c6c0c62512e19f2b24460e17d5114ed147d555ef4b782d72c902cb816c81c \
  --replSet rs0 --bind_ip_all)
containers+=("$mongo")

wait_for_database() {
  local name=$1
  shift
  for ((i=0;i<90;i++)); do
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  echo "Timed out waiting for $name" >&2
  return 1
}
endpoint() {
  local address
  address=$(docker port "$1" "$2/tcp")
  [[ "$address" =~ ^127\.0\.0\.1:[0-9]+$ ]] || return 1
  printf '%s' "$address"
}

wait_for_database PostgreSQL docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d stele
docker exec "$pg" createdb -U postgres stele_cli
docker exec "$pg" createdb -U postgres stele_users
wait_for_database MySQL docker exec -e MYSQL_PWD=stele_test "$mysql" mysql -h127.0.0.1 -ustele stele -e 'SELECT 1'
docker exec -e MYSQL_PWD=stele_root "$mysql" mysql -uroot -e \
  "CREATE DATABASE stele_cli; GRANT ALL ON stele_cli.* TO 'stele'@'%';
   CREATE DATABASE stele_users; GRANT ALL ON stele_users.* TO 'stele'@'%';"
wait_for_database MongoDB docker exec "$mongo" mongosh --quiet --eval 'db.adminCommand({ping:1})'
docker exec "$mongo" mongosh --quiet --eval 'rs.initiate({_id:"rs0", members:[{_id:0,host:"localhost:27017"}]})' >/dev/null
wait_for_database primary docker exec "$mongo" mongosh --quiet --eval 'quit(db.hello().isWritablePrimary ? 0 : 1)'

pg_host=$(endpoint "$pg" 5432)
mysql_host=$(endpoint "$mysql" 3306)
mongo_host=$(endpoint "$mongo" 27017)
export STELE_TEST_POSTGRES_URL="postgres://postgres:stele_test@$pg_host/stele"
export STELE_TEST_MIGRATION_POSTGRES_URL="postgres://postgres:stele_test@$pg_host/stele_cli"
export STELE_TEST_MYSQL_URL="mysql://stele:stele_test@$mysql_host/stele?sslmode=require"
export STELE_TEST_MIGRATION_MYSQL_URL="mysql://stele:stele_test@$mysql_host/stele_cli?sslmode=require"
export STELE_TEST_MONGODB_URL="mongodb://$mongo_host/stele?replicaSet=rs0&directConnection=true&serverSelectionTimeoutMS=5000"

bun --bun vitest run packages/stele-database packages/stele-orm packages/stele-mongodb
bun packages/create-stele/scripts/verify-hexagonal.ts \
  "postgres://postgres:stele_test@$pg_host/stele_users" \
  "mysql://stele:stele_test@$mysql_host/stele_users?sslmode=require" \
  "mongodb://$mongo_host/stele_users?replicaSet=rs0&directConnection=true&serverSelectionTimeoutMS=5000"
# These servers only contain the databases of this test run.
[[ "$(docker exec "$pg" psql -U postgres -Atc "SELECT count(*) FROM pg_database WHERE datname LIKE 'stele_sim_%'")" == 0 ]]
[[ "$(docker exec -e MYSQL_PWD=stele_root "$mysql" mysql -uroot -Nse "SELECT count(*) FROM information_schema.schemata WHERE schema_name LIKE 'stele_sim_%'")" == 0 ]]
docker exec "$mongo" mongosh --quiet --eval 'quit(db.adminCommand({listDatabases:1}).databases.some(d=>d.name.startsWith("stele_sim_")) ? 1 : 0)'
if [[ "${1:-}" == "--measure" ]]; then
  bun benchmarks/persistence/review.ts
  bun benchmarks/persistence/server-checks.ts
fi

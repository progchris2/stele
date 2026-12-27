// A primary-key collision or a connection error must not become a username conflict.
export function usernameConflict(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code, errno, constraint } = error as Error & {
    code?: string;
    errno?: number;
    constraint?: string;
  };
  if (code === "SQLITE_CONSTRAINT_UNIQUE")
    return error.message.includes("users.username");
  if (code === "23505" || code === "ERR_POSTGRES_SERVER_ERROR")
    return (
      constraint === "users_username_key" ||
      error.message.includes('"users_username_key"')
    );
  return (
    (errno === 1062 || code === "ER_DUP_ENTRY") &&
    /for key '(users\.)?username'/.test(error.message)
  );
}

import { Code, ConnectError } from "@connectrpc/connect";
import { OperationError, type OperationErrorCode } from "stele-core";

const statuses: Record<OperationErrorCode, Code> = {
  invalid: Code.InvalidArgument,
  denied: Code.PermissionDenied,
  overloaded: Code.ResourceExhausted,
  unavailable: Code.Unavailable,
  cancelled: Code.Canceled,
  internal: Code.Internal,
};

export function operationStatus(error: unknown): Code {
  return error instanceof OperationError && Object.hasOwn(statuses, error.code)
    ? statuses[error.code]
    : Code.Internal;
}

export function fail(code: Code): never {
  throw new ConnectError("", code);
}

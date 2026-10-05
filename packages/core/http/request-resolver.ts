import type {
  ApiResponse,
  Handler,
  RouteContext,
} from "@stele/router/definitions";

export interface RequestResolver<TInput> {
  resolve(request: Request, context: RouteContext): Promise<TInput>;
}

export type ResolvedInputHandler<TInput> = (
  input: TInput,
  context: RouteContext,
) => ApiResponse;

export type InputResolutionErrorHandler = (
  error: unknown,
  context: RouteContext,
  request: Request,
) => ApiResponse;

export function withInput<TInput>(
  resolver: RequestResolver<TInput>,
  handler: ResolvedInputHandler<TInput>,
  onError?: InputResolutionErrorHandler,
): Handler {
  return async (request, context) => {
    let input: TInput;

    try {
      input = await resolver.resolve(request, context);
    } catch (error) {
      if (!onError) {
        throw error;
      }

      return onError(error, context, request);
    }

    return handler(input, context);
  };
}

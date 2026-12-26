export class AppError extends Error {
  override readonly name: string = "AppError";
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 500, code = "APP_ERROR") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class ValidationError extends AppError {
  override readonly name = "ValidationError";
  constructor(message: string) {
    super(message, 400, "VALIDATION_ERROR");
  }
}

export class UnauthorizedError extends AppError {
  override readonly name = "UnauthorizedError";
  constructor(message = "Authentication required") {
    super(message, 401, "UNAUTHORIZED");
  }
}

export class ForbiddenError extends AppError {
  override readonly name = "ForbiddenError";
  constructor(message = "Not allowed") {
    super(message, 403, "FORBIDDEN");
  }
}

export class NotFoundError extends AppError {
  override readonly name = "NotFoundError";
  constructor(message = "Not found") {
    super(message, 404, "NOT_FOUND");
  }
}

export class ConflictError extends AppError {
  override readonly name = "ConflictError";
  constructor(message = "Conflict") {
    super(message, 409, "CONFLICT");
  }
}

export class UpstreamError extends AppError {
  override readonly name = "UpstreamError";
  constructor(message: string, statusCode = 502, code = "TMS_UNAVAILABLE") {
    super(message, statusCode, code);
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

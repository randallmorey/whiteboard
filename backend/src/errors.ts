import type { ErrorRequestHandler } from 'express';

/**
 * An error that the API reports to the client as it is.
 */
export class ApiError extends Error {
  /**
   * The HTTP status.
   */
  readonly status: number;

  /**
   * The error code from the API contract.
   */
  readonly code: string;

  /**
   * The problems by body field name, for validation errors only.
   */
  readonly fields: Record<string, string> | undefined;

  /**
   * Creates an error.
   *
   * @param status the HTTP status
   * @param code the error code from the API contract
   * @param message the text for people to read
   * @param fields the problems by body field name
   */
  constructor(
    status: number,
    code: string,
    message: string,
    fields?: Record<string, string>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

/**
 * Creates the error for a missing or malformed request body.
 *
 * @returns a 400 error
 */
export function invalidBody(): ApiError {
  return new ApiError(
    400,
    'bad_request',
    'The request body must be a JSON object.',
  );
}

/**
 * Creates the error for something that doesn't exist.
 *
 * @param subject what wasn't found, such as "path"
 * @returns a 404 error
 */
export function notFound(subject: string): ApiError {
  return new ApiError(404, 'not_found', `The ${subject} was not found.`);
}

/**
 * Creates the error for a slug that another whiteboard has.
 *
 * @returns a 409 error
 */
export function slugTaken(): ApiError {
  return new ApiError(409, 'slug_taken', 'The slug is already in use.');
}

/**
 * Creates the error for a path ID that's used in another whiteboard.
 *
 * @returns a 409 error
 */
export function idTaken(): ApiError {
  return new ApiError(409, 'id_taken', 'The ID is already in use.');
}

/**
 * Creates the error for invalid body fields.
 *
 * @param fields the problems by body field name
 * @returns a 422 error
 */
export function validationFailed(fields: Record<string, string>): ApiError {
  return new ApiError(
    422,
    'validation_failed',
    'The request is invalid.',
    fields,
  );
}

/**
 * Converts anything thrown while handling a request to an API error.
 * Express and its body parser mark the errors that the client caused with
 * a 4xx status.
 *
 * @param error what was thrown
 * @returns the error to report
 */
function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }

  if (error instanceof Error && 'status' in error) {
    const { status } = error;

    if (status === 413) {
      return new ApiError(
        413,
        'payload_too_large',
        'The request body is too large.',
      );
    }

    if (typeof status === 'number' && status >= 400 && status < 500) {
      return error instanceof URIError
        ? new ApiError(400, 'bad_request', 'The URL is malformed.')
        : invalidBody();
    }
  }

  return new ApiError(500, 'internal_error', 'Something went wrong.');
}

/**
 * Responds to errors in the format of the API contract.
 *
 * @param error what was thrown
 * @param _req the request
 * @param res the response
 * @param next passes the error on if a response has already started
 */
export const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  const { status, code, message, fields } = toApiError(error);

  if (status >= 500) {
    console.error(error);
  }

  if (res.headersSent) {
    next(error);
    return;
  }

  res.status(status).json({ error: { code, message, fields } });
};

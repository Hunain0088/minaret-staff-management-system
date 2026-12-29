export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}
export const bad = (message: string, details?: unknown) => new AppError(400, 'INVALID_REQUEST', message, details);
export const notFound = (what = 'Record') => new AppError(404, 'NOT_FOUND', `${what} was not found.`);
export const conflict = (message: string, code = 'CONFLICT') => new AppError(409, code, message);
export const forbidden = (message = 'You do not have permission to do this.', code = 'ACCESS_DENIED') => new AppError(403, code, message);

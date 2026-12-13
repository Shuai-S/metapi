export class ResourceIdentityError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

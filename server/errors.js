export class ClientError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export class NotFoundError extends ClientError {
  constructor(message) {
    super(message, 404);
  }
}

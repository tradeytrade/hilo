/** A failed runner call, with the runner's own message. */
export class RunnerRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "RunnerRequestError";
  }
}

/** An error the user can act on. `fix` is printed on its own line after the message. */
export class UserError extends Error {
  readonly fix?: string;
  constructor(message: string, fix?: string) {
    super(message);
    this.name = "UserError";
    if (fix !== undefined) this.fix = fix;
  }
}

export function describeError(e: unknown): { message: string; fix?: string } {
  if (e instanceof UserError) return e.fix ? { message: e.message, fix: e.fix } : { message: e.message };
  return { message: e instanceof Error ? e.message : String(e) };
}

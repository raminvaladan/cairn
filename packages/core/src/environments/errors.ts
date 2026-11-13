/** A refusal about an environment or a worktree, in plain words the window shows as they are. */
export class EnvironmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvironmentError";
  }
}

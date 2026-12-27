export class InvalidUsername extends Error {}

export class User {
  readonly username: string;

  constructor(
    readonly id: string,
    username: string,
  ) {
    const name = username.trim();
    if (!/^[a-zA-Z][a-zA-Z0-9_]{2,31}$/.test(name))
      throw new InvalidUsername(
        "Use 3 to 32 letters, digits or underscores, starting with a letter.",
      );
    this.username = name.toLowerCase();
  }
}

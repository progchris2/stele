import { Column, Entity } from "stele-orm";

export class UserEntity extends Entity {
  static readonly table = "users";
  static readonly columns = {
    id: Column.string(36).primary(),
    username: Column.string(32).unique(),
  };

  declare id: string;
  declare username: string;
}

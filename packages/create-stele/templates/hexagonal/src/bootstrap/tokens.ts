import { Token } from "stele-core";
import type { IdGenerator } from "../domain/ports/IdGenerator";
import type { UserRepository } from "../domain/ports/UserRepository";

export const USER_REPOSITORY = new Token<UserRepository>("UserRepository");
export const ID_GENERATOR = new Token<IdGenerator>("IdGenerator");
export const REQUEST_ID = new Token<string>("RequestId");

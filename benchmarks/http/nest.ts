import "reflect-metadata";
import { Controller, Get, Module, Param } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ExpressAdapter } from "@nestjs/platform-express";

@Controller("users")
class Users {
  @Get(":id")
  show(@Param("id") id: string) {
    return { id };
  }
}
@Module({ controllers: [Users] })
class Api {}
const app = await NestFactory.create(Api, new ExpressAdapter(), {
  logger: false,
  abortOnError: false,
});
await app.listen(0, "127.0.0.1");
console.log(new URL(await app.getUrl()).port);

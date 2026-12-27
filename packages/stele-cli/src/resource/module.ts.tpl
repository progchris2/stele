import { Module } from "stele-core";
import { {{name}}Routes } from "{{routesPath}}";

export class {{name}}Module extends Module {
  override readonly groups = [{{name}}Routes];
}

// #region page-api
// api.ts: the app's HTTP API, defined once. The server implements it with HttpApiBuilder; the
// page calls it through client(Api), so both sides are typed from this file.
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

export const Task = Schema.Struct({ id: Schema.Number, title: Schema.String });

export class TasksGroup extends HttpApiGroup.make("tasks").add(
  HttpApiEndpoint.get("list", "/api/tasks", { success: Schema.Array(Task) }),
  HttpApiEndpoint.post("add", "/api/tasks", {
    payload: Schema.Struct({ title: Schema.String }),
    success: Task,
  }),
) {}

export class Api extends HttpApi.make("tasks").add(TasksGroup) {}
// #endregion page-api

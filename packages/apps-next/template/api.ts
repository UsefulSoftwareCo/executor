/** What the server and the page share: a task's shape, and the page's HTTP API. */
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup } from "effect/http-api";

export const Task = Schema.Struct({
  id: Schema.Finite,
  title: Schema.String,
  done: Schema.Boolean,
});
export type Task = typeof Task.Type;

export const NewTask = Schema.Struct({ title: Schema.String.check(Schema.isMinLength(1)) });

export class TasksGroup extends HttpApiGroup.make("tasks").add(
  HttpApiEndpoint.get("list", "/api/tasks", { success: Schema.Array(Task) }),
  HttpApiEndpoint.post("add", "/api/tasks", { payload: NewTask, success: Task }),
  HttpApiEndpoint.patch("setDone", "/api/tasks/:id", {
    params: { id: Schema.NumberFromString },
    payload: Schema.Struct({ done: Schema.Boolean }),
    success: Task,
    error: [HttpApiError.NotFound],
  }),
) {}

export class Api extends HttpApi.make("tasks").add(TasksGroup) {}

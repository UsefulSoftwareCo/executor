import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { buildSchema, graphql } from "graphql";
import { app } from "./index.ts";

const schema = buildSchema(`
  type Book { id: ID! title: String! author: String! }
  type Query { "The caller's books." books(author: String): [Book!]! }
  type Mutation {
    "Add a book."
    addBook(title: String!, author: String!): Book!
    "Delete a book."
    deleteBook(id: ID!): Boolean!
  }
`);

const shelf = [
  { id: "1", title: "Dune", author: "Herbert" },
  { id: "2", title: "Emma", author: "Austen" },
];

const seen: Array<string | undefined> = [];

const fakeBooks = HttpClient.make((request) =>
  Effect.gen(function* () {
    seen.push(request.headers["authorization"]);
    if (request.headers["authorization"] !== "Bearer books-token-u1")
      return HttpClientResponse.fromWeb(request, new Response("unauthorized", { status: 401 }));
    const body =
      request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "{}";
    const { query, variables } = JSON.parse(body) as {
      query: string;
      variables?: Record<string, unknown>;
    };
    const result = yield* Effect.promise(() =>
      graphql({
        schema,
        source: query,
        variableValues: variables ?? {},
        rootValue: {
          books: ({ author }: { author?: string }) =>
            shelf.filter((book) => author === undefined || book.author === author),
          addBook: ({ title, author }: { title: string; author: string }) => ({
            id: "3",
            title,
            author,
          }),
          deleteBook: () => true,
        },
      }),
    );
    return HttpClientResponse.fromWeb(request, Response.json(result));
  }),
);

it.effect(
  "lists the endpoint's fields as tools, then runs a query and a mutation as the caller",
  () =>
    Effect.gen(function* () {
      const books = yield* Testing.make(app, {
        http: fakeBooks,
        tokens: { "books:u1": "books-token-u1" },
      });
      const tools = yield* books.listTools({ as: "u1" });
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        "books.mutation_addBook",
        "books.query_books",
      ]);
      expect(
        tools.find((tool) => tool.name === "books.query_books")?.annotations.readOnlyHint,
      ).toBe(true);
      const found = yield* books.callTool(
        "books.query_books",
        { arguments: { author: "Austen" }, select: "title" },
        { as: "u1" },
      );
      expect(found.structured).toEqual({ books: [{ title: "Emma" }] });
      const added = yield* books.callTool(
        "books.mutation_addBook",
        { arguments: { title: "Ulysses", author: "Joyce" } },
        { as: "u1" },
      );
      expect(added.structured).toEqual({ addBook: { id: "3", title: "Ulysses", author: "Joyce" } });
      expect(seen.every((authorization) => authorization === "Bearer books-token-u1")).toBe(true);
    }).pipe(Effect.scoped),
);

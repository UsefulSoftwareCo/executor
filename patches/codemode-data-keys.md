# Codemode accepts any key in a program's data

`@opencode-ai%2Fcodemode@0.0.0-dev-19272.patch` also changes where a program may use the names
`__proto__`, `constructor` and `prototype`.

Unpatched, codemode refuses the three names everywhere: as a key a program writes, in `JSON.parse`,
and in a tool's result, where one such key fails the whole program after its calls have run.

A program's objects have no prototype (`Object.create(null)`, or see `codemode-compact-values.md`),
so on them the three names are keys like any other and reach nothing of the host. With the patch,
`isBlockedMemberOf` refuses a name only when the value it is read from or written to has a prototype.
Arrays, functions and the built-in namespaces refuse the names as before.

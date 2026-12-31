# Codemode keeps a program's objects compact

`@opencode-ai%2Fcodemode@0.0.0-dev-19272.patch` also changes how a program's objects are made: the
copy of a tool result (`copyBounded` in `tool-runtime.js`) and an object literal
(`evaluateObjectExpression` in `interpreter/runtime.js`) start from `Object.setPrototypeOf({}, null)`
instead of `Object.create(null)`.

Both have no prototype, and a program cannot tell them apart. V8 stores an object from
`Object.create(null)` as a hash table of its own. It stores the other like a parsed JSON object:
objects with the same keys share one description of them. 40 results of 0.48 MB that a program holds
at once took 90 MB, and take 40 MB with the patch. An MCP session has 128 MB for everything.

V8 is slow to learn a new field name for objects stored this way, so a copy stops at 512 distinct
names: an object with a name past them, or with more than 128 fields, is made with
`Object.create(null)` as before, and after 256 such objects so is the rest of that copy. Without
that, copying 5,200 rows whose ten field names all differ took about five times as long. With it,
it takes as long as before, and rows with the same fields, or some of them missing, keep the saving.

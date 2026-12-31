# Codemode copies a short piece cut from a large text

`@opencode-ai%2Fcodemode@0.0.0-dev-19272.patch` also adds `ownText` to `stdlib/value.js`. Every string
a program cuts from another (`slice`, `substring`, `trim`, `split`, `match`, `matchAll`, `exec` and
named groups) passes through it.

V8 does not copy a string cut from another: the piece points into the original. A program that read
twenty web pages of 9 MB and kept 300 characters of each held all twenty, 177 MB, in an MCP session
that has 128 MB. With the patch it holds 33 MB, as much as a program that keeps nothing.

A piece of 13 characters or more, cut from a text of at least 65,536, is copied when it is shorter
than 65,536 or at most half of the text. So a string that is not large never holds a large one,
whatever the program cuts from it later. The pieces of a `split` or a global `match` of a text of 16 million characters or more are not copied:
holding them all as copies takes more memory than pointers into one text. A piece that stays large after several cuts of less than half
can still hold the text it came from, and so can the characters of a text taken one by one. What a
program reads is the same either way.

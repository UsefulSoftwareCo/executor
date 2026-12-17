# Code Mode reports positions in the submitted program

`@opencode-ai%2Fcodemode@0.0.0-dev-19272.patch` keeps a position lookup with each running
program. The interpreter uses it for both the message and the structured location of an error
or unhandled rejection. If there is no exact mapping, it omits the position.

On Node and Bun, TypeScript can split statements across lines, change indentation and erase
types. The patch asks the pinned compiler for a source map and decodes it on the first
diagnostic using that compiler's `decodeMappings` export. Check this export when updating
TypeScript. On workerd, the program passes through unchanged inside the function wrapper.

Acorn parses the body with the newline after the opening brace still present. It counts lines
from one and columns from zero. The source map counts both from zero. Dropping the first line
of the original wrapper makes a mapped line number equal to the one-based submitted line.
Neither wrapper line is a valid location.

The `execute.error-mcp` journey checks the same missing identifier in one-line and multiline
JavaScript and after a TypeScript annotation. Remove these hunks when upstream reports
submitted positions on both runtime profiles.

// #region http
import { Http } from "apps";

// A model behind this app can take minutes before its first token. Undeclared, Executor cuts a
// response that has not begun within 60 seconds; a host holds a longer value to its own ceiling.
export const http = Http.declare({ firstResponse: "5 minutes" });
// #endregion http

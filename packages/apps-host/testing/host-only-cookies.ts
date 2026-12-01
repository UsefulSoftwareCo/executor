import { hostOnlyCookies, withoutCookieDomain } from "../src/node/host-only-cookies.ts";

const response = new Response("body", {
  status: 201,
  headers: [
    ["set-cookie", "a=1; Domain=executor.website; Path=/; HttpOnly"],
    ["set-cookie", "b=2; Path=/; domain =.example.com; Secure"],
    ["set-cookie", "c=3; Path=/"],
    ["x-other", "kept"],
  ],
});
const answered = hostOnlyCookies(response);
const untouched = new Response(null, { status: 204, headers: { "set-cookie": "d=4; Path=/" } });
const reserved = hostOnlyCookies(
  new Response(null, {
    headers: [
      ["set-cookie", "executor_app=stolen; Path=/; HttpOnly"],
      ["set-cookie", "__Host-executor_app=stolen; Path=/; Secure; HttpOnly"],
      ["set-cookie", "executor_app_4789=stolen; Path=/"],
      ["set-cookie", "executor_app_attempt_4789_x=stolen; Path=/"],
      ["set-cookie", "__Host-executor_app_attempt_x=stolen; Path=/; Secure"],
      ["set-cookie", "Executor_App=stolen; Path=/"],
      ["set-cookie", "__HOST-executor_app=stolen; Path=/; Secure"],
      ["set-cookie", "__Secure-executor_app=stolen; Path=/; Secure"],
      ["set-cookie", "executor_apps_theme=dark; Path=/"],
      ["set-cookie", "my_executor_app=1; Path=/"],
    ],
  }),
);

console.log(
  JSON.stringify({
    cookies: answered.headers.getSetCookie(),
    status: answered.status,
    body: await answered.text(),
    other: answered.headers.get("x-other"),
    sameObjectWithoutDomain: hostOnlyCookies(untouched) === untouched,
    valueKeepsDomainText: withoutCookieDomain("note=Domain=x; Path=/"),
    reservedDropped: reserved.headers.getSetCookie(),
  }),
);

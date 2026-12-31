import { Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  noticeDocument,
  NOTICE_CONTENT_SECURITY_POLICY,
  type PageNotice,
} from "../contracts/page-notice.ts";
import { isNavigation } from "../contracts/navigation.ts";

export const noticeResponse = (notice: PageNotice, status: number) =>
  HttpServerResponse.text(noticeDocument(notice), {
    status,
    contentType: "text/html; charset=utf-8",
    headers: {
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": NOTICE_CONTENT_SECURITY_POLICY,
    },
  });

export const orNoticeForPeople = (
  notice: PageNotice,
  answer: HttpServerResponse.HttpServerResponse,
) =>
  Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
    request.method === "GET" && isNavigation(request)
      ? noticeResponse(notice, answer.status)
      : answer,
  );

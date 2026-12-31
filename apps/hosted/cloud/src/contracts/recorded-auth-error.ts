export const savedMessageWords: ReadonlySet<string> = new Set(
  `a aborted access account accounts active adapter after algorithm allowed already an and
another any are argument array as at auth authentication authorization base be because been
before better binding body boolean but by call callback called cannot client closed code
configuration configured connect connection consent contain content context cookie could
create created cross database date decode decrypt decryption defined delete destroyed
device different disabled disturbed does domain duplicate during empty encode encrypt
encryption end ended endpoint environment error exceeded exist existing exists expected
expired extension external fail failed failure fetch field for format found from function
get grant handler has have header headers hook host id identifier in initialized input
insert instance instead insufficient internal invalid is issuer it iterable join json jwt
key keys known length limit load local locked lost match maximum memory message method
migration migrations missing model module more multiple must name network never no not null
number object of on once one only open operation option options or organization origin out
outside parameter parse parsed password path payload pending performed permission plugin
position private promise promises properties property protected provided provider proxy
public query read readable reading received record redirect refresh rejected relation
request requests required requires reserved reset resolve resolved resource response return
returned revoked row runtime schema scope secret secrets select send sent server session
set settle sign signature signed signing size sql state status storage store stream string
subrequest subrequests supported table terminated test than that the then this timed
timeout to token tokens too transaction tried type unable undefined unexpected unique
unknown unsupported update url use used user uses valid value variable verification verify
version was when which while will with without worker write you your`.split(/\s+/u),
);

export const savedErrorKinds: ReadonlySet<string> = new Set([
  "AbortError",
  "AggregateError",
  "APIError",
  "AuthDatabaseFailed",
  "AuthQueryInterrupted",
  "AuthRateLimitRaced",
  "AuthWorkUnsettled",
  "BetterAuthError",
  "DataCloneError",
  "Error",
  "EvalError",
  "InvalidStateError",
  "NetworkError",
  "NotSupportedError",
  "OperationError",
  "QuotaExceededError",
  "RangeError",
  "ReferenceError",
  "SchemaError",
  "SchemaMismatchError",
  "SqlError",
  "SyntaxError",
  "TimeoutError",
  "TypeError",
]);

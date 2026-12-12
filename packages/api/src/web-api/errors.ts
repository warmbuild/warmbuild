import { Schema } from "effect";

export class SignedOut extends Schema.TaggedError<SignedOut>()(
  "SignedOut",
  {},
  { httpApiStatus: 401 },
) {}

export class Forbidden extends Schema.TaggedError<Forbidden>()(
  "Forbidden",
  { message: Schema.String },
  { httpApiStatus: 403 },
) {}

export class NotFound extends Schema.TaggedError<NotFound>()(
  "NotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

export class Invalid extends Schema.TaggedError<Invalid>()(
  "Invalid",
  { message: Schema.String },
  { httpApiStatus: 400 },
) {}

export class ChooseTenant extends Schema.TaggedError<ChooseTenant>()(
  "ChooseTenant",
  { tenants: Schema.Array(Schema.String) },
  { httpApiStatus: 409 },
) {}

export class GitHubUnavailable extends Schema.TaggedError<GitHubUnavailable>()(
  "GitHubUnavailable",
  { message: Schema.String },
  { httpApiStatus: 502 },
) {}

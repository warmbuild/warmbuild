import { Schema } from "effect";

// The parts of GitHub's REST answers the checkup reads; GitHub sends more, which is ignored.

const OptionalText = Schema.optionalKey(Schema.NullOr(Schema.String));

export const GitHubRun = Schema.Struct({
  id: Schema.Number,
  name: OptionalText,
  path: Schema.String,
  workflow_id: Schema.Number,
  event: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  run_attempt: Schema.optionalKey(Schema.Number),
  created_at: Schema.String,
  head_sha: Schema.optionalKey(Schema.String),
  html_url: Schema.optionalKey(Schema.String),
});

const GitHubStep = Schema.Struct({
  name: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  started_at: OptionalText,
  completed_at: OptionalText,
});

export const GitHubJob = Schema.Struct({
  id: Schema.Number,
  run_id: Schema.Number,
  run_attempt: Schema.optionalKey(Schema.Number),
  name: Schema.String,
  labels: Schema.Array(Schema.String),
  runner_group_name: OptionalText,
  conclusion: Schema.NullOr(Schema.String),
  created_at: Schema.optionalKey(Schema.String),
  started_at: OptionalText,
  completed_at: OptionalText,
  steps: Schema.optionalKey(Schema.Array(GitHubStep)),
});

export const Repository = Schema.Struct({
  full_name: Schema.String,
  private: Schema.Boolean,
  default_branch: Schema.String,
});

export const RunsPage = Schema.Struct({ workflow_runs: Schema.Array(GitHubRun) });

export const JobsPage = Schema.Struct({ jobs: Schema.Array(GitHubJob) });

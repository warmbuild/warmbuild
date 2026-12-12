import { Schema } from "effect";

const BlockedBy = Schema.NullOr(Schema.Literals(["permission", "role"]));

export const GitHubRepository = Schema.Struct({
  fullName: Schema.String,
  private: Schema.Boolean,
  defaultBranch: Schema.String,
});
export type GitHubRepository = typeof GitHubRepository.Type;

export const RepositoryWorkflows = Schema.Struct({
  repository: Schema.String,
  defaultBranch: Schema.String,
  readable: Schema.Boolean,
  files: Schema.Array(Schema.Struct({ path: Schema.String, text: Schema.String })),
  canOpenPullRequest: Schema.Boolean,
  pullRequestBlocked: BlockedBy,
});
export type RepositoryWorkflows = typeof RepositoryWorkflows.Type;

export const SetupPullRequest = Schema.Struct({
  number: Schema.Number,
  url: Schema.String,
  branch: Schema.String,
});
export type SetupPullRequest = typeof SetupPullRequest.Type;

export const FillWorkflow = Schema.Struct({ name: Schema.String, path: Schema.String });
export type FillWorkflow = typeof FillWorkflow.Type;

export const CacheFill = Schema.Struct({
  repository: Schema.String,
  defaultBranch: Schema.String,
  canDispatch: Schema.Boolean,
  blocked: BlockedBy,
  workflows: Schema.Array(FillWorkflow),
});
export type CacheFill = typeof CacheFill.Type;

export const CacheFillResult = Schema.Struct({
  started: Schema.Array(FillWorkflow),
  withoutTrigger: Schema.Array(FillWorkflow),
});
export type CacheFillResult = typeof CacheFillResult.Type;

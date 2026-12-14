import { Schema } from "effect";
import type { AppRepository } from "./github.ts";

const MAX_WORKFLOW_BYTES = 256 * 1024;

export const RepositoryJson = Schema.Struct({
  full_name: Schema.String,
  private: Schema.Boolean,
  default_branch: Schema.String,
  owner: Schema.Struct({ id: Schema.Number }),
});

export const InstallationRepositoriesJson = Schema.Struct({
  repositories: Schema.Array(RepositoryJson),
});

const DirectoryEntryJson = Schema.Struct({
  sha: Schema.String,
  type: Schema.String,
  name: Schema.String,
  path: Schema.String,
  size: Schema.Number,
});

export const DirectoryJson = Schema.Array(DirectoryEntryJson);

export const InstallationJson = Schema.Struct({
  permissions: Schema.Record(Schema.String, Schema.String),
});

export const ActionsWorkflowsJson = Schema.Struct({
  workflows: Schema.Array(
    Schema.Struct({ name: Schema.String, path: Schema.String, state: Schema.String }),
  ),
});

export const RefJson = Schema.Struct({ object: Schema.Struct({ sha: Schema.String }) });

export const LoginJson = Schema.Struct({ login: Schema.String });

export const PullJson = Schema.Struct({ number: Schema.Number, html_url: Schema.String });

export const repositoryView = (json: typeof RepositoryJson.Type): AppRepository => ({
  fullName: json.full_name,
  ownerId: String(json.owner.id),
  private: json.private,
  defaultBranch: json.default_branch,
});

export const isWorkflowEntry = (entry: typeof DirectoryEntryJson.Type) =>
  entry.type === "file" && /\.ya?ml$/.test(entry.name) && entry.size <= MAX_WORKFLOW_BYTES;

import { planWorkflow, type WorkflowFile } from "../../src/workflow/setup.ts";

export const options = { actionRef: "warmbuild/action@v1" };
const files = {
  ...import.meta.glob<string>("./fixtures/*.yml", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
  ...import.meta.glob<string>("./expected/*.yml", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
};
const fileAt = (path: string) => {
  const text = files[path];
  if (text === undefined) throw new Error(`no fixture ${path}`);
  return text;
};
export const read = (file: string) => fileAt(`./fixtures/${file}`);
export const fixture = (name: string): WorkflowFile => ({
  path: `.github/workflows/${name}.yml`,
  text: read(`${name}.yml`),
});
export const expected = (name: string) => fileAt(`./expected/${name}.yml`);

export const statuses = (name: string) =>
  planWorkflow(fixture(name), options).jobs.map((job) => [job.job, job.status]);

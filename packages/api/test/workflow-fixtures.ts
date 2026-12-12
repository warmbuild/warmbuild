import { planWorkflow, type WorkflowFile } from "../src/workflow-setup.ts";

export const options = { actionRef: "warmbuild/action@v1" };
const fixtures = import.meta.glob<string>("./fixtures/workflows/*.yml", {
  query: "?raw",
  import: "default",
  eager: true,
});
export const read = (file: string) => {
  const text = fixtures[`./fixtures/workflows/${file}`];
  if (text === undefined) throw new Error(`no fixture ${file}`);
  return text;
};
export const fixture = (name: string): WorkflowFile => ({
  path: `.github/workflows/${name}.yml`,
  text: read(`${name}.yml`),
});
export const expected = (name: string) => read(`${name}.expected.yml`);

export const statuses = (name: string) =>
  planWorkflow(fixture(name), options).jobs.map((job) => [job.job, job.status]);

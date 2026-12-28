const PULL_REQUEST_REF = /^refs\/pull\/(\d+)\//;

export const pullRequestNumber = (ref: string | undefined): number | null => {
  const number = PULL_REQUEST_REF.exec(ref ?? "")?.[1];
  return number ? Number(number) : null;
};

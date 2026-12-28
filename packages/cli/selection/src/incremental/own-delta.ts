export interface Changes {
  readonly now: ReadonlyArray<string>;
  readonly earlier: ReadonlyArray<string>;
  readonly differing: ReadonlyArray<string>;
}

// The pull request's own changes since the baseline push: the files it changed against the main
// branch then or now, whose content differs between the two merge commits. A file that only main
// changed between the pushes is in `differing` but in neither list, so main's movement stays out.
export const ownDelta = (changes: Changes): Array<string> => {
  const changedByThePullRequest = new Set([...changes.now, ...changes.earlier]);
  return changes.differing.filter((path) => changedByThePullRequest.has(path)).toSorted();
};

interface OwnedCheckout {
  readonly tenant: string;
  readonly repository: string;
}

const ownerOf = (repository: string) => repository.split("/")[0]?.toLowerCase();

const ownedCheckouts = (tenant: string, repositories: ReadonlyArray<string>) =>
  repositories
    .filter((repository) => ownerOf(repository) === tenant.toLowerCase())
    .map((repository) => ({ tenant, repository }));

// Several accounts are told apart by the checkouts being signed in for: when exactly one offered
// account owns them, it is the one meant. Two owners, or none, stay a question.
export const tenantOwningCheckouts = (
  tenants: ReadonlyArray<string>,
  repositories: ReadonlyArray<string>,
): OwnedCheckout | undefined => {
  const [owner, ...otherOwners] = tenants.filter(
    (tenant) => ownedCheckouts(tenant, repositories).length > 0,
  );
  if (owner === undefined || otherOwners.length > 0) return undefined;
  return ownedCheckouts(owner, repositories)[0];
};

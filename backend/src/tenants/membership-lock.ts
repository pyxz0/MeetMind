import type { Prisma } from '@prisma/client';

/** Every membership writer takes these locks in ascending user-id order. */
export async function lockMembershipUsers(
  tx: Prisma.TransactionClient,
  ids: number[],
) {
  for (const id of [...new Set(ids)].sort((a, b) => a - b)) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(74219, ${id}::integer)`;
  }
}

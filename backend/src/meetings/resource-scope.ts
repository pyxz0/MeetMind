import type { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/auth.decorators';

export function canAccessTenantJob(
  user: AuthenticatedUser,
  job: { userId: number; tenantId: string },
) {
  const membership = user.memberships.find(
    (item) => item.tenantId === job.tenantId,
  );
  return (
    !!membership &&
    (job.userId === user.id ||
      membership.role === 'OWNER' ||
      membership.role === 'ADMIN')
  );
}

/** Re-check current membership and relationships immediately before notifications. */
export async function readableMeetingIds(
  db: Prisma.TransactionClient,
  userId: number,
  ids: number[],
) {
  const meetings = await db.meeting.findMany({
    where: {
      id: { in: [...new Set(ids)] },
      tenant: { status: 'ACTIVE' },
      AND: [
        {
          OR: [
            { tenant: { type: 'PERSONAL' } },
            {
              tenant: {
                memberships: { some: { userId, user: { isActive: true } } },
              },
            },
          ],
        },
        {
          OR: [
            { ownerId: userId },
            { leaders: { some: { userId } } },
            { members: { some: { userId } } },
            { shares: { some: { userId } } },
            {
              tenant: {
                memberships: {
                  some: { userId, role: { in: ['OWNER', 'ADMIN'] } },
                },
              },
            },
          ],
        },
      ],
    },
    select: { id: true },
  });
  return new Set(meetings.map((meeting) => meeting.id));
}

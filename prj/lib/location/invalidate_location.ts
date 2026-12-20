// No 'use server' here: every export of a 'use server' module is callable from
// the client, and this helper does not check permissions. Its two generated
// callers (lib/location/actions.ts and the invalidate REST route) check them
// first. See app-generator/docs/knowledge/invalidate-no-handler-write-once-stub.md.
import prisma from '@/lib/prisma';

export async function doInvalidateLocation(id: string): Promise<void> {
  await prisma.location.update({ where: { id }, data: { invalidated_at: new Date() } });
}

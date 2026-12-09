import Console from '@/components/Console';
import { getStatus } from '@/lib/status';
import type { StatusPayload } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function Page() {
  let initial: StatusPayload | null = null;
  try {
    initial = await getStatus();
  } catch {
    // 首屏拿不到就交给客户端去报错，页面本身不该白屏
    initial = null;
  }
  return <Console initial={initial} />;
}

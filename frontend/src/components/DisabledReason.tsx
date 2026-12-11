import type { ReactNode } from 'react';

/** 비활성 버튼 옆에 왜 쓸 수 없는지 글로 보여 준다. 버튼의 aria-describedby로 이 id를 연결한다. */
export function DisabledReason({ children, id }: { children: ReactNode; id?: string }) {
  return <small className="disabled-reason" id={id}>{children}</small>;
}

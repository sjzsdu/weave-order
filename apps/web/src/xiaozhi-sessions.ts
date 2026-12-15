/**
 * 会话列表的可见口径（WAN-404 F03）。
 *
 * 点「新建会话」会先建出一条还没有消息的会话；把这种空会话全部显示出来，
 * 列表很快就堆满「新会话 0 条」，用户不知道哪条才是当前那一条。
 * 默认隐藏空会话，但保留正在用的那条——否则刚建的会话会「立刻消失」。
 */
export function visibleSessions<T extends { id: string; messageCount: number }>(
  sessions: readonly T[],
  activeId: string | null,
): T[] {
  return sessions.filter((session) => session.messageCount > 0 || session.id === activeId);
}

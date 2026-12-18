import { adminPageResponse, errorNotice, formatTime, type AdminNavigationItem } from "./page";

/** The deployment freeze for a move: whether it is on, what it does, and its confirmed switch. */
export function adminFreezePage(input: {
  frozenAt: number | null; head?: boolean; error?: string; status?: number; navigation?: readonly AdminNavigationItem[];
}): Response {
  const frozen = input.frozenAt !== null;
  const action = frozen ? "thaw" : "freeze";
  return adminPageResponse({
    title: "Freeze", section: "freeze", head: input.head, status: input.status, navigation: input.navigation,
    content: `<section class="narrow stack">
      <div class="page-heading"><div><p class="eyebrow">MOVE</p><h1>${frozen ? "Every Ship is frozen" : "Ships are running"}</h1></div></div>
      ${input.error ? errorNotice(input.error) : ""}
      ${frozen ? `<p>Frozen since ${formatTime(input.frozenAt!)}.</p>` : ""}
      <p>While frozen, every active Ship and every Ship in setup answers that it is moving. Its pages say so, it starts no work, and its schedules wait. Its mail is refused for now, so senders try again later. Messenger webhooks answer 503, so the platforms send again. Signup is paused.</p>
      <p>No Ship's recorded state changes. Thawing restores every Ship at once.</p>
      <form class="panel stack" method="post" action="/admin/freeze">
        <input type="hidden" name="action" value="${action}">
        <label><span>Type <strong>${action}</strong> to confirm</span><input name="confirm" required autocomplete="off" value=""></label>
        <label><span>Reason (optional, kept in the audit log)</span><input name="reason" maxlength="500" autocomplete="off" value=""></label>
        <div><button${frozen ? "" : ' class="danger"'} type="submit">${frozen ? "Thaw every Ship" : "Freeze every Ship"}</button></div>
      </form>
    </section>`,
  });
}
